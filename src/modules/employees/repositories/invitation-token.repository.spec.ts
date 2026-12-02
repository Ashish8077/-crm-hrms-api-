import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { ClientSession, Types } from 'mongoose';
import { InvitationTokenRepository } from './invitation-token.repository';
import { InvitationToken } from '../schemas/invitation-token.schema';
import { InvitationTokenStatus } from '../constants/onboarding.constant';

describe('InvitationTokenRepository', () => {
  let repository: InvitationTokenRepository;

  const mockQuery = {
    session: jest.fn().mockReturnThis(),
    select: jest.fn().mockReturnThis(),
    sort: jest.fn().mockReturnThis(),
    exec: jest.fn(),
  };

  const mockFindOne = jest
    .fn<typeof mockQuery, [Record<string, unknown>?]>()
    .mockReturnValue(mockQuery);
  const mockUpdateMany = jest
    .fn<
      typeof mockQuery,
      [Record<string, unknown>?, Record<string, unknown>?]
    >()
    .mockReturnValue(mockQuery);
  const mockFindOneAndUpdate = jest
    .fn<
      typeof mockQuery,
      [
        Record<string, unknown>?,
        Record<string, unknown>?,
        Record<string, unknown>?,
      ]
    >()
    .mockReturnValue(mockQuery);

  const mockModelConstructor = jest
    .fn()
    .mockImplementation((dto: Record<string, unknown>) => ({
      ...dto,
      save: jest.fn().mockResolvedValue({ _id: new Types.ObjectId(), ...dto }),
    }));

  const mockCreateIndexes = jest.fn().mockResolvedValue(undefined);

  const mockInvitationTokenModel = Object.assign(mockModelConstructor, {
    findOne: mockFindOne,
    updateMany: mockUpdateMany,
    findOneAndUpdate: mockFindOneAndUpdate,
    createIndexes: mockCreateIndexes,
  });

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        InvitationTokenRepository,
        {
          provide: getModelToken(InvitationToken.name),
          useValue: mockInvitationTokenModel,
        },
      ],
    }).compile();

    repository = module.get<InvitationTokenRepository>(
      InvitationTokenRepository,
    );
  });

  it('should create an invitation token document', async () => {
    const data = {
      employeeId: new Types.ObjectId(),
      email: 'test@example.com',
      tokenHash: 'hashed123',
      status: InvitationTokenStatus.PENDING,
      expiresAt: new Date(),
    };

    const result = await repository.create(data);

    expect(result.email).toBe(data.email);
    expect(result.tokenHash).toBe(data.tokenHash);
  });

  it('should find active pending token by employeeId where expiresAt > now', async () => {
    const empId = new Types.ObjectId();
    const tokenDoc = {
      _id: new Types.ObjectId(),
      employeeId: empId,
      status: InvitationTokenStatus.PENDING,
    };
    mockQuery.exec.mockResolvedValue(tokenDoc);

    const result = await repository.findActivePendingByEmployeeId(empId);

    expect(mockFindOne).toHaveBeenCalled();
    const findOneArgs = mockFindOne.mock.calls[0][0];
    expect(findOneArgs?.employeeId).toEqual(empId);
    expect(findOneArgs?.status).toBe(InvitationTokenStatus.PENDING);
    expect(result).toBe(tokenDoc);
  });

  it('should expire old pending tokens by updating status to EXPIRED', async () => {
    const empId = new Types.ObjectId();
    mockQuery.exec.mockResolvedValue({ modifiedCount: 2 });

    const count = await repository.expireOldPendingTokens(empId);

    expect(mockUpdateMany).toHaveBeenCalled();
    const updateArgs = mockUpdateMany.mock.calls[0][0];
    expect(updateArgs?.employeeId).toEqual(empId);
    expect(updateArgs?.status).toBe(InvitationTokenStatus.PENDING);
    expect(count).toBe(2);
  });

  it('should find by token hash and select +tokenHash field', async () => {
    const hash = 'abc123hash';
    const tokenDoc = { _id: new Types.ObjectId(), tokenHash: hash };
    mockQuery.exec.mockResolvedValue(tokenDoc);

    const result = await repository.findByTokenHash(hash);

    expect(mockInvitationTokenModel.findOne).toHaveBeenCalledWith({
      tokenHash: hash,
    });
    expect(mockQuery.select).toHaveBeenCalledWith('+tokenHash');
    expect(result).toBe(tokenDoc);
  });

  it('should find latest token by employeeId sorted descending by createdAt', async () => {
    const empId = new Types.ObjectId();
    const tokenDoc = { _id: new Types.ObjectId(), employeeId: empId };
    mockQuery.exec.mockResolvedValue(tokenDoc);

    const result = await repository.findLatestByEmployeeId(empId);

    expect(mockInvitationTokenModel.findOne).toHaveBeenCalledWith({
      employeeId: empId,
    });
    expect(mockQuery.sort).toHaveBeenCalledWith({ createdAt: -1 });
    expect(result).toBe(tokenDoc);
  });

  describe('markAccepted', () => {
    it('should atomically transition token from PENDING to ACCEPTED and set acceptedAt', async () => {
      const tokenId = new Types.ObjectId();
      const acceptedDoc = {
        _id: tokenId,
        status: InvitationTokenStatus.ACCEPTED,
        acceptedAt: new Date(),
      };
      mockQuery.exec.mockResolvedValue(acceptedDoc);

      const result = await repository.markAccepted(tokenId);

      expect(mockInvitationTokenModel.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: tokenId, status: InvitationTokenStatus.PENDING },
        {
          $set: {
            status: InvitationTokenStatus.ACCEPTED,
            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
            acceptedAt: expect.any(Date),
          },
        },
        { new: true },
      );
      expect(result).toBe(acceptedDoc);
    });

    it('should propagate session if provided', async () => {
      const tokenId = new Types.ObjectId();
      const mockSession = {} as unknown as ClientSession;
      mockQuery.exec.mockResolvedValue(null);

      await repository.markAccepted(tokenId, mockSession);

      expect(mockQuery.session).toHaveBeenCalledWith(mockSession);
    });
  });

  describe('onModuleInit & ensureIndexes', () => {
    it('should explicitly call createIndexes on the model during onModuleInit', async () => {
      await repository.onModuleInit();
      expect(mockCreateIndexes).toHaveBeenCalledTimes(1);
    });

    it('should log error safely and rethrow if createIndexes fails so application startup fails', async () => {
      const indexError = new Error('Index build error');
      mockCreateIndexes.mockRejectedValueOnce(indexError);
      await expect(repository.onModuleInit()).rejects.toThrow(indexError);
    });
  });
});
