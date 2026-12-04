-- ------------------------------------------------------------------------------------------------------------ --
-- 명칭 : log_coupon_rate_limit
-- 작성 : 2026.08.05 trisakion
-- 내용 : 쿠폰 사용(reserve/confirm) 레이트리밋 초과(429) 이력 — Append-Only
--        CouponUsageRateLimitGuard(S2sAuthGuard 다음에 실행)가 프로젝트 단위(in-memory
--        토큰버킷)/회사 단위(in-memory 토큰버킷)/유저 단위(Redis 슬라이딩 윈도우 카운터)
--        중 하나로 리젝트할 때마다 기록한다.
-- project_id / company_id
--  리미터가 인증 이후에 돌기 때문에 S2sAuthGuard가 검증한 값이 그대로 들어온다(2026-12-04
--  이전 행은 인증 전 리젝트라 api_key 해석 실패 시 NULL일 수 있어 컬럼은 NULL 허용 유지).
-- 물리 삭제 금지, FK 없음 (log_audit/log_coupon_use와 동일 원칙)
-- ------------------------------------------------------------------------------------------------------------ --
SET FOREIGN_KEY_CHECKS = 0;
DROP TABLE IF EXISTS `log_coupon_rate_limit`;
CREATE TABLE `log_coupon_rate_limit` (
  `idx`					BIGINT		UNSIGNED	NOT NULL	AUTO_INCREMENT											COMMENT '레이트리밋 초과 로그 ID',
  `limit_scope`			TINYINT		UNSIGNED	NOT NULL															COMMENT '리밋 종류 (10:PROJECT 토큰버킷, 20:USER Redis 슬라이딩윈도우, 30:COMPANY 토큰버킷 — 전부 CouponUsageRateLimitGuard)',
  `action`				TINYINT		UNSIGNED	NOT NULL															COMMENT '요청 유형 (10:RESERVE, 20:CONFIRM) — log_coupon_use.action과 동일 코드 재사용',
  `api_key`				VARCHAR(64)				NOT NULL															COMMENT '요청 헤더 원문 API Key (project.api_key, 식별자 성격이라 마스킹 없음 — 시크릿인 api_secret과 다름)',
  `project_id`			BIGINT		UNSIGNED				DEFAULT NULL											COMMENT 'S2sAuthGuard가 인증한 프로젝트 ID (FK 없음)',
  `company_id`			BIGINT		UNSIGNED				DEFAULT NULL											COMMENT 'S2sAuthGuard가 인증한 회사 ID (FK 없음) — 회사 단위 집계를 이 테이블만으로 GROUP BY 가능하게 하기 위한 비정규화',
  `game_user_id`		VARCHAR(100)			DEFAULT NULL															COMMENT 'USER 스코프에서만 채움(요청 바디 원문 그대로, 조회 불필요) — PROJECT/COMPANY 스코프는 NULL, FK 없음',
  `retry_after_sec`		SMALLINT	UNSIGNED	NOT NULL															COMMENT '거부 시점에 클라이언트에 반환한 Retry-After 값(초)',
  `caller_ip`				VARCHAR(45)				DEFAULT NULL											COMMENT '호출한 게임서버의 IP(req.ip) — log_coupon_use.caller_ip와 동일 성격, 인증 목적 아님',
  `created_at`				DATETIME				NOT NULL	DEFAULT CURRENT_TIMESTAMP								COMMENT '리젝트 발생 일시',
  PRIMARY KEY (`idx`),
  KEY `ix_limit_scope_created` (`limit_scope`,`created_at`),
  KEY `ix_project_created` (`project_id`,`created_at`),
  KEY `ix_company_created` (`company_id`,`created_at`),
  KEY `ix_game_user` (`game_user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='쿠폰 사용 레이트리밋 초과 이력 (프로젝트/회사/유저 단위, Append-Only)';
SET FOREIGN_KEY_CHECKS = 1;
