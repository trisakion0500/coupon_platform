# 10_API_COMMON.md

## 개요

본 문서는 Coupon Platform 관리 콘솔 API의 공통 규약을 정의한다.

적용 구간

```text
관리 콘솔 Frontend ↔ Coupon Platform API
```

게임서버 ↔ Coupon Platform 간 S2S 호출 규약은 [09_AUTH_SECURITY.md](./09_AUTH_SECURITY.md) 2장을 따른다. 사용자 인증(토큰/세션) 정책은 [09_AUTH_SECURITY.md](./09_AUTH_SECURITY.md) 1장에 정의되어 있으며, 본 문서에서는 반복하지 않는다.

---

# 1. HTTP Status Code 정책

Coupon Platform API는 HTTP Status Code와 Result Code를 함께 사용한다. 클라이언트는 HTTP Status Code와 Result Code를 모두 확인해야 한다.

## 1.1 Result Code 범위

| Range       | Description    |
| ----------- | -------------- |
| 0           | Success        |
| 10000~19999 | Authentication |
| 20000~29999 | Authorization  |
| 30000~39999 | Validation     |
| 40000~49999 | Rate Limit     |
| 50000~59999 | System         |

## 1.2 Validation 세부 범위

| Range       | Description                |
| ----------- | --------------------------- |
| 30000~30999 | 입력값 오류                |
| 31000~31999 | 조회 대상 없음 (Not Found) |
| 32000~32999 | 중복 데이터                |
| 33000~33999 | 쿠폰 사용 제약 (코드 상태/캠페인 사용가능여부/사용자 한도 등 reserve/confirm 전용) |

## 1.3 HTTP Status Code 매핑

| HTTP Status               | Result Range | Description             |
| -------------------------- | ------------ | ------------------------ |
| 200 OK                    | 0            | 정상 처리                |
| 202 Accepted               | 0            | 비동기 처리 접수(즉시 완료되지 않음, 예: 쿠폰 코드 대량생성) |
| 400 Bad Request            | 30000~39999  | Validation               |
| 401 Unauthorized           | 10000~19999  | Authentication            |
| 403 Forbidden              | 20000~29999  | Authorization             |
| 404 Not Found              | 31000~31999  | Validation (Not Found)   |
| 408 Request Timeout        | 50002        | System (API 실행 타임아웃, 아래 예외 참고) |
| 429 Too Many Requests      | 40000~49999  | Rate Limit                |
| 500 Internal Server Error  | 50000~59999  | System                    |

50002는 System 범위(`50000~59999`)에 속하지만 예외적으로 500이 아니라 408을 쓴다 — 서버 내부 결함이 아니라 처리 시간 초과가 원인이라는 걸 클라이언트가 구분할 수 있어야 하기 때문이다.

## 1.4 응답 예시

### 200 OK

```json
{
  "result": 0,
  "data": {}
}
```

### 400 Bad Request

```json
{
  "result": 30001,
  "message": "Invalid parameter"
}
```

### 401 Unauthorized

```json
{
  "result": 10004,
  "message": "Login required"
}
```

### 403 Forbidden

```json
{
  "result": 20001,
  "message": "Permission denied"
}
```

### 404 Not Found

```json
{
  "result": 31003,
  "message": "User not found"
}
```

### 429 Too Many Requests

```json
{
  "result": 40001,
  "message": "Too many requests"
}
```

### 500 Internal Server Error

```json
{
  "result": 50000,
  "message": "Internal server error"
}
```

## 1.5 오류 처리 원칙

비즈니스 오류를 HTTP 200으로 반환하지 않는다. 모든 비정상 상황은 적절한 HTTP Status Code와 Result Code를 함께 반환한다.

```text
사용자 없음   → 404 Not Found
권한 없음     → 403 Forbidden
```

---

# 2. Pagination 정책

## 2.1 적용 대상

| API              | 설명        |
| ----------------- | ----------- |
| GET /companies    | 회사 목록   |
| GET /projects     | 프로젝트 목록 |
| GET /users        | 사용자 목록 |
| GET /user-roles   | 사용자 권한(user_role) 목록 |
| GET /log-audits   | 감사 로그 목록 |
| GET /campaigns    | 캠페인 목록 |
| GET /campaigns/{id}/codes | 쿠폰 코드 목록 |
| GET /campaigns/{id}/usages | 쿠폰 사용 이력(관리 콘솔 조회) |
| POST /coupons/unconfirmed (`game_user_id` 미지정, 전체유저 조회) | 미컨슘 쿠폰 사용 기록 목록 |

## 2.2 미적용 대상 (전체 로드)

| API             | 표현 방식                  |
| --------------- | --------------------------- |
| POST /coupons/unconfirmed (`game_user_id` 지정, 특정유저 조회) | 한 유저의 미컨슘 건은 소수라 페이지네이션 없이 전체 반환 |

## 2.3 요청 파라미터

| Name      | Required | Description                   |
| --------- | -------- | ------------------------------ |
| page      | N        | 페이지 번호 (1부터 시작). 기본 1 |
| page_size | N        | 20/30/50/100 중 선택. 기본 20  |

## 2.4 응답 형식

```json
{
  "result": 0,
  "data": {
    "page": 1,
    "page_size": 20,
    "total_count": 100,
    "items": [
      { "...": "생략" }
    ]
  }
}
```

---

# 3. 배열 응답 정책

배열 타입 필드는 `null`을 허용하지 않으며 데이터가 없을 경우 빈 배열 `[]`로 반환한다.

---

# 4. 날짜/시간 형식

## 4.1 형식

```text
YYYY-MM-DD HH:mm:ss
```

예시: `2026-06-22 10:00:00`

## 4.2 전송 방식

날짜/시간 값은 문자열(String)로 전송한다.

## 4.3 타임존 정책

API 요청/응답 및 데이터베이스 저장 시 타임존 변환을 수행하지 않는다. 서비스와 데이터베이스는 동일한 타임존 환경에서 운영한다.

---

# 5. 보안 정책

## 5.1 CORS 정책

허용 오리진은 환경변수(`CORS_ALLOWED_ORIGINS`)로 관리하며, 미등록 오리진의 요청은 차단한다.

## 5.2 CSP (Content-Security-Policy) 정책

`helmet()`의 기본 정책을 그대로 사용한다.

```text
default-src 'self'; base-uri 'self'; font-src 'self' https: data:; form-action 'self';
frame-ancestors 'self'; img-src 'self' data:; object-src 'none'; script-src 'self';
script-src-attr 'none'; style-src 'self' https: 'unsafe-inline'; upgrade-insecure-requests
```

이 서비스는 순수 JSON API라 브라우저가 HTML로 렌더링할 대상이 없어 CSP가 실제로 무언가를 차단하는 상황은 거의 없다 — 프록시(nginx 등) 유무를 가정하지 않고 앱 레벨에서도 최소한의 보안 헤더를 갖추기 위한 방어적 설정이다.

`SWAGGER_ENABLED=true`(Swagger UI, HTML)일 때는 인라인 스크립트/스타일이 CSP에 막히므로 CSP만 비활성화하고 나머지 헤더(HSTS, X-Frame-Options, X-Content-Type-Options 등)는 그대로 유지한다.

## 5.3 Rate Limiting 정책

세부 정책은 [09_AUTH_SECURITY.md](./09_AUTH_SECURITY.md) 1.4 참고.

알고리즘은 Fixed Window Counter를 사용한다(`express-rate-limit` 동일 계열 라이브러리 기준). 윈도우 경계에서 최대 `max`의 2배까지 통과하는 경계 버스트가 이론상 가능하지만, 초 단위로 정밀하게 막아야 하는 시나리오가 아니라 로그인 브루트포스 방지 목적으로는 충분해 슬라이딩 윈도우 등 별도 라이브러리는 채택하지 않는다.

## 5.4 세션 정리(Session Cleanup) 정책

세부 정책은 [09_AUTH_SECURITY.md](./09_AUTH_SECURITY.md) 1.3 참고.

서버 기동 시 `node-cron` 계열로 크론 잡을 등록하고, 만료 세션을 정리하는 Stored Procedure를 호출해 대상 행을 DELETE한다. `expired_at`은 로그인 시점에 `JWT_REFRESH_EXPIRES_IN`만큼 더한 절대 시각으로 이미 저장돼 있어, 정리 로직은 만료 기간 값 자체를 알 필요 없이 `NOW()`와 비교만 하면 된다 — `JWT_REFRESH_EXPIRES_IN`을 바꿔도 정리 로직 수정은 불필요하다. `status=1`(활성)이면서 아직 만료되지 않은 세션은 조건에 걸리지 않아 삭제되지 않는다.

---

# 6. Health Check / 공개 설정 조회

## 6.1 Health Check

### Endpoint

```http
GET /health
```

### Permission

Anonymous (인증 불필요)

### Response

```json
{
  "result": 0,
  "data": {
    "status": "ok",
    "server_time": 1785000000000
  }
}
```

`server_time`(UTC epoch ms, 2026-07-25 추가)은 프론트 헤더의 실시간 시계가 클라이언트-서버 시계 오프셋을 계산하는 데 쓰인다 — [18_LAYOUT.md](./18_LAYOUT.md) 2.1 참고.

### 용도

```text
서버 기동 확인
로드밸런서 헬스체크
배포 후 정상 기동 여부 확인
프론트 헤더 실시간 시계의 서버 시각 동기화
```

---

## 6.2 공개 설정 조회

### Endpoint

```http
GET /config/public
```

### Permission

Anonymous (인증 불필요)

### Description

화면 문구에 그대로 노출해야 하는 env 설정값을 프론트가 가져오기 위한 전용 엔드포인트다 — `.env` 원본을 그대로 반환하는 범용 설정 조회 API가 아니라, 민감정보가 아닌 값만 화이트리스트로 추가한다. 예: [13_PROJECT_API.md](./13_PROJECT_API.md) 2.5 API Secret 재발급 확인 문구에 유예기간 일수를 노출할 때 이 값을 쓴다([09_AUTH_SECURITY.md](./09_AUTH_SECURITY.md) 2.6 `API_SECRET_GRACE_PERIOD_DAYS`).

### Response

```json
{
  "result": 0,
  "data": {
    "api_secret_grace_period_days": 7
  }
}
```

---

# 7. 입력값 형식 제약

| 필드            | 허용 문자                          | 길이                          |
| --------------- | ----------------------------------- | ----------------------------- |
| `login_id`      | 영문 대소문자, 숫자, `_`, `.`, `-`  | 제한 없음(DB 컬럼 100자)      |
| `password`      | 제한 없음                           | 4 ~ 72자                      |
| `email`         | 이메일 형식                         | 최대 200자                    |
| `user_name`     | 제한 없음                           | 최대 100자                    |
| `phone_number`  | 제한 없음(서버에서 AES-256-CBC 암호화 저장) | 평문 기준 최대 20자       |
| `department`    | 제한 없음                           | 최대 100자                    |
| `position`      | 제한 없음                           | 최대 100자                    |
| `company_code`  | 영문 대소문자, 숫자, `_`, `.`, `-`  | 1 ~ 20자                      |
| `company_name`  | 제한 없음                           | 최대 100자                    |
| `project_code`  | 영문 대소문자, 숫자, `_`, `.`, `-`  | 1 ~ 20자                      |
| `project_name`  | 제한 없음                           | 최대 100자                    |
| `description`(company/project 공통) | 제한 없음     | 최대 1000자                   |
| `name`(campaign)| 제한 없음                           | 최대 100자                    |
| `code_value`(FIXED) | **공백 불가**(전각 공백·NBSP 등 모든 공백 문자), 제어문자 금지, 그 외 제한 없음(한글 가능). NFC로 정규화해 저장 | 1 ~ 50자                  |
| `reject_reason` | 제한 없음                           | 최대 500자                    |
| `game_user_id`  | 제어문자·줄바꿈 금지, 그 외 제한 없음(게임서버 원문 문자열 그대로 저장) | 최대 100자                |

---

# 8. 전체 오류 코드 목록

## 10000 — Authentication

| 코드  | 설명                  |
| ----- | --------------------- |
| 10001 | 로그인 실패           |
| 10002 | 비밀번호 불일치       |
| 10003 | Access Token 만료     |
| 10004 | 로그인 필요           |
| 10005 | 가입승인대기          |
| 10006 | 가입반려              |
| 10007 | 사용중지 계정         |
| 10008 | Refresh Token 만료    |
| 10009 | 유효하지 않은 Session |
| 10010 | S2S 인증 실패 — API Key 없음/유효하지 않음 |
| 10011 | S2S 인증 실패 — 서명(Signature) 불일치 |
| 10012 | S2S 인증 실패 — 필수 인증 헤더 누락/형식 오류 |
| 10013 | S2S 인증 실패 — Timestamp 허용범위 초과 |
| 10014 | S2S 인증 실패 — 프로젝트 사용중지 |
| 10015 | S2S 인증 실패 — Nonce 재사용 감지(재전송 의심) |

## 20000 — Authorization

| 코드  | 설명      |
| ----- | --------- |
| 20001 | 권한 없음 |

## 30000 — Validation (입력값)

| 코드  | 설명             |
| ----- | ---------------- |
| 30001 | 필수 입력값 누락 |
| 30002 | 입력값 형식 오류 |
| 30003 | 허용되지 않은 값 |
| 30004 | 상태 전이 불가(현재 상태에서 허용되지 않는 처리 요청) |
| 30005 | 동시 수정 충돌(요청에 실린 `edit_count`가 서버의 현재 값과 다름 — 다른 사용자가 먼저 수정함) |

## 31000 — Validation (Not Found)

| 코드  | 설명          |
| ----- | ------------- |
| 31001 | 회사 없음     |
| 31002 | 프로젝트 없음 |
| 31003 | 사용자 없음   |
| 31004 | 캠페인 없음   |
| 31005 | 쿠폰 코드 없음 |
| 31006 | 소모 기록 없음(reserve 안 된 코드에 confirm 시도, 또는 사용 기록 ID가 코드/유저와 불일치) |
| 31007 | 사용자 권한 배정 없음(user_role 레코드 없음) |
| 31008 | 감사 로그 없음 |

## 32000 — Validation (중복)

| 코드  | 설명        |
| ----- | ----------- |
| 32001 | 중복 데이터 |

## 33000 — Validation (쿠폰 사용 제약)

| 코드  | 설명                          |
| ----- | ----------------------------- |
| 33001 | 쿠폰 코드 이미 소모됨/중지됨 (RANDOM: 이미 사용완료, FIXED: 관리자가 중지) |
| 33002 | 캠페인 사용 불가 (상태 비활성/기간 외/usable_qty 소진) |
| 33003 | 사용자 사용 한도 초과 (`use_limit_per_user`) |

## 40000 — Rate Limit

| 코드  | 설명           |
| ----- | -------------- |
| 40001 | 요청 제한 초과 |

## 50000 — System

| 코드  | 설명                        |
| ----- | --------------------------- |
| 50000 | 시스템 오류(서버 내부 오류) |
| 50001 | 데이터베이스 오류(SP 내부 오류) |
| 50002 | API 실행 타임아웃(`API_EXECUTION_TIMEOUT_MS` 초과, HTTP 408) |

캠페인/코드 발급 관련 오류 코드는 위 표에 반영 완료([19_CAMPAIGN_API.md](./19_CAMPAIGN_API.md) 참고). 쿠폰 사용(reserve/confirm) 관련 오류 코드도 위 표에 반영 완료([20_COUPON_USAGE_API.md](./20_COUPON_USAGE_API.md) 참고). S2S 인증(HMAC 서명 검증) 실패 코드(`10010`~`10015`)도 위 표에 반영 완료([09_AUTH_SECURITY.md](./09_AUTH_SECURITY.md) 2장 참고).

**50002(API 실행 타임아웃)의 한계**: 전역 `TimeoutInterceptor`가 `API_EXECUTION_TIMEOUT_MS` 안에 컨트롤러 핸들러가 응답을 만들지 못하면 408로 끊어 클라이언트에 알리지만, 이미 시작된 SP 호출(mysql2 쿼리)까지 취소하지는 못한다(RxJS `timeout()`은 구독만 취소한다) — 타임아웃 응답이 나간 뒤에도 DB 쪽 작업은 계속 진행되어 결국 커밋될 수 있다. `POST /v1/coupons/reserve`처럼 상태를 바꾸는 API는 이미 확립된 멱등성(`use_limit_per_user` 체크 등, [20_COUPON_USAGE_API.md](./20_COUPON_USAGE_API.md) 참고)에 기대어 재시도해도 안전하도록 설계되어 있다. RANDOM 코드 대량생성처럼 컨트롤러 응답과 분리된 fire-and-forget 백그라운드 작업([07_COUPON_ISSUANCE_SCENARIO.md](./07_COUPON_ISSUANCE_SCENARIO.md) 참고)은 이 인터셉터의 적용 범위 밖이라 영향받지 않는다.
