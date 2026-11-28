import type { Request, Response } from 'express';
import { z } from 'zod';
import type { JournalEntry, JournalEntryLine } from '../../generated/prisma/client';
import { journalEntryService } from '../../services/accounting/journal-entry.service';
import { formatDateOnly } from '../../lib/dateOnly';
import { dateOnlySchema, idParamsSchema } from '../../lib/apiSchemas';
import { AppError } from '../../lib/AppError';
import { serializeFile } from '../files/stored-file.controller';

const voucherTypeSchema = z.enum([
  'SALES',
  'PURCHASE',
  'PAYMENT',
  'EXPENSE',
  'WAGE',
  'MEMOVOUCHER',
]);

// Lines are the entered ones only, their amounts net of VAT or including it
// according to the entry-level vatBasis. The VAT amount and the VAT rows are
// derived by the service, so a vatAmount or isVat in the body is stripped,
// not stored. With automaticVat off no VAT rows are derived: the caller books
// the VAT as lines of its own.
const lineSchema = z.object({
  accountId: z.string().uuid(),
  amount: z.number().positive(),
  description: z.string().trim().max(500).default(''),
  vatRate: z.number().min(0).max(100),
  type: z.enum(['debit', 'credit']),
  costCenterId: z
    .string()
    .uuid()
    .nullish()
    .transform((v) => v ?? null),
});

const createEntrySchema = z.object({
  voucherType: voucherTypeSchema,
  date: dateOnlySchema,
  description: z.string().trim().min(1).max(500),
  accountId: z.string().uuid(),
  vatBasis: z.enum(['net', 'gross']).default('net'),
  automaticVat: z.boolean().default(true),
  // The bank statement the entry is booked from; given only when creating.
  bankStatementId: z.string().uuid().optional(),
  // The statement transaction the entry books; given only when creating.
  bankStatementLineId: z.string().uuid().optional(),
  lines: z.array(lineSchema).min(2).max(100),
});

const updateEntrySchema = createEntrySchema
  .omit({
    voucherType: true,
    bankStatementId: true,
    bankStatementLineId: true,
  })
  .extend({
    // Documents of the entry to delete with the change; they must be the
    // entry's own.
    removeFileIds: z.array(z.string().uuid()).max(100).default([]),
  });

const listQuerySchema = z.object({
  from: dateOnlySchema.optional(),
  to: dateOnlySchema.optional(),
  voucherType: voucherTypeSchema.optional(),
  bankStatementId: z.string().uuid().optional(),
  take: z.coerce.number().int().min(1).max(500).default(100),
  skip: z.coerce.number().int().min(0).default(0),
});

function serializeEntry(entry: JournalEntry & { lines: JournalEntryLine[] }) {
  return {
    id: entry.id,
    voucherType: entry.voucherType,
    voucherNumber: entry.voucherNumber,
    date: formatDateOnly(entry.date),
    description: entry.description,
    accountId: entry.accountId,
    bankStatementId: entry.bankStatementId,
    createdById: entry.createdById,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
    lines: entry.lines.map((line) => ({
      id: line.id,
      accountId: line.accountId,
      amount: line.amount,
      description: line.description,
      vatRate: line.vatRate,
      vatAmount: line.vatAmount,
      type: line.type,
      isVat: line.isVat,
      costCenterId: line.costCenterId,
    })),
  };
}

function entryFromForm(value: unknown): unknown {
  if (typeof value !== 'string') {
    throw AppError.badRequest('The entry is required, as JSON in the form field "entry"');
  }
  try {
    return JSON.parse(value);
  } catch {
    throw AppError.badRequest('The form field "entry" is not valid JSON');
  }
}

export const journalEntryController = {
  async list(req: Request, res: Response) {
    const companyId = req.auth!.membership!.companyId;
    const query = listQuerySchema.parse(req.query);
    const { entries, total } = await journalEntryService.list(companyId, query);
    res.json({ data: entries.map(serializeEntry), meta: { total, take: query.take, skip: query.skip } });
  },

  // A new entry may come with its documents, as multipart: the files in the
  // field "files" (repeated) and the same body as for JSON in the field
  // "entry". The response then has the stored files too.
  async create(req: Request, res: Response) {
    const { membership, user } = req.auth!;
    if (!req.is('multipart/form-data')) {
      const input = createEntrySchema.parse(req.body);
      const entry = await journalEntryService.create(membership!.companyId, user.id, input);
      res.status(201).json({ data: serializeEntry(entry) });
      return;
    }
    const input = createEntrySchema.parse(entryFromForm(req.body?.entry));
    const uploads = Array.isArray(req.files) ? req.files : [];
    const { entry, files } = await journalEntryService.createWithFiles(
      membership!.companyId,
      user.id,
      input,
      uploads.map((f) => ({ content: f.buffer, originalName: f.originalname })),
    );
    res.status(201).json({ data: { ...serializeEntry(entry), files: files.map(serializeFile) } });
  },

  async get(req: Request, res: Response) {
    const companyId = req.auth!.membership!.companyId;
    const { id } = idParamsSchema.parse(req.params);
    const { purchaseInvoice, salesInvoice, ...entry } = await journalEntryService.getById(companyId, id);
    // Read on its own, an entry says which invoice it was booked from, if any:
    // it can't be changed or deleted here then (409).
    res.json({
      data: {
        ...serializeEntry(entry),
        purchaseInvoiceId: purchaseInvoice?.id ?? null,
        salesInvoiceId: salesInvoice?.id ?? null,
      },
    });
  },

  // Like create: the change may come with files to add, as multipart, and
  // name files to remove (removeFileIds). The response then has the entry's
  // files as they are after the change.
  async update(req: Request, res: Response) {
    const companyId = req.auth!.membership!.companyId;
    const { id } = idParamsSchema.parse(req.params);
    const multipart = Boolean(req.is('multipart/form-data'));
    const { removeFileIds, ...input } = updateEntrySchema.parse(
      multipart ? entryFromForm(req.body?.entry) : req.body,
    );
    const uploads = Array.isArray(req.files) ? req.files : [];
    if (!multipart && removeFileIds.length === 0) {
      const entry = await journalEntryService.update(companyId, id, input);
      res.json({ data: serializeEntry(entry) });
      return;
    }
    const { entry, files } = await journalEntryService.updateWithFiles(
      companyId,
      req.auth!.user.id,
      id,
      input,
      uploads.map((f) => ({ content: f.buffer, originalName: f.originalname })),
      removeFileIds,
    );
    res.json({ data: { ...serializeEntry(entry), files: files.map(serializeFile) } });
  },

  async remove(req: Request, res: Response) {
    const companyId = req.auth!.membership!.companyId;
    const { id } = idParamsSchema.parse(req.params);
    await journalEntryService.remove(companyId, id);
    res.status(204).send();
  },
};
