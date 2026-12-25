import { readFileSync } from 'fs';
import mysql from 'mysql2/promise';
import { config } from '../../config';

/**
 * coupon_platform 메인 DB용 커넥션 풀. `CALL SPTG_*(...)`만 호출한다(raw SELECT 없음,
 * docs/21_TEST_GAME_SERVER.md 2.2 "DB 콜은 SP로만" 원칙).
 */
export const dbPool = mysql.createPool({
  host: config.db.host,
  port: config.db.port,
  user: config.db.user,
  password: config.db.password,
  database: config.db.database,
  waitForConnections: true,
  connectionLimit: 5,
  // 항상 TLS — mysql2 3.27부터 비TLS 접속의 caching_sha2_password 공개키 조회가 막힘(config.ts sslCa).
  // CA가 있으면 서버 인증서 체인을 검증하고(호스트명은 보지 않음), 없으면(루프백만) 암호화만 한다.
  ssl: config.db.sslCa ? { ca: readFileSync(config.db.sslCa) } : { rejectUnauthorized: false },
});

export async function closeDbPool(): Promise<void> {
  await dbPool.end();
}
