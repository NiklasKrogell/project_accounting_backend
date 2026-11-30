import { describe, expect, it } from 'vitest';
import type {
  AccountMainClass,
  BalanceSheetItem,
  IncomeStatementSubItem,
} from '../../src/generated/prisma/client';
import { buildIncomeStatement } from '../../src/lib/incomeStatement';
import { buildBalanceSheet } from '../../src/lib/balanceSheet';
import type { AccountSideSum } from '../../src/lib/statement';
import {
  buildStatementDocument,
  STATEMENT_DOCUMENT_VERSION,
  type DocumentRow,
  type StatementDocumentInput,
} from '../../src/lib/statements/buildStatementDocument';

const debit = (number: string, amount: number): AccountSideSum => ({
  accountId: `acc-${number}`,
  type: 'debit',
  amount,
});
const credit = (number: string, amount: number): AccountSideSum => ({
  accountId: `acc-${number}`,
  type: 'credit',
  amount,
});

const incomeAccount = (
  number: string,
  mainClass: AccountMainClass,
  subItem: IncomeStatementSubItem | null = null,
) => ({
  id: `acc-${number}`,
  number,
  name: `Tili ${number}`,
  accountGroup: { mainClass, incomeStatementSubItem: subItem, balanceSheetItem: null },
});

const balanceAccount = (number: string, mainClass: AccountMainClass, item: BalanceSheetItem) => ({
  id: `acc-${number}`,
  number,
  name: `Tili ${number}`,
  accountGroup: { mainClass, incomeStatementSubItem: null, balanceSheetItem: item },
});

const ACCOUNTS = [
  incomeAccount('3000', 'REVENUE'),
  incomeAccount('4000', 'MATERIALS_AND_SERVICES', 'PURCHASES'),
  incomeAccount('4450', 'MATERIALS_AND_SERVICES', 'EXTERNAL_SERVICES'),
  incomeAccount('5000', 'PERSONNEL_EXPENSES', 'WAGES_AND_SALARIES'),
  incomeAccount('7000', 'OTHER_OPERATING_EXPENSES'),
  incomeAccount('9200', 'INCOME_TAXES'),
  balanceAccount('1100', 'FIXED_ASSETS', 'MACHINERY_AND_EQUIPMENT'),
  balanceAccount('1700', 'CURRENT_ASSETS', 'SHORT_TERM_TRADE_RECEIVABLES'),
  balanceAccount('1910', 'CURRENT_ASSETS', 'CASH_AND_BANK'),
  balanceAccount('2000', 'EQUITY', 'SHARE_CAPITAL'),
  balanceAccount('2400', 'LIABILITIES', 'LONG_TERM_LOANS_FROM_FINANCIAL_INSTITUTIONS'),
  balanceAccount('2700', 'LIABILITIES', 'SHORT_TERM_TRADE_PAYABLES'),
  balanceAccount('2939', 'LIABILITIES', 'SHORT_TERM_OTHER_LIABILITIES'),
];

// The previous year: share capital paid in, a loan, some sales and wages.
const PREVIOUS: AccountSideSum[] = [
  debit('1910', 2500),
  credit('2000', 2500),
  debit('1910', 10000),
  credit('2400', 10000),
  debit('1910', 20000),
  credit('3000', 20000),
  debit('5000', 8000),
  credit('1910', 8000),
];

// This year: more sales, purchases, services, a machine, taxes still owed.
const CURRENT: AccountSideSum[] = [
  debit('1700', 30000),
  credit('3000', 30000),
  debit('4000', 5000),
  credit('2700', 5000),
  debit('4450', 1234.56),
  credit('1910', 1234.56),
  debit('1100', 4000),
  credit('1910', 4000),
  debit('9200', 1500),
  credit('2939', 1500),
];

const incomeStatement = (comparison = true) =>
  buildIncomeStatement(ACCOUNTS, CURRENT, comparison ? PREVIOUS : null);

const balanceSheet = (comparison = true) =>
  buildBalanceSheet(
    ACCOUNTS,
    { closing: [...PREVIOUS, ...CURRENT], beforeFiscalYear: PREVIOUS },
    comparison ? { closing: PREVIOUS, beforeFiscalYear: [] } : null,
  );

const input = (overrides: Partial<StatementDocumentInput> = {}): StatementDocumentInput => ({
  company: {
    name: 'Esimerkki Oy',
    businessId: '1234567-8',
    domicile: 'Helsinki',
    legalForm: 'OY',
  },
  period: { start: '2026-01-01', end: '2026-12-31' },
  comparisonPeriod: { start: '2025-01-01', end: '2025-12-31' },
  sizeClass: 'MICRO',
  abridgedBalanceSheet: false,
  grossResult: false,
  incomeStatement: incomeStatement(),
  balanceSheet: balanceSheet(),
  notes: [],
  signatures: { place: 'Helsinki', date: '2027-03-15', signatories: [] },
  auditorNote: null,
  voucherTypes: ['SALES', 'PURCHASE', 'MEMOVOUCHER'],
  ...overrides,
});

// [label, cents, comparisonCents, level] of each row: what the reader sees.
const view = (rows: DocumentRow[]) =>
  rows.map((row) => [row.label, row.cents, row.comparisonCents, row.level]);

describe('buildStatementDocument', () => {
  it('carries the company, the periods and the presentation choices', () => {
    const doc = buildStatementDocument(input());
    expect(doc.version).toBe(STATEMENT_DOCUMENT_VERSION);
    expect(doc.company).toEqual({
      name: 'Esimerkki Oy',
      businessId: '1234567-8',
      domicile: 'Helsinki',
      legalForm: 'OY',
      legalFormLabel: 'Osakeyhtiö',
    });
    expect(doc.period).toEqual({ start: '2026-01-01', end: '2026-12-31' });
    expect(doc.comparisonPeriod).toEqual({ start: '2025-01-01', end: '2025-12-31' });
    expect(doc.sizeClass).toBe('MICRO');
    expect(doc.abridgedBalanceSheet).toBe(false);
    expect(doc.grossResult).toBe(false);
  });

  it('lays out the income statement in statutory order, leaving out empty items', () => {
    const doc = buildStatementDocument(input());
    expect(view(doc.incomeStatement)).toEqual([
      ['Liikevaihto', 3000000, 2000000, 0],
      ['Materiaalit ja palvelut', -623456, 0, 0],
      ['Aineet, tarvikkeet ja tavarat', -500000, 0, 1],
      ['Ostot tilikauden aikana', -500000, 0, 2],
      ['Ulkopuoliset palvelut', -123456, 0, 1],
      ['Henkilöstökulut', 0, -800000, 0],
      ['Palkat ja palkkiot', 0, -800000, 1],
      ['Liikevoitto (-tappio)', 2376544, 1200000, 0],
      ['Voitto (tappio) ennen tilinpäätössiirtoja ja veroja', 2376544, 1200000, 0],
      ['Tuloverot', -150000, 0, 0],
      ['Tilikauden voitto (tappio)', 2226544, 1200000, 0],
    ]);
  });

  it('marks what kind each income statement row is and keys it by the scheme', () => {
    const rows = buildStatementDocument(input()).incomeStatement;
    expect(rows.map((row) => [row.key, row.kind])).toEqual([
      ['REVENUE', 'item'],
      ['MATERIALS_AND_SERVICES', 'item'],
      ['MATERIALS_SUPPLIES_AND_GOODS', 'item'],
      ['PURCHASES', 'item'],
      ['EXTERNAL_SERVICES', 'item'],
      ['PERSONNEL_EXPENSES', 'item'],
      ['WAGES_AND_SALARIES', 'item'],
      ['OPERATING_PROFIT', 'subtotal'],
      ['PROFIT_BEFORE_APPROPRIATIONS_AND_TAXES', 'subtotal'],
      ['INCOME_TAXES', 'item'],
      ['PROFIT_FOR_THE_FINANCIAL_YEAR', 'subtotal'],
    ]);
  });

  it('replaces items 1-5 with a single gross result when asked', () => {
    const doc = buildStatementDocument(input({ grossResult: true }));
    expect(view(doc.incomeStatement).slice(0, 3)).toEqual([
      ['Bruttotulos', 2376544, 2000000, 0],
      ['Henkilöstökulut', 0, -800000, 0],
      ['Palkat ja palkkiot', 0, -800000, 1],
    ]);
    expect(doc.incomeStatement[0]).toMatchObject({ key: 'GROSS_RESULT', kind: 'item' });
  });

  it('has no comparison amounts without a comparison period', () => {
    const doc = buildStatementDocument(
      input({
        comparisonPeriod: null,
        incomeStatement: incomeStatement(false),
        balanceSheet: balanceSheet(false),
      }),
    );
    expect(doc.comparisonPeriod).toBeNull();
    expect(doc.incomeStatement.every((row) => row.comparisonCents === null)).toBe(true);
    expect(doc.balanceSheet.every((row) => row.comparisonCents === null)).toBe(true);
    // Lines empty this year are left out even though last year had them.
    expect(doc.incomeStatement.map((row) => row.key)).not.toContain('PERSONNEL_EXPENSES');
  });

  it('lays out both sides of the balance sheet with their totals', () => {
    const doc = buildStatementDocument(input());
    expect(view(doc.balanceSheet)).toEqual([
      ['Vastaavaa', null, null, 0],
      ['Pysyvät vastaavat', 400000, 0, 1],
      ['Aineelliset hyödykkeet', 400000, 0, 2],
      ['Koneet ja kalusto', 400000, 0, 3],
      ['Vaihtuvat vastaavat', 4926544, 2450000, 1],
      ['Saamiset', 3000000, 0, 2],
      ['Lyhytaikaiset saamiset', 3000000, 0, 3],
      ['Myyntisaamiset', 3000000, 0, 4],
      ['Rahat ja pankkisaamiset', 1926544, 2450000, 2],
      ['Vastaavaa yhteensä', 5326544, 2450000, 0],
      ['Vastattavaa', null, null, 0],
      ['Oma pääoma', 3676544, 1450000, 1],
      ['Osake-, osuus- tai muu vastaava pääoma', 250000, 250000, 2],
      ['Edellisten tilikausien voitto (tappio)', 1200000, 0, 2],
      ['Tilikauden voitto (tappio)', 2226544, 1200000, 2],
      ['Vieras pääoma', 1650000, 1000000, 1],
      ['Pitkäaikainen vieras pääoma', 1000000, 1000000, 2],
      ['Lainat rahoituslaitoksilta', 1000000, 1000000, 3],
      ['Lyhytaikainen vieras pääoma', 650000, 0, 2],
      ['Ostovelat', 500000, 0, 3],
      ['Muut velat', 150000, 0, 3],
      ['Vastattavaa yhteensä', 5326544, 2450000, 0],
    ]);
    expect(doc.balanceSheet[0]).toMatchObject({ key: 'ASSETS', kind: 'section' });
    expect(doc.balanceSheet[9]).toMatchObject({ key: 'ASSETS_TOTAL', kind: 'total' });
    expect(doc.balanceSheet[1]).toMatchObject({ key: 'FIXED_ASSETS', kind: 'item' });
  });

  it('folds items into their roman-numeral level in the abridged balance sheet', () => {
    const doc = buildStatementDocument(input({ abridgedBalanceSheet: true }));
    expect(view(doc.balanceSheet)).toEqual([
      ['Vastaavaa', null, null, 0],
      ['Pysyvät vastaavat', 400000, 0, 1],
      ['Aineelliset hyödykkeet', 400000, 0, 2],
      ['Vaihtuvat vastaavat', 4926544, 2450000, 1],
      // Receivables still show their long- and short-term parts.
      ['Saamiset', 3000000, 0, 2],
      ['Lyhytaikaiset saamiset', 3000000, 0, 3],
      ['Rahat ja pankkisaamiset', 1926544, 2450000, 2],
      ['Vastaavaa yhteensä', 5326544, 2450000, 0],
      ['Vastattavaa', null, null, 0],
      ['Oma pääoma', 3676544, 1450000, 1],
      ['Osake-, osuus- tai muu vastaava pääoma', 250000, 250000, 2],
      ['Edellisten tilikausien voitto (tappio)', 1200000, 0, 2],
      ['Tilikauden voitto (tappio)', 2226544, 1200000, 2],
      ['Vieras pääoma', 1650000, 1000000, 1],
      ['Pitkäaikainen vieras pääoma', 1000000, 1000000, 2],
      ['Lyhytaikainen vieras pääoma', 650000, 0, 2],
      ['Vastattavaa yhteensä', 5326544, 2450000, 0],
    ]);
  });

  it('shows accumulated appropriations as one amount in the abridged balance sheet', () => {
    const accounts = [...ACCOUNTS, balanceAccount('2300', 'ACCUMULATED_APPROPRIATIONS', 'DEPRECIATION_DIFFERENCE')];
    const sums = [debit('1910', 100), credit('2300', 100)];
    const sheet = buildBalanceSheet(accounts, { closing: sums, beforeFiscalYear: [] }, null);
    const doc = buildStatementDocument(
      input({ abridgedBalanceSheet: true, comparisonPeriod: null, balanceSheet: sheet }),
    );
    const keys = doc.balanceSheet.map((row) => row.key);
    expect(keys).toContain('ACCUMULATED_APPROPRIATIONS');
    expect(keys).not.toContain('DEPRECIATION_DIFFERENCE');
  });

  it('labels the signatories and the voucher types in Finnish', () => {
    const doc = buildStatementDocument(
      input({
        signatures: {
          place: 'Helsinki',
          date: '2027-03-15',
          signatories: [
            { name: 'Maija Meikäläinen', role: 'BOARD_CHAIR' },
            { name: 'Matti Meikäläinen', role: 'CEO' },
          ],
        },
      }),
    );
    expect(doc.signatures).toEqual({
      place: 'Helsinki',
      date: '2027-03-15',
      signatories: [
        { name: 'Maija Meikäläinen', role: 'BOARD_CHAIR', roleLabel: 'Hallituksen puheenjohtaja' },
        { name: 'Matti Meikäläinen', role: 'CEO', roleLabel: 'Toimitusjohtaja' },
      ],
    });
    expect(doc.voucherTypes).toEqual([
      { code: 'SALES', label: 'Myyntitositteet' },
      { code: 'PURCHASE', label: 'Ostotositteet' },
      { code: 'MEMOVOUCHER', label: 'Muistiotositteet' },
    ]);
  });
});
