/* eslint-disable @typescript-eslint/unbound-method */
import { Model, Types } from 'mongoose';
import {
  EmployeeDocumentRepository,
  EmployeeDocumentLean,
} from './employee-document.repository';
import { EmployeeDocumentDocument } from '../schemas/employee-document.schema';
import {
  EmployeeDocumentCategory,
  ESS_VISIBLE_DOCUMENT_CATEGORIES,
} from '../constants/employee-document.constant';

describe('EmployeeDocumentRepository - findList', () => {
  let repository: EmployeeDocumentRepository;
  let mockDocumentModel: jest.Mocked<Model<EmployeeDocumentDocument>>;

  const employeeId = new Types.ObjectId();

  const createMockChain = (data: unknown[]) => ({
    sort: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    lean: jest.fn().mockReturnThis(),
    exec: jest.fn().mockResolvedValue(data),
  });

  beforeEach(() => {
    mockDocumentModel = {
      find: jest.fn(),
      countDocuments: jest.fn(),
      findOne: jest.fn(),
      findById: jest.fn(),
    } as unknown as jest.Mocked<Model<EmployeeDocumentDocument>>;

    repository = new EmployeeDocumentRepository(mockDocumentModel);
  });

  it('builds standard query for admin without allowedCategories', async () => {
    const mockDocs: Partial<EmployeeDocumentLean>[] = [
      {
        _id: new Types.ObjectId(),
        employeeId,
        category: EmployeeDocumentCategory.OTHER,
        originalFileName: 'other.pdf',
        createdAt: new Date(),
      },
    ];

    const chain = createMockChain(mockDocs);
    (mockDocumentModel.find as jest.Mock).mockReturnValue(chain);
    (mockDocumentModel.countDocuments as jest.Mock).mockReturnValue({
      exec: jest.fn().mockResolvedValue(1),
    });

    const result = await repository.findList(employeeId, {
      page: 1,
      limit: 10,
    });

    expect(mockDocumentModel.find).toHaveBeenCalledWith({
      employeeId,
      deletedAt: null,
    });
    expect(chain.sort).toHaveBeenCalledWith({ createdAt: -1 });
    expect(chain.skip).toHaveBeenCalledWith(0);
    expect(chain.limit).toHaveBeenCalledWith(10);
    expect(result.data).toHaveLength(1);
    expect(result.meta.total).toBe(1);
  });

  it('applies category filter directly when admin passes category', async () => {
    const chain = createMockChain([]);
    (mockDocumentModel.find as jest.Mock).mockReturnValue(chain);
    (mockDocumentModel.countDocuments as jest.Mock).mockReturnValue({
      exec: jest.fn().mockResolvedValue(0),
    });

    await repository.findList(employeeId, {
      page: 1,
      limit: 10,
      category: EmployeeDocumentCategory.OTHER,
    });

    expect(mockDocumentModel.find).toHaveBeenCalledWith({
      employeeId,
      deletedAt: null,
      category: EmployeeDocumentCategory.OTHER,
    });
  });

  it('applies ESS_VISIBLE_DOCUMENT_CATEGORIES filter when allowedCategories is provided without specific category', async () => {
    const chain = createMockChain([]);
    (mockDocumentModel.find as jest.Mock).mockReturnValue(chain);
    (mockDocumentModel.countDocuments as jest.Mock).mockReturnValue({
      exec: jest.fn().mockResolvedValue(0),
    });

    await repository.findList(employeeId, {
      page: 1,
      limit: 20,
      allowedCategories: ESS_VISIBLE_DOCUMENT_CATEGORIES,
    });

    expect(mockDocumentModel.find).toHaveBeenCalledWith({
      employeeId,
      deletedAt: null,
      category: { $in: ESS_VISIBLE_DOCUMENT_CATEGORIES },
    });
  });

  it('allows filtering by a permitted category in ESS', async () => {
    const chain = createMockChain([]);
    (mockDocumentModel.find as jest.Mock).mockReturnValue(chain);
    (mockDocumentModel.countDocuments as jest.Mock).mockReturnValue({
      exec: jest.fn().mockResolvedValue(0),
    });

    await repository.findList(employeeId, {
      page: 2,
      limit: 10,
      category: EmployeeDocumentCategory.CONTRACT,
      allowedCategories: ESS_VISIBLE_DOCUMENT_CATEGORIES,
    });

    expect(mockDocumentModel.find).toHaveBeenCalledWith({
      employeeId,
      deletedAt: null,
      category: EmployeeDocumentCategory.CONTRACT,
    });
    expect(chain.skip).toHaveBeenCalledWith(10);
    expect(chain.limit).toHaveBeenCalledWith(10);
  });

  it('returns empty result immediately when ESS caller requests OTHER (excluded category)', async () => {
    const result = await repository.findList(employeeId, {
      page: 1,
      limit: 10,
      category: EmployeeDocumentCategory.OTHER,
      allowedCategories: ESS_VISIBLE_DOCUMENT_CATEGORIES,
    });

    expect(result.data).toEqual([]);
    expect(result.meta.total).toBe(0);
    expect(result.meta.totalPages).toBe(0);
    expect(mockDocumentModel.find).not.toHaveBeenCalled();
    expect(mockDocumentModel.countDocuments).not.toHaveBeenCalled();
  });

  it('returns empty result immediately when ESS caller requests SALARY_SLIP (excluded category)', async () => {
    const result = await repository.findList(employeeId, {
      page: 1,
      limit: 10,
      category: EmployeeDocumentCategory.SALARY_SLIP,
      allowedCategories: ESS_VISIBLE_DOCUMENT_CATEGORIES,
    });

    expect(result.data).toEqual([]);
    expect(result.meta.total).toBe(0);
    expect(result.meta.totalPages).toBe(0);
    expect(mockDocumentModel.find).not.toHaveBeenCalled();
    expect(mockDocumentModel.countDocuments).not.toHaveBeenCalled();
  });

  it('handles string employeeId conversion to ObjectId properly', async () => {
    const stringId = new Types.ObjectId().toHexString();
    const chain = createMockChain([]);
    (mockDocumentModel.find as jest.Mock).mockReturnValue(chain);
    (mockDocumentModel.countDocuments as jest.Mock).mockReturnValue({
      exec: jest.fn().mockResolvedValue(0),
    });

    await repository.findList(stringId, {
      page: 1,
      limit: 10,
    });

    expect(mockDocumentModel.find).toHaveBeenCalledWith({
      employeeId: new Types.ObjectId(stringId),
      deletedAt: null,
    });
  });
});
