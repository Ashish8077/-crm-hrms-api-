import { AsyncLocalStorage } from 'node:async_hooks';
import { Injectable, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { Types } from 'mongoose';
import type { UserAuthContext } from './authorization.service';

export interface RequestAuthStore {
  userRoleIdsByUserId: Map<string, Types.ObjectId[]>;
  authContextByRoleIdsKey: Map<string, Promise<UserAuthContext>>;
  activePermissionKeysCache: Map<string, Promise<boolean>>;
}

const requestAuthStorage = new AsyncLocalStorage<RequestAuthStore>();

export function runWithRequestAuthContext<T>(fn: () => T): T {
  const store: RequestAuthStore = {
    userRoleIdsByUserId: new Map<string, Types.ObjectId[]>(),
    authContextByRoleIdsKey: new Map<string, Promise<UserAuthContext>>(),
    activePermissionKeysCache: new Map<string, Promise<boolean>>(),
  };
  return requestAuthStorage.run(store, fn);
}

export function getRequestAuthStore(): RequestAuthStore | undefined {
  return requestAuthStorage.getStore();
}

export function primeRequestUserRoleIds(
  userId: Types.ObjectId,
  roleIds: Types.ObjectId[],
): void {
  const store = requestAuthStorage.getStore();
  if (!store) {
    return;
  }
  store.userRoleIdsByUserId.set(userId.toString(), roleIds);
}

export function invalidateRequestAuthStore(): void {
  const store = requestAuthStorage.getStore();
  if (!store) {
    return;
  }
  store.userRoleIdsByUserId.clear();
  store.authContextByRoleIdsKey.clear();
  store.activePermissionKeysCache.clear();
}

@Injectable()
export class RequestAuthContextMiddleware implements NestMiddleware {
  use(_req: Request, _res: Response, next: NextFunction): void {
    runWithRequestAuthContext(() => {
      next();
    });
  }
}
