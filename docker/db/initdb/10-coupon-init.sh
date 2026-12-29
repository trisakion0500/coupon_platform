#!/bin/bash
# 새 볼륨으로 처음 뜰 때만 mysql 공식 entrypoint가 실행한다(이미 데이터가 있으면 실행되지 않음).
# 실행 파일이라 entrypoint가 별도 프로세스로 돌리고, 실패하면 초기화 전체가 실패한다.
set -euo pipefail

: "${MYSQL_USER:?MYSQL_USER가 필요합니다}"

# 초기화 중에는 소켓으로만 접속되는 임시 서버가 떠 있다. 비밀번호는 명령줄 대신 환경변수로 넘긴다.
export MYSQL_PWD="${MYSQL_ROOT_PASSWORD}"
sql() { mysql --protocol=socket -uroot "$@"; }

echo "[coupon-init] 1/4 DB 생성"
sql <<SQL
CREATE DATABASE coupon_platform CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
CREATE DATABASE coupon_platform_log CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
SQL

echo "[coupon-init] 2/4 ${MYSQL_USER}에 두 DB 권한 부여"
sql <<SQL
GRANT ALL PRIVILEGES ON coupon_platform.* TO '${MYSQL_USER}'@'%';
GRANT ALL PRIVILEGES ON coupon_platform_log.* TO '${MYSQL_USER}'@'%';
FLUSH PRIVILEGES;
SQL

# CI(.github/workflows/ci.yml)와 같은 순서 — 메인(테이블 → Function → SP) → 로그(테이블 → SP)
echo "[coupon-init] 3/4 스키마/Function/SP 적재"
for f in main/all_tables.sql main/all_functions.sql main/all_procedures.sql; do
    echo "  - coupon_platform < ${f}"
    sql coupon_platform < "/coupon-sql/${f}"
done
for f in log/all_log_tables.sql log/all_procedures_log.sql; do
    echo "  - coupon_platform_log < ${f}"
    sql coupon_platform_log < "/coupon-sql/${f}"
done

# 백엔드가 서버 인증서를 검증할 CA만 공유한다(개인키는 복사하지 않음).
echo "[coupon-init] 4/4 CA 인증서 내보내기"
cp /var/lib/mysql/ca.pem /certs/ca.pem
chmod 644 /certs/ca.pem

echo "[coupon-init] 완료"
