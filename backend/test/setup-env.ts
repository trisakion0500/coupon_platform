import { applyE2eEnvOverrides } from './utils/env';

/**
 * Jest setupFiles — 스펙 파일이 `AppModule`을 import하기 전에 `.env.test` 값을 `process.env`에 심는다.
 * `ConfigModule.forRoot()`는 `AppModule`이 import되는 순간 `.env`를 읽으므로, `createE2eApp()`
 * 안에서 적용하면 이미 늦어 앱이 개발 DB에 붙는다.
 *
 * @author trisakion
 */
applyE2eEnvOverrides();
