export const DOCX_MIME_TYPE =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export const DOC_MIME_TYPE = 'application/msword';

export const MIME_TO_EXTENSION: Record<string, string> = {
  'application/pdf': '.pdf',
  'image/jpeg': '.jpg',
  'image/png': '.png',
  [DOC_MIME_TYPE]: '.doc',
  [DOCX_MIME_TYPE]: '.docx',
};

const ALLOWED_EXTENSIONS_BY_MIME: Record<string, readonly string[]> = {
  'application/pdf': ['.pdf'],
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/png': ['.png'],
  [DOC_MIME_TYPE]: ['.doc'],
  [DOCX_MIME_TYPE]: ['.docx'],
};

const ZIP_LOCAL_HEADER_SIGNATURE = 0x04034b50;
const ZIP_CENTRAL_DIR_SIGNATURE = 0x02014b50;
const ZIP_EOCD_SIGNATURE = 0x06054b50;
const MAX_ZIP_ENTRIES_INSPECTED = 10000;

function extractLowercaseExtension(fileName: string): string | null {
  const baseName = fileName.replace(/^.*[\\/]/, '').trim();
  const lastDot = baseName.lastIndexOf('.');
  if (lastDot <= 0 || lastDot === baseName.length - 1) {
    return null;
  }
  return baseName.slice(lastDot).toLowerCase();
}

/**
 * Inspects a ZIP container's End-of-Central-Directory and Central Directory headers
 * (bounded loop, no external decompression) to confirm it is an authentic OOXML DOCX
 * archive rather than an arbitrary ZIP, XLSX, PPTX, or JAR disguised as DOCX.
 */
export function isValidDocxArchive(buffer: Buffer): boolean {
  if (!buffer || buffer.length < 30) {
    return false;
  }

  // Must begin cleanly at offset 0 with a ZIP Local File Header (PK\x03\x04)
  if (buffer.readUInt32LE(0) !== ZIP_LOCAL_HEADER_SIGNATURE) {
    return false;
  }

  // Locate ZIP End of Central Directory record within max ZIP comment tail (65535 + 22 bytes)
  const minScanOffset = Math.max(0, buffer.length - 65557);
  let eocdOffset = -1;
  for (let i = buffer.length - 22; i >= minScanOffset; i--) {
    if (buffer.readUInt32LE(i) === ZIP_EOCD_SIGNATURE) {
      const commentLength = buffer.readUInt16LE(i + 20);
      if (i + 22 + commentLength === buffer.length) {
        eocdOffset = i;
        break;
      }
    }
  }

  if (eocdOffset < 0) {
    return false;
  }

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const centralDirSize = buffer.readUInt32LE(eocdOffset + 12);
  const centralDirOffset = buffer.readUInt32LE(eocdOffset + 16);

  if (
    totalEntries === 0 ||
    totalEntries > MAX_ZIP_ENTRIES_INSPECTED ||
    centralDirSize === 0 ||
    centralDirOffset + centralDirSize > eocdOffset
  ) {
    return false;
  }

  let hasContentTypes = false;
  let hasWordDocument = false;
  let cursor = centralDirOffset;
  const centralDirEnd = centralDirOffset + centralDirSize;

  for (let entryIndex = 0; entryIndex < totalEntries; entryIndex++) {
    if (cursor + 46 > centralDirEnd) {
      return false;
    }
    if (buffer.readUInt32LE(cursor) !== ZIP_CENTRAL_DIR_SIGNATURE) {
      return false;
    }

    const fileNameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localHeaderOffset = buffer.readUInt32LE(cursor + 42);

    const recordEnd =
      cursor + 46 + fileNameLength + extraLength + commentLength;
    if (recordEnd > centralDirEnd) {
      return false;
    }

    if (
      localHeaderOffset + 30 > centralDirOffset ||
      buffer.readUInt32LE(localHeaderOffset) !== ZIP_LOCAL_HEADER_SIGNATURE
    ) {
      return false;
    }

    const entryName = buffer
      .subarray(cursor + 46, cursor + 46 + fileNameLength)
      .toString('utf8');

    if (entryName.includes('\0') || entryName.includes('..')) {
      return false;
    }

    if (entryName === '[Content_Types].xml') {
      hasContentTypes = true;
    } else if (entryName === 'word/document.xml') {
      hasWordDocument = true;
    }

    cursor = recordEnd;
  }

  return cursor === centralDirEnd && hasContentTypes && hasWordDocument;
}

/**
 * Detects the MIME type of a file buffer based on its magic bytes / archive structure.
 * Supports PDF, JPEG, PNG, and verified OOXML DOCX archives.
 */
export function detectMimeTypeFromBuffer(buffer: Buffer): string | null {
  if (!buffer || buffer.length < 4) {
    return null;
  }

  // PNG magic bytes: 89 50 4E 47 0D 0A 1A 0A (\x89PNG\r\n\x1a\n)
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'image/png';
  }

  // JPEG magic bytes: FF D8 FF followed by valid JPEG marker byte (D8 or C0..FE)
  if (
    buffer.length >= 4 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff &&
    (buffer[3] === 0xd8 || (buffer[3] >= 0xc0 && buffer[3] <= 0xfe))
  ) {
    return 'image/jpeg';
  }

  // PDF magic bytes: %PDF- (25 50 44 46 2D)
  if (
    buffer.length >= 5 &&
    buffer[0] === 0x25 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x44 &&
    buffer[3] === 0x46 &&
    buffer[4] === 0x2d
  ) {
    return 'application/pdf';
  }

  // Legacy DOC (OLE2 Compound Document magic bytes: D0 CF 11 E0 A1 B1 1A E1)
  if (
    buffer.length >= 8 &&
    buffer[0] === 0xd0 &&
    buffer[1] === 0xcf &&
    buffer[2] === 0x11 &&
    buffer[3] === 0xe0 &&
    buffer[4] === 0xa1 &&
    buffer[5] === 0xb1 &&
    buffer[6] === 0x1a &&
    buffer[7] === 0xe1
  ) {
    return DOC_MIME_TYPE;
  }

  // OOXML DOCX: ZIP archive with verified Central Directory containing [Content_Types].xml & word/document.xml
  if (buffer.readUInt32LE(0) === ZIP_LOCAL_HEADER_SIGNATURE) {
    return isValidDocxArchive(buffer) ? DOCX_MIME_TYPE : null;
  }

  return null;
}

export function validateDeclaredFileMetadata(
  declaredMimeType: string,
  originalFileName: string | undefined,
  allowedMimeTypes: readonly string[] | string[],
): { isValid: boolean; error?: string } {
  const normalizedDeclared =
    declaredMimeType === 'image/jpg' ? 'image/jpeg' : declaredMimeType;

  if (!allowedMimeTypes.includes(normalizedDeclared)) {
    return {
      isValid: false,
      error: `Invalid file type. Allowed: ${allowedMimeTypes.join(', ')}`,
    };
  }

  if (originalFileName !== undefined) {
    const ext = extractLowercaseExtension(originalFileName);
    const expectedExts = ALLOWED_EXTENSIONS_BY_MIME[normalizedDeclared] ?? [];
    if (!ext || !expectedExts.includes(ext)) {
      return {
        isValid: false,
        error: `File extension (${ext ?? 'none'}) does not match declared MIME type (${declaredMimeType})`,
      };
    }
  }

  return { isValid: true };
}

/**
 * Validates file buffer content against declared MIME type, optional allowlist, and optional filename extension.
 */
export function validateFileContent(
  buffer: Buffer,
  declaredMimeType: string,
  allowedMimeTypes?: readonly string[] | string[],
  originalFileName?: string,
): { isValid: boolean; detectedMime: string | null; error?: string } {
  if (!buffer || !Buffer.isBuffer(buffer) || buffer.length === 0) {
    return {
      isValid: false,
      detectedMime: null,
      error: 'File buffer is empty or missing',
    };
  }

  // Handle image/jpg vs image/jpeg equivalence
  const normalizedDeclared =
    declaredMimeType === 'image/jpg' ? 'image/jpeg' : declaredMimeType;

  if (originalFileName !== undefined) {
    const ext = extractLowercaseExtension(originalFileName);
    const expectedForDeclared = ALLOWED_EXTENSIONS_BY_MIME[normalizedDeclared];
    if (!ext || !expectedForDeclared || !expectedForDeclared.includes(ext)) {
      return {
        isValid: false,
        detectedMime: null,
        error: `File extension (${ext ?? 'none'}) does not match declared MIME type (${declaredMimeType})`,
      };
    }
  }

  const detectedMime = detectMimeTypeFromBuffer(buffer);

  if (!detectedMime) {
    return {
      isValid: false,
      detectedMime: null,
      error: 'File signature could not be verified or is not supported',
    };
  }

  // Checking Client MIME type against Server-detected MIME type
  if (detectedMime !== normalizedDeclared) {
    return {
      isValid: false,
      detectedMime,
      error: `File signature (${detectedMime}) does not match declared MIME type (${declaredMimeType})`,
    };
  }

  // Checking Server detectedMime against allowedMimeTypes
  if (allowedMimeTypes && !allowedMimeTypes.includes(detectedMime)) {
    return {
      isValid: false,
      detectedMime,
      error: `File type ${detectedMime} is not allowed`,
    };
  }

  return { isValid: true, detectedMime };
}

/**
 * Returns a trusted file extension based on verified MIME type, avoiding untrusted user input.
 */
export function getTrustedExtension(mimeType: string): string {
  const normalized = mimeType === 'image/jpg' ? 'image/jpeg' : mimeType;
  return MIME_TO_EXTENSION[normalized] ?? '';
}
