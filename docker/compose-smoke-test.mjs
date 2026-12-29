// docker compose로 띄운 coupon_platform이 실제로 동작하는지 확인한다(CI image 작업과 로컬 확인 공용).
//
//   node docker/compose-smoke-test.mjs first   # 처음 띄운 직후
//   node docker/compose-smoke-test.mjs again   # down(볼륨 유지) 후 다시 띄운 직후
//
// 환경변수: COMPOSE_PROJECT(필수), COMPOSE_FILES(기본 compose.yaml, 쉼표 구분), COUPON_PORT(기본 8080)
// 로그인 제한(5분 10회)을 아끼려고 단계마다 로그인은 한 번만 한다. 토큰 값은 출력하지 않는다.
import { execFileSync } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';

const mode = process.argv[2];
const project = process.env.COMPOSE_PROJECT;
if (!['first', 'again'].includes(mode) || !project) {
  console.error('사용법: COMPOSE_PROJECT=<이름> node docker/compose-smoke-test.mjs first|again');
  process.exit(2);
}
const files = (process.env.COMPOSE_FILES ?? 'compose.yaml').split(',');
const port = process.env.COUPON_PORT ?? '8080';
const base = `http://127.0.0.1:${port}`;

// 시드 데이터(database/tables/*.sql, backend/src/scripts/fix-seed-*.ts)의 공개 더미값
const SEED_LOGIN = { login_id: 'sa', password: '1234' };
const SEED_PHONE = '010-0000-0001';
const SEED_PROJECT = { apiKey: 'dev-dev-project-api-key', apiSecret: 'dev-dev-project-api-secret-0002' };
const COUPON_CODE_NOT_FOUND = 31005;

const failures = [];
const check = (ok, message) => {
  console.log(`${ok ? '통과' : '실패'}: ${message}`);
  if (!ok) failures.push(message);
};

const compose = (...args) =>
  execFileSync('docker', ['compose', '-p', project, ...files.flatMap((f) => ['-f', f]), ...args], {
    encoding: 'utf8',
  });

async function waitReady() {
  for (let i = 0; i < 90; i++) {
    try {
      if ((await fetch(`${base}/api/health`)).ok) return;
    } catch {
      // 아직 뜨는 중
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error(`${base}/api/health가 180초 안에 응답하지 않았습니다.`);
}

async function checkPages() {
  for (const path of ['/', '/campaigns']) {
    const res = await fetch(`${base}${path}`);
    const type = res.headers.get('content-type') ?? '';
    check(res.status === 200 && type.includes('text/html'), `GET ${path} → ${res.status} ${type}`);
  }
}

/** 로그인 → /auth/me로 시드 전화번호(암호화·복호화)까지 확인한다. */
async function checkLoginAndMe() {
  const login = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(SEED_LOGIN),
  });
  const body = await login.json().catch(() => ({}));
  const token = body?.data?.access_token;
  check(
    login.status === 200 && body.result === 0 && typeof token === 'string' && token.length > 0,
    `POST /api/auth/login(sa) → HTTP ${login.status}, result=${body.result}, access_token ${token ? '있음' : '없음'}`,
  );
  if (!token) return;

  const me = await fetch(`${base}/api/auth/me`, { headers: { Authorization: `Bearer ${token}` } });
  const meBody = await me.json().catch(() => ({}));
  check(
    meBody.result === 0 && meBody.data?.phone_number === SEED_PHONE,
    `GET /api/auth/me → result=${meBody.result}, phone_number ${meBody.data?.phone_number === SEED_PHONE ? '일치' : '불일치'}`,
  );
}

/** backend/test/utils/s2s.ts와 같은 규칙으로 서명해 nginx(/v1/)를 거친 서명 검증을 확인한다. */
async function checkS2sThroughNginx() {
  const path = '/v1/coupons/CI-NOT-EXIST-CODE/reserve';
  const body = JSON.stringify({ game_user_id: 'compose-smoke-user' });
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const nonce = randomUUID();
  const signature = createHmac('sha256', SEED_PROJECT.apiSecret)
    .update(['POST', path, '', timestamp, nonce, body].join('\n'))
    .digest('hex');
  const res = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-API-Key': SEED_PROJECT.apiKey,
      'X-API-Timestamp': timestamp,
      'X-API-Nonce': nonce,
      'X-API-Signature': signature,
    },
    body,
  });
  const resBody = await res.json().catch(() => ({}));
  check(
    resBody.result === COUPON_CODE_NOT_FOUND,
    `POST ${path}(DEV_PROJECT 서명) → HTTP ${res.status}, result=${resBody.result}(기대 ${COUPON_CODE_NOT_FOUND})`,
  );
}

function checkNonRoot() {
  for (const service of ['backend', 'frontend']) {
    const uid = compose('exec', '-T', service, 'awk', '/^Uid:/{print $2}', '/proc/1/status').trim();
    check(uid !== '' && uid !== '0', `${service} 실행 사용자 uid=${uid}`);
  }
}

function checkBackendLogFiles() {
  const files = compose('exec', '-T', 'backend', 'find', 'logs', '-type', 'f', '-name', '*.log', '-size', '+0c').trim();
  check(files !== '', `backend logs 파일 생성 (${files.split('\n').filter(Boolean).length}개)`);
}

function checkPublishedPorts() {
  const ids = compose('ps', '-q').trim().split('\n').filter(Boolean);
  const published = ids.flatMap((id) =>
    execFileSync(
      'docker',
      ['inspect', '-f', '{{range $p, $b := .NetworkSettings.Ports}}{{range $b}}{{.HostIp}}:{{.HostPort}}->{{$p}} {{end}}{{end}}', id],
      { encoding: 'utf8' },
    )
      .trim()
      .split(' ')
      .filter(Boolean),
  );
  const expected = `127.0.0.1:${port}->8080/tcp`;
  check(
    published.length === 1 && published[0] === expected,
    `밖으로 열린 포트: ${published.join(', ') || '없음'} (기대 ${expected} 하나)`,
  );
}

function checkSeedAlreadyDone() {
  const logs = compose('logs', '--no-log-prefix', 'seed');
  const done = (logs.match(/바꿀 값이 없어 이미 처리됨/g) ?? []).length;
  check(done === 2, `seed 재실행 로그 "이미 처리됨" ${done}/2`);
}

await waitReady();
if (mode === 'first') {
  await checkPages();
  await checkLoginAndMe();
  await checkS2sThroughNginx();
  checkNonRoot();
  checkBackendLogFiles();
  checkPublishedPorts();
} else {
  await checkLoginAndMe();
  checkSeedAlreadyDone();
}

if (failures.length > 0) {
  console.error(`\n실패 ${failures.length}건`);
  process.exit(1);
}
console.log('\n모두 통과');
