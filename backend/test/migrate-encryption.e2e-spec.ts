import { ConfigService } from '@nestjs/config';
import { createCipheriv, randomBytes } from 'crypto';
import mysql from 'mysql2/promise';
import { CryptoAad, CryptoService } from '../src/common/crypto/crypto.service';
import { resolveDbSsl } from '../src/common/database/db-ssl.util';
import { SEED_API_SECRETS } from '../src/scripts/fix-seed-secret';
import {
  MigrationAbortedError,
  runMigration,
} from '../src/scripts/migrate-encryption';

// 스키마를 만들고 지우므로 CI(GitHub Actions가 CI=true를 넣는다)의 일회용 MySQL 컨테이너에서만 돈다.
// 개발자 로컬 셸에는 이 값이 없어 로컬 MySQL 서버(개발 DB 포함)는 건드리지 않는다. CI에서도
// 아래에서 새로 만드는 전용 스키마 안에서만 동작하고 끝에 지운다.
const describeInCi = process.env.CI === 'true' ? describe : describe.skip;

const TEST_DB = 'coupon_platform_migration_e2e';
const KEY_HEX = randomBytes(32).toString('hex');
const FIXED_UPDATED_AT = '2020-01-01 00:00:00';

/** 테스트 픽스처 전용 — 변환 대상인 구 AES-256-CBC 암호문을 만든다. */
function legacyEncrypt(plaintext: string, keyHex = KEY_HEX): string {
  const iv = randomBytes(16);
  const cipher = createCipheriv('aes-256-cbc', Buffer.from(keyHex, 'hex'), iv);
  return Buffer.concat([
    iv,
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]).toString('base64');
}

const hex64 = (): string => randomBytes(32).toString('hex');

/**
 * `src/scripts/migrate-encryption.ts` DB 테스트 — dry-run 무변경, 세 컬럼 변환, updated_at·edit_count
 * 유지, NULL·v2 건너뜀, 재실행 안전, 깨진 값이면 전체 미변경, 중간 행 동시 수정 시 전체 롤백.
 *
 * @author trisakion
 */
describeInCi('migrate-encryption (전용 스키마 DB 테스트)', () => {
  const host = process.env.DB_HOST;
  const port = Number(process.env.DB_PORT);
  const ssl = resolveDbSsl(host, process.env.DB_SSL_CA);
  const crypto = new CryptoService({
    getOrThrow: () => KEY_HEX,
  } as unknown as ConfigService);
  let pool: mysql.Pool;

  const adminQuery = async (sql: string): Promise<void> => {
    const conn = await mysql.createConnection({
      host,
      port,
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
      ssl,
    });
    try {
      await conn.query(sql);
    } finally {
      await conn.end();
    }
  };

  beforeAll(async () => {
    await adminQuery(`DROP DATABASE IF EXISTS \`${TEST_DB}\``);
    await adminQuery(
      `CREATE DATABASE \`${TEST_DB}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`,
    );
    pool = mysql.createPool({
      host,
      port,
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
      database: TEST_DB,
      ssl,
      connectionLimit: 5,
    });
    // 스크립트가 읽고 쓰는 컬럼만 실제 DDL과 같은 정의로 둔다(updated_at ON UPDATE 포함).
    await pool.query(
      'CREATE TABLE `user` (`user_id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT, `phone_number` VARCHAR(255) NOT NULL, `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, PRIMARY KEY (`user_id`))',
    );
    await pool.query(
      'CREATE TABLE `project` (`project_id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT, `api_key` VARCHAR(64) NOT NULL, `api_secret` VARCHAR(255) NOT NULL, `api_secret_prev` VARCHAR(255) DEFAULT NULL, `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, `edit_count` INT UNSIGNED NOT NULL DEFAULT 0, PRIMARY KEY (`project_id`), UNIQUE KEY `uk_project_api_key` (`api_key`))',
    );
  });

  afterAll(async () => {
    await pool?.end();
    await adminQuery(`DROP DATABASE IF EXISTS \`${TEST_DB}\``);
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE TABLE `user`');
    await pool.query('TRUNCATE TABLE `project`');
  });

  const insertUser = async (phoneCipher: string): Promise<number> => {
    const [res] = await pool.query<mysql.ResultSetHeader>(
      'INSERT INTO `user` (`phone_number`, `updated_at`) VALUES (?, ?)',
      [phoneCipher, FIXED_UPDATED_AT],
    );
    return res.insertId;
  };

  const insertProject = async (
    apiKey: string,
    secretCipher: string,
    prevCipher: string | null,
  ): Promise<number> => {
    const [res] = await pool.query<mysql.ResultSetHeader>(
      'INSERT INTO `project` (`api_key`, `api_secret`, `api_secret_prev`, `updated_at`, `edit_count`) VALUES (?, ?, ?, ?, 7)',
      [apiKey, secretCipher, prevCipher, FIXED_UPDATED_AT],
    );
    return res.insertId;
  };

  const snapshot = async (): Promise<unknown[]> => {
    const [users] = await pool.query(
      'SELECT `user_id`, `phone_number`, CAST(`updated_at` AS CHAR) AS updated_at FROM `user` ORDER BY `user_id`',
    );
    const [projects] = await pool.query(
      'SELECT `project_id`, `api_key`, `api_secret`, `api_secret_prev`, CAST(`updated_at` AS CHAR) AS updated_at, `edit_count` FROM `project` ORDER BY `project_id`',
    );
    return [users, projects];
  };

  /** 정상 CBC 데이터 한 벌: 사용자 2명(빈 번호 포함), 프로젝트 2개(prev 있음/NULL, 시드 평문 포함). */
  const seedLegacy = async () => {
    const keyA = hex64();
    const keyB = hex64();
    const data = {
      phone1: '010-1234-5678',
      phone2: '',
      secretA: hex64(),
      prevA: hex64(),
      secretB: SEED_API_SECRETS.DEV_PROJECT,
      keyA,
      keyB,
    };
    const userId1 = await insertUser(legacyEncrypt(data.phone1));
    const userId2 = await insertUser(legacyEncrypt(data.phone2));
    const projectA = await insertProject(
      keyA,
      legacyEncrypt(data.secretA),
      legacyEncrypt(data.prevA),
    );
    const projectB = await insertProject(
      keyB,
      legacyEncrypt(data.secretB),
      null,
    );
    return { ...data, userId1, userId2, projectA, projectB };
  };

  it('dry-run은 건수만 세고 아무것도 바꾸지 않는다', async () => {
    await seedLegacy();
    const before = await snapshot();

    const report = await runMigration(pool, false, KEY_HEX);

    expect(report.migrated).toBe(0);
    expect(report.failures).toEqual([]);
    expect(report.columns).toEqual([
      {
        table: 'user',
        column: 'phone_number',
        alreadyV2: 0,
        skippedNull: 0,
        candidates: 2,
      },
      {
        table: 'project',
        column: 'api_secret',
        alreadyV2: 0,
        skippedNull: 0,
        candidates: 2,
      },
      {
        table: 'project',
        column: 'api_secret_prev',
        alreadyV2: 0,
        skippedNull: 1,
        candidates: 1,
      },
    ]);
    expect(await snapshot()).toEqual(before);
  });

  it('apply는 세 컬럼을 v2로 바꾸고 평문은 같으며 updated_at·edit_count는 그대로다', async () => {
    const d = await seedLegacy();

    const report = await runMigration(pool, true, KEY_HEX);
    expect(report.migrated).toBe(5);

    const [users] = await pool.query<mysql.RowDataPacket[]>(
      'SELECT `user_id`, `phone_number`, CAST(`updated_at` AS CHAR) AS updated_at FROM `user` ORDER BY `user_id`',
    );
    expect(
      users.map((u) =>
        crypto.decrypt(u.phone_number as string, CryptoAad.phoneNumber),
      ),
    ).toEqual([d.phone1, d.phone2]);
    expect(users.every((u) => u.updated_at === FIXED_UPDATED_AT)).toBe(true);

    const [projects] = await pool.query<mysql.RowDataPacket[]>(
      'SELECT `api_key`, `api_secret`, `api_secret_prev`, CAST(`updated_at` AS CHAR) AS updated_at, `edit_count` FROM `project` ORDER BY `project_id`',
    );
    const [pa, pb] = projects;
    expect(
      crypto.decrypt(pa.api_secret as string, CryptoAad.apiSecret(d.keyA)),
    ).toBe(d.secretA);
    expect(
      crypto.decrypt(pa.api_secret_prev as string, CryptoAad.apiSecret(d.keyA)),
    ).toBe(d.prevA);
    expect(
      crypto.decrypt(pb.api_secret as string, CryptoAad.apiSecret(d.keyB)),
    ).toBe(d.secretB);
    expect(pb.api_secret_prev).toBeNull();
    expect(projects.every((p) => p.updated_at === FIXED_UPDATED_AT)).toBe(true);
    expect(projects.every((p) => p.edit_count === 7)).toBe(true);
  });

  it('NULL과 이미 v2인 값은 건너뛰고, 다시 실행해도 아무것도 바뀌지 않는다', async () => {
    const key = hex64();
    await insertUser(crypto.encrypt('010-0000-0001', CryptoAad.phoneNumber));
    await insertProject(
      key,
      crypto.encrypt(hex64(), CryptoAad.apiSecret(key)),
      null,
    );
    await seedLegacy();

    const first = await runMigration(pool, true, KEY_HEX);
    expect(first.migrated).toBe(5);
    expect(first.columns.map((c) => [c.alreadyV2, c.skippedNull])).toEqual([
      [1, 0],
      [1, 0],
      [0, 2],
    ]);

    const afterFirst = await snapshot();
    const second = await runMigration(pool, true, KEY_HEX);
    expect(second.migrated).toBe(0);
    expect(second.columns.map((c) => c.candidates)).toEqual([0, 0, 0]);
    expect(await snapshot()).toEqual(afterFirst);
  });

  it.each([
    ['암호문이 아닌 값', () => 'not-a-valid-ciphertext'],
    ['틀린 키로 만든 CBC 값', () => legacyEncrypt(hex64(), hex64())],
    [
      '풀리지만 형식이 맞지 않는 Secret 평문',
      () => legacyEncrypt('not-64-hex'),
    ],
    [
      '다른 api_key AAD로 만든 v2 값',
      () => crypto.encrypt(hex64(), CryptoAad.apiSecret(hex64())),
    ],
  ])(
    '깨진 값(%s)이 하나라도 있으면 dry-run·apply 모두 아무것도 바꾸지 않는다',
    async (_label, broken) => {
      await seedLegacy();
      const badId = await insertProject(hex64(), broken(), null);
      const before = await snapshot();

      for (const apply of [false, true]) {
        const error = await runMigration(pool, apply, KEY_HEX).catch(
          (e: unknown) => e,
        );
        expect(error).toBeInstanceOf(MigrationAbortedError);
        expect((error as MigrationAbortedError).failures).toEqual([
          { table: 'project', column: 'api_secret', id: badId },
        ]);
      }
      expect(await snapshot()).toEqual(before);
    },
  );

  it('phone_number 평문이 20자를 넘거나 제어문자·U+FFFD가 있으면 실패로 처리한다', async () => {
    const ids = [
      await insertUser(legacyEncrypt('010-0000-0000-too-long!')),
      await insertUser(legacyEncrypt('010-0000\u00001111')),
      await insertUser(legacyEncrypt('010-\uFFFD-1111')),
    ];
    const error = await runMigration(pool, false, KEY_HEX).catch(
      (e: unknown) => e,
    );
    expect((error as MigrationAbortedError).failures).toEqual(
      ids.map((id) => ({ table: 'user', column: 'phone_number', id })),
    );
  });

  it('중간 행이 동시에 바뀌면 앞서 처리한 행까지 전부 롤백한다', async () => {
    const cipherA = legacyEncrypt('010-1010-1010');
    const cipherB = legacyEncrypt('010-2020-2020');
    const cipherC = legacyEncrypt('010-3030-3030');
    const idA = await insertUser(cipherA);
    const idB = await insertUser(cipherB);
    const idC = await insertUser(cipherC);

    // 시간 차에 기대지 않고 InnoDB 행 잠금으로 순서를 고정한다. blocker가 B행 잠금만 먼저 쥐면,
    // 스크립트의 첫 분류(잠금 없는 SELECT)는 원래 값을 읽고, apply 트랜잭션은 A행을 바꾼 뒤 B행의
    // FOR UPDATE에서 기다린다. 그 사이 blocker가 B행을 바꾸고 커밋하면 스크립트는 다른 값을 읽어
    // 전체를 롤백해야 한다.
    const blocker = await pool.getConnection();
    try {
      await blocker.beginTransaction();
      await blocker.query(
        'SELECT 1 FROM `user` WHERE `user_id` = ? FOR UPDATE',
        [idB],
      );

      const migration = runMigration(pool, true, KEY_HEX).catch(
        (e: unknown) => e,
      );
      await new Promise((resolve) => setTimeout(resolve, 1000));
      await blocker.query(
        'UPDATE `user` SET `phone_number` = ? WHERE `user_id` = ?',
        [legacyEncrypt('010-9999-9999'), idB],
      );
      await blocker.commit();

      const error = await migration;
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toContain('전체 롤백');
    } finally {
      blocker.release();
    }

    const [rows] = await pool.query<mysql.RowDataPacket[]>(
      'SELECT `user_id`, `phone_number` FROM `user` WHERE `user_id` IN (?, ?) ORDER BY `user_id`',
      [idA, idC],
    );
    expect(rows.map((r) => r.phone_number as string)).toEqual([
      cipherA,
      cipherC,
    ]);
  });
});
