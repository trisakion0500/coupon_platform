import { randomBytes } from 'crypto';
import { envValidationSchema } from './env.validation';

/** 필수 환경 변수만 채운 최소 입력 — DB TLS CA 규칙만 보려는 것이라 나머지 값은 의미 없다. */
const BASE = {
  DB_USER: 'u',
  DB_PASSWORD: '',
  DB_NAME: 'n',
  LOG_DB_USER: 'u',
  LOG_DB_PASSWORD: '',
  LOG_DB_NAME: 'n',
  JWT_SECRET: randomBytes(16).toString('hex'),
  ENCRYPTION_KEY: randomBytes(32).toString('hex'),
};

/**
 * DB_SSL_CA/LOG_DB_SSL_CA 조건부 필수 규칙 — 루프백 호스트만 CA를 비울 수 있다.
 *
 * @author trisakion
 */
describe('envValidationSchema DB TLS CA', () => {
  const validate = (env: Record<string, string>) =>
    envValidationSchema.validate({ ...BASE, ...env }, { abortEarly: false });

  it.each([
    ['호스트 미지정(기본 localhost)', {}],
    ['127.0.0.1 + 빈 CA', { DB_HOST: '127.0.0.1', DB_SSL_CA: '' }],
    ['::1', { DB_HOST: '::1', LOG_DB_HOST: '::1' }],
    ['원격 + CA', { DB_HOST: 'db.example.com', DB_SSL_CA: '/ca.pem' }],
  ])('%s은 통과한다', (_name, env) => {
    expect(validate(env).error).toBeUndefined();
  });

  it.each([
    ['메인 DB 원격 + CA 없음', { DB_HOST: 'db.example.com' }, 'DB_SSL_CA'],
    [
      '로그 DB 원격 + 빈 CA',
      { LOG_DB_HOST: '10.0.0.5', LOG_DB_SSL_CA: '' },
      'LOG_DB_SSL_CA',
    ],
    [
      'localhost로 시작하는 원격',
      { DB_HOST: 'localhost.evil.com' },
      'DB_SSL_CA',
    ],
  ])('%s이면 기동을 막는다', (_name, env, key) => {
    expect(validate(env).error?.message).toContain(`"${key}" is required`);
  });
});
