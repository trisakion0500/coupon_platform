import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { LoginResponseDto } from '../src/auth/dto/login-response.dto';
import { ResultCode } from '../src/common/response/result-code.enum';
import { ProjectCreateResponseDto } from '../src/project/dto/project-response.dto';
import { success } from './utils/envelope';
import type { S2sCredentials } from './utils/s2s';
import { buildS2sHeaders } from './utils/s2s';

/**
 * 09_AUTH_SECURITY.md 2.8.5 회사 단위 레이트리밋 E2E. `CouponUsageRateLimitGuard`는 `S2sAuthGuard`
 * 다음에 돌기 때문에 서명이 검증된 요청만 버킷을 소모한다 — 이를 실제 앱으로 확인한다.
 * - 같은 회사의 서로 다른 프로젝트가 회사 버킷을 공유해 합산 한도에서 429
 * - 서명 없는 요청(남의 API Key만 아는 경우)은 인증에서 거부되고 버킷을 소모하지 않는다
 *
 * 회사 버킷 용량을 2로 낮춰 앱을 띄운다. `ConfigModule.forRoot()`는 `AppModule`이 import되는
 * 순간 환경변수를 읽으므로, `process.env`를 먼저 바꾼 뒤 `test-app`(→`AppModule`)을 `require`로
 * 늦게 불러와야 한다 — 파일 상단 정적 import로 두면 오버라이드가 적용되지 않는다.
 *
 * @author trisakion
 */
describe('Coupon Usage 회사 단위 레이트리밋 E2E (09_AUTH_SECURITY.md 2.8.5)', () => {
  const ENV_OVERRIDES = {
    COUPON_USAGE_COMPANY_RATE_LIMIT_BUCKET_CAPACITY: '2',
    COUPON_USAGE_COMPANY_RATE_LIMIT_REFILL_PER_SEC: '1',
  };
  const savedEnv: Record<string, string | undefined> = {};

  let app: INestApplication;
  let credsA: S2sCredentials;
  let credsB: S2sCredentials;
  /** 다른 회사(1) 소속 — 회사 버킷이 company_id별로 분리되는지 확인용 */
  let credsOther: S2sCredentials;

  beforeAll(async () => {
    for (const [key, value] of Object.entries(ENV_OVERRIDES)) {
      savedEnv[key] = process.env[key];
      process.env[key] = value;
    }
    const { createE2eApp } =
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      require('./utils/test-app') as typeof import('./utils/test-app');
    app = await createE2eApp();

    const loginRes = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ login_id: 'sa', password: '1234' })
      .expect(200);
    const token = success<LoginResponseDto>(loginRes).data.access_token;

    const createProject = async (
      code: string,
      companyId = 2,
    ): Promise<S2sCredentials> => {
      const res = await request(app.getHttpServer())
        .post('/projects')
        .set('Authorization', `Bearer ${token}`)
        .send({ company_id: companyId, project_code: code, project_name: code })
        .expect(200);
      const project = success<ProjectCreateResponseDto>(res).data;
      return { apiKey: project.api_key, apiSecret: project.api_secret };
    };
    credsA = await createProject('E2E_CRL_PROJ_A');
    credsB = await createProject('E2E_CRL_PROJ_B');
    credsOther = await createProject('E2E_CRL_PROJ_OTHER', 1);
  });

  afterAll(async () => {
    await app.close();
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });

  const PATH = '/v1/coupons/NO_SUCH_CODE/reserve';
  const BODY = JSON.stringify({ game_user_id: 'e2e_crl_player' });

  const signedReserve = (creds: S2sCredentials) =>
    request(app.getHttpServer())
      .post(PATH)
      .set(buildS2sHeaders(creds, 'POST', PATH, '', BODY))
      .set('Content-Type', 'application/json')
      .send(BODY);

  const unsignedReserve = (apiKey: string) =>
    request(app.getHttpServer())
      .post(PATH)
      .set('X-API-Key', apiKey)
      .set('Content-Type', 'application/json')
      .send(BODY);

  it('서명 없는 요청은 인증에서 거부되고 회사 버킷을 소모하지 않는다', async () => {
    for (let i = 0; i < 5; i++) {
      const res = await unsignedReserve(credsA.apiKey);
      expect(res.status).not.toBe(429);
    }
  });

  it('같은 회사의 두 프로젝트 합산이 회사 용량(2)을 넘으면 429', async () => {
    // 앞 테스트의 서명 없는 요청 5건이 버킷을 소모했다면 여기서 첫 요청부터 429가 난다.
    const first = await signedReserve(credsA);
    const second = await signedReserve(credsB);
    expect(first.status).not.toBe(429);
    expect(second.status).not.toBe(429);

    const third = await signedReserve(credsA);
    expect(third.status).toBe(429);
    expect(third.headers['retry-after']).toBeDefined();
    expect((third.body as { result: number }).result).toBe(
      ResultCode.RATE_LIMIT_EXCEEDED,
    );

    // 회사 버킷은 company_id별이라 다른 회사 프로젝트는 영향받지 않는다 — SP가 company_id를
    // 돌려주지 않아 키가 비면 모든 회사가 버킷 하나를 공유해 여기서 429가 난다.
    const other = await signedReserve(credsOther);
    expect(other.status).not.toBe(429);
  });
});
