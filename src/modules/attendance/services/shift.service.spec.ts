/* eslint-disable @typescript-eslint/unbound-method */
import { HttpStatus } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { Types } from 'mongoose';
import { getConnectionToken } from '@nestjs/mongoose';
import { ShiftService } from './shift.service';
import { ShiftLean, ShiftRepository } from '../repositories/shift.repository';
import {
  EmployeeLean,
  EmployeeRepository,
} from '../../employees/repositories/employee.repository';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import { AuthorizationService } from '../../authorization/authorization.service';
import { PermissionKeys } from '../../permissions/constants/permission.constant';
import { AuditAction } from '../../audit-logs/constants/audit-log.constant';
import { EmploymentStatus } from '../../employees/constants/employee.constant';
import { AppError } from '../../../common/errors/app-error';
import { ErrorCode } from '../../../common/errors/error-codes';
import { CreateShiftDto } from '../dto/create-shift.dto';

describe('ShiftService', () => {
  let service: ShiftService;
  let shiftRepo: jest.Mocked<ShiftRepository>;
  let employeeRepo: jest.Mocked<EmployeeRepository>;
  let auditLogsService: jest.Mocked<AuditLogsService>;
  let authorizationService: jest.Mocked<AuthorizationService>;

  const mockSession = {
    withTransaction: jest
      .fn()
      .mockImplementation((cb: (session: unknown) => unknown) =>
        cb(mockSession),
      ),
    endSession: jest.fn(),
  };

  const mockConnection = {
    startSession: jest.fn().mockResolvedValue(mockSession),
  };

  const actorId = new Types.ObjectId();
  const shiftId = new Types.ObjectId();
  const clientMetadata = { ipAddress: '127.0.0.1', userAgent: 'Jest/1.0' };

  const mockShift: ShiftLean = {
    _id: shiftId,
    name: 'General Shift',
    code: 'GEN',
    startTime: '09:00',
    endTime: '18:00',
    isOvernight: false,
    gracePeriodMinutes: 15,
    breakDurationMinutes: 60,
    minWorkMinutesForFullDay: 480,
    minWorkMinutesForHalfDay: 240,
    overtimeThresholdMinutes: 480,
    isDefault: true,
    isActive: true,
    deletedAt: null,
    createdBy: actorId,
    updatedBy: null,
    deletedBy: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ShiftService,
        {
          provide: ShiftRepository,
          useValue: {
            create: jest.fn(),
            findById: jest.fn(),
            findByCode: jest.fn(),
            findDefault: jest.fn(),
            findActive: jest.fn(),
            findAll: jest.fn(),
            updateById: jest.fn(),
            clearDefault: jest.fn(),
            softDelete: jest.fn(),
          },
        },
        {
          provide: EmployeeRepository,
          useValue: {
            findById: jest.fn(),
            updateById: jest.fn(),
            countByShiftId: jest.fn(),
          },
        },
        {
          provide: AuditLogsService,
          useValue: {
            createAuditLog: jest.fn(),
          },
        },
        {
          provide: AuthorizationService,
          useValue: {
            hasPermission: jest.fn().mockResolvedValue(true),
          },
        },
        {
          provide: getConnectionToken(),
          useValue: mockConnection,
        },
      ],
    }).compile();

    service = module.get<ShiftService>(ShiftService);
    shiftRepo = module.get(ShiftRepository);
    employeeRepo = module.get(EmployeeRepository);
    auditLogsService = module.get(AuditLogsService);
    authorizationService = module.get(AuthorizationService);

    employeeRepo.countByShiftId.mockResolvedValue(0);
  });

  describe('create', () => {
    const dto: CreateShiftDto = {
      name: 'General Shift',
      code: 'GEN',
      startTime: '09:00',
      endTime: '18:00',
      isOvernight: false,
      gracePeriodMinutes: 15,
      breakDurationMinutes: 60,
      minWorkMinutesForFullDay: 480,
      minWorkMinutesForHalfDay: 240,
      overtimeThresholdMinutes: 480,
      isDefault: true,
      isActive: true,
    };

    it('should throw RESOURCE_ALREADY_EXISTS if shift code already exists', async () => {
      shiftRepo.findByCode.mockResolvedValue(mockShift);

      await expect(
        service.create(dto, actorId, clientMetadata),
      ).rejects.toThrow(AppError);

      try {
        await service.create(dto, actorId, clientMetadata);
      } catch (e: unknown) {
        if (e instanceof AppError) {
          expect(e.code).toBe(ErrorCode.RESOURCE_ALREADY_EXISTS);
        }
      }
    });

    it('should throw VALIDATION_ERROR if startTime and endTime are identical', async () => {
      await expect(
        service.create(
          { ...dto, startTime: '09:00', endTime: '09:00' },
          actorId,
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_ERROR,
      });
    });

    it('should throw VALIDATION_ERROR if non-overnight shift has startTime >= endTime', async () => {
      await expect(
        service.create(
          { ...dto, startTime: '18:00', endTime: '09:00', isOvernight: false },
          actorId,
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_ERROR,
      });
    });

    it('should throw VALIDATION_ERROR if overnight shift has startTime <= endTime', async () => {
      await expect(
        service.create(
          { ...dto, startTime: '09:00', endTime: '18:00', isOvernight: true },
          actorId,
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_ERROR,
      });
    });

    it('should throw VALIDATION_ERROR if half-day minutes >= full-day minutes', async () => {
      await expect(
        service.create(
          {
            ...dto,
            minWorkMinutesForHalfDay: 480,
            minWorkMinutesForFullDay: 480,
          },
          actorId,
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_ERROR,
      });
    });

    it('should throw VALIDATION_ERROR if overtime threshold < scheduled net work duration', async () => {
      // 09:00 -> 18:00 (540m) - 60m break = 480m net scheduled.
      // full-day required is 420m, but setting overtimeThreshold to 450m (< 480m net) must be rejected
      await expect(
        service.create(
          {
            ...dto,
            startTime: '09:00',
            endTime: '18:00',
            breakDurationMinutes: 60,
            minWorkMinutesForFullDay: 420,
            overtimeThresholdMinutes: 450,
          },
          actorId,
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_ERROR,
      });
    });

    it('should default overtime threshold to scheduled net work duration when omitted', async () => {
      // 09:00 -> 17:00 (480m) - 60m break = 420m net scheduled.
      const customDto = {
        ...dto,
        startTime: '09:00',
        endTime: '17:00',
        breakDurationMinutes: 60,
        minWorkMinutesForFullDay: 420,
        minWorkMinutesForHalfDay: 210,
        overtimeThresholdMinutes: undefined,
      };

      shiftRepo.findByCode.mockResolvedValue(null);
      shiftRepo.create.mockResolvedValue({
        ...mockShift,
        startTime: '09:00',
        endTime: '17:00',
        breakDurationMinutes: 60,
        overtimeThresholdMinutes: 420,
      });

      const result = await service.create(customDto, actorId, clientMetadata);
      expect(result).toBeDefined();
      expect(shiftRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          overtimeThresholdMinutes: 420,
        }),
        expect.anything(),
      );
    });

    it('should throw VALIDATION_ERROR if full-day minutes exceed shift duration', async () => {
      await expect(
        service.create(
          {
            ...dto,
            startTime: '09:00',
            endTime: '13:00', // 4 hours = 240 mins
            minWorkMinutesForFullDay: 480, // 8 hours
          },
          actorId,
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_ERROR,
      });
    });

    it('should throw VALIDATION_ERROR if full-day minutes exceed net work duration after break', async () => {
      // Overnight shift: 22:00 -> 06:00 = 480 mins. Break = 60 mins -> Net work = 420 mins.
      // fullDay = 480 mins > 420 mins -> Must throw VALIDATION_ERROR.
      await expect(
        service.create(
          {
            ...dto,
            startTime: '22:00',
            endTime: '06:00',
            isOvernight: true,
            breakDurationMinutes: 60,
            minWorkMinutesForFullDay: 480,
          },
          actorId,
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_ERROR,
      });
    });

    it('should accept overnight shift full-day minutes when equal to net work duration', async () => {
      // Overnight shift: 22:00 -> 06:00 = 480 mins. Break = 0 mins -> Net work = 480 mins.
      shiftRepo.findByCode.mockResolvedValue(null);
      shiftRepo.create.mockResolvedValue({
        ...mockShift,
        startTime: '22:00',
        endTime: '06:00',
        isOvernight: true,
        breakDurationMinutes: 0,
        minWorkMinutesForFullDay: 480,
      });

      const result = await service.create(
        {
          ...dto,
          startTime: '22:00',
          endTime: '06:00',
          isOvernight: true,
          breakDurationMinutes: 0,
          minWorkMinutesForFullDay: 480,
          minWorkMinutesForHalfDay: 240,
          overtimeThresholdMinutes: 480,
        },
        actorId,
        clientMetadata,
      );

      expect(result).toBeDefined();
    });

    it('should throw VALIDATION_ERROR if break duration equals or exceeds shift duration', async () => {
      await expect(
        service.create(
          {
            ...dto,
            startTime: '09:00',
            endTime: '10:00', // 60 mins
            breakDurationMinutes: 60, // 60 mins break >= 60 mins shift
          },
          actorId,
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_ERROR,
      });
    });

    it('should throw VALIDATION_ERROR if default shift is configured as inactive', async () => {
      await expect(
        service.create(
          {
            ...dto,
            isDefault: true,
            isActive: false,
          },
          actorId,
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_ERROR,
      });
    });

    it('should successfully create shift and clear other default shifts if isDefault is true', async () => {
      shiftRepo.findByCode.mockResolvedValue(null);
      shiftRepo.create.mockResolvedValue(mockShift);

      const result = await service.create(dto, actorId, clientMetadata);

      expect(shiftRepo.clearDefault).toHaveBeenCalled();
      expect(shiftRepo.create).toHaveBeenCalled();
      expect(auditLogsService.createAuditLog).toHaveBeenCalled();
      expect(result.code).toBe('GEN');
    });

    it('should translate concurrent MongoDB E11000 duplicate code errors to RESOURCE_ALREADY_EXISTS', async () => {
      shiftRepo.findByCode.mockResolvedValue(null);
      shiftRepo.create.mockRejectedValue({
        code: 11000,
        message:
          'E11000 duplicate key error collection: shifts index: uq_shifts_code_active',
      });

      await expect(
        service.create(dto, actorId, clientMetadata),
      ).rejects.toMatchObject({
        code: ErrorCode.RESOURCE_ALREADY_EXISTS,
        statusCode: HttpStatus.CONFLICT,
      });
    });
  });

  describe('update', () => {
    it('should throw RESOURCE_NOT_FOUND if shift to update does not exist', async () => {
      shiftRepo.findById.mockResolvedValue(null);

      await expect(
        service.update(shiftId, { name: 'New Name' }, actorId, clientMetadata),
      ).rejects.toMatchObject({
        code: ErrorCode.RESOURCE_NOT_FOUND,
      });
    });

    it('should throw VALIDATION_ERROR if update causes half-day >= full-day', async () => {
      shiftRepo.findById.mockResolvedValue(mockShift);

      await expect(
        service.update(
          shiftId,
          { minWorkMinutesForHalfDay: 500 }, // existing full-day is 480
          actorId,
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_ERROR,
      });
    });

    it('should throw RESOURCE_ALREADY_EXISTS if updated code already exists on another shift', async () => {
      shiftRepo.findById.mockResolvedValue(mockShift);
      shiftRepo.findByCode.mockResolvedValue({
        ...mockShift,
        _id: new Types.ObjectId(),
        code: 'EVENING',
      });

      await expect(
        service.update(shiftId, { code: 'EVENING' }, actorId, clientMetadata),
      ).rejects.toMatchObject({
        code: ErrorCode.RESOURCE_ALREADY_EXISTS,
      });
    });

    it('should successfully update shift and create audit log', async () => {
      shiftRepo.findById.mockResolvedValue(mockShift);
      shiftRepo.findByCode.mockResolvedValue(null);
      shiftRepo.updateById.mockResolvedValue({
        ...mockShift,
        name: 'Updated Shift',
      });

      const result = await service.update(
        shiftId,
        { name: 'Updated Shift' },
        actorId,
        clientMetadata,
      );

      expect(shiftRepo.updateById).toHaveBeenCalled();
      expect(auditLogsService.createAuditLog).toHaveBeenCalled();
      expect(result.name).toBe('Updated Shift');
    });

    it('should throw VALIDATION_ERROR if attempting to unset default shift without replacement', async () => {
      shiftRepo.findById.mockResolvedValue({
        ...mockShift,
        isDefault: true,
      });

      await expect(
        service.update(shiftId, { isDefault: false }, actorId, clientMetadata),
      ).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_ERROR,
      });
    });

    it('should throw VALIDATION_ERROR if replacement default shift is the current shift itself', async () => {
      shiftRepo.findById.mockResolvedValue({
        ...mockShift,
        isDefault: true,
      });

      await expect(
        service.update(
          shiftId,
          {
            isDefault: false,
            replacementDefaultShiftId: shiftId.toString(),
          },
          actorId,
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_ERROR,
      });
    });

    it('should throw VALIDATION_ERROR if replacement default shift is inactive or does not exist', async () => {
      const replacementId = new Types.ObjectId();
      shiftRepo.findById.mockImplementation((id) => {
        if (id.toString() === shiftId.toString()) {
          return Promise.resolve({ ...mockShift, isDefault: true });
        }
        if (id.toString() === replacementId.toString()) {
          return Promise.resolve({
            ...mockShift,
            _id: replacementId,
            isActive: false,
          });
        }
        return Promise.resolve(null);
      });

      await expect(
        service.update(
          shiftId,
          {
            isDefault: false,
            replacementDefaultShiftId: replacementId.toString(),
          },
          actorId,
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_ERROR,
      });
    });

    it('should successfully unset default when a valid replacement default shift is designated', async () => {
      const replacementId = new Types.ObjectId();
      const replacementShift: ShiftLean = {
        ...mockShift,
        _id: replacementId,
        isDefault: false,
        isActive: true,
      };

      shiftRepo.findById.mockImplementation((id) => {
        if (id.toString() === shiftId.toString()) {
          return Promise.resolve({ ...mockShift, isDefault: true });
        }
        if (id.toString() === replacementId.toString()) {
          return Promise.resolve(replacementShift);
        }
        return Promise.resolve(null);
      });
      shiftRepo.findByCode.mockResolvedValue(null);
      shiftRepo.updateById.mockImplementation((id) => {
        if (id.toString() === shiftId.toString()) {
          return Promise.resolve({ ...mockShift, isDefault: false });
        }
        return Promise.resolve({ ...replacementShift, isDefault: true });
      });

      const result = await service.update(
        shiftId,
        {
          isDefault: false,
          replacementDefaultShiftId: replacementId.toString(),
        },
        actorId,
        clientMetadata,
      );

      expect(shiftRepo.clearDefault).toHaveBeenCalledWith(
        replacementId,
        expect.anything(),
      );
      expect(shiftRepo.updateById).toHaveBeenCalledWith(
        replacementId,
        expect.objectContaining({ isDefault: true }),
        expect.anything(),
      );
      expect(result.isDefault).toBe(false);
    });

    it('should throw VALIDATION_ERROR if attempting to deactivate shift with active assigned employees', async () => {
      shiftRepo.findById.mockResolvedValue({
        ...mockShift,
        isDefault: false,
        isActive: true,
      });
      employeeRepo.countByShiftId.mockResolvedValue(2);

      await expect(
        service.update(shiftId, { isActive: false }, actorId, clientMetadata),
      ).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_ERROR,
      });
    });

    it('should allow deactivating a shift when 0 active employees are assigned', async () => {
      shiftRepo.findById.mockResolvedValue({
        ...mockShift,
        isDefault: false,
        isActive: true,
      });
      employeeRepo.countByShiftId.mockResolvedValue(0);
      shiftRepo.updateById.mockResolvedValue({
        ...mockShift,
        isDefault: false,
        isActive: false,
      });

      const result = await service.update(
        shiftId,
        { isActive: false },
        actorId,
        clientMetadata,
      );

      expect(result.isActive).toBe(false);
    });
  });

  describe('list', () => {
    it('should return all non-deleted shifts including inactive ones when no filter is provided', async () => {
      const activeShift = {
        ...mockShift,
        _id: new Types.ObjectId(),
        isActive: true,
      };
      const inactiveShift = {
        ...mockShift,
        _id: new Types.ObjectId(),
        code: 'INACT',
        name: 'Inactive Shift',
        isActive: false,
        deletedAt: null,
      };

      shiftRepo.findAll.mockResolvedValue([activeShift, inactiveShift]);

      const result = await service.list();

      expect(shiftRepo.findAll).toHaveBeenCalledWith(undefined);
      expect(result).toHaveLength(2);
      expect(result.some((s) => s.isActive === false)).toBe(true);
    });

    it('should pass isActive filter to repository when provided', async () => {
      const inactiveShift = {
        ...mockShift,
        _id: new Types.ObjectId(),
        code: 'INACT',
        name: 'Inactive Shift',
        isActive: false,
        deletedAt: null,
      };

      shiftRepo.findAll.mockResolvedValue([inactiveShift]);

      const result = await service.list({ isActive: false });

      expect(shiftRepo.findAll).toHaveBeenCalledWith({ isActive: false });
      expect(result).toHaveLength(1);
      expect(result[0].isActive).toBe(false);
    });
  });

  describe('delete', () => {
    it('should throw RESOURCE_NOT_FOUND if shift does not exist', async () => {
      shiftRepo.findById.mockResolvedValue(null);

      await expect(
        service.delete(shiftId, actorId, clientMetadata),
      ).rejects.toMatchObject({
        code: ErrorCode.RESOURCE_NOT_FOUND,
      });
    });

    it('should throw VALIDATION_ERROR if attempting to delete default shift', async () => {
      shiftRepo.findById.mockResolvedValue({
        ...mockShift,
        isDefault: true,
      });

      await expect(
        service.delete(shiftId, actorId, clientMetadata),
      ).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_ERROR,
      });
    });

    it('should throw VALIDATION_ERROR if attempting to delete shift with active assigned employees', async () => {
      shiftRepo.findById.mockResolvedValue({
        ...mockShift,
        isDefault: false,
      });
      employeeRepo.countByShiftId.mockResolvedValue(3);

      await expect(
        service.delete(shiftId, actorId, clientMetadata),
      ).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_ERROR,
      });
    });

    it('should successfully soft-delete non-default shift and create audit log', async () => {
      shiftRepo.findById.mockResolvedValue({
        ...mockShift,
        isDefault: false,
      });
      shiftRepo.softDelete.mockResolvedValue({
        ...mockShift,
        isDefault: false,
        deletedAt: new Date(),
      });

      await service.delete(shiftId, actorId, clientMetadata);

      expect(shiftRepo.softDelete).toHaveBeenCalled();
      expect(auditLogsService.createAuditLog).toHaveBeenCalled();
    });
  });

  describe('assignShift', () => {
    const employeeId = new Types.ObjectId();

    it('should throw RESOURCE_NOT_FOUND if employee not found', async () => {
      employeeRepo.findById.mockResolvedValue(null);

      await expect(
        service.assignShift(
          { employeeId: employeeId.toString(), shiftId: shiftId.toString() },
          actorId,
          clientMetadata,
        ),
      ).rejects.toThrow(AppError);
    });

    it('should throw RESOURCE_NOT_FOUND if shift not found or inactive', async () => {
      employeeRepo.findById.mockResolvedValue({
        _id: employeeId,
        employmentStatus: EmploymentStatus.ACTIVE,
      } as unknown as EmployeeLean);
      shiftRepo.findById.mockResolvedValue(null);

      await expect(
        service.assignShift(
          { employeeId: employeeId.toString(), shiftId: shiftId.toString() },
          actorId,
          clientMetadata,
        ),
      ).rejects.toThrow(AppError);
    });

    it.each([
      EmploymentStatus.PENDING_APPROVAL,
      EmploymentStatus.RESIGNED,
      EmploymentStatus.TERMINATED,
    ])(
      'should reject assigning shift when employee status is %s',
      async (status) => {
        employeeRepo.findById.mockResolvedValue({
          _id: employeeId,
          employmentStatus: status,
        } as unknown as EmployeeLean);
        shiftRepo.findById.mockResolvedValue(mockShift);

        await expect(
          service.assignShift(
            { employeeId: employeeId.toString(), shiftId: shiftId.toString() },
            actorId,
            clientMetadata,
          ),
        ).rejects.toMatchObject({
          code: ErrorCode.VALIDATION_ERROR,
          statusCode: HttpStatus.BAD_REQUEST,
        });
      },
    );

    it('should successfully update employee shiftId and create audit log', async () => {
      const mockEmp = {
        _id: employeeId,
        employmentStatus: EmploymentStatus.ACTIVE,
      } as unknown as EmployeeLean;
      employeeRepo.findById.mockResolvedValue(mockEmp);
      employeeRepo.updateById.mockResolvedValue(mockEmp);
      shiftRepo.findById.mockResolvedValue(mockShift);

      await service.assignShift(
        { employeeId: employeeId.toString(), shiftId: shiftId.toString() },
        actorId,
        clientMetadata,
      );

      expect(employeeRepo.updateById).toHaveBeenCalledWith(
        employeeId,
        expect.objectContaining({ shiftId }),
        expect.anything(),
      );
      expect(auditLogsService.createAuditLog).toHaveBeenCalled();
    });

    it('should successfully unassign shift when shiftId is null', async () => {
      const mockEmp = {
        _id: employeeId,
        shiftId,
      } as unknown as EmployeeLean;
      employeeRepo.findById.mockResolvedValue(mockEmp);
      employeeRepo.updateById.mockResolvedValue({
        ...mockEmp,
        shiftId: null,
      });

      await service.assignShift(
        { employeeId: employeeId.toString(), shiftId: null },
        actorId,
        clientMetadata,
      );

      expect(employeeRepo.updateById).toHaveBeenCalledWith(
        employeeId,
        expect.objectContaining({ shiftId: null, updatedBy: actorId }),
        expect.anything(),
      );
      expect(auditLogsService.createAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.SHIFT_UNASSIGNED,
          targetId: employeeId,
          details: { previousShiftId: shiftId.toString() },
        }),
        expect.anything(),
      );
    });
  });

  describe('resolveShift', () => {
    it('should prioritize explicit shift ID', async () => {
      const explicitId = new Types.ObjectId();
      const explicitShift = { ...mockShift, _id: explicitId, code: 'NIGHT' };
      shiftRepo.findById.mockResolvedValue(explicitShift);

      const resolved = await service.resolveShift(null, explicitId);
      expect(resolved.code).toBe('NIGHT');
    });

    it('should throw RESOURCE_NOT_FOUND if explicit shift ID is not found', async () => {
      const explicitId = new Types.ObjectId();
      shiftRepo.findById.mockResolvedValue(null);

      await expect(
        service.resolveShift(null, explicitId),
      ).rejects.toMatchObject({
        code: ErrorCode.RESOURCE_NOT_FOUND,
      });
    });

    it('should throw RESOURCE_NOT_FOUND if explicit shift ID is inactive', async () => {
      const explicitId = new Types.ObjectId();
      shiftRepo.findById.mockResolvedValue({
        ...mockShift,
        _id: explicitId,
        isActive: false,
      });

      await expect(
        service.resolveShift(null, explicitId),
      ).rejects.toMatchObject({
        code: ErrorCode.RESOURCE_NOT_FOUND,
      });
    });

    it('should fall back to employee assigned shift ID', async () => {
      const empShiftId = new Types.ObjectId();
      shiftRepo.findById.mockResolvedValue({
        ...mockShift,
        _id: empShiftId,
        code: 'ASSIGNED',
      });

      const resolved = await service.resolveShift(empShiftId, null);
      expect(resolved.code).toBe('ASSIGNED');
    });

    it('should fall back to default shift if employee assigned shift is inactive', async () => {
      const empShiftId = new Types.ObjectId();
      shiftRepo.findById.mockResolvedValue({
        ...mockShift,
        _id: empShiftId,
        isActive: false,
      });
      shiftRepo.findDefault.mockResolvedValue(mockShift);

      const resolved = await service.resolveShift(empShiftId, null);
      expect(resolved.code).toBe('GEN');
    });

    it('should fall back to organization default shift', async () => {
      shiftRepo.findDefault.mockResolvedValue(mockShift);

      const resolved = await service.resolveShift(null, null);
      expect(resolved.code).toBe('GEN');
    });

    it('Step 4: should throw UNPROCESSABLE_ENTITY (422) when all resolution steps fail as a final safety net', async () => {
      shiftRepo.findDefault.mockResolvedValue(null);

      await expect(service.resolveShift(null, null)).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_ERROR,
        statusCode: HttpStatus.UNPROCESSABLE_ENTITY,
      });
    });

    it('should ignore explicitShiftId when context.isAdminOverride is false (employee self-punch)', async () => {
      const explicitId = new Types.ObjectId();
      shiftRepo.findDefault.mockResolvedValue(mockShift);

      const resolved = await service.resolveShift(null, explicitId, {
        isAdminOverride: false,
      });
      expect(resolved.code).toBe('GEN');
      expect(shiftRepo.findById).not.toHaveBeenCalledWith(explicitId);
    });
  });

  describe('service-level RBAC enforcement', () => {
    it('rejects create, update, delete, and assignShift with 403 FORBIDDEN when actor lacks ATTENDANCE_EDIT', async () => {
      authorizationService.hasPermission.mockResolvedValue(false);

      await expect(
        service.create(
          {
            name: 'Night',
            code: 'NGT',
            startTime: '22:00',
            endTime: '06:00',
            isOvernight: true,
          },
          actorId,
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });
      expect(authorizationService.hasPermission).toHaveBeenCalledWith(
        actorId,
        PermissionKeys.ATTENDANCE_EDIT,
      );
      expect(shiftRepo.create).not.toHaveBeenCalled();

      await expect(
        service.update(shiftId, { isActive: false }, actorId, clientMetadata),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });
      expect(shiftRepo.updateById).not.toHaveBeenCalled();

      await expect(
        service.delete(shiftId, actorId, clientMetadata),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });
      expect(shiftRepo.softDelete).not.toHaveBeenCalled();

      await expect(
        service.assignShift(
          {
            employeeId: new Types.ObjectId().toString(),
            shiftId: shiftId.toString(),
          },
          actorId,
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });
      expect(employeeRepo.updateById).not.toHaveBeenCalled();
    });

    it('rejects list and getById with 403 FORBIDDEN when actor lacks both ATTENDANCE_VIEW and ATTENDANCE_EDIT', async () => {
      authorizationService.hasPermission.mockResolvedValue(false);

      await expect(service.list(undefined, actorId)).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });
      expect(authorizationService.hasPermission).toHaveBeenCalledWith(
        actorId,
        PermissionKeys.ATTENDANCE_VIEW,
      );
      expect(authorizationService.hasPermission).toHaveBeenCalledWith(
        actorId,
        PermissionKeys.ATTENDANCE_EDIT,
      );
      expect(shiftRepo.findAll).not.toHaveBeenCalled();

      await expect(service.getById(shiftId, actorId)).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });
      expect(shiftRepo.findById).not.toHaveBeenCalled();
    });

    it('allows list and getById when actor holds ATTENDANCE_EDIT without ATTENDANCE_VIEW', async () => {
      authorizationService.hasPermission.mockImplementation((_userId, key) =>
        Promise.resolve(key === PermissionKeys.ATTENDANCE_EDIT),
      );
      shiftRepo.findAll.mockResolvedValue([mockShift]);
      shiftRepo.findById.mockResolvedValue(mockShift);

      const listRes = await service.list(undefined, actorId);
      const getRes = await service.getById(shiftId, actorId);

      expect(listRes).toHaveLength(1);
      expect(getRes.id).toBe(shiftId.toString());
    });
  });

  describe('concurrency safety and transactional lock checks', () => {
    it('locks active shift inside transaction during assignShift and rejects concurrent deactivation', async () => {
      authorizationService.hasPermission.mockResolvedValue(true);
      const targetEmpId = new Types.ObjectId();
      const targetShiftId = new Types.ObjectId();
      const mockEmp = {
        _id: targetEmpId,
        employeeCode: 'EMP-99',
        employmentStatus: EmploymentStatus.ACTIVE,
        shiftId: null,
      } as unknown as EmployeeLean;

      employeeRepo.findById.mockResolvedValue(mockEmp);
      const repoWithLock = shiftRepo as unknown as {
        lockActiveById?: jest.Mock;
      };
      repoWithLock.lockActiveById = jest.fn().mockResolvedValue(null);
      try {
        await expect(
          service.assignShift(
            {
              employeeId: targetEmpId.toString(),
              shiftId: targetShiftId.toString(),
            },
            actorId,
            clientMetadata,
          ),
        ).rejects.toMatchObject({
          code: ErrorCode.RESOURCE_NOT_FOUND,
          statusCode: HttpStatus.NOT_FOUND,
        });

        expect(employeeRepo.findById).toHaveBeenCalledWith(
          targetEmpId,
          mockSession,
        );
        expect(repoWithLock.lockActiveById).toHaveBeenCalledWith(
          targetShiftId,
          mockSession,
        );
        expect(employeeRepo.updateById).not.toHaveBeenCalled();
      } finally {
        delete repoWithLock.lockActiveById;
      }
    });

    it('checks active employee assignment count inside transaction before deactivating or deleting a shift', async () => {
      authorizationService.hasPermission.mockResolvedValue(true);
      const nonDefaultShift: ShiftLean = {
        ...mockShift,
        _id: new Types.ObjectId(),
        code: 'EVE',
        isDefault: false,
        isActive: true,
      };
      shiftRepo.findById.mockResolvedValue(nonDefaultShift);
      // Pre-tx check sees 0; inside transaction concurrent assignment raises count to 2
      employeeRepo.countByShiftId
        .mockResolvedValueOnce(0)
        .mockResolvedValueOnce(2);

      await expect(
        service.update(
          nonDefaultShift._id,
          { isActive: false },
          actorId,
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_ERROR,
        statusCode: HttpStatus.BAD_REQUEST,
      });
      expect(employeeRepo.countByShiftId).toHaveBeenCalledWith(
        nonDefaultShift._id,
        mockSession,
      );

      employeeRepo.countByShiftId.mockClear();
      employeeRepo.countByShiftId
        .mockResolvedValueOnce(0)
        .mockResolvedValueOnce(2);
      await expect(
        service.delete(nonDefaultShift._id, actorId, clientMetadata),
      ).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_ERROR,
        statusCode: HttpStatus.BAD_REQUEST,
      });
      expect(employeeRepo.countByShiftId).toHaveBeenCalledWith(
        nonDefaultShift._id,
        mockSession,
      );
    });
  });
});
