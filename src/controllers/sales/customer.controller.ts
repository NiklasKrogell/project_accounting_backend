import type { Request, Response } from 'express';
import { z } from 'zod';
import type { Customer } from '../../generated/prisma/client';
import { customerService } from '../../services/sales/customer.service';
import { idParamsSchema, optionalSchema } from '../../lib/apiSchemas';
import {
  finnishVatNumberOf,
  isValidFinnishBusinessId,
  isValidVatNumber,
  normalizeFinnishBusinessId,
  normalizeVatNumber,
} from '../../lib/businessId';

const optionalText = (max: number) => optionalSchema(z.string().trim().max(max));

const compactCode = z
  .string()
  .transform((v) => v.replace(/\s+/g, '').toUpperCase())
  .pipe(z.string().max(35));

// Create and update share the schema, a full replace: an optional field left
// out is cleared. The business ID and VAT number follow the suppliers' rules
// (supplier.controller.ts): a Finnish customer's business ID is a Y-tunnus,
// checked by its check digit, and its VAT number must be the one the business
// ID gives. Another country's business ID is free text.
const customerBodySchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    businessId: optionalText(50),
    vatNumber: optionalSchema(
      z.string().transform(normalizeVatNumber).refine(isValidVatNumber, 'Invalid VAT number'),
    ),
    email: optionalSchema(z.string().trim().email().max(254)),
    phone: optionalText(50),
    streetAddress: optionalText(200),
    postalCode: optionalText(20),
    city: optionalText(100),
    country: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{2}$/, 'Expected an ISO 3166-1 alpha-2 country code')
      .default('FI'),
    // An e-invoice address (an OVT code or an IBAN) and the operator's code,
    // kept for e-invoicing later; stored without spaces, in upper case.
    eInvoiceAddress: optionalSchema(compactCode),
    eInvoiceOperator: optionalSchema(compactCode),
    // Null: the sales settings' default term.
    paymentTermDays: z
      .number()
      .int()
      .min(0)
      .max(365)
      .nullish()
      .transform((v) => v ?? null),
  })
  .transform((c) => ({
    ...c,
    businessId:
      c.country === 'FI' && c.businessId ? normalizeFinnishBusinessId(c.businessId) : c.businessId,
  }))
  .superRefine((c, ctx) => {
    if (c.country !== 'FI' || !c.businessId) return;
    if (!isValidFinnishBusinessId(c.businessId)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['businessId'],
        message: 'Invalid Finnish business ID',
      });
    } else if (c.vatNumber && c.vatNumber !== finnishVatNumberOf(c.businessId)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['vatNumber'],
        message: 'The VAT number does not match the business ID',
      });
    }
  });

// Without take the whole list is returned, for a customer picker; a customer
// page asks a page at a time.
const listQuerySchema = z.object({
  search: z
    .string()
    .trim()
    .max(100)
    .optional()
    .transform((v) => v || undefined),
  take: z.coerce.number().int().min(1).max(500).optional(),
  skip: z.coerce.number().int().min(0).default(0),
});

export function serializeCustomer(customer: Customer) {
  return {
    id: customer.id,
    name: customer.name,
    businessId: customer.businessId,
    vatNumber: customer.vatNumber,
    email: customer.email,
    phone: customer.phone,
    streetAddress: customer.streetAddress,
    postalCode: customer.postalCode,
    city: customer.city,
    country: customer.country,
    eInvoiceAddress: customer.eInvoiceAddress,
    eInvoiceOperator: customer.eInvoiceOperator,
    paymentTermDays: customer.paymentTermDays,
    createdAt: customer.createdAt,
    updatedAt: customer.updatedAt,
  };
}

export const customerController = {
  async list(req: Request, res: Response) {
    const companyId = req.auth!.membership!.companyId;
    const query = listQuerySchema.parse(req.query);
    const { customers, total } = await customerService.list(companyId, query);
    res.json({
      data: customers.map(serializeCustomer),
      meta: { total, take: query.take ?? null, skip: query.skip },
    });
  },

  async create(req: Request, res: Response) {
    const companyId = req.auth!.membership!.companyId;
    const input = customerBodySchema.parse(req.body);
    const customer = await customerService.create(companyId, input);
    res.status(201).json({ data: serializeCustomer(customer) });
  },

  async get(req: Request, res: Response) {
    const companyId = req.auth!.membership!.companyId;
    const { id } = idParamsSchema.parse(req.params);
    const customer = await customerService.getById(companyId, id);
    res.json({ data: { ...serializeCustomer(customer), invoiceCount: customer._count.invoices } });
  },

  async update(req: Request, res: Response) {
    const companyId = req.auth!.membership!.companyId;
    const { id } = idParamsSchema.parse(req.params);
    const input = customerBodySchema.parse(req.body);
    const customer = await customerService.update(companyId, id, input);
    res.json({ data: serializeCustomer(customer) });
  },

  async remove(req: Request, res: Response) {
    const companyId = req.auth!.membership!.companyId;
    const { id } = idParamsSchema.parse(req.params);
    await customerService.remove(companyId, id);
    res.status(204).send();
  },
};
