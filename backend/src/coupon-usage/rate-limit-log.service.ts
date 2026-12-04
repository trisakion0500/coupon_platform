import { Injectable } from '@nestjs/common';
import { LogSpExecutorService } from '../common/database/log-sp-executor.service';

export type RateLimitScope = 'PROJECT' | 'USER' | 'COMPANY';
type RateLimitAction = 'RESERVE' | 'CONFIRM';

/** log_coupon_rate_limit.limit_scope 코드값 */
const LIMIT_SCOPE_CODE: Record<RateLimitScope, number> = {
  PROJECT: 10,
  USER: 20,
  COMPANY: 30,
};

interface RateLimitLogParams {
  limitScope: RateLimitScope;
  action: RateLimitAction;
  /** 요청 헤더 X-API-Key 원문(S2sAuthGuard가 검증한 값) */
  apiKey: string;
  projectId: number;
  companyId: number;
  /** USER 스코프에서만 값 존재, PROJECT/COMPANY 스코프는 항상 null */
  gameUserId: string | null;
  retryAfterSec: number;
  callerIp: string | null;
}

/**
 * `log_coupon_rate_limit` 적재 래퍼. `CouponUsageRateLimitGuard`가 429를 반환할 때
 * fire-and-forget으로 호출한다(`AuditLogService.record`와 동일 패턴) — 429 응답 자체는 이 호출을
 * 기다리지 않는다. 리미터가 `S2sAuthGuard` 뒤에서 돌기 때문에 project_id/company_id는 항상
 * 인증된 값으로 채워진다.
 *
 * @author trisakion
 */
@Injectable()
export class RateLimitLogService {
  constructor(private readonly logSpExecutor: LogSpExecutorService) {}

  async record(params: RateLimitLogParams): Promise<void> {
    await this.logSpExecutor.logCall('SP_LOG_COUPON_RATE_LIMIT_CREATE', [
      LIMIT_SCOPE_CODE[params.limitScope],
      params.action === 'RESERVE' ? 10 : 20,
      params.apiKey,
      params.projectId,
      params.companyId,
      params.gameUserId,
      params.retryAfterSec,
      params.callerIp,
    ]);
  }
}
