import { ExecutionContext } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Response } from 'express';
import { RedisService } from '../common/redis/redis.service';
import { BusinessException } from '../common/response/business.exception';
import { ResultCode } from '../common/response/result-code.enum';
import type { S2sRequest } from '../common/s2s-auth/s2s-auth.guard';
import { CouponUsageRateLimitGuard } from './coupon-usage.rate-limit.guard';
import { RateLimitLogService } from './rate-limit-log.service';

function buildConfig(overrides: Record<string, number> = {}): ConfigService {
  const values: Record<string, number> = {
    COUPON_USAGE_RATE_LIMIT_BUCKET_CAPACITY: 100,
    COUPON_USAGE_RATE_LIMIT_REFILL_PER_SEC: 1,
    COUPON_USAGE_COMPANY_RATE_LIMIT_BUCKET_CAPACITY: 100,
    COUPON_USAGE_COMPANY_RATE_LIMIT_REFILL_PER_SEC: 1,
    COUPON_USAGE_USER_RATE_LIMIT_WINDOW_SEC: 60,
    COUPON_USAGE_USER_RATE_LIMIT_MAX: 100,
    ...overrides,
  };
  return {
    getOrThrow: jest.fn((key: string) => values[key]),
  } as unknown as ConfigService;
}

/** INCR 결과를 키별로 세는 최소 Redis 대역 — SlidingWindowCounterLimiter가 쓰는 프리미티브만 흉내낸다. */
function buildRedis(isEnabled: boolean): RedisService {
  const counters = new Map<string, number>();
  return {
    isEnabled,
    get: jest.fn((key: string) =>
      Promise.resolve(counters.has(key) ? String(counters.get(key)) : null),
    ),
    incrWithExpire: jest.fn((key: string) => {
      const next = (counters.get(key) ?? 0) + 1;
      counters.set(key, next);
      return Promise.resolve(next);
    }),
  } as unknown as RedisService;
}

function buildContext(
  projectId: number,
  companyId: number,
  body: Record<string, unknown> = { game_user_id: 'player-1' },
  path = '/v1/coupons/CODE1/reserve',
): { context: ExecutionContext; setHeader: jest.Mock } {
  const setHeader = jest.fn();
  const req = {
    s2sProject: { projectId, companyId, companyCode: 'C', projectCode: 'P' },
    body,
    path,
    ip: '127.0.0.1',
    header: jest.fn().mockReturnValue(`key-${projectId}`),
  } as unknown as S2sRequest;
  const res = { setHeader } as unknown as Response;
  const context = {
    switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
  } as unknown as ExecutionContext;
  return { context, setHeader };
}

describe('CouponUsageRateLimitGuard', () => {
  let rateLimitLog: jest.Mocked<Pick<RateLimitLogService, 'record'>>;

  beforeEach(() => {
    rateLimitLog = { record: jest.fn().mockResolvedValue(undefined) };
  });

  const build = (overrides: Record<string, number>, redisEnabled = true) =>
    new CouponUsageRateLimitGuard(
      buildConfig(overrides),
      buildRedis(redisEnabled),
      rateLimitLog as unknown as RateLimitLogService,
    );

  async function expectRejected(
    guard: CouponUsageRateLimitGuard,
    context: ExecutionContext,
  ): Promise<void> {
    await expect(guard.canActivate(context)).rejects.toMatchObject({
      resultCode: ResultCode.RATE_LIMIT_EXCEEDED,
    });
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      BusinessException,
    );
  }

  it('모든 한도 이내면 통과하고 로그를 남기지 않는다', async () => {
    const guard = build({});
    await expect(guard.canActivate(buildContext(1, 7).context)).resolves.toBe(
      true,
    );
    expect(rateLimitLog.record).not.toHaveBeenCalled();
  });

  it('프로젝트 한도 초과 시 429 + Retry-After + PROJECT 스코프 로그(인증된 id로 기록)', async () => {
    const guard = build({ COUPON_USAGE_RATE_LIMIT_BUCKET_CAPACITY: 1 });
    await guard.canActivate(buildContext(1, 7).context);

    const { context, setHeader } = buildContext(1, 7);
    await expectRejected(guard, context);
    expect(setHeader).toHaveBeenCalledWith('Retry-After', expect.any(String));
    expect(rateLimitLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        limitScope: 'PROJECT',
        action: 'RESERVE',
        apiKey: 'key-1',
        projectId: 1,
        companyId: 7,
        gameUserId: null,
      }),
    );
  });

  it.each([
    ['/v1/coupons/CODE1/reserve/', 'RESERVE'],
    ['/v1/coupons/reserve/confirm', 'CONFIRM'],
    ['/v1/coupons/CODE1/confirm/', 'CONFIRM'],
  ])('로그 action 판별: %s → %s', async (path, action) => {
    const guard = build({ COUPON_USAGE_RATE_LIMIT_BUCKET_CAPACITY: 1 });
    await guard.canActivate(buildContext(1, 7, undefined, path).context);
    await expect(
      guard.canActivate(buildContext(1, 7, undefined, path).context),
    ).rejects.toBeInstanceOf(BusinessException);
    expect(rateLimitLog.record).toHaveBeenCalledWith(
      expect.objectContaining({ action }),
    );
  });

  it('같은 회사의 다른 프로젝트끼리 회사 버킷을 공유해 합산 초과 시 COMPANY 스코프로 거부', async () => {
    const guard = build({ COUPON_USAGE_COMPANY_RATE_LIMIT_BUCKET_CAPACITY: 2 });
    await guard.canActivate(buildContext(1, 7).context);
    await guard.canActivate(buildContext(2, 7).context);

    await expectRejected(guard, buildContext(1, 7).context);
    expect(rateLimitLog.record).toHaveBeenCalledWith(
      expect.objectContaining({ limitScope: 'COMPANY', companyId: 7 }),
    );

    // 다른 회사는 영향 없음
    await expect(guard.canActivate(buildContext(3, 8).context)).resolves.toBe(
      true,
    );
  });

  it('유저 한도 초과 시 USER 스코프로 거부하고 game_user_id를 기록한다', async () => {
    const guard = build({ COUPON_USAGE_USER_RATE_LIMIT_MAX: 1 });
    await guard.canActivate(buildContext(1, 7).context);

    await expectRejected(guard, buildContext(1, 7).context);
    expect(rateLimitLog.record).toHaveBeenCalledWith(
      expect.objectContaining({ limitScope: 'USER', gameUserId: 'player-1' }),
    );
  });

  it('유저 단계에서 거부되면 프로젝트·회사 토큰을 돌려줘, 한 유저의 폭주가 다른 유저·프로젝트를 막지 않는다', async () => {
    const guard = build({
      COUPON_USAGE_RATE_LIMIT_BUCKET_CAPACITY: 2,
      COUPON_USAGE_COMPANY_RATE_LIMIT_BUCKET_CAPACITY: 2,
      COUPON_USAGE_USER_RATE_LIMIT_MAX: 1,
    });
    const abuser = { game_user_id: 'abuser' };

    await guard.canActivate(buildContext(1, 7, abuser).context); // 프로젝트 1·회사 1 남음
    for (let i = 0; i < 5; i++) {
      await expect(
        guard.canActivate(buildContext(1, 7, abuser).context),
      ).rejects.toMatchObject({ resultCode: ResultCode.RATE_LIMIT_EXCEEDED });
    }

    // refund가 없으면 위 거부 5건이 버킷을 다 깎아 아래 두 요청이 429가 된다.
    await expect(
      guard.canActivate(buildContext(2, 7, { game_user_id: 'other' }).context),
    ).resolves.toBe(true); // 같은 회사 다른 프로젝트
    await expect(
      guard.canActivate(buildContext(1, 8, { game_user_id: 'other' }).context),
    ).resolves.toBe(true); // 같은 프로젝트 다른 유저(회사 버킷은 별개로 두어 프로젝트 버킷만 확인)
    expect(rateLimitLog.record).toHaveBeenCalledTimes(5);
    expect(rateLimitLog.record).toHaveBeenLastCalledWith(
      expect.objectContaining({ limitScope: 'USER', gameUserId: 'abuser' }),
    );
  });

  it('회사 단계에서 거부되면 프로젝트 토큰을 돌려준다', async () => {
    const guard = build({
      COUPON_USAGE_RATE_LIMIT_BUCKET_CAPACITY: 2,
      COUPON_USAGE_COMPANY_RATE_LIMIT_BUCKET_CAPACITY: 1,
    });
    await guard.canActivate(buildContext(1, 7).context); // 프로젝트 1 남음, 회사 0
    for (let i = 0; i < 3; i++) {
      await expect(
        guard.canActivate(buildContext(1, 7).context),
      ).rejects.toMatchObject({ resultCode: ResultCode.RATE_LIMIT_EXCEEDED });
    }
    // 거부가 전부 COMPANY로 기록되고(프로젝트 버킷이 깎였다면 PROJECT로 바뀐다), 프로젝트 토큰이 남아 있다.
    expect(rateLimitLog.record.mock.calls.map(([p]) => p.limitScope)).toEqual([
      'COMPANY',
      'COMPANY',
      'COMPANY',
    ]);
    await expect(guard.canActivate(buildContext(1, 8).context)).resolves.toBe(
      true,
    );
  });

  it('game_user_id가 100자를 넘으면 유저 단계를 건너뛴다(검증은 뒤 ValidationPipe 몫)', async () => {
    const guard = build({ COUPON_USAGE_USER_RATE_LIMIT_MAX: 1 });
    const longId = { game_user_id: 'x'.repeat(101) };
    for (let i = 0; i < 3; i++) {
      await expect(
        guard.canActivate(buildContext(1, 7, longId).context),
      ).resolves.toBe(true);
    }
  });

  it('REDIS_ENABLED=false거나 game_user_id가 없으면 유저 단계는 건너뛴다', async () => {
    const noRedis = build({ COUPON_USAGE_USER_RATE_LIMIT_MAX: 1 }, false);
    for (let i = 0; i < 3; i++) {
      await expect(
        noRedis.canActivate(buildContext(1, 7).context),
      ).resolves.toBe(true);
    }

    const noUser = build({ COUPON_USAGE_USER_RATE_LIMIT_MAX: 1 });
    for (let i = 0; i < 3; i++) {
      await expect(
        noUser.canActivate(buildContext(1, 7, {}).context),
      ).resolves.toBe(true);
    }
  });
});
