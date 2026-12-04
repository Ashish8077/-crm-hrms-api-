import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ReviewCompOffDto } from './review-comp-off.dto';

describe('ReviewCompOffDto', () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  });

  it('should leave earnedDays undefined when omitted instead of defaulting to 1', async () => {
    const transformed = (await pipe.transform(
      { status: 'APPROVED', remarks: 'Verified' },
      { type: 'body', metatype: ReviewCompOffDto },
    )) as ReviewCompOffDto;

    expect(transformed.status).toBe('APPROVED');
    expect(transformed.earnedDays).toBeUndefined();
    expect(transformed.remarks).toBe('Verified');
  });

  it('should accept explicit earnedDays 0.5 and 1 (numeric or string)', async () => {
    const halfDay = (await pipe.transform(
      { status: 'APPROVED', earnedDays: 0.5 },
      { type: 'body', metatype: ReviewCompOffDto },
    )) as ReviewCompOffDto;
    expect(halfDay.earnedDays).toBe(0.5);

    const fullDay = (await pipe.transform(
      { status: 'APPROVED', earnedDays: 1 },
      { type: 'body', metatype: ReviewCompOffDto },
    )) as ReviewCompOffDto;
    expect(fullDay.earnedDays).toBe(1);
  });

  it('should reject arbitrary earnedDays values such as 0.7, 0.25, 0, and 2', async () => {
    for (const invalidValue of [0.7, 0.25, 0, 2, 1.5]) {
      await expect(
        pipe.transform(
          { status: 'APPROVED', earnedDays: invalidValue },
          { type: 'body', metatype: ReviewCompOffDto },
        ),
      ).rejects.toThrow(BadRequestException);
    }
  });

  it('should validate REJECTED decision without requiring earnedDays', async () => {
    const dto = plainToInstance(ReviewCompOffDto, {
      status: 'REJECTED',
      remarks: 'Overtime was not logged properly.',
    });
    const errors = await validate(dto);
    expect(errors).toHaveLength(0);
    expect(dto.earnedDays).toBeUndefined();
  });
});
