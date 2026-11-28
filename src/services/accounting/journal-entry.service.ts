import type { Prisma, VoucherType } from '../../generated/prisma/client';
import { prisma } from '../../lib/prisma';
import { AppError } from '../../lib/AppError';
import { addDays, normalizeToUtcDate } from '../../lib/dateOnly';
import { toCents } from '../../lib/money';
import { buildVatLines, splitVat, type GeneratedVatLine, type VatBasis } from '../../lib/vat';
import { companySettingsService } from '../company/company-settings.service';
import { assertDateBookable, assertEntryEditable } from './fiscal-guard.service';
import { storeFiles, type UploadFileInput } from '../files/stored-file.service';
import { objectStorage } from '../../lib/objectStorage';

// A line as the caller enters it. Whether the amount is net of VAT or includes
// it is the entry-level vatBasis; the stored net amount, the VAT amount and
// (unless automaticVat is off) the VAT rows are derived here (see lib/vat.ts),
// never taken from the caller.
export interface JournalEntryLineInput {
  accountId: string;
  amount: number;
  description: string;
  vatRate: number;
  type: 'debit' | 'credit';
  costCenterId?: string | null;
}

export interface CreateJournalEntryInput {
  voucherType: VoucherType;
  date: Date; // UTC midnight
  description: string;
  accountId: string;
  // How the line amounts are entered; net when left out.
  vatBasis?: VatBasis | undefined;
  // Whether VAT rows are generated from the lines; on when left out. Off, the
  // caller books the VAT itself: the lines are stored as entered and must
  // balance as entered, and a line's vatRate and vatAmount only describe it.
  automaticVat?: boolean | undefined;
  // The bank statement the entry is booked from, if any (see
  // bank-statement.service.ts). Must be the company's own.
  bankStatementId?: string | undefined;
  // The statement transaction the entry books (see
  // bank-statement-line.service.ts). It must be unbooked, and on the statement
  // given above; the entry is booked from its statement when none is given.
  bankStatementLineId?: string | undefined;
  lines: JournalEntryLineInput[];
}

// How an entry's VAT is handled, with the input's defaults applied. Without
// automatic VAT nothing is taken out of an amount, so the basis is always net.
interface VatHandling {
  automatic: boolean;
  basis: VatBasis;
}

function vatHandlingOf(input: Pick<CreateJournalEntryInput, 'vatBasis' | 'automaticVat'>): VatHandling {
  const automatic = input.automaticVat ?? true;
  return { automatic, basis: automatic ? (input.vatBasis ?? 'net') : 'net' };
}

function vatLinesOf(entered: JournalEntryLineInput[], vat: VatHandling) {
  return vat.automatic ? buildVatLines(entered, vat.basis) : [];
}

// voucherType is deliberately not updatable: the voucher number belongs to the
// type's numbering series, and moving an entry between series would corrupt it.
// Nor are bankStatementId and bankStatementLineId: an entry stays with the
// statement and the transaction it was booked from.
export type UpdateJournalEntryInput = Omit<
  CreateJournalEntryInput,
  'voucherType' | 'bankStatementId' | 'bankStatementLineId'
>;

export interface ListJournalEntriesFilter {
  from?: Date | undefined;
  to?: Date | undefined; // inclusive
  voucherType?: VoucherType | undefined;
  // Only the entries booked from this bank statement.
  bankStatementId?: string | undefined;
  take: number;
  skip: number;
}

const withLines = { lines: true as const };

// Double-entry: debits and credits must balance, with the VAT rows the lines
// generate counted on their side. Amounts are Floats in the schema, so compare
// in cents to dodge binary rounding (see lib/money.ts).
function validateLinesBalance(entered: JournalEntryLineInput[], vat: VatHandling): void {
  const lines = [
    ...entered.map((l) => ({ type: l.type, amount: splitVat(l, vat.basis).net })),
    ...vatLinesOf(entered, vat),
  ];
  const debit = lines.filter((l) => l.type === 'debit').reduce((s, l) => s + toCents(l.amount), 0);
  const credit = lines.filter((l) => l.type === 'credit').reduce((s, l) => s + toCents(l.amount), 0);
  if (debit === 0 || credit === 0) {
    throw AppError.badRequest('Entry needs at least one debit and one credit line');
  }
  if (debit !== credit) {
    throw AppError.badRequest(
      `Debit and credit totals must balance (debit ${(debit / 100).toFixed(2)}, credit ${(credit / 100).toFixed(2)})`,
    );
  }
}

// Every referenced account must belong to the caller's company; an id from
// another company is indistinguishable from a nonexistent one. The purchase
// invoice service checks its rows with this too.
export async function assertAccountsInCompany(
  tx: Prisma.TransactionClient,
  companyId: string,
  accountIds: string[],
): Promise<void> {
  const unique = [...new Set(accountIds)];
  const found = await tx.account.count({ where: { id: { in: unique }, companyId } });
  if (found !== unique.length) {
    throw AppError.badRequest('One or more accounts do not exist in this company');
  }
}

// Same rule for the optional cost centers on the lines.
export async function assertCostCentersInCompany(
  tx: Prisma.TransactionClient,
  companyId: string,
  lines: readonly { costCenterId?: string | null | undefined }[],
): Promise<void> {
  const unique = [
    ...new Set(lines.map((l) => l.costCenterId).filter((id): id is string => id != null)),
  ];
  if (unique.length === 0) return;
  const found = await tx.costCenter.count({ where: { id: { in: unique }, companyId } });
  if (found !== unique.length) {
    throw AppError.badRequest('One or more cost centers do not exist in this company');
  }
}

// Same rule for the bank statement an entry is booked from.
async function assertBankStatementInCompany(
  tx: Prisma.TransactionClient,
  companyId: string,
  bankStatementId: string,
): Promise<void> {
  const found = await tx.bankStatement.count({ where: { id: bankStatementId, companyId } });
  if (found === 0) {
    throw AppError.badRequest('Bank statement does not exist in this company');
  }
}

// The statement transaction an entry is to book: the company's, on the
// entry's statement, and not booked yet. Returns the statement it is on.
async function assertLineBookable(
  tx: Prisma.TransactionClient,
  companyId: string,
  lineId: string,
  bankStatementId: string | undefined,
): Promise<string> {
  const line = await tx.bankStatementLine.findFirst({
    where: { id: lineId, companyId },
    select: { bankStatementId: true, journalEntryId: true },
  });
  if (!line) throw AppError.badRequest('Bank statement transaction does not exist in this company');
  if (bankStatementId && line.bankStatementId !== bankStatementId) {
    throw AppError.badRequest('The transaction is not on this bank statement');
  }
  if (line.journalEntryId) throw AppError.conflict('The transaction is already booked');
  return line.bankStatementId;
}

// A company that is not VAT-registered books no VAT at all, so none of its
// lines may carry a VAT rate — with automatic VAT off as well, where the rate
// would only describe the line. Nor may the rows of its purchase or sales
// invoices.
export async function assertVatAllowed(
  tx: Prisma.TransactionClient,
  companyId: string,
  lines: readonly { vatRate: number }[],
): Promise<void> {
  if (lines.every((l) => l.vatRate === 0)) return;
  const { vatRegistered } = await companySettingsService.get(companyId, tx);
  if (!vatRegistered) {
    throw AppError.badRequest(
      'The company is not VAT-registered, so entry lines cannot have a VAT rate',
    );
  }
}

// The rows to store for an entry: the entered lines at their net amount with
// their VAT amount, followed by the VAT rows they generate on the company's
// VAT accounts (none when automatic VAT is off).
async function buildStoredLines(
  tx: Prisma.TransactionClient,
  companyId: string,
  entered: JournalEntryLineInput[],
  vat: VatHandling,
) {
  const vatLines = await resolveVatAccounts(tx, companyId, vatLinesOf(entered, vat));
  return [
    ...entered.map((line) => {
      const split = splitVat(line, vat.basis);
      return {
        accountId: line.accountId,
        amount: split.net,
        description: line.description,
        vatRate: line.vatRate,
        vatAmount: split.vat,
        type: line.type,
        costCenterId: line.costCenterId ?? null,
        isVat: false,
      };
    }),
    ...vatLines,
  ];
}

// A VAT row carries no VAT rate or VAT amount of its own, and keeps the cost
// center of the line it was computed from (already checked to be the
// company's, with the entered lines).
async function resolveVatAccounts(
  tx: Prisma.TransactionClient,
  companyId: string,
  vatLines: GeneratedVatLine[],
) {
  if (vatLines.length === 0) return [];
  const chart = await tx.chartOfAccounts.findUnique({
    where: { companyId },
    select: { vatReceivableAccountId: true, vatPayableAccountId: true },
  });
  return vatLines.map((line) => {
    const accountId =
      line.vatAccount === 'receivable' ? chart?.vatReceivableAccountId : chart?.vatPayableAccountId;
    if (!accountId) {
      throw AppError.badRequest(
        `VAT ${line.vatAccount} account is not set in the chart of accounts`,
      );
    }
    return {
      accountId,
      amount: line.amount,
      description: line.description,
      vatRate: 0,
      vatAmount: 0,
      type: line.type,
      costCenterId: line.costCenterId,
      isVat: true,
    };
  });
}

// Allocates the next voucher number for the company + voucher type series.
// The native INSERT ... ON CONFLICT DO UPDATE is atomic and its row lock
// serializes concurrent allocations; numbers are never reused even if the
// entry that consumed one is later deleted.
async function allocateVoucherNumber(
  tx: Prisma.TransactionClient,
  companyId: string,
  voucherType: VoucherType,
): Promise<number> {
  const counter = await tx.voucherCounter.upsert({
    where: { companyId_voucherType: { companyId, voucherType } },
    create: { companyId, voucherType, nextNumber: 2 },
    update: { nextNumber: { increment: 1 } },
  });
  return counter.nextNumber - 1;
}

async function findEntry(tx: Prisma.TransactionClient, companyId: string, entryId: string) {
  const entry = await tx.journalEntry.findFirst({
    where: { id: entryId, companyId },
    include: {
      purchaseInvoice: { select: { id: true } },
      salesInvoice: { select: { id: true } },
    },
  });
  if (!entry) throw AppError.notFound('Journal entry not found');
  return entry;
}

// The entry of an approved purchase invoice or a sent sales invoice is the
// invoice's: changing it here would set the books and the invoice apart. A
// purchase invoice's changes only through the invoice (see
// purchase-invoice.service.ts); a sales invoice's not at all, since a sent
// invoice is corrected with a credit note (see sales-invoice.service.ts).
function assertNotInvoiceEntry(entry: {
  purchaseInvoice: { id: string } | null;
  salesInvoice: { id: string } | null;
}): void {
  if (entry.purchaseInvoice) {
    throw AppError.conflict('The entry is booked from a purchase invoice; change the invoice instead');
  }
  if (entry.salesInvoice) {
    throw AppError.conflict(
      'The entry is booked from a sales invoice; correct it with a credit note instead',
    );
  }
}

// Creates an entry in the caller's transaction, so that whatever books it (an
// approved purchase invoice, a sent sales invoice) is written in the same one.
// The fiscal guard runs in that transaction too, as its contract requires.
export async function createJournalEntryInTx(
  tx: Prisma.TransactionClient,
  companyId: string,
  userId: string,
  input: CreateJournalEntryInput,
) {
  const vat = vatHandlingOf(input);
  validateLinesBalance(input.lines, vat);
  const date = normalizeToUtcDate(input.date);

  await assertDateBookable(companyId, date, tx);
  await assertAccountsInCompany(tx, companyId, [
    input.accountId,
    ...input.lines.map((l) => l.accountId),
  ]);
  await assertCostCentersInCompany(tx, companyId, input.lines);
  let bankStatementId = input.bankStatementId;
  if (input.bankStatementLineId) {
    bankStatementId = await assertLineBookable(
      tx,
      companyId,
      input.bankStatementLineId,
      bankStatementId,
    );
  } else if (bankStatementId) {
    await assertBankStatementInCompany(tx, companyId, bankStatementId);
  }
  await assertVatAllowed(tx, companyId, input.lines);
  const lines = await buildStoredLines(tx, companyId, input.lines, vat);
  const voucherNumber = await allocateVoucherNumber(tx, companyId, input.voucherType);
  const entry = await tx.journalEntry.create({
    data: {
      companyId,
      createdById: userId,
      voucherType: input.voucherType,
      voucherNumber,
      date,
      description: input.description,
      accountId: input.accountId,
      bankStatementId: bankStatementId ?? null,
      lines: { create: lines },
    },
    include: withLines,
  });
  if (input.bankStatementLineId) {
    // Only while still unbooked: of two bookings of the same transaction
    // at once, the second finds it taken and is rolled back.
    const linked = await tx.bankStatementLine.updateMany({
      where: { id: input.bankStatementLineId, journalEntryId: null },
      data: { journalEntryId: entry.id },
    });
    if (linked.count !== 1) throw AppError.conflict('The transaction is already booked');
  }
  return entry;
}

// Changes an entry in the caller's transaction. Full replace: lines are
// swapped wholesale, which keeps the API simple and avoids per-line diffing.
// The VAT rows go with them and are generated anew. The caller checks the
// balance first (validateLinesBalance).
async function updateJournalEntryInTx(
  tx: Prisma.TransactionClient,
  companyId: string,
  entryId: string,
  input: UpdateJournalEntryInput,
) {
  const vat = vatHandlingOf(input);
  const newDate = normalizeToUtcDate(input.date);
  const entry = await findEntry(tx, companyId, entryId);
  assertNotInvoiceEntry(entry);
  await assertEntryEditable(companyId, entry.date, tx);
  if (newDate.getTime() !== normalizeToUtcDate(entry.date).getTime()) {
    await assertDateBookable(companyId, newDate, tx);
  }
  await assertAccountsInCompany(tx, companyId, [
    input.accountId,
    ...input.lines.map((l) => l.accountId),
  ]);
  await assertCostCentersInCompany(tx, companyId, input.lines);
  await assertVatAllowed(tx, companyId, input.lines);
  const lines = await buildStoredLines(tx, companyId, input.lines, vat);
  await tx.journalEntryLine.deleteMany({ where: { journalEntryId: entry.id } });
  return tx.journalEntry.update({
    where: { id: entry.id },
    data: {
      date: newDate,
      description: input.description,
      accountId: input.accountId,
      lines: { create: lines },
    },
    include: withLines,
  });
}

// Deletes an entry in the caller's transaction, while its date may still be
// changed. The purchase invoice service uses this to take back the entry of an
// invoice it reopens, having first cleared the invoice's link to it.
export async function removeJournalEntryInTx(
  tx: Prisma.TransactionClient,
  companyId: string,
  entryId: string,
): Promise<void> {
  const entry = await findEntry(tx, companyId, entryId);
  await deleteEntry(tx, companyId, entry);
}

async function deleteEntry(
  tx: Prisma.TransactionClient,
  companyId: string,
  entry: { id: string; date: Date },
): Promise<void> {
  await assertEntryEditable(companyId, entry.date, tx);
  // Lines have no DB cascade. The entry's files are not deleted with it:
  // the database unlinks them (StoredFile.journalEntryId, SetNull) and
  // they stay with the company.
  await tx.journalEntryLine.deleteMany({ where: { journalEntryId: entry.id } });
  await tx.journalEntry.delete({ where: { id: entry.id } });
}

export const journalEntryService = {
  async create(companyId: string, userId: string, input: CreateJournalEntryInput) {
    return prisma.$transaction((tx) => createJournalEntryInTx(tx, companyId, userId, input));
  },

  // A new entry with its documents: the entry and all of its files are stored,
  // or none of them. What can be checked cheaply is checked before the files
  // are uploaded, so that they are not stored only to be refused; the rest is
  // checked again in the transaction, as for any entry.
  async createWithFiles(
    companyId: string,
    userId: string,
    input: CreateJournalEntryInput,
    files: Omit<UploadFileInput, 'journalEntryId'>[],
  ) {
    validateLinesBalance(input.lines, vatHandlingOf(input));
    await assertDateBookable(companyId, normalizeToUtcDate(input.date), prisma);
    return storeFiles(companyId, userId, files, async (tx, stored) => {
      const entry = await createJournalEntryInTx(tx, companyId, userId, input);
      await tx.storedFile.updateMany({
        where: { companyId, id: { in: stored.map((f) => f.id) } },
        data: { journalEntryId: entry.id },
      });
      return { entry, files: stored.map((f) => ({ ...f, journalEntryId: entry.id })) };
    });
  },

  async list(companyId: string, filter: ListJournalEntriesFilter) {
    const where: Prisma.JournalEntryWhereInput = { companyId };
    if (filter.from || filter.to) {
      where.date = {
        ...(filter.from ? { gte: filter.from } : {}),
        // Inclusive end date: entry dates are timestamps, so use < to + 1 day.
        ...(filter.to ? { lt: addDays(filter.to, 1) } : {}),
      };
    }
    if (filter.voucherType) where.voucherType = filter.voucherType;
    if (filter.bankStatementId) where.bankStatementId = filter.bankStatementId;

    const [entries, total] = await prisma.$transaction([
      prisma.journalEntry.findMany({
        where,
        orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
        take: filter.take,
        skip: filter.skip,
        include: withLines,
      }),
      prisma.journalEntry.count({ where }),
    ]);
    return { entries, total };
  },

  // With the invoice the entry was booked from, if any: such an entry is
  // changed only through its invoice (assertNotInvoiceEntry).
  async getById(companyId: string, entryId: string) {
    const entry = await prisma.journalEntry.findFirst({
      where: { id: entryId, companyId },
      include: {
        ...withLines,
        purchaseInvoice: { select: { id: true } },
        salesInvoice: { select: { id: true } },
      },
    });
    if (!entry) throw AppError.notFound('Journal entry not found');
    return entry;
  },

  // Full replace of the entry's details and lines (updateJournalEntryInTx).
  async update(companyId: string, entryId: string, input: UpdateJournalEntryInput) {
    validateLinesBalance(input.lines, vatHandlingOf(input));
    return prisma.$transaction((tx) => updateJournalEntryInTx(tx, companyId, entryId, input));
  },

  // A change of an entry together with its documents: files added and files
  // removed (which must be the entry's own, 404 otherwise). All of it is
  // stored, or none. What can be checked cheaply (the balance, the entry
  // itself and whether it may be changed) is checked before the new files are
  // uploaded; all of it is checked again in the transaction. The removed
  // files' objects are deleted as the transaction's last step, as for any
  // file: a storage failure rolls the change back. (Of several, those deleted
  // before the failure stay deleted, and their rows then answer 404.)
  async updateWithFiles(
    companyId: string,
    userId: string,
    entryId: string,
    input: UpdateJournalEntryInput,
    files: Omit<UploadFileInput, 'journalEntryId'>[],
    removeFileIds: string[],
  ) {
    validateLinesBalance(input.lines, vatHandlingOf(input));
    const current = await findEntry(prisma, companyId, entryId);
    assertNotInvoiceEntry(current);
    await assertEntryEditable(companyId, current.date, prisma);

    const toRemove = [...new Set(removeFileIds)];
    return storeFiles(companyId, userId, files, async (tx, stored) => {
      const entry = await updateJournalEntryInTx(tx, companyId, entryId, input);
      const removed = await tx.storedFile.findMany({
        where: { id: { in: toRemove }, companyId, journalEntryId: entry.id },
        select: { id: true, storageKey: true },
      });
      if (removed.length !== toRemove.length) throw AppError.notFound('File not found');
      if (stored.length > 0) {
        await tx.storedFile.updateMany({
          where: { companyId, id: { in: stored.map((f) => f.id) } },
          data: { journalEntryId: entry.id },
        });
      }
      if (removed.length > 0) {
        await tx.storedFile.deleteMany({ where: { companyId, id: { in: toRemove } } });
      }
      const entryFiles = await tx.storedFile.findMany({
        where: { companyId, journalEntryId: entry.id },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      for (const file of removed) await objectStorage.delete(companyId, file.storageKey);
      return { entry, files: entryFiles };
    });
  },

  async remove(companyId: string, entryId: string): Promise<void> {
    await prisma.$transaction(async (tx) => {
      const entry = await findEntry(tx, companyId, entryId);
      assertNotInvoiceEntry(entry);
      await deleteEntry(tx, companyId, entry);
    });
  },
};
