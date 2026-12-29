import mysql from 'mysql2/promise';
import { CryptoAad, CryptoService } from '../common/crypto/crypto.service';
import {
  createScriptCrypto,
  createScriptPool,
  hasOnlyPlaceholderFlag,
  isEncryptedValue,
  loadScriptEnv,
} from './seed-script.util';

/** 시드 계정별 평문 휴대폰번호 — 회사 로고나 실제 인물과 무관한 개발용 더미값. */
export const SEED_PHONE_NUMBERS: Record<string, string> = {
  sa: '010-0000-0001',
  dev: '010-0000-0002',
  mgr: '010-0000-0003',
  op: '010-0000-0004',
};

/**
 * 시드 계정 phone_number를 현재 ENCRYPTION_KEY로 암호화한 값으로 바꾼다.
 *
 * `onlyPlaceholder`이면 "v2:"로 시작하지 않는 값(시드 플레이스홀더)만 바꾼다 — docker compose로
 * 컨테이너를 다시 띄울 때마다 실행돼도 사용자가 바꾼 전화번호를 덮어쓰지 않게 하기 위해서다.
 * 조회 뒤 다른 곳에서 값이 바뀌어도 덮어쓰지 않도록 UPDATE 조건에도 같은 검사를 둔다.
 *
 * @author trisakion
 * @returns 실제로 갱신한 계정 수
 */
export async function fixSeedPhones(
  pool: mysql.Pool,
  crypto: CryptoService,
  onlyPlaceholder: boolean,
  log: (message: string) => void = console.log,
): Promise<number> {
  let updated = 0;
  for (const [loginId, phoneNumber] of Object.entries(SEED_PHONE_NUMBERS)) {
    if (onlyPlaceholder) {
      const [rows] = await pool.query<mysql.RowDataPacket[]>(
        'SELECT `phone_number` FROM `user` WHERE `login_id` = ?',
        [loginId],
      );
      if (rows.length === 0) {
        log(`${loginId}: 해당 login_id를 찾지 못함(스킵)`);
        continue;
      }
      if (isEncryptedValue(rows[0].phone_number as string | null)) {
        log(`${loginId}: 이미 처리됨(스킵)`);
        continue;
      }
    }

    const encrypted = crypto.encrypt(phoneNumber, CryptoAad.phoneNumber);
    const [result] = await pool.query(
      onlyPlaceholder
        ? "UPDATE `user` SET `phone_number` = ? WHERE `login_id` = ? AND LEFT(`phone_number`, 3) <> 'v2:'"
        : 'UPDATE `user` SET `phone_number` = ? WHERE `login_id` = ?',
      [encrypted, loginId],
    );
    const affectedRows = (result as mysql.ResultSetHeader).affectedRows;
    if (affectedRows > 0) {
      updated++;
      log(`${loginId}: phone_number 갱신 완료`);
    } else {
      log(
        onlyPlaceholder
          ? `${loginId}: 이미 처리됨(스킵)`
          : `${loginId}: 해당 login_id를 찾지 못함(스킵)`,
      );
    }
  }
  if (onlyPlaceholder && updated === 0) {
    log('fix-seed-phone: 바꿀 값이 없어 이미 처리됨');
  }
  return updated;
}

/**
 * database/tables/user.sql의 phone_number 시드값은 project.sql의 api_secret과 같은 개발용
 * 플레이스홀더라 실제 ENCRYPTION_KEY로 복호화되지 않는다(ENCRYPTION_KEY가 환경마다 달라 DDL에
 * 특정 키로 암호화한 값을 고정 커밋할 수 없기 때문). 이 스크립트는 ENCRYPTION_KEY로
 * sa/dev/mgr/op의 phone_number를 실제 복호화 가능한 값으로 갱신해, GET /auth/me 등 복호화 경로를
 * 테스트할 수 있게 한다. `npm run fix-seed-phone`으로 실행한다(2026-07-19 추가). 접속 정보는
 * 환경변수(DB_HOST가 있을 때) 또는 `backend/.env`에서 읽는다(seed-script.util.ts).
 *
 * @author trisakion
 */
async function main(): Promise<void> {
  const env = loadScriptEnv();
  const crypto = createScriptCrypto(env);
  const pool = createScriptPool(env);
  try {
    await fixSeedPhones(pool, crypto, hasOnlyPlaceholderFlag());
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error('fix-seed-phone 실패:', error);
    process.exit(1);
  });
}
