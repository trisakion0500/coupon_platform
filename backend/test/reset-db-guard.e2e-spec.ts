import { randomBytes } from 'crypto';
import mysql from 'mysql2/promise';
import { assertE2eDatabase } from './utils/env';
import { resetDatabase } from './utils/reset-db';

// 검사가 깨져도 실제 DB를 건드리지 않도록 접속 자체를 막는다.
jest.mock('mysql2/promise', () => ({
  __esModule: true,
  default: {
    createPool: jest.fn(() => {
      throw new Error('DB 접속 시도');
    }),
  },
}));

const REFUSED = 'E2E DB 리셋 중단';

const DEV = {
  DB_HOST: 'localhost',
  DB_NAME: 'app',
  LOG_DB_HOST: 'localhost',
  LOG_DB_NAME: 'app_log',
  ENCRYPTION_KEY: randomBytes(32).toString('hex'),
};
const E2E = {
  DB_HOST: 'localhost',
  DB_NAME: 'app_e2e',
  LOG_DB_HOST: 'localhost',
  LOG_DB_NAME: 'app_log_e2e',
};

/** 로컬의 실제 `.env`/`.env.test` 대신 주어진 내용으로 대체한다(undefined면 파일 없음). */
function mockEnvFiles(
  dotEnv: Record<string, string> | undefined,
  dotEnvTest: Record<string, string> | undefined,
): void {
  const fs = jest.requireActual<typeof import('fs')>('fs');
  const { existsSync, readFileSync } = fs;
  const find = (path: unknown) =>
    [
      { name: '.env', values: dotEnv },
      { name: '.env.test', values: dotEnvTest },
    ].find(({ name }) => new RegExp(`[\\\\/]\\${name}$`).test(String(path)));

  jest.spyOn(fs, 'existsSync').mockImplementation((path) => {
    const file = find(path);
    return file ? file.values !== undefined : existsSync(path);
  });
  jest
    .spyOn(fs, 'readFileSync')
    .mockImplementation((path: string, options: 'utf8') => {
      const file = find(path);
      return file
        ? Object.entries(file.values ?? {})
            .map(([key, value]) => `${key}=${value}`)
            .join('\n')
        : readFileSync(path, options);
    });
}

/**
 * E2E 리셋이 허용 목록(로컬 호스트 + `_e2e`로 끝나는 DB) 밖의 DB를 TRUNCATE하지 않는지
 * 확인한다(03_DEV_SETUP.md 5.3).
 *
 * @author trisakion
 */
describe('E2E DB 리셋 안전장치', () => {
  describe('assertE2eDatabase', () => {
    it.each([
      ['메인 DB 이름이 _e2e로 끝나지 않음', { DB_NAME: 'app' }],
      ['로그 DB 이름만 잘못됨', { LOG_DB_NAME: 'app_log' }],
      ['_e2e가 중간에만 있음', { DB_NAME: 'app_e2e_backup' }],
      ['메인 DB 이름이 비어 있음', { DB_NAME: '' }],
      ['메인 DB 호스트가 원격', { DB_HOST: 'db.example.com' }],
      ['로그 DB 호스트만 원격', { LOG_DB_HOST: '10.0.0.5' }],
      ['localhost로 시작하는 원격 호스트', { DB_HOST: 'localhost.evil.com' }],
      ['호스트가 비어 있음', { DB_HOST: '' }],
    ])('%s이면 거부한다', (_name, override) => {
      expect(() => assertE2eDatabase({ ...E2E, ...override })).toThrow(REFUSED);
    });

    it.each(['localhost', '127.0.0.1', '::1'])(
      '%s의 _e2e DB는 통과한다',
      (host) => {
        expect(() =>
          assertE2eDatabase({ ...E2E, DB_HOST: host, LOG_DB_HOST: host }),
        ).not.toThrow();
      },
    );
  });

  describe('resetDatabase', () => {
    afterEach(() => {
      jest.restoreAllMocks();
      jest.mocked(mysql.createPool).mockClear();
    });

    it.each([
      ['.env.test가 없음', DEV, undefined],
      ['.env 없이 .env.test가 개발 DB를 가리킴', undefined, DEV],
      ['.env와 .env.test가 모두 없음', undefined, undefined],
      ['.env.test에 로그 DB가 빠짐', DEV, { DB_NAME: 'app_e2e' }],
    ])(
      '%s이면 DB에 접속하기 전에 멈춘다',
      async (_name, dotEnv, dotEnvTest) => {
        mockEnvFiles(dotEnv, dotEnvTest);
        await expect(resetDatabase()).rejects.toThrow(REFUSED);
        expect(mysql.createPool).not.toHaveBeenCalled();
      },
    );

    it('설정이 올바르면 검사를 지나 E2E DB로 접속을 시도한다', async () => {
      jest.mocked(mysql.createPool).mockImplementation(() => {
        throw new Error('DB 접속 시도');
      });
      mockEnvFiles(DEV, E2E);
      await expect(resetDatabase()).rejects.toThrow('DB 접속 시도');
      expect(mysql.createPool).toHaveBeenCalledWith(
        expect.objectContaining({ host: 'localhost', database: 'app_e2e' }),
      );
    });
  });
});
