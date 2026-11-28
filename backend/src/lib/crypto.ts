import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

export function sha256(input: string): Buffer {
  return createHash('sha256').update(input, 'utf8').digest();
}

/** URL-safe random token with `bytes` bytes of entropy. */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

// Crockford base32 without ambiguous chars (no I, L, O, U).
const CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** 8-char human-typable pairing code = 40 bits of entropy. */
export function pairingCode(): string {
  let out = '';
  for (let i = 0; i < 8; i++) out += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return out;
}

/** Normalises user input: uppercase, strips separators, maps ambiguous chars. */
export function normalizePairingCode(input: string): string {
  return input.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
}

export function safeEqual(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}
