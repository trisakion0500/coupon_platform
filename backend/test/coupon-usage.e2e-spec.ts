import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { LoginResponseDto } from '../src/auth/dto/login-response.dto';
import { CampaignResponseDto } from '../src/campaign/dto/campaign-response.dto';
import { IssueCodesResultDto } from '../src/campaign/dto/code-response.dto';
import { ResultCode } from '../src/common/response/result-code.enum';
import {
  ConfirmResultDto,
  ReserveResultDto,
  UnconfirmedItemDto,
} from '../src/coupon-usage/dto/coupon-usage-response.dto';
import { ProjectCreateResponseDto } from '../src/project/dto/project-response.dto';
import { failure, success } from './utils/envelope';
import type { S2sCredentials } from './utils/s2s';
import { buildS2sHeaders } from './utils/s2s';
import { createE2eApp } from './utils/test-app';

/**
 * 20_COUPON_USAGE_API.md 2장(Reserve/Confirm)+3장(미컨슘 조회) E2E — 이 프로젝트 E2E에서 처음
 * 다루는 S2S(API Key+HMAC-SHA256) 인증 도메인. 관리 콘솔(JWT) 도메인과 인증 방식 자체가 달라,
 * `test/utils/s2s.ts`의 `buildS2sHeaders`가 `S2sAuthGuard`와 동일한 규칙으로 서명을 계산한다.
 *
 * 시드 프로젝트(1/2)의 `api_secret`은 특정 ENCRYPTION_KEY로 고정 커밋할 수 없는 플레이스홀더라
 * 로컬 `.env`의 실제 키로 복호화되지 않는다(docs/03_DEV_SETUP.md 4.2.1과 동일한 이유) — 그래서
 * S2S 테스트는 관리 콘솔 API로 새 프로젝트를 직접 만들어 실제로 복호화 가능한 API Key/Secret
 * 쌍을 얻는다(`ProjectService.create`가 실제 `CryptoService`로 암호화하므로 문제없다).
 *
 * @author trisakion
 */
describe('Coupon Usage S2S E2E (20_COUPON_USAGE_API.md 2/3장)', () => {
  let app: INestApplication;
  let saAccessToken: string;
  let creds: S2sCredentials;

  /** FIXED, use_limit_per_user=1 — 멱등 재시도 + 다중유저 독립사용 검증용. */
  let codeA: string;
  /** FIXED, use_limit_per_user=2 — 유저별 사용한도 초과(33003) 검증용. */
  let codeB: string;
  /** FIXED, 캠페인 미활성화 — CAMPAIGN_NOT_USABLE(33002) 검증용. */
  let codeC: string;
  /** FIXED, 한글 포함(NFD로 발급 요청) — 자유 문자열 허용과 공백·NFC 정규화 확인용. */
  let codeKo: string;

  beforeAll(async () => {
    app = await createE2eApp();

    const loginRes = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ login_id: 'sa', password: '1234' })
      .expect(200);
    saAccessToken = success<LoginResponseDto>(loginRes).data.access_token;

    const projectRes = await request(app.getHttpServer())
      .post('/projects')
      .set('Authorization', `Bearer ${saAccessToken}`)
      .send({
        company_id: 2,
        project_code: 'E2E_S2S_PROJ',
        project_name: 'E2E S2S 테스트 프로젝트',
      })
      .expect(200);
    const project = success<ProjectCreateResponseDto>(projectRes).data;
    creds = { apiKey: project.api_key, apiSecret: project.api_secret };

    codeA = await setupActivatedFixedCampaign(project.project_id, 'A', 1);
    codeB = await setupActivatedFixedCampaign(project.project_id, 'B', 2);
    codeC = await setupInactiveFixedCampaign(project.project_id, 'C');
    codeKo = await setupActivatedFixedCampaign(
      project.project_id,
      '여름쿠폰'.normalize('NFD'),
      1,
    );
  });

  afterAll(async () => {
    await app.close();
  });

  /** SUPER_ADMIN으로 FIXED 캠페인을 만들고 코드를 발급한 뒤 usable_qty를 열고 활성화까지 끝낸다. */
  const setupActivatedFixedCampaign = async (
    projectId: number,
    suffix: string,
    useLimitPerUser: number,
  ): Promise<string> => {
    const createRes = await request(app.getHttpServer())
      .post('/campaigns')
      .set('Authorization', `Bearer ${saAccessToken}`)
      .send({
        project_id: projectId,
        name: `E2E S2S 캠페인 ${suffix}`,
        campaign_start: '2020-01-01 00:00:00', // 현재 시각이 반드시 기간 내여야 reserve가 성공한다
        campaign_end: '2030-01-01 00:00:00',
        code_type: 2, // FIXED
        requested_qty: 10,
        use_limit_per_user: useLimitPerUser,
        reward_data: { item_id: 1001, item_amount: 100 },
      })
      .expect(200);
    const campaign = success<CampaignResponseDto>(createRes).data;

    const codeValue = `E2E_S2S_CODE_${suffix}`;
    const issueRes = await request(app.getHttpServer())
      .post(`/campaigns/${campaign.coupon_campaign_id}/codes`)
      .set('Authorization', `Bearer ${saAccessToken}`)
      .send({ code_value: codeValue })
      .expect(200);
    const issued = success<IssueCodesResultDto>(issueRes).data;

    const patchRes = await request(app.getHttpServer())
      .patch(`/campaigns/${campaign.coupon_campaign_id}`)
      .set('Authorization', `Bearer ${saAccessToken}`)
      .send({
        edit_count: campaign.edit_count,
        usable_qty: issued.generated_qty,
      })
      .expect(200);
    const patched = success<CampaignResponseDto>(patchRes).data;

    await request(app.getHttpServer())
      .post(`/campaigns/${campaign.coupon_campaign_id}/status`)
      .set('Authorization', `Bearer ${saAccessToken}`)
      .send({ edit_count: patched.edit_count, status: 2 })
      .expect(200);

    return codeValue;
  };

  /** 코드는 발급하지만 캠페인은 대기(status=1) 상태로 남겨둔다 — CAMPAIGN_NOT_USABLE 재현용. */
  const setupInactiveFixedCampaign = async (
    projectId: number,
    suffix: string,
  ): Promise<string> => {
    const createRes = await request(app.getHttpServer())
      .post('/campaigns')
      .set('Authorization', `Bearer ${saAccessToken}`)
      .send({
        project_id: projectId,
        name: `E2E S2S 미활성 캠페인 ${suffix}`,
        campaign_start: '2020-01-01 00:00:00',
        campaign_end: '2030-01-01 00:00:00',
        code_type: 2,
        requested_qty: 1,
        reward_data: { item_id: 1001, item_amount: 100 },
      })
      .expect(200);
    const campaign = success<CampaignResponseDto>(createRes).data;

    const codeValue = `E2E_S2S_CODE_${suffix}`;
    await request(app.getHttpServer())
      .post(`/campaigns/${campaign.coupon_campaign_id}/codes`)
      .set('Authorization', `Bearer ${saAccessToken}`)
      .send({ code_value: codeValue })
      .expect(200);

    return codeValue;
  };

  /** S2S 서명 헤더를 계산해 POST 요청을 보낸다. */
  const s2sPost = (path: string, body: Record<string, unknown>) => {
    const bodyString = JSON.stringify(body);
    const headers = buildS2sHeaders(creds, 'POST', path, '', bodyString);
    return request(app.getHttpServer()).post(path).set(headers).send(body);
  };

  describe('POST /v1/coupons/:code/reserve → confirm → 미컨슘 조회', () => {
    it('reserve 성공 후 미컨슘 목록에 나타나고, confirm 후에는 사라진다', async () => {
      const reserveRes = await s2sPost(`/v1/coupons/${codeA}/reserve`, {
        game_user_id: 'e2e_player_A1',
      }).expect(200);
      const reserved = success<ReserveResultDto>(reserveRes).data;
      expect(reserved.code_value).toBe(codeA);
      expect(reserved.reward_data).toEqual({ item_id: 1001, item_amount: 100 });

      const unconfirmedRes = await s2sPost('/v1/coupons/unconfirmed', {
        game_user_id: 'e2e_player_A1',
      }).expect(200);
      const unconfirmedBody = success<{ items: UnconfirmedItemDto[] }>(
        unconfirmedRes,
      );
      expect(
        unconfirmedBody.data.items.some((i) => i.code_value === codeA),
      ).toBe(true);

      const confirmRes = await s2sPost(`/v1/coupons/${codeA}/confirm`, {
        game_user_id: 'e2e_player_A1',
      }).expect(200);
      const confirmed = success<ConfirmResultDto>(confirmRes).data;
      expect(confirmed.coupon_code_usage_id).toBe(
        reserved.coupon_code_usage_id,
      );

      const afterConfirmRes = await s2sPost('/v1/coupons/unconfirmed', {
        game_user_id: 'e2e_player_A1',
      }).expect(200);
      expect(
        success<{ items: UnconfirmedItemDto[] }>(afterConfirmRes).data.items,
      ).toEqual([]);
    });

    it('use_limit_per_user=1인 코드를 같은 유저가 재시도하면 동일한 사용이력을 멱등하게 반환한다', async () => {
      const first = await s2sPost(`/v1/coupons/${codeA}/reserve`, {
        game_user_id: 'e2e_player_A2',
      }).expect(200);
      const second = await s2sPost(`/v1/coupons/${codeA}/reserve`, {
        game_user_id: 'e2e_player_A2',
      }).expect(200);

      expect(success<ReserveResultDto>(second).data.coupon_code_usage_id).toBe(
        success<ReserveResultDto>(first).data.coupon_code_usage_id,
      );
    });

    it('FIXED 코드는 서로 다른 유저가 각자 독립적으로 reserve할 수 있다(다중유저 공유 코드)', async () => {
      const userXRes = await s2sPost(`/v1/coupons/${codeA}/reserve`, {
        game_user_id: 'e2e_player_A3',
      }).expect(200);
      const userYRes = await s2sPost(`/v1/coupons/${codeA}/reserve`, {
        game_user_id: 'e2e_player_A4',
      }).expect(200);

      expect(
        success<ReserveResultDto>(userYRes).data.coupon_code_usage_id,
      ).not.toBe(success<ReserveResultDto>(userXRes).data.coupon_code_usage_id);
    });

    it('use_limit_per_user=2인 코드는 같은 유저가 2번까지만 성공하고 3번째는 USER_USE_LIMIT_EXCEEDED(33003)', async () => {
      await s2sPost(`/v1/coupons/${codeB}/reserve`, {
        game_user_id: 'e2e_player_B1',
      }).expect(200);
      await s2sPost(`/v1/coupons/${codeB}/reserve`, {
        game_user_id: 'e2e_player_B1',
      }).expect(200);

      const res = await s2sPost(`/v1/coupons/${codeB}/reserve`, {
        game_user_id: 'e2e_player_B1',
      }).expect(400);
      expect(failure(res).result).toBe(ResultCode.USER_USE_LIMIT_EXCEEDED);
    });

    describe('confirm의 coupon_code_usage_id (use_limit_per_user=2)', () => {
      /** codeB를 같은 유저로 두 번 reserve해 사용 이력 ID 2개를 반환한다. */
      const reserveTwice = async (gameUserId: string): Promise<number[]> => {
        const ids: number[] = [];
        for (let i = 0; i < 2; i++) {
          const res = await s2sPost(`/v1/coupons/${codeB}/reserve`, {
            game_user_id: gameUserId,
          }).expect(200);
          ids.push(success<ReserveResultDto>(res).data.coupon_code_usage_id);
        }
        expect(ids[0]).not.toBe(ids[1]);
        return ids;
      };

      const confirmB = async (body: Record<string, unknown>) => {
        const res = await s2sPost(`/v1/coupons/${codeB}/confirm`, body).expect(
          200,
        );
        return success<ConfirmResultDto>(res).data;
      };

      const unconfirmedIds = async (gameUserId: string): Promise<number[]> => {
        const res = await s2sPost('/v1/coupons/unconfirmed', {
          game_user_id: gameUserId,
        }).expect(200);
        return success<{ items: UnconfirmedItemDto[] }>(res)
          .data.items.map((i) => i.coupon_code_usage_id)
          .sort((a, b) => a - b);
      };

      it('ID를 지정해 두 번 confirm하면 두 사용 이력이 모두 확인 처리된다', async () => {
        const user = 'e2e_player_B_id';
        const [first, second] = await reserveTwice(user);
        expect(await unconfirmedIds(user)).toEqual([first, second]);

        // 두 번째 이력부터 확인해 "아무 행이나 1건"이 아니라 지정한 행이 처리됨을 검증한다.
        const confirmed = await confirmB({
          game_user_id: user,
          coupon_code_usage_id: second,
        });
        expect(confirmed.coupon_code_usage_id).toBe(second);
        expect(confirmed.confirmed_at).toBeTruthy();
        expect(await unconfirmedIds(user)).toEqual([first]);

        // 같은 ID 재시도는 멱등이고, 아직 확인 안 된 다른 이력을 건드리지 않는다.
        expect(
          await confirmB({ game_user_id: user, coupon_code_usage_id: second }),
        ).toEqual(confirmed);
        expect(await unconfirmedIds(user)).toEqual([first]);

        const last = await confirmB({
          game_user_id: user,
          coupon_code_usage_id: first,
        });
        expect(last.coupon_code_usage_id).toBe(first);
        expect(last.confirmed_at).toBeTruthy();
        expect(await unconfirmedIds(user)).toEqual([]);
      });

      it('ID 없이 confirm하면 기존처럼 같은 1건만 반복 처리한다(하위호환)', async () => {
        const user = 'e2e_player_B_legacy';
        const ids = await reserveTwice(user);

        const first = await confirmB({ game_user_id: user });
        const second = await confirmB({ game_user_id: user });

        expect(ids).toContain(first.coupon_code_usage_id);
        expect(second).toEqual(first);
        expect(await unconfirmedIds(user)).toEqual(
          ids.filter((id) => id !== first.coupon_code_usage_id),
        );
      });

      it('다른 유저·다른 코드·존재하지 않는 ID면 USAGE_NOT_FOUND(31006)이고 어떤 이력도 바뀌지 않는다', async () => {
        const owner = 'e2e_player_B_owner';
        const other = 'e2e_player_B_other';
        const ownerIds = await reserveTwice(owner);
        const otherIds = await reserveTwice(other);

        const attempts: [string, string, number][] = [
          [codeB, other, ownerIds[0]], // 다른 유저의 ID
          [codeA, owner, ownerIds[0]], // 다른 코드의 ID
          [codeB, owner, Number.MAX_SAFE_INTEGER], // 존재하지 않는 ID
        ];
        for (const [code, user, usageId] of attempts) {
          const res = await s2sPost(`/v1/coupons/${code}/confirm`, {
            game_user_id: user,
            coupon_code_usage_id: usageId,
          }).expect(404);
          expect(failure(res).result).toBe(ResultCode.USAGE_NOT_FOUND);
        }

        expect(await unconfirmedIds(owner)).toEqual(ownerIds);
        expect(await unconfirmedIds(other)).toEqual(otherIds);
      });

      it.each([0, -1, 1.5, '1', 1e30])(
        'ID 형식이 잘못되면(%p) INVALID_FIELD_FORMAT(30002)',
        async (usageId) => {
          const res = await s2sPost(`/v1/coupons/${codeB}/confirm`, {
            game_user_id: 'e2e_player_B_format',
            coupon_code_usage_id: usageId,
          }).expect(400);
          expect(failure(res).result).toBe(ResultCode.INVALID_FIELD_FORMAT);
        },
      );
    });

    it.each([
      ['끝 공백', (code: string) => `${code} `],
      ['앞·중간 공백', (code: string) => ` ${code.replace('_', '_ ')}`],
      ['전각 공백·탭', (code: string) => `\u3000${code}\t`],
    ])(
      '%s이 섞인 코드도 reserve/confirm이 정상 처리된다',
      async (name, add) => {
        const path = `/v1/coupons/${encodeURIComponent(add(codeA))}`;
        const body = { game_user_id: `e2e_space_${name}` };

        const reserved = success<ReserveResultDto>(
          await s2sPost(`${path}/reserve`, body).expect(200),
        ).data;
        expect(reserved.code_value).toBe(codeA);
        const confirmed = success<ConfirmResultDto>(
          await s2sPost(`${path}/confirm`, body).expect(200),
        ).data;
        expect(confirmed.coupon_code_usage_id).toBe(
          reserved.coupon_code_usage_id,
        );
      },
    );

    it('NFD로 발급·사용한 한글 코드는 NFC로 저장되어 정상 처리된다', async () => {
      const unconfirmed = success<{ items: UnconfirmedItemDto[] }>(
        await s2sPost('/v1/coupons/unconfirmed', {
          game_user_id: '유저 1',
        }).expect(200),
      );
      expect(unconfirmed.data.items).toEqual([]);

      const path = `/v1/coupons/${encodeURIComponent(codeKo.normalize('NFD'))}`;
      const reserveRes = await s2sPost(`${path}/reserve`, {
        game_user_id: '유저 1',
      }).expect(200);
      expect(success<ReserveResultDto>(reserveRes).data.code_value).toBe(
        codeKo.normalize('NFC'),
      );
      await s2sPost(`${path}/confirm`, { game_user_id: '유저 1' }).expect(200);
    });

    it.each(['reserve', 'confirm'])(
      '%s: code가 50자를 넘거나, 제어문자가 있거나, 공백뿐이면 INVALID_FIELD_FORMAT(30002)',
      async (action) => {
        for (const code of ['x'.repeat(51), 'A\x1bB', ' \u3000']) {
          const res = await s2sPost(
            `/v1/coupons/${encodeURIComponent(code)}/${action}`,
            { game_user_id: 'e2e_player_code_format' },
          ).expect(400);
          expect(failure(res).result).toBe(ResultCode.INVALID_FIELD_FORMAT);
        }
        // 길이는 공백 제거 후에 검사한다 — 제거 후 51자는 거부, 50자는 통과(코드 없음).
        for (const [length, status, result] of [
          [51, 400, ResultCode.INVALID_FIELD_FORMAT],
          [50, 404, ResultCode.COUPON_CODE_NOT_FOUND],
        ]) {
          const padded = encodeURIComponent(`     ${'x'.repeat(length)}     `);
          const res = await s2sPost(`/v1/coupons/${padded}/${action}`, {
            game_user_id: 'e2e_player_code_format',
          }).expect(status);
          expect(failure(res).result).toBe(result);
        }
        // 경계값 50자는 형식을 통과해 "코드 없음"까지 간다.
        const res = await s2sPost(`/v1/coupons/${'x'.repeat(50)}/${action}`, {
          game_user_id: 'e2e_player_code_format',
        }).expect(404);
        expect(failure(res).result).toBe(ResultCode.COUPON_CODE_NOT_FOUND);
      },
    );

    it('game_user_id에 제어문자가 있으면 INVALID_FIELD_FORMAT(30002)', async () => {
      for (const path of [
        `/v1/coupons/${codeA}/reserve`,
        `/v1/coupons/${codeA}/confirm`,
        '/v1/coupons/unconfirmed',
      ]) {
        const res = await s2sPost(path, { game_user_id: 'u\n1' }).expect(400);
        expect(failure(res).result).toBe(ResultCode.INVALID_FIELD_FORMAT);
      }
    });

    it('캠페인이 활성화되지 않았으면 CAMPAIGN_NOT_USABLE(33002)', async () => {
      const res = await s2sPost(`/v1/coupons/${codeC}/reserve`, {
        game_user_id: 'e2e_player_C1',
      }).expect(400);
      expect(failure(res).result).toBe(ResultCode.CAMPAIGN_NOT_USABLE);
    });

    it('존재하지 않는 코드는 COUPON_CODE_NOT_FOUND(31005)', async () => {
      const res = await s2sPost('/v1/coupons/NO_SUCH_CODE/reserve', {
        game_user_id: 'e2e_player_ghost',
      }).expect(404);
      expect(failure(res).result).toBe(ResultCode.COUPON_CODE_NOT_FOUND);
    });

    it('reserve 이력이 없는데 confirm하면 USAGE_NOT_FOUND(31006)', async () => {
      const res = await s2sPost(`/v1/coupons/${codeA}/confirm`, {
        game_user_id: 'e2e_player_never_reserved',
      }).expect(404);
      expect(failure(res).result).toBe(ResultCode.USAGE_NOT_FOUND);
    });
  });

  describe('S2S 인증 실패 케이스', () => {
    it('인증 헤더가 없으면 S2S_MISSING_AUTH_HEADER(10012)', async () => {
      const res = await request(app.getHttpServer())
        .post(`/v1/coupons/${codeA}/reserve`)
        .send({ game_user_id: 'e2e_player_noauth' })
        .expect(401);
      expect(failure(res).result).toBe(ResultCode.S2S_MISSING_AUTH_HEADER);
    });

    it('서명이 일치하지 않으면 S2S_SIGNATURE_MISMATCH(10011)', async () => {
      const path = `/v1/coupons/${codeA}/reserve`;
      const body = { game_user_id: 'e2e_player_badsig' };
      const headers = buildS2sHeaders(
        creds,
        'POST',
        path,
        '',
        JSON.stringify(body),
      );
      headers['X-API-Signature'] = '0'.repeat(64); // 형식은 맞지만 실제로는 틀린 서명

      const res = await request(app.getHttpServer())
        .post(path)
        .set(headers)
        .send(body)
        .expect(401);
      expect(failure(res).result).toBe(ResultCode.S2S_SIGNATURE_MISMATCH);
    });

    it('존재하지 않는 API Key는 S2S_INVALID_API_KEY(10010)', async () => {
      const badCreds: S2sCredentials = {
        apiKey: 'no-such-api-key',
        apiSecret: creds.apiSecret,
      };
      const path = `/v1/coupons/${codeA}/reserve`;
      const body = { game_user_id: 'e2e_player_badkey' };
      const headers = buildS2sHeaders(
        badCreds,
        'POST',
        path,
        '',
        JSON.stringify(body),
      );

      const res = await request(app.getHttpServer())
        .post(path)
        .set(headers)
        .send(body)
        .expect(401);
      expect(failure(res).result).toBe(ResultCode.S2S_INVALID_API_KEY);
    });

    it('동일한 (timestamp,nonce,signature)로 같은 요청을 재전송하면 S2S_NONCE_REUSED(10015)', async () => {
      const path = `/v1/coupons/${codeA}/reserve`;
      const body = { game_user_id: 'e2e_player_replay' };
      const bodyString = JSON.stringify(body);
      const headers = buildS2sHeaders(creds, 'POST', path, '', bodyString);

      await request(app.getHttpServer())
        .post(path)
        .set(headers)
        .send(body)
        .expect(200);

      const res = await request(app.getHttpServer())
        .post(path)
        .set(headers) // timestamp/nonce/signature 그대로 재사용 — 재전송 시도
        .send(body)
        .expect(401);
      expect(failure(res).result).toBe(ResultCode.S2S_NONCE_REUSED);
    });
  });
});
