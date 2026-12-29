import { readFileSync } from 'fs';
import { join } from 'path';
import { ConfigService } from '@nestjs/config';
import mysql from 'mysql2/promise';
import {
  CIPHERTEXT_PREFIX,
  CryptoService,
} from '../common/crypto/crypto.service';
import { resolveDbSsl } from '../common/database/db-ssl.util';

/** 컨테이너를 다시 띄워도 이미 암호화된 값("v2:")은 건드리지 않게 하는 옵션. */
export const ONLY_PLACEHOLDER_FLAG = '--only-placeholder';

/** 스크립트 기준 `backend/.env` 경로(ts-node: src/scripts, 빌드본: dist/scripts 모두 두 단계 위). */
const DEFAULT_ENV_FILE = join(__dirname, '..', '..', '.env');

/**
 * fix-seed-* 스크립트의 접속·키 설정을 읽는다. `DB_HOST`가 프로세스 환경변수로 들어와 있으면
 * (docker compose 등) 환경변수를 그대로 쓰고, 없으면 지금까지처럼 `backend/.env`를 읽는다.
 * dotenv를 새 의존성으로 추가하지 않기 위해 `.env`는 KEY=VALUE만 최소한으로 파싱한다.
 *
 * @author trisakion
 * @param processEnv - 프로세스 환경변수(테스트에서 주입)
 * @param readEnvFile - `.env` 내용을 읽는 함수(테스트에서 주입)
 */
export function loadScriptEnv(
  processEnv: NodeJS.ProcessEnv = process.env,
  readEnvFile: () => string = () => readFileSync(DEFAULT_ENV_FILE, 'utf8'),
): Record<string, string> {
  const env: Record<string, string> = {};
  if (processEnv.DB_HOST) {
    for (const [key, value] of Object.entries(processEnv)) {
      if (value !== undefined) env[key] = value;
    }
    return env;
  }
  for (const line of readEnvFile().split('\n')) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (match) env[match[1]] = match[2];
  }
  return env;
}

/** 명령줄에 `--only-placeholder`가 있는지. */
export function hasOnlyPlaceholderFlag(argv: string[] = process.argv): boolean {
  return argv.includes(ONLY_PLACEHOLDER_FLAG);
}

/** 이미 현재 형식으로 암호화된 값인지(아니면 시드 플레이스홀더로 본다). */
export function isEncryptedValue(value: string | null | undefined): boolean {
  return typeof value === 'string' && value.startsWith(CIPHERTEXT_PREFIX);
}

/** 스크립트용 CryptoService — Nest DI 없이 env의 ENCRYPTION_KEY로 만든다. */
export function createScriptCrypto(env: Record<string, string>): CryptoService {
  const configService = {
    getOrThrow: (key: string) => env[key],
  } as unknown as ConfigService;
  return new CryptoService(configService);
}

/** 메인 DB 커넥션 풀 — 앱과 같은 TLS 규칙(db-ssl.util.ts)을 따른다. */
export function createScriptPool(env: Record<string, string>): mysql.Pool {
  return mysql.createPool({
    host: env.DB_HOST,
    port: Number(env.DB_PORT),
    user: env.DB_USER,
    password: env.DB_PASSWORD,
    database: env.DB_NAME,
    ssl: resolveDbSsl(env.DB_HOST, env.DB_SSL_CA),
  });
}
