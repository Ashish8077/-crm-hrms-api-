import { HttpStatus, Injectable, Logger, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { randomUUID } from 'crypto';
import { RedisService } from '../../../common/redis/redis.service';
import { AppError } from '../../../common/errors/app-error';
import { ErrorCode } from '../../../common/errors/error-codes';
import {
  RecruitmentSettings,
  RecruitmentSettingsDocument,
} from '../schemas/recruitment-settings.schema';

export interface CallRateLimitConfig {
  maxCalls: number;
  windowSeconds: number;
  cooldownSeconds: number;
}

export interface CallRateLimitStatus {
  maxCalls: number;
  windowSeconds: number;
  cooldownSeconds: number;
  activeCount: number;
  remainingCalls: number;
  isInCooldown: boolean;
  remainingCooldownSeconds: number;
  nextSlotAvailableInSeconds: number;
}

export interface CallReservationResult {
  allowed: boolean;
  reservationToken: string | null;
  status: CallRateLimitStatus;
  justTriggeredCooldown: boolean;
}

export interface CandidateSubmissionRateLimitStatus {
  maxSubmissions: number;
  windowSeconds: number;
  cooldownSeconds: number;
  activeCount: number;
  remainingSubmissions: number;
  blocked: boolean;
  retryAfterSeconds: number;
  cooldownExpiresAt: string | null;
  nextSlotAvailableInSeconds: number;
}

export interface CandidateSubmissionReservationResult {
  allowed: boolean;
  reservationToken: string | null;
  status: CandidateSubmissionRateLimitStatus;
  justTriggeredCooldown: boolean;
}

const CANDIDATE_SUBMISSION_MAX = 3;
const CANDIDATE_SUBMISSION_WINDOW_SECONDS = 300;
const CANDIDATE_SUBMISSION_COOLDOWN_SECONDS = 250;

const LUA_RESERVE_CALL_SLOT = `
local zKey = KEYS[1]
local cdKey = KEYS[2]
local nowMs = tonumber(ARGV[1])
local windowMs = tonumber(ARGV[2])
local cooldownSec = tonumber(ARGV[3])
local maxCalls = tonumber(ARGV[4])
local memberId = ARGV[5]

local cdTtl = redis.call("TTL", cdKey)
if cdTtl and cdTtl > 0 then
  local cnt = redis.call("ZCARD", zKey)
  return {0, cdTtl, cnt, 0}
end

local cutoff = nowMs - windowMs
redis.call("ZREMRANGEBYSCORE", zKey, "-inf", cutoff)

local count = redis.call("ZCARD", zKey)
if count >= maxCalls then
  redis.call("SET", cdKey, "1", "EX", cooldownSec)
  return {0, cooldownSec, count, 1}
end

redis.call("ZADD", zKey, nowMs, memberId)
local zTtl = math.ceil(windowMs / 1000) + cooldownSec
redis.call("EXPIRE", zKey, zTtl)

return {1, 0, count + 1, 0}
`;

const LUA_GET_CALL_STATUS = `
local zKey = KEYS[1]
local cdKey = KEYS[2]
local nowMs = tonumber(ARGV[1])
local windowMs = tonumber(ARGV[2])

local cdTtl = redis.call("TTL", cdKey)
if cdTtl < 0 then
  cdTtl = 0
end

local cutoff = nowMs - windowMs
redis.call("ZREMRANGEBYSCORE", zKey, "-inf", cutoff)

local count = redis.call("ZCARD", zKey)
local oldest = redis.call("ZRANGE", zKey, 0, 0, "WITHSCORES")
local nextSlotSec = 0
if oldest and oldest[2] then
  local expiresAt = tonumber(oldest[2]) + windowMs
  if expiresAt > nowMs then
    nextSlotSec = math.ceil((expiresAt - nowMs) / 1000)
  end
end

return {cdTtl, count, nextSlotSec}
`;

const LUA_RESERVE_SUBMISSION_SLOT = `
local zKey = KEYS[1]
local cdKey = KEYS[2]
local nowMs = tonumber(ARGV[1])
local windowMs = tonumber(ARGV[2])
local cooldownSec = tonumber(ARGV[3])
local maxSubs = tonumber(ARGV[4])
local memberId = ARGV[5]

local pttl = redis.call("PTTL", cdKey)
if pttl and pttl > 0 then
  local cnt = redis.call("ZCARD", zKey)
  return {0, pttl, cnt, 0}
end

local cutoff = nowMs - windowMs
redis.call("ZREMRANGEBYSCORE", zKey, "-inf", cutoff)

local count = redis.call("ZCARD", zKey)
if count >= maxSubs then
  local expiresAtMs = nowMs + (cooldownSec * 1000)
  redis.call("SET", cdKey, tostring(expiresAtMs), "EX", cooldownSec)
  redis.call("DEL", zKey)
  return {0, cooldownSec * 1000, count, 1}
end

redis.call("ZADD", zKey, nowMs, memberId)
local zTtl = math.ceil(windowMs / 1000) + cooldownSec
redis.call("EXPIRE", zKey, zTtl)

return {1, 0, count + 1, 0}
`;

const LUA_GET_SUBMISSION_STATUS = `
local zKey = KEYS[1]
local cdKey = KEYS[2]
local nowMs = tonumber(ARGV[1])
local windowMs = tonumber(ARGV[2])

local pttl = redis.call("PTTL", cdKey)
if pttl < 0 then
  pttl = 0
end

local cutoff = nowMs - windowMs
redis.call("ZREMRANGEBYSCORE", zKey, "-inf", cutoff)

local count = redis.call("ZCARD", zKey)
local oldest = redis.call("ZRANGE", zKey, 0, 0, "WITHSCORES")
local nextSlotSec = 0
if oldest and oldest[2] then
  local expiresAt = tonumber(oldest[2]) + windowMs
  if expiresAt > nowMs then
    nextSlotSec = math.ceil((expiresAt - nowMs) / 1000)
  end
end

return {pttl, count, nextSlotSec}
`;

@Injectable()
export class RecruitmentRateLimitService {
  private readonly logger = new Logger(RecruitmentRateLimitService.name);
  private readonly fallbackWindows = new Map<string, number[]>();
  private readonly fallbackCooldowns = new Map<string, number>();
  private readonly submissionFallbackWindows = new Map<string, number[]>();
  private readonly submissionFallbackCooldowns = new Map<string, number>();

  constructor(
    @InjectModel(RecruitmentSettings.name)
    private readonly settingsModel: Model<RecruitmentSettingsDocument>,
    @Optional() private readonly redisService?: RedisService,
  ) {}

  async getRateLimitConfig(): Promise<CallRateLimitConfig> {
    const settings = await this.settingsModel
      .findOne({ singletonKey: 'default' })
      .lean()
      .exec();

    return {
      maxCalls: settings?.callRateLimitMaxCalls ?? 3,
      windowSeconds: settings?.callRateLimitWindowSeconds ?? 300,
      cooldownSeconds: settings?.callRateLimitCooldownSeconds ?? 120,
    };
  }

  private zKey(executiveUserId: string): string {
    return `rec:call:z:${executiveUserId}`;
  }

  private cdKey(executiveUserId: string): string {
    return `rec:call:cd:${executiveUserId}`;
  }

  async getStatus(
    executiveUserId: Types.ObjectId | string,
  ): Promise<CallRateLimitStatus> {
    const uid = executiveUserId.toString();
    const cfg = await this.getRateLimitConfig();
    const nowMs = Date.now();
    const windowMs = cfg.windowSeconds * 1000;

    if (this.redisService) {
      try {
        const client = this.redisService.getClient();
        const res = (await client.eval(
          LUA_GET_CALL_STATUS,
          2,
          this.zKey(uid),
          this.cdKey(uid),
          String(nowMs),
          String(windowMs),
        )) as [number, number, number];

        const cdTtl = Number(res[0]) || 0;
        const activeCount = Number(res[1]) || 0;
        const nextSlotSec = Number(res[2]) || 0;

        return {
          ...cfg,
          activeCount,
          remainingCalls: Math.max(0, cfg.maxCalls - activeCount),
          isInCooldown: cdTtl > 0,
          remainingCooldownSeconds: cdTtl,
          nextSlotAvailableInSeconds: Math.max(cdTtl, nextSlotSec),
        };
      } catch (err) {
        this.logger.warn(
          `Redis status check fell back cleanly: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    return this.getFallbackStatus(uid, cfg, nowMs);
  }

  async reserveAttempt(
    executiveUserId: Types.ObjectId | string,
  ): Promise<CallReservationResult> {
    const uid = executiveUserId.toString();
    const cfg = await this.getRateLimitConfig();
    const nowMs = Date.now();
    const windowMs = cfg.windowSeconds * 1000;
    const token = `${nowMs}:${randomUUID()}`;

    if (this.redisService) {
      try {
        const client = this.redisService.getClient();
        const res = (await client.eval(
          LUA_RESERVE_CALL_SLOT,
          2,
          this.zKey(uid),
          this.cdKey(uid),
          String(nowMs),
          String(windowMs),
          String(cfg.cooldownSeconds),
          String(cfg.maxCalls),
          token,
        )) as [number, number, number, number];

        const allowed = Number(res[0]) === 1;
        const remainingCooldownSeconds = Number(res[1]) || 0;
        const activeCount = Number(res[2]) || 0;
        const justTriggeredCooldown = Number(res[3]) === 1;

        return {
          allowed,
          reservationToken: allowed ? token : null,
          justTriggeredCooldown,
          status: {
            ...cfg,
            activeCount,
            remainingCalls: Math.max(0, cfg.maxCalls - activeCount),
            isInCooldown: !allowed && remainingCooldownSeconds > 0,
            remainingCooldownSeconds,
            nextSlotAvailableInSeconds: remainingCooldownSeconds,
          },
        };
      } catch (err) {
        this.logger.warn(
          `Redis reserveAttempt fell back to in-process limiter: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    return this.reserveFallbackSlot(uid, cfg, nowMs, token);
  }

  async releaseReservation(
    executiveUserId: Types.ObjectId | string,
    reservationToken: string | null,
  ): Promise<void> {
    if (!reservationToken) return;
    const uid = executiveUserId.toString();

    if (this.redisService) {
      try {
        await this.redisService
          .getClient()
          .zrem(this.zKey(uid), reservationToken);
        return;
      } catch {
        // Fallback cleanup below
      }
    }

    const entries = this.fallbackWindows.get(uid) ?? [];
    const tsPrefix = Number(reservationToken.split(':')[0]);
    const idx = entries.indexOf(tsPrefix);
    if (idx !== -1) {
      entries.splice(idx, 1);
      this.fallbackWindows.set(uid, entries);
    }
  }

  buildRateLimitError(status: CallRateLimitStatus): AppError {
    const mins = Math.floor(status.remainingCooldownSeconds / 60);
    const secs = status.remainingCooldownSeconds % 60;
    const formatted = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
    return new AppError(
      ErrorCode.TOO_MANY_REQUESTS,
      `Call submission limit reached (${status.maxCalls} calls per ${Math.round(status.windowSeconds / 60)} min). Cooldown active: ${formatted} remaining.`,
      HttpStatus.TOO_MANY_REQUESTS,
      {
        rateLimited: true,
        remainingCooldownSeconds: status.remainingCooldownSeconds,
        nextSlotAvailableInSeconds: status.nextSlotAvailableInSeconds,
        maxCalls: status.maxCalls,
        windowSeconds: status.windowSeconds,
        cooldownSeconds: status.cooldownSeconds,
        activeCount: status.activeCount,
      },
    );
  }

  private getFallbackStatus(
    uid: string,
    cfg: CallRateLimitConfig,
    nowMs: number,
  ): CallRateLimitStatus {
    const cutoff = nowMs - cfg.windowSeconds * 1000;
    const valid = (this.fallbackWindows.get(uid) ?? []).filter(
      (ts) => ts > cutoff,
    );
    this.fallbackWindows.set(uid, valid);

    const cdUntil = this.fallbackCooldowns.get(uid) ?? 0;
    const remainingCd =
      cdUntil > nowMs ? Math.ceil((cdUntil - nowMs) / 1000) : 0;
    if (cdUntil <= nowMs) {
      this.fallbackCooldowns.delete(uid);
    }
    const oldest = valid[0];
    const nextSlot = oldest
      ? Math.max(
          0,
          Math.ceil((oldest + cfg.windowSeconds * 1000 - nowMs) / 1000),
        )
      : 0;

    return {
      ...cfg,
      activeCount: valid.length,
      remainingCalls: Math.max(0, cfg.maxCalls - valid.length),
      isInCooldown: remainingCd > 0,
      remainingCooldownSeconds: remainingCd,
      nextSlotAvailableInSeconds: Math.max(remainingCd, nextSlot),
    };
  }

  private reserveFallbackSlot(
    uid: string,
    cfg: CallRateLimitConfig,
    nowMs: number,
    token: string,
  ): CallReservationResult {
    const current = this.getFallbackStatus(uid, cfg, nowMs);
    if (current.isInCooldown) {
      return {
        allowed: false,
        reservationToken: null,
        justTriggeredCooldown: false,
        status: current,
      };
    }

    if (current.activeCount >= cfg.maxCalls) {
      this.fallbackCooldowns.set(uid, nowMs + cfg.cooldownSeconds * 1000);
      return {
        allowed: false,
        reservationToken: null,
        justTriggeredCooldown: true,
        status: {
          ...cfg,
          activeCount: current.activeCount,
          remainingCalls: 0,
          isInCooldown: true,
          remainingCooldownSeconds: cfg.cooldownSeconds,
          nextSlotAvailableInSeconds: cfg.cooldownSeconds,
        },
      };
    }

    const entries = this.fallbackWindows.get(uid) ?? [];
    entries.push(nowMs);
    this.fallbackWindows.set(uid, entries);
    return {
      allowed: true,
      reservationToken: token,
      justTriggeredCooldown: false,
      status: {
        ...cfg,
        activeCount: entries.length,
        remainingCalls: Math.max(0, cfg.maxCalls - entries.length),
        isInCooldown: false,
        remainingCooldownSeconds: 0,
        nextSlotAvailableInSeconds: 0,
      },
    };
  }

  private submissionZKey(executiveUserId: string): string {
    return `rec:sub:z:${executiveUserId}`;
  }

  private submissionCdKey(executiveUserId: string): string {
    return `rec:sub:cd:${executiveUserId}`;
  }

  async getCandidateSubmissionStatus(
    executiveUserId: Types.ObjectId | string,
  ): Promise<CandidateSubmissionRateLimitStatus> {
    const uid = executiveUserId.toString();
    const nowMs = Date.now();
    const windowMs = CANDIDATE_SUBMISSION_WINDOW_SECONDS * 1000;

    if (this.redisService) {
      try {
        const client = this.redisService.getClient();
        const res = (await client.eval(
          LUA_GET_SUBMISSION_STATUS,
          2,
          this.submissionZKey(uid),
          this.submissionCdKey(uid),
          String(nowMs),
          String(windowMs),
        )) as [number, number, number];

        const pttl = Math.max(0, Number(res[0]) || 0);
        const activeCount = Number(res[1]) || 0;
        const nextSlotSec = Number(res[2]) || 0;
        const blocked = pttl > 0;
        const retryAfterSeconds = blocked ? Math.ceil(pttl / 1000) : 0;

        return {
          maxSubmissions: CANDIDATE_SUBMISSION_MAX,
          windowSeconds: CANDIDATE_SUBMISSION_WINDOW_SECONDS,
          cooldownSeconds: CANDIDATE_SUBMISSION_COOLDOWN_SECONDS,
          activeCount,
          remainingSubmissions: blocked
            ? 0
            : Math.max(0, CANDIDATE_SUBMISSION_MAX - activeCount),
          blocked,
          retryAfterSeconds,
          cooldownExpiresAt: blocked
            ? new Date(nowMs + pttl).toISOString()
            : null,
          nextSlotAvailableInSeconds: Math.max(retryAfterSeconds, nextSlotSec),
        };
      } catch (err) {
        this.logger.warn(
          `Redis submission status check fell back cleanly: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    return this.getSubmissionFallbackStatus(uid, nowMs);
  }

  async reserveCandidateSubmissionAttempt(
    executiveUserId: Types.ObjectId | string,
  ): Promise<CandidateSubmissionReservationResult> {
    const uid = executiveUserId.toString();
    const nowMs = Date.now();
    const windowMs = CANDIDATE_SUBMISSION_WINDOW_SECONDS * 1000;
    const token = `${nowMs}:${randomUUID()}`;

    if (this.redisService) {
      try {
        const client = this.redisService.getClient();
        const res = (await client.eval(
          LUA_RESERVE_SUBMISSION_SLOT,
          2,
          this.submissionZKey(uid),
          this.submissionCdKey(uid),
          String(nowMs),
          String(windowMs),
          String(CANDIDATE_SUBMISSION_COOLDOWN_SECONDS),
          String(CANDIDATE_SUBMISSION_MAX),
          token,
        )) as [number, number, number, number];

        const allowed = Number(res[0]) === 1;
        const pttl = Math.max(0, Number(res[1]) || 0);
        const activeCount = Number(res[2]) || 0;
        const justTriggeredCooldown = Number(res[3]) === 1;
        const blocked = !allowed && pttl > 0;
        const retryAfterSeconds = blocked ? Math.ceil(pttl / 1000) : 0;

        return {
          allowed,
          reservationToken: allowed ? token : null,
          justTriggeredCooldown,
          status: {
            maxSubmissions: CANDIDATE_SUBMISSION_MAX,
            windowSeconds: CANDIDATE_SUBMISSION_WINDOW_SECONDS,
            cooldownSeconds: CANDIDATE_SUBMISSION_COOLDOWN_SECONDS,
            activeCount,
            remainingSubmissions: allowed
              ? Math.max(0, CANDIDATE_SUBMISSION_MAX - activeCount)
              : 0,
            blocked,
            retryAfterSeconds,
            cooldownExpiresAt: blocked
              ? new Date(nowMs + pttl).toISOString()
              : null,
            nextSlotAvailableInSeconds: retryAfterSeconds,
          },
        };
      } catch (err) {
        this.logger.warn(
          `Redis reserveCandidateSubmissionAttempt fell back cleanly: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    return this.reserveSubmissionFallbackSlot(uid, nowMs, token);
  }

  async releaseCandidateSubmissionReservation(
    executiveUserId: Types.ObjectId | string,
    reservationToken: string | null,
  ): Promise<void> {
    if (!reservationToken) return;
    const uid = executiveUserId.toString();

    if (this.redisService) {
      try {
        await this.redisService
          .getClient()
          .zrem(this.submissionZKey(uid), reservationToken);
        return;
      } catch {
        // Fallback cleanup below
      }
    }

    const entries = this.submissionFallbackWindows.get(uid) ?? [];
    const tsPrefix = Number(reservationToken.split(':')[0]);
    const idx = entries.indexOf(tsPrefix);
    if (idx !== -1) {
      entries.splice(idx, 1);
      this.submissionFallbackWindows.set(uid, entries);
    }
  }

  buildCandidateSubmissionRateLimitError(
    status: CandidateSubmissionRateLimitStatus,
  ): AppError {
    const mins = Math.floor(status.retryAfterSeconds / 60);
    const secs = status.retryAfterSeconds % 60;
    const formatted = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
    return new AppError(
      ErrorCode.TOO_MANY_REQUESTS,
      `Candidate submission limit reached (${status.maxSubmissions} submissions per ${Math.round(status.windowSeconds / 60)} min). Cooldown active: ${formatted} remaining.`,
      HttpStatus.TOO_MANY_REQUESTS,
      {
        blocked: true,
        rateLimited: true,
        retryAfterSeconds: status.retryAfterSeconds,
        cooldownExpiresAt: status.cooldownExpiresAt,
        remainingCooldownSeconds: status.retryAfterSeconds,
        nextSlotAvailableInSeconds: status.nextSlotAvailableInSeconds,
        maxSubmissions: status.maxSubmissions,
        windowSeconds: status.windowSeconds,
        cooldownSeconds: status.cooldownSeconds,
        activeCount: status.activeCount,
      },
    );
  }

  private getSubmissionFallbackStatus(
    uid: string,
    nowMs: number,
  ): CandidateSubmissionRateLimitStatus {
    const cutoff = nowMs - CANDIDATE_SUBMISSION_WINDOW_SECONDS * 1000;
    const valid = (this.submissionFallbackWindows.get(uid) ?? []).filter(
      (ts) => ts > cutoff,
    );
    this.submissionFallbackWindows.set(uid, valid);

    const cdUntil = this.submissionFallbackCooldowns.get(uid) ?? 0;
    const pttl = cdUntil > nowMs ? cdUntil - nowMs : 0;
    if (cdUntil <= nowMs) {
      this.submissionFallbackCooldowns.delete(uid);
    }
    const blocked = pttl > 0;
    const retryAfterSeconds = blocked ? Math.ceil(pttl / 1000) : 0;
    const oldest = valid[0];
    const nextSlot = oldest
      ? Math.max(
          0,
          Math.ceil(
            (oldest + CANDIDATE_SUBMISSION_WINDOW_SECONDS * 1000 - nowMs) /
              1000,
          ),
        )
      : 0;

    return {
      maxSubmissions: CANDIDATE_SUBMISSION_MAX,
      windowSeconds: CANDIDATE_SUBMISSION_WINDOW_SECONDS,
      cooldownSeconds: CANDIDATE_SUBMISSION_COOLDOWN_SECONDS,
      activeCount: valid.length,
      remainingSubmissions: blocked
        ? 0
        : Math.max(0, CANDIDATE_SUBMISSION_MAX - valid.length),
      blocked,
      retryAfterSeconds,
      cooldownExpiresAt: blocked ? new Date(cdUntil).toISOString() : null,
      nextSlotAvailableInSeconds: Math.max(retryAfterSeconds, nextSlot),
    };
  }

  private reserveSubmissionFallbackSlot(
    uid: string,
    nowMs: number,
    token: string,
  ): CandidateSubmissionReservationResult {
    const current = this.getSubmissionFallbackStatus(uid, nowMs);
    if (current.blocked) {
      return {
        allowed: false,
        reservationToken: null,
        justTriggeredCooldown: false,
        status: current,
      };
    }

    if (current.activeCount >= CANDIDATE_SUBMISSION_MAX) {
      const expiresAtMs = nowMs + CANDIDATE_SUBMISSION_COOLDOWN_SECONDS * 1000;
      this.submissionFallbackCooldowns.set(uid, expiresAtMs);
      this.submissionFallbackWindows.delete(uid);
      return {
        allowed: false,
        reservationToken: null,
        justTriggeredCooldown: true,
        status: {
          maxSubmissions: CANDIDATE_SUBMISSION_MAX,
          windowSeconds: CANDIDATE_SUBMISSION_WINDOW_SECONDS,
          cooldownSeconds: CANDIDATE_SUBMISSION_COOLDOWN_SECONDS,
          activeCount: current.activeCount,
          remainingSubmissions: 0,
          blocked: true,
          retryAfterSeconds: CANDIDATE_SUBMISSION_COOLDOWN_SECONDS,
          cooldownExpiresAt: new Date(expiresAtMs).toISOString(),
          nextSlotAvailableInSeconds: CANDIDATE_SUBMISSION_COOLDOWN_SECONDS,
        },
      };
    }

    const entries = this.submissionFallbackWindows.get(uid) ?? [];
    entries.push(nowMs);
    this.submissionFallbackWindows.set(uid, entries);
    return {
      allowed: true,
      reservationToken: token,
      justTriggeredCooldown: false,
      status: {
        maxSubmissions: CANDIDATE_SUBMISSION_MAX,
        windowSeconds: CANDIDATE_SUBMISSION_WINDOW_SECONDS,
        cooldownSeconds: CANDIDATE_SUBMISSION_COOLDOWN_SECONDS,
        activeCount: entries.length,
        remainingSubmissions: Math.max(
          0,
          CANDIDATE_SUBMISSION_MAX - entries.length,
        ),
        blocked: false,
        retryAfterSeconds: 0,
        cooldownExpiresAt: null,
        nextSlotAvailableInSeconds: 0,
      },
    };
  }
}
