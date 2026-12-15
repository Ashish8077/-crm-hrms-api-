import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC_KEY = 'isPublic';
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

export const SKIP_CSRF_FOR_VERIFIED_WEBHOOK_KEY = 'skipCsrfForVerifiedWebhook';
export const SkipCsrfForVerifiedWebhook = () =>
  SetMetadata(SKIP_CSRF_FOR_VERIFIED_WEBHOOK_KEY, true);
