import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';
import { InvitationTokenStatus } from '../constants/onboarding.constant';

export type InvitationTokenDocument = HydratedDocument<InvitationToken>;

@Schema({
  collection: 'invitation_tokens',
  timestamps: true,
  versionKey: false,
})
export class InvitationToken {
  @Prop({
    type: MongooseSchema.Types.ObjectId,
    ref: 'Employee',
    required: true,
    index: true,
  })
  employeeId!: Types.ObjectId;

  @Prop({ type: String, required: true, lowercase: true, trim: true })
  email!: string;

  // Stored strictly as SHA-256 hash. Plaintext token is never stored in DB.
  @Prop({ type: String, required: true, select: false })
  tokenHash!: string;

  @Prop({
    type: String,
    enum: Object.values(InvitationTokenStatus),
    default: InvitationTokenStatus.PENDING,
    required: true,
    index: true,
  })
  status!: InvitationTokenStatus;

  @Prop({ type: Date, required: true })
  expiresAt!: Date;

  @Prop({ type: Date, default: null })
  acceptedAt?: Date | null;

  createdAt?: Date;
  updatedAt?: Date;
}

export const InvitationTokenSchema =
  SchemaFactory.createForClass(InvitationToken);

// Fast unique resolution by hashed token value
InvitationTokenSchema.index(
  { tokenHash: 1 },
  { unique: true, name: 'uq_invitation_tokens_token_hash' },
);

// Partial unique index strictly guaranteeing at most one pending invitation per employee
InvitationTokenSchema.index(
  { employeeId: 1 },
  {
    unique: true,
    partialFilterExpression: {
      status: InvitationTokenStatus.PENDING,
    },
    name: 'uq_invitation_tokens_pending_employee',
  },
);

// Compound index for querying active/pending tokens per employee (e.g. invalidation on resend)
InvitationTokenSchema.index(
  { employeeId: 1, status: 1 },
  { name: 'ix_invitation_tokens_employee_status' },
);

// MongoDB native TTL index to automatically purge expired tokens 30 days post-expiration
InvitationTokenSchema.index(
  { expiresAt: 1 },
  { expireAfterSeconds: 30 * 86400, name: 'idx_invitation_tokens_ttl' },
);

InvitationTokenSchema.index(
  { employeeId: 1, status: 1, expiresAt: 1 },
  { name: 'ix_invitation_tokens_emp_status_exp' },
);
