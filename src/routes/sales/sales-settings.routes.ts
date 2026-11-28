import { Router } from 'express';
import { salesSettingsController } from '../../controllers/sales/sales-settings.controller';
import { roleAtLeast } from '../../middleware/requireRole';
import { asyncHandler } from '../../lib/asyncHandler';

// Mounted on the gated router (requireAuth + requireActiveSubscription).
// Everyone in the company reads the invoicing settings, since they prefill new
// invoices; changing them is for ACCOUNTANT and up, as for the company
// settings.
export const salesSettingsRoutes = Router();

salesSettingsRoutes.get('/', roleAtLeast('VIEWER'), asyncHandler(salesSettingsController.get));
salesSettingsRoutes.patch(
  '/',
  roleAtLeast('ACCOUNTANT'),
  asyncHandler(salesSettingsController.update),
);
