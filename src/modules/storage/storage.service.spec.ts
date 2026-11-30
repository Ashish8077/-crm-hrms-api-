/* eslint-disable @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment */
import { Logger } from '@nestjs/common';
import { Readable } from 'stream';
import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { StorageService, buildContentDisposition } from './storage.service';
import { AppError } from '../../common/errors/app-error';
import { ErrorCode } from '../../common/errors/error-codes';
import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

jest.mock('@aws-sdk/client-s3');
jest.mock('@aws-sdk/s3-request-presigner', () => ({
  getSignedUrl: jest.fn().mockResolvedValue('https://s3.aws.com/signed-url'),
}));

describe('StorageService', () => {
  let service: StorageService;
  let s3SendMock: jest.Mock;

  const validBuffer = Buffer.from('%PDF-1.4 test');
  const mockFile: Express.Multer.File = {
    fieldname: 'file',
    originalname: 'test.pdf',
    encoding: '7bit',
    mimetype: 'application/pdf',
    size: validBuffer.length,
    buffer: validBuffer,
    destination: '',
    filename: '',
    path: '',
    stream: new Readable(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    s3SendMock = jest.fn().mockResolvedValue({});
    (S3Client as unknown as jest.Mock).mockImplementation(() => ({
      send: s3SendMock,
    }));

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        StorageService,
        {
          provide: ConfigService,
          useValue: {
            getOrThrow: jest.fn().mockImplementation((key: string) => {
              if (key === 'storage.bucketName') return 'test-bucket';
              if (key === 'storage.region') return 'us-east-1';
              if (key === 'storage.accessKeyId') return 'test-key';
              if (key === 'storage.secretAccessKey') return 'test-secret';
              return null;
            }),
          },
        },
      ],
    }).compile();

    service = module.get<StorageService>(StorageService);
  });

  describe('uploadFile', () => {
    it('should throw VALIDATION_ERROR if file or buffer is missing', async () => {
      await expect(service.uploadFile(null as any, 'folder')).rejects.toThrow(
        AppError,
      );

      await expect(
        service.uploadFile({ ...mockFile, buffer: null as any }, 'folder'),
      ).rejects.toThrow(AppError);

      await expect(
        service.uploadFile({ ...mockFile, buffer: Buffer.from([]) }, 'folder'),
      ).rejects.toThrow(AppError);
    });

    it('should throw VALIDATION_ERROR if buffer exceeds maxSizeBytes', async () => {
      await expect(
        service.uploadFile(
          mockFile,
          'folder',
          undefined,
          validBuffer.length - 1,
        ),
      ).rejects.toThrow(
        expect.objectContaining({
          code: ErrorCode.VALIDATION_ERROR,
        }),
      );
    });

    it('should throw VALIDATION_ERROR if MIME type is not allowed', async () => {
      await expect(
        service.uploadFile(mockFile, 'folder', ['image/png']),
      ).rejects.toThrow(
        expect.objectContaining({
          code: ErrorCode.VALIDATION_ERROR,
        }),
      );
    });

    it('should upload with ContentLength and trusted extension', async () => {
      const result = await service.uploadFile(
        mockFile,
        'hrms/payroll/payslips/period1/emp1',
        ['application/pdf'],
        10000,
        '.pdf',
      );

      expect(s3SendMock).toHaveBeenCalled();
      expect(result.key).toMatch(
        /^hrms\/payroll\/payslips\/period1\/emp1\/[a-f0-9-]+\.pdf$/,
      );
    });

    it('should log AWS error code, httpStatusCode, awsRequestId, and correlation requestId cleanly without leaking secrets while keeping client error sanitized', async () => {
      const loggerSpy = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation();
      s3SendMock.mockRejectedValueOnce({
        name: 'AccessDenied',
        Code: 'AccessDenied',
        message:
          'User AKIAIOSFODNN7EXAMPLE with secret test-secret denied on X-Amz-Signature=deadbeef',
        $metadata: {
          httpStatusCode: 403,
          requestId: 'AWS-REQ-12345',
          extendedRequestId: 'EXT-999',
        },
      });

      await expect(
        service.uploadFile(
          mockFile,
          'hrms/payroll/payslips/p1/e1',
          ['application/pdf'],
          10000,
          '.pdf',
          'e7f3b105-da92-4949-890b-cc4b3a2edf37',
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.INTERNAL_SERVER_ERROR,
        statusCode: 500,
        message: 'Failed to upload file to storage',
      });

      expect(loggerSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          operation: 'upload',
          bucketName: 'test-bucket',
          region: 'us-east-1',
          awsErrorCode: 'AccessDenied',
          httpStatusCode: 403,
          awsRequestId: 'AWS-REQ-12345',
          requestId: 'e7f3b105-da92-4949-890b-cc4b3a2edf37',
          message: expect.not.stringContaining('test-secret'),
        }),
        'S3 upload operation failed',
      );
      const loggedMeta = loggerSpy.mock.calls[0]?.[0] as { message: string };
      expect(loggedMeta.message).not.toContain('AKIAIOSFODNN7EXAMPLE');
      expect(loggedMeta.message).not.toContain('deadbeef');
      loggerSpy.mockRestore();
    });
  });

  describe('deleteFile', () => {
    it('should send DeleteObjectCommand for both new HRMS and legacy keys', async () => {
      await service.deleteFile('hrms/payroll/payslips/p1/e1/sample.pdf');
      await service.deleteFile('employees/payslips/p1/e1/legacy.pdf');
      expect(s3SendMock).toHaveBeenCalledTimes(2);
    });
  });

  describe('buildContentDisposition', () => {
    it('returns undefined when originalFileName is undefined or empty', () => {
      expect(buildContentDisposition()).toBeUndefined();
      expect(buildContentDisposition('')).toBeUndefined();
      expect(buildContentDisposition('   ')).toBeUndefined();
    });

    it('builds standard attachment disposition for simple ASCII filename', () => {
      const result = buildContentDisposition('offer-letter.pdf');
      expect(result).toBe(
        'attachment; filename="offer-letter.pdf"; filename*=UTF-8\'\'offer-letter.pdf',
      );
    });

    it('supports inline disposition override', () => {
      const result = buildContentDisposition('preview.png', 'inline');
      expect(result).toBe(
        'inline; filename="preview.png"; filename*=UTF-8\'\'preview.png',
      );
    });

    it('preserves UTF-8 in filename* and falls back to ASCII for Unicode filenames', () => {
      const result = buildContentDisposition('résumé 2026.pdf');
      expect(result).toBe(
        'attachment; filename="r_sum_ 2026.pdf"; filename*=UTF-8\'\'r%C3%A9sum%C3%A9%202026.pdf',
      );
    });

    it('neutralizes header injection attempts (CRLF) and double quotes', () => {
      const malicious = 'file\r\nSet-Cookie: evil=true\n"doc".pdf';
      const result = buildContentDisposition(malicious);
      expect(result).toBeDefined();
      expect(result).not.toContain('\r');
      expect(result).not.toContain('\n');
      expect(result).toContain(
        'filename="file__Set-Cookie_ evil=true__doc_.pdf"',
      );
    });

    it('strips directory paths to prevent path traversal', () => {
      const traversal = '../../../../etc/passwd';
      const result = buildContentDisposition(traversal);
      expect(result).toBe(
        'attachment; filename="passwd"; filename*=UTF-8\'\'passwd',
      );

      const windowsTraversal = 'C:\\documents\\personal\\id.png';
      const resultWindows = buildContentDisposition(windowsTraversal);
      expect(resultWindows).toBe(
        'attachment; filename="id.png"; filename*=UTF-8\'\'id.png',
      );

      const pureTraversal = '..';
      const resultPure = buildContentDisposition(pureTraversal);
      expect(resultPure).toBe(
        'attachment; filename="document"; filename*=UTF-8\'\'document',
      );
    });

    it('preserves file extension and ensures non-empty fallback for purely non-Latin or emoji names', () => {
      const chineseResult = buildContentDisposition('你好世界.pdf');
      expect(chineseResult).toBe(
        'attachment; filename="document.pdf"; filename*=UTF-8\'\'%E4%BD%A0%E5%A5%BD%E4%B8%96%E7%95%8C.pdf',
      );

      const emojiResult = buildContentDisposition('🎉.png');
      expect(emojiResult).toBe(
        'attachment; filename="document.png"; filename*=UTF-8\'\'%F0%9F%8E%89.png',
      );
    });

    it('sanitizes semicolons and drive letters from filename', () => {
      const result = buildContentDisposition('C:report;v1.pdf');
      expect(result).toBe(
        'attachment; filename="report_v1.pdf"; filename*=UTF-8\'\'report_v1.pdf',
      );
    });
  });

  describe('getSignedDownloadUrl', () => {
    it('should return signed URL for both new HRMS and legacy keys', async () => {
      const url1 = await service.getSignedDownloadUrl(
        'hrms/employees/e1/documents/sample.pdf',
        3600,
      );
      const url2 = await service.getSignedDownloadUrl(
        'employees/e1/documents/legacy.pdf',
        3600,
      );
      expect(url1).toBe('https://s3.aws.com/signed-url');
      expect(url2).toBe('https://s3.aws.com/signed-url');
    });

    it('passes custom expiration and ResponseContentDisposition when options are provided', async () => {
      const url = await service.getSignedDownloadUrl(
        'hrms/employees/e1/documents/sample.pdf',
        300,
        null,
        { originalFileName: 'my-passport.pdf', disposition: 'attachment' },
      );

      expect(url).toBe('https://s3.aws.com/signed-url');
      expect(getSignedUrl).toHaveBeenCalledWith(
        expect.anything(),
        expect.any(GetObjectCommand),
        { expiresIn: 300 },
      );
    });

    it('throws INTERNAL_SERVER_ERROR if getSignedUrl fails', async () => {
      const loggerSpy = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation();
      (getSignedUrl as jest.Mock).mockRejectedValueOnce(new Error('S3 error'));

      await expect(
        service.getSignedDownloadUrl('some/key.pdf'),
      ).rejects.toMatchObject({
        code: ErrorCode.INTERNAL_SERVER_ERROR,
        statusCode: 500,
      });
      loggerSpy.mockRestore();
    });
  });

  describe('downloadFile', () => {
    it('should return file buffer when S3 object exists for new and legacy keys', async () => {
      s3SendMock.mockResolvedValue({
        Body: {
          transformToByteArray: jest
            .fn()
            .mockResolvedValue(new Uint8Array(validBuffer)),
        },
      });

      const buffer = await service.downloadFile(
        'hrms/payroll/payslips/p1/e1/sample.pdf',
      );
      const legacyBuffer = await service.downloadFile(
        'employees/payslips/p1/e1/legacy.pdf',
      );
      expect(buffer).toEqual(validBuffer);
      expect(legacyBuffer).toEqual(validBuffer);
    });

    it('should throw RESOURCE_NOT_FOUND when S3 object is missing (NoSuchKey)', async () => {
      s3SendMock.mockRejectedValueOnce({
        name: 'NoSuchKey',
        $metadata: { httpStatusCode: 404 },
      });

      await expect(
        service.downloadFile('employees/payslips/missing.pdf'),
      ).rejects.toMatchObject({
        code: ErrorCode.RESOURCE_NOT_FOUND,
        statusCode: 404,
      });
    });

    it('should throw INTERNAL_SERVER_ERROR on unexpected storage error', async () => {
      const loggerSpy = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation();
      s3SendMock.mockRejectedValueOnce(new Error('S3 network timeout'));

      await expect(
        service.downloadFile('employees/payslips/sample.pdf'),
      ).rejects.toMatchObject({
        code: ErrorCode.INTERNAL_SERVER_ERROR,
        statusCode: 500,
      });
      loggerSpy.mockRestore();
    });
  });
});
