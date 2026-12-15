import { HttpStatus } from '@nestjs/common';
import type { MulterOptions } from '@nestjs/platform-express/multer/interfaces/multer-options.interface';
import { AppError } from '../errors/app-error';
import { ErrorCode } from '../errors/error-codes';
import {
  DOCX_MIME_TYPE,
  getTrustedExtension,
  validateDeclaredFileMetadata,
  validateFileContent,
} from './file-signature.util';

export const CRM_DOCUMENT_MIME_TYPES: readonly string[] = [
  'application/pdf',
  'image/jpeg',
  'image/png',
  DOCX_MIME_TYPE,
];

export const CRM_DOCUMENT_MAX_BYTES = 10 * 1024 * 1024; // 10MB

export const CRM_DOCUMENT_MULTER_OPTIONS: MulterOptions = {
  limits: { fileSize: CRM_DOCUMENT_MAX_BYTES },
  fileFilter: (_req, file, callback) => {
    const check = validateDeclaredFileMetadata(
      file.mimetype,
      file.originalname,
      CRM_DOCUMENT_MIME_TYPES,
    );
    if (!check.isValid) {
      return callback(
        new AppError(
          ErrorCode.VALIDATION_ERROR,
          check.error || 'Invalid document metadata',
          HttpStatus.BAD_REQUEST,
        ),
        false,
      );
    }
    callback(null, true);
  },
};

/**
 * Enforces CRM document upload checks (buffer presence, 10MB cap, magic-byte/OOXML signature,
 * declared MIME parity, and extension consistency) and returns the server-derived safe extension.
 */
export function assertValidCrmUploadFile(file: Express.Multer.File): string {
  if (!file || !file.buffer || file.buffer.length === 0) {
    throw new AppError(
      ErrorCode.VALIDATION_ERROR,
      'Uploaded file is empty or missing',
      HttpStatus.BAD_REQUEST,
    );
  }

  if (
    file.buffer.length > CRM_DOCUMENT_MAX_BYTES ||
    (typeof file.size === 'number' && file.size > CRM_DOCUMENT_MAX_BYTES)
  ) {
    throw new AppError(
      ErrorCode.VALIDATION_ERROR,
      `File size exceeds maximum limit of ${CRM_DOCUMENT_MAX_BYTES} bytes`,
      HttpStatus.BAD_REQUEST,
    );
  }

  const validation = validateFileContent(
    file.buffer,
    file.mimetype,
    CRM_DOCUMENT_MIME_TYPES,
    file.originalname,
  );
  if (!validation.isValid || !validation.detectedMime) {
    throw new AppError(
      ErrorCode.VALIDATION_ERROR,
      validation.error || 'Document signature validation failed',
      HttpStatus.BAD_REQUEST,
    );
  }

  const trustedExt = getTrustedExtension(validation.detectedMime);
  if (!trustedExt) {
    throw new AppError(
      ErrorCode.VALIDATION_ERROR,
      'Unsupported verified file format',
      HttpStatus.BAD_REQUEST,
    );
  }

  return trustedExt;
}
