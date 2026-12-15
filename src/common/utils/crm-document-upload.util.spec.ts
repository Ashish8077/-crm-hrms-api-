import {
  CRM_DOCUMENT_MAX_BYTES,
  assertValidCrmUploadFile,
} from './crm-document-upload.util';
import { DOCX_MIME_TYPE } from './file-signature.util';
import { ErrorCode } from '../errors/error-codes';
import { Readable } from 'stream';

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

function makeMulterFile(
  overrides: Partial<Express.Multer.File> & { buffer: Buffer },
): Express.Multer.File {
  return {
    fieldname: 'file',
    originalname: 'proposal.pdf',
    encoding: '7bit',
    mimetype: 'application/pdf',
    size: overrides.buffer.length,
    destination: '',
    filename: '',
    path: '',
    stream: new Readable(),
    ...overrides,
  };
}

describe('crm-document-upload.util', () => {
  it('accepts valid PDF, JPEG, PNG, and authentic DOCX buffers and derives safe extensions', () => {
    expect(
      assertValidCrmUploadFile(
        makeMulterFile({
          originalname: 'quote.pdf',
          mimetype: 'application/pdf',
          buffer: Buffer.from('%PDF-1.7 contract'),
        }),
      ),
    ).toBe('.pdf');

    expect(
      assertValidCrmUploadFile(
        makeMulterFile({
          originalname: 'scan.jpeg',
          mimetype: 'image/jpeg',
          buffer: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
        }),
      ),
    ).toBe('.jpg');

    expect(
      assertValidCrmUploadFile(
        makeMulterFile({
          originalname: 'chart.png',
          mimetype: 'image/png',
          buffer: Buffer.from([
            0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00,
          ]),
        }),
      ),
    ).toBe('.png');

    const validDocx = buildStoredZip([
      { name: '[Content_Types].xml', content: '<Types/>' },
      { name: 'word/document.xml', content: '<w:document/>' },
    ]);
    expect(
      assertValidCrmUploadFile(
        makeMulterFile({
          originalname: 'msa.docx',
          mimetype: DOCX_MIME_TYPE,
          buffer: validDocx,
        }),
      ),
    ).toBe('.docx');
  });

  function expectValidationError(fn: () => void): void {
    try {
      fn();
      throw new Error('Expected validation error to be thrown');
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(Error);
      expect((err as { code?: unknown }).code).toBe(ErrorCode.VALIDATION_ERROR);
    }
  }

  it('rejects MIME spoofing, extension mismatch, plain ZIP as DOCX, empty, malformed, and oversized files', () => {
    expectValidationError(() =>
      assertValidCrmUploadFile(
        makeMulterFile({
          originalname: 'spoof.pdf',
          mimetype: 'application/pdf',
          buffer: Buffer.from('<html><script>alert(1)</script></html>'),
        }),
      ),
    );

    expectValidationError(() =>
      assertValidCrmUploadFile(
        makeMulterFile({
          originalname: 'malware.exe',
          mimetype: 'application/pdf',
          buffer: Buffer.from('%PDF-1.7'),
        }),
      ),
    );

    const arbitraryZip = buildStoredZip([
      { name: 'run.bat', content: '@echo hi' },
    ]);
    expectValidationError(() =>
      assertValidCrmUploadFile(
        makeMulterFile({
          originalname: 'fake.docx',
          mimetype: DOCX_MIME_TYPE,
          buffer: arbitraryZip,
        }),
      ),
    );

    expectValidationError(() =>
      assertValidCrmUploadFile(
        makeMulterFile({
          originalname: 'empty.pdf',
          mimetype: 'application/pdf',
          buffer: Buffer.alloc(0),
        }),
      ),
    );

    const oversized = Buffer.alloc(CRM_DOCUMENT_MAX_BYTES + 1);
    oversized.write('%PDF-1.7');
    expectValidationError(() =>
      assertValidCrmUploadFile(
        makeMulterFile({
          originalname: 'huge.pdf',
          mimetype: 'application/pdf',
          buffer: oversized,
          size: oversized.length,
        }),
      ),
    );
  });
});
