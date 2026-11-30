import { describe, expect, it } from 'vitest';
import type { Content, TDocumentDefinitions } from 'pdfmake/interfaces';
import type { StatementDocument } from '../../src/lib/statements/buildStatementDocument';
import {
  formatCents,
  renderStatementPdf,
  statementPdfDefinition,
} from '../../src/lib/statements/pdf/statementPdf';

const DOCUMENT: StatementDocument = {
  version: 1,
  company: {
    name: 'Esimerkki Oy',
    businessId: '1234567-8',
    domicile: 'Helsinki',
    legalForm: 'OY',
    legalFormLabel: 'Osakeyhtiö',
  },
  period: { start: '2026-01-01', end: '2026-12-31' },
  comparisonPeriod: { start: '2025-01-01', end: '2025-12-31' },
  sizeClass: 'MICRO',
  abridgedBalanceSheet: false,
  grossResult: false,
  incomeStatement: [
    { key: 'REVENUE', kind: 'item', level: 0, label: 'Liikevaihto', cents: 300000, comparisonCents: 100000 },
    { key: 'PERSONNEL_EXPENSES', kind: 'item', level: 0, label: 'Henkilöstökulut', cents: -123456, comparisonCents: 0 },
    {
      key: 'PROFIT_FOR_THE_FINANCIAL_YEAR',
      kind: 'subtotal',
      level: 0,
      label: 'Tilikauden voitto (tappio)',
      cents: 176544,
      comparisonCents: 100000,
    },
  ],
  balanceSheet: [
    { key: 'ASSETS', kind: 'section', level: 0, label: 'Vastaavaa', cents: null, comparisonCents: null },
    { key: 'CASH_AND_BANK', kind: 'item', level: 2, label: 'Rahat ja pankkisaamiset', cents: 526544, comparisonCents: 350000 },
    { key: 'ASSETS_TOTAL', kind: 'total', level: 0, label: 'Vastaavaa yhteensä', cents: 526544, comparisonCents: 350000 },
  ],
  notes: [
    {
      key: 'ACCOUNTING_PRINCIPLES',
      title: 'Tilinpäätöksen laatimisperiaatteet',
      text: 'Ensimmäinen kappale.\n\nToinen kappale.',
      value: null,
      rows: null,
    },
    {
      key: 'DISTRIBUTABLE_EQUITY',
      title: 'Jakokelpoinen vapaa oma pääoma',
      text: null,
      value: null,
      rows: [
        { key: 'DISTRIBUTABLE_EQUITY.TOTAL', kind: 'total', level: 0, label: 'Jakokelpoinen vapaa oma pääoma', cents: 276544, comparisonCents: null },
      ],
    },
  ],
  signatures: {
    place: 'Helsinki',
    date: '2027-03-05',
    signatories: [
      { name: 'Maija Meikäläinen', role: 'BOARD_CHAIR', roleLabel: 'Hallituksen puheenjohtaja' },
      { name: 'Matti Meikäläinen', role: 'CEO', roleLabel: 'Toimitusjohtaja' },
    ],
  },
  auditorNote: null,
  books: [{ name: 'Päiväkirja', storage: 'sähköisessä muodossa' }],
  voucherTypes: [{ code: 'MEMOVOUCHER', label: 'Muistiotositteet' }],
};

// Every piece of text in a definition, in order: what the reader would see.
function texts(node: unknown): string[] {
  if (typeof node === 'string') return [node];
  if (Array.isArray(node)) return node.flatMap(texts);
  if (node && typeof node === 'object') {
    const object = node as Record<string, unknown>;
    return ['text', 'stack', 'columns', 'table', 'body', 'ul', 'ol', 'toc', 'title'].flatMap((key) =>
      key in object ? texts(object[key]) : [],
    );
  }
  return [];
}

const contentTexts = (definition: TDocumentDefinitions) => texts(definition.content as Content);

describe('formatCents', () => {
  it('writes euros the Finnish way, without the currency', () => {
    expect(formatCents(123456789)).toBe('1 234 567,89');
    expect(formatCents(-123456)).toBe('-1 234,56');
    expect(formatCents(5)).toBe('0,05');
    expect(formatCents(0)).toBe('0,00');
  });
});

describe('statementPdfDefinition', () => {
  it('opens with a cover page naming the company and the fiscal year', () => {
    const all = contentTexts(statementPdfDefinition(DOCUMENT));
    expect(all.slice(0, 5)).toEqual([
      'Esimerkki Oy',
      'TILINPÄÄTÖS',
      'Tilikausi 1.1.2026–31.12.2026',
      'Y-tunnus 1234567-8',
      'Kotipaikka Helsinki',
    ]);
  });

  it('has the parts of a tasekirja in order, with a table of contents', () => {
    const definition = statementPdfDefinition(DOCUMENT);
    const headings = (definition.content as { tocItem?: boolean; text?: string }[])
      .filter((node) => node.tocItem)
      .map((node) => node.text);
    expect(headings).toEqual([
      'TULOSLASKELMA',
      'TASE',
      'LIITETIEDOT',
      'PÄIVÄYS JA ALLEKIRJOITUKSET',
      'LUETTELO KIRJANPITOKIRJOISTA JA TOSITELAJEISTA',
    ]);
    expect(contentTexts(definition)).toContain('SISÄLLYSLUETTELO');
  });

  it('prints the statements with a comparison column', () => {
    const all = contentTexts(statementPdfDefinition(DOCUMENT));
    expect(all).toEqual(expect.arrayContaining(['1.1.–31.12.2026', '1.1.–31.12.2025']));
    const revenue = all.indexOf('Liikevaihto');
    expect(all.slice(revenue, revenue + 3)).toEqual(['Liikevaihto', '3 000,00', '1 000,00']);
    const personnel = all.indexOf('Henkilöstökulut');
    expect(all.slice(personnel, personnel + 3)).toEqual(['Henkilöstökulut', '-1 234,56', '0,00']);
    expect(all).toContain('TILIKAUDEN VOITTO (TAPPIO)');
    expect(all).toContain('VASTAAVAA YHTEENSÄ');
  });

  it('heads the balance sheet with the closing dates, not the periods', () => {
    const all = contentTexts(statementPdfDefinition(DOCUMENT));
    const balanceSheet = all.slice(all.indexOf('TASE'));
    expect(balanceSheet.slice(1, 4)).toEqual(['', '31.12.2026', '31.12.2025']);
  });

  it('prints one amount column without a comparison period', () => {
    const all = contentTexts(statementPdfDefinition({ ...DOCUMENT, comparisonPeriod: null }));
    const revenue = all.indexOf('Liikevaihto');
    expect(all.slice(revenue, revenue + 2)).toEqual(['Liikevaihto', '3 000,00']);
    expect(all).not.toContain('1.1.–31.12.2025');
  });

  it('prints the notes, their paragraphs and tables', () => {
    const all = contentTexts(statementPdfDefinition(DOCUMENT));
    expect(all).toEqual(
      expect.arrayContaining([
        'Tilinpäätöksen laatimisperiaatteet',
        'Ensimmäinen kappale.',
        'Toinen kappale.',
        '2 765,44',
      ]),
    );
  });

  it('dates the statement and leaves a line for each signature', () => {
    const all = contentTexts(statementPdfDefinition(DOCUMENT));
    expect(all).toContain('Helsinki 5.3.2027');
    expect(all).toEqual(
      expect.arrayContaining([
        'Maija Meikäläinen',
        'Hallituksen puheenjohtaja',
        'Matti Meikäläinen',
        'Toimitusjohtaja',
      ]),
    );
  });

  it('leaves the place and date to be written by hand when not given', () => {
    const all = contentTexts(
      statementPdfDefinition({ ...DOCUMENT, signatures: { ...DOCUMENT.signatures, place: null, date: null } }),
    );
    expect(all).toContain('Paikka ja aika: ______________________________');
  });

  it('includes the auditor\'s note only when there is one', () => {
    expect(contentTexts(statementPdfDefinition(DOCUMENT))).not.toContain('TILINPÄÄTÖSMERKINTÄ');
    const audited = contentTexts(
      statementPdfDefinition({ ...DOCUMENT, auditorNote: 'Suoritetusta tilintarkastuksesta on annettu kertomus.' }),
    );
    expect(audited).toEqual(
      expect.arrayContaining(['TILINPÄÄTÖSMERKINTÄ', 'Suoritetusta tilintarkastuksesta on annettu kertomus.']),
    );
  });

  it('lists the books and the voucher types', () => {
    const all = contentTexts(statementPdfDefinition(DOCUMENT));
    expect(all).toEqual(expect.arrayContaining(['Päiväkirja', 'sähköisessä muodossa', 'Muistiotositteet']));
  });

  it('numbers the pages', () => {
    const definition = statementPdfDefinition(DOCUMENT);
    const footer = (definition.footer as (page: number, count: number) => Content)(2, 7);
    expect(texts(footer)).toContain('Sivu 2 / 7');
  });
});

describe('renderStatementPdf', () => {
  it('renders a PDF', async () => {
    const pdf = await renderStatementPdf(DOCUMENT);
    expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(pdf.length).toBeGreaterThan(5000);
  });
});
