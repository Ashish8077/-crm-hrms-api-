import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AcceptInviteDto } from './accept-invite.dto.js';

describe('AcceptInviteDto', () => {
  it('should validate successfully with a valid token and strong password', async () => {
    const dto = plainToInstance(AcceptInviteDto, {
      token: 'valid-invitation-token-1234567890',
      password: 'StrongPassword123!',
    });

    const errors = await validate(dto);
    expect(errors).toHaveLength(0);
  });

  it('should validate successfully with a simple/existing password at the DTO level (deferring complexity policy to service for new users)', async () => {
    const dto = plainToInstance(AcceptInviteDto, {
      token: 'valid-invitation-token-1234567890',
      password: 'simplepassword123',
    });

    const errors = await validate(dto);
    expect(errors).toHaveLength(0);
  });

  it('should fail validation when token is missing or empty', async () => {
    const dto = plainToInstance(AcceptInviteDto, {
      token: '',
      password: 'StrongPassword123!',
    });

    const errors = await validate(dto);
    expect(errors.length).toBeGreaterThan(0);
    const tokenError = errors.find((e) => e.property === 'token');
    expect(tokenError).toBeDefined();
    expect(tokenError?.constraints).toHaveProperty('isNotEmpty');
  });

  it('should fail validation when password is empty', async () => {
    const dto = plainToInstance(AcceptInviteDto, {
      token: 'valid-invitation-token-1234567890',
      password: '',
    });

    const errors = await validate(dto);
    expect(errors.length).toBeGreaterThan(0);
    const passwordError = errors.find((e) => e.property === 'password');
    expect(passwordError).toBeDefined();
    expect(passwordError?.constraints).toHaveProperty('isNotEmpty');
  });

  it('should fail validation when password exceeds 128 characters', async () => {
    const dto = plainToInstance(AcceptInviteDto, {
      token: 'valid-invitation-token-1234567890',
      password: 'A'.repeat(129),
    });

    const errors = await validate(dto);
    expect(errors.length).toBeGreaterThan(0);
    const passwordError = errors.find((e) => e.property === 'password');
    expect(passwordError).toBeDefined();
    expect(passwordError?.constraints).toHaveProperty('maxLength');
  });
});
