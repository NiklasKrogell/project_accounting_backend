import type { Request, Response } from 'express';
import { z } from 'zod';
import {
  SALES_INVOICE_SORT_FIELDS,
  salesInvoiceService,
  type SalesInvoiceSummary,
  type SalesInvoiceWithDetails,
} from '../../services/sales/sales-invoice.service';
import { dateOnlySchema, idParamsSchema, optionalSchema } from '../../lib/apiSchemas';
import { formatDateOnly } from '../../lib/dateOnly';
import { fromCents, toCents } from '../../lib/money';
import {
  DISCOUNT_DECIMALS,
  QUANTITY_DECIMALS,
  SALES_VAT_REASONS,
  UNIT_PRICE_DECIMALS,
  hasAtMostDecimals,
  invoiceTotals,
} from '../../lib/salesInvoice';

const statusSchema = z.enum(['DRAFT', 'SENT', 'PAID', 'CREDITED']);

const decimals = (n: number) => (v: number) => hasAtMostDecimals(v, n);

// A row as entered. The service computes its net amount and VAT, so an amount
// or a vatAmount in the body is stripped.
const lineSchema = z.object({
  description: z.string().trim().max(500).default(''),
  quantity: z
    .number()
    .positive()
    .max(1_000_000_000)
    .refine(decimals(QUANTITY_DECIMALS), `At most ${QUANTITY_DECIMALS} decimals`),
  unit: z.string().trim().max(20).default(''),
  unitPrice: z
    .number()
    .positive()
    .max(1_000_000_000)
    .refine(decimals(UNIT_PRICE_DECIMALS), `At most ${UNIT_PRICE_DECIMALS} decimals`),
  discountPercent: z
    .number()
    .min(0)
    .max(100)
    .refine(decimals(DISCOUNT_DECIMALS), `At most ${DISCOUNT_DECIMALS} decimals`)
    .default(0),
  vatRate: z.number().min(0).max(100),
  // Why a 0 % row has no VAT; the service checks when one is needed.
  vatReason: z
    .enum(SALES_VAT_REASONS)
    .nullish()
    .transform((v) => v ?? null),
  accountId: z.string().uuid(),
  costCenterId: z
    .string()
    .uuid()
    .nullish()
    .transform((v) => v ?? null),
});

// Create and update share the schema, a full replace. The payment term, the
// penalty interest and the bank account left out are filled in from the
// customer and the sales settings (see the service's SalesInvoiceInput). A
// new invoice may come without rows; sending it needs some.
const invoiceBodySchema = z.object({
  customerId: z.string().uuid(),
  invoiceDate: dateOnlySchema,
  deliveryDate: optionalSchema(dateOnlySchema),
  paymentTermDays: z.number().int().min(0).max(365).optional(),
  penaltyInterestRate: z
    .number()
    .min(0)
    .max(100)
    .transform((v) => fromCents(toCents(v)))
    .optional(),
  bankAccountId: z.string().uuid().nullable().optional(),
  buyerReference: optionalSchema(z.string().trim().max(100)),
  description: z.string().trim().max(500).default(''),
  lines: z.array(lineSchema).max(200).default([]),
});

const creditNoteBodySchema = z.object({ invoiceDate: dateOnlySchema }).strict();

// SENT sends a draft or takes the paid mark off; PAID takes the day it was
// paid.
const statusChangeSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('SENT') }).strict(),
  z.object({ status: z.literal('PAID'), paymentDate: dateOnlySchema }).strict(),
]);

// One status or several, comma-separated: ?status=SENT,PAID.
const statusListSchema = z
  .string()
  .transform((value) => value.split(',').map((s) => s.trim()))
  .pipe(z.array(statusSchema).min(1));

const listQuerySchema = z.object({
  status: statusListSchema.optional(),
  kind: z.enum(['INVOICE', 'CREDIT_NOTE']).optional(),
  customerId: z.string().uuid().optional(),
  invoiceDateFrom: dateOnlySchema.optional(),
  invoiceDateTo: dateOnlySchema.optional(),
  dueFrom: dateOnlySchema.optional(),
  dueTo: dateOnlySchema.optional(),
  // Blank is no search at all.
  search: z
    .string()
    .trim()
    .max(100)
    .optional()
    .transform((v) => v || undefined),
  sort: z.enum(SALES_INVOICE_SORT_FIELDS).optional(),
  order: z.enum(['asc', 'desc']).optional(),
  take: z.coerce.number().int().min(1).max(500).default(100),
  skip: z.coerce.number().int().min(0).default(0),
});

const dateOrNull = (d: Date | null) => (d ? formatDateOnly(d) : null);

// The invoice with its totals and rows, and, when read on its own, the
// invoice a credit note credits and the credit notes made from an invoice,
// with the total of those sent (creditedTotal).
function serializeInvoice(
  invoice: SalesInvoiceSummary & Partial<Pick<SalesInvoiceWithDetails, 'creditedInvoice' | 'creditNotes'>>,
) {
  const totals = invoiceTotals(invoice.lines);
  const creditNotes = invoice.creditNotes;
  const creditedCents = creditNotes
    ?.filter((n) => n.status !== 'DRAFT')
    .reduce((sum, n) => sum + toCents(n.totalAmount), 0);
  return {
    id: invoice.id,
    kind: invoice.kind,
    status: invoice.status,
    customerId: invoice.customerId,
    customer: invoice.customer,
    creditedInvoiceId: invoice.creditedInvoiceId,
    ...(invoice.creditedInvoice !== undefined ? { creditedInvoice: invoice.creditedInvoice } : {}),
    invoiceNumber: invoice.invoiceNumber,
    paymentReference: invoice.paymentReference,
    invoiceDate: formatDateOnly(invoice.invoiceDate),
    deliveryDate: dateOrNull(invoice.deliveryDate),
    dueDate: formatDateOnly(invoice.dueDate),
    paymentTermDays: invoice.paymentTermDays,
    penaltyInterestRate: invoice.penaltyInterestRate,
    buyerReference: invoice.buyerReference,
    description: invoice.description,
    bankAccountId: invoice.bankAccountId,
    iban: invoice.iban,
    bic: invoice.bic,
    // Frozen when the invoice is sent; null on a draft.
    buyer:
      invoice.buyerName === null
        ? null
        : {
            name: invoice.buyerName,
            businessId: invoice.buyerBusinessId,
            vatNumber: invoice.buyerVatNumber,
            streetAddress: invoice.buyerStreetAddress,
            postalCode: invoice.buyerPostalCode,
            city: invoice.buyerCity,
            country: invoice.buyerCountry,
          },
    seller:
      invoice.sellerName === null
        ? null
        : {
            name: invoice.sellerName,
            businessId: invoice.sellerBusinessId,
            vatNumber: invoice.sellerVatNumber,
            streetAddress: invoice.sellerStreetAddress,
            postalCode: invoice.sellerPostalCode,
            city: invoice.sellerCity,
            country: invoice.sellerCountry,
          },
    totalAmount: invoice.totalAmount,
    netTotal: totals.net,
    vatTotal: totals.vat,
    grossTotal: totals.gross,
    journalEntryId: invoice.journalEntryId,
    createdById: invoice.createdById,
    issuedById: invoice.issuedById,
    issuedAt: invoice.issuedAt,
    paidById: invoice.paidById,
    paidAt: invoice.paidAt,
    paymentDate: dateOrNull(invoice.paymentDate),
    createdAt: invoice.createdAt,
    updatedAt: invoice.updatedAt,
    lines: invoice.lines.map((line) => ({
      id: line.id,
      description: line.description,
      quantity: line.quantity,
      unit: line.unit,
      unitPrice: line.unitPrice,
      discountPercent: line.discountPercent,
      vatRate: line.vatRate,
      vatReason: line.vatReason,
      accountId: line.accountId,
      costCenterId: line.costCenterId,
      amount: line.amount,
      vatAmount: line.vatAmount,
    })),
    ...(creditNotes
      ? {
          creditNotes: creditNotes.map((n) => ({
            id: n.id,
            invoiceNumber: n.invoiceNumber,
            status: n.status,
            invoiceDate: formatDateOnly(n.invoiceDate),
            totalAmount: n.totalAmount,
          })),
          creditedTotal: fromCents(creditedCents ?? 0),
        }
      : {}),
  };
}

export const salesInvoiceController = {
  async list(req: Request, res: Response) {
    const companyId = req.auth!.membership!.companyId;
    const { status, ...query } = listQuerySchema.parse(req.query);
    const { invoices, total } = await salesInvoiceService.list(companyId, {
      ...query,
      statuses: status,
    });
    res.json({
      data: invoices.map(serializeInvoice),
      meta: { total, take: query.take, skip: query.skip },
    });
  },

  async create(req: Request, res: Response) {
    const { membership, user } = req.auth!;
    const input = invoiceBodySchema.parse(req.body);
    const invoice = await salesInvoiceService.create(membership!.companyId, user.id, input);
    res.status(201).json({ data: serializeInvoice(invoice) });
  },

  async get(req: Request, res: Response) {
    const companyId = req.auth!.membership!.companyId;
    const { id } = idParamsSchema.parse(req.params);
    const invoice = await salesInvoiceService.getById(companyId, id);
    res.json({ data: serializeInvoice(invoice) });
  },

  async update(req: Request, res: Response) {
    const companyId = req.auth!.membership!.companyId;
    const { id } = idParamsSchema.parse(req.params);
    const input = invoiceBodySchema.parse(req.body);
    const invoice = await salesInvoiceService.update(companyId, id, input);
    res.json({ data: serializeInvoice(invoice) });
  },

  async remove(req: Request, res: Response) {
    const companyId = req.auth!.membership!.companyId;
    const { id } = idParamsSchema.parse(req.params);
    await salesInvoiceService.remove(companyId, id);
    res.status(204).send();
  },

  async setStatus(req: Request, res: Response) {
    const { membership, user } = req.auth!;
    const { id } = idParamsSchema.parse(req.params);
    const change = statusChangeSchema.parse(req.body);
    const invoice = await salesInvoiceService.setStatus(membership!.companyId, user.id, id, change);
    res.json({ data: serializeInvoice(invoice) });
  },

  async createCreditNote(req: Request, res: Response) {
    const { membership, user } = req.auth!;
    const { id } = idParamsSchema.parse(req.params);
    const input = creditNoteBodySchema.parse(req.body);
    const creditNote = await salesInvoiceService.createCreditNote(
      membership!.companyId,
      user.id,
      id,
      input,
    );
    res.status(201).json({ data: serializeInvoice(creditNote) });
  },
};
