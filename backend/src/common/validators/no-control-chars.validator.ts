import { Matches } from 'class-validator';

/**
 * 제어문자(줄바꿈/탭/NUL/DEL/C1 등)와 유니코드 줄 구분자(U+2028/2029)가 든 문자열을 거부한다.
 * 한글·공백·기호처럼 눈에 보이는 문자는 제한하지 않는다(10_API_COMMON.md 7장).
 *
 * @author trisakion
 */
export const NoControlChars = () =>
  Matches(/^[^\p{Cc}\u2028\u2029]*$/u, {
    message: '$property must not contain control characters',
  });
