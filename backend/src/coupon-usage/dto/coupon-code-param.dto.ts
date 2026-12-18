import { ApiProperty } from '@nestjs/swagger';
import { RedeemedCouponCode } from '../../common/validators/coupon-code.validator';

/**
 * POST /v1/coupons/{code}/reserve|confirm 경로 파라미터. 20_COUPON_USAGE_API.md 1.4.
 *
 * FIXED 코드는 관리자가 자유 문자열(한글 포함)로 발급하므로 영문/숫자로 좁히면 안 된다.
 *
 * @author trisakion
 */
export class CouponCodeParamDto {
  @ApiProperty({
    description: '쿠폰 코드(공백은 모두 제거하고 NFC로 정규화해 처리)',
    example: '23A4-B7C9-DEF2',
  })
  @RedeemedCouponCode()
  code!: string;
}
