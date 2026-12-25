# 보안 (Security)

이 프로젝트는 의존성 보안 취약점을 npm audit / Dependabot으로 상시 점검하고, GitHub Actions CI로 의존성 업데이트 PR을 검증한다. 대부분은 패치 버전으로 즉시 업데이트하지만, 아래 항목들은 실제 공격 표면에 해당하지 않거나(도달 불가능) 수정 시 더 큰 문제가 생겨 의도적으로 조치하지 않았다.

## 조치하지 않은 알려진 취약점

### `backend` — glob / minimatch (개발 도구 전이 의존성)

- **내용**: 모두 Moderate, 악의적으로 만든 glob 패턴을 처리할 때 발동.
  - `minimatch` — glob 패턴 확장 증폭으로 인한 서비스 거부(11.0.1에서 수정), `minimatch.escape()` 결과가 원래 문자열과 다르게 매칭되는 문제(11.0.8에서 수정)
  - `glob` — `ignore` 패턴에 중괄호 확장 개수 제한이 적용되지 않아 생기는 서비스 거부(14.0.6에서 수정)
  - `glob` — `AbortSignal`로 취소한 뒤에도 파일 시스템 탐색이 계속되는 문제(GHSA-3g3m-2fjr-6pw4, 13.0.7에서 수정). Dependabot 알림에는 없고 `npm audit`에만 나온다
- **도달 불가능 이유**: 두 패키지는 `jest`, `ts-jest`, `@nestjs/cli`, `eslint`, `typescript-eslint` 등 개발·빌드·테스트 도구가 내부적으로 쓰는 개발 의존성이다. 처리하는 glob 패턴은 저장소의 설정 파일(테스트 경로, 빌드 대상 등)에서 오며 외부 입력을 받지 않는다. 운영 서버에 설치되는 의존성에는 포함되지 않는다(`npm audit --omit=dev` 결과 0건).
- **수정 불가 이유**: `jest` 30.x가 `glob ^13`을 요구해 해결 버전(14.x)으로 올릴 수 없다. 13.0.7은 `jest`의 요구 범위(`^13.0.6`) 안이지만 `@nestjs/cli` 11.0.24가 `glob`을 `13.0.6`으로 정확히 고정해, npm이 둘을 13.0.6 하나로 합쳐 `package.json`을 바꾸지 않고는 lockfile만으로 올릴 수 없다. `npm audit fix --force`가 제안하는 수정은 `@nestjs/cli`를 메이저 버전(12.x)으로 올리는 breaking change이고, `overrides`로 강제하면 위 도구들의 호환성이 보장되지 않는다.
- **재검토 시점**: `jest` 또는 `@nestjs/cli`가 해결 버전을 허용하는 새 버전을 내면 Dependabot PR로 업데이트하고 이 항목을 삭제한다.
