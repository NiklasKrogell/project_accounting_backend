import { Router } from 'express';
import { financialStatementController } from '../../controllers/statements/financial-statement.controller';
import { roleAtLeast } from '../../middleware/requireRole';
import { asyncHandler } from '../../lib/asyncHandler';

// Mounted on the gated router (requireAuth + requireActiveSubscription).
// Everyone in the company reads the statements; preparing them is for
// ACCOUNTANT or better, like closing the fiscal year.
export const financialStatementRoutes = Router();

financialStatementRoutes.get('/', roleAtLeast('VIEWER'), asyncHandler(financialStatementController.list));
financialStatementRoutes.post('/', roleAtLeast('ACCOUNTANT'), asyncHandler(financialStatementController.create));
financialStatementRoutes.get('/:id', roleAtLeast('VIEWER'), asyncHandler(financialStatementController.get));
financialStatementRoutes.get(
  '/:id/document',
  roleAtLeast('VIEWER'),
  asyncHandler(financialStatementController.getDocument),
);
financialStatementRoutes.put('/:id', roleAtLeast('ACCOUNTANT'), asyncHandler(financialStatementController.update));
financialStatementRoutes.delete('/:id', roleAtLeast('ACCOUNTANT'), asyncHandler(financialStatementController.remove));
financialStatementRoutes.post(
  '/:id/finalize',
  roleAtLeast('ACCOUNTANT'),
  asyncHandler(financialStatementController.finalize),
);
financialStatementRoutes.post(
  '/:id/unfinalize',
  roleAtLeast('ACCOUNTANT'),
  asyncHandler(financialStatementController.unfinalize),
);
financialStatementRoutes.put(
  '/:id/confirmation',
  roleAtLeast('ACCOUNTANT'),
  asyncHandler(financialStatementController.confirm),
);
financialStatementRoutes.post(
  '/:id/ixbrl',
  roleAtLeast('ACCOUNTANT'),
  asyncHandler(financialStatementController.generateIxbrl),
);
