import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'crypto';

const ALGORITHM = 'aes-256-gcm';
/** 암호문 형식 버전 접두어. 이 접두어가 없는 값(구 AES-256-CBC 암호문 등)은 복호화하지 않는다. */
export const CIPHERTEXT_PREFIX = 'v2:';
const IV_LENGTH = 12;
const TAG_LENGTH = 16;

/**
 * AAD(추가 인증 데이터) 문자열은 이 두 곳에서만 만든다. 암호화와 복호화가 같은 값을 써야 하므로
 * 호출부에서 문자열을 직접 조립하지 않는다(09_AUTH_SECURITY.md 2.1).
 */
export const CryptoAad = {
  /** user.phone_number — 가입 시점에는 user_id가 없어 고정값을 쓴다. */
  phoneNumber: 'user.phone_number',
  /**
   * project.api_secret / api_secret_prev 공용. 재발급 SP가 api_secret 암호문을 api_secret_prev로
   * 그대로 복사하므로 두 컬럼이 같은 AAD를 써야 한다. project_id는 생성 INSERT 전에 알 수 없어
   * 앱이 먼저 만들고 이후 바뀌지 않는 UNIQUE 값인 api_key를 쓴다.
   *
   * @param apiKey - DB에 저장된 project.api_key(요청 헤더 값이 아님)
   */
  apiSecret: (apiKey: string): string => `project.api_secret:${apiKey}`,
} as const;

/**
 * project.api_secret / user.phone_number가 공유하는 AES-256-GCM 암호화와
 * S2S HMAC-SHA256 서명 계산/비교를 담당하는 공용 크립토 서비스(09_AUTH_SECURITY.md 2.1).
 *
 * @author trisakion
 */
@Injectable()
export class CryptoService {
  private readonly key: Buffer;

  /** ENCRYPTION_KEY(64자 hex, 32바이트) 환경변수를 키로 로드한다. */
  constructor(configService: ConfigService) {
    const hexKey = configService.getOrThrow<string>('ENCRYPTION_KEY');
    this.key = Buffer.from(hexKey, 'hex');
  }

  /**
   * AES-256-GCM으로 암호화한다. 매번 랜덤 IV(12바이트)를 만들고, aad를 인증 데이터로 묶어
   * 다른 용도·다른 대상의 암호문을 옮겨 붙이면 복호화가 실패하게 한다.
   *
   * @param plaintext - 암호화할 평문
   * @param aad - 용도 문자열({@link CryptoAad}). 복호화 때 같은 값을 넘겨야 한다
   * @returns `"v2:" + base64(iv 12바이트 + 인증 태그 16바이트 + ciphertext)`
   */
  encrypt(plaintext: string, aad: string): string {
    const iv = randomBytes(IV_LENGTH);
    const cipher = createCipheriv(ALGORITHM, this.key, iv, {
      authTagLength: TAG_LENGTH,
    });
    cipher.setAAD(Buffer.from(aad, 'utf8'));
    const encrypted = Buffer.concat([
      cipher.update(plaintext, 'utf8'),
      cipher.final(),
    ]);
    const tag = cipher.getAuthTag();
    return (
      CIPHERTEXT_PREFIX + Buffer.concat([iv, tag, encrypted]).toString('base64')
    );
  }

  /**
   * {@link encrypt}로 만든 문자열을 복호화한다. "v2:" 접두어가 없거나 IV+태그 길이(28바이트)보다
   * 짧으면 거부한다 — 서버 코드에는 CBC 폴백을 두지 않는다(구 암호문 변환은
   * `scripts/migrate-encryption.ts`에서만). aad가 다르거나 값이 변조되면 태그 검증이 실패해 예외가
   * 난다. 예외 메시지에는 평문·암호문·키를 넣지 않는다.
   *
   * @param ciphertext - {@link encrypt}가 반환한 문자열
   * @param aad - 암호화 때와 같은 용도 문자열
   * @returns 복호화된 평문
   */
  decrypt(ciphertext: string, aad: string): string {
    if (!ciphertext.startsWith(CIPHERTEXT_PREFIX)) {
      throw new Error('지원하지 않는 암호문 형식입니다(v2: 접두어 없음)');
    }
    const buf = Buffer.from(
      ciphertext.slice(CIPHERTEXT_PREFIX.length),
      'base64',
    );
    if (buf.length < IV_LENGTH + TAG_LENGTH) {
      throw new Error(
        '지원하지 않는 암호문 형식입니다(IV·인증 태그 길이 부족)',
      );
    }
    const iv = buf.subarray(0, IV_LENGTH);
    const tag = buf.subarray(IV_LENGTH, IV_LENGTH + TAG_LENGTH);
    const encrypted = buf.subarray(IV_LENGTH + TAG_LENGTH);
    const decipher = createDecipheriv(ALGORITHM, this.key, iv, {
      authTagLength: TAG_LENGTH,
    });
    decipher.setAAD(Buffer.from(aad, 'utf8'));
    decipher.setAuthTag(tag);
    return Buffer.concat([
      decipher.update(encrypted),
      decipher.final(),
    ]).toString('utf8');
  }

  /**
   * HMAC-SHA256 서명을 hex로 계산한다(09_AUTH_SECURITY.md 2.3의 X-API-Signature 계산식).
   *
   * @param secret - 서명에 사용할 비밀키(복호화된 평문 Secret)
   * @param data - 서명 대상 문자열(stringToSign)
   */
  hmacSha256Hex(secret: string, data: string): string {
    return createHmac('sha256', secret).update(data).digest('hex');
  }

  /**
   * SHA-256 해시를 hex로 계산한다. Refresh Token(opaque UUID) 원문은 저장하지 않고 이 해시값만
   * `user_session.refresh_token_hash`에 저장한다(09_AUTH_SECURITY.md 1.1).
   *
   * @param data - 해시할 원문
   */
  sha256Hex(data: string): string {
    return createHash('sha256').update(data).digest('hex');
  }

  /**
   * 09_AUTH_SECURITY.md 2.3: 서명 비교는 타이밍 공격 방지를 위해 상수 시간 비교로 수행한다.
   * 길이가 다르면 timingSafeEqual이 예외를 던지므로 그 경우 안전하게 false를 반환한다 —
   * 길이 자체는 비밀값에 의존하지 않으므로 조기 반환이 새 타이밍 사이드채널을 열지 않는다.
   *
   * @param a - 비교할 hex 문자열(예: 서버가 재계산한 서명)
   * @param b - 비교할 hex 문자열(예: 클라이언트가 보낸 X-API-Signature)
   */
  timingSafeEqualHex(a: string, b: string): boolean {
    const bufA = Buffer.from(a, 'hex');
    const bufB = Buffer.from(b, 'hex');
    if (bufA.length !== bufB.length) return false;
    return timingSafeEqual(bufA, bufB);
  }
}
