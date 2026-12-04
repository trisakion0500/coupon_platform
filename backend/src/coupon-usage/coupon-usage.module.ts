import { Module } from '@nestjs/common';
import { S2sAuthModule } from '../common/s2s-auth/s2s-auth.module';
import { CouponUsageController } from './coupon-usage.controller';
import { CouponUsageService } from './coupon-usage.service';
import { RateLimitLogService } from './rate-limit-log.service';

/**
 * 20_COUPON_USAGE_API.md 2~3장 도메인 모듈 — reserve/confirm + 미컨슘 조회 3개 S2S 엔드포인트.
 * reserve/confirm의 요청 제한은 `S2sAuthGuard` 다음에 거는 `CouponUsageRateLimitGuard`가 담당한다.
 *
 * @author trisakion
 */
@Module({
  imports: [S2sAuthModule],
  controllers: [CouponUsageController],
  // CouponUsageRateLimitGuard는 providers에 두지 않는다 — `@UseGuards`가 모듈 단위로 별도 인스턴스를
  // 만들어 쓰므로, 여기 넣으면 버킷을 따로 가진 쓰이지 않는 인스턴스가 하나 더 생길 뿐이다.
  providers: [CouponUsageService, RateLimitLogService],
})
export class CouponUsageModule {}
