import { createDecipheriv } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import { ConfigService } from '@nestjs/config';
import mysql from 'mysql2/promise';
import {
  CIPHERTEXT_PREFIX,
  CryptoAad,
  CryptoService,
} from '../common/crypto/crypto.service';
import { resolveDbSsl } from '../common/database/db-ssl.util';
import { SEED_API_SECRETS } from './fix-seed-secret';

/**
 * user.phone_number, project.api_secret, project.api_secret_prev를 구 AES-256-CBC
 * (`base64(iv 16 + ciphertext)`, AAD 없음)에서 AES-256-GCM(`"v2:" + ...`, AAD 있음)으로 바꾸는
 * 1회성 변환 스크립트(docs/03_DEV_SETUP.md, docs/09_AUTH_SECURITY.md 2.1).
 *
 * - 기본은 dry-run이다. `npm run migrate-encryption -- --apply`일 때만 쓴다.
 * - CBC 복호화 코드는 이 파일에만 둔다. 서버 코드(CryptoService)에 CBC 폴백을 두면 "v2:" 접두어가
 *   없는 값으로 인증 태그 검증을 우회하는 경로가 생긴다.
 * - 복호화나 평문 형식 검사에 하나라도 실패하면 dry-run이든 apply든 아무것도 바꾸지 않는다.
 * - apply는 전체를 한 트랜잭션으로 처리한다. 행마다 FOR UPDATE로 다시 읽어 처음 값과 비교하고,
 *   UPDATE의 WHERE에도 옛 암호문을 넣어 affectedRows가 1이 아니면 전체를 롤백한다.
 * - updated_at·edit_count는 바꾸지 않는다(updated_at은 ON UPDATE라 SET에 자기 자신을 명시).
 *
 * SP를 거치지 않고 SQL을 직접 쓰는 이유: 기존 SP(SP_USER_UPDATE, SP_PROJECT_API_SECRET_ROTATE 등)는
 * 호출자 권한 재검증·edit_count 증가·감사 로그까지 포함한 업무 액션이라, 값은 그대로 두고 저장 형식만
 * 바꾸는 일괄 변환과 맞지 않는다(가상의 호출자를 만들어야 하고 행마다 감사 로그가 남는다).
 *
 * @author trisakion
 */

const LEGACY_IV_LENGTH = 16;
const SECRET_HEX_PATTERN = /^[0-9a-f]{64}$/;
const SEED_SECRET_VALUES = new Set(Object.values(SEED_API_SECRETS));
/** 제어문자 또는 깨진 UTF-8 바이트가 치환된 U+FFFD — 틀린 키로 "우연히" 풀린 값의 신호. */
// eslint-disable-next-line no-control-regex -- 제어문자 검출이 목적이다
const BROKEN_TEXT_PATTERN = /[\u0000-\u001F\u007F\uFFFD]/;
/** signup.dto.ts / update-user.dto.ts의 @MaxLength(20). 빈 문자열도 현재 DTO가 허용한다. */
const PHONE_NUMBER_MAX_LENGTH = 20;

/** 변환 대상 컬럼. 테이블·컬럼명은 이 배열에만 있는 내부 상수라 SQL에 직접 넣어도 외부 입력이 아니다. */
interface MigrationTarget {
  table: 'user' | 'project';
  idColumn: 'user_id' | 'project_id';
  column: 'phone_number' | 'api_secret' | 'api_secret_prev';
  /** AAD에 api_key가 필요하면 true(같은 행의 DB 값을 함께 읽는다). */
  needsApiKey: boolean;
  aad: (apiKey: string) => string;
  isValidPlaintext: (plaintext: string) => boolean;
}

const isValidSecret = (plaintext: string): boolean =>
  SECRET_HEX_PATTERN.test(plaintext) || SEED_SECRET_VALUES.has(plaintext);

const isValidPhoneNumber = (plaintext: string): boolean =>
  plaintext.length <= PHONE_NUMBER_MAX_LENGTH &&
  !BROKEN_TEXT_PATTERN.test(plaintext);

export const MIGRATION_TARGETS: readonly MigrationTarget[] = [
  {
    table: 'user',
    idColumn: 'user_id',
    column: 'phone_number',
    needsApiKey: false,
    aad: () => CryptoAad.phoneNumber,
    isValidPlaintext: isValidPhoneNumber,
  },
  {
    table: 'project',
    idColumn: 'project_id',
    column: 'api_secret',
    needsApiKey: true,
    aad: (apiKey) => CryptoAad.apiSecret(apiKey),
    isValidPlaintext: isValidSecret,
  },
  {
    table: 'project',
    idColumn: 'project_id',
    column: 'api_secret_prev',
    needsApiKey: true,
    aad: (apiKey) => CryptoAad.apiSecret(apiKey),
    isValidPlaintext: isValidSecret,
  },
];

interface LegacyRow {
  target: MigrationTarget;
  id: number;
  apiKey: string;
  legacyCipher: string;
  plaintext: string;
}

/** 실패한 행 — 테이블·컬럼·ID만 담는다(평문·암호문·키는 담지 않는다). */
export interface MigrationFailure {
  table: string;
  column: string;
  id: number;
}

export interface ColumnReport {
  table: string;
  column: string;
  alreadyV2: number;
  skippedNull: number;
  candidates: number;
}

export interface MigrationReport {
  columns: ColumnReport[];
  failures: MigrationFailure[];
  migrated: number;
}

/** 실패 행이 있어 아무것도 바꾸지 않았을 때 던진다. */
export class MigrationAbortedError extends Error {
  constructor(readonly failures: MigrationFailure[]) {
    super(
      `복호화 또는 평문 형식 검사 실패 ${failures.length}건 — 아무것도 바꾸지 않았습니다.`,
    );
  }
}

/** 구 AES-256-CBC 암호문(`base64(iv 16 + ciphertext)`)을 복호화한다. 이 스크립트 전용. */
function legacyDecrypt(key: Buffer, ciphertext: string): string {
  const buf = Buffer.from(ciphertext, 'base64');
  const iv = buf.subarray(0, LEGACY_IV_LENGTH);
  const encrypted = buf.subarray(LEGACY_IV_LENGTH);
  const decipher = createDecipheriv('aes-256-cbc', key, iv);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString(
    'utf8',
  );
}

/**
 * 쓰기 없이 세 컬럼을 훑어 이미 v2인 값 / NULL / 변환 대상 / 실패로 나눈다. v2 값도 접두어만 보지 않고
 * 실제로 복호화해 확인한다(재실행 안전). CBC 값은 복호화 성공에 더해 평문 형식까지 검사한다 —
 * CBC는 인증 태그가 없어 틀린 키로도 우연히 패딩이 맞아 "풀릴" 수 있다.
 */
async function collect(
  pool: mysql.Pool,
  crypto: CryptoService,
  legacyKey: Buffer,
): Promise<{ legacyRows: LegacyRow[]; report: MigrationReport }> {
  const legacyRows: LegacyRow[] = [];
  const report: MigrationReport = { columns: [], failures: [], migrated: 0 };

  for (const target of MIGRATION_TARGETS) {
    const column: ColumnReport = {
      table: target.table,
      column: target.column,
      alreadyV2: 0,
      skippedNull: 0,
      candidates: 0,
    };
    report.columns.push(column);

    const apiKeySelect = target.needsApiKey ? ', `api_key` AS api_key' : '';
    const [rows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT \`${target.idColumn}\` AS id, \`${target.column}\` AS value${apiKeySelect} FROM \`${target.table}\` ORDER BY \`${target.idColumn}\``,
    );

    for (const row of rows) {
      const id = Number(row.id);
      const value = row.value as string | null;
      const apiKey = (row.api_key as string | undefined) ?? '';
      const fail = () =>
        report.failures.push({
          table: target.table,
          column: target.column,
          id,
        });

      if (value === null) {
        column.skippedNull++;
        continue;
      }

      if (value.startsWith(CIPHERTEXT_PREFIX)) {
        try {
          crypto.decrypt(value, target.aad(apiKey));
          column.alreadyV2++;
        } catch {
          fail();
        }
        continue;
      }

      try {
        const plaintext = legacyDecrypt(legacyKey, value);
        if (!target.isValidPlaintext(plaintext)) {
          fail();
          continue;
        }
        legacyRows.push({ target, id, apiKey, legacyCipher: value, plaintext });
        column.candidates++;
      } catch {
        fail();
      }
    }
  }

  return { legacyRows, report };
}

/**
 * 변환을 실행한다. apply=false면 분류 결과만 돌려준다.
 *
 * @param pool - 메인 DB 커넥션 풀
 * @param apply - true면 한 트랜잭션으로 UPDATE까지 수행
 * @param encryptionKeyHex - ENCRYPTION_KEY(64자 hex). CBC와 GCM이 같은 키를 쓴다
 * @throws {MigrationAbortedError} 실패 행이 하나라도 있을 때(아무것도 바꾸지 않음)
 * @throws {Error} apply 중 동시 수정·재검증 불일치를 감지했을 때(전체 롤백)
 */
export async function runMigration(
  pool: mysql.Pool,
  apply: boolean,
  encryptionKeyHex: string,
): Promise<MigrationReport> {
  const crypto = new CryptoService({
    getOrThrow: () => encryptionKeyHex,
  } as unknown as ConfigService);
  const legacyKey = Buffer.from(encryptionKeyHex, 'hex');

  const { legacyRows, report } = await collect(pool, crypto, legacyKey);
  if (report.failures.length > 0) {
    throw new MigrationAbortedError(report.failures);
  }
  if (!apply || legacyRows.length === 0) return report;

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    for (const row of legacyRows) {
      const { table, idColumn, column } = row.target;
      const where = `${table}.${column} id=${row.id}`;
      const apiKeySelect = row.target.needsApiKey
        ? ', `api_key` AS api_key'
        : '';

      const [[current]] = await conn.query<mysql.RowDataPacket[]>(
        `SELECT \`${column}\` AS value${apiKeySelect} FROM \`${table}\` WHERE \`${idColumn}\` = ? FOR UPDATE`,
        [row.id],
      );
      if (
        !current ||
        current.value !== row.legacyCipher ||
        (row.target.needsApiKey && current.api_key !== row.apiKey)
      ) {
        throw new Error(`동시 수정 감지 — 전체 롤백 (${where})`);
      }

      const aad = row.target.aad(row.apiKey);
      const newCipher = crypto.encrypt(row.plaintext, aad);
      if (crypto.decrypt(newCipher, aad) !== row.plaintext) {
        throw new Error(`새 암호문 재검증 불일치 — 전체 롤백 (${where})`);
      }

      const [result] = await conn.query<mysql.ResultSetHeader>(
        `UPDATE \`${table}\` SET \`${column}\` = ?, \`updated_at\` = \`updated_at\` WHERE \`${idColumn}\` = ? AND \`${column}\` = ?`,
        [newCipher, row.id, row.legacyCipher],
      );
      if (result.affectedRows !== 1) {
        throw new Error(`동시 수정 감지 — 전체 롤백 (${where})`);
      }
      report.migrated++;
    }
    await conn.commit();
    return report;
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
}

/** `.env`를 최소한으로 파싱한다(fix-seed-*.ts와 같은 방식, KEY=VALUE만 읽는다). */
function loadEnv(): Record<string, string> {
  const content = readFileSync(join(__dirname, '..', '..', '.env'), 'utf8');
  const env: Record<string, string> = {};
  for (const line of content.split('\n')) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (match) env[match[1]] = match[2];
  }
  return env;
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const env = loadEnv();
  const pool = mysql.createPool({
    host: env.DB_HOST,
    port: Number(env.DB_PORT),
    user: env.DB_USER,
    password: env.DB_PASSWORD,
    database: env.DB_NAME,
    ssl: resolveDbSsl(env.DB_HOST, env.DB_SSL_CA),
  });

  try {
    console.log(`대상 DB: ${env.DB_NAME} (${apply ? 'apply' : 'dry-run'})`);
    const report = await runMigration(pool, apply, env.ENCRYPTION_KEY);
    for (const c of report.columns) {
      console.log(
        `${c.table}.${c.column}: 이미 v2 ${c.alreadyV2}건, NULL 건너뜀 ${c.skippedNull}건, 변환 대상 ${c.candidates}건`,
      );
    }
    if (apply) {
      console.log(`변환 완료: ${report.migrated}건`);
    } else {
      console.log(
        'dry-run — 변경 없음. 적용하려면: npm run migrate-encryption -- --apply',
      );
    }
  } catch (error) {
    if (error instanceof MigrationAbortedError) {
      console.error(error.message);
      for (const f of error.failures) {
        console.error(`  실패: ${f.table}.${f.column} id=${f.id}`);
      }
    } else {
      console.error(
        `migrate-encryption 실패: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  void main();
}
