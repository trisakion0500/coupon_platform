import type mysql from 'mysql2/promise';
import { CryptoAad } from '../common/crypto/crypto.service';
import { fixSeedPhones, SEED_PHONE_NUMBERS } from './fix-seed-phone';
import { fixSeedSecrets, SEED_API_SECRETS } from './fix-seed-secret';
import {
  createScriptCrypto,
  hasOnlyPlaceholderFlag,
  isEncryptedValue,
  loadScriptEnv,
} from './seed-script.util';

const crypto = createScriptCrypto({ ENCRYPTION_KEY: '11'.repeat(32) });

/**
 * SQL 문자열로 분기하는 가짜 풀. `rowsFor`는 SELECT 결과, UPDATE는 `affectedRows`를 돌려준다.
 */
function fakePool(
  rowsFor: (param: string) => Record<string, unknown>[],
  affectedRows = 1,
) {
  const query = jest.fn((sql: string, params: unknown[]) =>
    Promise.resolve(
      sql.startsWith('SELECT')
        ? [rowsFor(params[0] as string)]
        : [{ affectedRows }],
    ),
  );
  return { pool: { query } as unknown as mysql.Pool, query };
}

const updates = (query: jest.Mock): [string, unknown[]][] =>
  (query.mock.calls as [string, unknown[]][]).filter(([sql]) =>
    sql.startsWith('UPDATE'),
  );

describe('seed-script.util', () => {
  it('DB_HOST가 환경변수에 있으면 .env를 읽지 않고 환경변수를 쓴다', () => {
    const readEnvFile = jest.fn(() => 'DB_HOST=from-file');
    const env = loadScriptEnv(
      { DB_HOST: 'mysql', ENCRYPTION_KEY: 'k' },
      readEnvFile,
    );
    expect(env).toMatchObject({ DB_HOST: 'mysql', ENCRYPTION_KEY: 'k' });
    expect(readEnvFile).not.toHaveBeenCalled();
  });

  it('DB_HOST 환경변수가 없으면 .env의 KEY=VALUE를 읽는다', () => {
    const env = loadScriptEnv(
      { PATH: '/bin' },
      () => '# 주석\nDB_HOST=localhost\r\nDB_PORT=3306\n\nbad line\n',
    );
    expect(env).toEqual({ DB_HOST: 'localhost', DB_PORT: '3306' });
  });

  it('--only-placeholder 옵션과 암호문 형식을 판별한다', () => {
    expect(hasOnlyPlaceholderFlag(['node', 's.js', '--only-placeholder'])).toBe(
      true,
    );
    expect(hasOnlyPlaceholderFlag(['node', 's.js'])).toBe(false);
    expect(isEncryptedValue('v2:abc')).toBe(true);
    expect(isEncryptedValue('PLACEHOLDER==')).toBe(false);
    expect(isEncryptedValue(null)).toBe(false);
  });
});

describe('fixSeedPhones', () => {
  it('옵션이 없으면 기존처럼 조회 없이 4개 계정을 모두 갱신한다', async () => {
    const { pool, query } = fakePool(() => []);
    const updated = await fixSeedPhones(pool, crypto, false, () => {});
    expect(updated).toBe(4);
    expect(query).toHaveBeenCalledTimes(4);
    for (const [sql, [encrypted, loginId]] of updates(query) as [
      string,
      [string, string],
    ][]) {
      expect(sql).not.toContain("'v2:'");
      expect(crypto.decrypt(encrypted, CryptoAad.phoneNumber)).toBe(
        SEED_PHONE_NUMBERS[loginId],
      );
    }
  });

  it('--only-placeholder면 이미 "v2:"인 계정은 건드리지 않는다', async () => {
    const { pool, query } = fakePool((loginId) => [
      { phone_number: loginId === 'sa' ? 'PLACEHOLDER==' : 'v2:user-changed' },
    ]);
    const updated = await fixSeedPhones(pool, crypto, true, () => {});
    expect(updated).toBe(1);
    const calls = updates(query);
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toContain("LEFT(`phone_number`, 3) <> 'v2:'");
    expect(calls[0][1][1]).toBe('sa');
  });

  it('--only-placeholder에서 바꿀 값이 없으면 "이미 처리됨"을 남기고 정상 종료한다', async () => {
    const { pool, query } = fakePool(() => [{ phone_number: 'v2:x' }]);
    const log = jest.fn();
    await expect(fixSeedPhones(pool, crypto, true, log)).resolves.toBe(0);
    expect(updates(query)).toHaveLength(0);
    expect(log).toHaveBeenLastCalledWith(
      'fix-seed-phone: 바꿀 값이 없어 이미 처리됨',
    );
  });
});

describe('fixSeedSecrets', () => {
  const rows = (apiSecret: string) => (projectCode: string) => [
    { api_key: `key-${projectCode}`, api_secret: apiSecret },
  ];

  it('옵션이 없으면 기존처럼 두 프로젝트를 api_key AAD로 갱신한다', async () => {
    const { pool, query } = fakePool(rows('v2:already'));
    const updated = await fixSeedSecrets(pool, crypto, false, () => {});
    expect(updated).toBe(2);
    for (const [sql, [encrypted, projectCode, apiKey]] of updates(query) as [
      string,
      [string, string, string],
    ][]) {
      expect(sql).not.toContain("'v2:'");
      expect(apiKey).toBe(`key-${projectCode}`);
      expect(crypto.decrypt(encrypted, CryptoAad.apiSecret(apiKey))).toBe(
        SEED_API_SECRETS[projectCode],
      );
    }
  });

  it('--only-placeholder면 플레이스홀더만 바꾼다', async () => {
    const { pool, query } = fakePool((projectCode) =>
      rows(projectCode === 'DEV_PROJECT' ? 'PLACEHOLDER==' : 'v2:reissued')(
        projectCode,
      ),
    );
    const updated = await fixSeedSecrets(pool, crypto, true, () => {});
    expect(updated).toBe(1);
    const calls = updates(query);
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toContain("LEFT(`api_secret`, 3) <> 'v2:'");
    expect(calls[0][1][1]).toBe('DEV_PROJECT');
  });

  it('--only-placeholder에서 바꿀 값이 없으면 "이미 처리됨"을 남긴다', async () => {
    const { pool, query } = fakePool(rows('v2:x'));
    const log = jest.fn();
    await expect(fixSeedSecrets(pool, crypto, true, log)).resolves.toBe(0);
    expect(updates(query)).toHaveLength(0);
    expect(log).toHaveBeenLastCalledWith(
      'fix-seed-secret: 바꿀 값이 없어 이미 처리됨',
    );
  });
});
