import { Injectable, Logger } from '@nestjs/common';
import { LogSpExecutorService } from '../common/database/log-sp-executor.service';
import { SpExecutorService } from '../common/database/sp-executor.service';
import { getS2sFailureLogger } from '../common/logging/log4js-logger.service';
import { BusinessException } from '../common/response/business.exception';
import {
  buildPaginatedResult,
  PaginatedResult,
} from '../common/response/pagination';
import { ResultCode } from '../common/response/result-code.enum';
import { UnconfirmedQueryDto } from './dto/unconfirmed-query.dto';

/** s2s-failure.log에 남기는 값 하나의 최대 길이 — URL의 code는 DTO 길이 검증을 거치지 않는다. */
const MAX_LOG_VALUE_LENGTH = 200;

/** log_coupon_use.action (20_COUPON_USAGE_API.md 1.5). */
enum UsageLogAction {
  RESERVE = 10,
  CONFIRM = 20,
}

/**
 * SP_COUPON_RESERVE 성공 시 반환 행 — 20_COUPON_USAGE_API.md 2.1 Response 그대로.
 * `reserve()`의 반환 타입으로 그대로 노출된다(컨트롤러가 이 이름을 참조할 수 있어야 하므로
 * export가 필요 - 별도 타입 별칭을 두면 구조적 타이핑 때문에 오히려 원본 인터페이스 이름을
 * 참조하게 되어 TS4053이 난다).
 */
export interface ReserveResult {
  coupon_code_usage_id: number;
  coupon_campaign_id: number;
  code_value: string;
  game_user_id: string;
  reward_data: Record<string, unknown>;
  created_at: string;
}

/** SP_COUPON_CONFIRM 성공 시 반환 행 — coupon_campaign_id는 로그 기록 전용(공개 응답에는 없음). */
interface ConfirmRow {
  coupon_code_usage_id: number;
  coupon_campaign_id: number;
  confirmed_at: string;
}

/** POST /v1/coupons/{code}/confirm 응답(20_COUPON_USAGE_API.md 2.2) — coupon_campaign_id 제외. */
export interface ConfirmResult {
  coupon_code_usage_id: number;
  confirmed_at: string;
}

/** SP_COUPON_CODE_GET_BY_VALUE 반환 행 — 실패 로그의 coupon_campaign_id 보강 전용. */
interface CodeLookupRow {
  coupon_code_id: number;
  coupon_campaign_id: number;
  status: number;
}

/** SP_COUPON_UNCONFIRMED_LIST 반환 행 — 두 모드(특정유저/전체유저) 공통. */
interface UnconfirmedRow {
  coupon_code_usage_id: number | null;
  code_value: string | null;
  game_user_id: string;
  coupon_campaign_id: number | null;
  reward_data: Record<string, unknown>;
  created_at: string;
  total_count: number;
}

export interface UnconfirmedItem {
  coupon_code_usage_id: number;
  code_value: string;
  game_user_id: string;
  coupon_campaign_id: number;
  reward_data: Record<string, unknown>;
  created_at: string;
}

/** POST /v1/coupons/unconfirmed 응답 — 특정유저 모드는 items만, 전체유저 모드는 페이지네이션 포함. */
export type UnconfirmedResult =
  { items: UnconfirmedItem[] } | PaginatedResult<UnconfirmedItem>;

/** RESERVE 실패 result 코드 -> log_coupon_use.result_type(20_COUPON_USAGE_API.md 4장). */
const RESERVE_LOG_TYPE_MAP: Record<number, number> = {
  [ResultCode.COUPON_CODE_NOT_FOUND]: 10,
  [ResultCode.COUPON_CODE_ALREADY_USED_OR_STOPPED]: 20,
  [ResultCode.CAMPAIGN_NOT_USABLE]: 30,
  [ResultCode.USER_USE_LIMIT_EXCEEDED]: 40,
};

/** CONFIRM 실패 result 코드 -> log_coupon_use.result_type(20_COUPON_USAGE_API.md 4장). */
const CONFIRM_LOG_TYPE_MAP: Record<number, number> = {
  [ResultCode.COUPON_CODE_NOT_FOUND]: 10,
  [ResultCode.USAGE_NOT_FOUND]: 50,
};

/**
 * 20_COUPON_USAGE_API.md 2장(Reserve/Confirm) + 3장(미컨슘 조회) 3개 엔드포인트의 비즈니스
 * 로직. 게임서버가 S2S(API Key+HMAC)로 호출하는 도메인이라 `user_role` 권한 체계와 무관하고,
 * `project_id`는 `S2sAuthGuard`가 인증한 값을 컨트롤러가 그대로 전달한다(08_COUPON_USAGE_SCENARIO.md
 * 1.3 - 코드 조회 자체가 `WHERE project_id=? AND code_value=?`로 스코핑되어 다른 프로젝트
 * 소속 코드는 존재하지 않는 것과 동일하게 처리됨).
 *
 * @author trisakion
 */
@Injectable()
export class CouponUsageService {
  private readonly logger = new Logger(CouponUsageService.name);

  constructor(
    private readonly spExecutor: SpExecutorService,
    private readonly logSpExecutor: LogSpExecutorService,
  ) {}

  /**
   * 쿠폰 코드 예약(=즉시 소모 확정, 20_COUPON_USAGE_API.md 2.1). 성공/실패 여부와 무관하게
   * 매 호출마다 log_coupon_use에 기록한다(1.5) - 실패 시 코드가 존재했던 경우(33001/33002/
   * 33003)는 {@link resolveCampaignIdForLog}로 campaign_id를 보강한다.
   *
   * `gameUserId`가 `ReserveCouponDto`에서 `@IsOptional()`로 넘어오므로(30001 정확한 반환을
   * 위한 이유는 그 파일 주석 참고) 여기서 누락 여부를 가장 먼저 명시적으로 체크한다 —
   * `listUnconfirmed`와 동일한 패턴. 실패(result!==0)는 전부 {@link logS2sFailure}로 운영
   * 로그(`logs/s2s-failure.log`)에도 남긴다.
   */
  async reserve(
    projectId: number,
    companyCode: string,
    projectCode: string,
    codeValue: string,
    gameUserId: string | undefined,
    callerIp: string | null,
  ): Promise<ReserveResult> {
    if (gameUserId === undefined) {
      this.logS2sFailure(
        companyCode,
        projectCode,
        null,
        { code: codeValue },
        ResultCode.REQUIRED_FIELD_MISSING,
      );
      throw new BusinessException(ResultCode.REQUIRED_FIELD_MISSING);
    }

    let result: number;
    let data: ReserveResult[] | undefined;
    try {
      ({ result, data } = await this.spExecutor.callProcedure<ReserveResult[]>(
        'SP_COUPON_RESERVE',
        [projectId, codeValue, gameUserId],
      ));
    } catch (err) {
      // callProcedure는 SP의 시스템 오류(50001)를 {result,data}로 반환하지 않고 즉시
      // BusinessException(DATABASE_ERROR)을 던진다 — 그러면 아래 result!==0 분기 자체에
      // 도달하지 못해 logS2sFailure가 조용히 스킵되던 문제(2026-07-27 발견)를 여기서 막는다.
      if (err instanceof BusinessException) {
        this.logS2sFailure(
          companyCode,
          projectCode,
          null,
          { code: codeValue, game_user_id: gameUserId },
          err.resultCode,
        );
      }
      throw err;
    }

    if (result === 0 && data?.[0]) {
      const row = data[0];
      void this.logAttempt(
        UsageLogAction.RESERVE,
        projectId,
        row.coupon_campaign_id,
        codeValue,
        gameUserId,
        0,
        callerIp,
      );
      return row;
    }

    const campaignId = await this.resolveCampaignIdForLog(
      result,
      projectId,
      codeValue,
    );
    void this.logAttempt(
      UsageLogAction.RESERVE,
      projectId,
      campaignId,
      codeValue,
      gameUserId,
      RESERVE_LOG_TYPE_MAP[result] ?? 0,
      callerIp,
    );
    this.logS2sFailure(
      companyCode,
      projectCode,
      campaignId,
      { code: codeValue, game_user_id: gameUserId },
      result,
    );

    // SpCallResult.result는 여러 도메인이 공유하는 SP 호출 유틸의 반환 타입이라 plain number다
    // (04_DEV_CONVENTIONS.md 3.4) — ResultCode(숫자 enum)와 직접 비교하면
    // no-unsafe-enum-comparison에 걸려 여기서만 지역적으로 단언한다.
    const resultCode: ResultCode = result;
    if (resultCode === ResultCode.COUPON_CODE_NOT_FOUND) {
      throw new BusinessException(ResultCode.COUPON_CODE_NOT_FOUND);
    }
    if (resultCode === ResultCode.COUPON_CODE_ALREADY_USED_OR_STOPPED) {
      throw new BusinessException(
        ResultCode.COUPON_CODE_ALREADY_USED_OR_STOPPED,
      );
    }
    if (resultCode === ResultCode.CAMPAIGN_NOT_USABLE) {
      throw new BusinessException(ResultCode.CAMPAIGN_NOT_USABLE);
    }
    if (resultCode === ResultCode.USER_USE_LIMIT_EXCEEDED) {
      throw new BusinessException(ResultCode.USER_USE_LIMIT_EXCEEDED);
    }
    throw new BusinessException(ResultCode.INTERNAL_ERROR);
  }

  /**
   * 쿠폰 사용 지급결과 기록(20_COUPON_USAGE_API.md 2.2) - reserve와 동일하게 성공/실패 무관
   * 매 호출마다 log_coupon_use에 기록한다. 컨트롤러/클라이언트에는 공개 응답 필드
   * (coupon_code_usage_id/confirmed_at)만 명시적으로 재구성해 반환한다 - SP가 로깅용으로
   * 함께 내려주는 coupon_campaign_id는 여기서 걸러진다(15_LOG_AUDIT_API.md 구현 때 확립한
   * "응답 객체는 항상 명시적으로 재구성" 원칙과 동일). `gameUserId` 누락 체크는 `reserve`와
   * 동일한 이유로 가장 먼저 수행하고, 실패는 동일하게 {@link logS2sFailure}로도 남긴다.
   *
   * `couponCodeUsageId`(reserve 응답의 사용 기록 ID)를 넘기면 그 기록만 처리하고, 생략하면
   * 코드+유저로 찾은 1건을 처리한다(ID를 보내지 않는 기존 클라이언트 호환).
   */
  async confirm(
    projectId: number,
    companyCode: string,
    projectCode: string,
    codeValue: string,
    gameUserId: string | undefined,
    callerIp: string | null,
    couponCodeUsageId?: number,
  ): Promise<ConfirmResult> {
    if (gameUserId === undefined) {
      this.logS2sFailure(
        companyCode,
        projectCode,
        null,
        { code: codeValue },
        ResultCode.REQUIRED_FIELD_MISSING,
      );
      throw new BusinessException(ResultCode.REQUIRED_FIELD_MISSING);
    }

    const failureParams: Record<string, string> = {
      code: codeValue,
      game_user_id: gameUserId,
    };
    if (couponCodeUsageId != null) {
      failureParams.coupon_code_usage_id = String(couponCodeUsageId);
    }

    let result: number;
    let data: ConfirmRow[] | undefined;
    try {
      ({ result, data } = await this.spExecutor.callProcedure<ConfirmRow[]>(
        'SP_COUPON_CONFIRM',
        [projectId, codeValue, gameUserId, couponCodeUsageId ?? null],
      ));
    } catch (err) {
      // reserve()와 동일한 이유(위 주석 참고) — DB 시스템 오류도 s2s-failure.log에 남긴다.
      if (err instanceof BusinessException) {
        this.logS2sFailure(
          companyCode,
          projectCode,
          null,
          failureParams,
          err.resultCode,
        );
      }
      throw err;
    }

    if (result === 0 && data?.[0]) {
      const row = data[0];
      void this.logAttempt(
        UsageLogAction.CONFIRM,
        projectId,
        row.coupon_campaign_id,
        codeValue,
        gameUserId,
        0,
        callerIp,
      );
      return {
        coupon_code_usage_id: row.coupon_code_usage_id,
        confirmed_at: row.confirmed_at,
      };
    }

    const campaignId = await this.resolveCampaignIdForLog(
      result,
      projectId,
      codeValue,
    );
    void this.logAttempt(
      UsageLogAction.CONFIRM,
      projectId,
      campaignId,
      codeValue,
      gameUserId,
      CONFIRM_LOG_TYPE_MAP[result] ?? 0,
      callerIp,
    );
    this.logS2sFailure(
      companyCode,
      projectCode,
      campaignId,
      failureParams,
      result,
    );

    // reserve()와 동일한 이유(no-unsafe-enum-comparison) — 여기서만 지역적으로 단언한다.
    const resultCode: ResultCode = result;
    if (resultCode === ResultCode.COUPON_CODE_NOT_FOUND) {
      throw new BusinessException(ResultCode.COUPON_CODE_NOT_FOUND);
    }
    if (resultCode === ResultCode.USAGE_NOT_FOUND) {
      throw new BusinessException(ResultCode.USAGE_NOT_FOUND);
    }
    throw new BusinessException(ResultCode.INTERNAL_ERROR);
  }

  /**
   * 미컨슘 쿠폰 사용 조회(20_COUPON_USAGE_API.md 3장) - `game_user_id` 지정 여부로 특정유저
   * (페이지네이션 미적용, 전체 반환)/전체유저(페이지네이션 필수) 모드가 갈린다. `game_user_id`
   * 미지정 상태에서 page/page_size 누락은 정확히 30001로 응답해야 해서(Errors 표) DTO의
   * `@ValidateIf` 대신 여기서 직접 검증한다(UnconfirmedQueryDto 클래스 주석 참고). 이 API는
   * 조회 전용이라 log_coupon_use 기록 대상이 아니다(action 컬럼이 10/20만 정의).
   */
  async listUnconfirmed(
    projectId: number,
    query: UnconfirmedQueryDto,
  ): Promise<UnconfirmedResult> {
    const isSpecificUserMode = query.game_user_id !== undefined;

    if (
      !isSpecificUserMode &&
      (query.page === undefined || query.page_size === undefined)
    ) {
      throw new BusinessException(ResultCode.REQUIRED_FIELD_MISSING);
    }

    const pageSize = isSpecificUserMode ? null : query.page_size!;
    const offset = isSpecificUserMode
      ? null
      : (query.page! - 1) * query.page_size!;

    const { result, data } = await this.spExecutor.callProcedure<
      UnconfirmedRow[]
    >('SP_COUPON_UNCONFIRMED_LIST', [
      projectId,
      query.game_user_id ?? null,
      query.campaign_id ?? null,
      pageSize,
      offset,
    ]);

    if (result !== 0) {
      throw new BusinessException(ResultCode.INTERNAL_ERROR);
    }

    const rows = data ?? [];
    const items: UnconfirmedItem[] = rows
      .filter(
        (row): row is UnconfirmedRow & { coupon_campaign_id: number } =>
          row.coupon_campaign_id !== null,
      )
      .map((row) => ({
        coupon_code_usage_id: row.coupon_code_usage_id!,
        code_value: row.code_value!,
        game_user_id: row.game_user_id,
        coupon_campaign_id: row.coupon_campaign_id,
        reward_data: row.reward_data,
        created_at: row.created_at,
      }));

    if (isSpecificUserMode) {
      // 특정유저 모드는 20_COUPON_USAGE_API.md 3장상 페이지네이션 필드 자체가 없는 응답
      // 셰이프라(page/query.page_size가 애초에 없음) buildPaginatedResult를 쓸 수 없다 —
      // 다른 목록 API와 다른 셰이프인 게 의도된 설계이지 통일 누락이 아니다.
      return { items };
    }

    return buildPaginatedResult(
      { page: query.page!, page_size: query.page_size! },
      rows[0]?.total_count ?? 0,
      items,
    );
  }

  /**
   * SP_COUPON_RESERVE/CONFIRM은 실패 시 RESULT 단일 컬럼만 반환하므로(04_DEV_CONVENTIONS.md
   * 3.4), 코드가 존재했던 실패(RESERVE의 33001/33002/33003, CONFIRM의 31006)의 로그에
   * coupon_campaign_id를 채우려면 별도 조회가 필요하다(SP_COUPON_CODE_GET_BY_VALUE.sql 헤더
   * 주석 참고). 코드없음(31005)이면 조회할 필요가 없어 곧장 NULL을 반환한다. 순수 로깅 보강용
   * 조회라 실패해도(레이스로 그 사이 코드가 사라지는 등) 에러를 전파하지 않고 NULL로 남긴다.
   */
  private async resolveCampaignIdForLog(
    resultCode: ResultCode,
    projectId: number,
    codeValue: string,
  ): Promise<number | null> {
    if (
      resultCode === ResultCode.SUCCESS ||
      resultCode === ResultCode.COUPON_CODE_NOT_FOUND
    ) {
      return null;
    }

    try {
      const { result, data } = await this.spExecutor.callProcedure<
        CodeLookupRow[]
      >('SP_COUPON_CODE_GET_BY_VALUE', [projectId, codeValue]);

      return result === 0 && data?.[0] ? data[0].coupon_campaign_id : null;
    } catch (err) {
      this.logger.warn(
        `SP_COUPON_CODE_GET_BY_VALUE lookup failed while enriching log_coupon_use: ${(err as Error).message}`,
      );
      return null;
    }
  }

  /**
   * log_coupon_use 적재(로그 DB) - 실패해도 메인 흐름에 영향 없는 fire-and-forget.
   * `callerIp`는 컨트롤러가 Express `req.ip`(main.ts의 trust proxy=1 설정으로 프록시 뒤에서도
   * 실제 호출자 IP)를 그대로 넘긴 값 - 이 엔드포인트는 이미 HMAC 서명으로 인증되므로 IP는
   * 인증에 쓰이지 않고, "이 프로젝트의 API Secret이 평소와 다른 IP에서 호출되기 시작했다" 같은
   * 이상징후 탐지·장애 조사 보조 신호로만 쓴다(2026-07-23).
   */
  private async logAttempt(
    action: UsageLogAction,
    projectId: number,
    campaignId: number | null,
    codeValue: string,
    gameUserId: string,
    resultType: number,
    callerIp: string | null,
  ): Promise<void> {
    await this.logSpExecutor.logCall('SP_LOG_COUPON_USE_CREATE', [
      action,
      projectId,
      campaignId,
      codeValue,
      gameUserId,
      resultType,
      callerIp,
    ]);
  }

  /**
   * S2S 사용 API(reserve/confirm)가 실패(result!==0)했을 때 운영자가 빠르게 훑어볼 수 있는
   * 한 줄 로그를 `logs/s2s-failure.log`에 남긴다(2026-07-27) — `log_coupon_use` DB 기록과는
   * 별개로, DB 조회 없이 파일만 tail해도 바로 볼 수 있게 하기 위함이다.
   *
   * 메시지는 JSON 한 줄이다 — `code`(URL 디코딩된 값)와 `game_user_id`는 외부 입력이라 문자열로
   * 이어 붙이면 줄바꿈으로 가짜 로그 줄을 만들 수 있다(로그 인젝션). JSON.stringify가
   * 이스케이프하지 않는 제어문자(DEL/C1)와 유니코드 줄 구분자는 따로 `\uXXXX`로 바꾼다.
   * `campaign_id`는 코드 자체가 존재하지 않았던 실패(31005)나 `game_user_id` 누락(30001)처럼
   * 캠페인을 특정할 수 없는 경우 null로 남는다.
   */
  private logS2sFailure(
    companyCode: string,
    projectCode: string,
    campaignId: number | null,
    params: Record<string, string>,
    resultCode: number,
  ): void {
    const line = JSON.stringify(
      {
        company_code: companyCode,
        project_code: projectCode,
        campaign_id: campaignId,
        params,
        result: resultCode,
        reason: ResultCode[resultCode] ?? 'UNKNOWN',
      },
      (_key, value: unknown) =>
        typeof value === 'string' && value.length > MAX_LOG_VALUE_LENGTH
          ? `${value.slice(0, MAX_LOG_VALUE_LENGTH)}...(truncated)`
          : value,
    ).replace(
      /[\u007f-\u009f\u2028\u2029]/g,
      (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`,
    );

    getS2sFailureLogger().warn(line);
  }
}
