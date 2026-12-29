# DB 이미지 — 빌드 컨텍스트는 레포 루트(Dockerfile.dockerignore가 필요한 파일만 통과시킨다).
# 테이블·Function·SP는 레포 SQL을 그대로 복사해, 새 볼륨으로 처음 뜰 때 한 번만 적재한다.
# 비밀번호는 이미지에 넣지 않고 실행할 때 환경변수(MYSQL_USER/MYSQL_PASSWORD 등)로 받는다.

FROM mysql:8.4.9

# initdb.d가 아닌 곳에 둬서 entrypoint가 직접 실행하지 않게 하고, 순서는 초기화 스크립트가 정한다.
COPY database/tables/all_tables.sql /coupon-sql/main/all_tables.sql
COPY database/functions/all_functions.sql /coupon-sql/main/all_functions.sql
COPY database/procedures/all_procedures.sql /coupon-sql/main/all_procedures.sql
COPY database_log/tables/all_log_tables.sql /coupon-sql/log/all_log_tables.sql
COPY database_log/procedures/all_procedures_log.sql /coupon-sql/log/all_procedures_log.sql
COPY --chmod=755 docker/db/initdb/10-coupon-init.sh /docker-entrypoint-initdb.d/10-coupon-init.sh

# 백엔드가 TLS 검증에 쓸 CA 인증서를 내보내는 곳(볼륨으로 공유). 초기화 스크립트가 mysql 사용자로 쓴다.
RUN mkdir /certs && chown mysql:mysql /certs
