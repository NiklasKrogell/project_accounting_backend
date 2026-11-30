import { Prisma } from '../../generated/prisma/client';
import type {
  CompanySizeClass,
  FiscalYear,
  SignatoryRole,
  VoucherType,
} from '../../generated/prisma/client';
import { prisma } from '../../lib/prisma';
import { AppError } from '../../lib/AppError';
import { acquireFiscalWriteLock } from '../../lib/companyLock';
import { objectStorage } from '../../lib/objectStorage';
import { renderStatementPdf } from '../../lib/statements/pdf/statementPdf';
import { renderIxbrl } from '../../lib/statements/ixbrl/renderIxbrl';
import { taxonomyFor } from '../../lib/statements/ixbrl/taxonomy';
import { storeGeneratedFile } from '../files/stored-file.service';
import { addDays, formatDateOnly } from '../../lib/dateOnly';
import { toCents } from '../../lib/money';
import type { BalanceSheet } from '../../lib/balanceSheet';
import type { IncomeStatement } from '../../lib/incomeStatement';
import {
  STATEMENT_DOCUMENT_VERSION,
  buildStatementDocument,
  type StatementDocument,
} from '../../lib/statements/buildStatementDocument';
import {
  NOTES_CATALOG,
  buildDocumentNotes,
  defaultNotes,
  missingNotes,
  type NoteKey,
  type NotesContent,
} from '../../lib/statements/notesCatalog';
import { suggestSizeClass } from '../../lib/statements/sizeClass';
import { balanceSheetService } from '../reports/balance-sheet.service';
import { incomeStatementService } from '../reports/income-statement.service';

// Financial statements (tilinpäätös), one per fiscal year. A draft is built
// from the ledger whenever it is read; what stands between it and finalizing
// is listed as `problems`. Only limited companies (oy) for now.
//
// Everything is scoped by the company: a statement, a fiscal year or a file
// of another company is "not found".

export type StatementProblem =
  | { code: 'LEGAL_FORM' }
  | { code: 'DOMICILE_MISSING' }
  | { code: 'FISCAL_YEAR_OPEN' }
  | { code: 'NO_COMPARISON_YEAR' }
  | { code: 'UNCLASSIFIED_ACCOUNTS'; accounts: string[] }
  | { code: 'UNALLOCATED'; items: string[] }
  | { code: 'BALANCE_SHEET_DIFFERENCE'; cents: number }
  | { code: 'MISSING_NOTES'; notes: NoteKey[] }
  | { code: 'NO_SIGNATORIES' };

// Not in the way of finalizing, but worth a look.
export type StatementWarning = { code: 'SIZE_CLASS'; suggested: 'SMALL' | 'LARGER' };

export interface StatementSettingsInput {
  sizeClass: CompanySizeClass;
  abridgedBalanceSheet: boolean;
  grossResult: boolean;
  firstFiscalYear: boolean;
  notes: NotesContent;
  signingPlace: string | null;
  signingDate: Date | null;
  audited: boolean;
  auditorNote: string | null;
  auditorReport: string | null;
  signatories: { name: string; role: SignatoryRole }[];
}

const STATEMENT_INCLUDE = {
  fiscalYear: true,
  signatories: { orderBy: { position: 'asc' } },
  pdfFile: true,
  ixbrlFile: true,
} as const satisfies Prisma.FinancialStatementInclude;

type StatementRow = Prisma.FinancialStatementGetPayload<{ include: typeof STATEMENT_INCLUDE }>;

const statementNotFound = () => AppError.notFound('Financial statement not found');

// The statement's row, locked for the rest of the transaction, so that two
// changes at once (an edit and finalizing, say) are made one after another.
export async function lockStatement(
  tx: Prisma.TransactionClient,
  companyId: string,
  id: string,
): Promise<{ status: string; fiscalYearId: string }> {
  const [row] = await tx.$queryRaw<{ status: string; fiscalYearId: string }[]>`
    SELECT "status"::text AS "status", "fiscalYearId"
    FROM "FinancialStatement"
    WHERE "id" = ${id} AND "companyId" = ${companyId} FOR UPDATE`;
  if (!row) throw statementNotFound();
  return row;
}

async function findStatement(companyId: string, id: string): Promise<StatementRow> {
  const statement = await prisma.financialStatement.findFirst({
    where: { id, companyId },
    include: STATEMENT_INCLUDE,
  });
  if (!statement) throw statementNotFound();
  return statement;
}

// The fiscal year just before this one, which gives the comparison figures.
async function previousFiscalYear(companyId: string, fiscalYear: FiscalYear) {
  return prisma.fiscalYear.findFirst({
    where: { companyId, endDate: { lt: fiscalYear.startDate } },
    orderBy: { startDate: 'desc' },
  });
}

// What is stored in FinancialStatement.notes, read back. It was validated
// when written; anything that no longer fits the catalog is left out.
function readNotes(json: Prisma.JsonValue): NotesContent {
  const content: NotesContent = {};
  if (json === null || typeof json !== 'object' || Array.isArray(json)) return content;
  for (const note of NOTES_CATALOG) {
    const value = (json as Record<string, unknown>)[note.key];
    if (note.kind === 'text' && typeof value === 'string') content[note.key] = value;
    if (note.kind === 'number' && typeof value === 'number') content[note.key] = value;
  }
  return content;
}

// The text notes carry over from one year to the next; numbers are yearly.
function textNotesOf(content: NotesContent): NotesContent {
  const copied: NotesContent = {};
  for (const note of NOTES_CATALOG) {
    const value = content[note.key];
    if (note.kind === 'text' && typeof value === 'string') copied[note.key] = value;
  }
  return copied;
}

const fiscalYearSummary = (fiscalYear: FiscalYear) => ({
  id: fiscalYear.id,
  startDate: formatDateOnly(fiscalYear.startDate),
  endDate: formatDateOnly(fiscalYear.endDate),
});

const fileSummary = (file: { id: string; originalName: string; size: number } | null) =>
  file ? { id: file.id, name: file.originalName, size: file.size } : null;

interface Draft {
  document: StatementDocument;
  incomeStatement: IncomeStatement;
  balanceSheet: BalanceSheet;
  previous: FiscalYear | null;
  company: { legalForm: string | null; domicile: string | null };
}

// The statement as it would be finalized now, from the ledger.
async function buildDraft(companyId: string, statement: StatementRow): Promise<Draft> {
  const fiscalYear = statement.fiscalYear;
  const previous = await previousFiscalYear(companyId, fiscalYear);
  const company = await prisma.company.findUniqueOrThrow({
    where: { id: companyId },
    select: { name: true, businessId: true, domicile: true, legalForm: true },
  });

  const incomeStatement = await incomeStatementService.get(companyId, {
    period: { from: fiscalYear.startDate, to: fiscalYear.endDate },
    comparison: previous ? { from: previous.startDate, to: previous.endDate } : undefined,
  });
  const balanceSheet = await balanceSheetService.get(companyId, {
    date: fiscalYear.endDate,
    comparisonDate: previous?.endDate,
  });
  const voucherTypes = await prisma.journalEntry.groupBy({
    by: ['voucherType'],
    where: {
      companyId,
      date: { gte: fiscalYear.startDate, lt: addDays(fiscalYear.endDate, 1) },
    },
  });

  const notes = readNotes(statement.notes);
  const document = buildStatementDocument({
    company,
    period: { start: formatDateOnly(fiscalYear.startDate), end: formatDateOnly(fiscalYear.endDate) },
    comparisonPeriod: previous
      ? { start: formatDateOnly(previous.startDate), end: formatDateOnly(previous.endDate) }
      : null,
    sizeClass: statement.sizeClass,
    abridgedBalanceSheet: statement.abridgedBalanceSheet,
    grossResult: statement.grossResult,
    incomeStatement,
    balanceSheet,
    notes: buildDocumentNotes({ sizeClass: statement.sizeClass, content: notes, balanceSheet }),
    signatures: {
      place: statement.signingPlace,
      date: statement.signingDate ? formatDateOnly(statement.signingDate) : null,
      signatories: statement.signatories.map(({ name, role }) => ({ name, role })),
    },
    auditorNote: statement.audited ? statement.auditorNote : null,
    voucherTypes: voucherTypes.map((row) => row.voucherType as VoucherType),
  });

  return { document, incomeStatement, balanceSheet, previous, company };
}

const nonZero = (amounts: { amount: number; comparisonAmount: number | null }) =>
  toCents(amounts.amount) !== 0 || toCents(amounts.comparisonAmount ?? 0) !== 0;

function problemsOf(statement: StatementRow, draft: Draft): StatementProblem[] {
  const problems: StatementProblem[] = [];
  if (draft.company.legalForm !== 'OY') problems.push({ code: 'LEGAL_FORM' });
  if (!draft.company.domicile) problems.push({ code: 'DOMICILE_MISSING' });
  if (statement.fiscalYear.status !== 'CLOSED') problems.push({ code: 'FISCAL_YEAR_OPEN' });
  if (!draft.previous && !statement.firstFiscalYear) problems.push({ code: 'NO_COMPARISON_YEAR' });

  const unclassified = new Map<string, string>();
  for (const account of [...draft.incomeStatement.unclassified, ...draft.balanceSheet.unclassified]) {
    unclassified.set(account.accountId, `${account.accountNumber} ${account.accountName}`);
  }
  if (unclassified.size > 0) {
    problems.push({ code: 'UNCLASSIFIED_ACCOUNTS', accounts: [...unclassified.values()].sort() });
  }

  // Postings on an item's accounts that no sub-item (or balance sheet item)
  // of the layout explains: the statement can't show where they belong.
  const unallocated: string[] = [];
  for (const row of draft.incomeStatement.rows) {
    if (row.kind === 'item' && row.subItems.length > 0 && nonZero(row.unallocated)) {
      unallocated.push(row.mainClass);
    }
  }
  for (const section of draft.balanceSheet.sides.flatMap((side) => side.classes)) {
    if (section.items.length > 0 && nonZero(section.unallocated)) unallocated.push(section.mainClass);
  }
  if (unallocated.length > 0) problems.push({ code: 'UNALLOCATED', items: unallocated });

  const difference = draft.balanceSheet.difference;
  const differenceCents =
    toCents(difference.amount) || toCents(difference.comparisonAmount ?? 0);
  if (differenceCents !== 0) {
    problems.push({ code: 'BALANCE_SHEET_DIFFERENCE', cents: differenceCents });
  }

  const missing = missingNotes(statement.sizeClass, readNotes(statement.notes));
  if (missing.length > 0) problems.push({ code: 'MISSING_NOTES', notes: missing });

  if (!statement.signatories.some((s) => s.role === 'BOARD_CHAIR' || s.role === 'BOARD_MEMBER')) {
    problems.push({ code: 'NO_SIGNATORIES' });
  }
  return problems;
}

const SIZE_RANK = { MICRO: 0, SMALL: 1, LARGER: 2 } as const;

function warningsOf(statement: StatementRow, draft: Draft): StatementWarning[] {
  const revenue = draft.incomeStatement.rows.find(
    (row) => row.kind === 'item' && row.mainClass === 'REVENUE',
  );
  const assets = draft.balanceSheet.sides.find((side) => side.side === 'ASSETS');
  const personnel = readNotes(statement.notes).AVERAGE_PERSONNEL;
  const suggested = suggestSizeClass({
    balanceSheetTotalCents: assets ? toCents(assets.amount) : 0,
    revenueCents: revenue ? toCents(revenue.amount) : 0,
    averagePersonnel: typeof personnel === 'number' ? personnel : null,
  });
  return suggested !== 'MICRO' && SIZE_RANK[suggested] > SIZE_RANK[statement.sizeClass]
    ? [{ code: 'SIZE_CLASS', suggested }]
    : [];
}

async function serialize(companyId: string, statement: StatementRow) {
  let problems: StatementProblem[] = [];
  let warnings: StatementWarning[] = [];
  let previous: FiscalYear | null;
  if (statement.status === 'DRAFT') {
    const draft = await buildDraft(companyId, statement);
    problems = problemsOf(statement, draft);
    warnings = warningsOf(statement, draft);
    previous = draft.previous;
  } else {
    previous = await previousFiscalYear(companyId, statement.fiscalYear);
  }
  return {
    id: statement.id,
    status: statement.status,
    fiscalYear: { ...fiscalYearSummary(statement.fiscalYear), status: statement.fiscalYear.status },
    comparisonFiscalYear: previous ? fiscalYearSummary(previous) : null,
    sizeClass: statement.sizeClass,
    abridgedBalanceSheet: statement.abridgedBalanceSheet,
    grossResult: statement.grossResult,
    firstFiscalYear: statement.firstFiscalYear,
    notes: readNotes(statement.notes),
    signingPlace: statement.signingPlace,
    signingDate: statement.signingDate ? formatDateOnly(statement.signingDate) : null,
    audited: statement.audited,
    auditorNote: statement.auditorNote,
    auditorReport: statement.auditorReport,
    signatories: statement.signatories.map(({ name, role }) => ({ name, role })),
    finalizedAt: statement.finalizedAt,
    confirmedOn: statement.confirmedOn ? formatDateOnly(statement.confirmedOn) : null,
    profitDecision: statement.profitDecision,
    pdfFile: fileSummary(statement.pdfFile),
    ixbrlFile: fileSummary(statement.ixbrlFile),
    // Whether a digital statement can be made for this fiscal year: only once
    // the taxonomy that applies to it has been mapped.
    digitalStatementAvailable: taxonomyFor(formatDateOnly(statement.fiscalYear.startDate)) !== null,
    // The notes there are, so the UI needn't keep a copy of the catalog.
    // `required`: for a computed note, whether it is included.
    noteDefinitions: NOTES_CATALOG.map((note) => ({
      key: note.key,
      title: note.title,
      kind: note.kind,
      required: note.requiredFor.includes(statement.sizeClass),
    })),
    problems,
    warnings,
  };
}

export const financialStatementService = {
  // Every fiscal year, newest first, with its statement if one was started.
  async list(companyId: string) {
    const fiscalYears = await prisma.fiscalYear.findMany({
      where: { companyId },
      orderBy: { startDate: 'desc' },
      include: { financialStatement: { select: { id: true, status: true, finalizedAt: true } } },
    });
    return fiscalYears.map((fiscalYear) => ({
      fiscalYear: { ...fiscalYearSummary(fiscalYear), status: fiscalYear.status },
      statement: fiscalYear.financialStatement,
    }));
  },

  async get(companyId: string, id: string) {
    return serialize(companyId, await findStatement(companyId, id));
  },

  // A final statement's frozen document, or what a draft would be now.
  async getDocument(companyId: string, id: string): Promise<StatementDocument> {
    const statement = await findStatement(companyId, id);
    if (statement.status === 'FINAL') return statement.document as unknown as StatementDocument;
    return (await buildDraft(companyId, statement)).document;
  },

  // Starts a draft. It takes the previous year's statement's choices, text
  // notes and signatories when there is one, and the defaults otherwise.
  async create(companyId: string, fiscalYearId: string) {
    const fiscalYear = await prisma.fiscalYear.findFirst({ where: { id: fiscalYearId, companyId } });
    if (!fiscalYear) throw AppError.notFound('Fiscal year not found');
    const company = await prisma.company.findUniqueOrThrow({
      where: { id: companyId },
      select: { legalForm: true, domicile: true },
    });
    if (company.legalForm !== 'OY') {
      throw AppError.badRequest(
        'Financial statements can be prepared for a limited company (oy) only; set the legal form in the company details',
      );
    }
    const existing = await prisma.financialStatement.count({ where: { fiscalYearId } });
    if (existing > 0) throw AppError.conflict('The fiscal year already has a financial statement');

    const previous = await previousFiscalYear(companyId, fiscalYear);
    const earlier = previous
      ? await prisma.financialStatement.findUnique({
          where: { fiscalYearId: previous.id },
          include: { signatories: { orderBy: { position: 'asc' } } },
        })
      : null;

    const created = await prisma.financialStatement.create({
      data: {
        companyId,
        fiscalYearId,
        firstFiscalYear: previous === null,
        ...(earlier
          ? {
              sizeClass: earlier.sizeClass,
              abridgedBalanceSheet: earlier.abridgedBalanceSheet,
              grossResult: earlier.grossResult,
              audited: earlier.audited,
              notes: textNotesOf(readNotes(earlier.notes)),
              signingPlace: earlier.signingPlace ?? company.domicile,
              signatories: {
                create: earlier.signatories.map(({ position, name, role }) => ({ position, name, role })),
              },
            }
          : { notes: defaultNotes('MICRO'), signingPlace: company.domicile }),
      },
    });
    return this.get(companyId, created.id);
  },

  // Replaces a draft's settings, notes and signatories.
  async update(companyId: string, id: string, input: StatementSettingsInput) {
    await prisma.$transaction(async (tx) => {
      const locked = await lockStatement(tx, companyId, id);
      if (locked.status !== 'DRAFT') {
        throw AppError.conflict('Only a draft financial statement can be changed');
      }
      await tx.financialStatementSignatory.deleteMany({ where: { statementId: id } });
      await tx.financialStatement.update({
        where: { id },
        data: {
          sizeClass: input.sizeClass,
          abridgedBalanceSheet: input.abridgedBalanceSheet,
          grossResult: input.grossResult,
          firstFiscalYear: input.firstFiscalYear,
          notes: input.notes as Prisma.InputJsonObject,
          signingPlace: input.signingPlace,
          signingDate: input.signingDate,
          audited: input.audited,
          auditorNote: input.auditorNote,
          auditorReport: input.auditorReport,
          signatories: {
            create: input.signatories.map((signatory, position) => ({ position, ...signatory })),
          },
        },
      });
    });
    return this.get(companyId, id);
  },

  // Freezes the statement as it is now and stores its PDF. Refused while
  // anything stands in the way (problemsOf). The document is built and the PDF
  // printed before the transaction; inside it, with the fiscal calendar locked
  // (so the year can't be reopened meanwhile) and the statement's row locked,
  // neither may have changed since they were read, or what is frozen would not
  // be what was checked.
  async finalize(companyId: string, userId: string, id: string) {
    const statement = await findStatement(companyId, id);
    if (statement.status !== 'DRAFT') {
      throw AppError.conflict('The financial statement is already final');
    }
    const draft = await buildDraft(companyId, statement);
    const problems = problemsOf(statement, draft);
    if (problems.length > 0) {
      throw AppError.conflict(
        `The financial statement can't be finalized yet: ${problems.map((p) => p.code).join(', ')}`,
      );
    }
    const pdf = await renderStatementPdf(draft.document);
    const { fiscalYear } = statement;
    const name =
      `Tilinpäätös ${draft.document.company.name} ` +
      `${formatDateOnly(fiscalYear.startDate)}–${formatDateOnly(fiscalYear.endDate)}.pdf`;

    await storeGeneratedFile(
      companyId,
      userId,
      { content: pdf, name, mimeType: 'application/pdf' },
      async (tx, file) => {
        await acquireFiscalWriteLock(tx, companyId);
        await lockStatement(tx, companyId, id);
        const current = await tx.financialStatement.findUniqueOrThrow({
          where: { id },
          select: {
            status: true,
            updatedAt: true,
            fiscalYear: { select: { status: true, updatedAt: true } },
          },
        });
        const unchanged =
          current.status === 'DRAFT' &&
          current.updatedAt.getTime() === statement.updatedAt.getTime() &&
          current.fiscalYear.status === 'CLOSED' &&
          current.fiscalYear.updatedAt.getTime() === fiscalYear.updatedAt.getTime();
        if (!unchanged) {
          throw AppError.conflict(
            'The financial statement or its fiscal year changed meanwhile; try again',
          );
        }
        await tx.financialStatement.update({
          where: { id },
          data: {
            status: 'FINAL',
            document: draft.document as unknown as Prisma.InputJsonValue,
            documentVersion: STATEMENT_DOCUMENT_VERSION,
            finalizedAt: new Date(),
            finalizedById: userId,
            pdfFileId: file.id,
          },
        });
      },
    );
    return this.get(companyId, id);
  },

  // Returns a final statement to a draft: the snapshot, the confirmation and
  // the generated files go. The objects are deleted as the transaction's last
  // step, so a storage failure leaves the statement final with its files.
  async unfinalize(companyId: string, id: string) {
    await prisma.$transaction(async (tx) => {
      const locked = await lockStatement(tx, companyId, id);
      if (locked.status !== 'FINAL') {
        throw AppError.conflict('Only a final financial statement can be returned to a draft');
      }
      const row = await tx.financialStatement.findUniqueOrThrow({
        where: { id },
        select: { pdfFile: true, ixbrlFile: true },
      });
      await tx.financialStatement.update({
        where: { id },
        data: {
          status: 'DRAFT',
          document: Prisma.DbNull,
          documentVersion: null,
          finalizedAt: null,
          finalizedById: null,
          confirmedOn: null,
          profitDecision: null,
          pdfFileId: null,
          ixbrlFileId: null,
        },
      });
      const files = [row.pdfFile, row.ixbrlFile].filter((file) => file !== null);
      await tx.storedFile.deleteMany({ where: { id: { in: files.map((file) => file.id) } } });
      for (const file of files) await objectStorage.delete(companyId, file.storageKey);
    });
    return this.get(companyId, id);
  },

  // Records the general meeting's confirmation of a final statement and its
  // decision about the profit. The digital statement carries them, so one
  // made earlier goes (its object as the transaction's last step).
  async confirm(companyId: string, id: string, input: { confirmedOn: Date; profitDecision: string }) {
    await prisma.$transaction(async (tx) => {
      const locked = await lockStatement(tx, companyId, id);
      if (locked.status !== 'FINAL') {
        throw AppError.conflict('Only a final financial statement can be confirmed');
      }
      const row = await tx.financialStatement.findUniqueOrThrow({
        where: { id },
        select: { fiscalYear: { select: { endDate: true } }, ixbrlFile: true },
      });
      if (input.confirmedOn <= row.fiscalYear.endDate) {
        throw AppError.badRequest('The confirmation date must be after the end of the fiscal year');
      }
      await tx.financialStatement.update({
        where: { id },
        data: { confirmedOn: input.confirmedOn, profitDecision: input.profitDecision, ixbrlFileId: null },
      });
      if (row.ixbrlFile) {
        await tx.storedFile.delete({ where: { id: row.ixbrlFile.id } });
        await objectStorage.delete(companyId, row.ixbrlFile.storageKey);
      }
    });
    return this.get(companyId, id);
  },

  // Makes the digital financial statement (iXBRL) of a confirmed final
  // statement from its frozen document and stores it, replacing one made
  // earlier. Refused while no taxonomy mapping applies to the fiscal year.
  async generateIxbrl(companyId: string, userId: string, id: string) {
    const statement = await findStatement(companyId, id);
    if (statement.status !== 'FINAL') {
      throw AppError.conflict('Only a final financial statement has a digital version');
    }
    if (!statement.confirmedOn || !statement.profitDecision) {
      throw AppError.conflict('Record the confirmation of the financial statement first');
    }
    const document = statement.document as unknown as StatementDocument;
    const taxonomy = taxonomyFor(document.period.start);
    if (!taxonomy) {
      throw AppError.conflict('The digital financial statement is not available for this fiscal year yet');
    }
    const xhtml = renderIxbrl(
      document,
      { confirmedOn: formatDateOnly(statement.confirmedOn), profitDecision: statement.profitDecision },
      taxonomy,
    );
    const name =
      `Tilinpäätös ${document.company.name} ` +
      `${document.period.start}–${document.period.end}.xhtml`;

    await storeGeneratedFile(
      companyId,
      userId,
      { content: Buffer.from(xhtml, 'utf8'), name, mimeType: 'application/xhtml+xml' },
      async (tx, file) => {
        await lockStatement(tx, companyId, id);
        const current = await tx.financialStatement.findUniqueOrThrow({
          where: { id },
          select: { status: true, updatedAt: true, ixbrlFile: true },
        });
        if (current.status !== 'FINAL' || current.updatedAt.getTime() !== statement.updatedAt.getTime()) {
          throw AppError.conflict('The financial statement changed meanwhile; try again');
        }
        await tx.financialStatement.update({ where: { id }, data: { ixbrlFileId: file.id } });
        if (current.ixbrlFile) {
          await tx.storedFile.delete({ where: { id: current.ixbrlFile.id } });
          await objectStorage.delete(companyId, current.ixbrlFile.storageKey);
        }
      },
    );
    return this.get(companyId, id);
  },

  async remove(companyId: string, id: string): Promise<void> {
    await prisma.$transaction(async (tx) => {
      const locked = await lockStatement(tx, companyId, id);
      if (locked.status !== 'DRAFT') {
        throw AppError.conflict('Only a draft financial statement can be deleted');
      }
      await tx.financialStatement.delete({ where: { id } });
    });
  },
};
