import { existsSync, readFileSync } from 'fs';
import { join } from 'path';

const BACKEND_DIR = join(__dirname, '..', '..');

/** `.env` 파일을 최소한으로 파싱한다(dotenv를 새 의존성으로 추가하지 않는다). 없으면 빈 객체. */
function parseEnvFile(path: string): Record<string, string> {
  if (!existsSync(path)) return {};
  const content = readFileSync(path, 'utf8');
  const env: Record<string, string> = {};
  for (const line of content.split('\n')) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (match) env[match[1]] = match[2];
  }
  return env;
}

/**
 * E2E 전용 환경변수 병합 — `.env`를 기본값으로 깔고 `.env.test`(있으면)가 그 위를 덮어쓴다.
 * `.env.test`는 DB 접속 정보(`DB_*`/`LOG_DB_*`)와 `REDIS_KEY_PREFIX`만 담아 개발 환경과 분리하며,
 * JWT_SECRET/ENCRYPTION_KEY 등 나머지는 항상 `.env`를 그대로 재사용한다 — `.env.test`가 없으면
 * `.env`만 남아 개발 DB를 가리키게 되며, 이때 리셋은 `assertE2eDatabase`가 막는다.
 *
 * @author trisakion
 */
export function loadE2eEnv(): Record<string, string> {
  const base = parseEnvFile(join(BACKEND_DIR, '.env'));
  const override = parseEnvFile(join(BACKEND_DIR, '.env.test'));
  return { ...base, ...override };
}

/** 리셋을 허용하는 DB 호스트. E2E DB를 docker compose로 띄우게 되면 그 서비스명을 여기에 추가한다. */
const ALLOWED_DB_HOSTS = ['localhost', '127.0.0.1', '::1'];

/**
 * 메인/로그 DB가 모두 허용된 호스트의 `_e2e`로 끝나는 DB가 아니면 예외를 던진다. 개발 DB 이름과
 * 비교하지 않고 허용 목록만 보므로 `.env`가 없거나 이름이 다른 운영·공유 DB를 가리켜도 막힌다.
 *
 * @param target - 실제로 리셋할 접속 정보(`loadE2eEnv()` 결과)
 */
export function assertE2eDatabase(target: Record<string, string>): void {
  for (const prefix of ['', 'LOG_']) {
    const host = target[`${prefix}DB_HOST`];
    const name = target[`${prefix}DB_NAME`];
    if (!ALLOWED_DB_HOSTS.includes(host) || !name?.endsWith('_e2e')) {
      throw new Error(
        `E2E DB 리셋 중단: ${prefix}DB_HOST=${host ?? ''}, ${prefix}DB_NAME=${name ?? ''} — ` +
          `호스트는 ${ALLOWED_DB_HOSTS.join('/')} 중 하나, DB 이름은 _e2e로 끝나야 합니다. ` +
          'backend/.env.test를 확인하세요(docs/03_DEV_SETUP.md 5.3).',
      );
    }
  }
}

/**
 * 병합된 값을 `process.env`에 미리 심어둔다 — `@nestjs/config`의 `ConfigModule.forRoot()`가
 * 내부적으로 쓰는 dotenv는 이미 설정된 `process.env` 값을 덮어쓰지 않으므로, `AppModule`이
 * import되기 전에 이 함수를 호출해두면 `.env.test`의 값이 `.env`보다 우선 적용된다
 * (Jest setupFiles인 `test/setup-env.ts`가 호출한다).
 */
export function applyE2eEnvOverrides(): void {
  for (const [key, value] of Object.entries(loadE2eEnv())) {
    process.env[key] = value;
  }
}
