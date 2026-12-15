import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { QuotationRepository } from '../repositories/quotation.repository';
import { Quotation } from '../schemas/quotation.schema';
import type { DataScope } from '../../dashboard/types/data-scope.types';

describe('QuotationRepository DataScope Filtering', () => {
  let repo: QuotationRepository;

  const repA = new Types.ObjectId();
  const repB = new Types.ObjectId();
  const companyB = new Types.ObjectId();

  const mockExec = jest.fn().mockResolvedValue([]);
  const mockChain = {
    sort: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    populate: jest.fn().mockReturnThis(),
    lean: jest.fn().mockReturnValue({ exec: mockExec }),
  };

  const mockModel = {
    find: jest.fn().mockReturnValue(mockChain),
    countDocuments: jest.fn().mockResolvedValue(0),
    aggregate: jest.fn().mockResolvedValue([]),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        QuotationRepository,
        {
          provide: getModelToken(Quotation.name),
          useValue: mockModel,
        },
      ],
    }).compile();

    repo = module.get<QuotationRepository>(QuotationRepository);
  });

  it('intersects client-supplied companyId filter inside caller DataScope and fails closed for out-of-scope ownerId', async () => {
    const repAScope: DataScope = {
      scopeLevel: 'SELF',
      isOrganizationUnrestricted: false,
      ownerIds: [repA],
      callerUserId: repA,
      canViewFinancial: false,
    };

    await repo.findList({ companyId: companyB.toString() }, repAScope);

    expect(mockModel.find).toHaveBeenCalledWith({
      $and: [
        { deletedAt: null },
        {
          $or: [
            { ownerId: { $in: [repA] } },
            { ownerId: null, createdBy: { $in: [repA] } },
          ],
        },
        { companyId: companyB },
      ],
    });

    mockModel.find.mockClear();
    const deniedOwnerRes = await repo.findList(
      { ownerId: repB.toString() },
      repAScope,
    );
    expect(deniedOwnerRes.data).toEqual([]);
    expect(deniedOwnerRes.meta.total).toBe(0);
    expect(mockModel.find).not.toHaveBeenCalled();
  });

  it('applies DataScope condition to findSummary aggregation', async () => {
    const teamScope: DataScope = {
      scopeLevel: 'TEAM',
      isOrganizationUnrestricted: false,
      ownerIds: [repA, repB],
      callerUserId: repA,
      canViewFinancial: true,
    };

    await repo.findSummary(teamScope);

    expect(mockModel.aggregate).toHaveBeenCalledWith(
      expect.arrayContaining([
        {
          $match: {
            $or: [
              { ownerId: { $in: [repA, repB] } },
              { ownerId: null, createdBy: { $in: [repA, repB] } },
            ],
            deletedAt: null,
            isLatestRevision: true,
          },
        },
      ]),
    );
  });

  it('allows unrestricted ORGANIZATION scope for Super Admin without ownerId restriction', async () => {
    const superAdminScope: DataScope = {
      scopeLevel: 'ORGANIZATION',
      isOrganizationUnrestricted: true,
      ownerIds: [],
      callerUserId: repA,
      canViewFinancial: true,
    };

    await repo.findList({}, superAdminScope);
    expect(mockModel.find).toHaveBeenCalledWith({ deletedAt: null });

    await repo.findSummary(superAdminScope);
    expect(mockModel.aggregate).toHaveBeenCalledWith(
      expect.arrayContaining([
        {
          $match: {
            deletedAt: null,
            isLatestRevision: true,
          },
        },
      ]),
    );
  });
});
