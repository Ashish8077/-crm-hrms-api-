import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { UpdateLeaveTypeDto } from './update-leave-type.dto';

describe('UpdateLeaveTypeDto', () => {
  it('allows maxConsecutiveDays to be explicitly cleared with null on PATCH', async () => {
    const dto = plainToInstance(UpdateLeaveTypeDto, {
      maxConsecutiveDays: null,
    });
    const errors = await validate(dto);
    expect(errors).toHaveLength(0);
    expect(dto.maxConsecutiveDays).toBeNull();
  });

  it('validates positive integer bounds when maxConsecutiveDays is numeric', async () => {
    const valid = plainToInstance(UpdateLeaveTypeDto, {
      maxConsecutiveDays: 10,
    });
    expect(await validate(valid)).toHaveLength(0);

    const invalid = plainToInstance(UpdateLeaveTypeDto, {
      maxConsecutiveDays: 0,
    });
    const errors = await validate(invalid);
    expect(errors.some((e) => e.property === 'maxConsecutiveDays')).toBe(true);
  });
});
