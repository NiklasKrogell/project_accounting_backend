// The notes (liitetiedot) of a micro or small company's financial statements,
// as data: which notes there are, in which order they are printed, what kind
// of content each takes, and which a size class must have. DB-free.
//
// Text and number notes are entered by the user and stored in
// FinancialStatement.notes; computed notes are drawn from the balance sheet
// and never stored. The list follows PMA 1753/2015 chapters 3 (pienyritys)
// and 4 (mikroyritys) and the Limited Liability Companies Act for an oy; it is
// to be checked against the PRH SBR taxonomy's applier guide, which also
// gives each note its concept for the digital statement.

import { z } from 'zod';
import type { BalanceSheetItem, CompanySizeClass } from '../../generated/prisma/client';
import type { BalanceSheet, BalanceSheetNode } from '../balanceSheet';
import { toCents } from '../money';
import type { DocumentNote, DocumentRow } from './buildStatementDocument';
import { balanceSheetLabel } from './labels.fi';

export type NoteKey =
  | 'ACCOUNTING_PRINCIPLES'
  | 'EXCEPTIONAL_ITEMS'
  | 'SUBSEQUENT_EVENTS'
  | 'AVERAGE_PERSONNEL'
  | 'GUARANTEES_AND_COMMITMENTS'
  | 'MANAGEMENT_LOANS'
  | 'RELATED_PARTY_TRANSACTIONS'
  | 'EQUITY_CHANGES'
  | 'DISTRIBUTABLE_EQUITY'
  | 'PROFIT_PROPOSAL';

export type NoteKind = 'text' | 'number' | 'computed';

export interface NoteDefinition {
  key: NoteKey;
  title: string;
  kind: NoteKind;
  // Text and number notes: the size classes that must have content.
  // Computed notes: the size classes they are included for.
  requiredFor: readonly CompanySizeClass[];
  // What a new draft starts with, if anything.
  defaultText?: (sizeClass: CompanySizeClass) => string;
}

const BOTH: readonly CompanySizeClass[] = ['MICRO', 'SMALL'];

// Printed in this order.
export const NOTES_CATALOG: readonly NoteDefinition[] = [
  {
    key: 'ACCOUNTING_PRINCIPLES',
    title: 'Tilinpäätöksen laatimisperiaatteet',
    kind: 'text',
    requiredFor: BOTH,
    defaultText: (sizeClass) =>
      'Tilinpäätös on laadittu noudattaen pien- ja mikroyrityksen tilinpäätöksessä esitettävistä ' +
      'tiedoista annetun valtioneuvoston asetuksen (1753/2015) ' +
      (sizeClass === 'MICRO' ? 'mikroyrityssäännöksiä.' : 'pienyrityssäännöksiä.'),
  },
  {
    key: 'EXCEPTIONAL_ITEMS',
    title: 'Poikkeukselliset tuotot ja kulut',
    kind: 'text',
    requiredFor: [],
  },
  {
    key: 'SUBSEQUENT_EVENTS',
    title: 'Tilikauden päättymisen jälkeiset olennaiset tapahtumat',
    kind: 'text',
    requiredFor: [],
  },
  {
    key: 'AVERAGE_PERSONNEL',
    title: 'Henkilöstö',
    kind: 'number',
    requiredFor: ['SMALL'],
  },
  {
    key: 'GUARANTEES_AND_COMMITMENTS',
    title: 'Vakuudet ja vastuusitoumukset',
    kind: 'text',
    requiredFor: BOTH,
    defaultText: () => 'Yhtiöllä ei ole annettuja vakuuksia eikä vastuusitoumuksia.',
  },
  {
    key: 'MANAGEMENT_LOANS',
    title: 'Johdolle annetut rahalainat, vakuudet ja vastuusitoumukset',
    kind: 'text',
    requiredFor: [],
  },
  {
    key: 'RELATED_PARTY_TRANSACTIONS',
    title: 'Lähipiiriliiketoimet',
    kind: 'text',
    requiredFor: [],
  },
  {
    key: 'EQUITY_CHANGES',
    title: 'Oman pääoman muutokset',
    kind: 'computed',
    requiredFor: ['SMALL'],
  },
  {
    key: 'DISTRIBUTABLE_EQUITY',
    title: 'Jakokelpoinen vapaa oma pääoma',
    kind: 'computed',
    requiredFor: BOTH,
  },
  {
    key: 'PROFIT_PROPOSAL',
    title: 'Hallituksen ehdotus tilikauden tuloksen käsittelystä',
    kind: 'text',
    requiredFor: BOTH,
    defaultText: () =>
      'Hallitus esittää, että tilikauden tulos kirjataan edellisten tilikausien voitto (tappio) ' +
      '-tilille eikä osinkoa jaeta.',
  },
];

const TEXT_MAX_LENGTH = 10000;

const textNote = z.string().trim().max(TEXT_MAX_LENGTH);
// The average number of personnel may be a fraction (part-time, part-year),
// to one decimal.
const numberNote = z
  .number()
  .min(0)
  .max(1_000_000)
  .refine((value) => Math.abs(value * 10 - Math.round(value * 10)) < 1e-9, 'At most one decimal');

// What may be stored in FinancialStatement.notes: the text and number notes,
// none required here (missingNotes says what a statement still lacks).
export const notesContentSchema = z
  .object(
    Object.fromEntries(
      NOTES_CATALOG.filter((note) => note.kind !== 'computed').map((note) => [
        note.key,
        note.kind === 'text' ? textNote : numberNote,
      ]),
    ) as Record<string, z.ZodTypeAny>,
  )
  .partial()
  .strict();

export type NotesContent = Partial<Record<NoteKey, string | number>>;

export function defaultNotes(sizeClass: CompanySizeClass): NotesContent {
  const content: NotesContent = {};
  for (const note of NOTES_CATALOG) {
    if (note.defaultText) content[note.key] = note.defaultText(sizeClass);
  }
  return content;
}

const hasContent = (value: string | number | undefined): boolean =>
  typeof value === 'number' || (typeof value === 'string' && value.trim() !== '');

// The entered notes the size class requires but that have no content.
export function missingNotes(sizeClass: CompanySizeClass, content: NotesContent): NoteKey[] {
  return NOTES_CATALOG.filter(
    (note) =>
      note.kind !== 'computed' &&
      note.requiredFor.includes(sizeClass) &&
      !hasContent(content[note.key]),
  ).map((note) => note.key);
}

// Equity items, split as the Limited Liability Companies Act does: restricted
// (sidottu) and free (vapaa) equity. Reserves under the articles are taken as
// free, which is the usual case.
const RESTRICTED_EQUITY: readonly BalanceSheetItem[] = [
  'SHARE_CAPITAL',
  'SHARE_PREMIUM_RESERVE',
  'REVALUATION_RESERVE',
  'RESERVE_FUND',
  'FAIR_VALUE_RESERVE',
];
const FREE_EQUITY: readonly BalanceSheetItem[] = [
  'INVESTED_UNRESTRICTED_EQUITY_RESERVE',
  'RESERVES_UNDER_ARTICLES',
  'OTHER_RESERVES',
  'RETAINED_EARNINGS',
];

// In an oy's equity notes the share capital goes by its own name.
const equityLabel = (key: BalanceSheetItem): string =>
  key === 'SHARE_CAPITAL' ? 'Osakepääoma' : balanceSheetLabel(key);

interface NodeCents {
  cents: number;
  comparisonCents: number;
}

function findNode(sheet: BalanceSheet, key: BalanceSheetItem): NodeCents {
  const search = (nodes: readonly BalanceSheetNode[]): BalanceSheetNode | null => {
    for (const node of nodes) {
      if (node.key === key) return node;
      const found = search(node.children);
      if (found) return found;
    }
    return null;
  };
  for (const side of sheet.sides) {
    for (const section of side.classes) {
      const node = search(section.items);
      if (node) {
        return {
          cents: toCents(node.amount),
          comparisonCents: node.comparisonAmount === null ? 0 : toCents(node.comparisonAmount),
        };
      }
    }
  }
  return { cents: 0, comparisonCents: 0 };
}

const amountRow = (key: string, label: string, cents: number | null, level: number): DocumentRow => ({
  key,
  kind: 'item',
  level,
  label,
  cents,
  comparisonCents: null,
});

// Oman pääoman muutokset: each equity item at the start and the end of the
// year, with the change between. The start is last year's balance sheet; in
// the first fiscal year (no comparison) everything starts from zero. Last
// year's profit is part of the retained earnings at the start.
function equityChangeRows(sheet: BalanceSheet): DocumentRow[] {
  const profit = findNode(sheet, 'PROFIT_FOR_THE_FINANCIAL_YEAR');
  const itemRows = (key: BalanceSheetItem): { rows: DocumentRow[]; end: number } => {
    const node = findNode(sheet, key);
    const begin =
      key === 'RETAINED_EARNINGS'
        ? node.comparisonCents + profit.comparisonCents
        : node.comparisonCents;
    if (begin === 0 && node.cents === 0) return { rows: [], end: 0 };
    const label = equityLabel(key);
    const change = node.cents - begin;
    return {
      rows: [
        amountRow(`EQUITY_CHANGES.${key}.BEGIN`, `${label} tilikauden alussa`, begin, 1),
        ...(change !== 0
          ? [amountRow(`EQUITY_CHANGES.${key}.CHANGE`, 'Lisäys (vähennys) tilikaudella', change, 1)]
          : []),
        amountRow(`EQUITY_CHANGES.${key}.END`, `${label} tilikauden lopussa`, node.cents, 1),
      ],
      end: node.cents,
    };
  };

  const section = (
    name: 'RESTRICTED' | 'FREE',
    title: string,
    keys: readonly BalanceSheetItem[],
    extra: DocumentRow[],
    extraCents: number,
  ): { rows: DocumentRow[]; total: number } => {
    const items = keys.map(itemRows);
    const total = items.reduce((sum, item) => sum + item.end, 0) + extraCents;
    const body = [...items.flatMap((item) => item.rows), ...extra];
    if (body.length === 0) return { rows: [], total: 0 };
    return {
      rows: [
        { ...amountRow(`EQUITY_CHANGES.${name}`, title, null, 0), kind: 'section' },
        ...body,
        { ...amountRow(`EQUITY_CHANGES.${name}_TOTAL`, `${title} yhteensä`, total, 0), kind: 'total' },
      ],
      total,
    };
  };

  const restricted = section('RESTRICTED', 'Sidottu oma pääoma', RESTRICTED_EQUITY, [], 0);
  const profitRows =
    profit.cents !== 0
      ? [amountRow('EQUITY_CHANGES.PROFIT_FOR_THE_FINANCIAL_YEAR', 'Tilikauden voitto (tappio)', profit.cents, 1)]
      : [];
  const free = section('FREE', 'Vapaa oma pääoma', FREE_EQUITY, profitRows, profit.cents);
  return [
    ...restricted.rows,
    ...free.rows,
    {
      ...amountRow('EQUITY_CHANGES.TOTAL', 'Oma pääoma yhteensä', restricted.total + free.total, 0),
      kind: 'total',
    },
  ];
}

// Laskelma jakokelpoisesta vapaasta omasta pääomasta: the free equity less
// the capitalized development costs.
function distributableEquityRows(sheet: BalanceSheet): DocumentRow[] {
  const rows: DocumentRow[] = [];
  let total = 0;
  for (const key of [...FREE_EQUITY, 'PROFIT_FOR_THE_FINANCIAL_YEAR' as const]) {
    const { cents } = findNode(sheet, key);
    if (cents === 0) continue;
    rows.push(amountRow(`DISTRIBUTABLE_EQUITY.${key}`, equityLabel(key), cents, 0));
    total += cents;
  }
  const development = findNode(sheet, 'DEVELOPMENT_EXPENDITURE').cents;
  if (development !== 0) {
    rows.push(
      amountRow('DISTRIBUTABLE_EQUITY.DEVELOPMENT_EXPENDITURE', 'Aktivoidut kehittämismenot', -development, 0),
    );
    total -= development;
  }
  rows.push({
    ...amountRow('DISTRIBUTABLE_EQUITY.TOTAL', 'Jakokelpoinen vapaa oma pääoma', total, 0),
    kind: 'total',
  });
  return rows;
}

const formatNumber = (value: number): string => String(value).replace('.', ',');

export interface DocumentNotesInput {
  sizeClass: CompanySizeClass;
  content: NotesContent;
  balanceSheet: BalanceSheet;
}

// The notes as printed: those with content, and the computed ones the size
// class includes, in catalog order.
export function buildDocumentNotes(input: DocumentNotesInput): DocumentNote[] {
  const notes: DocumentNote[] = [];
  for (const definition of NOTES_CATALOG) {
    const base = { key: definition.key, title: definition.title, text: null, value: null, rows: null };
    if (definition.kind === 'computed') {
      if (!definition.requiredFor.includes(input.sizeClass)) continue;
      const rows =
        definition.key === 'EQUITY_CHANGES'
          ? equityChangeRows(input.balanceSheet)
          : distributableEquityRows(input.balanceSheet);
      notes.push({ ...base, rows });
      continue;
    }
    const value = input.content[definition.key];
    if (!hasContent(value)) continue;
    if (definition.kind === 'number' && typeof value === 'number') {
      notes.push({
        ...base,
        text: `Henkilöstön keskimääräinen lukumäärä tilikauden aikana: ${formatNumber(value)}`,
        value,
      });
    } else if (typeof value === 'string') {
      notes.push({ ...base, text: value.trim() });
    }
  }
  return notes;
}
