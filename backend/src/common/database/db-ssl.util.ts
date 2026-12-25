import { readFileSync } from 'fs';
import type { SslOptions } from 'mysql2';

/** CA 없이 TLS 접속(암호화만)을 허용하는 루프백 호스트 — 로컬 개발·CI 전용. */
export const LOOPBACK_DB_HOSTS = ['localhost', '127.0.0.1', '::1'];

/**
 * mysql2 pool/connection에 넘길 ssl 옵션을 만든다. mysql2 3.27부터 비TLS 접속에서
 * caching_sha2_password 전체 인증(MySQL 재시작 뒤 첫 접속 등)에 필요한 서버 공개키 조회가 기본으로
 * 막혀(PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED), DB 접속은 항상 TLS로 한다. `allowPublicKeyRetrieval`로
 * 우회하지 않는다 — 비TLS 공개키 조회는 중간자가 공개키를 바꿔치기할 수 있다.
 *
 * - CA 경로를 주면 서버 인증서 체인을 검증한다(호스트명은 보지 않음 — mysql2 기본값).
 * - CA가 없으면 루프백 호스트에서만 암호화만 하는 TLS를 허용하고, 그 밖의 호스트는 예외로 멈춘다
 *   (검증 없는 TLS로 조용히 떠서 중간자 공격을 막지 못하는 상태를 막기 위함). 백엔드 앱은
 *   `env.validation.ts`가 기동 시점에 같은 규칙으로 먼저 막고, 이 검사는 Joi 검증을 거치지 않는
 *   스크립트(fix-seed-*, E2E reset-db)까지 같은 규칙을 지키게 하는 마지막 방어선이다.
 *
 * @author trisakion
 * @param host - DB 호스트(없으면 localhost)
 * @param ca - CA 인증서 파일 경로(없거나 빈 문자열이면 루프백 전용)
 * @param caEnvName - 오류 메시지에 쓸 CA 환경 변수 이름
 */
export function resolveDbSsl(
  host: string | undefined,
  ca: string | undefined,
  caEnvName = 'DB_SSL_CA',
): SslOptions {
  if (ca) return { ca: readFileSync(ca) };
  // host 미지정은 mysql2 기본값(localhost)과 같게 본다(env.validation.ts의 DB_HOST 기본값도 localhost)
  if (!LOOPBACK_DB_HOSTS.includes(host ?? 'localhost')) {
    throw new Error(
      `${caEnvName}이(가) 없습니다. 루프백이 아닌 DB 호스트(${host})는 TLS CA가 필요합니다.`,
    );
  }
  return { rejectUnauthorized: false };
}
