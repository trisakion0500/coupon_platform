import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Response } from 'express';
import { RedisService } from '../common/redis/redis.service';
import { BusinessException } from '../common/response/business.exception';
import { ResultCode } from '../common/response/result-code.enum';
import type { S2sRequest } from '../common/s2s-auth/s2s-auth.guard';
import { RateLimitLogService, RateLimitScope } from './rate-limit-log.service';
import { SlidingWindowCounterLimiter } from './sliding-window-counter-limiter';
import { TokenBucketLimiter } from './token-bucket-limiter';

/**
 * reserve/confirm DTO의 `game_user_id` `@MaxLength(100)`과 같은 값. 가드는 ValidationPipe보다
 * 먼저 돌아 검증 전 값을 보므로, 이를 넘는 값은 유저 단계를 건너뛴다 — 어차피 뒤에서 형식 오류로
 * 거부되고, 그대로 두면 429 이력 INSERT가 `log_coupon_rate_limit.game_user_id`(VARCHAR(100))
 * 길이 초과로 조용히 실패한다.
 */
const GAME_USER_ID_MAX_LENGTH = 100;

/**
 * 09_AUTH_SECURITY.md 2.8: reserve/confirm 요청 제한. **반드시 `S2sAuthGuard` 다음에** 건다
 * (`@UseGuards(S2sAuthGuard, CouponUsageRateLimitGuard)`) — 서명이 검증된 요청만 버킷을 소모해야
 * 남의 API Key(식별자라 노출될 수 있음)만으로 다른 프로젝트·회사의 한도를 소진시키는 공격이
 * 불가능하다. 버킷 키도 헤더 원문이 아니라 가드가 인증한 `project_id`/`company_id`를 쓴다.
 *
 * 세 단계를 값싼 순서대로 검사하고, 처음 걸린 단계에서 429(40001) + `Retry-After`로 거부한다.
 * 1. 프로젝트 단위(2.8.1) — in-memory 토큰 버킷, 인프라 보호
 * 2. 회사 단위(2.8.5) — in-memory 토큰 버킷, 소속 전 프로젝트 합산 상한
 * 3. 유저 단위(2.8.2) — Redis 슬라이딩 윈도우 카운터, 공유 버킷 소진 방지(2차 방어).
 *    `REDIS_ENABLED=false`거나 바디에 `game_user_id`가 없으면(또는 100자 초과면) 건너뛴다.
 *
 * **뒤 단계에서 거부되면 앞 단계에서 소모한 토큰을 돌려준다(refund)**. 돌려주지 않으면 유저 한도에
 * 걸린 한 유저의 반복 요청이 프로젝트·회사 버킷을 계속 깎아, 같은 프로젝트의 다른 유저는 물론
 * 같은 회사의 다른 프로젝트까지 429를 받게 된다. 유저 카운트는 프로젝트·회사를 통과한 요청만 올라가
 * 프로젝트·회사 초과가 유저 카운트에 억울하게 쌓이지도 않는다. 유저 확인(Redis `await`) 동안은
 * 토큰을 빌려 쓴 상태라 버킷 경계에서 다른 요청이 잠깐 거부될 수 있으나, 묶이는 양이
 * "동시 요청 수 × Redis 응답 시간" 수준이라 무시한다. 프로젝트/회사 소모와 refund 사이에 다른
 * 요청이 끼어드는 일은 없다(`await` 없는 동기 구간).
 *
 * in-memory 버킷은 스케일아웃 시 인스턴스별로 나뉘어 실효 한도가 인스턴스 수배로 늘어나는 한계를
 * 감수한다(README "한계 및 개선 과제").
 *
 * @author trisakion
 */
@Injectable()
export class CouponUsageRateLimitGuard implements CanActivate {
  private readonly projectLimiter: TokenBucketLimiter;
  private readonly companyLimiter: TokenBucketLimiter;
  private readonly userLimiter: SlidingWindowCounterLimiter;

  constructor(
    configService: ConfigService,
    private readonly redisService: RedisService,
    private readonly rateLimitLog: RateLimitLogService,
  ) {
    this.projectLimiter = new TokenBucketLimiter(
      configService.getOrThrow<number>(
        'COUPON_USAGE_RATE_LIMIT_BUCKET_CAPACITY',
      ),
      configService.getOrThrow<number>(
        'COUPON_USAGE_RATE_LIMIT_REFILL_PER_SEC',
      ),
    );
    this.companyLimiter = new TokenBucketLimiter(
      configService.getOrThrow<number>(
        'COUPON_USAGE_COMPANY_RATE_LIMIT_BUCKET_CAPACITY',
      ),
      configService.getOrThrow<number>(
        'COUPON_USAGE_COMPANY_RATE_LIMIT_REFILL_PER_SEC',
      ),
    );
    this.userLimiter = new SlidingWindowCounterLimiter(
      redisService,
      configService.getOrThrow<number>(
        'COUPON_USAGE_USER_RATE_LIMIT_WINDOW_SEC',
      ),
      configService.getOrThrow<number>('COUPON_USAGE_USER_RATE_LIMIT_MAX'),
    );
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const req = http.getRequest<S2sRequest>();
    const res = http.getResponse<Response>();
    // S2sAuthGuard가 먼저 통과시켰다면 항상 존재한다 — 없으면 가드 순서가 잘못 걸린 것.
    const { projectId, companyId } = req.s2sProject!;

    const projectKey = String(projectId);
    const companyKey = String(companyId);

    const project = this.projectLimiter.tryConsume(projectKey);
    if (!project.allowed) {
      this.reject(req, res, 'PROJECT', project.retryAfterSec, null);
    }

    const company = this.companyLimiter.tryConsume(companyKey);
    if (!company.allowed) {
      this.projectLimiter.refund(projectKey);
      this.reject(req, res, 'COMPANY', company.retryAfterSec, null);
    }

    const gameUserId = (req.body as { game_user_id?: unknown } | undefined)
      ?.game_user_id;
    if (
      this.redisService.isEnabled &&
      typeof gameUserId === 'string' &&
      gameUserId.length > 0 &&
      gameUserId.length <= GAME_USER_ID_MAX_LENGTH
    ) {
      const user = await this.userLimiter.tryConsume(
        `${projectId}:${gameUserId}`,
      );
      if (!user.allowed) {
        this.projectLimiter.refund(projectKey);
        this.companyLimiter.refund(companyKey);
        this.reject(req, res, 'USER', user.retryAfterSec, gameUserId);
      }
    }

    return true;
  }

  /** 429 응답(`Retry-After` 헤더 + 40001)을 만들고 초과 이력을 fire-and-forget으로 남긴다. */
  private reject(
    req: S2sRequest,
    res: Response,
    limitScope: RateLimitScope,
    retryAfterSec: number,
    gameUserId: string | null,
  ): never {
    res.setHeader('Retry-After', String(retryAfterSec));
    void this.rateLimitLog.record({
      limitScope,
      // 끝 슬래시(`.../reserve/`)도 같은 라우트로 매칭되므로 함께 허용한다.
      action: /\/reserve\/?$/.test(req.path) ? 'RESERVE' : 'CONFIRM',
      apiKey: req.header('X-API-Key')!,
      projectId: req.s2sProject!.projectId,
      companyId: req.s2sProject!.companyId,
      gameUserId,
      retryAfterSec,
      callerIp: req.ip ?? null,
    });
    throw new BusinessException(ResultCode.RATE_LIMIT_EXCEEDED);
  }
}
