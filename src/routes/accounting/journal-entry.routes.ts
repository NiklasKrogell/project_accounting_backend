import { Router } from 'express';
import { journalEntryController } from '../../controllers/accounting/journal-entry.controller';
import { roleAtLeast } from '../../middleware/requireRole';
import { uploadFilesWithJson } from '../../middleware/uploadSingleFile';
import { asyncHandler } from '../../lib/asyncHandler';

// Mounted on the gated router (requireAuth + requireActiveSubscription).
// LEDGER and above manage entries; whether an entry may be written or changed
// on a given date is enforced by the fiscal guards in the service layer.
export const journalEntryRoutes = Router();

journalEntryRoutes.get('/', roleAtLeast('VIEWER'), asyncHandler(journalEntryController.list));
// A new entry, or a change of one, may come with files, as multipart (see the controller's
// create); the role gate comes before the upload is read, and a JSON body goes
// past the parser untouched.
journalEntryRoutes.post(
  '/',
  roleAtLeast('LEDGER'),
  uploadFilesWithJson,
  asyncHandler(journalEntryController.create),
);
journalEntryRoutes.get('/:id', roleAtLeast('VIEWER'), asyncHandler(journalEntryController.get));
journalEntryRoutes.put(
  '/:id',
  roleAtLeast('LEDGER'),
  uploadFilesWithJson,
  asyncHandler(journalEntryController.update),
);
journalEntryRoutes.delete('/:id', roleAtLeast('LEDGER'), asyncHandler(journalEntryController.remove));
