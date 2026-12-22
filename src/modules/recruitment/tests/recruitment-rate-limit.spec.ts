import { Types } from 'mongoose';
import { AppError } from '../../../common/errors/app-error';
import { RecruitmentRateLimitService } from '../services/recruitment-rate-limit.service';

describe('RecruitmentRateLimitService (3 calls / 5 min + 2 min cooldown)', () => {
  const exec1Id = new Types.ObjectId().toString();
  const exec2Id = new Types.ObjectId().toString();

  function buildSettingsModelMock(overrides?: {
    maxCalls?: number;
    windowSeconds?: number;
    cooldownSeconds?: number;
  }) {
    const leanValue = {
      callRateLimitMaxCalls: overrides?.maxCalls ?? 3,
      callRateLimitWindowSeconds: overrides?.windowSeconds ?? 300,
      callRateLimitCooldownSeconds: overrides?.cooldownSeconds ?? 120,
    };
    return {
      findOne: jest.fn().mockReturnValue({
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue(leanValue),
        }),
      }),
    };
  }

  /**
   * Simulates atomic Redis Lua eval semantics in-memory so we verify exact
   * Lua script invocation keys/args, concurrency serialization, cooldown TTL,
   * rolling window expiration, and slot release for failed requests.
   */
  function buildRedisServiceMock() {
    const sortedSets = new Map<
      string,
      Array<{ score: number; member: string }>
    >();
    const cooldowns = new Map<string, number>();

    const evalMock = jest.fn(
      (
        script: string,
        _numKeys: number,
        zKey: string,
        cdKey: string,
        nowStr: string,
        windowStr: string,
        arg3?: string,
        arg4?: string,
        arg5?: string,
      ) => {
        const nowMs = Number(nowStr);
        const windowMs = Number(windowStr);
        const cutoff = nowMs - windowMs;

        const existingCdExp = cooldowns.get(cdKey);
        const cdTtl =
          existingCdExp && existingCdExp > nowMs
            ? Math.ceil((existingCdExp - nowMs) / 1000)
            : 0;

        if (
          script.includes('LUA_GET_CALL_STATUS') ||
          script.includes('LUA_GET_SUBMISSION_STATUS') ||
          arg5 === undefined
        ) {
          const isMs = script.includes('PTTL');
          const cdVal =
            existingCdExp && existingCdExp > nowMs
              ? isMs
                ? existingCdExp - nowMs
                : cdTtl
              : 0;
          const filtered = (sortedSets.get(zKey) ?? []).filter(
            (e) => e.score > cutoff,
          );
          sortedSets.set(zKey, filtered);
          const nextSlotSec =
            filtered.length > 0 && filtered[0].score + windowMs > nowMs
              ? Math.ceil((filtered[0].score + windowMs - nowMs) / 1000)
              : 0;
          return [cdVal, filtered.length, nextSlotSec];
        }

        const isMs = script.includes('PTTL');
        const cooldownSec = Number(arg3);
        const maxCalls = Number(arg4);
        const memberId = arg5;

        if (cdTtl > 0) {
          const pttl = existingCdExp ? existingCdExp - nowMs : cdTtl * 1000;
          return [
            0,
            isMs ? pttl : cdTtl,
            (sortedSets.get(zKey) ?? []).length,
            0,
          ];
        }

        const filtered = (sortedSets.get(zKey) ?? []).filter(
          (e) => e.score > cutoff,
        );
        if (filtered.length >= maxCalls) {
          cooldowns.set(cdKey, nowMs + cooldownSec * 1000);
          if (isMs) {
            sortedSets.delete(zKey);
          } else {
            sortedSets.set(zKey, filtered);
          }
          return [
            0,
            isMs ? cooldownSec * 1000 : cooldownSec,
            filtered.length,
            1,
          ];
        }

        filtered.push({ score: nowMs, member: memberId });
        sortedSets.set(zKey, filtered);
        return [1, 0, filtered.length, 0];
      },
    );

    const zremMock = jest.fn((zKey: string, member: string) => {
      const current = sortedSets.get(zKey) ?? [];
      sortedSets.set(
        zKey,
        current.filter((e) => e.member !== member),
      );
      return Promise.resolve(1);
    });

    return {
      sortedSets,
      cooldowns,
      service: {
        getClient: jest.fn().mockReturnValue({
          eval: evalMock,
          zrem: zremMock,
        }),
      },
      evalMock,
      zremMock,
    };
  }

  it('allows 3 calls per executive, triggers 120s cooldown on 4th, and isolates other executives', async () => {
    const redisMock = buildRedisServiceMock();
    const svc = new RecruitmentRateLimitService(
      buildSettingsModelMock() as never,
      redisMock.service as never,
    );

    const r1 = await svc.reserveAttempt(exec1Id);
    const r2 = await svc.reserveAttempt(exec1Id);
    const r3 = await svc.reserveAttempt(exec1Id);
    expect(r1.allowed).toBe(true);
    expect(r2.allowed).toBe(true);
    expect(r3.allowed).toBe(true);
    expect(r3.status.remainingCalls).toBe(0);

    // 4th attempt triggers 120-second cooldown
    const r4 = await svc.reserveAttempt(exec1Id);
    expect(r4.allowed).toBe(false);
    expect(r4.justTriggeredCooldown).toBe(true);
    expect(r4.status.isInCooldown).toBe(true);
    expect(r4.status.remainingCooldownSeconds).toBe(120);

    const httpErr = svc.buildRateLimitError(r4.status);
    expect(httpErr).toBeInstanceOf(AppError);
    expect(httpErr.statusCode).toBe(429);

    // Different Executive has independent quota
    const otherExec = await svc.reserveAttempt(exec2Id);
    expect(otherExec.allowed).toBe(true);
    expect(otherExec.status.activeCount).toBe(1);
  });

  it('releases reserved slot when downstream persistence fails so failed attempts do not consume quota', async () => {
    const redisMock = buildRedisServiceMock();
    const svc = new RecruitmentRateLimitService(
      buildSettingsModelMock() as never,
      redisMock.service as never,
    );

    const res = await svc.reserveAttempt(exec1Id);
    expect(res.allowed).toBe(true);
    expect((await svc.getStatus(exec1Id)).activeCount).toBe(1);

    await svc.releaseReservation(exec1Id, res.reservationToken);
    expect((await svc.getStatus(exec1Id)).activeCount).toBe(0);
    expect((await svc.getStatus(exec1Id)).remainingCalls).toBe(3);
  });

  it('supports Super Admin configurable rate limits and concurrent calls across tabs in fallback mode', async () => {
    const svc = new RecruitmentRateLimitService(
      buildSettingsModelMock({
        maxCalls: 3,
        windowSeconds: 300,
        cooldownSeconds: 120,
      }) as never,
      undefined, // verify in-process fallback when Redis is unavailable
    );

    const concurrent = await Promise.all([
      svc.reserveAttempt(exec1Id),
      svc.reserveAttempt(exec1Id),
      svc.reserveAttempt(exec1Id),
      svc.reserveAttempt(exec1Id),
      svc.reserveAttempt(exec1Id),
    ]);

    const allowedCount = concurrent.filter((c) => c.allowed).length;
    const blocked = concurrent.filter((c) => !c.allowed);

    expect(allowedCount).toBe(3);
    expect(blocked.length).toBe(2);
    expect(blocked[0].status.remainingCooldownSeconds).toBe(120);
  });

  it('rechecks rolling 5-minute window after cooldown expires if 3 calls remain inside window', async () => {
    jest.useFakeTimers();
    const base = new Date('2026-06-01T10:00:00.000Z').getTime();
    jest.setSystemTime(base);

    const svc = new RecruitmentRateLimitService(
      buildSettingsModelMock({
        maxCalls: 3,
        windowSeconds: 300,
        cooldownSeconds: 120,
      }) as never,
      undefined,
    );

    expect((await svc.reserveAttempt(exec1Id)).allowed).toBe(true);
    expect((await svc.reserveAttempt(exec1Id)).allowed).toBe(true);
    expect((await svc.reserveAttempt(exec1Id)).allowed).toBe(true);

    // Trigger cooldown at t=0
    const fourth = await svc.reserveAttempt(exec1Id);
    expect(fourth.allowed).toBe(false);
    expect(fourth.status.remainingCooldownSeconds).toBe(120);

    // Advance 121s (cooldown expired, still inside 300s rolling window)
    jest.setSystemTime(base + 121_000);
    const afterCooldown = await svc.reserveAttempt(exec1Id);
    expect(afterCooldown.allowed).toBe(false);
    expect(afterCooldown.justTriggeredCooldown).toBe(true);

    // Advance past 300s rolling window AND 120s cooldown
    jest.setSystemTime(base + 450_000);
    const recovered = await svc.reserveAttempt(exec1Id);
    expect(recovered.allowed).toBe(true);

    jest.useRealTimers();
  });

  describe('Candidate Submission 3-per-5m Limit & Mandatory 250s Cooldown', () => {
    it('allows 3 candidate submissions in 5m, triggers 250s cooldown on 4th, never resets cooldown on retry, recovers after 250s, and isolates executives', async () => {
      jest.useFakeTimers();
      const base = new Date('2026-06-01T10:00:00.000Z').getTime();
      jest.setSystemTime(base);

      const redisMock = buildRedisServiceMock();
      const svc = new RecruitmentRateLimitService(
        buildSettingsModelMock() as never,
        redisMock.service as never,
      );

      expect(
        (await svc.reserveCandidateSubmissionAttempt(exec1Id)).allowed,
      ).toBe(true);
      expect(
        (await svc.reserveCandidateSubmissionAttempt(exec1Id)).allowed,
      ).toBe(true);
      expect(
        (await svc.reserveCandidateSubmissionAttempt(exec1Id)).allowed,
      ).toBe(true);

      // 4th submission at t=+10s triggers mandatory 250s cooldown
      jest.setSystemTime(base + 10_000);
      const fourth = await svc.reserveCandidateSubmissionAttempt(exec1Id);
      expect(fourth.allowed).toBe(false);
      expect(fourth.justTriggeredCooldown).toBe(true);
      expect(fourth.status.blocked).toBe(true);
      expect(fourth.status.retryAfterSeconds).toBe(250);
      expect(fourth.status.cooldownExpiresAt).toBe(
        new Date(base + 260_000).toISOString(),
      );

      // AppError carries structured blocked, retryAfterSeconds & cooldownExpiresAt
      const err = svc.buildCandidateSubmissionRateLimitError(fourth.status);
      expect(err).toBeInstanceOf(AppError);
      expect(err.details).toMatchObject({
        blocked: true,
        retryAfterSeconds: 250,
        cooldownExpiresAt: new Date(base + 260_000).toISOString(),
      });

      // Retry after 50s stays blocked and NEVER extends original expiry
      jest.setSystemTime(base + 60_000);
      const retry = await svc.reserveCandidateSubmissionAttempt(exec1Id);
      expect(retry.allowed).toBe(false);
      expect(retry.justTriggeredCooldown).toBe(false);
      expect(retry.status.blocked).toBe(true);
      expect(retry.status.retryAfterSeconds).toBe(200);
      expect(retry.status.cooldownExpiresAt).toBe(
        new Date(base + 260_000).toISOString(),
      );

      // Refresh check from another tab/page reads persistent status
      const refreshedStatus = await svc.getCandidateSubmissionStatus(exec1Id);
      expect(refreshedStatus.blocked).toBe(true);
      expect(refreshedStatus.retryAfterSeconds).toBe(200);

      // Other HR Executive has independent counter
      const exec2Res = await svc.reserveCandidateSubmissionAttempt(exec2Id);
      expect(exec2Res.allowed).toBe(true);

      // Once 250s cooldown expires at t=261s, submission succeeds immediately
      jest.setSystemTime(base + 261_000);
      const afterExpiry = await svc.reserveCandidateSubmissionAttempt(exec1Id);
      expect(afterExpiry.allowed).toBe(true);
      expect(afterExpiry.status.blocked).toBe(false);

      jest.useRealTimers();
    });

    it('prevents concurrent parallel candidate submissions from bypassing 3-slot limit', async () => {
      const svc = new RecruitmentRateLimitService(
        buildSettingsModelMock() as never,
        undefined,
      );

      const results = await Promise.all([
        svc.reserveCandidateSubmissionAttempt(exec1Id),
        svc.reserveCandidateSubmissionAttempt(exec1Id),
        svc.reserveCandidateSubmissionAttempt(exec1Id),
        svc.reserveCandidateSubmissionAttempt(exec1Id),
        svc.reserveCandidateSubmissionAttempt(exec1Id),
      ]);

      expect(results.filter((r) => r.allowed)).toHaveLength(3);
      const blocked = results.filter((r) => !r.allowed);
      expect(blocked).toHaveLength(2);
      expect(blocked[0].status.blocked).toBe(true);
      expect(blocked[0].status.retryAfterSeconds).toBe(250);
    });
  });
});
