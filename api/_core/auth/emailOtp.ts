import { createHmac, randomBytes, randomInt } from 'node:crypto';

export type Purpose = 'verify_email' | 'password_reset';
export const OTP_TTL_MS = 10 * 60_000;

// Only the challenge goes to the requesting browser. The email carries the
// code and an equivalent high-entropy link. Both consume one database row.
export function deriveEmailToken(purpose: Purpose, challenge: unknown, code: unknown): string | null {
  if (typeof challenge !== 'string' || !/^[a-f0-9]{48}$/.test(challenge) ||
      typeof code !== 'string' || !/^[0-9]{6}$/.test(code)) return null;
  const key = process.env.AUTH_RATE_LIMIT_PEPPER?.trim();
  if (!key || key.length < 32 || new Set(key).size < 4) throw new Error('Missing OTP key material');
  return createHmac('sha256', key)
    .update(`studiopulse:email:v1:${purpose}:${challenge}:${code}`)
    .digest('base64url');
}

export function issueEmailCode(purpose: Purpose) {
  const challenge = randomBytes(24).toString('hex');
  const otp = randomInt(1_000_000).toString().padStart(6, '0');
  return { challenge, otp, rawToken: deriveEmailToken(purpose, challenge, otp)! };
}
