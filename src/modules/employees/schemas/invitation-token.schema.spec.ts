import { InvitationTokenSchema } from './invitation-token.schema';
import { InvitationTokenStatus } from '../constants/onboarding.constant';

describe('InvitationTokenSchema - Definition & MongoDB Indexes', () => {
  it('should define the correct collection name and options', () => {
    expect(InvitationTokenSchema.get('collection')).toBe('invitation_tokens');
    expect(InvitationTokenSchema.get('timestamps')).toBe(true);
    expect(InvitationTokenSchema.get('versionKey')).toBe(false);
  });

  describe('Field Definitions & Schema Paths', () => {
    it('defines employeeId as a required ObjectId with ref Employee', () => {
      const path = InvitationTokenSchema.path('employeeId');
      expect(path).toBeDefined();
      expect(path.instance).toBe('ObjectId');
      expect(path.options.required).toBe(true);
      expect(path.options.ref).toBe('Employee');
    });

    it('defines email as a required, lowercase, trimmed string', () => {
      const path = InvitationTokenSchema.path('email');
      expect(path).toBeDefined();
      expect(path.instance).toBe('String');
      expect(path.options.required).toBe(true);
      expect(path.options.lowercase).toBe(true);
      expect(path.options.trim).toBe(true);
    });

    it('defines tokenHash with select: false so plaintext/hash is not leaked in queries', () => {
      const path = InvitationTokenSchema.path('tokenHash');
      expect(path).toBeDefined();
      expect(path.instance).toBe('String');
      expect(path.options.required).toBe(true);
      expect(path.options.select).toBe(false);
    });

    it('defines status enum defaulting to pending', () => {
      const path = InvitationTokenSchema.path('status');
      expect(path).toBeDefined();
      expect(path.instance).toBe('String');
      expect(path.options.required).toBe(true);
      expect(path.options.default).toBe(InvitationTokenStatus.PENDING);
      expect(path.options.enum).toEqual(Object.values(InvitationTokenStatus));
    });

    it('defines expiresAt as a required Date', () => {
      const path = InvitationTokenSchema.path('expiresAt');
      expect(path).toBeDefined();
      expect(path.instance).toBe('Date');
      expect(path.options.required).toBe(true);
    });

    it('defines acceptedAt as nullable Date defaulting to null', () => {
      const path = InvitationTokenSchema.path('acceptedAt');
      expect(path).toBeDefined();
      expect(path.instance).toBe('Date');
      expect(path.options.default).toBeNull();
    });
  });

  describe('MongoDB Index Definitions', () => {
    const indexes = InvitationTokenSchema.indexes();

    it('Index 1: defines unique index on tokenHash (uq_invitation_tokens_token_hash)', () => {
      const tokenHashIndex = indexes.find(
        (idx) => (idx[0] as Record<string, unknown>).tokenHash === 1,
      );
      expect(tokenHashIndex).toBeDefined();
      const [fields, options] = tokenHashIndex!;
      expect(fields).toEqual({ tokenHash: 1 });
      expect(options).toMatchObject({
        unique: true,
        name: 'uq_invitation_tokens_token_hash',
      });
    });

    it('Index 2: defines partial unique index on employeeId for status=pending (uq_invitation_tokens_pending_employee)', () => {
      const pendingUniqueIndex = indexes.find(
        (idx) =>
          (idx[0] as Record<string, unknown>).employeeId === 1 &&
          (idx[1] as { name?: string })?.name ===
            'uq_invitation_tokens_pending_employee',
      );
      expect(pendingUniqueIndex).toBeDefined();
      const [fields, options] = pendingUniqueIndex!;
      expect(fields).toEqual({ employeeId: 1 });
      expect(options).toMatchObject({
        unique: true,
        partialFilterExpression: {
          status: InvitationTokenStatus.PENDING,
        },
        name: 'uq_invitation_tokens_pending_employee',
      });
    });

    it('Index 3: defines compound index on (employeeId, status) for fast token lookup and revocation (ix_invitation_tokens_employee_status)', () => {
      const empStatusIndex = indexes.find(
        (idx) =>
          (idx[0] as Record<string, unknown>).employeeId === 1 &&
          (idx[0] as Record<string, unknown>).status === 1,
      );
      expect(empStatusIndex).toBeDefined();
      const [fields, options] = empStatusIndex!;
      expect(fields).toEqual({ employeeId: 1, status: 1 });
      expect(options).toMatchObject({
        name: 'ix_invitation_tokens_employee_status',
      });
    });

    it('Index 4: defines TTL index on expiresAt (idx_invitation_tokens_ttl) purging 30 days after expiry', () => {
      const ttlIndex = indexes.find(
        (idx) => (idx[0] as Record<string, unknown>).expiresAt === 1,
      );
      expect(ttlIndex).toBeDefined();
      const [fields, options] = ttlIndex!;
      expect(fields).toEqual({ expiresAt: 1 });
      expect(options).toMatchObject({
        expireAfterSeconds: 30 * 86400,
        name: 'idx_invitation_tokens_ttl',
      });
    });
  });
});
