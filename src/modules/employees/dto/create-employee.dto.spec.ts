import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { Types } from 'mongoose';
import { CreateEmployeeDto } from './create-employee.dto';
import { EmploymentType } from '../constants/employee.constant';

describe('CreateEmployeeDto Validation', () => {
  const validMongoId = new Types.ObjectId().toString();

  const getValidPayload = () => ({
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
