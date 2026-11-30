import { EmployeeSchema } from './employee.schema';
import { OnboardingStatus } from '../constants/onboarding.constant';

describe('EmployeeSchema - Onboarding & Lifecycle Schema Extensions', () => {
  describe('Onboarding Status Field Definition', () => {
    it('defines onboardingStatus with default PENDING_INVITE and strict enum validation', () => {
      const path = EmployeeSchema.path('onboardingStatus');
      expect(path).toBeDefined();
      expect(path.instance).toBe('String');
      expect(path.options.default).toBe(OnboardingStatus.PENDING_INVITE);
      expect(path.options.enum).toEqual(Object.values(OnboardingStatus));
    });
  });

  describe('Onboarding Checklist Subdocument Definition', () => {
    it('defines accountActivated boolean defaulting to false', () => {
      const path = EmployeeSchema.path('onboardingChecklist.accountActivated');
      expect(path).toBeDefined();
      expect(path.instance).toBe('Boolean');
      expect(path.options.default).toBe(false);
    });

    it('defines profileCompleted boolean defaulting to false', () => {
      const path = EmployeeSchema.path('onboardingChecklist.profileCompleted');
      expect(path).toBeDefined();
      expect(path.instance).toBe('Boolean');
      expect(path.options.default).toBe(false);
    });

    it('defines bankDetailsSubmitted boolean defaulting to false', () => {
      const path = EmployeeSchema.path(
        'onboardingChecklist.bankDetailsSubmitted',
      );
      expect(path).toBeDefined();
      expect(path.instance).toBe('Boolean');
      expect(path.options.default).toBe(false);
    });

    it('defines documentsSubmitted boolean defaulting to false', () => {
      const path = EmployeeSchema.path(
        'onboardingChecklist.documentsSubmitted',
      );
      expect(path).toBeDefined();
      expect(path.instance).toBe('Boolean');
      expect(path.options.default).toBe(false);
    });

    it('defines verifiedAt Date defaulting to null', () => {
      const path = EmployeeSchema.path('onboardingChecklist.verifiedAt');
      expect(path).toBeDefined();
      expect(path.instance).toBe('Date');
      expect(path.options.default).toBeNull();
    });

    it('defines verifiedBy ObjectId ref User defaulting to null', () => {
      const path = EmployeeSchema.path('onboardingChecklist.verifiedBy');
      expect(path).toBeDefined();
      expect(path.instance).toBe('ObjectId');
      expect(path.options.ref).toBe('User');
      expect(path.options.default).toBeNull();
    });

    it('defines remarks String defaulting to null and trimmed', () => {
      const path = EmployeeSchema.path('onboardingChecklist.remarks');
      expect(path).toBeDefined();
      expect(path.instance).toBe('String');
      expect(path.options.default).toBeNull();
      expect(path.options.trim).toBe(true);
    });
  });

  describe('Exit Dates Retention (Offboarding Readiness)', () => {
    it('retains lastWorkingDate Date defaulting to null', () => {
      const path = EmployeeSchema.path('lastWorkingDate');
      expect(path).toBeDefined();
      expect(path.instance).toBe('Date');
      expect(path.options.default).toBeNull();
    });

    it('retains terminationDate Date defaulting to null', () => {
      const path = EmployeeSchema.path('terminationDate');
      expect(path).toBeDefined();
      expect(path.instance).toBe('Date');
      expect(path.options.default).toBeNull();
    });
  });

  describe('MongoDB Index Definitions & Compatibility', () => {
    const indexes = EmployeeSchema.indexes();

    it('defines index on (onboardingStatus, deletedAt) for HR onboarding queue queries', () => {
      const onboardingIndex = indexes.find(
        (idx) =>
          (idx[0] as Record<string, unknown>).onboardingStatus === 1 &&
          (idx[0] as Record<string, unknown>).deletedAt === 1,
      );
      expect(onboardingIndex).toBeDefined();
      const [fields, options] = onboardingIndex!;
      expect(fields).toEqual({ onboardingStatus: 1, deletedAt: 1 });
      expect(options).toMatchObject({
        name: 'ix_employees_onboarding_status_deleted',
      });
    });

    it('preserves existing unique index on employeeCode (uq_employees_code)', () => {
      const codeIndex = indexes.find(
        (idx) => (idx[0] as Record<string, unknown>).employeeCode === 1,
      );
      expect(codeIndex).toBeDefined();
      expect(codeIndex![1]).toMatchObject({
        unique: true,
        name: 'uq_employees_code',
      });
    });

    it('preserves existing partial unique index on workEmail (uq_employees_work_email_active)', () => {
      const emailIndex = indexes.find(
        (idx) => (idx[0] as Record<string, unknown>).workEmail === 1,
      );
      expect(emailIndex).toBeDefined();
      expect(emailIndex![1]).toMatchObject({
        unique: true,
        partialFilterExpression: { deletedAt: null },
        name: 'uq_employees_work_email_active',
      });
    });

    it('preserves existing partial unique index on userId (uq_employees_user_active)', () => {
      const userIndex = indexes.find(
        (idx) => (idx[0] as Record<string, unknown>).userId === 1,
      );
      expect(userIndex).toBeDefined();
      expect(userIndex![1]).toMatchObject({
        unique: true,
        partialFilterExpression: {
          userId: { $type: 'objectId' },
          deletedAt: null,
        },
        name: 'uq_employees_user_active',
      });
    });
  });
});
