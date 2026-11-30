// The digital financial statement: the StatementDocument as Inline XBRL, an
// XHTML page that reads like the PDF and carries the figures as tagged facts
// of the taxonomy PRH uses (see taxonomy.ts). This is what is uploaded to the
// trade register. DB-free.
//
// What the mapping has a concept for is tagged; anything else is printed as
// it is, untagged. Each fact gets the sign of its concept (an expense is a
// positive debit amount even though the income statement prints it negative);
// the minus sign the statement prints stays outside the tag.

import { el, xmlDocument, type XmlElement, type XmlNode } from '../../xml';
import type { DocumentNote, DocumentRow, StatementDocument } from '../buildStatementDocument';
import { formatCents } from '../pdf/statementPdf';
import type { ConceptMapping, TaxonomyMapping } from './taxonomy';

export interface IxbrlConfirmation {
  confirmedOn: string; // YYYY-MM-DD
  profitDecision: string;
}

const NAMESPACES = {
  xmlns: 'http://www.w3.org/1999/xhtml',
  'xmlns:ix': 'http://www.xbrl.org/2013/inlineXBRL',
  'xmlns:ixt': 'http://www.xbrl.org/inlineXBRL/transformation/2020-02-12',
  'xmlns:xbrli': 'http://www.xbrl.org/2003/instance',
  'xmlns:link': 'http://www.xbrl.org/2003/linkbase',
  'xmlns:xlink': 'http://www.w3.org/1999/xlink',
  'xmlns:iso4217': 'http://www.xbrl.org/2003/iso4217',
  'xmlns:xbrldi': 'http://xbrl.org/2006/xbrldi',
};

const STYLE = `
body { font-family: Roboto, Arial, sans-serif; font-size: 10pt; max-width: 760px; margin: 2em auto; }
h1 { font-size: 20pt; } h2 { font-size: 13pt; margin-top: 2em; } h3 { font-size: 11pt; }
table { border-collapse: collapse; width: 100%; }
td { padding: 1px 4px; vertical-align: top; }
td.amount, th.amount { text-align: right; white-space: nowrap; width: 8em; }
tr.strong td { font-weight: bold; }
tr.headline td { font-weight: bold; text-transform: uppercase; padding-top: 6px; }
`;

// 2026-03-05 -> 5.3.2026.
function formatDate(iso: string): string {
  const [year, month, day] = iso.split('-').map(Number);
  return `${day}.${month}.${year}`;
}

type Column = 'cur' | 'prev';

// The contexts the facts use, made as they are first needed: one per column
// and period type, and one more for each set of dimensions.
class Contexts {
  private readonly used = new Map<string, XmlElement>();
  private readonly dimensionSets = new Map<string, number>();

  constructor(
    private readonly document: StatementDocument,
    private readonly taxonomy: TaxonomyMapping,
  ) {}

  ref(mapping: ConceptMapping, column: Column): string {
    const period = column === 'cur' ? this.document.period : this.document.comparisonPeriod!;
    const dimensions = Object.entries(mapping.dimensions ?? {}).sort(([a], [b]) => (a < b ? -1 : 1));
    let id = `${mapping.periodType === 'duration' ? 'D' : 'I'}_${column}`;
    if (dimensions.length > 0) {
      const key = JSON.stringify(dimensions);
      if (!this.dimensionSets.has(key)) this.dimensionSets.set(key, this.dimensionSets.size + 1);
      id += `_${this.dimensionSets.get(key)}`;
    }
    if (!this.used.has(id)) {
      this.used.set(
        id,
        el(
          'xbrli:context',
          { id },
          el(
            'xbrli:entity',
            {},
            el('xbrli:identifier', { scheme: this.taxonomy.entityScheme }, this.document.company.businessId),
            dimensions.length > 0 &&
              el(
                'xbrli:segment',
                {},
                dimensions.map(([dimension, member]) => el('xbrldi:explicitMember', { dimension }, member)),
              ),
          ),
          el(
            'xbrli:period',
            {},
            mapping.periodType === 'duration'
              ? [el('xbrli:startDate', {}, period.start), el('xbrli:endDate', {}, period.end)]
              : el('xbrli:instant', {}, period.end),
          ),
        ),
      );
    }
    return id;
  }

  elements(): XmlElement[] {
    return [...this.used.values()];
  }
}

export function renderIxbrl(
  document: StatementDocument,
  confirmation: IxbrlConfirmation,
  taxonomy: TaxonomyMapping,
): string {
  const contexts = new Contexts(document, taxonomy);
  const hasComparison = document.comparisonPeriod !== null;
  let usesPure = false;

  // An amount cell: the statement's own sign printed, the fact tagged with the
  // sign of its concept. `natural` is the side the statement's amounts are
  // positive on where the row is.
  const amountCell = (
    cents: number | null,
    mapping: ConceptMapping | undefined,
    column: Column,
    natural: 'debit' | 'credit',
  ): XmlElement => {
    const shown = cents ?? 0;
    const text = formatCents(Math.abs(shown));
    const printedSign = shown < 0 ? '-' : '';
    if (!mapping) return el('td', { class: 'amount' }, `${printedSign}${text}`);
    const value = mapping.balance === null || mapping.balance === natural ? shown : -shown;
    return el(
      'td',
      { class: 'amount' },
      printedSign,
      el(
        'ix:nonFraction',
        {
          name: mapping.concept,
          contextRef: contexts.ref(mapping, column),
          unitRef: 'EUR',
          decimals: 2,
          format: 'ixt:num-comma-decimal',
          sign: value < 0 ? '-' : null,
        },
        text,
      ),
    );
  };

  const statementTable = (rows: DocumentRow[], natural: (row: DocumentRow) => 'debit' | 'credit', at: 'period' | 'closingDate') => {
    const heading = (period: { start: string; end: string }) =>
      at === 'period' ? `${formatDate(period.start)}–${formatDate(period.end)}` : formatDate(period.end);
    return el(
      'table',
      {},
      el(
        'tr',
        {},
        el('th', {}),
        el('th', { class: 'amount' }, heading(document.period)),
        document.comparisonPeriod && el('th', { class: 'amount' }, heading(document.comparisonPeriod)),
      ),
      rows.map((row) => {
        const headline = row.kind !== 'item';
        const label = el(
          'td',
          { style: `padding-left: ${row.level * 1.2}em` },
          headline ? row.label.toUpperCase() : row.label,
        );
        if (row.kind === 'section') return el('tr', { class: 'headline' }, label, el('td'), hasComparison && el('td'));
        const mapping = taxonomy.amounts[row.key];
        return el(
          'tr',
          { class: headline ? 'headline' : row.level === 0 ? 'strong' : null },
          label,
          amountCell(row.cents, mapping, 'cur', natural(row)),
          hasComparison && amountCell(row.comparisonCents, mapping, 'prev', natural(row)),
        );
      }),
    );
  };

  // The income statement is credit-positive; each side of the balance sheet
  // positive in its own nature.
  let side: 'debit' | 'credit' = 'debit';
  const balanceSheetNatural = (row: DocumentRow) => {
    if (row.kind === 'section') side = row.key === 'ASSETS' ? 'debit' : 'credit';
    return side;
  };

  const paragraphs = (text: string): XmlElement[] =>
    text.split(/\n\s*\n/).map((paragraph) => el('p', {}, paragraph.trim()));

  const noteContent = (note: DocumentNote): XmlNode => {
    const textMapping = taxonomy.texts[note.key];
    const numberMapping = taxonomy.numbers[note.key];
    const parts: XmlNode[] = [el('h3', {}, note.title)];
    if (note.value !== null && numberMapping) {
      usesPure = true;
      const [lead] = (note.text ?? '').split(/:\s*[^:]*$/);
      parts.push(
        el(
          'p',
          {},
          `${lead}: `,
          el(
            'ix:nonFraction',
            {
              name: numberMapping.concept,
              contextRef: contexts.ref(numberMapping, 'cur'),
              unitRef: 'pure',
              decimals: 'INF',
              format: 'ixt:num-comma-decimal',
            },
            String(note.value).replace('.', ','),
          ),
        ),
      );
    } else if (note.text !== null) {
      parts.push(
        textMapping
          ? el(
              'ix:nonNumeric',
              { name: textMapping.concept, contextRef: contexts.ref(textMapping, 'cur'), escape: 'true' },
              paragraphs(note.text),
            )
          : paragraphs(note.text),
      );
    }
    if (note.rows) {
      parts.push(
        el(
          'table',
          {},
          note.rows.map((row) =>
            el(
              'tr',
              { class: row.kind === 'item' ? null : 'strong' },
              el('td', { style: `padding-left: ${row.level * 1.2}em` }, row.label),
              row.kind === 'section' ? el('td') : amountCell(row.cents, taxonomy.amounts[row.key], 'cur', 'credit'),
            ),
          ),
        ),
      );
    }
    return parts;
  };

  const confirmedOn = taxonomy.confirmation.confirmedOn;
  const profitDecision = taxonomy.confirmation.profitDecision;
  const fullPeriod = `${formatDate(document.period.start)}–${formatDate(document.period.end)}`;
  const title = `${document.company.name} – Tilinpäätös ${fullPeriod}`;
  const { place, date, signatories } = document.signatures;

  // The body first, so that the contexts it uses are known for the header.
  const body: XmlNode[] = [
    el('h1', {}, document.company.name),
    el('p', {}, 'TILINPÄÄTÖS'),
    el('p', {}, `Tilikausi ${fullPeriod}`),
    el('p', {}, `Y-tunnus ${document.company.businessId}`),
    document.company.domicile && el('p', {}, `Kotipaikka ${document.company.domicile}`),
    el('h2', {}, 'TULOSLASKELMA'),
    statementTable(document.incomeStatement, () => 'credit', 'period'),
    el('h2', {}, 'TASE'),
    statementTable(document.balanceSheet, balanceSheetNatural, 'closingDate'),
    el('h2', {}, 'LIITETIEDOT'),
    document.notes.map(noteContent),
    el('h2', {}, 'PÄIVÄYS JA ALLEKIRJOITUKSET'),
    (place || date) && el('p', {}, [place, date ? formatDate(date) : null].filter(Boolean).join(' ')),
    signatories.map((signatory) => el('p', {}, `${signatory.name}, ${signatory.roleLabel}`)),
    document.auditorNote && [el('h3', {}, 'Tilinpäätösmerkintä'), paragraphs(document.auditorNote)],
    el('h2', {}, 'TILINPÄÄTÖKSEN VAHVISTAMINEN'),
    el(
      'p',
      {},
      'Yhtiökokous on vahvistanut tilinpäätöksen ',
      confirmedOn
        ? el(
            'ix:nonNumeric',
            {
              name: confirmedOn.concept,
              contextRef: contexts.ref(confirmedOn, 'cur'),
              format: 'ixt:date-day-month-year',
            },
            formatDate(confirmation.confirmedOn),
          )
        : formatDate(confirmation.confirmedOn),
      '.',
    ),
    el('p', {}, 'Päätös tilikauden tuloksen käsittelystä:'),
    profitDecision
      ? el(
          'p',
          {},
          el(
            'ix:nonNumeric',
            { name: profitDecision.concept, contextRef: contexts.ref(profitDecision, 'cur'), escape: 'false' },
            confirmation.profitDecision,
          ),
        )
      : el('p', {}, confirmation.profitDecision),
  ];

  const header = el(
    'div',
    { style: 'display: none' },
    el(
      'ix:header',
      {},
      el(
        'ix:references',
        {},
        el('link:schemaRef', { 'xlink:type': 'simple', 'xlink:href': taxonomy.entryPoint }),
      ),
      el(
        'ix:resources',
        {},
        contexts.elements(),
        el('xbrli:unit', { id: 'EUR' }, el('xbrli:measure', {}, 'iso4217:EUR')),
        usesPure && el('xbrli:unit', { id: 'pure' }, el('xbrli:measure', {}, 'xbrli:pure')),
      ),
    ),
  );

  const namespaces = Object.fromEntries(
    Object.entries(taxonomy.namespaces).map(([prefix, uri]) => [`xmlns:${prefix}`, uri]),
  );

  return xmlDocument(
    el(
      'html',
      { ...NAMESPACES, ...namespaces, 'xml:lang': 'fi' },
      el(
        'head',
        {},
        el('meta', { 'http-equiv': 'Content-Type', content: 'text/html; charset=UTF-8' }),
        el('title', {}, title),
        el('style', { type: 'text/css' }, STYLE),
      ),
      el('body', {}, header, body),
    ),
  );
}
