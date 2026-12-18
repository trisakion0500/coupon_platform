import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { IssueCodesDto } from '../../campaign/dto/issue-codes.dto';
import { ConfirmCouponDto } from './confirm-coupon.dto';
import { CouponCodeParamDto } from './coupon-code-param.dto';
import { ReserveCouponDto } from './reserve-coupon.dto';
import { UnconfirmedQueryDto } from './unconfirmed-query.dto';

/** 변환·검증을 거친 DTO를 돌려준다. 검증에 실패하면 null. */
const parse = <T extends object>(dto: new () => T, value: object): T | null => {
  const instance = plainToInstance(dto, value);
  return validateSync(instance).length === 0 ? instance : null;
};
const redeem = (code: string) => parse(CouponCodeParamDto, { code })?.code;
const issue = (code: string) =>
  parse(IssueCodesDto, { code_value: code })?.code_value;

const NFC = '여름쿠폰';
const NFD = NFC.normalize('NFD');
/** 스페이스, 탭, CR, LF, NBSP, NEL, EN SPACE, 줄 구분자, 전각 공백, BOM, 폭 없는 공백 */
const WHITESPACES = [...' \t\r\n\u00a0\x85\u2002\u2028\u3000\ufeff\u200b'];

describe('쿠폰 코드 입력 정책', () => {
  it.each([
    'ABCDEFGH2345', // RANDOM(하이픈 없음)
    '23A4-B7C9-DEF2', // RANDOM(하이픈)
    'WELCOME2026',
    '여름쿠폰100%/a?b#😀', // FIXED는 자유 문자열
    'x'.repeat(50),
  ])('발급 가능한 코드 %p는 발급·사용 모두 값 그대로 통과한다', (code) => {
    expect(issue(code)).toBe(code);
    expect(redeem(code)).toBe(code);
  });

  it.each(['', 'x'.repeat(51), 'A\0B', 'A\x1bB', 'A\x7fB'])(
    '길이 위반·제어문자 코드 %p는 발급·사용 모두 거부한다',
    (code) => {
      expect(issue(code)).toBeUndefined();
      expect(redeem(code)).toBeUndefined();
    },
  );

  it.each(['A B', 'AB ', ' AB', 'A\u3000B', ...WHITESPACES])(
    '발급: 공백이 든 코드 %j는 거부한다',
    (code) => {
      expect(issue(code)).toBeUndefined();
      expect(issue(`A${code}B`)).toBeUndefined();
    },
  );

  it.each(['WELCOME2026 ', ' WELCOME 2026'])(
    '사용: %j의 공백을 모두 제거한다',
    (code) => {
      expect(redeem(code)).toBe('WELCOME2026');
    },
  );

  it('사용: 모든 종류의 공백을 제거하고, 공백뿐이면 거부한다', () => {
    const spaces = WHITESPACES.join('');
    expect(redeem(`${spaces}A${spaces}B${spaces}`)).toBe('AB');
    expect(redeem(spaces)).toBeUndefined();
  });

  it('사용: 길이는 공백을 제거한 뒤에 검사한다', () => {
    const spaces = ' '.repeat(10);
    const max = 'x'.repeat(50);
    expect(redeem(`${spaces}${max}${spaces}`)).toBe(max);
    expect(redeem(`${spaces}${max} x${spaces}`)).toBeUndefined(); // 제거 후 51자
  });

  it('NFD 한글은 발급·사용 모두 NFC로 바뀌고, 길이도 NFC 기준으로 잰다', () => {
    expect(NFD).not.toBe(NFC);
    expect(issue(NFD)).toBe(NFC);
    expect(redeem(NFD)).toBe(NFC);

    const max = '쿠'.repeat(50);
    expect(issue(max.normalize('NFD'))).toBe(max);
    expect(redeem(max.normalize('NFD'))).toBe(max);
  });

  it('발급: 생략은 허용하고 문자열이 아니면 거부한다', () => {
    expect(parse(IssueCodesDto, {})).not.toBeNull();
    expect(parse(IssueCodesDto, { code_value: 123 })).toBeNull();
  });
});

describe('game_user_id 입력 검증', () => {
  it.each([ReserveCouponDto, ConfirmCouponDto, UnconfirmedQueryDto])(
    '%p: 제어문자만 거부하고 공백은 그대로 두며 생략은 허용한다',
    (dto) => {
      for (const c of ['\n', '\r', '\t', '\0', '\x1b', '\x7f', '\u2028']) {
        expect(parse<object>(dto, { game_user_id: `u${c}1` })).toBeNull();
      }
      expect(parse<object>(dto, { game_user_id: '유저 1@guild#7' })).toEqual({
        game_user_id: '유저 1@guild#7',
      });
      expect(parse<object>(dto, {})).not.toBeNull();
    },
  );
});
