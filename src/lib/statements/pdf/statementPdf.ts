// The financial statement as a printable PDF: the tasekirja to be signed and
// kept. statementPdfDefinition lays a StatementDocument out as a pdfmake
// document definition (pure, unit-tested); renderStatementPdf prints it.
//
// The PDF carries what the law asks of a small company's tasekirja: the
// income statement and the balance sheet with comparison figures, the notes,
// the date and the signatures (with lines to sign on), the auditor's note when
// audited, and the list of books and voucher types. Its pages are numbered.

import path from 'node:path';
import type * as PdfMake from 'pdfmake';
import type { Content, TDocumentDefinitions, TableCell } from 'pdfmake/interfaces';
import type { DocumentRow, StatementDocument } from '../buildStatementDocument';

// pdfmake exports an instance whose methods live on its class, which an ES
// namespace import would not carry over, so it is required as it is.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const pdfmake = require('pdfmake') as typeof PdfMake;

const FONT_DIR = path.join(path.dirname(require.resolve('pdfmake/package.json')), 'fonts', 'Roboto');

pdfmake.setFonts({
  Roboto: {
    normal: path.join(FONT_DIR, 'Roboto-Regular.ttf'),
    bold: path.join(FONT_DIR, 'Roboto-Medium.ttf'),
    italics: path.join(FONT_DIR, 'Roboto-Italic.ttf'),
    bolditalics: path.join(FONT_DIR, 'Roboto-MediumItalic.ttf'),
  },
});
// The definition is ours, but it carries text users typed: nothing in it may
// make pdfmake read a file other than the fonts, or fetch anything.
pdfmake.setLocalAccessPolicy((file) => path.resolve(file).startsWith(FONT_DIR));
pdfmake.setUrlAccessPolicy(() => false);

const NBSP = ' ';

// Euros from cents the Finnish way, without the currency: 1 234,56.
export function formatCents(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const absolute = Math.abs(cents);
  const euros = Math.floor(absolute / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, NBSP);
  return `${sign}${euros},${String(absolute % 100).padStart(2, '0')}`;
}

// 2026-03-05 -> 5.3.2026, as Finnish documents write a date.
function formatDate(iso: string): string {
  const [year, month, day] = iso.split('-').map(Number);
  return `${day}.${month}.${year}`;
}

const dayMonth = (iso: string) => formatDate(iso).replace(/\d+$/, '');

// The period as a column heading: 1.1.–31.12.2026 within one year.
function shortPeriod(period: { start: string; end: string }): string {
  return period.start.slice(0, 4) === period.end.slice(0, 4)
    ? `${dayMonth(period.start)}–${formatDate(period.end)}`
    : `${formatDate(period.start)}–${formatDate(period.end)}`;
}

const INDENT = 12;
const AMOUNT_WIDTH = 85;

// The column headings: the periods for the income statement, the closing
// dates for the balance sheet.
function columnHeadings(document: StatementDocument, at: 'period' | 'closingDate'): string[] {
  const heading = (period: { start: string; end: string }) =>
    at === 'period' ? shortPeriod(period) : formatDate(period.end);
  return [
    heading(document.period),
    ...(document.comparisonPeriod ? [heading(document.comparisonPeriod)] : []),
  ];
}

function statementTable(
  rows: DocumentRow[],
  document: StatementDocument,
  headings: string[],
  // Rows below this level are breakdowns, printed in the normal weight.
  outerLevels: number,
  // The level that is not indented.
  indentFrom: number,
): Content {
  const hasComparison = document.comparisonPeriod !== null;
  const header: TableCell[] = [
    { text: '' },
    ...headings.map((text): TableCell => ({ text, style: 'columnHeading' })),
  ];
  const body: TableCell[][] = rows.map((row) => {
    const strong = row.kind !== 'item' || row.level < outerLevels;
    const headline = row.kind === 'section' || row.kind === 'subtotal' || row.kind === 'total';
    const label: TableCell = {
      text: headline ? row.label.toUpperCase() : row.label,
      bold: strong,
      margin: [Math.max(0, row.level - indentFrom) * INDENT, headline ? 4 : 0, 0, 0],
    };
    if (row.kind === 'section') {
      return [label, { text: '' }, ...(hasComparison ? [{ text: '' }] : [])];
    }
    const amount = (cents: number | null): TableCell => ({
      text: formatCents(cents ?? 0),
      alignment: 'right',
      bold: strong,
      margin: [0, headline ? 4 : 0, 0, 0],
    });
    return [label, amount(row.cents), ...(hasComparison ? [amount(row.comparisonCents)] : [])];
  });
  return {
    table: {
      headerRows: 1,
      widths: ['*', AMOUNT_WIDTH, ...(hasComparison ? [AMOUNT_WIDTH] : [])],
      body: [header, ...body],
    },
    layout: 'noBorders',
  };
}

function noteContent(note: StatementDocument['notes'][number]): Content[] {
  const content: Content[] = [{ text: note.title, style: 'h2' }];
  for (const paragraph of note.text?.split(/\n\s*\n/) ?? []) {
    content.push({ text: paragraph.trim(), margin: [0, 0, 0, 6] });
  }
  if (note.rows) {
    content.push({
      table: {
        widths: ['*', AMOUNT_WIDTH],
        body: note.rows.map((row): TableCell[] =>
          row.kind === 'section'
            ? [{ text: row.label, bold: true, margin: [0, 4, 0, 0] }, { text: '' }]
            : [
                { text: row.label, bold: row.kind === 'total', margin: [row.level * INDENT, 0, 0, 0] },
                { text: formatCents(row.cents ?? 0), alignment: 'right', bold: row.kind === 'total' },
              ],
        ),
      },
      layout: 'noBorders',
      margin: [0, 0, 0, 6],
    });
  }
  return content;
}

function signatureContent(document: StatementDocument): Content[] {
  const { place, date, signatories } = document.signatures;
  const dated =
    place || date
      ? [place, date ? formatDate(date) : null].filter((part): part is string => !!part).join(' ')
      : 'Paikka ja aika: ______________________________';
  const blocks: Content[] = signatories.map(
    (signatory): Content => ({
      stack: [
        { text: '_______________________________', margin: [0, 36, 0, 2] },
        { text: signatory.name },
        { text: signatory.roleLabel, style: 'muted' },
      ],
    }),
  );
  // Two signatures side by side.
  const rows: Content[] = [];
  for (let i = 0; i < blocks.length; i += 2) {
    rows.push({ columns: [blocks[i]!, blocks[i + 1] ?? { text: '' }], columnGap: 24 });
  }
  return [{ text: dated, margin: [0, 0, 0, 8] }, ...rows];
}

export function statementPdfDefinition(document: StatementDocument): TDocumentDefinitions {
  const company = document.company;
  const fullPeriod = `${formatDate(document.period.start)}–${formatDate(document.period.end)}`;
  const heading = (text: string, pageBreak = true): Content => ({
    text,
    style: 'h1',
    tocItem: true,
    ...(pageBreak ? { pageBreak: 'before' as const } : {}),
  });

  const content: Content[] = [
    // Cover page.
    { text: company.name, style: 'coverTitle', margin: [0, 180, 0, 12] },
    { text: 'TILINPÄÄTÖS', style: 'coverSubtitle' },
    { text: `Tilikausi ${fullPeriod}`, margin: [0, 24, 0, 4] },
    { text: `Y-tunnus ${company.businessId}`, margin: [0, 0, 0, 4] },
    ...(company.domicile ? [{ text: `Kotipaikka ${company.domicile}` }] : []),
    {
      toc: { title: { text: 'SISÄLLYSLUETTELO', style: 'h1' } },
      pageBreak: 'before',
    },
    heading('TULOSLASKELMA'),
    statementTable(document.incomeStatement, document, columnHeadings(document, 'period'), 1, 0),
    heading('TASE'),
    statementTable(document.balanceSheet, document, columnHeadings(document, 'closingDate'), 2, 1),
    heading('LIITETIEDOT'),
    ...document.notes.flatMap(noteContent),
    heading('PÄIVÄYS JA ALLEKIRJOITUKSET'),
    ...signatureContent(document),
    ...(document.auditorNote
      ? [
          { text: 'TILINPÄÄTÖSMERKINTÄ', style: 'h2', margin: [0, 24, 0, 6] } as Content,
          { text: document.auditorNote },
        ]
      : []),
    heading('LUETTELO KIRJANPITOKIRJOISTA JA TOSITELAJEISTA'),
    { text: 'Kirjanpitokirjat', style: 'h2' },
    {
      table: {
        widths: ['*', '*'],
        body: document.books.map((book): TableCell[] => [{ text: book.name }, { text: book.storage }]),
      },
      layout: 'noBorders',
      margin: [0, 0, 0, 12],
    },
    { text: 'Tositelajit', style: 'h2' },
    { ul: document.voucherTypes.map((type) => type.label) },
  ];

  return {
    pageSize: 'A4',
    pageMargins: [56, 56, 56, 56],
    info: {
      title: `${company.name} – Tilinpäätös ${fullPeriod}`,
      author: company.name,
      subject: 'Tilinpäätös',
    },
    header: (currentPage: number): Content =>
      currentPage === 1
        ? { text: '' }
        : {
            text: `${company.name} – Tilinpäätös ${fullPeriod}`,
            style: 'muted',
            margin: [56, 28, 56, 0],
          },
    footer: (currentPage: number, pageCount: number): Content => ({
      columns: [
        { text: `${company.name} (${company.businessId})`, style: 'muted' },
        { text: `Sivu ${currentPage} / ${pageCount}`, style: 'muted', alignment: 'right' },
      ],
      margin: [56, 16, 56, 0],
    }),
    content,
    defaultStyle: { font: 'Roboto', fontSize: 10, lineHeight: 1.2 },
    styles: {
      coverTitle: { fontSize: 24, bold: true },
      coverSubtitle: { fontSize: 16, bold: true },
      h1: { fontSize: 14, bold: true, margin: [0, 0, 0, 12] },
      h2: { fontSize: 11, bold: true, margin: [0, 10, 0, 4] },
      columnHeading: { bold: true, alignment: 'right' },
      muted: { fontSize: 8, color: '#555555' },
    },
  };
}

export async function renderStatementPdf(document: StatementDocument): Promise<Buffer> {
  const pdf = pdfmake.createPdf(statementPdfDefinition(document));
  return Buffer.from(await pdf.getBuffer());
}
