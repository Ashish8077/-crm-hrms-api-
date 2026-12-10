import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { DealRepository } from '../repositories/deal.repository';
import { Deal } from '../schemas/deal.schema';
import { DataScope } from '../../dashboard/types/data-scope.types';

describe('DealRepository — DataScope & ownerId filter regression', () => {
  let repository: DealRepository;

  const findChain = {
    sort: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    populate: jest.fn().mockReturnThis(),
    lean: jest.fn().mockReturnThis(),
    exec: jest.fn().mockResolvedValue([]),
  };

  const mockFind = jest.fn<typeof findChain, [Record<string, unknown>]>(
    () => findChain,
  );
  const mockCountDocuments = jest.fn(() => ({
    exec: jest.fn().mockResolvedValue(0),
  }));

  const mockDealModel = {
    find: mockFind,
    countDocuments: mockCountDocuments,
  };

  const callerId = new Types.ObjectId();
  const repInTeamId = new Types.ObjectId();
  const outsiderId = new Types.ObjectId();

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DealRepository,
        { provide: getModelToken(Deal.name), useValue: mockDealModel },
      ],
    }).compile();

    repository = module.get<DealRepository>(DealRepository);
  });

  const makeScope = (overrides: Partial<DataScope>): DataScope => ({
    scopeLevel: 'SELF',
    ownerIds: [callerId],
    callerUserId: callerId,
    canViewFinancial: true,
    canAccessHRData: false,
    ...overrides,
  });

  it('allows unrestricted ORGANIZATION caller (empty ownerIds + isOrganizationUnrestricted: true) to list deals filtered by any valid ownerId', async () => {
    const scope = makeScope({
      scopeLevel: 'ORGANIZATION',
      ownerIds: [],
      isOrganizationUnrestricted: true,
    });

    await repository.findList({ ownerId: outsiderId.toString() }, scope);

    const passedQuery = mockFind.mock.calls[0]?.[0];
    expect(passedQuery).toEqual({
      $and: [{ deletedAt: null }, { ownerId: outsiderId }],
    });
  });

  it('allows unrestricted ORGANIZATION caller to retrieve owner-filtered forecast', async () => {
    const scope = makeScope({
      scopeLevel: 'ORGANIZATION',
      ownerIds: [],
      isOrganizationUnrestricted: true,
    });

    await repository.getForecast({ ownerId: outsiderId.toString() }, scope);

    const passedQuery = mockFind.mock.calls[0]?.[0];
    expect(passedQuery).toEqual({
      $and: [
        { status: 'OPEN', currency: 'USD', deletedAt: null },
        { ownerId: outsiderId },
      ],
    });
  });

  it('allows unrestricted ORGANIZATION caller to export deals filtered by ownerId', async () => {
    const scope = makeScope({
      scopeLevel: 'ORGANIZATION',
      ownerIds: [],
      isOrganizationUnrestricted: true,
    });

    await repository.findForExport({ ownerId: outsiderId.toString() }, scope);

    const passedQuery = mockFind.mock.calls[0]?.[0];
    expect(passedQuery).toEqual({
      $and: [{ deletedAt: null }, { ownerId: outsiderId }],
    });
  });

  it('fails closed when restricted ORGANIZATION scope (isOrganizationUnrestricted: false) requests an unpermitted ownerId', async () => {
    const restrictedOrgScope = makeScope({
      scopeLevel: 'ORGANIZATION',
      ownerIds: [callerId],
      isOrganizationUnrestricted: false,
    });

    await repository.findList(
      { ownerId: outsiderId.toString() },
      restrictedOrgScope,
    );
    await repository.getForecast(
      { ownerId: outsiderId.toString() },
      restrictedOrgScope,
    );

    const listQuery = mockFind.mock.calls[0]?.[0];
    const forecastQuery = mockFind.mock.calls[1]?.[0];

    expect(JSON.stringify(listQuery)).toContain('{"ownerId":{"$in":[]}}');
    expect(JSON.stringify(forecastQuery)).toContain('{"ownerId":{"$in":[]}}');
  });

  it('allows in-scope owner and denies out-of-scope owner across TEAM, SALES_DEPARTMENT, and SELF scopes', () => {
    const teamScope = makeScope({
      scopeLevel: 'TEAM',
      ownerIds: [callerId, repInTeamId],
    });
    const allowedTeamQuery = repository.buildFilterQuery(
      { ownerId: repInTeamId.toString() },
      teamScope,
    );
    expect(allowedTeamQuery.$and).toEqual(
      expect.arrayContaining([{ deletedAt: null }, { ownerId: repInTeamId }]),
    );

    const deniedTeamQuery = repository.buildFilterQuery(
      { ownerId: outsiderId.toString() },
      teamScope,
    );
    expect(deniedTeamQuery.$and).toEqual(
      expect.arrayContaining([{ ownerId: { $in: [] } }]),
    );

    const deptScope = makeScope({
      scopeLevel: 'SALES_DEPARTMENT',
      ownerIds: [callerId, repInTeamId],
    });
    const allowedDeptQuery = repository.buildFilterQuery(
      { ownerId: repInTeamId.toString() },
      deptScope,
    );
    expect(allowedDeptQuery.$and).toEqual(
      expect.arrayContaining([{ ownerId: repInTeamId }]),
    );
    const deniedDeptQuery = repository.buildFilterQuery(
      { ownerId: outsiderId.toString() },
      deptScope,
    );
    expect(deniedDeptQuery.$and).toEqual(
      expect.arrayContaining([{ ownerId: { $in: [] } }]),
    );

    const selfScope = makeScope({
      scopeLevel: 'SELF',
      ownerIds: [callerId],
    });
    const allowedSelfQuery = repository.buildFilterQuery(
      { ownerId: callerId.toString() },
      selfScope,
    );
    expect(allowedSelfQuery.$and).toEqual(
      expect.arrayContaining([{ ownerId: callerId }]),
    );
    const deniedSelfQuery = repository.buildFilterQuery(
      { ownerId: outsiderId.toString() },
      selfScope,
    );
    expect(deniedSelfQuery.$and).toEqual(
      expect.arrayContaining([{ ownerId: { $in: [] } }]),
    );
  });

  it('keeps empty ownerIds fail-closed for restricted scopes and preserves unfiltered behavior', async () => {
    const emptyTeamScope = makeScope({
      scopeLevel: 'TEAM',
      ownerIds: [],
    });
    const restrictedQuery = repository.buildFilterQuery(
      { ownerId: callerId.toString() },
      emptyTeamScope,
    );
    expect(restrictedQuery.$and).toEqual([
      { deletedAt: null },
      { ownerId: { $in: [] } },
      { ownerId: { $in: [] } },
    ]);

    const unrestrictedOrg = makeScope({
      scopeLevel: 'ORGANIZATION',
      ownerIds: [],
      isOrganizationUnrestricted: true,
    });
    expect(repository.buildFilterQuery({}, unrestrictedOrg)).toEqual({
      deletedAt: null,
    });

    await repository.getForecast({}, unrestrictedOrg);
    const forecastUnfiltered = mockFind.mock.calls[0]?.[0];
    expect(forecastUnfiltered).toEqual({
      status: 'OPEN',
      currency: 'USD',
      deletedAt: null,
    });
  });
});
