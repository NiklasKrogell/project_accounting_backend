// The financial statement (tilinpäätös) as a render-neutral document: the
// income statement and the balance sheet as rows in statutory order, the
// notes, the signatures and the list of books. The PDF and the digital
// (iXBRL) statement are both drawn from it, and a final statement keeps it as
// its frozen snapshot (FinancialStatement.document), so its shape is versioned.
//
// DB-free. The figures come from buildIncomeStatement / buildBalanceSheet, so
// the statement shows exactly what the live reports show, in the same layout:
// every line carries its own total, with its breakdown indented below it.
// Lines with nothing in either year are left out (PMA 2:8 §); subtotals and
// the sides of the balance sheet are always shown.
//
// Amounts are integer cents. The income statement is credit-positive (income
// positive, expenses negative); each side of the balance sheet is positive
// in its own nature (see balanceSheet.ts).

import type {
  CompanyLegalForm,
  CompanySizeClass,
  SignatoryRole,
  VoucherType,
} from '../../generated/prisma/client';
import type { BalanceSheet, BalanceSheetNode } from '../balanceSheet';
import type { IncomeStatement, StatementSubItem } from '../incomeStatement';
import { toCents } from '../money';
import type { StatementAmounts } from '../statement';
import {
  GROSS_RESULT_LABEL,
  INCOME_SUB_ITEM_LABEL,
  LEGAL_FORM_LABEL,
  MAIN_CLASS_LABEL,
  SIDE_LABEL,
  SIDE_TOTAL_LABEL,
  SIGNATORY_ROLE_LABEL,
  SUBTOTAL_LABEL,
  VOUCHER_TYPE_LABEL,
  balanceSheetLabel,
} from './labels.fi';

// Bump when the shape changes; a final statement's snapshot keeps the version
// it was made with (FinancialStatement.documentVersion).
export const STATEMENT_DOCUMENT_VERSION = 1;

// section: a heading with no amount (the sides of the balance sheet).
// item: a line of the layout, with its total.
// subtotal: an income statement result line (Liikevoitto etc.).
// total: the total of a side of the balance sheet.
export type DocumentRowKind = 'section' | 'item' | 'subtotal' | 'total';

export interface DocumentRow {
  // The scheme key: an AccountMainClass, IncomeStatementSubItem,
  // BalanceSheetItem or heading, a subtotal key, GROSS_RESULT, a side, or
  // `${side}_TOTAL`. The digital statement maps these to taxonomy concepts.
  key: string;
  kind: DocumentRowKind;
  // Indentation depth, 0 = outermost.
  level: number;
  label: string;
  // null on section rows.
  cents: number | null;
  // null on section rows and throughout when there is no comparison period.
  comparisonCents: number | null;
}

// A note (liitetieto), built by notesCatalog.ts.
export interface DocumentNote {
  key: string;
  title: string;
  // Free text; paragraphs are separated by blank lines.
  text: string | null;
  // A numeric note, e.g. the average number of personnel.
  value: number | null;
  // A table of amounts, e.g. the changes in equity.
  rows: DocumentRow[] | null;
}

export interface DatePeriod {
  start: string; // YYYY-MM-DD, inclusive
  end: string; // YYYY-MM-DD, inclusive
}

export interface StatementSignatory {
  name: string;
  role: SignatoryRole;
}

export interface StatementDocumentInput {
  company: {
    name: string;
    businessId: string;
    domicile: string | null;
    legalForm: CompanyLegalForm | null;
  };
  period: DatePeriod;
  // null for the company's first fiscal year: no comparison figures.
  comparisonPeriod: DatePeriod | null;
  sizeClass: CompanySizeClass;
  abridgedBalanceSheet: boolean;
  grossResult: boolean;
  incomeStatement: IncomeStatement;
  balanceSheet: BalanceSheet;
  notes: DocumentNote[];
  signatures: {
    place: string | null;
    date: string | null; // YYYY-MM-DD
    signatories: StatementSignatory[];
  };
  // Tilinpäätösmerkintä, when the statement is audited.
  auditorNote: string | null;
  // The voucher types used during the fiscal year, in any order.
  voucherTypes: VoucherType[];
}

export interface StatementDocument {
  version: typeof STATEMENT_DOCUMENT_VERSION;
  company: StatementDocumentInput['company'] & { legalFormLabel: string | null };
  period: DatePeriod;
  comparisonPeriod: DatePeriod | null;
  sizeClass: CompanySizeClass;
  abridgedBalanceSheet: boolean;
  grossResult: boolean;
  incomeStatement: DocumentRow[];
  balanceSheet: DocumentRow[];
  notes: DocumentNote[];
  signatures: {
    place: string | null;
    date: string | null;
    signatories: (StatementSignatory & { roleLabel: string })[];
  };
  auditorNote: string | null;
  // Luettelo kirjanpitokirjoista ja tositelajeista.
  books: { name: string; storage: string }[];
  voucherTypes: { code: VoucherType; label: string }[];
}

// The books kept in the service. All of them are electronic.
const BOOKS: StatementDocument['books'] = [
  { name: 'Päiväkirja', storage: 'sähköisessä muodossa' },
  { name: 'Pääkirja', storage: 'sähköisessä muodossa' },
  { name: 'Tilinpäätös ja tase-erittelyt', storage: 'sähköisessä muodossa' },
  { name: 'Tositteet', storage: 'sähköisessä muodossa' },
];

const VOUCHER_TYPE_ORDER = Object.keys(VOUCHER_TYPE_LABEL) as VoucherType[];

// In the abridged balance sheet (lyhennetty tase, PMA 2:4.2-4 §) only the
// roman-numeral level is shown, except that receivables keep their long- and
// short-term parts, and the accumulated appropriations and the provisions are
// one amount each.
const ABRIDGED_KEEPS_CHILDREN = new Set<string>(['RECEIVABLES']);
const ABRIDGED_FOLDED_CLASSES = new Set<string>(['ACCUMULATED_APPROPRIATIONS', 'PROVISIONS']);

export function buildStatementDocument(input: StatementDocumentInput): StatementDocument {
  const hasComparison = input.comparisonPeriod !== null;

  const amounts = (source: StatementAmounts) => ({
    cents: toCents(source.amount),
    comparisonCents:
      hasComparison && source.comparisonAmount !== null ? toCents(source.comparisonAmount) : null,
  });
  const isEmpty = (source: StatementAmounts) => {
    const { cents, comparisonCents } = amounts(source);
    return cents === 0 && (comparisonCents ?? 0) === 0;
  };
  const row = (
    key: string,
    kind: DocumentRowKind,
    level: number,
    label: string,
    source: StatementAmounts | null,
  ): DocumentRow => ({
    key,
    kind,
    level,
    label,
    ...(source ? amounts(source) : { cents: null, comparisonCents: null }),
  });

  // Income statement.
  const incomeStatement: DocumentRow[] = [];
  const pushSubItem = (subItem: StatementSubItem, level: number) => {
    if (isEmpty(subItem)) return;
    incomeStatement.push(row(subItem.key, 'item', level, INCOME_SUB_ITEM_LABEL[subItem.key], subItem));
    for (const child of subItem.children) pushSubItem(child, level + 1);
  };
  if (input.grossResult && !isEmpty(input.incomeStatement.grossResult)) {
    incomeStatement.push(
      row('GROSS_RESULT', 'item', 0, GROSS_RESULT_LABEL, input.incomeStatement.grossResult),
    );
  }
  for (const line of input.incomeStatement.rows) {
    if (line.kind === 'subtotal') {
      incomeStatement.push(row(line.key, 'subtotal', 0, SUBTOTAL_LABEL[line.key], line));
      continue;
    }
    if ((input.grossResult && line.inGrossResult) || isEmpty(line)) continue;
    incomeStatement.push(row(line.mainClass, 'item', 0, MAIN_CLASS_LABEL[line.mainClass], line));
    for (const subItem of line.subItems) pushSubItem(subItem, 1);
  }

  // Balance sheet.
  const abridged = input.abridgedBalanceSheet;
  const balanceSheet: DocumentRow[] = [];
  const pushNode = (node: BalanceSheetNode, level: number) => {
    if (isEmpty(node)) return;
    balanceSheet.push(row(node.key, 'item', level, balanceSheetLabel(node.key), node));
    if (abridged && !ABRIDGED_KEEPS_CHILDREN.has(node.key)) return;
    for (const child of node.children) pushNode(child, level + 1);
  };
  for (const side of input.balanceSheet.sides) {
    balanceSheet.push(row(side.side, 'section', 0, SIDE_LABEL[side.side], null));
    for (const section of side.classes) {
      if (isEmpty(section)) continue;
      balanceSheet.push(
        row(section.mainClass, 'item', 1, MAIN_CLASS_LABEL[section.mainClass], section),
      );
      if (abridged && ABRIDGED_FOLDED_CLASSES.has(section.mainClass)) continue;
      for (const node of section.items) pushNode(node, 2);
    }
    balanceSheet.push(row(`${side.side}_TOTAL`, 'total', 0, SIDE_TOTAL_LABEL[side.side], side));
  }

  const used = new Set(input.voucherTypes);

  return {
    version: STATEMENT_DOCUMENT_VERSION,
    company: {
      ...input.company,
      legalFormLabel: input.company.legalForm ? LEGAL_FORM_LABEL[input.company.legalForm] : null,
    },
    period: input.period,
    comparisonPeriod: input.comparisonPeriod,
    sizeClass: input.sizeClass,
    abridgedBalanceSheet: input.abridgedBalanceSheet,
    grossResult: input.grossResult,
    incomeStatement,
    balanceSheet,
    notes: input.notes,
    signatures: {
      place: input.signatures.place,
      date: input.signatures.date,
      signatories: input.signatures.signatories.map((signatory) => ({
        ...signatory,
        roleLabel: SIGNATORY_ROLE_LABEL[signatory.role],
      })),
    },
    auditorNote: input.auditorNote,
    books: BOOKS,
    voucherTypes: VOUCHER_TYPE_ORDER.filter((code) => used.has(code)).map((code) => ({
      code,
      label: VOUCHER_TYPE_LABEL[code],
    })),
  };
}
