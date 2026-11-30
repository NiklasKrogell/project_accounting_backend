import { createHash, randomUUID } from 'node:crypto';
import type { Prisma, StoredFile } from '../../generated/prisma/client';
import { prisma } from '../../lib/prisma';
import { AppError } from '../../lib/AppError';
import { detectMimeType, sanitizeFileName } from '../../lib/fileType';
import { objectStorage } from '../../lib/objectStorage';
import { assertEntryEditable } from '../accounting/fiscal-guard.service';

// A company's stored files: the StoredFile row is what makes a file exist, the
// object in storage holds its bytes. Rules every function here keeps:
// - The company is the caller's active one (req.auth.membership.companyId),
//   handed in by the controller. A file is never looked up by its id alone.
// - A file that is another company's is answered exactly like one that doesn't
//   exist (fileNotFound), so an id says nothing to someone outside the company.
// - Storage keys are made by the server and stay on it.

export interface UploadFileInput {
  content: Buffer;
  // The name the client gave the file; cleaned up here before it is stored.
  originalName: string;
  journalEntryId?: string | undefined;
  // Set only for a file the server made itself (a financial statement's PDF or
  // digital statement): its type is then known, not detected. Never taken from
  // a client.
  generatedMimeType?: GeneratedMimeType | undefined;
}

// What the server makes. Uploads are still only STORABLE_MIME_TYPES.
export type GeneratedMimeType = 'application/pdf' | 'application/xhtml+xml' | 'application/zip';

export interface ListFilesFilter {
  // The files of one journal entry, or (unlinked) those of none; all the
  // company's files when both are left out. A bank statement's PDF, a
  // purchase invoice's files and a financial statement's files are not
  // waiting for an entry, so they are not among the unlinked ones.
  journalEntryId?: string | undefined;
  unlinked?: boolean | undefined;
  take: number;
  skip: number;
}

// One answer for every way a file can't be reached: there is no such file, it
// belongs to another company, or the id isn't an id at all.
export function fileNotFound(): AppError {
  return AppError.notFound('File not found');
}

// The only way a file is read by id: together with the company it must be in.
async function findCompanyFile(client: Prisma.TransactionClient, companyId: string, id: string) {
  const file = await client.storedFile.findFirst({ where: { id, companyId } });
  if (!file) throw fileNotFound();
  return file;
}

// A file linked to a journal entry is part of that voucher, so the link is
// made and broken only while the entry itself may be changed. The entry must
// be the company's own; another company's is as good as nonexistent.
async function assertEntryFilesChangeable(
  tx: Prisma.TransactionClient,
  companyId: string,
  journalEntryId: string,
): Promise<void> {
  const entry = await tx.journalEntry.findFirst({
    where: { id: journalEntryId, companyId },
    select: { date: true },
  });
  if (!entry) throw AppError.notFound('Journal entry not found');
  await assertEntryEditable(companyId, entry.date, tx);
}

// The PDF of a bank statement belongs to the statement: it is not deleted from
// under it, nor made the document of a voucher.
async function assertNotBankStatementFile(
  tx: Prisma.TransactionClient,
  fileId: string,
): Promise<void> {
  const statement = await tx.bankStatement.findUnique({ where: { fileId }, select: { id: true } });
  if (statement) throw AppError.conflict('File is the PDF of a bank statement');
}

// A file the server made for a financial statement (its PDF, its digital
// statement) is the statement's: it is not deleted from under it, nor made the
// document of a voucher. It goes away only when the statement is returned to a
// draft.
async function assertNotFinancialStatementFile(
  tx: Prisma.TransactionClient,
  fileId: string,
): Promise<void> {
  const statement = await tx.financialStatement.findFirst({
    where: { OR: [{ pdfFileId: fileId }, { ixbrlFileId: fileId }] },
    select: { id: true },
  });
  if (statement) throw AppError.conflict('File belongs to a financial statement');
}

// A file of a purchase invoice is the invoice's: it becomes a document of the
// invoice's voucher when the invoice is approved, and is never linked to one
// by hand.
function assertNotPurchaseInvoiceFile(file: StoredFile): void {
  if (file.purchaseInvoiceId) throw AppError.conflict('File belongs to a purchase invoice');
}

// Nor is it deleted from under an approved invoice. The invoice's row is
// locked, so that an approval going on at the same time either sees the file
// gone or keeps it.
async function assertPurchaseInvoiceFileRemovable(
  tx: Prisma.TransactionClient,
  file: StoredFile,
): Promise<void> {
  if (!file.purchaseInvoiceId) return;
  const [invoice] = await tx.$queryRaw<{ status: string }[]>`
    SELECT "status"::text AS "status" FROM "PurchaseInvoice"
    WHERE "id" = ${file.purchaseInvoiceId} FOR UPDATE`;
  if (invoice && (invoice.status === 'APPROVED' || invoice.status === 'PAID')) {
    throw AppError.conflict('File belongs to an approved purchase invoice');
  }
}

// Stores a file and records it, together with whatever rows `writeRows` adds
// for it (a bank statement, for its PDF). See storeFiles.
export async function storeFile<T>(
  companyId: string,
  userId: string,
  input: UploadFileInput,
  writeRows: (tx: Prisma.TransactionClient, file: StoredFile) => Promise<T>,
): Promise<T> {
  return storeFiles(companyId, userId, [input], (tx, files) => writeRows(tx, files[0]!));
}

// Stores a file the server made, as storeFile does an upload.
export async function storeGeneratedFile<T>(
  companyId: string,
  userId: string,
  file: { content: Buffer; name: string; mimeType: GeneratedMimeType },
  writeRows: (tx: Prisma.TransactionClient, file: StoredFile) => Promise<T>,
): Promise<T> {
  return storeFile(
    companyId,
    userId,
    { content: file.content, originalName: file.name, generatedMimeType: file.mimeType },
    writeRows,
  );
}

// Stores files and records them, together with whatever rows `writeRows` adds
// for them (a journal entry, for its documents): all of them or none. Every
// file is checked before anything is stored. The objects are stored first and
// the rows written second: if anything fails in between, the objects stored so
// far are deleted again, and what can be left (when that fails too) is an
// object nothing points at, never a file that is listed but can't be
// downloaded. The uploads to storage stay outside the transaction, which would
// otherwise be held open for as long as they take.
export async function storeFiles<T>(
  companyId: string,
  userId: string,
  inputs: UploadFileInput[],
  writeRows: (tx: Prisma.TransactionClient, files: StoredFile[]) => Promise<T>,
): Promise<T> {
  const checked = inputs.map((input) => {
    if (input.content.length === 0) throw AppError.badRequest('File is empty');
    const mimeType = input.generatedMimeType ?? detectMimeType(input.content);
    if (!mimeType) {
      throw new AppError(415, 'Unsupported file type: a file must be a PDF or a JPEG, PNG or WebP image');
    }
    return { input, mimeType, id: randomUUID() };
  });

  const storageKeys: string[] = [];
  try {
    for (const { input, mimeType, id } of checked) {
      storageKeys.push(await objectStorage.put(companyId, id, input.content, mimeType));
    }
    return await prisma.$transaction(async (tx) => {
      const files: StoredFile[] = [];
      for (const [i, { input, mimeType, id }] of checked.entries()) {
        if (input.journalEntryId) {
          await assertEntryFilesChangeable(tx, companyId, input.journalEntryId);
        }
        files.push(
          await tx.storedFile.create({
            data: {
              id,
              companyId,
              storageKey: storageKeys[i]!,
              originalName: sanitizeFileName(input.originalName),
              mimeType,
              size: input.content.length,
              sha256: createHash('sha256').update(input.content).digest('hex'),
              uploadedById: userId,
              journalEntryId: input.journalEntryId ?? null,
            },
          }),
        );
      }
      return writeRows(tx, files);
    });
  } catch (err) {
    for (const storageKey of storageKeys) {
      await objectStorage.delete(companyId, storageKey).catch((cleanupErr: unknown) => {
        console.error(`Could not remove the object of a failed upload (${storageKey}):`, cleanupErr);
      });
    }
    throw err;
  }
}

export const storedFileService = {
  async upload(companyId: string, userId: string, input: UploadFileInput) {
    return storeFile(companyId, userId, input, async (_tx, file) => file);
  },

  async list(companyId: string, filter: ListFilesFilter) {
    const where: Prisma.StoredFileWhereInput = { companyId };
    if (filter.journalEntryId) where.journalEntryId = filter.journalEntryId;
    else if (filter.unlinked) {
      where.journalEntryId = null;
      where.bankStatement = null;
      where.purchaseInvoiceId = null;
      where.financialStatementPdf = null;
      where.financialStatementIxbrl = null;
    }

    const [files, total] = await prisma.$transaction([
      prisma.storedFile.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        take: filter.take,
        skip: filter.skip,
      }),
      prisma.storedFile.count({ where }),
    ]);
    return { files, total };
  },

  async getById(companyId: string, id: string) {
    return findCompanyFile(prisma, companyId, id);
  },

  // The file with its bytes as a stream, for a download.
  async openContent(companyId: string, id: string) {
    const file = await findCompanyFile(prisma, companyId, id);
    const object = await objectStorage.get(companyId, file.storageKey);
    if (!object) {
      // The row promises bytes that aren't there. That needs looking into, but
      // to the caller the file simply isn't.
      console.error(`Stored file ${file.id} has no object in storage (${file.storageKey})`);
      throw fileNotFound();
    }
    return { file, body: object.body, contentLength: object.contentLength };
  },

  // Links the file to a journal entry, moves it to another or (null) unlinks
  // it. Both the entry it leaves and the one it joins change, so both must be
  // editable.
  async setJournalEntry(companyId: string, id: string, journalEntryId: string | null) {
    return prisma.$transaction(async (tx) => {
      const file = await findCompanyFile(tx, companyId, id);
      if (file.journalEntryId === journalEntryId) return file;
      await assertNotBankStatementFile(tx, file.id);
      await assertNotFinancialStatementFile(tx, file.id);
      assertNotPurchaseInvoiceFile(file);
      if (file.journalEntryId) {
        await assertEntryFilesChangeable(tx, companyId, file.journalEntryId);
      }
      if (journalEntryId) {
        await assertEntryFilesChangeable(tx, companyId, journalEntryId);
      }
      return tx.storedFile.update({ where: { id: file.id }, data: { journalEntryId } });
    });
  },

  // The object is deleted as the transaction's last step, so that a storage
  // failure rolls the row back: a file never disappears from the company's
  // list while its bytes are still stored. (objectStorage.delete gives up well
  // within the transaction's time limit.)
  async remove(companyId: string, id: string): Promise<void> {
    await prisma.$transaction(async (tx) => {
      const file = await findCompanyFile(tx, companyId, id);
      await assertNotBankStatementFile(tx, file.id);
      await assertNotFinancialStatementFile(tx, file.id);
      await assertPurchaseInvoiceFileRemovable(tx, file);
      if (file.journalEntryId) {
        await assertEntryFilesChangeable(tx, companyId, file.journalEntryId);
      }
      await tx.storedFile.delete({ where: { id: file.id } });
      await objectStorage.delete(companyId, file.storageKey);
    });
  },
};
