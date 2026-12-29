# 03_DEV_SETUP.md

# 로컬 개발 환경 설정

---

# 1. 사전 요구사항

| 항목    | 버전   |
| ------- | ------ |
| Node.js | 22 LTS |
| MySQL   | 8.4    |
| Git     | 최신 버전 |

---

# 2. 저장소 클론

```bash
git clone https://github.com/trisakion0500/coupon_platform.git
cd coupon_platform
```

## 2.1 커밋 전 크리덴셜 스캔 훅 활성화

저장소 루트에 husky(pre-commit) 설정이 있다 — `.env`/`.mcp.json` 등 크리덴셜 파일이 `.gitignore`로 실제 커버되는지, 스테이징된 파일에 크리덴셜 리터럴이 없는지를 커밋 시점마다 자동 검사한다. backend/frontend 각각의 `npm install`(4.1/6장)과는 별개로, 저장소 루트에서 한 번 더 설치해야 훅이 활성화된다.

```bash
npm install   # 저장소 루트에서 실행 — prepare 스크립트가 .git/hooks에 훅을 연결한다
```

---

# 3. 데이터베이스 초기화

쿠폰 도메인 로그(`log_audit`/`log_coupon_campaign`/`log_coupon_use`)는 메인 서비스 DB와 물리적으로
분리된 별도 DB에 둔다(`04_DEV_CONVENTIONS.md` 1장). 그래서 메인 DB와 로그 DB를 각각 따로 만든다.

## 3.1 메인 DB 생성

```sql
CREATE DATABASE coupon_platform
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_0900_ai_ci;
```

## 3.2 메인 테이블 생성 및 초기 데이터

```bash
mysql -u root -p coupon_platform < database/tables/all_tables.sql
```

## 3.3 Function 생성

Procedure가 Function을 호출하는 경우가 있어(`SP_PROJECT_API_SECRET_ROTATE` → `FN_GET_PROJECT_ROLE_CODE`)
Function을 먼저 만든다.

```bash
mysql -u root -p coupon_platform < database/functions/all_functions.sql
```

## 3.4 Stored Procedure 생성

```bash
mysql -u root -p coupon_platform < database/procedures/all_procedures.sql
```

실행 결과로 아래 초기 데이터가 삽입된다.

| 테이블  | ID  | code            | name                                   | 비고                                            |
| ------- | --- | --------------- | --------------------------------------- | ----------------------------------------------- |
| company | 1   | `ADMIN`         | Administrator Company                   | —                                                |
| company | 2   | `DEV`           | Developer Company                       | —                                                |
| project | 1   | `ADMIN_PROJECT` | Administrator Company Default Project   | company_id=1                                     |
| project | 2   | `DEV_PROJECT`   | Developer Company Default Project       | company_id=2                                     |
| user    | 1   | `sa`            | Super Admin                             | pw=`1234`, company=1, project=1, role=SUPER_ADMIN(10) |
| user    | 2   | `dev`           | Developer                               | pw=`1234`, company=2, project=2, role=DEVELOPER(20)   |
| user    | 3   | `mgr`           | Manager                                 | pw=`1234`, company=2, project=2, role=MANAGER(30)     |
| user    | 4   | `op`            | Operator                                | pw=`1234`, company=2, project=2, role=OPERATOR(40)    |

`project.api_secret` 시드값은 개발용 플레이스홀더라 실제 `ENCRYPTION_KEY`로 복호화되지 않는다 —
`POST /projects/{id}/api-secret/rotate`로 재발급받아야 실제 HMAC 서명 검증까지 테스트할 수 있다
(`project.sql` 헤더 주석 참고).

## 3.5 로그 DB 생성

```sql
CREATE DATABASE coupon_platform_log
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_0900_ai_ci;
```

## 3.6 로그 테이블 생성

```bash
mysql -u root -p coupon_platform_log < database_log/tables/all_log_tables.sql
```

로그 테이블은 FK가 없고 초기 데이터도 없다 — 스키마만 생성하면 된다.

## 3.7 로그 DB용 Stored Procedure 생성

로그 DB 전용 SP(`SP_LOG_AUDIT_CREATE` 등)는 메인 DB SP와 저장 위치가 분리돼 있다(`04_DEV_CONVENTIONS.md` 3.1 — 메인 DB 산출물은 `database/`, 로그 DB 산출물은 `database_log/`).

```bash
mysql -u root -p coupon_platform_log < database_log/procedures/all_procedures_log.sql
```

---

# 4. 백엔드 설정

## 4.1 패키지 설치

```bash
cd backend
npm install
```

## 4.2 환경변수 설정

`backend/.env.example`을 복사해 `backend/.env`를 만들고 값을 채운다.

```bash
cp .env.example .env
```

```env
NODE_ENV=development
PORT=3001

DB_HOST=localhost
DB_PORT=3306
DB_USER=root
DB_PASSWORD=
DB_NAME=coupon_platform
DB_CONNECTION_LIMIT=10
# DB 접속은 항상 TLS. 루프백(localhost/127.0.0.1/::1)이면 생략 가능, 아니면 CA 경로 필수
# DB_SSL_CA=/path/to/ca.pem

LOG_DB_HOST=localhost
LOG_DB_PORT=3306
LOG_DB_USER=root
LOG_DB_PASSWORD=
LOG_DB_NAME=coupon_platform_log
LOG_DB_CONNECTION_LIMIT=10
# LOG_DB_SSL_CA=/path/to/log_ca.pem

JWT_SECRET=<random-string-at-least-32-chars>
JWT_ACCESS_EXPIRES_IN=15m
JWT_REFRESH_EXPIRES_IN=7d

ENCRYPTION_KEY=00000000000000000000000000000000000000000000000000000000000000

API_SECRET_GRACE_PERIOD_DAYS=7
API_SECRET_CLEANUP_CRON=<cron-expression 예: 0 5 * * *>

S2S_TIMESTAMP_TOLERANCE_SEC=300
S2S_NONCE_CLEANUP_CRON=*/10 * * * *

CORS_ALLOWED_ORIGINS=http://localhost:5174

LOG_DEBUG_ERRORS=true
SWAGGER_ENABLED=true

API_EXECUTION_TIMEOUT_MS=30000

LOGIN_RATE_LIMIT_WINDOW_MS=300000
LOGIN_RATE_LIMIT_MAX=10
SESSION_CLEANUP_CRON=0 4 * * *

COUPON_USAGE_RATE_LIMIT_BUCKET_CAPACITY=600
COUPON_USAGE_RATE_LIMIT_REFILL_PER_SEC=10

COUPON_USAGE_COMPANY_RATE_LIMIT_BUCKET_CAPACITY=2400
COUPON_USAGE_COMPANY_RATE_LIMIT_REFILL_PER_SEC=40

CODE_GENERATION_MAX_DB_RETRIES=5
CODE_GENERATION_RETRY_BASE_DELAY_MS=200
CODE_GENERATION_ABORT_STALE_SAFETY_MULTIPLIER=3
CODE_GENERATION_STALE_MONITOR_CRON=*/5 * * * *
CAMPAIGN_EXPIRY_CRON=*/5 * * * *

# Redis(선택) — 아래처럼 false로 두면 Redis 없이도 그대로 개발 가능하다(S2S nonce 재전송 방지가
# DB 전용 경로로, JWT 세션 검증이 순수 DB 경로로 동작). REDIS_ENABLED=true로 켜려면
# REDIS_HOST/REDIS_KEY_PREFIX가 필수다.
REDIS_ENABLED=false
REDIS_HOST=127.0.0.1
REDIS_PORT=6379
REDIS_PASSWORD=
REDIS_KEY_PREFIX=cp:

# JWT 세션 검증(jti) 읽기 캐시 — 카운터 TTL은 캐시 TTL보다 반드시 커야 한다(부팅 시 검증됨)
SESSION_CACHE_TTL_SEC=60
SESSION_CACHE_GENERATION_TTL_SEC=120

# reserve/confirm 유저(game_user_id) 단위 rate limit — REDIS_ENABLED=false면 이 레이어는 완전히 스킵된다
COUPON_USAGE_USER_RATE_LIMIT_WINDOW_SEC=60
COUPON_USAGE_USER_RATE_LIMIT_MAX=30
```

`ENCRYPTION_KEY`는 `phone_number`/`project.api_secret`를 AES-256-GCM으로 암호화하는 데 쓰는 32바이트
hex 키다. 아래 명령으로 생성한다.

```bash
npm run keygen
```

출력된 64자리 hex 문자열을 그대로 `ENCRYPTION_KEY`에 붙여넣는다. 이 키가 없거나 바뀌면 기존에
암호화된 값을 복호화할 수 없으므로, 팀원 간 공유 시 안전한 채널로 전달한다.

**DB 접속은 항상 TLS다.** mysql2 3.27부터 TLS 없는 접속에서는 `caching_sha2_password` 전체 인증에 필요한
서버 공개키 조회가 기본으로 막혀, MySQL을 재시작한 뒤 첫 접속이 `PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED`로
실패할 수 있기 때문이다. MySQL 8.4는 설치 시 자체 서명 인증서를 만들어 기본으로 TLS를 받으므로 로컬에서는
`DB_HOST`/`LOG_DB_HOST`를 루프백(`localhost`/`127.0.0.1`/`::1`)으로 두면 `DB_SSL_CA`/`LOG_DB_SSL_CA` 없이
그대로 접속된다(암호화만 하고 인증서 검증은 하지 않음). 루프백이 아닌 DB에 붙을 때는 그 서버의 CA 인증서
경로를 넣어야 하며, 없으면 서버가 기동하지 않는다. MySQL 쪽에서 TLS를 꺼 두었다면 접속이 실패하니 먼저 켠다.

### 4.2.1 시드 계정 phone_number 정합성

`all_tables.sql`의 시드 데이터(`sa`/`dev`/`mgr`/`op`)는 개발용 플레이스홀더 `phone_number`를
포함한다(실제 `ENCRYPTION_KEY`로 암호화된 값이 아님, `user.sql` 헤더 주석 참고). `GET /auth/me` 등
복호화 경로를 로컬에서 테스트하려면 DB 초기화 직후 아래 명령으로 정리한다.

```bash
npm run fix-seed-phone
```

로컬 `.env`의 `ENCRYPTION_KEY`로 sa/dev/mgr/op의 `phone_number`를 실제 복호화 가능한 값
(`010-0000-0001`~`010-0000-0004`)으로 재암호화한다.

`DB_HOST` 환경변수가 있으면 접속 정보와 `ENCRYPTION_KEY`를 모두 환경변수에서 읽고, 없을 때만
`backend/.env`를 읽는다(`backend/src/scripts/seed-script.util.ts`, 4.2.2도 같다). "v2:"로 시작하지 않는
값만 바꾸는 `--only-placeholder` 옵션은 4.5.1 참고.

> 시드만 있는 새 DB용이다. 이미 쓰던 DB에서 실행하면 시드 계정의 휴대폰번호를 위 더미값으로 덮어쓴다.
> 기존 DB의 암호화 형식을 바꾸는 것은 4.4를 따른다.

### 4.2.2 시드 프로젝트 api_secret 정합성

`project.sql`의 시드 데이터(`ADMIN_PROJECT`/`DEV_PROJECT`)도 4.2.1과 동일한 이유로 개발용
플레이스홀더 `api_secret`을 포함한다(`project.sql` 헤더 주석 참고) — 그 상태로는 이 두 프로젝트로
S2S 호출(reserve/confirm 등)의 서명 검증이 항상 실패한다. DB 초기화 직후 아래 명령으로 정리한다.

```bash
npm run fix-seed-secret
```

로컬 `.env`의 `ENCRYPTION_KEY`로 두 프로젝트의 `api_secret`을 실제 복호화 가능한 값으로
재암호화하고, 콘솔에 평문 `api_key`/`api_secret` 쌍을 출력한다 — 매번 관리 콘솔로 새 프로젝트를
만들지 않고도 시드 프로젝트로 바로 S2S 테스트(`test_game_server` 등)를 할 수 있다.

접속 정보와 `ENCRYPTION_KEY`를 읽는 방식, `--only-placeholder` 옵션은 4.2.1과 같다.

> 시드만 있는 새 DB용이다. 이미 쓰던 DB에서 실행하면 시드 프로젝트의 Secret을 위 더미값으로 덮어써,
> 그 Secret으로 서명하던 게임서버가 바로 실패한다. 기존 DB의 암호화 형식을 바꾸는 것은 4.4를 따른다.

## 4.3 실행

```bash
npm run start:dev
```

서버 기동 확인: `http://localhost:3001/health`

`SWAGGER_ENABLED=true`이면 Swagger UI를 `http://localhost:3001/docs`에서 확인할 수 있다.

## 4.4 기존 DB 암호화 형식 전환 (AES-256-CBC → AES-256-GCM)

2026-12-28 이전 코드로 쓰던 DB는 `user.phone_number`, `project.api_secret`, `project.api_secret_prev`가
구 AES-256-CBC 형식이라 새 버전 서버가 읽지 못한다(서버에 CBC 폴백 없음, 형식은
[09_AUTH_SECURITY.md](./09_AUTH_SECURITY.md) 2.1 "저장 암호화 형식"). 아래 순서로 한 번 변환한다.

1. **백업** — 메인 DB를 덤프한다(로그 DB는 변환 대상이 아니다). 백업 파일은 저장소에 커밋하지 않는다
2. **중지** — `backend`와 `test_game_server`를 모두 멈춘다(변환 중 값이 바뀌지 않게)
3. **SP 재적용** — `database/procedures/SP_PROJECT_GET_BY_API_KEY.sql`을 메인 DB에 다시 적용한다
   (결과에 `api_key`가 추가됐다. 적용하지 않으면 새 서버의 S2S 인증이 오류로 실패한다)
4. **dry-run** — `backend`에서 실행한다. 아무것도 바꾸지 않고 컬럼별 건수만 출력한다

   ```bash
   npm run migrate-encryption
   ```

   복호화나 평문 형식 검사에 실패한 행이 하나라도 있으면 테이블·컬럼·ID만 출력하고 종료 코드 1로 끝난다.
   이 경우 원인을 해결하기 전에는 apply하지 않는다
5. **apply** — 전체를 한 트랜잭션으로 변환한다. 중간에 하나라도 어긋나면 전부 롤백된다.
   `updated_at`·`edit_count`는 바뀌지 않고, 이미 v2인 값은 건너뛰므로 다시 실행해도 안전하다

   ```bash
   npm run migrate-encryption -- --apply
   ```

6. **새 버전 시작** — `backend`와 `test_game_server`를 새 코드로 띄운다

되돌리기: 1번 백업을 복원하고 이전 코드로 띄운다(이전 코드는 v2 형식을 읽지 못한다).

## 4.5 Docker 이미지와 docker compose

이미지는 3개다. 셋 다 레포의 코드와 SQL로 만들고, 비밀 값은 넣지 않는다.

| 이미지 | Dockerfile | 내용 |
| --- | --- | --- |
| `ghcr.io/trisakion0500/coupon_platform-backend` | `backend/Dockerfile` | NestJS 서버(빌드·실행 2단계, `node:22.15.0-bookworm-slim`, node 사용자). 시드 암호화 스크립트(`dist/scripts`)도 들어 있다 |
| `ghcr.io/trisakion0500/coupon_platform-frontend` | `frontend/Dockerfile` | 관리 화면 정적 파일 + nginx(`nginx-unprivileged`, 8080, root 아님). `/api/`는 `/api`를 떼고, `/v1/`(S2S, 경로가 서명 대상)은 경로 그대로 백엔드로 넘긴다 |
| `ghcr.io/trisakion0500/coupon_platform-db` | `docker/db/Dockerfile`(컨텍스트: 레포 루트) | `mysql:8.4.9` + 레포 SQL 5개. 새 볼륨으로 처음 뜰 때만 DB 2개 생성·권한 부여·SQL 적재·CA 인증서 내보내기를 한다 |

### 4.5.1 docker compose로 실행

레포 루트의 `compose.yaml`이 mysql, redis, seed(시드 계정 전화번호·시드 프로젝트 Secret을 현재 `ENCRYPTION_KEY`로 암호화하고 끝남), backend, frontend를 띄운다. 밖으로 여는 포트는 `127.0.0.1:8080`(frontend) 하나뿐이다.

```bash
docker compose up -d                          # GHCR 이미지(latest)로 실행 → http://localhost:8080 (sa / 1234)
COUPON_VERSION=v0.2.0 docker compose up -d    # 특정 버전으로 실행
COUPON_PORT=18080 docker compose up -d        # 다른 포트로 실행
docker compose down                           # 끄기(데이터 유지)
docker compose down -v                        # 데이터까지 지우기
```

새 버전 이미지를 받으려면 `docker compose pull`을 먼저 실행한다. 이미 받은 `latest`가 있으면 `up`만으로는 새로 받지 않는다.

위 `VAR=값 명령` 형식은 bash 문법이다. PowerShell에서는 환경변수를 먼저 넣고 실행한다.

```powershell
$env:COUPON_PORT="18080"
docker compose up -d
Remove-Item Env:COUPON_PORT    # $env: 값은 그 PowerShell 창에 계속 남으므로 다 쓰면 지운다
```

로컬 코드로 세 이미지를 직접 빌드해서 띄우려면(레포 루트에서):

```bash
docker compose -f compose.yaml -f compose.build.yaml up -d --build
```

주의할 점:

- **기본 키와 시드 계정은 공개된 체험용이다.** `DB_PASSWORD`/`JWT_SECRET`/`ENCRYPTION_KEY` 기본값과 시드 계정(`sa`/`dev`/`mgr`/`op`, 비밀번호 `1234`)은 공개돼 있으므로 내 PC에서만 쓰고 외부에 열지 않는다. 값을 바꾸려면 같은 이름의 환경변수(또는 `compose.yaml` 옆 `.env`)로 넣는다.
- **한 번 띄운 뒤 `ENCRYPTION_KEY`나 `DB_PASSWORD`를 바꾸면** 기존 암호문을 못 읽거나 DB에 접속하지 못한다(DB 계정 비밀번호는 첫 초기화 때 정해진다). `docker compose down -v`로 지우고 새로 띄운다.
- **DB 이미지의 테이블·SP는 새 볼륨에만 적용된다.** 새 버전에서 테이블이나 SP가 바뀌어도 기존 볼륨에는 자동으로 반영되지 않는다. 데이터를 지워도 되면 `down -v` 후 새로 띄우고, 아니면 바뀐 SQL을 직접 적용한다.
- seed는 `--only-placeholder`로 실행돼 "v2:"로 시작하지 않는 값만 바꾼다. 다시 띄울 때는 "이미 처리됨"을 남기고 끝나며, 화면에서 바꾼 전화번호나 재발급한 Secret은 덮어쓰지 않는다.
- mysql·seed·backend의 `TZ`는 모두 `Asia/Seoul`이다. 세션 만료 시각을 Node에서 계산해 DB에 넣으므로 서로 다르면 어긋난다.
- 백엔드 파일 로그는 `backend-logs` 볼륨(`/app/logs`)에 남고, 콘솔 로그는 `docker compose logs backend`로 본다.

### 4.5.2 이미지 단독 실행

- 이미지에는 `.env`와 비밀 값이 들어 있지 않다. 4.2의 환경변수를 실행할 때 `-e`나 `--env-file`로 넣는다.
- DB가 루프백(`localhost`/`127.0.0.1`/`::1`)이 아니면 `DB_SSL_CA`와 `LOG_DB_SSL_CA`(CA 인증서 경로)가 없을 때 기동하지 않는다. CA 파일은 컨테이너에 마운트해서 그 경로를 넣는다(compose에서는 DB 이미지가 내보낸 `/certs/ca.pem`을 쓴다).
- 볼륨 없이 띄우면 파일 로그(`/app/logs`)는 컨테이너를 지울 때 함께 사라진다. 콘솔 로그는 `docker logs <컨테이너>`로 본다.

### 4.5.3 태그와 업로드

- **태그**: 버전(`v0.0.0`)과 커밋 SHA 전체. `latest`는 그 버전이 저장소의 버전 태그 중 가장 높을 때만 붙는다.
- **CI 확인**: PR과 main push마다 세 이미지를 빌드하고 `compose.yaml` 그대로 띄워 화면·로그인·시드 암호화·nginx를 거친 S2S 서명·재기동을 확인한다(`docker/compose-smoke-test.mjs`).
- **업로드**: GHCR 업로드는 `v0.0.0` 형식 태그를 푸시했을 때만 한다. 태그 커밋은 main에 포함돼 있어야 한다. 이미지마다 같은 버전이 있는지 먼저 보고, 있는 이미지는 건너뛰며 셋 다 있으면 실패한다.

`v0.0.0` 자리에 새 버전을 넣는다(아래는 `v0.3.0` 예시).

```bash
git checkout main
git pull
git tag v0.3.0
git push origin v0.3.0
```

---

# 5. 코드 스타일

## 5.1 ESLint / Prettier

```bash
npm run lint
```

`eslint.config.mjs`(flat config)에 Prettier가 통합되어 있어 `npm run lint`(`--fix` 포함)로 포맷팅까지
한 번에 정리된다.

## 5.2 테스트

```bash
npm run test
```

## 5.3 E2E 테스트

`test/*.e2e-spec.ts` — 서버 부트스트랩 → 실제 HTTP 요청 → SP 실행 → 응답 검증까지 전 구간을
확인한다. 개발 DB와 분리된 **E2E 전용 DB가 반드시 필요하다**(아래 5.3.1에서 먼저 준비).

```bash
npm run test:e2e
```

**⚠️ 주의**: 이 명령은 실행할 때마다 `.env.test`가 가리키는 DB의 전
테이블을 TRUNCATE한 뒤 `all_tables.sql`의 시드 데이터만 다시 채운다 — 수동으로 만들어둔 데이터가
있다면 전부 사라진다. 운영 DB나 다른 사람과 공유하는 DB를 가리키게 두지 말 것.
DB 리셋만 따로 하고 싶으면 `npm run test:e2e:reset`.

개발·운영 DB 보호를 위해 두 명령 모두 아래 조건을 **메인 DB와 로그 DB가 각각 전부** 만족할 때만
리셋한다. 하나라도 어긋나면(`.env.test`가 없는 경우 포함) DB에 접속하기 전에 "E2E DB 리셋 중단"
오류로 멈춘다.

- DB 이름(`DB_NAME`/`LOG_DB_NAME`)이 `_e2e`로 끝난다
- 호스트(`DB_HOST`/`LOG_DB_HOST`)가 `localhost`/`127.0.0.1`/`::1` 중 하나다(docker compose 서비스명을
  쓰게 되면 `test/utils/env.ts`의 `ALLOWED_DB_HOSTS`에 추가)

**구성**(`test/utils/`, 도메인 무관 공용):

| 파일                | 역할                                                                                  |
| ------------------- | ------------------------------------------------------------------------------------- |
| `global-setup.ts`   | Jest globalSetup — `npm run test:e2e` 실행당 딱 1회 `reset-db.ts`로 DB를 리셋한다      |
| `reset-db.ts`       | TRUNCATE + `all_tables.sql`의 INSERT문 재실행(DDL을 유일한 소스로 재사용, 직접 베끼지 않음) + `fix-seed-phone.ts`와 동일하게 시드 계정 `phone_number` 재암호화 |
| `env.ts`            | `.env`를 기본값으로, `.env.test`(있으면)로 DB 접속 정보와 Redis 키 접두어를 오버라이드하는 병합 로더(`loadE2eEnv`/`applyE2eEnvOverrides`) — `reset-db.ts`와 `setup-env.ts`가 공유해서 쓴다 |
| `setup-env.ts`      | Jest setupFiles — 스펙이 `AppModule`을 import하기 전에 `env.ts`의 병합 값을 `process.env`에 적용한다(import 시점에 `.env`가 읽히므로 그 뒤에 적용하면 앱이 dev DB에 붙는다) |
| `test-app.ts`       | `main.ts`의 부트스트랩(버전관리/파이프/필터/인터셉터/`rawBody:true`)을 그대로 재현 — `app.listen()` 없이 supertest가 내부 서버를 직접 구동해 개발 서버와 포트 충돌 없이 실행 |
| `envelope.ts`       | `{result,data}` 응답 봉투를 실제 응답 DTO 타입으로 캐스트하는 `success<T>()`/`failure()` 헬퍼          |
| `s2s.ts`            | S2S(API Key+HMAC-SHA256) 서명 헤더를 `S2sAuthGuard`와 동일한 규칙으로 계산(`coupon-usage`/`coupon-use-log` 도메인 전용) |

`test/tsconfig.json`은 메인 `tsconfig.json`(`rootDir: ./src`)과 별개로 `test/` 디렉터리까지
포함하도록 `rootDir`을 오버라이드한 ts-jest 전용 설정이다 — 메인 프로젝트 빌드(`tsconfig.build.json`)나
VS Code 에디터의 `test/` 파일 타입체크에는 영향을 주지 않는다.

### 5.3.1 E2E 전용 DB 준비(필수)

`backend/.env.test.example`을 `.env.test`로 복사해 `DB_NAME`/`LOG_DB_NAME`(필요하면
`DB_HOST`/`DB_USER`/`DB_PASSWORD` 등도) 값을 채운다 — `test/utils/env.ts`가 `.env`를 기본값으로
깔고 이 파일의 값으로 오버라이드하므로, `JWT_SECRET`/`ENCRYPTION_KEY` 등 DB 접속과 무관한 값은
그대로 `.env`를 재사용한다. `REDIS_KEY_PREFIX`도 `cp_e2e:`로 분리한다 — 개발 서버와 같은 Redis를 쓰면
유저·프로젝트 ID가 겹쳐 세션 캐시·nonce·유저 단위 rate limit 키가 섞일 수 있기 때문이다.

이 파일이 가리키는 DB는 실제로 존재해야 하고, 스키마도 dev DB와 동일하게 적용돼 있어야 한다 —
3장(메인/로그 DB 생성·테이블·Function·Procedure 생성)을 새 DB 이름으로 동일하게 반복하면 된다.
이후 테이블·Function·Procedure를 바꿀 때도 dev DB와 E2E 전용 DB 양쪽에 적용한다.
`.env.test`는 `.env`와 마찬가지로 gitignore 대상이라 각자 로컬에서만 관리한다.

현재 8개 도메인(auth/company/project/user·user_role/campaign(+코드발급)/coupon-usage(S2S)/
coupon-use-log/log-audit) 176개 테스트로 `docs/09~20`에 문서화된 API 전체를 커버한다. 새 API를
추가하면 해당 도메인 스펙 파일에 케이스를 이어 붙이고, 새 도메인이면 위 유틸을 재사용해
`test/<domain>.e2e-spec.ts`를 신설한다.

이 밖에 DB TLS 접속 확인 1개(`test/db-tls.e2e-spec.ts` — 인증 캐시가 빈 새 계정이 TLS 없이는 실패하고
TLS로는 성공하는지)는 테스트용 MySQL 계정을 만들고 지우므로 CI(`CI=true`)의 일회용 MySQL에서만 돌고,
로컬에서는 건너뛴다(skipped 1개로 표시).

암호화 변환 스크립트 DB 테스트 9개(`test/migrate-encryption.e2e-spec.ts`, 4.4의 `npm run migrate-encryption`)도
같은 이유로 CI에서만 돈다 — 전용 스키마(`coupon_platform_migration_e2e`)를 만들어 그 안에서만 쓰고 끝에 지운다.

**작성 시 주의할 점 2가지**:

- **Rate limiter 예산** — `/auth/login`/`/auth/signup`은 IP당 rate limiter(기본 5분당 10회,
  `LOGIN_RATE_LIMIT_MAX`)를 공유한다. signup을 반복 호출하는 스펙(예: `auth.e2e-spec.ts`)은 한
  파일 안의 signup+login 총 호출 수가 이 한도를 넘지 않도록 설계할 것(스펙 파일마다 별도 앱
  인스턴스라 파일 간에는 이 예산이 공유되지 않는다 — 권한거부처럼 대상의 실제 상태가 중요하지
  않은 케이스는 새로 가입시키지 말고 기존 계정을 재사용해 예산을 아낀다).
- **크로스 파일 DB 상태 공유** — globalSetup은 전체 실행당 1회만 리셋하고, 그 안의 모든 스펙
  파일이 같은 DB를 공유한다. 각 파일이 자기만의 네임스페이스(고유 코드/이름)로 데이터를 만드는
  한 서로 간섭하지 않지만, "전체 활성 회사/프로젝트"처럼 **전역 집계성 조회**를 검증하는 테스트는
  다른 파일이 만드는 데이터까지 자연히 포함되므로 정확한 개수/목록을 단정하지 말고
  `toBeGreaterThanOrEqual`/`expect.arrayContaining`으로 "최소 포함"만 검증할 것 — 실제로
  company/project 도메인에서 이 가정을 두 번 깬 전례가 있다.

---

# 6. 프론트엔드

화면 목록 전체 구현 완료(실제 백엔드 연동, `README.md` "현재 상태" 참고).

## 6.1 패키지 설치

```bash
cd frontend
npm install
```

## 6.2 환경변수 설정

`frontend/.env.example`을 복사해 `frontend/.env`를 만든다.

```bash
cp .env.example .env
```

```env
VITE_API_BASE_URL=http://localhost:3001
VITE_APP_NAME=Coupon Platform
```

`VITE_API_BASE_URL`은 백엔드 `.env`의 `PORT` 값과 일치해야 하고, 백엔드 `CORS_ALLOWED_ORIGINS`(`02_TECH_STACK.md` 참고)에 프론트엔드 오리진(`http://localhost:5174`, Vite 기본 포트)이 등록돼 있어야 API 호출이 CORS에 막히지 않는다.

## 6.3 실행

```bash
npm run dev
```

`http://localhost:5174`에서 확인한다. 백엔드가 먼저 떠 있어야 로그인 등 API 연동 화면이 정상 동작한다(4.3 참고). 시드 계정(`sa`/`dev`/`mgr`/`op`, pw `1234`)으로 로그인해 확인하되, `GET /auth/me` 조회가 필요한 화면(내 계정 등)을 테스트하려면 4.2.1(`npm run fix-seed-phone`)을 먼저 실행해야 한다 — 안 하면 `phone_number` 복호화 실패로 500이 난다.

---

# 7. 실행 확인

| 항목        | 확인 방법                                              |
| ----------- | ------------------------------------------------------- |
| DB 연결     | 서버 기동 로그에서 각 모듈 초기화 로그 확인(에러 없이 `Nest application successfully started`까지 출력) |
| 헬스체크    | `GET /health` → `{"result":0,"data":{"status":"ok"}}`   |
| 로그인      | `sa` 계정(pw `1234`)으로 `POST /auth/login`             |
| 내 정보 조회 | 로그인 응답의 `access_token`으로 `GET /auth/me` 호출(4.2.1 먼저 실행 필요) |
| SUPER_ADMIN | 위 토큰으로 `GET /companies` 호출 시 정상 응답(다른 role 토큰은 20001) |
