import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { UploadOnboardingDocumentDto } from './upload-onboarding-document.dto';
import { EmployeeDocumentCategory } from '../constants/employee-document.constant';

describe('UploadOnboardingDocumentDto', () => {
  it.each([
    EmployeeDocumentCategory.ID_PROOF,
    EmployeeDocumentCategory.RESUME,
    EmployeeDocumentCategory.ADDRESS_PROOF,
    EmployeeDocumentCategory.EDUCATION_CERTIFICATE,
    EmployeeDocumentCategory.EXPERIENCE_LETTER,
  ])(
    'passes validation for allowed onboarding category: %s',
    async (category) => {
      const dto = plainToInstance(UploadOnboardingDocumentDto, { category });
      const errors = await validate(dto);
      expect(errors.length).toBe(0);
    },
  );

  it.each([
    EmployeeDocumentCategory.OFFER_LETTER,
    EmployeeDocumentCategory.CONTRACT,
    EmployeeDocumentCategory.SALARY_SLIP,
    EmployeeDocumentCategory.TAX_DOCUMENT,
    EmployeeDocumentCategory.OTHER,
  ])(
    'fails validation for administrative / HR-only category: %s',
    async (category) => {
      const dto = plainToInstance(UploadOnboardingDocumentDto, { category });
      const errors = await validate(dto);
      expect(errors.length).toBeGreaterThan(0);
      expect(errors[0].property).toBe('category');
    },
  );

  it('fails validation when category is empty or invalid string', async () => {
    const emptyDto = plainToInstance(UploadOnboardingDocumentDto, {});
    const emptyErrors = await validate(emptyDto);
    expect(emptyErrors.length).toBeGreaterThan(0);
    expect(emptyErrors[0].property).toBe('category');

    const invalidDto = plainToInstance(UploadOnboardingDocumentDto, {
      category: 'INVALID_CATEGORY',
    });
    const invalidErrors = await validate(invalidDto);
    expect(invalidErrors.length).toBeGreaterThan(0);
    expect(invalidErrors[0].property).toBe('category');
  });
});
