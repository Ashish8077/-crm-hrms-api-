import {
  DOCX_MIME_TYPE,
  detectMimeTypeFromBuffer,
  validateFileContent,
  validateDeclaredFileMetadata,
  getTrustedExtension,
} from './file-signature.util';

/** Builds a minimal valid stored (uncompressed) ZIP archive for testing OOXML/ZIP handling. */
function buildStoredZip(
  entries: Array<{ name: string; content: string }>,
): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const dataBuf = Buffer.from(entry.content, 'utf8');

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(dataBuf.length, 18);
    local.writeUInt32LE(dataBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    localParts.push(local, nameBuf, dataBuf);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(dataBuf.length, 20);
    central.writeUInt32LE(dataBuf.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBuf);

    offset += local.length + nameBuf.length + dataBuf.length;
  }

  const centralDirSize = centralParts.reduce((s, b) => s + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirSize, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

describe('file-signature.util', () => {
  const validPdfBuffer = Buffer.from('%PDF-1.7 sample content');
  const validJpegBuffer = Buffer.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46,
  ]);
  const validPngBuffer = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00,
  ]);
  const invalidBuffer = Buffer.from('hello world random text');

  describe('detectMimeTypeFromBuffer', () => {
    it('should detect PDF magic bytes', () => {
      expect(detectMimeTypeFromBuffer(validPdfBuffer)).toBe('application/pdf');
    });

    it('should detect JPEG magic bytes', () => {
      expect(detectMimeTypeFromBuffer(validJpegBuffer)).toBe('image/jpeg');
    });

    it('should detect PNG magic bytes', () => {
      expect(detectMimeTypeFromBuffer(validPngBuffer)).toBe('image/png');
    });

    it('should detect authentic OOXML DOCX archives', () => {
      const validDocx = buildStoredZip([
        { name: '[Content_Types].xml', content: '<Types/>' },
        { name: 'word/document.xml', content: '<w:document/>' },
      ]);
      expect(detectMimeTypeFromBuffer(validDocx)).toBe(DOCX_MIME_TYPE);
    });

    it('should reject arbitrary ZIP, XLSX, and path-traversal ZIPs when detecting DOCX', () => {
      const plainZip = buildStoredZip([
        { name: 'hello.txt', content: 'plain text' },
      ]);
      const xlsxDisguised = buildStoredZip([
        { name: '[Content_Types].xml', content: '<Types/>' },
        { name: 'xl/workbook.xml', content: '<workbook/>' },
      ]);
      const traversalZip = buildStoredZip([
        { name: '[Content_Types].xml', content: '<Types/>' },
        { name: '../word/document.xml', content: '<w:document/>' },
      ]);

      expect(detectMimeTypeFromBuffer(plainZip)).toBeNull();
      expect(detectMimeTypeFromBuffer(xlsxDisguised)).toBeNull();
      expect(detectMimeTypeFromBuffer(traversalZip)).toBeNull();
    });

    it('should return null for unrecognized buffers', () => {
      expect(detectMimeTypeFromBuffer(invalidBuffer)).toBeNull();
      expect(detectMimeTypeFromBuffer(Buffer.from([]))).toBeNull();
      expect(detectMimeTypeFromBuffer(Buffer.from([0x01, 0x02]))).toBeNull();
    });
  });

  describe('validateFileContent', () => {
    it('should validate matching PDF content', () => {
      const result = validateFileContent(validPdfBuffer, 'application/pdf', [
        'application/pdf',
        'image/jpeg',
        'image/png',
      ]);
      expect(result.isValid).toBe(true);
      expect(result.detectedMime).toBe('application/pdf');
    });

    it('should reject when declared MIME does not match magic bytes', () => {
      const result = validateFileContent(validPdfBuffer, 'image/png', [
        'application/pdf',
        'image/jpeg',
        'image/png',
      ]);
      expect(result.isValid).toBe(false);
      expect(result.error).toContain('does not match declared MIME type');
    });

    it('should reject when buffer has unknown signature', () => {
      const result = validateFileContent(invalidBuffer, 'application/pdf', [
        'application/pdf',
      ]);
      expect(result.isValid).toBe(false);
      expect(result.error).toContain('File signature could not be verified');
    });

    it('should reject when buffer is empty', () => {
      const result = validateFileContent(Buffer.from([]), 'application/pdf');
      expect(result.isValid).toBe(false);
      expect(result.error).toContain('empty or missing');
    });

    it('should reject when detected MIME is not in allowed list', () => {
      const result = validateFileContent(
        validPngBuffer,
        'image/png',
        ['application/pdf'], // only PDF allowed
      );
      expect(result.isValid).toBe(false);
      expect(result.error).toContain('not allowed');
    });

    it('should accept valid DOCX and reject ZIP spoofed as DOCX or mismatched extensions', () => {
      const validDocx = buildStoredZip([
        { name: '[Content_Types].xml', content: '<Types/>' },
        { name: 'word/document.xml', content: '<w:document/>' },
      ]);
      const plainZip = buildStoredZip([
        { name: 'payload.exe', content: 'MZ...' },
      ]);

      expect(
        validateFileContent(
          validDocx,
          DOCX_MIME_TYPE,
          [DOCX_MIME_TYPE],
          'contract.docx',
        ),
      ).toEqual({ isValid: true, detectedMime: DOCX_MIME_TYPE });

      const zipSpoof = validateFileContent(
        plainZip,
        DOCX_MIME_TYPE,
        [DOCX_MIME_TYPE],
        'archive.docx',
      );
      expect(zipSpoof.isValid).toBe(false);

      const extSpoof = validateFileContent(
        validPdfBuffer,
        'application/pdf',
        ['application/pdf'],
        'malicious.png',
      );
      expect(extSpoof.isValid).toBe(false);
      expect(extSpoof.error).toContain('extension');

      expect(
        validateDeclaredFileMetadata(DOCX_MIME_TYPE, 'bad.zip', [
          DOCX_MIME_TYPE,
        ]).isValid,
      ).toBe(false);
      expect(
        validateDeclaredFileMetadata(DOCX_MIME_TYPE, 'good.docx', [
          DOCX_MIME_TYPE,
        ]).isValid,
      ).toBe(true);
    });
  });

  describe('getTrustedExtension', () => {
    it('should map valid MIME types to extensions', () => {
      expect(getTrustedExtension('application/pdf')).toBe('.pdf');
      expect(getTrustedExtension('image/jpeg')).toBe('.jpg');
      expect(getTrustedExtension('image/jpg')).toBe('.jpg');
      expect(getTrustedExtension('image/png')).toBe('.png');
      expect(getTrustedExtension(DOCX_MIME_TYPE)).toBe('.docx');
    });

    it('should return empty string for unknown MIME types', () => {
      expect(getTrustedExtension('application/exe')).toBe('');
      expect(getTrustedExtension('text/plain')).toBe('');
    });
  });
});
