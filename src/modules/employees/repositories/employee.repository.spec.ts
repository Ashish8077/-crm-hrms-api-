/* eslint-disable @typescript-eslint/unbound-method */
import { Model, Types, ClientSession } from 'mongoose';
import { EmployeeRepository, EmployeeLean } from './employee.repository';
import { Employee } from '../schemas/employee.schema';
import {
  ActiveEmploymentStatuses,
  EmploymentStatus,
} from '../constants/employee.constant';
import { OnboardingStatus } from '../constants/onboarding.constant';

describe('EmployeeRepository - updateOnboardingStatusIfEligible', () => {
  let repository: EmployeeRepository;
  let mockEmployeeModel: jest.Mocked<Model<Employee>>;

  beforeEach(() => {
    mockEmployeeModel = {
      findOneAndUpdate: jest.fn(),
      find: jest.fn(),
    } as unknown as jest.Mocked<Model<Employee>>;

    repository = new EmployeeRepository(mockEmployeeModel);
  });

  it('builds conditional query filtering out offboarded employees and users with linked accounts', async () => {
    const employeeId = new Types.ObjectId();
    const updatedBy = new Types.ObjectId();
    const mockSession = {} as ClientSession;

    const mockUpdatedDoc: Partial<EmployeeLean> = {
      _id: employeeId,
      onboardingStatus: OnboardingStatus.INVITED,
    };

    const mockQuery = {
      session: jest.fn().mockReturnThis(),
      lean: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue(mockUpdatedDoc),
    };

    (mockEmployeeModel.findOneAndUpdate as jest.Mock).mockReturnValue(
      mockQuery,
    );

    const result = await repository.updateOnboardingStatusIfEligible(
      employeeId,
      OnboardingStatus.INVITED,
      updatedBy,
      mockSession,
    );

    expect(result).toEqual(mockUpdatedDoc);

    expect(mockEmployeeModel.findOneAndUpdate).toHaveBeenCalledWith(
      {
        _id: employeeId,
        deletedAt: null,
        $or: [{ userId: null }, { userId: { $exists: false } }],
        employmentStatus: {
          $nin: [EmploymentStatus.RESIGNED, EmploymentStatus.TERMINATED],
        },
        onboardingStatus: {
          $in: [OnboardingStatus.PENDING_INVITE, OnboardingStatus.INVITED],
        },
      },
      {
        $set: {
          onboardingStatus: OnboardingStatus.INVITED,
          updatedBy,
        },
      },
      { new: true },
    );

    expect(mockQuery.session).toHaveBeenCalledWith(mockSession);
    expect(mockQuery.lean).toHaveBeenCalled();
    expect(mockQuery.exec).toHaveBeenCalled();
  });

  it('returns null when the conditional filter fails to match (e.g. concurrent modification)', async () => {
    const employeeId = new Types.ObjectId();
    const updatedBy = new Types.ObjectId();

    const mockQuery = {
      session: jest.fn().mockReturnThis(),
      lean: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue(null),
    };

    (mockEmployeeModel.findOneAndUpdate as jest.Mock).mockReturnValue(
      mockQuery,
    );

    const result = await repository.updateOnboardingStatusIfEligible(
      employeeId,
      OnboardingStatus.INVITED,
      updatedBy,
    );

    expect(result).toBeNull();
    expect(mockQuery.lean).toHaveBeenCalled();
    expect(mockQuery.exec).toHaveBeenCalled();
  });

  describe('linkUserAndActivateAccount', () => {
    it('atomically sets userId, onboardingStatus to IN_PROGRESS, and accountActivated to true', async () => {
      const employeeId = new Types.ObjectId();
      const userId = new Types.ObjectId();
      const mockSession = {} as ClientSession;

      const mockUpdatedDoc: Partial<EmployeeLean> = {
        _id: employeeId,
        userId,
        onboardingStatus: OnboardingStatus.IN_PROGRESS,
      };

      const mockQuery = {
        session: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue(mockUpdatedDoc),
      };

      (mockEmployeeModel.findOneAndUpdate as jest.Mock).mockReturnValue(
        mockQuery,
      );

      const result = await repository.linkUserAndActivateAccount(
        employeeId,
        userId,
        mockSession,
      );

      expect(result).toEqual(mockUpdatedDoc);
      expect(mockEmployeeModel.findOneAndUpdate).toHaveBeenCalledWith(
        {
          _id: employeeId,
          deletedAt: null,
          $or: [{ userId: null }, { userId: { $exists: false } }],
          employmentStatus: {
            $nin: [EmploymentStatus.RESIGNED, EmploymentStatus.TERMINATED],
          },
        },
        {
          $set: {
            userId,
            onboardingStatus: OnboardingStatus.IN_PROGRESS,
            'onboardingChecklist.accountActivated': true,
            updatedBy: userId,
          },
        },
        { new: true, runValidators: true },
      );
      expect(mockQuery.session).toHaveBeenCalledWith(mockSession);
      expect(mockQuery.lean).toHaveBeenCalled();
    });

    it('returns null if preconditions fail (e.g. employee already linked or offboarded)', async () => {
      const employeeId = new Types.ObjectId();
      const userId = new Types.ObjectId();

      const mockQuery = {
        session: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue(null),
      };

      (mockEmployeeModel.findOneAndUpdate as jest.Mock).mockReturnValue(
        mockQuery,
      );

      const result = await repository.linkUserAndActivateAccount(
        employeeId,
        userId,
      );

      expect(result).toBeNull();
    });
  });

  describe('findEligibleForFinalization', () => {
    it('restricts query to ActiveEmploymentStatuses when minDate is omitted (daily scheduler run)', async () => {
      const mockEmployees: Partial<EmployeeLean>[] = [
        {
          _id: new Types.ObjectId(),
          employmentStatus: EmploymentStatus.ACTIVE,
        },
      ];
      const mockQuery = {
        session: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue(mockEmployees),
      };
      (mockEmployeeModel.find as jest.Mock).mockReturnValue(mockQuery);

      const branchId = new Types.ObjectId();
      const result = await repository.findEligibleForFinalization(branchId);

      expect(result).toEqual(mockEmployees);
      expect(mockEmployeeModel.find).toHaveBeenCalledWith({
        deletedAt: null,
        branchId,
        employmentStatus: {
          $in: ActiveEmploymentStatuses,
        },
      });
      expect(mockQuery.lean).toHaveBeenCalled();
      expect(mockQuery.exec).toHaveBeenCalled();
    });

    it('preserves historical query with $or conditions when minDate is provided', async () => {
      const minDate = new Date('2026-10-01T00:00:00.000Z');
      const mockQuery = {
        session: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([]),
      };
      (mockEmployeeModel.find as jest.Mock).mockReturnValue(mockQuery);

      await repository.findEligibleForFinalization(undefined, minDate);

      expect(mockEmployeeModel.find).toHaveBeenCalledWith({
        deletedAt: null,
        $or: [
          {
            employmentStatus: {
              $in: ActiveEmploymentStatuses,
            },
          },
          { lastWorkingDate: { $gte: minDate } },
          { terminationDate: { $gte: minDate } },
          { resignationDate: { $gte: minDate } },
        ],
      });
    });

    it('passes session to mongoose query when session is provided', async () => {
      const mockSession = {} as ClientSession;
      const mockQuery = {
        session: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([]),
      };
      (mockEmployeeModel.find as jest.Mock).mockReturnValue(mockQuery);

      await repository.findEligibleForFinalization(
        undefined,
        undefined,
        mockSession,
      );

      expect(mockQuery.session).toHaveBeenCalledWith(mockSession);
    });
  });
});
