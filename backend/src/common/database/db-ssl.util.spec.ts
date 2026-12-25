import { resolveDbSsl } from './db-ssl.util';

/**
 * Joi 검증을 거치지 않는 스크립트도 같은 규칙을 지키는지 — CA가 없으면 루프백만 허용.
 *
 * @author trisakion
 */
describe('resolveDbSsl', () => {
  it.each([undefined, 'localhost', '127.0.0.1', '::1'])(
    '루프백(%s)은 CA 없이 암호화만 하는 TLS를 쓴다',
    (host) => {
      expect(resolveDbSsl(host, undefined)).toEqual({
        rejectUnauthorized: false,
      });
    },
  );

  it('루프백이 아닌 호스트는 CA가 없으면 예외로 멈춘다', () => {
    expect(() => resolveDbSsl('10.0.0.5', '', 'LOG_DB_SSL_CA')).toThrow(
      'LOG_DB_SSL_CA',
    );
  });

  it('CA 경로를 주면 그 파일로 서버 인증서를 검증한다', () => {
    const ssl = resolveDbSsl('db.example.com', __filename);
    expect(Buffer.isBuffer(ssl.ca)).toBe(true);
    expect(ssl).not.toHaveProperty('rejectUnauthorized');
  });
});
