import { describe, expect, it } from 'vitest';
import {
  buildSalesEntry,
  computeRow,
  hasAtMostDecimals,
  invoiceTotals,
  remainingCreditCents,
  rowNetCents,
  vatReasonProblem,
  type SalesEntryRow,
} from '../../src/lib/salesInvoice';
import { buildVatLines, splitVat } from '../../src/lib/vat';
import { toCents } from '../../src/lib/money';
import { parseDateOnly } from '../../src/lib/dateOnly';

const figures = (quantity: number, unitPrice: number, discountPercent = 0, vatRate = 25.5) => ({
  quantity,
  unitPrice,
  discountPercent,
  vatRate,
});

describe('rowNetCents', () => {
  it('multiplies the quantity by the unit price', () => {
    expect(rowNetCents(figures(1, 100))).toBe(10000);
    expect(rowNetCents(figures(3, 19.9))).toBe(5970);
    expect(rowNetCents(figures(2.5, 80))).toBe(20000);
  });

  it('takes the discount off', () => {
    expect(rowNetCents(figures(1, 100, 10))).toBe(9000);
    expect(rowNetCents(figures(4, 12.5, 12.5))).toBe(4375);
  });

  it('rounds once, half up, to the cent', () => {
    // 3 × 0.3333 = 0.9999 -> 1.00; 1.5 × 0.0333 = 0.04995 -> 0.05.
    expect(rowNetCents(figures(3, 0.3333))).toBe(100);
    expect(rowNetCents(figures(1.5, 0.0333))).toBe(5);
    // 1.005 is just under 1.005 as a float; computed in integers it is exact.
    expect(rowNetCents(figures(1, 1.005))).toBe(101);
  });

  it('stays exact past what a float product holds', () => {
    // 999 999.999 × 9 999.9999 = 9 999 999 890.000 000 1 -> 999 999 989 000 cents.
    expect(rowNetCents(figures(999_999.999, 9_999.9999))).toBe(999_999_989_000);
  });
});

describe('computeRow', () => {
  it('gives the net amount and its VAT', () => {
    expect(computeRow(figures(1, 100))).toEqual({ amount: 100, vatAmount: 25.5 });
    expect(computeRow(figures(3, 19.9, 0, 13.5))).toEqual({ amount: 59.7, vatAmount: 8.06 });
    expect(computeRow(figures(1, 50, 0, 0))).toEqual({ amount: 50, vatAmount: 0 });
  });

  it('gives the VAT the journal entry service would compute from the net line', () => {
    for (const row of [figures(7, 13.37), figures(1, 0.03), figures(12, 41.15, 3.5, 13.5)]) {
      const { amount, vatAmount } = computeRow(row);
      expect(splitVat({ amount, vatRate: row.vatRate }, 'net').vat).toBe(vatAmount);
    }
  });
});

describe('hasAtMostDecimals', () => {
  it('allows float noise but not another decimal', () => {
    expect(hasAtMostDecimals(0.1 + 0.2, 2)).toBe(true);
    expect(hasAtMostDecimals(1.005, 3)).toBe(true);
    expect(hasAtMostDecimals(1.0005, 3)).toBe(false);
    expect(hasAtMostDecimals(12, 0)).toBe(true);
  });
});

describe('vatReasonProblem', () => {
  const finnishBusiness = { country: 'FI', businessId: '1234567-1', vatNumber: 'FI12345671' };
  const germanBusiness = { country: 'DE', businessId: null, vatNumber: 'DE123456789' };
  const consumer = { country: 'FI', businessId: null, vatNumber: null };

  it('wants a reason on a 0 % row of a VAT-registered company, and on no other', () => {
    expect(vatReasonProblem([{ vatRate: 25.5, vatReason: null }], true)).toBeNull();
    expect(vatReasonProblem([{ vatRate: 0, vatReason: null }], true)).toMatch(/Row 1.*needs a VAT reason/);
    expect(vatReasonProblem([{ vatRate: 0, vatReason: 'EXPORT' }], true)).toBeNull();
    expect(vatReasonProblem([{ vatRate: 14, vatReason: 'EXEMPT' }], true)).toMatch(
      /only a 0 % row/,
    );
  });

  it('wants no reason from a company that is not VAT-registered', () => {
    expect(vatReasonProblem([{ vatRate: 0, vatReason: null }], false)).toBeNull();
  });

  it('names the row', () => {
    const rows = [
      { vatRate: 25.5, vatReason: null },
      { vatRate: 0, vatReason: null },
    ];
    expect(vatReasonProblem(rows, true)).toMatch(/^Row 2:/);
  });

  it('checks the buyer of a reverse charge sale only when given one', () => {
    const rows = [{ vatRate: 0, vatReason: 'REVERSE_CHARGE_FI' as const }];
    expect(vatReasonProblem(rows, true)).toBeNull();
    expect(vatReasonProblem(rows, true, finnishBusiness)).toBeNull();
    expect(vatReasonProblem(rows, true, consumer)).toMatch(/Finnish buyer with a business ID/);
    expect(vatReasonProblem(rows, true, { ...germanBusiness, businessId: 'HRB 1' })).toMatch(
      /Finnish buyer/,
    );
  });

  it('wants the VAT number of another member state for an EU sale', () => {
    for (const vatReason of ['EU_GOODS', 'EU_SERVICES'] as const) {
      const rows = [{ vatRate: 0, vatReason }];
      expect(vatReasonProblem(rows, true, germanBusiness)).toBeNull();
      expect(vatReasonProblem(rows, true, { ...germanBusiness, vatNumber: 'EL123456789' })).toBeNull();
      expect(vatReasonProblem(rows, true, finnishBusiness)).toMatch(/another EU country/);
      expect(vatReasonProblem(rows, true, consumer)).toMatch(/another EU country/);
      expect(vatReasonProblem(rows, true, { ...germanBusiness, vatNumber: 'GB123456789' })).toMatch(
        /another EU country/,
      );
    }
  });

  it('wants nothing of the buyer for an export or an exempt sale', () => {
    const rows = [
      { vatRate: 0, vatReason: 'EXPORT' as const },
      { vatRate: 0, vatReason: 'EXEMPT' as const },
    ];
    expect(vatReasonProblem(rows, true, consumer)).toBeNull();
  });
});

describe('remainingCreditCents', () => {
  it('takes the credit notes sent off the invoice total, in cents', () => {
    expect(remainingCreditCents(125.5, [])).toBe(12550);
    expect(remainingCreditCents(125.5, [25.1, 0.4])).toBe(10000);
    expect(remainingCreditCents(0.3, [0.1, 0.2])).toBe(0);
  });
});

// Rows as the service stores them.
function rows(...entered: [quantity: number, unitPrice: number, vatRate: number][]): SalesEntryRow[] {
  return entered.map(([quantity, unitPrice, vatRate], i) => ({
    accountId: `sales-${i}`,
    vatRate,
    description: i === 0 ? '' : `row ${i}`,
    costCenterId: i === 1 ? 'cc-1' : null,
    ...computeRow({ quantity, unitPrice, discountPercent: 0, vatRate }),
  }));
}

const source = (kind: 'INVOICE' | 'CREDIT_NOTE', lines: SalesEntryRow[], description = '') => ({
  kind,
  invoiceNumber: 1001,
  invoiceDate: parseDateOnly('2026-03-15'),
  description,
  lines,
});

// The debit and credit totals, in cents, with the VAT rows the journal entry
// service would generate from the entry, and those VAT rows by side.
function booked(entry: ReturnType<typeof buildSalesEntry>) {
  const vat = buildVatLines(entry.lines, entry.vatBasis);
  const all = [
    ...entry.lines.map((l) => ({ type: l.type, cents: toCents(l.amount) })),
    ...vat.map((v) => ({ type: v.type, cents: toCents(v.amount) })),
  ];
  const sum = (type: string) => all.filter((l) => l.type === type).reduce((s, l) => s + l.cents, 0);
  return { debit: sum('debit'), credit: sum('credit'), vat };
}

describe('buildSalesEntry', () => {
  const lines = rows([2, 50, 25.5], [3, 19.9, 13.5], [1, 10, 0]);

  it('credits the rows and debits the gross total to receivables for an invoice', () => {
    const entry = buildSalesEntry(source('INVOICE', lines), 'Asiakas Oy', 'receivables');
    expect(entry).toMatchObject({
      voucherType: 'SALES',
      date: parseDateOnly('2026-03-15'),
      accountId: 'receivables',
      vatBasis: 'net',
      automaticVat: true,
    });
    expect(entry.lines.slice(0, 3)).toEqual([
      { accountId: 'sales-0', amount: 100, description: 'Asiakas Oy 1001', vatRate: 25.5, type: 'credit', costCenterId: null },
      { accountId: 'sales-1', amount: 59.7, description: 'row 1', vatRate: 13.5, type: 'credit', costCenterId: 'cc-1' },
      { accountId: 'sales-2', amount: 10, description: 'row 2', vatRate: 0, type: 'credit', costCenterId: null },
    ]);
    expect(entry.lines[3]).toEqual({
      accountId: 'receivables',
      amount: invoiceTotals(lines).gross,
      description: 'Asiakas Oy 1001',
      vatRate: 0,
      type: 'debit',
      costCenterId: null,
    });
  });

  it('balances, with the VAT on the payable side, to the rows\' VAT', () => {
    const { debit, credit, vat } = booked(buildSalesEntry(source('INVOICE', lines), 'A', 'r'));
    expect(debit).toBe(credit);
    expect(vat.every((v) => v.vatAccount === 'payable' && v.type === 'credit')).toBe(true);
    expect(vat.reduce((s, v) => s + toCents(v.amount), 0)).toBe(toCents(invoiceTotals(lines).vat));
  });

  it('books a credit note the other way round', () => {
    const entry = buildSalesEntry(source('CREDIT_NOTE', lines), 'A', 'r');
    expect(entry.lines.slice(0, 3).every((l) => l.type === 'debit')).toBe(true);
    expect(entry.lines[3]).toMatchObject({ accountId: 'r', type: 'credit' });
    const { debit, credit, vat } = booked(entry);
    expect(debit).toBe(credit);
    expect(vat.every((v) => v.vatAccount === 'receivable' && v.type === 'debit')).toBe(true);
  });

  it('adds the description to the title and keeps it to 500 characters', () => {
    const entry = buildSalesEntry(source('INVOICE', lines, 'Maaliskuu'), 'Asiakas Oy', 'r');
    expect(entry.description).toBe('Asiakas Oy 1001: Maaliskuu');
    const long = buildSalesEntry(source('INVOICE', lines, 'x'.repeat(600)), 'A', 'r');
    expect(long.description).toHaveLength(500);
  });
});
