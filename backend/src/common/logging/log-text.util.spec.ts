import { escapeControlChars, truncateForLog } from './log-text.util';

describe('escapeControlChars', () => {
  it('제어문자와 줄 구분자를 \\uXXXX로 바꾸고 나머지는 그대로 둔다', () => {
    expect(
      escapeControlChars('쿠폰 A\r\n\0\x1b\x7f\x85\x9b\u2028\u2029-😀'),
    ).toBe(
      '쿠폰 A\\u000d\\u000a\\u0000\\u001b\\u007f\\u0085\\u009b\\u2028\\u2029-😀',
    );
  });

  it('JSON 문자열에 적용해도 원래 값을 복원할 수 있다', () => {
    const value = { code: 'A\r\n\x7f\x9b\u2028"\\' };
    expect(JSON.parse(escapeControlChars(JSON.stringify(value)))).toEqual(
      value,
    );
  });
});

describe('truncateForLog', () => {
  it('최대 길이를 넘을 때만 잘라 표시를 붙인다', () => {
    expect(truncateForLog('abc', 3)).toBe('abc');
    expect(truncateForLog('abcd', 3)).toBe('abc...(truncated)');
  });
});
