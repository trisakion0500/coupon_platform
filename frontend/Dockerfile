# 프론트엔드 이미지 — 빌드 단계에서 정적 파일을 만들고, 실행 단계는 root가 아닌 nginx(8080)로 서빙한다.
# VITE_ 값은 빌드할 때 번들에 고정되므로 비밀 값은 넣지 않는다(docs/03_DEV_SETUP.md 4.5).

FROM node:22.15.0-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY index.html vite.config.ts tsconfig.json tsconfig.app.json tsconfig.node.json ./
COPY public ./public
COPY src ./src
# API는 같은 주소의 /api로 부르고 nginx가 백엔드로 넘긴다. 앱 이름·저작권 문구는 .env.example과 같다.
ARG VITE_APP_VERSION=dev
ENV VITE_API_BASE_URL=/api \
    VITE_APP_NAME="Coupon Platform" \
    VITE_FOOTER_COPYRIGHT="© 2026 Coupon Platform" \
    VITE_SUPPORT_EMAIL=support@example.com \
    VITE_APP_VERSION=${VITE_APP_VERSION}
RUN npm run build

FROM nginxinc/nginx-unprivileged:1.30.4-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 8080
