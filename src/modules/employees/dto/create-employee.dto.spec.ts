import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { Types } from 'mongoose';
import { CreateEmployeeDto } from './create-employee.dto';
import { UpdateEmployeeDto } from './update-employee.dto';
import { LookupEmployeesQueryDto } from './lookup-employees-query.dto';
import {
  EmploymentStatus,
  EmploymentType,
} from '../constants/employee.constant';

describe('CreateEmployeeDto Validation', () => {
  const validMongoId = new Types.ObjectId().toString();

  const getValidPayload = () => ({
    employeeCode: 'EMP-001',
    firstName: 'John',
    lastName: 'Doe',
    workEmail: 'john.doe@company.com',
    dateOfJoining: '2026-03-01',
    departmentId: validMongoId,
    designationId: validMongoId,
    branchId: validMongoId,
    employmentType: EmploymentType.FULL_TIME,
  });

  const validatorOptions = {
    whitelist: true,
    forbidNonWhitelisted: true,
  };

  it('should validate successfully with minimal valid HR payload', async () => {
    const dto = plainToInstance(CreateEmployeeDto, getValidPayload());
    const errors = await validate(dto, validatorOptions);
    expect(errors).toHaveLength(0);
  });

  it('should validate successfully with optional teamId and reportingManagerId', async () => {
    const dto = plainToInstance(CreateEmployeeDto, {
      ...getValidPayload(),
      teamId: validMongoId,
      reportingManagerId: validMongoId,
    });
    const errors = await validate(dto, validatorOptions);
    expect(errors).toHaveLength(0);
  });

  it('should fail validation when required fields are missing', async () => {
    const dto = plainToInstance(CreateEmployeeDto, {});
    const errors = await validate(dto, validatorOptions);
    expect(errors.length).toBeGreaterThan(0);

    const errorFields = errors.map((e) => e.property);
    expect(errorFields).toContain('employeeCode');
    expect(errorFields).toContain('firstName');
    expect(errorFields).toContain('lastName');
    expect(errorFields).toContain('workEmail');
    expect(errorFields).toContain('dateOfJoining');
    expect(errorFields).toContain('departmentId');
    expect(errorFields).toContain('designationId');
    expect(errorFields).toContain('branchId');
    expect(errorFields).toContain('employmentType');
  });

  it('should fail validation when workEmail is invalid', async () => {
    const dto = plainToInstance(CreateEmployeeDto, {
      ...getValidPayload(),
      workEmail: 'not-an-email',
    });
    const errors = await validate(dto, validatorOptions);
    const emailError = errors.find((e) => e.property === 'workEmail');
    expect(emailError).toBeDefined();
    expect(emailError?.constraints).toHaveProperty('isEmail');
  });

  it('should fail validation when departmentId is not a valid MongoId', async () => {
    const dto = plainToInstance(CreateEmployeeDto, {
      ...getValidPayload(),
      departmentId: 'invalid-id',
    });
    const errors = await validate(dto, validatorOptions);
    const deptError = errors.find((e) => e.property === 'departmentId');
    expect(deptError).toBeDefined();
    expect(deptError?.constraints).toHaveProperty('isMongoId');
  });

  describe('Mandatory manual employeeCode validation and normalization', () => {
    it('rejects missing, null, empty, or whitespace-only employeeCode', async () => {
      for (const raw of [undefined, null, '', '   ']) {
        const payload = {
          ...getValidPayload(),
          ...(raw === undefined ? {} : { employeeCode: raw }),
        };
        if (raw === undefined) {
          delete (payload as { employeeCode?: unknown }).employeeCode;
        }
        const dto = plainToInstance(CreateEmployeeDto, payload);
        const errors = await validate(dto, validatorOptions);
        expect(errors.some((e) => e.property === 'employeeCode')).toBe(true);
      }
    });

    it('trims and uppercases valid custom employeeCode across approved company formats', async () => {
      const validExamples: Array<[string, string]> = [
        ['  web/2026/06  ', 'WEB/2026/06'],
        ['web/2026/056', 'WEB/2026/056'],
        ['sms-001', 'SMS-001'],
        ['emp001', 'EMP001'],
        ['noida_hr_001', 'NOIDA_HR_001'],
        ['staff.001', 'STAFF.001'],
      ];
      for (const [inputCode, expectedCode] of validExamples) {
        const dto = plainToInstance(CreateEmployeeDto, {
          ...getValidPayload(),
          employeeCode: inputCode,
        });
        const errors = await validate(dto, validatorOptions);
        expect(errors).toHaveLength(0);
        expect(dto.employeeCode).toBe(expectedCode);
      }
    });

    it('rejects employeeCode with internal whitespace, control chars, invalid chars, leading/trailing separators, non-string, or >30 chars', async () => {
      const invalidCodes: unknown[] = [
        'EMP 001',
        'EMP\t001',
        'EMP\x001',
        'EMP@001',
        '-EMP001',
        '/WEB/01',
        'WEB/01/',
        'A'.repeat(31),
        12345,
      ];
      for (const badCode of invalidCodes) {
        const dto = plainToInstance(CreateEmployeeDto, {
          ...getValidPayload(),
          employeeCode: badCode,
        });
        const errors = await validate(dto, validatorOptions);
        expect(errors.some((e) => e.property === 'employeeCode')).toBe(true);
      }
    });

    it('rejects employeeCode on UpdateEmployeeDto so employeeCode cannot be changed on edit', async () => {
      const dto = plainToInstance(UpdateEmployeeDto, {
        firstName: 'Updated',
        employeeCode: 'NEW-CODE-01',
      });
      const errors = await validate(dto, validatorOptions);
      const codeError = errors.find((e) => e.property === 'employeeCode');
      expect(codeError).toBeDefined();
      expect(codeError?.constraints?.whitelistValidation).toBe(
        'property employeeCode should not exist',
      );
    });
  });

  describe('Reject employee-owned fields on CreateEmployeeDto (whitelist/forbidNonWhitelisted)', () => {
    const forbiddenFields: Array<{ field: string; value: unknown }> = [
      { field: 'employmentStatus', value: 'active' },
      { field: 'phoneNumber', value: '+1234567890' },
      { field: 'dateOfBirth', value: '1990-01-01' },
      { field: 'gender', value: 'male' },
      { field: 'address', value: '123 Test Street' },
      {
        field: 'bankDetails',
        value: {
          bankName: 'Test Bank',
          accountNumber: '1234567890',
          ifscCode: 'TEST0001234',
        },
      },
      {
        field: 'emergencyContact',
        value: {
          name: 'Jane Doe',
          relationship: 'Spouse',
          phoneNumber: '+1234567890',
        },
      },
      { field: 'skills', value: ['NodeJS', 'TypeScript'] },
      { field: 'certifications', value: ['AWS Certified'] },
      { field: 'personalDocuments', value: ['doc1.pdf'] },
    ];

    forbiddenFields.forEach(({ field, value }) => {
      it(`should reject submission containing employee-owned field "${field}"`, async () => {
        const payload = {
          ...getValidPayload(),
          [field]: value,
        };

        const dto = plainToInstance(CreateEmployeeDto, payload);
        const errors = await validate(dto, validatorOptions);

        expect(errors.length).toBeGreaterThan(0);
        const rejectedError = errors.find((e) => e.property === field);
        expect(rejectedError).toBeDefined();
        expect(rejectedError?.constraints?.whitelistValidation).toBe(
          `property ${field} should not exist`,
        );
      });
    });
  });
});

describe('UpdateEmployeeDto Optional Relationship Validation', () => {
  const validMongoId = new Types.ObjectId().toString();
  const validatorOptions = {
    whitelist: true,
    forbidNonWhitelisted: true,
  };

  it('allows omitting optional teamId and reportingManagerId', async () => {
    const dto = plainToInstance(UpdateEmployeeDto, { firstName: 'Updated' });
    const errors = await validate(dto, validatorOptions);
    expect(errors).toHaveLength(0);
  });

  it('allows optional boolean isRemoteAllowed on CreateEmployeeDto and UpdateEmployeeDto and rejects non-boolean values', async () => {
    const createValid = plainToInstance(CreateEmployeeDto, {
      employeeCode: 'EMP-001',
      firstName: 'John',
      lastName: 'Doe',
      workEmail: 'john.doe@company.com',
      dateOfJoining: '2026-03-01',
      departmentId: validMongoId,
      designationId: validMongoId,
      branchId: validMongoId,
      employmentType: EmploymentType.FULL_TIME,
      isRemoteAllowed: true,
    });
    expect(await validate(createValid, validatorOptions)).toHaveLength(0);

    const updateValid = plainToInstance(UpdateEmployeeDto, {
      isRemoteAllowed: false,
    });
    expect(await validate(updateValid, validatorOptions)).toHaveLength(0);

    const invalidType = plainToInstance(UpdateEmployeeDto, {
      isRemoteAllowed: 'true',
    });
    const errors = await validate(invalidType, validatorOptions);
    expect(errors.some((e) => e.property === 'isRemoteAllowed')).toBe(true);
  });

  it('allows setting valid MongoIds for teamId and reportingManagerId', async () => {
    const dto = plainToInstance(UpdateEmployeeDto, {
      teamId: validMongoId,
      reportingManagerId: validMongoId,
    });
    const errors = await validate(dto, validatorOptions);
    expect(errors).toHaveLength(0);
  });

  it('allows explicitly clearing teamId and reportingManagerId using null', async () => {
    const dto = plainToInstance(UpdateEmployeeDto, {
      teamId: null,
      reportingManagerId: null,
    });
    const errors = await validate(dto, validatorOptions);
    expect(errors).toHaveLength(0);
    expect(dto.teamId).toBeNull();
    expect(dto.reportingManagerId).toBeNull();
  });

  it('rejects empty strings or invalid IDs for teamId and reportingManagerId', async () => {
    const dto = plainToInstance(UpdateEmployeeDto, {
      teamId: '',
      reportingManagerId: 'not-an-object-id',
    });
    const errors = await validate(dto, validatorOptions);
    const props = errors.map((e) => e.property);
    expect(props).toContain('teamId');
    expect(props).toContain('reportingManagerId');
  });

  it('accepts full frontend Edit Employee payload without employeeCode and rejects employeeCode in update payload', async () => {
    const editDto = plainToInstance(UpdateEmployeeDto, {
      firstName: 'Disha',
      lastName: 'Tiwari Updated',
      workEmail: 'Disha.Updated@Company.com',
      dateOfJoining: '2026-04-15',
      departmentId: validMongoId,
      designationId: validMongoId,
      branchId: validMongoId,
      teamId: validMongoId,
      reportingManagerId: validMongoId,
      employmentType: EmploymentType.FULL_TIME,
      isRemoteAllowed: true,
    });
    const editErrors = await validate(editDto, validatorOptions);
    expect(editErrors).toHaveLength(0);
    expect(editDto.workEmail).toBe('Disha.Updated@Company.com');

    const withCodeDto = plainToInstance(UpdateEmployeeDto, {
      firstName: 'Disha',
      employeeCode: 'SMS/2026/08',
    });
    const withCodeErrors = await validate(withCodeDto, validatorOptions);
    expect(withCodeErrors.some((e) => e.property === 'employeeCode')).toBe(
      true,
    );
  });
});

describe('LookupEmployeesQueryDto Validation', () => {
  const validMongoId = new Types.ObjectId().toString();
  const validatorOptions = {
    whitelist: true,
    forbidNonWhitelisted: true,
  };

  it('uses lightweight defaults and transforms comma-separated employmentStatuses & unlinkedOnly', async () => {
    const dto = plainToInstance(LookupEmployeesQueryDto, {
      search: 'aarav',
      employmentStatuses: 'active, probation, active ,notice_period',
      excludeEmployeeId: validMongoId,
      departmentId: validMongoId,
      unlinkedOnly: 'true',
      page: '2',
      limit: '30',
    });

    const errors = await validate(dto, validatorOptions);
    expect(errors).toHaveLength(0);
    expect(dto.employmentStatuses).toEqual([
      EmploymentStatus.ACTIVE,
      EmploymentStatus.PROBATION,
      EmploymentStatus.NOTICE_PERIOD,
    ]);
    expect(dto.unlinkedOnly).toBe(true);
    expect(dto.page).toBe(2);
    expect(dto.limit).toBe(30);
  });

  it('accepts repeated array employmentStatuses and defaults limit to 25', async () => {
    const dto = plainToInstance(LookupEmployeesQueryDto, {
      employmentStatuses: [EmploymentStatus.ACTIVE, EmploymentStatus.PROBATION],
    });
    const errors = await validate(dto, validatorOptions);
    expect(errors).toHaveLength(0);
    expect(dto.limit).toBe(25);
    expect(dto.employmentStatuses).toEqual([
      EmploymentStatus.ACTIVE,
      EmploymentStatus.PROBATION,
    ]);
  });

  it('rejects invalid employmentStatuses, invalid excludeEmployeeId, and limit above 100', async () => {
    const dto = plainToInstance(LookupEmployeesQueryDto, {
      employmentStatuses: 'active,bogus_status',
      excludeEmployeeId: 'bad-id',
      limit: 500,
    });
    const errors = await validate(dto, validatorOptions);
    const props = errors.map((e) => e.property);
    expect(props).toContain('employmentStatuses');
    expect(props).toContain('excludeEmployeeId');
    expect(props).toContain('limit');
  });
});
