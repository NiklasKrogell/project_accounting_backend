// Sales invoice (myyntilasku) arithmetic and rules. Deliberately DB-free, like
// lib/purchaseInvoice.ts: the service reads and writes the invoice, this works
// out its rows, decides whether its VAT may be sent as it is and builds the
// journal entry sending it books.
//
// A row is entered as a quantity, a unit price net of VAT and a discount; its
// net amount and VAT are computed here and stored with it, like a journal
// entry line's. The other side, the receivable from the customer, is implied
// and appears only in the entry: one line on the trade receivables account for
// the invoice's gross total. A credit note books the same the other way round.

import type { EntrySide } from './ledger';
import { fromCents } from './money';
import { invoiceTotals } from './purchaseInvoice';
import { vatCents } from './vat';

export { invoiceTotals };

// How many decimals each entered figure of a row may have. The net amount is
// computed from them in integers, so it is exact before its one rounding to
// the cent.
export const QUANTITY_DECIMALS = 3;
export const UNIT_PRICE_DECIMALS = 4;
export const DISCOUNT_DECIMALS = 2;

// Whether a number has at most that many decimals (allowing for the binary
// noise of a float typed with them).
export function hasAtMostDecimals(value: number, decimals: number): boolean {
  const scaled = value * 10 ** decimals;
  return Math.abs(scaled - Math.round(scaled)) < 1e-6;
}

export interface SalesRowFigures {
  quantity: number;
  // Net of VAT.
  unitPrice: number;
  // Percent, 0-100.
  discountPercent: number;
  vatRate: number;
}

// The net amount of a row in cents: quantity × unit price × (1 - discount),
// rounded half up to the cent once. Computed in BigInt on the figures scaled
// to integers (see the *_DECIMALS above), since quantity × price can run past
// what a float holds exactly.
export function rowNetCents(row: Omit<SalesRowFigures, 'vatRate'>): number {
  // In thousandths, in ten-thousandths of a euro, and the share of the price
  // kept after the discount in ten-thousandths (100 % = 10 000).
  const quantity = BigInt(Math.round(row.quantity * 10 ** QUANTITY_DECIMALS));
  const price = BigInt(Math.round(row.unitPrice * 10 ** UNIT_PRICE_DECIMALS));
  const kept = 10_000n - BigInt(Math.round(row.discountPercent * 10 ** DISCOUNT_DECIMALS));
  // Their product is in 10^-11 euros, of which a cent is 10^9.
  const product = quantity * price * kept;
  const perCent = 1_000_000_000n;
  // Half up, for an amount that is never negative: floor((2p + c) / 2c).
  return Number((2n * product + perCent) / (2n * perCent));
}

// A row's stored net amount and VAT, in euros. The VAT is vatCents on the net
// amount, which is what the journal entry service computes from a net line:
// the entry's VAT rows are the rows' VAT to the cent.
export function computeRow(row: SalesRowFigures): { amount: number; vatAmount: number } {
  const net = rowNetCents(row);
  return { amount: fromCents(net), vatAmount: fromCents(vatCents(net, row.vatRate)) };
}

// Mirrors the SalesVatReason Prisma enum, so this file needs no generated
// client.
export const SALES_VAT_REASONS = [
  'REVERSE_CHARGE_FI',
  'EU_GOODS',
  'EU_SERVICES',
  'EXPORT',
  'EXEMPT',
] as const;
export type SalesVatReason = (typeof SALES_VAT_REASONS)[number];

// The VAT number prefixes of the EU member states (Greece's is EL, not GR; XI
// is Northern Ireland, for goods).
const EU_VAT_PREFIXES = new Set([
  'AT', 'BE', 'BG', 'CY', 'CZ', 'DE', 'DK', 'EE', 'EL', 'ES', 'FI', 'FR', 'HR', 'HU',
  'IE', 'IT', 'LT', 'LU', 'LV', 'MT', 'NL', 'PL', 'PT', 'RO', 'SE', 'SI', 'SK', 'XI',
]);

export interface VatReasonRow {
  vatRate: number;
  vatReason: SalesVatReason | null;
}

export interface VatBuyer {
  country: string;
  businessId: string | null;
  vatNumber: string | null;
}

// What is wrong with the rows' VAT, or null when nothing is. A VAT-registered
// company gives a reason for every 0 % row and none for another; one that is
// not registered charges no VAT (assertVatAllowed refuses a rate) and needs no
// reason. A row's rate and reason are checked whenever the invoice is saved.
//
// With the buyer (when the invoice is sent), a reason that shifts the tax to
// the buyer also needs the buyer to be someone it can shift to: a Finnish
// business, with its business ID, for the Finnish reverse charge, and a
// business of another member state, with its VAT number, for EU sales.
export function vatReasonProblem(
  rows: readonly VatReasonRow[],
  vatRegistered: boolean,
  buyer?: VatBuyer,
): string | null {
  for (const [i, row] of rows.entries()) {
    const label = `Row ${i + 1}`;
    if (row.vatRate !== 0 && row.vatReason !== null) {
      return `${label}: only a 0 % row has a VAT reason`;
    }
    if (row.vatRate === 0 && row.vatReason === null && vatRegistered) {
      return `${label}: a 0 % row needs a VAT reason`;
    }
    if (!buyer || row.vatReason === null) continue;
    if (row.vatReason === 'REVERSE_CHARGE_FI' && (buyer.country !== 'FI' || !buyer.businessId)) {
      return `${label}: the reverse charge needs a Finnish buyer with a business ID`;
    }
    if (row.vatReason === 'EU_GOODS' || row.vatReason === 'EU_SERVICES') {
      const prefix = buyer.vatNumber?.slice(0, 2) ?? '';
      if (!EU_VAT_PREFIXES.has(prefix) || prefix === 'FI') {
        return `${label}: an EU sale needs the VAT number of a buyer in another EU country`;
      }
    }
  }
  return null;
}

// How much of an invoice is still to credit, in cents: its gross total less
// the credit notes already sent against it.
export function remainingCreditCents(
  invoiceTotal: number,
  creditNoteTotals: readonly number[],
): number {
  const total = Math.round(invoiceTotal * 100);
  return creditNoteTotals.reduce((rest, t) => rest - Math.round(t * 100), total);
}

export interface SalesEntryRow {
  accountId: string;
  // Net of VAT, as stored.
  amount: number;
  vatAmount: number;
  vatRate: number;
  description: string;
  costCenterId: string | null;
}

export interface SalesEntryLine {
  accountId: string;
  amount: number;
  description: string;
  vatRate: number;
  type: EntrySide;
  costCenterId: string | null;
}

// The journal entry a sent invoice is booked with, in the shape the journal
// entry service takes.
export interface SalesEntry {
  voucherType: 'SALES';
  date: Date;
  description: string;
  accountId: string;
  vatBasis: 'net';
  automaticVat: true;
  lines: SalesEntryLine[];
}

export interface SalesEntrySource {
  kind: 'INVOICE' | 'CREDIT_NOTE';
  invoiceNumber: number;
  invoiceDate: Date;
  description: string;
  lines: readonly SalesEntryRow[];
}

// The longest description a journal entry takes through its API.
const MAX_DESCRIPTION = 500;

// An invoice credits one line per row on its sales account, net, so that the
// VAT rows the journal entry service generates from them are the rows' stored
// VAT to the cent and land on the VAT payable account; and it debits its
// gross total to the trade receivables account. A credit note does the
// opposite: its rows are debited, and their VAT therefore lands on the VAT
// receivable account (see buildVatLines in lib/vat.ts), the net VAT position
// coming out the same. The entry is the receivables account's, as a purchase
// invoice's is the payables account's.
export function buildSalesEntry(
  invoice: SalesEntrySource,
  customerName: string,
  receivablesAccountId: string,
): SalesEntry {
  const title = `${customerName} ${invoice.invoiceNumber}`;
  const description = (invoice.description ? `${title}: ${invoice.description}` : title).slice(
    0,
    MAX_DESCRIPTION,
  );
  const rowSide: EntrySide = invoice.kind === 'INVOICE' ? 'credit' : 'debit';
  const receivableSide: EntrySide = rowSide === 'credit' ? 'debit' : 'credit';
  return {
    voucherType: 'SALES',
    date: invoice.invoiceDate,
    description,
    accountId: receivablesAccountId,
    vatBasis: 'net',
    automaticVat: true,
    lines: [
      ...invoice.lines.map((row) => ({
        accountId: row.accountId,
        amount: row.amount,
        description: row.description || description,
        vatRate: row.vatRate,
        type: rowSide,
        costCenterId: row.costCenterId,
      })),
      {
        accountId: receivablesAccountId,
        amount: invoiceTotals(invoice.lines).gross,
        description,
        vatRate: 0,
        type: receivableSide,
        costCenterId: null,
      },
    ],
  };
}
