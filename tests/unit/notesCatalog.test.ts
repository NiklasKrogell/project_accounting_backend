import { describe, expect, it } from 'vitest';
import type { AccountMainClass, BalanceSheetItem } from '../../src/generated/prisma/client';
import { buildBalanceSheet } from '../../src/lib/balanceSheet';
import type { AccountSideSum } from '../../src/lib/statement';
import {
  buildDocumentNotes,
  defaultNotes,
  missingNotes,
  notesContentSchema,
} from '../../src/lib/statements/notesCatalog';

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
const account = (number: string, mainClass: AccountMainClass, item: BalanceSheetItem | null) => ({
  id: `acc-${number}`,
  number,
  name: `Tili ${number}`,
  accountGroup: { mainClass, balanceSheetItem: item },
});

const ACCOUNTS = [
  account('1050', 'FIXED_ASSETS', 'DEVELOPMENT_EXPENDITURE'),
  account('1910', 'CURRENT_ASSETS', 'CASH_AND_BANK'),
  account('2000', 'EQUITY', 'SHARE_CAPITAL'),
  account('2050', 'EQUITY', 'RETAINED_EARNINGS'),
  account('2060', 'EQUITY', 'INVESTED_UNRESTRICTED_EQUITY_RESERVE'),
  account('3000', 'REVENUE', null),
  account('5000', 'PERSONNEL_EXPENSES', null),
];

// Last year: share capital paid in, a profit of 12 000.
const PREVIOUS = [
  debit('1910', 2500),
  credit('2000', 2500),
  debit('1910', 20000),
  credit('3000', 20000),
  debit('5000', 8000),
  credit('1910', 8000),
];
// This year: 10 000 into SVOP, a dividend of 1 000, development costs
// capitalized, a profit of 30 000.
const CURRENT = [
  debit('1910', 10000),
  credit('2060', 10000),
  debit('2050', 1000),
  credit('1910', 1000),
  debit('1050', 3000),
  credit('1910', 3000),
  debit('1910', 30000),
  credit('3000', 30000),
];

const sheet = (comparison = true) =>
  buildBalanceSheet(
    ACCOUNTS,
    { closing: [...PREVIOUS, ...CURRENT], beforeFiscalYear: PREVIOUS },
    comparison ? { closing: PREVIOUS, beforeFiscalYear: [] } : null,
  );

const note = (notes: ReturnType<typeof buildDocumentNotes>, key: string) => {
  const found = notes.find((n) => n.key === key);
  if (!found) throw new Error(`no note ${key}`);
  return found;
};

const view = (rows: { label: string; cents: number | null; level: number }[] | null) =>
  (rows ?? []).map((row) => [row.label, row.cents, row.level]);

describe('defaultNotes', () => {
  it('prefills the notes every statement needs, worded for the size class', () => {
    const micro = defaultNotes('MICRO');
    expect(Object.keys(micro).sort()).toEqual([
      'ACCOUNTING_PRINCIPLES',
      'GUARANTEES_AND_COMMITMENTS',
      'PROFIT_PROPOSAL',
    ]);
    expect(micro.ACCOUNTING_PRINCIPLES).toMatch(/mikroyrityssäännöksiä/);
    expect(defaultNotes('SMALL').ACCOUNTING_PRINCIPLES).toMatch(/pienyrityssäännöksiä/);
  });
});

describe('notesContentSchema', () => {
  it('takes text and number notes, trimming the text', () => {
    expect(
      notesContentSchema.parse({ EXCEPTIONAL_ITEMS: '  Kertaluonteinen myyntivoitto.  ', AVERAGE_PERSONNEL: 2.5 }),
    ).toEqual({ EXCEPTIONAL_ITEMS: 'Kertaluonteinen myyntivoitto.', AVERAGE_PERSONNEL: 2.5 });
  });

  it('refuses unknown and computed notes, bad numbers and too long a text', () => {
    expect(notesContentSchema.safeParse({ TYPO: 'x' }).success).toBe(false);
    expect(notesContentSchema.safeParse({ EQUITY_CHANGES: 'x' }).success).toBe(false);
    expect(notesContentSchema.safeParse({ AVERAGE_PERSONNEL: -1 }).success).toBe(false);
    expect(notesContentSchema.safeParse({ AVERAGE_PERSONNEL: 2.25 }).success).toBe(false);
    expect(notesContentSchema.safeParse({ AVERAGE_PERSONNEL: '3' }).success).toBe(false);
    expect(notesContentSchema.safeParse({ EXCEPTIONAL_ITEMS: 'x'.repeat(10001) }).success).toBe(false);
  });
});

describe('missingNotes', () => {
  it('lists the required notes without content, in catalog order', () => {
    expect(missingNotes('SMALL', {})).toEqual([
      'ACCOUNTING_PRINCIPLES',
      'AVERAGE_PERSONNEL',
      'GUARANTEES_AND_COMMITMENTS',
      'PROFIT_PROPOSAL',
    ]);
    expect(missingNotes('MICRO', defaultNotes('MICRO'))).toEqual([]);
    expect(missingNotes('SMALL', defaultNotes('SMALL'))).toEqual(['AVERAGE_PERSONNEL']);
  });

  it('counts an empty text as missing', () => {
    expect(missingNotes('MICRO', { ...defaultNotes('MICRO'), PROFIT_PROPOSAL: '' })).toEqual([
      'PROFIT_PROPOSAL',
    ]);
  });
});

describe('buildDocumentNotes', () => {
  it('includes the notes with content, in catalog order, and leaves out empty optional ones', () => {
    const notes = buildDocumentNotes({
      sizeClass: 'MICRO',
      content: { ...defaultNotes('MICRO'), EXCEPTIONAL_ITEMS: '', SUBSEQUENT_EVENTS: 'Uusi toimitila.' },
      balanceSheet: sheet(),
    });
    expect(notes.map((n) => n.key)).toEqual([
      'ACCOUNTING_PRINCIPLES',
      'SUBSEQUENT_EVENTS',
      'GUARANTEES_AND_COMMITMENTS',
      'DISTRIBUTABLE_EQUITY',
      'PROFIT_PROPOSAL',
    ]);
    expect(note(notes, 'SUBSEQUENT_EVENTS')).toEqual({
      key: 'SUBSEQUENT_EVENTS',
      title: 'Tilikauden päättymisen jälkeiset olennaiset tapahtumat',
      text: 'Uusi toimitila.',
      value: null,
      rows: null,
    });
  });

  it('words the average personnel as a sentence and keeps the number', () => {
    const notes = buildDocumentNotes({
      sizeClass: 'SMALL',
      content: { AVERAGE_PERSONNEL: 2.5 },
      balanceSheet: sheet(),
    });
    expect(note(notes, 'AVERAGE_PERSONNEL')).toMatchObject({
      title: 'Henkilöstö',
      text: 'Henkilöstön keskimääräinen lukumäärä tilikauden aikana: 2,5',
      value: 2.5,
    });
  });

  it('computes the changes in equity for a small company', () => {
    const notes = buildDocumentNotes({ sizeClass: 'SMALL', content: {}, balanceSheet: sheet() });
    const equity = note(notes, 'EQUITY_CHANGES');
    expect(equity.title).toBe('Oman pääoman muutokset');
    expect(view(equity.rows)).toEqual([
      ['Sidottu oma pääoma', null, 0],
      ['Osakepääoma tilikauden alussa', 250000, 1],
      ['Osakepääoma tilikauden lopussa', 250000, 1],
      ['Sidottu oma pääoma yhteensä', 250000, 0],
      ['Vapaa oma pääoma', null, 0],
      ['Sijoitetun vapaan oman pääoman rahasto tilikauden alussa', 0, 1],
      ['Lisäys (vähennys) tilikaudella', 1000000, 1],
      ['Sijoitetun vapaan oman pääoman rahasto tilikauden lopussa', 1000000, 1],
      ['Edellisten tilikausien voitto (tappio) tilikauden alussa', 1200000, 1],
      ['Lisäys (vähennys) tilikaudella', -100000, 1],
      ['Edellisten tilikausien voitto (tappio) tilikauden lopussa', 1100000, 1],
      ['Tilikauden voitto (tappio)', 3000000, 1],
      ['Vapaa oma pääoma yhteensä', 5100000, 0],
      ['Oma pääoma yhteensä', 5350000, 0],
    ]);
    expect(equity.rows?.every((row) => row.comparisonCents === null)).toBe(true);
  });

  it('starts the changes in equity from zero in the first fiscal year', () => {
    const notes = buildDocumentNotes({ sizeClass: 'SMALL', content: {}, balanceSheet: sheet(false) });
    expect(view(note(notes, 'EQUITY_CHANGES').rows).slice(0, 4)).toEqual([
      ['Sidottu oma pääoma', null, 0],
      ['Osakepääoma tilikauden alussa', 0, 1],
      ['Lisäys (vähennys) tilikaudella', 250000, 1],
      ['Osakepääoma tilikauden lopussa', 250000, 1],
    ]);
  });

  it('computes the distributable free equity, less capitalized development costs', () => {
    const notes = buildDocumentNotes({ sizeClass: 'MICRO', content: {}, balanceSheet: sheet() });
    expect(notes.map((n) => n.key)).not.toContain('EQUITY_CHANGES');
    const distributable = note(notes, 'DISTRIBUTABLE_EQUITY');
    expect(distributable.title).toBe('Jakokelpoinen vapaa oma pääoma');
    expect(view(distributable.rows)).toEqual([
      ['Sijoitetun vapaan oman pääoman rahasto', 1000000, 0],
      ['Edellisten tilikausien voitto (tappio)', 1100000, 0],
      ['Tilikauden voitto (tappio)', 3000000, 0],
      ['Aktivoidut kehittämismenot', -300000, 0],
      ['Jakokelpoinen vapaa oma pääoma', 4800000, 0],
    ]);
  });
});
