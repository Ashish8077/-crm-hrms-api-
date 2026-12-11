/* eslint-disable @typescript-eslint/no-unsafe-assignment */
/* eslint-disable @typescript-eslint/no-unsafe-member-access */
import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { HolidayRepository } from './holiday.repository';
import { Holiday } from '../schemas/holiday.schema';

describe('HolidayRepository - findApplicableHolidays', () => {
  let repository: HolidayRepository;
  let mockHolidayModel: any;

  const branchId = new Types.ObjectId();

  beforeEach(async () => {
    mockHolidayModel = {
      syncIndexes: jest.fn().mockResolvedValue(undefined),
      find: jest.fn().mockReturnValue({
        sort: jest.fn().mockReturnThis(),
        session: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([]),
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        HolidayRepository,
        {
          provide: getModelToken(Holiday.name),
          useValue: mockHolidayModel,
        },
      ],
    }).compile();

    repository = module.get(HolidayRepository);
  });

  it('should query both org-wide (null) and branch-specific active non-deleted holidays when branchId is set', async () => {
    await repository.findApplicableHolidays(
      '2026-08-15',
      '2026-08-15',
      branchId,
    );

    expect(mockHolidayModel.find).toHaveBeenCalledWith({
      date: { $gte: '2026-08-15', $lte: '2026-08-15' },
      branchId: { $in: [null, branchId] },
      isActive: true,
      deletedAt: null,
    });
  });

  it('should query organization-wide (branchId: null) active non-deleted holidays when employee has no branch', async () => {
    await repository.findApplicableHolidays('2026-08-15', '2026-08-15', null);

    expect(mockHolidayModel.find).toHaveBeenCalledWith({
      date: { $gte: '2026-08-15', $lte: '2026-08-15' },
      branchId: null,
      isActive: true,
      deletedAt: null,
    });
  });
});
