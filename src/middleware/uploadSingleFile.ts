import type { RequestHandler } from 'express';
import multer from 'multer';
import { AppError } from '../lib/AppError';
import { MAX_FILE_SIZE_BYTES } from '../lib/fileType';

const MAX_FILE_SIZE_MB = MAX_FILE_SIZE_BYTES / (1024 * 1024);

// Reads a multipart upload of one file (form field "file") into memory as
// req.file, with the form's text fields in req.body. A request that is not
// multipart is passed on untouched. Put it after the auth and role gates: it
// buffers up to MAX_FILE_SIZE_BYTES of whatever it is sent.
function singleFileParser(maxFieldBytes: number): RequestHandler {
  const parse = multer({
    storage: multer.memoryStorage(),
    // File names arrive as UTF-8 ("päivä.pdf"); the parser's default is latin1.
    defParamCharset: 'utf8',
    limits: { fileSize: MAX_FILE_SIZE_BYTES, files: 1, fields: 10, fieldSize: maxFieldBytes, parts: 11 },
  }).single('file');

  return (req, res, next) => {
    parse(req, res, (err: unknown) => {
      if (!err) {
        next();
        return;
      }
      if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
        next(new AppError(413, `File is too large (the limit is ${MAX_FILE_SIZE_MB} MB)`));
        return;
      }
      // Whatever else stops the parser is a request it can't make sense of: a
      // file in another field, more than one file, a body that breaks off.
      next(AppError.badRequest('Malformed upload: expected one file in the form field "file"'));
    });
  };
}

// For uploads whose text fields are short values (a journal entry's id).
export const uploadSingleFile = singleFileParser(1024);

// For a file sent together with a record as JSON in a text field of its own
// (a new purchase invoice with its PDF).
export const uploadSingleFileWithJson = singleFileParser(16 * 1024);

// At most this many files are taken with one record (a journal entry's
// documents). Every one of them is buffered in memory, up to
// MAX_FILE_SIZE_BYTES each.
export const MAX_FILES_PER_UPLOAD = 10;

// Reads a multipart upload of up to MAX_FILES_PER_UPLOAD files (form field
// "files", repeated) into req.files, with a record as JSON in a text field of
// its own (a new journal entry: up to 100 lines, hence the 64 KB). A request
// that is not multipart is passed on untouched. Put it after the auth and role
// gates, like uploadSingleFile.
export const uploadFilesWithJson: RequestHandler = (() => {
  const parse = multer({
    storage: multer.memoryStorage(),
    defParamCharset: 'utf8',
    limits: {
      fileSize: MAX_FILE_SIZE_BYTES,
      files: MAX_FILES_PER_UPLOAD,
      fields: 10,
      fieldSize: 64 * 1024,
      parts: MAX_FILES_PER_UPLOAD + 10,
    },
  }).array('files', MAX_FILES_PER_UPLOAD);

  return (req, res, next) => {
    parse(req, res, (err: unknown) => {
      if (!err) {
        next();
        return;
      }
      if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
        next(new AppError(413, `File is too large (the limit is ${MAX_FILE_SIZE_MB} MB)`));
        return;
      }
      if (
        err instanceof multer.MulterError &&
        (err.code === 'LIMIT_FILE_COUNT' || (err.code === 'LIMIT_UNEXPECTED_FILE' && err.field === 'files'))
      ) {
        next(AppError.badRequest(`Too many files (at most ${MAX_FILES_PER_UPLOAD})`));
        return;
      }
      next(
        AppError.badRequest(
          `Malformed upload: expected at most ${MAX_FILES_PER_UPLOAD} files in the form field "files"`,
        ),
      );
    });
  };
})();
