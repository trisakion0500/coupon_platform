/**
 * 제어문자(C0/DEL/C1)와 유니코드 줄 구분자(U+2028/2029)를 `\uXXXX`로 바꿔, 외부 입력이 섞인
 * 문자열이 로그에서 항상 한 줄로 남게 한다(로그 인젝션 방지, 04_DEV_CONVENTIONS.md 1.1).
 * `JSON.stringify` 결과에 써도 유효한 JSON이 유지된다(DEL/C1/U+2028/2029는 그대로 남기 때문에 필요).
 */
export function escapeControlChars(text: string): string {
  return text.replace(
    /[\p{Cc}\u2028\u2029]/gu,
    (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

/** `maxLength`를 넘는 문자열을 잘라 `...(truncated)`를 붙인다. */
export function truncateForLog(text: string, maxLength: number): string {
  return text.length > maxLength
    ? `${text.slice(0, maxLength)}...(truncated)`
    : text;
}
