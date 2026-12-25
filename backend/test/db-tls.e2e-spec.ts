import { randomBytes } from 'crypto';
import mysql from 'mysql2/promise';
import { resolveDbSsl } from '../src/common/database/db-ssl.util';

// 테스트용 MySQL 계정을 만들고 지우므로 CI(GitHub Actions가 CI=true를 넣는다)의 일회용 MySQL
// 컨테이너에서만 돈다. 개발자 로컬 셸에는 이 값이 없어 로컬 MySQL 서버(개발 DB 포함)는 건드리지 않는다.
const describeInCi = process.env.CI === 'true' ? describe : describe.skip;

/**
 * mysql2 3.27부터 비TLS 접속에서 caching_sha2_password 전체 인증에 필요한 서버 공개키 조회가 막혀,
 * 인증 캐시가 빈 계정(MySQL 재시작 직후와 같은 상태)은 TLS로만 접속된다는 것을 확인한다
 * (`db-ssl.util.ts`). 앱과 같은 `resolveDbSsl` 옵션을 쓴다.
 *
 * @author trisakion
 */
describeInCi('DB TLS 접속', () => {
  const host = process.env.DB_HOST;
  const port = Number(process.env.DB_PORT);
  const ssl = resolveDbSsl(host, process.env.DB_SSL_CA);

  // 매번 새 이름이라 아무도 로그인한 적이 없다(인증 캐시가 비어 있음). CI의 health-check
  // (mysqladmin ping)는 root로만 로그인하므로 이 계정의 캐시를 채우지 않는다.
  const probeUser = `cp_tls_probe_${randomBytes(4).toString('hex')}`;
  const probePassword = randomBytes(16).toString('hex');
  let admin: mysql.Connection;

  beforeAll(async () => {
    admin = await mysql.createConnection({
      host,
      port,
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
      ssl,
    });
    await admin.query(
      `CREATE USER '${probeUser}'@'%' IDENTIFIED WITH caching_sha2_password BY '${probePassword}'`,
    );
  });

  afterAll(async () => {
    await admin?.query(`DROP USER IF EXISTS '${probeUser}'@'%'`);
    await admin?.end();
  });

  it('인증 캐시가 빈 계정은 TLS 없이 실패하고 TLS로는 성공한다', async () => {
    // 사전 조건: 이 환경에서 비TLS 접속이 실제로 막혀야 아래 성공이 의미가 있다. 인증이 거부돼
    // 캐시가 채워지지 않으므로 다음 TLS 시도의 조건을 바꾸지 않는다.
    await expect(
      mysql.createConnection({
        host,
        port,
        user: probeUser,
        password: probePassword,
      }),
    ).rejects.toMatchObject({ code: 'PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED' });

    const conn = await mysql.createConnection({
      host,
      port,
      user: probeUser,
      password: probePassword,
      ssl,
    });
    try {
      const [rows] = await conn.query<mysql.RowDataPacket[]>('SELECT 1 AS ok');
      expect(rows[0].ok).toBe(1);
    } finally {
      await conn.end();
    }
  });
});
