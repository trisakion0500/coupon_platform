import { ConfigService } from '@nestjs/config';
import { createCipheriv, randomBytes } from 'crypto';
import { CIPHERTEXT_PREFIX, CryptoAad, CryptoService } from './crypto.service';

const KEY_HEX = randomBytes(32).toString('hex');

function buildConfigService(): ConfigService {
  return { getOrThrow: jest.fn(() => KEY_HEX) } as unknown as ConfigService;
}

describe('CryptoService', () => {
  let service: CryptoService;

  beforeEach(() => {
    service = new CryptoService(buildConfigService());
  });

  describe('encrypt/decrypt', () => {
    const aad = CryptoAad.apiSecret('a'.repeat(64));

    /** "v2:" 뒤 Base64를 풀어 지정한 위치의 바이트 하나를 뒤집은 암호문을 만든다. */
    const flipByte = (ciphertext: string, index: number): string => {
      const buf = Buffer.from(
        ciphertext.slice(CIPHERTEXT_PREFIX.length),
        'base64',
      );
      buf[index] ^= 0x01;
      return CIPHERTEXT_PREFIX + buf.toString('base64');
    };

    it('round-trips a plaintext value with the v2: prefix', () => {
      const plaintext = 'super-secret-value';
      const encrypted = service.encrypt(plaintext, aad);
      expect(encrypted.startsWith('v2:')).toBe(true);
      expect(service.decrypt(encrypted, aad)).toBe(plaintext);
    });

    it('round-trips an empty string', () => {
      const encrypted = service.encrypt('', CryptoAad.phoneNumber);
      expect(service.decrypt(encrypted, CryptoAad.phoneNumber)).toBe('');
    });

    it('produces different ciphertext each time due to random IV, but decrypts to the same plaintext', () => {
      const a = service.encrypt('hello', aad);
      const b = service.encrypt('hello', aad);

      expect(a).not.toBe(b);
      expect(service.decrypt(a, aad)).toBe('hello');
      expect(service.decrypt(b, aad)).toBe('hello');
    });

    it.each([
      ['IV', 0],
      ['auth tag', 12],
      ['ciphertext', 28],
    ])('fails when the %s is tampered with', (_part, index) => {
      const encrypted = service.encrypt('hello', aad);
      expect(() => service.decrypt(flipByte(encrypted, index), aad)).toThrow();
    });

    it('fails with a different AAD', () => {
      const encrypted = service.encrypt('hello', aad);
      expect(() =>
        service.decrypt(encrypted, CryptoAad.apiSecret('b'.repeat(64))),
      ).toThrow();
      expect(() => service.decrypt(encrypted, CryptoAad.phoneNumber)).toThrow();
    });

    it('rejects a legacy AES-256-CBC value without the v2: prefix', () => {
      const key = Buffer.from(KEY_HEX, 'hex');
      const iv = randomBytes(16);
      const cipher = createCipheriv('aes-256-cbc', key, iv);
      const legacy = Buffer.concat([
        iv,
        cipher.update('hello', 'utf8'),
        cipher.final(),
      ]).toString('base64');

      expect(() => service.decrypt(legacy, aad)).toThrow(/v2:/);
    });

    it('rejects a value shorter than IV + auth tag (28 bytes)', () => {
      const short = CIPHERTEXT_PREFIX + randomBytes(27).toString('base64');
      expect(() => service.decrypt(short, aad)).toThrow(/길이/);
    });

    it('does not put the plaintext, ciphertext or key into the error message', () => {
      const encrypted = service.encrypt('plain-text-marker', aad);
      const tampered = flipByte(encrypted, 28);
      let message = '';
      try {
        service.decrypt(tampered, aad);
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).not.toContain('plain-text-marker');
      expect(message).not.toContain(tampered);
      expect(message).not.toContain(KEY_HEX);
    });
  });

  describe('hmacSha256Hex', () => {
    it('is deterministic for the same secret/data', () => {
      const sig1 = service.hmacSha256Hex('secret', 'data');
      const sig2 = service.hmacSha256Hex('secret', 'data');
      expect(sig1).toBe(sig2);
    });

    it('changes when the data changes', () => {
      const sigA = service.hmacSha256Hex('secret', 'data-a');
      const sigB = service.hmacSha256Hex('secret', 'data-b');
      expect(sigA).not.toBe(sigB);
    });
  });

  describe('timingSafeEqualHex', () => {
    it('returns true for identical hex strings', () => {
      const sig = service.hmacSha256Hex('secret', 'data');
      expect(service.timingSafeEqualHex(sig, sig)).toBe(true);
    });

    it('returns false for different hex strings of equal length', () => {
      const sigA = service.hmacSha256Hex('secret', 'data-a');
      const sigB = service.hmacSha256Hex('secret', 'data-b');
      expect(service.timingSafeEqualHex(sigA, sigB)).toBe(false);
    });

    it('returns false (does not throw) when lengths differ', () => {
      expect(() => service.timingSafeEqualHex('ab', 'abcd')).not.toThrow();
      expect(service.timingSafeEqualHex('ab', 'abcd')).toBe(false);
    });
  });
});
