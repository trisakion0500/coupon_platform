import { applyDecorators } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { Length, Matches } from 'class-validator';
import { NoControlChars } from './no-control-chars.validator';

/**
 * 모든 공백 문자 — JS `\s`(전각 공백 U+3000, NBSP, BOM 포함)와 유니코드 White_Space에, 화면에
 * 안 보여 복사·붙여넣기로 섞이기 쉬운 폭 없는 공백(U+200B)을 더한 것.
 */
const WHITESPACE = '[\\s\\p{White_Space}\\u200B]';
const ALL_WHITESPACE = new RegExp(WHITESPACE, 'gu');
const HAS_NO_WHITESPACE = new RegExp(`^(?!.*${WHITESPACE}).*$`, 'su');

const toNfc = (text: string): string => text.normalize('NFC');

const transformString = (fn: (text: string) => string) =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? fn(value) : value,
  );

/**
 * 발급용 쿠폰 코드: NFC로 정규화해 저장하고, 공백이 하나라도 있으면 거부한다(19_CAMPAIGN_API.md 3.1).
 *
 * @author trisakion
 */
export const IssuedCouponCode = () =>
  applyDecorators(
    transformString(toNfc),
    Length(1, 50),
    NoControlChars(),
    Matches(HAS_NO_WHITESPACE, {
      message: '$property must not contain whitespace',
    }),
  );

/**
 * 사용용 쿠폰 코드: 발급된 코드에는 공백이 없으므로, 유저가 실수로 넣은 공백을 모두 지우고 NFC로
 * 정규화한 값을 검증·조회·기록에 쓴다(20_COUPON_USAGE_API.md 1.4).
 *
 * @author trisakion
 */
export const RedeemedCouponCode = () =>
  applyDecorators(
    transformString((text) => toNfc(text.replace(ALL_WHITESPACE, ''))),
    Length(1, 50),
    NoControlChars(),
  );
