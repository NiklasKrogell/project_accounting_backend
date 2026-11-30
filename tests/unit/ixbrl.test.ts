import { describe, expect, it } from 'vitest';
import { DOMParser, type Element } from '@xmldom/xmldom';
import type { StatementDocument } from '../../src/lib/statements/buildStatementDocument';
import { renderIxbrl } from '../../src/lib/statements/ixbrl/renderIxbrl';
import type { TaxonomyMapping } from '../../src/lib/statements/ixbrl/taxonomy';

const XHTML = 'http://www.w3.org/1999/xhtml';
const IX = 'http://www.xbrl.org/2013/inlineXBRL';
const XBRLI = 'http://www.xbrl.org/2003/instance';
const LINK = 'http://www.xbrl.org/2003/linkbase';
const XLINK = 'http://www.w3.org/1999/xlink';
const XBRLDI = 'http://xbrl.org/2006/xbrldi';

// A made-up taxonomy: the renderer is the same for any mapping.
const TAXONOMY: TaxonomyMapping = {
  schemaVersion: 'test_gaap_ind_2025-12-31',
  entryPoint: 'http://example.com/taxonomy/entry.xsd',
  entityScheme: 'http://example.com/business-id',
  namespaces: { ex: 'http://example.com/taxonomy', exd: 'http://example.com/dimensions' },
  appliesFrom: '2026-01-01',
  amounts: {
    REVENUE: { concept: 'ex:Revenue', periodType: 'duration', balance: 'credit' },
    PERSONNEL_EXPENSES: { concept: 'ex:PersonnelExpenses', periodType: 'duration', balance: 'debit' },
    PROFIT_FOR_THE_FINANCIAL_YEAR: { concept: 'ex:ProfitLoss', periodType: 'duration', balance: 'credit' },
    CASH_AND_BANK: { concept: 'ex:Cash', periodType: 'instant', balance: 'debit' },
    SHARE_CAPITAL: { concept: 'ex:ShareCapital', periodType: 'instant', balance: 'credit' },
    ASSETS_TOTAL: {
      concept: 'ex:Assets',
      periodType: 'instant',
      balance: 'debit',
      dimensions: { 'exd:Scope': 'exd:Total' },
    },
  },
  texts: {
    ACCOUNTING_PRINCIPLES: { concept: 'ex:AccountingPolicies', periodType: 'duration', balance: null },
  },
  numbers: {},
  confirmation: {
    confirmedOn: { concept: 'ex:DateOfConfirmation', periodType: 'duration', balance: null },
    profitDecision: { concept: 'ex:DecisionOnProfit', periodType: 'duration', balance: null },
  },
};

const DOCUMENT: StatementDocument = {
  version: 1,
  company: { name: 'Esimerkki & Poika Oy', businessId: '1234567-8', domicile: 'Helsinki', legalForm: 'OY', legalFormLabel: 'Osakeyhtiö' },
  period: { start: '2026-01-01', end: '2026-12-31' },
  comparisonPeriod: { start: '2025-01-01', end: '2025-12-31' },
  sizeClass: 'MICRO',
  abridgedBalanceSheet: false,
  grossResult: false,
  incomeStatement: [
    { key: 'REVENUE', kind: 'item', level: 0, label: 'Liikevaihto', cents: 300000, comparisonCents: 100000 },
    { key: 'PERSONNEL_EXPENSES', kind: 'item', level: 0, label: 'Henkilöstökulut', cents: -123456, comparisonCents: 0 },
    { key: 'PROFIT_FOR_THE_FINANCIAL_YEAR', kind: 'subtotal', level: 0, label: 'Tilikauden voitto (tappio)', cents: 176544, comparisonCents: -50000 },
  ],
  balanceSheet: [
    { key: 'ASSETS', kind: 'section', level: 0, label: 'Vastaavaa', cents: null, comparisonCents: null },
    { key: 'CASH_AND_BANK', kind: 'item', level: 2, label: 'Rahat ja pankkisaamiset', cents: 526544, comparisonCents: 350000 },
    { key: 'ASSETS_TOTAL', kind: 'total', level: 0, label: 'Vastaavaa yhteensä', cents: 526544, comparisonCents: 350000 },
    { key: 'EQUITY_AND_LIABILITIES', kind: 'section', level: 0, label: 'Vastattavaa', cents: null, comparisonCents: null },
    { key: 'SHARE_CAPITAL', kind: 'item', level: 2, label: 'Osakepääoma', cents: 250000, comparisonCents: 250000 },
    { key: 'EQUITY_AND_LIABILITIES_TOTAL', kind: 'total', level: 0, label: 'Vastattavaa yhteensä', cents: 526544, comparisonCents: 350000 },
  ],
  notes: [
    { key: 'ACCOUNTING_PRINCIPLES', title: 'Laatimisperiaatteet', text: 'Eka <kappale>.\n\nToka kappale.', value: null, rows: null },
  ],
  signatures: { place: 'Helsinki', date: '2027-03-05', signatories: [] },
  auditorNote: null,
  books: [],
  voucherTypes: [],
};

const CONFIRMATION = { confirmedOn: '2027-04-20', profitDecision: 'Voitto siirretään voittovaroihin.' };

const parse = (xml: string) => new DOMParser().parseFromString(xml, 'application/xhtml+xml');
const all = (root: { getElementsByTagNameNS(ns: string, name: string): ArrayLike<Element> }, ns: string, name: string) =>
  Array.from(root.getElementsByTagNameNS(ns, name));

function facts(xml: string) {
  return all(parse(xml), IX, 'nonFraction').map((fact) => ({
    name: fact.getAttribute('name'),
    contextRef: fact.getAttribute('contextRef'),
    sign: fact.getAttribute('sign'),
    text: fact.textContent,
  }));
}

describe('renderIxbrl', () => {
  it('is a well-formed XHTML document in Finnish', () => {
    const xml = renderIxbrl(DOCUMENT, CONFIRMATION, TAXONOMY);
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    const errors: string[] = [];
    const doc = new DOMParser({ onError: (level, message) => errors.push(`${level}: ${message}`) }).parseFromString(
      xml,
      'application/xhtml+xml',
    );
    expect(errors).toEqual([]);
    const html = doc.documentElement!;
    expect(html.namespaceURI).toBe(XHTML);
    expect(html.localName).toBe('html');
    expect(html.getAttribute('xml:lang')).toBe('fi');
    expect(all(doc, XHTML, 'title')[0]!.textContent).toBe('Esimerkki & Poika Oy – Tilinpäätös 1.1.2026–31.12.2026');
  });

  it('refers to the taxonomy entry point', () => {
    const doc = parse(renderIxbrl(DOCUMENT, CONFIRMATION, TAXONOMY));
    const [schemaRef] = all(doc, LINK, 'schemaRef');
    expect(schemaRef!.getAttributeNS(XLINK, 'href')).toBe(TAXONOMY.entryPoint);
    expect(schemaRef!.getAttributeNS(XLINK, 'type')).toBe('simple');
    expect(all(doc, IX, 'header')).toHaveLength(1);
  });

  it('identifies the company and the periods in the contexts', () => {
    const doc = parse(renderIxbrl(DOCUMENT, CONFIRMATION, TAXONOMY));
    const contexts = all(doc, XBRLI, 'context');
    const byId = new Map(contexts.map((context) => [context.getAttribute('id'), context]));
    for (const context of contexts) {
      const [identifier] = all(context, XBRLI, 'identifier');
      expect(identifier!.getAttribute('scheme')).toBe(TAXONOMY.entityScheme);
      expect(identifier!.textContent).toBe('1234567-8');
    }
    const text = (id: string, name: string) => all(byId.get(id)!, XBRLI, name)[0]?.textContent;
    expect(text('D_cur', 'startDate')).toBe('2026-01-01');
    expect(text('D_cur', 'endDate')).toBe('2026-12-31');
    expect(text('I_cur', 'instant')).toBe('2026-12-31');
    expect(text('D_prev', 'startDate')).toBe('2025-01-01');
    expect(text('I_prev', 'instant')).toBe('2025-12-31');
  });

  it('puts a fact with dimensions in a context of its own', () => {
    const xml = renderIxbrl(DOCUMENT, CONFIRMATION, TAXONOMY);
    const assets = facts(xml).filter((fact) => fact.name === 'ex:Assets');
    expect(assets.map((fact) => fact.contextRef)).toEqual(['I_cur_1', 'I_prev_1']);
    const context = all(parse(xml), XBRLI, 'context').find((c) => c.getAttribute('id') === 'I_cur_1')!;
    const [member] = all(context, XBRLDI, 'explicitMember');
    expect(member!.getAttribute('dimension')).toBe('exd:Scope');
    expect(member!.textContent).toBe('exd:Total');
    expect(all(context, XBRLI, 'instant')[0]!.textContent).toBe('2026-12-31');
  });

  it('tags each mapped amount in both columns, in euros', () => {
    const xml = renderIxbrl(DOCUMENT, CONFIRMATION, TAXONOMY);
    expect(facts(xml).filter((fact) => fact.name === 'ex:Revenue')).toEqual([
      { name: 'ex:Revenue', contextRef: 'D_cur', sign: null, text: '3 000,00' },
      { name: 'ex:Revenue', contextRef: 'D_prev', sign: null, text: '1 000,00' },
    ]);
    const [revenue] = all(parse(xml), IX, 'nonFraction');
    expect(revenue!.getAttribute('unitRef')).toBe('EUR');
    expect(revenue!.getAttribute('decimals')).toBe('2');
    expect(revenue!.getAttribute('format')).toBe('ixt:num-comma-decimal');
    expect(all(parse(xml), XBRLI, 'measure')[0]!.textContent).toBe('iso4217:EUR');
  });

  it('gives each fact the sign of its concept, whatever the statement shows', () => {
    const xml = renderIxbrl(DOCUMENT, CONFIRMATION, TAXONOMY);
    // An expense is shown negative but is a positive debit amount.
    const [personnel] = facts(xml).filter((fact) => fact.name === 'ex:PersonnelExpenses');
    expect(personnel).toMatchObject({ sign: null, text: '1 234,56' });
    const cell = all(parse(xml), IX, 'nonFraction').find((f) => f.getAttribute('name') === 'ex:PersonnelExpenses')!
      .parentNode!;
    expect(cell.textContent).toBe('-1 234,56');
    // A loss is a negative credit amount.
    const profit = facts(xml).filter((fact) => fact.name === 'ex:ProfitLoss');
    expect(profit.map((fact) => fact.sign)).toEqual([null, '-']);
  });

  it('prints what the taxonomy has no concept for without tagging it', () => {
    const xml = renderIxbrl(DOCUMENT, CONFIRMATION, TAXONOMY);
    expect(xml).toContain('VASTATTAVAA YHTEENSÄ');
    expect(facts(xml).map((fact) => fact.name)).not.toContain(undefined);
    expect(facts(xml)).toHaveLength(12);
  });

  it('tags the text notes as XHTML', () => {
    const doc = parse(renderIxbrl(DOCUMENT, CONFIRMATION, TAXONOMY));
    const principles = all(doc, IX, 'nonNumeric').find((f) => f.getAttribute('name') === 'ex:AccountingPolicies')!;
    expect(principles.getAttribute('contextRef')).toBe('D_cur');
    expect(principles.getAttribute('escape')).toBe('true');
    expect(all(principles, XHTML, 'p').map((p) => p.textContent)).toEqual(['Eka <kappale>.', 'Toka kappale.']);
  });

  it('carries the confirmation of the statement', () => {
    const doc = parse(renderIxbrl(DOCUMENT, CONFIRMATION, TAXONOMY));
    const nonNumeric = all(doc, IX, 'nonNumeric');
    const date = nonNumeric.find((f) => f.getAttribute('name') === 'ex:DateOfConfirmation')!;
    expect(date.textContent).toBe('20.4.2027');
    expect(date.getAttribute('format')).toBe('ixt:date-day-month-year');
    const decision = nonNumeric.find((f) => f.getAttribute('name') === 'ex:DecisionOnProfit')!;
    expect(decision.textContent).toBe('Voitto siirretään voittovaroihin.');
  });

  it('has no comparison contexts without a comparison period', () => {
    const xml = renderIxbrl(
      {
        ...DOCUMENT,
        comparisonPeriod: null,
        incomeStatement: DOCUMENT.incomeStatement.map((row) => ({ ...row, comparisonCents: null })),
        balanceSheet: DOCUMENT.balanceSheet.map((row) => ({ ...row, comparisonCents: null })),
      },
      CONFIRMATION,
      TAXONOMY,
    );
    const ids = all(parse(xml), XBRLI, 'context').map((context) => context.getAttribute('id'));
    expect(ids).not.toContain('D_prev');
    expect(ids).not.toContain('I_prev');
    expect(facts(xml)).toHaveLength(6);
  });
});
