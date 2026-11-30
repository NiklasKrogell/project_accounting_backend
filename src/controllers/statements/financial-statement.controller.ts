import type { Request, Response } from 'express';
import { z } from 'zod';
import { dateOnlySchema, idParamsSchema } from '../../lib/apiSchemas';
import { notesContentSchema, type NotesContent } from '../../lib/statements/notesCatalog';
import { financialStatementService } from '../../services/statements/financial-statement.service';

const createSchema = z.object({ fiscalYearId: z.string().uuid() }).strict();

const signatorySchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    role: z.enum(['BOARD_CHAIR', 'BOARD_MEMBER', 'DEPUTY_MEMBER', 'CEO']),
  })
  .strict();

// A draft is replaced whole: every field is required, null clears.
const updateSchema = z
  .object({
    sizeClass: z.enum(['MICRO', 'SMALL']),
    abridgedBalanceSheet: z.boolean(),
    grossResult: z.boolean(),
    firstFiscalYear: z.boolean(),
    notes: notesContentSchema,
    signingPlace: z.string().trim().min(1).max(100).nullable(),
    signingDate: dateOnlySchema.nullable(),
    audited: z.boolean(),
    auditorNote: z.string().trim().min(1).max(2000).nullable(),
    auditorReport: z.string().trim().min(1).max(50000).nullable(),
    signatories: z.array(signatorySchema).max(20),
  })
  .strict();

const confirmationSchema = z
  .object({
    confirmedOn: dateOnlySchema,
    profitDecision: z.string().trim().min(1).max(5000),
  })
  .strict();

// The company is always the session's, never taken from the request.
export const financialStatementController = {
  async list(req: Request, res: Response) {
    const companyId = req.auth!.membership!.companyId;
    res.json({ data: await financialStatementService.list(companyId) });
  },

  async create(req: Request, res: Response) {
    const companyId = req.auth!.membership!.companyId;
    const { fiscalYearId } = createSchema.parse(req.body);
    res.status(201).json({ data: await financialStatementService.create(companyId, fiscalYearId) });
  },

  async get(req: Request, res: Response) {
    const companyId = req.auth!.membership!.companyId;
    const { id } = idParamsSchema.parse(req.params);
    res.json({ data: await financialStatementService.get(companyId, id) });
  },

  async getDocument(req: Request, res: Response) {
    const companyId = req.auth!.membership!.companyId;
    const { id } = idParamsSchema.parse(req.params);
    res.json({ data: await financialStatementService.getDocument(companyId, id) });
  },

  async update(req: Request, res: Response) {
    const companyId = req.auth!.membership!.companyId;
    const { id } = idParamsSchema.parse(req.params);
    const input = updateSchema.parse(req.body);
    res.json({
      data: await financialStatementService.update(companyId, id, {
        ...input,
        notes: input.notes as NotesContent,
      }),
    });
  },

  async finalize(req: Request, res: Response) {
    const companyId = req.auth!.membership!.companyId;
    const { id } = idParamsSchema.parse(req.params);
    res.json({ data: await financialStatementService.finalize(companyId, req.auth!.user.id, id) });
  },

  async unfinalize(req: Request, res: Response) {
    const companyId = req.auth!.membership!.companyId;
    const { id } = idParamsSchema.parse(req.params);
    res.json({ data: await financialStatementService.unfinalize(companyId, id) });
  },

  async confirm(req: Request, res: Response) {
    const companyId = req.auth!.membership!.companyId;
    const { id } = idParamsSchema.parse(req.params);
    const input = confirmationSchema.parse(req.body);
    res.json({ data: await financialStatementService.confirm(companyId, id, input) });
  },

  async generateIxbrl(req: Request, res: Response) {
    const companyId = req.auth!.membership!.companyId;
    const { id } = idParamsSchema.parse(req.params);
    res.json({ data: await financialStatementService.generateIxbrl(companyId, req.auth!.user.id, id) });
  },

  async remove(req: Request, res: Response) {
    const companyId = req.auth!.membership!.companyId;
    const { id } = idParamsSchema.parse(req.params);
    await financialStatementService.remove(companyId, id);
    res.status(204).end();
  },
};
