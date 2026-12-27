import { createDecipheriv } from 'crypto';
import { config } from '../config';

const ALGORITHM = 'aes-256-gcm';
const PREFIX = 'v2:';
const IV_LENGTH = 12;
const TAG_LENGTH = 16;

const key = Buffer.from(config.encryptionKey, 'hex');

/**
 * `project.api_secret`/`api_secret_prev` 암호문(`"v2:" + base64(iv 12 + 인증 태그 16 + ciphertext)`)을
 * 평문으로 복호화한다. backend `CryptoService.decrypt`와 동일한 알고리즘(AES-256-GCM)과 AAD
 * (`project.api_secret:{api_key}`, backend `CryptoAad.apiSecret`)를 독립적으로 재구현한 것 —
 * `src/sdk/CouponS2sClient.ts`는 이 로직을 전혀 모른다(9.2 캐비어트, 평문만 SDK에 넘긴다).
 *
 * 이 도구가 `ENCRYPTION_KEY`를 알고 있다는 것 자체가 실제 게임서버라면 있을 수 없는 일이다 —
 * 순수 테스트 편의를 위한 것이며, 로컬 개발 DB에서만 써야 한다(docs/21_TEST_GAME_SERVER.md 2.3).
 *
 * @param ciphertext - DB의 api_secret 암호문
 * @param apiKey - 같은 행의 DB api_key(AAD 구성용)
 */
export function decryptProjectSecret(ciphertext: string, apiKey: string): string {
  if (!ciphertext.startsWith(PREFIX)) {
    throw new Error('지원하지 않는 암호문 형식입니다(v2: 접두어 없음)');
  }
  const buf = Buffer.from(ciphertext.slice(PREFIX.length), 'base64');
  if (buf.length < IV_LENGTH + TAG_LENGTH) {
    throw new Error('지원하지 않는 암호문 형식입니다(IV·인증 태그 길이 부족)');
  }
  const iv = buf.subarray(0, IV_LENGTH);
  const tag = buf.subarray(IV_LENGTH, IV_LENGTH + TAG_LENGTH);
  const encrypted = buf.subarray(IV_LENGTH + TAG_LENGTH);
  const decipher = createDecipheriv(ALGORITHM, key, iv, { authTagLength: TAG_LENGTH });
  decipher.setAAD(Buffer.from(`project.api_secret:${apiKey}`, 'utf8'));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
}
