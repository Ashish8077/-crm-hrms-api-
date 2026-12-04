import { ValidationPipe } from '@nestjs/common';
import { UpdateCompOffConfigDto } from './update-comp-off-config.dto';

describe('UpdateCompOffConfigDto', () => {
  const pipe = new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
  });

  const validate = (payload: Record<string, unknown>) =>
    pipe.transform(payload, {
      type: 'body',
      metatype: UpdateCompOffConfigDto,
    });

  it('should accept valid full and partial integer payloads', async () => {
    await expect(
      validate({
        validityDays: 60,
        minimumQualifyingMinutes: 120,
        fullDayThresholdMinutes: 240,
      }),
    ).resolves.toEqual({
      validityDays: 60,
      minimumQualifyingMinutes: 120,
      fullDayThresholdMinutes: 240,
    });

    await expect(validate({ validityDays: 1 })).resolves.toEqual({
      validityDays: 1,
    });

    await expect(
      validate({ minimumQualifyingMinutes: 1, fullDayThresholdMinutes: 1440 }),
    ).resolves.toEqual({
      minimumQualifyingMinutes: 1,
      fullDayThresholdMinutes: 1440,
    });
  });

  it('should reject zero, negative, float, and out-of-range values', async () => {
    await expect(validate({ validityDays: 0 })).rejects.toThrow();
    await expect(validate({ validityDays: -5 })).rejects.toThrow();
    await expect(validate({ validityDays: 366 })).rejects.toThrow();
    await expect(validate({ validityDays: 30.5 })).rejects.toThrow();

    await expect(validate({ minimumQualifyingMinutes: 0 })).rejects.toThrow();
    await expect(validate({ minimumQualifyingMinutes: -1 })).rejects.toThrow();
    await expect(
      validate({ minimumQualifyingMinutes: 1441 }),
    ).rejects.toThrow();
    await expect(
      validate({ minimumQualifyingMinutes: 120.5 }),
    ).rejects.toThrow();

    await expect(validate({ fullDayThresholdMinutes: 0 })).rejects.toThrow();
    await expect(validate({ fullDayThresholdMinutes: -10 })).rejects.toThrow();
    await expect(validate({ fullDayThresholdMinutes: 1441 })).rejects.toThrow();
    await expect(
      validate({ fullDayThresholdMinutes: 240.25 }),
    ).rejects.toThrow();
  });

  it('should reject extra unexpected fields', async () => {
    await expect(
      validate({
        validityDays: 90,
        allowHalfDay: false,
      }),
    ).rejects.toThrow();

    await expect(
      validate({
        validityDays: 90,
        singletonKey: 'CUSTOM',
      }),
    ).rejects.toThrow();
  });
});
