import mysql from 'mysql2/promise';
import { CryptoAad, CryptoService } from '../common/crypto/crypto.service';
import {
  createScriptCrypto,
  createScriptPool,
  hasOnlyPlaceholderFlag,
  isEncryptedValue,
  loadScriptEnv,
} from './seed-script.util';

/**
 * 시드 프로젝트별 평문 API Secret — 실제 서비스에 쓰이지 않는 개발용 더미값. 64자 hex가 아니라서
 * migrate-encryption.ts의 평문 형식 검사가 이 값들을 따로 허용한다.
 */
export const SEED_API_SECRETS: Record<string, string> = {
  ADMIN_PROJECT: 'dev-admin-project-api-secret-0001',
  DEV_PROJECT: 'dev-dev-project-api-secret-0002',
};

/**
 * 시드 프로젝트 api_secret을 현재 ENCRYPTION_KEY로 암호화한 값으로 바꾼다.
 *
 * `onlyPlaceholder`이면 "v2:"로 시작하지 않는 값(시드 플레이스홀더)만 바꾼다 — docker compose로
 * 컨테이너를 다시 띄울 때마다 실행돼도 관리 콘솔에서 재발급한 Secret을 덮어쓰지 않게 하기 위해서다.
 * 조회 뒤 재발급이 끼어들어도 덮어쓰지 않도록 UPDATE 조건에도 같은 검사를 둔다.
 *
 * @author trisakion
 * @returns 실제로 갱신한 프로젝트 수
 */
export async function fixSeedSecrets(
  pool: mysql.Pool,
  crypto: CryptoService,
  onlyPlaceholder: boolean,
  log: (message: string) => void = console.log,
): Promise<number> {
  let updated = 0;
  for (const [projectCode, apiSecret] of Object.entries(SEED_API_SECRETS)) {
    // AAD에 api_key가 들어가므로 먼저 조회한 뒤 암호화한다
    const [rows] = await pool.query<mysql.RowDataPacket[]>(
      'SELECT `api_key`, `api_secret` FROM `project` WHERE `project_code` = ?',
      [projectCode],
    );
    const apiKey = rows[0]?.api_key as string | undefined;
    if (!apiKey) {
      log(`${projectCode}: 해당 project_code를 찾지 못함(스킵)`);
      continue;
    }
    if (onlyPlaceholder && isEncryptedValue(rows[0].api_secret as string)) {
      log(`${projectCode}: 이미 처리됨(스킵)`);
      continue;
    }
    const encrypted = crypto.encrypt(apiSecret, CryptoAad.apiSecret(apiKey));

    const [result] = await pool.query(
      onlyPlaceholder
        ? "UPDATE `project` SET `api_secret` = ? WHERE `project_code` = ? AND `api_key` = ? AND LEFT(`api_secret`, 3) <> 'v2:'"
        : 'UPDATE `project` SET `api_secret` = ? WHERE `project_code` = ? AND `api_key` = ?',
      [encrypted, projectCode, apiKey],
    );
    const affectedRows = (result as mysql.ResultSetHeader).affectedRows;

    if (affectedRows > 0) {
      updated++;
      log(
        `${projectCode}: api_secret 갱신 완료 (api_key=${apiKey}, api_secret=${apiSecret})`,
      );
    } else {
      log(
        onlyPlaceholder
          ? `${projectCode}: 이미 처리됨(스킵)`
          : `${projectCode}: 해당 project_code를 찾지 못함(스킵)`,
      );
    }
  }
  if (onlyPlaceholder && updated === 0) {
    log('fix-seed-secret: 바꿀 값이 없어 이미 처리됨');
  }
  return updated;
}

/**
 * database/tables/project.sql의 api_secret 시드값은 user.sql의 phone_number(fix-seed-phone.ts
 * 참고)와 같은 이유로 개발용 플레이스홀더라 실제 ENCRYPTION_KEY로 복호화되지 않는다(ENCRYPTION_KEY가
 * 환경마다 달라 DDL에 특정 키로 암호화한 값을 고정 커밋할 수 없기 때문) — 그 상태로는 시드
 * 프로젝트(ADMIN_PROJECT/DEV_PROJECT)로 S2S 호출(reserve/confirm 등)의 서명 검증이 항상
 * "bad decrypt"로 실패한다. 이 스크립트는 ENCRYPTION_KEY로 두 프로젝트의
 * api_secret을 실제 복호화 가능한 값으로 갱신해, 매번 관리 콘솔로 새 프로젝트를 만들지 않고도
 * 시드 프로젝트로 바로 S2S 테스트(test_game_server 등)를 할 수 있게 한다. api_secret_prev는
 * 건드리지 않는다(이 갱신은 "재발급"이 아니라 "플레이스홀더 교정"이라 유예기간 로테이션과는
 * 무관함). `npm run fix-seed-secret`으로 실행한다(2026-07-27 추가). 접속 정보는 환경변수(DB_HOST가
 * 있을 때) 또는 `backend/.env`에서 읽는다(seed-script.util.ts).
 *
 * @author trisakion
 */
async function main(): Promise<void> {
  const env = loadScriptEnv();
  const crypto = createScriptCrypto(env);
  const pool = createScriptPool(env);
  try {
    await fixSeedSecrets(pool, crypto, hasOnlyPlaceholderFlag());
  } finally {
    await pool.end();
  }
}

// migrate-encryption.ts가 SEED_API_SECRETS를 import할 때 main()이 돌지 않게 한다
if (require.main === module) {
  main().catch((error: unknown) => {
    console.error('fix-seed-secret 실패:', error);
    process.exit(1);
  });
}
