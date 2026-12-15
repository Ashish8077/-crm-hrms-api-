import { ValidationPipe } from '@nestjs/common';
import { Types } from 'mongoose';
import { ListHolidaysQueryDto } from './list-holidays-query.dto';
import { HolidayMapper } from '../mappers/holiday.mapper';
import { HolidayType } from '../constants/leaves.constant';
import { HolidayLean } from '../repositories/holiday.repository';

describe('ListHolidaysQueryDto & HolidayMapper', () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  });

  it('normalizes empty optional query parameters cleanly to defaults/undefined', async () => {
    const result = (await pipe.transform(
      {
        page: '',
        limit: '',
        year: '',
        branchId: '',
        startDate: '',
        endDate: '',
        isActive: '',
      },
      { type: 'query', metatype: ListHolidaysQueryDto },
    )) as ListHolidaysQueryDto;

    expect(result.page).toBe(1);
    expect(result.limit).toBe(20);
    expect(result.year).toBeUndefined();
    expect(result.branchId).toBeUndefined();
    expect(result.startDate).toBeUndefined();
    expect(result.endDate).toBeUndefined();
    expect(result.isActive).toBeUndefined();
  });

  it('parses valid query filters including company/null scope, ObjectId branch, and boolean isActive', async () => {
    const branchId = new Types.ObjectId().toString();
    const res = (await pipe.transform(
      {
        page: '2',
        limit: '10',
        year: '2027',
        branchId,
        startDate: '2027-01-01',
        endDate: '2027-12-31',
        isActive: 'false',
      },
      { type: 'query', metatype: ListHolidaysQueryDto },
    )) as ListHolidaysQueryDto;

    expect(res).toMatchObject({
      page: 2,
      limit: 10,
      year: 2027,
      branchId,
      startDate: '2027-01-01',
      endDate: '2027-12-31',
      isActive: false,
    });
  });

  it('rejects invalid year or branchId values', async () => {
    await expect(
      pipe.transform(
        { year: 'not-a-year' },
        { type: 'query', metatype: ListHolidaysQueryDto },
      ),
    ).rejects.toThrow();

    await expect(
      pipe.transform(
        { branchId: 'invalid-branch' },
        { type: 'query', metatype: ListHolidaysQueryDto },
      ),
    ).rejects.toThrow();
  });

  it('maps holiday documents resiliently when timestamps are strings or year/isActive omit defaults', () => {
    const id = new Types.ObjectId();
    const legacyDoc = {
      _id: id,
      name: 'Legacy Republic Day',
      date: '2027-01-26',
      type: HolidayType.PUBLIC,
      branchId: null,
      createdAt: '2026-12-13T00:00:00.000Z' as unknown as Date,
      updatedAt: undefined as unknown as Date,
    } as HolidayLean;

    const mapped = HolidayMapper.toResponse(legacyDoc);
    expect(mapped).toEqual({
      id: id.toString(),
      name: 'Legacy Republic Day',
      date: '2027-01-26',
      year: 2027,
      type: HolidayType.PUBLIC,
      branchId: null,
      description: undefined,
      isActive: true,
      createdAt: '2026-12-13T00:00:00.000Z',
      updatedAt: undefined,
    });
  });
});
