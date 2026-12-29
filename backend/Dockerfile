# 백엔드 이미지 — 빌드 단계에서 컴파일하고 운영 의존성만 남긴 뒤, 실행 단계에는 실행에 필요한 파일만 복사한다.
# 비밀번호·키·접속 정보는 이미지에 넣지 않고 실행할 때 환경변수로 받는다(docs/03_DEV_SETUP.md 4.5).

FROM node:22.15.0-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY nest-cli.json tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22.15.0-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
# 실행 파일은 root 소유로 두고, 앱이 쓰는 logs만 node 소유로 준다.
# log4js.json은 실행 위치(process.cwd()) 기준으로 읽으므로 /app 바로 아래에 둔다.
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json log4js.json ./
RUN mkdir logs && chown node:node logs
USER node
EXPOSE 3001
CMD ["node", "dist/main"]
