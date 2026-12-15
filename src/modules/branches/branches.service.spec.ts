/* eslint-disable @typescript-eslint/unbound-method */
import { Test, TestingModule } from '@nestjs/testing';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { BranchesService } from './branches.service';
import { BranchRepository } from './repositories/branch.repository';
import { EmployeeRepository } from '../employees/repositories/employee.repository';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { Branch } from './schemas/branch.schema';
import { CreateBranchDto } from './dto/create-branch.dto';
import { OfficeVerificationMode } from './constants/branch.constant';
import { ErrorCode } from '../../common/errors/error-codes';
import { ClientMetadata } from '../../common/types/client-metadata.type';

describe('BranchesService', () => {
  let service: BranchesService;
  let branchRepository: jest.Mocked<BranchRepository>;
  let employeeRepository: { existsActiveReference: jest.Mock };
  let auditLogsService: jest.Mocked<AuditLogsService>;

  const mockSession = {
    withTransaction: jest
      .fn()
      .mockImplementation(async <T>(cb: (session: unknown) => Promise<T>) => {
        return cb(mockSession);
      }),
    endSession: jest.fn(),
  };

  const mockConnection = {
    startSession: jest.fn().mockResolvedValue(mockSession),
  };

  const actorId = new Types.ObjectId();
  const clientMetadata: ClientMetadata = {
    ipAddress: '127.0.0.1',
    userAgent: 'test',
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        BranchesService,
        {
          provide: BranchRepository,
          useValue: {
            findByName: jest.fn(),
            create: jest.fn(),
            updateById: jest.fn(),
            updateStatus: jest.fn(),
            findById: jest.fn(),
            findList: jest.fn(),
            softDelete: jest.fn(),
          },
        },
        {
          provide: EmployeeRepository,
          useValue: {
            existsActiveReference: jest.fn().mockResolvedValue(false),
          },
        },
        {
          provide: AuditLogsService,
          useValue: {
            createAuditLog: jest.fn(),
          },
        },
        {
          provide: getConnectionToken(),
          useValue: mockConnection,
        },
      ],
    }).compile();

    service = module.get<BranchesService>(BranchesService);
    branchRepository = module.get(BranchRepository);
    employeeRepository = module.get(EmployeeRepository);
    auditLogsService = module.get(AuditLogsService);

    jest.clearAllMocks();
    employeeRepository.existsActiveReference.mockResolvedValue(false);
  });

  describe('create', () => {
    it('should create a branch successfully', async () => {
      const dto = {
        name: 'Headquarters',
      };

      branchRepository.findByName.mockResolvedValue(null);

      const createdBranch = {
        _id: new Types.ObjectId(),
        name: 'Headquarters',
        isActive: true,
      };
      branchRepository.create.mockResolvedValue(
        createdBranch as unknown as Branch & { _id: Types.ObjectId },
      );

      const result = await service.create(dto, actorId, clientMetadata);

      expect(result).toBeDefined();
      expect(result.id).toEqual(createdBranch._id.toString());
      expect(result.name).toEqual('Headquarters');
      expect(auditLogsService.createAuditLog).toHaveBeenCalled();
    });

    it('should throw an error if branch name already exists', async () => {
      const dto = {
        name: 'Headquarters',
      };

      branchRepository.findByName.mockResolvedValue({
        _id: new Types.ObjectId(),
        name: 'Headquarters',
      } as unknown as Branch & { _id: Types.ObjectId });

      await expect(
        service.create(dto, actorId, clientMetadata),
      ).rejects.toMatchObject({
        code: ErrorCode.RESOURCE_ALREADY_EXISTS,
      });
    });
  });

  describe('update', () => {
    const branchId = new Types.ObjectId();
    const dto = {
      name: 'New Headquarters',
    };

    it('should update a branch successfully', async () => {
      const existingBranch = {
        _id: branchId,
        name: 'Old Headquarters',
      };

      branchRepository.findById.mockResolvedValue(
        existingBranch as unknown as Branch & { _id: Types.ObjectId },
      );
      branchRepository.findByName.mockResolvedValue(null);

      const updatedBranch = {
        ...existingBranch,
        name: 'New Headquarters',
      };
      branchRepository.updateById.mockResolvedValue(
        updatedBranch as unknown as Branch & { _id: Types.ObjectId },
      );

      const result = await service.update(
        branchId,
        dto,
        actorId,
        clientMetadata,
      );

      expect(result.name).toEqual('New Headquarters');
      expect(branchRepository.updateById).toHaveBeenCalledWith(
        branchId,
        expect.objectContaining({ name: 'New Headquarters' }),
        mockSession,
      );
      expect(auditLogsService.createAuditLog).toHaveBeenCalled();
    });

    it('should throw an error if updating to a duplicate name', async () => {
      const existingBranch = {
        _id: branchId,
        name: 'Old Headquarters',
      };

      branchRepository.findById.mockResolvedValue(
        existingBranch as unknown as Branch & { _id: Types.ObjectId },
      );
      branchRepository.findByName.mockResolvedValue({
        _id: new Types.ObjectId(),
        name: 'New Headquarters',
      } as unknown as Branch & { _id: Types.ObjectId });

      await expect(
        service.update(branchId, dto, actorId, clientMetadata),
      ).rejects.toMatchObject({
        code: ErrorCode.RESOURCE_ALREADY_EXISTS,
      });
    });

    it('should throw an error if branch not found', async () => {
      branchRepository.findById.mockResolvedValue(null);

      await expect(
        service.update(branchId, dto, actorId, clientMetadata),
      ).rejects.toMatchObject({
        code: ErrorCode.RESOURCE_NOT_FOUND,
      });
    });
  });

  describe('updateStatus', () => {
    const branchId = new Types.ObjectId();

    it('should update the status successfully', async () => {
      const existingBranch = {
        _id: branchId,
        name: 'Headquarters',
        isActive: true,
      };

      branchRepository.findById.mockResolvedValue(
        existingBranch as unknown as Branch & { _id: Types.ObjectId },
      );
      branchRepository.updateStatus.mockResolvedValue({
        ...existingBranch,
        isActive: false,
      } as unknown as Branch & { _id: Types.ObjectId });

      const result = await service.updateStatus(
        branchId,
        { isActive: false },
        actorId,
        clientMetadata,
      );

      expect(result.isActive).toBe(false);
      expect(auditLogsService.createAuditLog).toHaveBeenCalled();
    });

    it('should avoid db operation and audit if status is unchanged', async () => {
      const existingBranch = {
        _id: branchId,
        name: 'Headquarters',
        isActive: true,
      };

      branchRepository.findById.mockResolvedValue(
        existingBranch as unknown as Branch & { _id: Types.ObjectId },
      );

      const result = await service.updateStatus(
        branchId,
        { isActive: true },
        actorId,
        clientMetadata,
      );

      expect(result.isActive).toBe(true);
      expect(branchRepository.updateStatus).not.toHaveBeenCalled();
      expect(auditLogsService.createAuditLog).not.toHaveBeenCalled();
    });
  });

  describe('timezone persistence, response mapping, and DTO validation', () => {
    const branchId = new Types.ObjectId();

    it('should persist custom timezone on create and return it in response', async () => {
      branchRepository.findByName.mockResolvedValue(null);
      branchRepository.create.mockResolvedValue({
        _id: branchId,
        name: 'Austin Office',
        timezone: 'America/Chicago',
        isActive: true,
      } as unknown as Branch & { _id: Types.ObjectId });

      const result = await service.create(
        { name: 'Austin Office', timezone: 'America/Chicago' },
        actorId,
        clientMetadata,
      );

      expect(branchRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Austin Office',
          timezone: 'America/Chicago',
        }),
        mockSession,
      );
      expect(result.timezone).toBe('America/Chicago');
    });

    it('should default response timezone to Asia/Kolkata when stored document omits timezone', async () => {
      branchRepository.findByName.mockResolvedValue(null);
      branchRepository.create.mockResolvedValue({
        _id: branchId,
        name: 'Legacy Branch',
        isActive: true,
      } as unknown as Branch & { _id: Types.ObjectId });

      const result = await service.create(
        { name: 'Legacy Branch' },
        actorId,
        clientMetadata,
      );

      expect(result.timezone).toBe('Asia/Kolkata');
    });

    it('should update timezone, include it in response, and record timezone change in audit log', async () => {
      const existingBranch = {
        _id: branchId,
        name: 'London Hub',
        timezone: 'Asia/Kolkata',
        isActive: true,
      };
      const updatedBranch = {
        ...existingBranch,
        timezone: 'Europe/London',
      };

      branchRepository.findById.mockResolvedValue(
        existingBranch as unknown as Branch & { _id: Types.ObjectId },
      );
      branchRepository.updateById.mockResolvedValue(
        updatedBranch as unknown as Branch & { _id: Types.ObjectId },
      );

      const result = await service.update(
        branchId,
        { timezone: 'Europe/London' },
        actorId,
        clientMetadata,
      );

      expect(branchRepository.updateById).toHaveBeenCalledWith(
        branchId,
        expect.objectContaining({ timezone: 'Europe/London' }),
        mockSession,
      );
      expect(result.timezone).toBe('Europe/London');
      expect(auditLogsService.createAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          details: {
            changes: {
              timezone: { from: 'Asia/Kolkata', to: 'Europe/London' },
            },
          },
        }),
        mockSession,
      );
    });

    it('should validate IANA timezone strings cleanly in CreateBranchDto', async () => {
      const validDto = plainToInstance(CreateBranchDto, {
        name: 'Singapore Office',
        timezone: '  Asia/Singapore  ',
      });
      const validErrors = await validate(validDto);
      expect(validErrors).toHaveLength(0);
      expect(validDto.timezone).toBe('Asia/Singapore');

      const invalidDto = plainToInstance(CreateBranchDto, {
        name: 'Invalid Branch',
        timezone: 'Mars/Olympus',
      });
      const invalidErrors = await validate(invalidDto);
      expect(invalidErrors.length).toBeGreaterThan(0);
      expect(invalidErrors[0].property).toBe('timezone');
    });
  });

  describe('Pre-Phase 2: Attendance Verification Config & 60m Default Radius', () => {
    const branchId = new Types.ObjectId();

    it('defaults new branch radiusMeters to 60 and verificationMode to IP_ONLY when omitted', async () => {
      branchRepository.findByName.mockResolvedValue(null);
      branchRepository.create.mockImplementation((data) =>
        Promise.resolve({
          _id: branchId,
          isActive: true,
          createdAt: new Date(),
          updatedAt: new Date(),
          ...data,
        } as unknown as Branch & { _id: Types.ObjectId }),
      );

      const res = await service.create(
        { name: 'Minimal Branch' },
        actorId,
        clientMetadata,
      );

      expect(branchRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({
          radiusMeters: 60,
          verificationMode: OfficeVerificationMode.IP_ONLY,
          enforceIpCheck: true,
          allowedIps: [],
        }),
        mockSession,
      );
      expect(res.radiusMeters).toBe(60);
      expect(res.verificationMode).toBe(OfficeVerificationMode.IP_ONLY);
      expect(res.isVerificationConfigValid).toBe(false);
    });

    it('preserves explicitly configured branch radius on create and update when omitted in PATCH', async () => {
      const existing = {
        _id: branchId,
        name: 'Campus A',
        latitude: 12.9716,
        longitude: 77.5946,
        radiusMeters: 250,
        verificationMode: OfficeVerificationMode.GPS_ONLY,
        enforceIpCheck: false,
        allowedIps: [],
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      branchRepository.findById.mockResolvedValue(
        existing as unknown as Branch & { _id: Types.ObjectId },
      );
      branchRepository.findByName.mockResolvedValue(null);
      branchRepository.updateById.mockResolvedValue({
        ...existing,
        name: 'Campus A Renamed',
      } as unknown as Branch & { _id: Types.ObjectId });

      const updated = await service.update(
        branchId,
        { name: 'Campus A Renamed' },
        actorId,
        clientMetadata,
      );

      expect(branchRepository.updateById).toHaveBeenCalledWith(
        branchId,
        { name: 'Campus A Renamed', updatedBy: actorId },
        mockSession,
      );
      expect(updated.radiusMeters).toBe(250);
      expect(updated.isVerificationConfigValid).toBe(true);
    });

    it('rejects IP_ONLY without allowedIps and GPS_ONLY without coordinates on create/update', async () => {
      await expect(
        service.create(
          {
            name: 'Bad IP Branch',
            verificationMode: OfficeVerificationMode.IP_ONLY,
            allowedIps: [],
          },
          actorId,
          clientMetadata,
        ),
      ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_ERROR });

      await expect(
        service.create(
          {
            name: 'Bad GPS Branch',
            verificationMode: OfficeVerificationMode.GPS_ONLY,
          },
          actorId,
          clientMetadata,
        ),
      ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_ERROR });

      branchRepository.findById.mockResolvedValue({
        _id: branchId,
        name: 'Existing IP Branch',
        verificationMode: OfficeVerificationMode.IP_ONLY,
        allowedIps: ['203.0.113.10'],
        latitude: null,
        longitude: null,
        radiusMeters: 60,
      } as unknown as Branch & { _id: Types.ObjectId });

      await expect(
        service.update(
          branchId,
          { verificationMode: OfficeVerificationMode.GPS_ONLY },
          actorId,
          clientMetadata,
        ),
      ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_ERROR });

      await expect(
        service.update(branchId, { allowedIps: [] }, actorId, clientMetadata),
      ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_ERROR });
    });

    it('validates coordinates, radius bounds, and IP/CIDR entries in CreateBranchDto', async () => {
      const validGps = plainToInstance(CreateBranchDto, {
        name: 'Pune Tech Park',
        latitude: 18.5204,
        longitude: 73.8567,
        radiusMeters: 60,
        allowedIps: [' 203.0.113.0/24 ', '203.0.113.0/24'],
        verificationMode: OfficeVerificationMode.GPS_ONLY,
      });
      expect(await validate(validGps)).toHaveLength(0);
      expect(validGps.allowedIps).toEqual(['203.0.113.0/24']);

      const invalidDto = plainToInstance(CreateBranchDto, {
        name: 'Broken Branch',
        latitude: 95,
        longitude: -185,
        radiusMeters: 3,
        allowedIps: ['10.0.0.0/33', 'not-an-ip'],
      });
      const errs = await validate(invalidDto);
      const props = errs.map((e) => e.property);
      expect(props).toEqual(
        expect.arrayContaining([
          'latitude',
          'longitude',
          'radiusMeters',
          'allowedIps',
        ]),
      );
    });
  });

  describe('delete', () => {
    const branchId = new Types.ObjectId();

    it('blocks soft-delete with 409 when active employees reference the branch', async () => {
      branchRepository.findById.mockResolvedValue({
        _id: branchId,
        name: 'HQ',
        isActive: true,
      } as unknown as Branch & { _id: Types.ObjectId });
      employeeRepository.existsActiveReference.mockResolvedValue(true);

      await expect(
        service.delete(branchId, actorId, clientMetadata),
      ).rejects.toMatchObject({
        statusCode: 409,
        code: ErrorCode.VALIDATION_ERROR,
      });
      expect(branchRepository.softDelete).not.toHaveBeenCalled();
    });

    it('soft-deletes when no active employees reference the branch', async () => {
      branchRepository.findById.mockResolvedValue({
        _id: branchId,
        name: 'Old Office',
        isActive: false,
      } as unknown as Branch & { _id: Types.ObjectId });

      await service.delete(branchId, actorId, clientMetadata);

      expect(branchRepository.softDelete).toHaveBeenCalledWith(
        branchId,
        actorId,
        mockSession,
      );
      expect(auditLogsService.createAuditLog).toHaveBeenCalled();
    });
  });
});
