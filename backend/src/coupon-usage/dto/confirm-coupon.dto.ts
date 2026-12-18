import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { NoControlChars } from '../../common/validators/no-control-chars.validator';

/**
 * POST /v1/coupons/{code}/confirm 요청 바디. 20_COUPON_USAGE_API.md 2.2 Validation.
 *
 * `game_user_id`에 `@IsOptional()`을 붙인 이유는 `reserve-coupon.dto.ts`와 동일 —
 * `CouponUsageService.confirm`이 누락 체크를 명시적으로 수행해 30001을 정확히 반환한다.
 *
 * @author trisakion
 */
export class ConfirmCouponDto {
  @ApiProperty({ description: '게임 유저 ID', example: 'player_1001' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  @NoControlChars()
  game_user_id?: string;

  @ApiPropertyOptional({
    description:
      'reserve 응답의 사용 이력 ID. 지정하면 코드·유저까지 일치하는 그 기록만 처리한다(불일치 시 31006). 유저당 사용한도가 2 이상인 캠페인은 반드시 지정해야 한다',
    example: 5001,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  coupon_code_usage_id?: number;
}
