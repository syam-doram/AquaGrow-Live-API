import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';

export const EMAIL_OTP_RESEND_MS = 60_000;
export const EMAIL_OTP_MAX_SENDS = 3;

export function canonicalEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  return email.length <= 254 && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email) ? email : null;
}

export function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  return local[0] + '***@' + domain;
}

export function emailOtpEnabled(): boolean {
  return process.env.ERP_EMAIL_OTP_ENABLED === 'true' &&
    Boolean(process.env.RESEND_API_KEY?.trim() && canonicalEmail(process.env.ERP_EMAIL_OTP_FROM)) &&
    (process.env.ERP_EMAIL_OTP_SECRET || '').length >= 32;
}

export const makeEmailOtp = () => String(randomInt(0, 1_000_000)).padStart(6, '0');

// HMAC (not a plain hash): a leaked database cannot be brute-forced over six digits
// without the separate server-side secret. Bind each code to one login challenge.
export function emailOtpDigest(challengeId: string, code: string): string {
  const secret = process.env.ERP_EMAIL_OTP_SECRET || '';
  if (secret.length < 32) throw new Error('Email OTP secret is not configured.');
  return createHmac('sha256', secret).update(JSON.stringify(['erp-email-otp-v1', challengeId, code])).digest('hex');
}

export function matchEmailOtp(challengeId: string, code: string, stored: unknown): boolean {
  if (!/^\d{6}$/.test(code) || typeof stored !== 'string' || !/^[a-f0-9]{64}$/.test(stored)) return false;
  return timingSafeEqual(Buffer.from(stored, 'hex'), Buffer.from(emailOtpDigest(challengeId, code), 'hex'));
}

export async function deliverEmailOtp(email: string, code: string, portal: 'admin' | 'staff') {
  if (!emailOtpEnabled()) throw new Error('Email OTP is not configured.');
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + process.env.RESEND_API_KEY!.trim(), 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: 'Kakatiya Aqua Needs <' + process.env.ERP_EMAIL_OTP_FROM!.trim() + '>',
      to: [email],
      subject: 'Kakatiya Aqua Needs — login verification code',
      text: 'Your ' + portal + ' login verification code is: ' + code +
        '\n\nThis code is valid only for your current login (up to 5 minutes). Do not share it. If you did not request it, ignore this email and contact the owner.',
    }),
    signal: AbortSignal.timeout(10_000),
  });
  // No provider body, OTP, email or API key is written to application logs.
  if (!response.ok) throw new Error('Email delivery request failed.');
}
