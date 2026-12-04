import { Types } from 'mongoose';
import { CompOffConfigurationRepository } from './comp-off-configuration.repository';
import { LEAVES_CONSTANTS } from '../constants/leaves.constant';

describe('CompOffConfigurationRepository', () => {
  const updatedBy = new Types.ObjectId();

  const createMockModel = () => {
    const findOneExec = jest.fn();
    const findOneSession = jest.fn();
    const findOneLean = jest.fn().mockReturnValue({ exec: findOneExec });
    const findOneQuery = {
      session: findOneSession.mockReturnThis(),
      lean: findOneLean,
    };

    const findOneAndUpdateExec = jest.fn();
    const findOneAndUpdateLean = jest
      .fn()
      .mockReturnValue({ exec: findOneAndUpdateExec });
    const findOneAndUpdateQuery = {
      lean: findOneAndUpdateLean,
    };

    const model = {
      syncIndexes: jest.fn().mockResolvedValue([]),
      findOne: jest.fn().mockReturnValue(findOneQuery),
      findOneAndUpdate: jest.fn().mockReturnValue(findOneAndUpdateQuery),
    };

    return {
      model,
      findOneQuery,
      findOneExec,
      findOneSession,
      findOneAndUpdateExec,
    };
  };

  it('should find active singleton document by singletonKey without mutating DB', async () => {
    const { model, findOneExec, findOneSession } = createMockModel();
    const mockDoc = {
      _id: new Types.ObjectId(),
      singletonKey: LEAVES_CONSTANTS.COMP_OFF_CONFIG_SINGLETON_KEY,
      validityDays: 90,
      minimumQualifyingMinutes: 1,
      fullDayThresholdMinutes: 240,
      updatedBy,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    findOneExec.mockResolvedValue(mockDoc);

    const repo = new CompOffConfigurationRepository(model as never);
    const fakeSession = { id: 'tx-1' } as never;
    const found = await repo.findActive(fakeSession);

    expect(model.findOne).toHaveBeenCalledWith({
      singletonKey: LEAVES_CONSTANTS.COMP_OFF_CONFIG_SINGLETON_KEY,
    });
    expect(findOneSession).toHaveBeenCalledWith(fakeSession);
    expect(model.findOneAndUpdate).not.toHaveBeenCalled();
    expect(found).toEqual(mockDoc);
  });

  it('should upsert single configuration document with singletonKey on insert', async () => {
    const { model, findOneAndUpdateExec } = createMockModel();
    const savedDoc = {
      _id: new Types.ObjectId(),
      singletonKey: LEAVES_CONSTANTS.COMP_OFF_CONFIG_SINGLETON_KEY,
      validityDays: 45,
      minimumQualifyingMinutes: 180,
      fullDayThresholdMinutes: 360,
      updatedBy,
      createdBy: updatedBy,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    findOneAndUpdateExec.mockResolvedValue(savedDoc);

    const repo = new CompOffConfigurationRepository(model as never);
    const fakeSession = { id: 'tx-2' } as never;
    const res = await repo.upsertSingleton(
      {
        validityDays: 45,
        minimumQualifyingMinutes: 180,
        fullDayThresholdMinutes: 360,
        updatedBy,
      },
      fakeSession,
    );

    expect(model.findOneAndUpdate).toHaveBeenCalledWith(
      { singletonKey: LEAVES_CONSTANTS.COMP_OFF_CONFIG_SINGLETON_KEY },
      {
        $set: {
          updatedBy,
          validityDays: 45,
          minimumQualifyingMinutes: 180,
          fullDayThresholdMinutes: 360,
        },
        $setOnInsert: {
          singletonKey: LEAVES_CONSTANTS.COMP_OFF_CONFIG_SINGLETON_KEY,
          createdBy: updatedBy,
        },
        $inc: { __v: 1 },
      },
      {
        upsert: true,
        returnDocument: 'after',
        setDefaultsOnInsert: true,
        runValidators: true,
        session: fakeSession,
      },
    );
    expect(res).toEqual(savedDoc);
  });
});
