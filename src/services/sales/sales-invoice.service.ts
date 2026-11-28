import type {
  Prisma,
  SalesInvoiceKind,
  SalesInvoiceStatus,
} from '../../generated/prisma/client';
import { prisma } from '../../lib/prisma';
import { AppError } from '../../lib/AppError';
import { addDays, normalizeToUtcDate } from '../../lib/dateOnly';
import { centsFromText, fromCents, toCents } from '../../lib/money';
import { finnishReference, normalizePaymentReference } from '../../lib/paymentReference';
import {
  finnishVatNumberOf,
  isValidFinnishBusinessId,
  normalizeFinnishBusinessId,
} from '../../lib/businessId';
import {
  buildSalesEntry,
  computeRow,
  invoiceTotals,
  remainingCreditCents,
  vatReasonProblem,
  type SalesVatReason,
} from '../../lib/salesInvoice';
import {
  assertAccountsInCompany,
  assertCostCentersInCompany,
  assertVatAllowed,
  createJournalEntryInTx,
} from '../accounting/journal-entry.service';
import { companySettingsService } from '../company/company-settings.service';
import { salesSettingsService, takeInvoiceNumber } from './sales-settings.service';

// A company's sales invoices (myyntilaskut) and credit notes (hyvityslaskut).
// An invoice is a draft until it is sent: a draft has no number and is not in
// the books, so it can be changed and deleted freely. Sending it takes the
// next number of the series, freezes the buyer's and the seller's details on
// it and books a SALES entry from its rows (see lib/salesInvoice.ts) on its
// invoice date. A sent invoice is never changed, reopened or deleted: it is
// corrected with a credit note, a draft made from it (createCreditNote) that
// books the same the other way round when sent.
//
// Every change reads the invoice's status under a row lock (lockInvoice), so
// of two changes at once the second sees what the first did.

export interface SalesInvoiceLineInput {
  description: string;
  quantity: number;
  unit: string;
  // Net of VAT.
  unitPrice: number;
  discountPercent: number;
  vatRate: number;
  vatReason: SalesVatReason | null;
  accountId: string;
  costCenterId: string | null;
}

export interface SalesInvoiceInput {
  customerId: string;
  invoiceDate: Date;
  deliveryDate: Date | null;
  // Left out (undefined): the customer's term, else the sales settings'; for a
  // credit note, 0.
  paymentTermDays?: number | undefined;
  // Left out: the sales settings' rate; for a credit note, 0.
  penaltyInterestRate?: number | undefined;
  // Left out: the sales settings' default bank account. Null: none (yet).
  bankAccountId?: string | null | undefined;
  buyerReference: string | null;
  description: string;
  lines: SalesInvoiceLineInput[];
}

export interface CreditNoteInput {
  invoiceDate: Date;
}

// The columns the list can be sorted by.
export const SALES_INVOICE_SORT_FIELDS = [
  'invoiceNumber',
  'customer',
  'invoiceDate',
  'dueDate',
  'totalAmount',
  'status',
] as const;
export type SalesInvoiceSortField = (typeof SALES_INVOICE_SORT_FIELDS)[number];

export interface ListSalesInvoicesFilter {
  // Any of these; all statuses when empty or left out.
  statuses?: SalesInvoiceStatus[] | undefined;
  kind?: SalesInvoiceKind | undefined;
  customerId?: string | undefined;
  // Both ends of each range are inclusive.
  invoiceDateFrom?: Date | undefined;
  invoiceDateTo?: Date | undefined;
  dueFrom?: Date | undefined;
  dueTo?: Date | undefined;
  // Matched against the invoice number, the customer's name, the payment
  // reference and the total (see searchConditions).
  search?: string | undefined;
  // By invoice date, newest first, when left out.
  sort?: SalesInvoiceSortField | undefined;
  order?: Prisma.SortOrder | undefined;
  take: number;
  skip: number;
}

export type SalesInvoiceStatusChange = { status: 'SENT' } | { status: 'PAID'; paymentDate: Date };

// What a list row shows: the customer and the rows (for the totals). No more:
// the list is read in a transaction (with its count), and a third relation
// there makes Prisma run two queries at once on its single connection, which
// pg deprecates.
const withSummary = {
  customer: { select: { id: true, name: true } },
  lines: { orderBy: { position: 'asc' } },
} satisfies Prisma.SalesInvoiceInclude;

const withDetails = {
  ...withSummary,
  creditedInvoice: { select: { id: true, invoiceNumber: true } },
  creditNotes: {
    select: { id: true, invoiceNumber: true, status: true, invoiceDate: true, totalAmount: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  },
} satisfies Prisma.SalesInvoiceInclude;

export type SalesInvoiceSummary = Prisma.SalesInvoiceGetPayload<{
  include: typeof withSummary;
}>;

export type SalesInvoiceWithDetails = Prisma.SalesInvoiceGetPayload<{
  include: typeof withDetails;
}>;

// The invoice with its details, read once a change has been committed. Never
// inside a transaction: Prisma fetches the rows and the credit notes at once,
// and a transaction's single connection would have to queue one of the
// queries.
function readInvoice(id: string) {
  return prisma.salesInvoice.findUniqueOrThrow({ where: { id }, include: withDetails });
}

// Which status an invoice may move to from which, by kind. Sending books it;
// the paid mark comes and goes. CREDITED is reached only by sending credit
// notes that credit all of an invoice. A credit note is not paid.
const TRANSITIONS: Record<
  SalesInvoiceKind,
  Record<SalesInvoiceStatus, readonly SalesInvoiceStatus[]>
> = {
  INVOICE: { DRAFT: ['SENT'], SENT: ['PAID'], PAID: ['SENT'], CREDITED: [] },
  CREDIT_NOTE: { DRAFT: ['SENT'], SENT: [], PAID: [], CREDITED: [] },
};

function invoiceNotFound(): AppError {
  return AppError.notFound('Sales invoice not found');
}

interface LockedInvoice {
  status: SalesInvoiceStatus;
  kind: SalesInvoiceKind;
  creditedInvoiceId: string | null;
}

// Locks the invoice's row for the rest of the transaction. The company is in
// the query: another company's invoice is as good as nonexistent.
async function lockInvoice(
  tx: Prisma.TransactionClient,
  companyId: string,
  id: string,
): Promise<LockedInvoice> {
  const [row] = await tx.$queryRaw<LockedInvoice[]>`
    SELECT "status"::text AS "status", "kind"::text AS "kind", "creditedInvoiceId"
    FROM "SalesInvoice"
    WHERE "id" = ${id} AND "companyId" = ${companyId} FOR UPDATE`;
  if (!row) throw invoiceNotFound();
  return row;
}

// Only a draft is changed or deleted: a sent invoice is in the books and with
// the customer as it is.
function assertDraft(status: SalesInvoiceStatus): void {
  if (status !== 'DRAFT') {
    throw AppError.conflict('A sent sales invoice cannot be changed; correct it with a credit note');
  }
}

// What the invoice refers to must be the company's own, a company that is not
// VAT-registered charges no VAT, and a 0 % row of one that is says why.
async function assertReferencesValid(
  tx: Prisma.TransactionClient,
  companyId: string,
  input: SalesInvoiceInput,
): Promise<void> {
  const customer = await tx.customer.count({ where: { id: input.customerId, companyId } });
  if (customer === 0) throw AppError.badRequest('Customer does not exist in this company');
  if (input.bankAccountId) {
    const bankAccount = await tx.bankAccount.count({
      where: { id: input.bankAccountId, companyId },
    });
    if (bankAccount === 0) throw AppError.badRequest('Bank account does not exist in this company');
  }
  await assertAccountsInCompany(
    tx,
    companyId,
    input.lines.map((l) => l.accountId),
  );
  await assertCostCentersInCompany(tx, companyId, input.lines);
  await assertVatAllowed(tx, companyId, input.lines);
  const { vatRegistered } = await companySettingsService.get(companyId, tx);
  const problem = vatReasonProblem(input.lines, vatRegistered);
  if (problem) throw AppError.badRequest(problem);
}

// Rows are stored with their computed net amount and VAT. A row must come to
// something: a journal entry line can't be zero.
function storedLines(companyId: string, input: SalesInvoiceInput) {
  return input.lines.map((line, position) => {
    const { amount, vatAmount } = computeRow(line);
    if (amount <= 0) {
      throw AppError.badRequest(`Row ${position + 1}: the row's amount must be positive`);
    }
    return {
      companyId,
      position,
      description: line.description,
      quantity: line.quantity,
      unit: line.unit,
      unitPrice: line.unitPrice,
      discountPercent: line.discountPercent,
      vatRate: line.vatRate,
      vatReason: line.vatReason,
      accountId: line.accountId,
      costCenterId: line.costCenterId,
      amount,
      vatAmount,
    };
  });
}

// The invoice's own columns, with what was left out filled in from the
// customer and the sales settings, and the due date and the total derived.
async function invoiceColumns(
  tx: Prisma.TransactionClient,
  companyId: string,
  kind: SalesInvoiceKind,
  input: SalesInvoiceInput,
  lines: readonly { amount: number; vatAmount: number }[],
) {
  const settings = await salesSettingsService.get(companyId, tx);
  let paymentTermDays = input.paymentTermDays;
  if (paymentTermDays === undefined) {
    if (kind === 'CREDIT_NOTE') {
      paymentTermDays = 0;
    } else {
      const customer = await tx.customer.findUniqueOrThrow({
        where: { id: input.customerId },
        select: { paymentTermDays: true },
      });
      paymentTermDays = customer.paymentTermDays ?? settings.defaultPaymentTermDays;
    }
  }
  const penaltyInterestRate =
    input.penaltyInterestRate ?? (kind === 'CREDIT_NOTE' ? 0 : settings.penaltyInterestRate);
  const bankAccountId =
    input.bankAccountId !== undefined ? input.bankAccountId : settings.defaultBankAccountId;
  const invoiceDate = normalizeToUtcDate(input.invoiceDate);
  return {
    customerId: input.customerId,
    invoiceDate,
    deliveryDate: input.deliveryDate ? normalizeToUtcDate(input.deliveryDate) : null,
    dueDate: addDays(invoiceDate, paymentTermDays),
    paymentTermDays,
    penaltyInterestRate,
    bankAccountId,
    buyerReference: input.buyerReference,
    description: input.description,
    totalAmount: invoiceTotals(lines).gross,
  };
}

// The search text matches an invoice whose number it is, whose customer's
// name contains it, whose payment reference contains it once written the way
// references are stored, or, when it reads as an amount, whose total is that
// amount.
function searchConditions(search: string): Prisma.SalesInvoiceWhereInput[] {
  const conditions: Prisma.SalesInvoiceWhereInput[] = [
    { customer: { name: { contains: search, mode: 'insensitive' } } },
  ];
  if (/^\d{1,9}$/.test(search)) conditions.push({ invoiceNumber: Number(search) });
  const reference = normalizePaymentReference(search);
  if (reference) conditions.push({ paymentReference: { contains: reference } });
  const cents = centsFromText(search);
  // Within half a cent either way: the totals are floats.
  if (cents !== null) {
    conditions.push({ totalAmount: { gte: (cents - 0.5) / 100, lt: (cents + 0.5) / 100 } });
  }
  return conditions;
}

// The invoice's dates are date-only columns, so both ends compare as days.
function dayRange(from: Date | undefined, to: Date | undefined): Prisma.DateTimeFilter {
  return { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) };
}

function sortOrder(
  field: SalesInvoiceSortField,
  order: Prisma.SortOrder,
): Prisma.SalesInvoiceOrderByWithRelationInput {
  switch (field) {
    case 'customer':
      return { customer: { name: order } };
    case 'invoiceNumber':
      // Drafts, which have no number yet, come last either way.
      return { invoiceNumber: { sort: order, nulls: 'last' } };
    default:
      // The statuses sort in the enum's order: DRAFT, SENT, PAID, CREDITED.
      return { [field]: order };
  }
}

// The seller's VAT number is the one the company's business ID gives, while it
// is VAT-registered.
function sellerVatNumber(businessId: string, vatRegistered: boolean): string | null {
  if (!vatRegistered) return null;
  const normalized = normalizeFinnishBusinessId(businessId);
  return isValidFinnishBusinessId(normalized) ? finnishVatNumberOf(normalized) : null;
}

// How much of a sent invoice credit notes may still credit, in cents, with the
// invoice locked so that two credit notes sent at once can't both take the
// same remainder.
async function lockRemainingCredit(
  tx: Prisma.TransactionClient,
  companyId: string,
  invoiceId: string,
): Promise<number> {
  const original = await lockInvoice(tx, companyId, invoiceId);
  if (original.status === 'CREDITED') {
    throw AppError.conflict('The invoice is already credited in full');
  }
  // One after the other: the transaction has a single connection.
  const invoice = await tx.salesInvoice.findUniqueOrThrow({
    where: { id: invoiceId },
    select: { totalAmount: true },
  });
  const sent = await tx.salesInvoice.findMany({
    where: { creditedInvoiceId: invoiceId, status: { not: 'DRAFT' } },
    select: { totalAmount: true },
  });
  return remainingCreditCents(
    invoice.totalAmount,
    sent.map((s) => s.totalAmount),
  );
}

// Sends the invoice: checks it can go, takes its number, freezes the buyer's
// and the seller's details and books its entry, all in the caller's
// transaction — so an entry the fiscal guards refuse (a closed period) rolls
// the number back too and the series keeps no gap. Returns the columns to
// write.
async function sendInvoice(
  tx: Prisma.TransactionClient,
  companyId: string,
  userId: string,
  id: string,
  locked: LockedInvoice,
): Promise<Prisma.SalesInvoiceUncheckedUpdateInput> {
  // One relation per query, one query after another: the transaction has a
  // single connection.
  const invoice = await tx.salesInvoice.findUniqueOrThrow({
    where: { id },
    include: { lines: { orderBy: { position: 'asc' } } },
  });
  if (invoice.lines.length === 0) {
    throw AppError.badRequest('A sales invoice needs at least one row to be sent');
  }
  const customer = await tx.customer.findUniqueOrThrow({ where: { id: invoice.customerId } });
  const bankAccount = invoice.bankAccountId
    ? await tx.bankAccount.findUnique({ where: { id: invoice.bankAccountId } })
    : null;
  if (locked.kind === 'INVOICE' && !bankAccount) {
    throw AppError.badRequest('A sales invoice needs a bank account to be paid to');
  }
  if (bankAccount && !bankAccount.isActive) {
    throw AppError.badRequest('The invoice\'s bank account is not in use');
  }
  const chart = await tx.chartOfAccounts.findUnique({
    where: { companyId },
    select: { tradeReceivablesAccountId: true },
  });
  if (!chart?.tradeReceivablesAccountId) {
    throw AppError.badRequest('Trade receivables account is not set in the chart of accounts');
  }
  const { vatRegistered } = await companySettingsService.get(companyId, tx);
  await assertVatAllowed(tx, companyId, invoice.lines);
  const problem = vatReasonProblem(invoice.lines, vatRegistered, customer);
  if (problem) throw AppError.badRequest(problem);

  // A credit note credits no more than is left of its invoice.
  let creditsInFull = false;
  if (locked.creditedInvoiceId) {
    const remaining = await lockRemainingCredit(tx, companyId, locked.creditedInvoiceId);
    const amount = toCents(invoice.totalAmount);
    if (amount > remaining) {
      throw AppError.badRequest(
        `The credit note comes to ${invoice.totalAmount.toFixed(2)}, more than the ${fromCents(remaining).toFixed(2)} left to credit`,
      );
    }
    creditsInFull = amount === remaining;
  }

  const invoiceNumber = await takeInvoiceNumber(tx, companyId);
  const company = await tx.company.findUniqueOrThrow({
    where: { id: companyId },
    select: {
      name: true,
      businessId: true,
      billingAddress: true,
      billingPostalCode: true,
      billingCity: true,
      billingCountry: true,
    },
  });
  const entry = await createJournalEntryInTx(
    tx,
    companyId,
    userId,
    buildSalesEntry(
      {
        kind: locked.kind,
        invoiceNumber,
        invoiceDate: invoice.invoiceDate,
        description: invoice.description,
        lines: invoice.lines,
      },
      customer.name,
      chart.tradeReceivablesAccountId,
    ),
  );
  if (creditsInFull) {
    await tx.salesInvoice.update({
      where: { id: locked.creditedInvoiceId! },
      data: { status: 'CREDITED' },
    });
  }
  return {
    status: 'SENT',
    invoiceNumber,
    paymentReference: locked.kind === 'INVOICE' ? finnishReference(String(invoiceNumber)) : null,
    iban: bankAccount?.iban ?? null,
    bic: bankAccount?.bic ?? null,
    buyerName: customer.name,
    buyerBusinessId: customer.businessId,
    buyerVatNumber: customer.vatNumber,
    buyerStreetAddress: customer.streetAddress,
    buyerPostalCode: customer.postalCode,
    buyerCity: customer.city,
    buyerCountry: customer.country,
    sellerName: company.name,
    sellerBusinessId: company.businessId,
    sellerVatNumber: sellerVatNumber(company.businessId, vatRegistered),
    sellerStreetAddress: company.billingAddress,
    sellerPostalCode: company.billingPostalCode,
    sellerCity: company.billingCity,
    sellerCountry: company.billingCountry,
    journalEntryId: entry.id,
    issuedById: userId,
    issuedAt: new Date(),
  };
}

export const salesInvoiceService = {
  // A new invoice is a draft, and may have no rows yet; it is sent only with
  // some. Credit notes are made from the invoice they credit
  // (createCreditNote), not here.
  async create(companyId: string, userId: string, input: SalesInvoiceInput) {
    const id = await prisma.$transaction(async (tx) => {
      await assertReferencesValid(tx, companyId, input);
      const lines = storedLines(companyId, input);
      const created = await tx.salesInvoice.create({
        data: {
          companyId,
          kind: 'INVOICE',
          createdById: userId,
          ...(await invoiceColumns(tx, companyId, 'INVOICE', input, lines)),
          lines: { create: lines },
        },
        select: { id: true },
      });
      return created.id;
    });
    return readInvoice(id);
  },

  async list(companyId: string, filter: ListSalesInvoicesFilter) {
    const where: Prisma.SalesInvoiceWhereInput = { companyId };
    if (filter.statuses?.length) where.status = { in: filter.statuses };
    if (filter.kind) where.kind = filter.kind;
    if (filter.customerId) where.customerId = filter.customerId;
    if (filter.invoiceDateFrom || filter.invoiceDateTo) {
      where.invoiceDate = dayRange(filter.invoiceDateFrom, filter.invoiceDateTo);
    }
    if (filter.dueFrom || filter.dueTo) where.dueDate = dayRange(filter.dueFrom, filter.dueTo);
    if (filter.search) where.OR = searchConditions(filter.search);

    // Then the latest entered first, then by id: the same invoices on the same
    // page each time.
    const orderBy: Prisma.SalesInvoiceOrderByWithRelationInput[] = [
      sortOrder(filter.sort ?? 'invoiceDate', filter.order ?? (filter.sort ? 'asc' : 'desc')),
      { createdAt: 'desc' },
      { id: 'asc' },
    ];

    const [invoices, total] = await prisma.$transaction([
      prisma.salesInvoice.findMany({
        where,
        orderBy,
        take: filter.take,
        skip: filter.skip,
        include: withSummary,
      }),
      prisma.salesInvoice.count({ where }),
    ]);
    return { invoices, total };
  },

  async getById(companyId: string, id: string) {
    const invoice = await prisma.salesInvoice.findFirst({
      where: { id, companyId },
      include: withDetails,
    });
    if (!invoice) throw invoiceNotFound();
    return invoice;
  },

  // Full replace of a draft, rows swapped wholesale like a journal entry's
  // lines. A credit note stays with its invoice's customer.
  async update(companyId: string, id: string, input: SalesInvoiceInput) {
    await prisma.$transaction(async (tx) => {
      const locked = await lockInvoice(tx, companyId, id);
      assertDraft(locked.status);
      if (locked.creditedInvoiceId) {
        const original = await tx.salesInvoice.findUniqueOrThrow({
          where: { id: locked.creditedInvoiceId },
          select: { customerId: true },
        });
        if (original.customerId !== input.customerId) {
          throw AppError.badRequest('A credit note is to the customer of the invoice it credits');
        }
      }
      await assertReferencesValid(tx, companyId, input);
      const lines = storedLines(companyId, input);
      await tx.salesInvoiceLine.deleteMany({ where: { salesInvoiceId: id } });
      await tx.salesInvoice.update({
        where: { id },
        data: {
          ...(await invoiceColumns(tx, companyId, locked.kind, input, lines)),
          lines: { create: lines },
        },
      });
    });
    return readInvoice(id);
  },

  // Only a draft goes: a sent invoice's number and entry stay, and it is
  // credited instead. Its rows go with it.
  async remove(companyId: string, id: string): Promise<void> {
    await prisma.$transaction(async (tx) => {
      const locked = await lockInvoice(tx, companyId, id);
      if (locked.status !== 'DRAFT') {
        throw AppError.conflict('A sent sales invoice cannot be deleted; credit it instead');
      }
      await tx.salesInvoice.delete({ where: { id } });
    });
  },

  // A draft credit note for a sent invoice, to its customer, with the
  // invoice's rows. It can be edited (say, down to the rows being credited)
  // before it is sent; sending it checks it credits no more than is left.
  async createCreditNote(companyId: string, userId: string, id: string, input: CreditNoteInput) {
    const creditNoteId = await prisma.$transaction(async (tx) => {
      const locked = await lockInvoice(tx, companyId, id);
      if (locked.kind !== 'INVOICE') {
        throw AppError.conflict('A credit note cannot be credited');
      }
      if (locked.status === 'DRAFT') {
        throw AppError.conflict('A draft is changed or deleted, not credited');
      }
      if (locked.status === 'CREDITED') {
        throw AppError.conflict('The invoice is already credited in full');
      }
      const invoice = await tx.salesInvoice.findUniqueOrThrow({
        where: { id },
        include: { lines: { orderBy: { position: 'asc' } } },
      });
      const created = await tx.salesInvoice.create({
        data: {
          companyId,
          kind: 'CREDIT_NOTE',
          creditedInvoiceId: id,
          createdById: userId,
          customerId: invoice.customerId,
          invoiceDate: normalizeToUtcDate(input.invoiceDate),
          deliveryDate: invoice.deliveryDate,
          dueDate: normalizeToUtcDate(input.invoiceDate),
          paymentTermDays: 0,
          penaltyInterestRate: 0,
          bankAccountId: invoice.bankAccountId,
          buyerReference: invoice.buyerReference,
          description: invoice.description,
          totalAmount: invoice.totalAmount,
          lines: {
            create: invoice.lines.map((line) => ({
              companyId,
              position: line.position,
              description: line.description,
              quantity: line.quantity,
              unit: line.unit,
              unitPrice: line.unitPrice,
              discountPercent: line.discountPercent,
              vatRate: line.vatRate,
              vatReason: line.vatReason,
              accountId: line.accountId,
              costCenterId: line.costCenterId,
              amount: line.amount,
              vatAmount: line.vatAmount,
            })),
          },
        },
        select: { id: true },
      });
      return created.id;
    });
    return readInvoice(creditNoteId);
  },

  async setStatus(
    companyId: string,
    userId: string,
    id: string,
    change: SalesInvoiceStatusChange,
  ) {
    await prisma.$transaction(async (tx) => {
      const locked = await lockInvoice(tx, companyId, id);
      const from = locked.status;
      const to = change.status;
      if (!TRANSITIONS[locked.kind][from].includes(to)) {
        const what = locked.kind === 'INVOICE' ? 'A sales invoice' : 'A credit note';
        throw AppError.conflict(`${what} that is ${from} cannot be changed to ${to}`);
      }
      let data: Prisma.SalesInvoiceUncheckedUpdateInput;
      if (change.status === 'PAID') {
        data = {
          status: to,
          paidById: userId,
          paidAt: new Date(),
          paymentDate: normalizeToUtcDate(change.paymentDate),
        };
      } else if (from === 'DRAFT') {
        data = await sendInvoice(tx, companyId, userId, id, locked);
      } else {
        // PAID -> SENT: the payment mark comes off.
        data = { status: to, paidById: null, paidAt: null, paymentDate: null };
      }
      await tx.salesInvoice.update({ where: { id }, data });
    });
    return readInvoice(id);
  },
};
