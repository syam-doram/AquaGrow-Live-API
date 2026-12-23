import test from 'node:test';
import assert from 'node:assert/strict';
import { accountCredential, canonicalIndianPhone, validFirebaseProof, sessionQuery, shouldTouchErpSession, ERP_IDLE_MS, ERP_ABSOLUTE_MS, erpSecurityEnabled } from '../services/erpLoginSecurity.js';
const issuedAt = new Date('2026-12-23T05:00:00.500Z');
const now = new Date('2026-12-23T05:01:00Z');
const challenge = { phone: '+919876543210', issuedAt };
const proof: any = { uid: 'example', auth_time: Math.ceil(issuedAt.getTime() / 1000), phone_number: challenge.phone, firebase: { sign_in_provider: 'phone' } };
test('registered phone normalization does not accept malformed or foreign values', () => {
  assert.equal(canonicalIndianPhone('9876543210'), challenge.phone);
  assert.equal(canonicalIndianPhone('+91 98765 43210'), challenge.phone);
  assert.equal(canonicalIndianPhone('+1 9876543210'), null);
  assert.equal(canonicalIndianPhone('abc9876543210'), null);
  assert.equal(canonicalIndianPhone({ $ne: '' }), null);
});
test('fresh Firebase phone proof must match the account and provider', () => {
  assert.ok(validFirebaseProof(proof, challenge, now));
  assert.equal(validFirebaseProof({ ...proof, phone_number: '+919876543211' }, challenge, now), false);
  assert.equal(validFirebaseProof({ ...proof, firebase: { sign_in_provider: 'password' } } as any, challenge, now), false);
  assert.equal(validFirebaseProof({ ...proof, auth_time: Math.floor(issuedAt.getTime() / 1000) }, challenge, now), false);
  assert.equal(validFirebaseProof(proof, challenge, new Date(issuedAt.getTime() + 600_000)), false);
});
test('session lookup binds user, portal, credential, idle and absolute expiry, and revocation', () => {
  const q = sessionQuery({ sid: 's1', id: 'u1', col: 'staff' }, 'digest', now);
  assert.deepEqual(q, { _id: 's1', userId: 'u1', portal: 'staff', credential: 'digest',
    revokedAt: { $exists: false }, idleExpiresAt: { $gt: now }, expiresAt: { $gt: now } });
  assert.equal(ERP_IDLE_MS, 7_200_000);
  assert.equal(ERP_ABSOLUTE_MS, 43_200_000);
});
test('polls and logout do not extend session; meaningful API calls do', () => {
  assert.equal(shouldTouchErpSession({ method: 'GET', get: () => undefined }), false);
  assert.equal(shouldTouchErpSession({ method: 'GET', get: () => '1' }), true);
  assert.equal(shouldTouchErpSession({ method: 'POST', get: () => undefined }), true);
  assert.equal(shouldTouchErpSession({ method: 'GET', originalUrl: '/api/shop/inventory/batch-price-approvals', get: () => '1' }), false);
  assert.equal(shouldTouchErpSession({ method: 'POST', originalUrl: '/api/auth/logout', get: () => '1' }), false);
});
test('changing the registered number or password invalidates credential fingerprint', () => {
  const a = { phoneNumber: '9876543210', password: 'hash' };
  assert.equal(accountCredential(a), accountCredential({ ...a, phoneNumber: '+919876543210' }));
  assert.notEqual(accountCredential(a), accountCredential({ ...a, phoneNumber: '9876543211' }));
  assert.notEqual(accountCredential(a), accountCredential({ ...a, password: 'new hash' }));
});
test('feature activation is explicit', () => {
  const old = process.env.ERP_REQUIRE_FIREBASE_OTP;
  try { delete process.env.ERP_REQUIRE_FIREBASE_OTP; assert.equal(erpSecurityEnabled(), false);
    process.env.ERP_REQUIRE_FIREBASE_OTP = 'true'; assert.equal(erpSecurityEnabled(), true);
  } finally { if (old === undefined) delete process.env.ERP_REQUIRE_FIREBASE_OTP; else process.env.ERP_REQUIRE_FIREBASE_OTP = old; }
});

test('password stage creates a phone-bound challenge and returns no API token', async (t) => {
  const { beginErpOtp, ErpLoginChallenge } = await import('../services/erpLoginSecurity.js');
  let saved: any;
  t.mock.method(ErpLoginChallenge, 'create', async (doc: any) => { saved = doc; return doc; });
  const account = { _id: 'admin1', role: 'owner', isActive: true, phoneNumber: '9876543210', password: 'hash' };
  let body: any;
  const res = { set() { return this; }, json(value: any) { body = value; return this; }, status() { return this; } };
  await beginErpOtp(account, 'admin', res);
  assert.equal(body.otp_required, true);
  assert.equal(body.phone_number, '+919876543210');
  assert.equal(body.challenge_id, saved._id);
  assert.equal(saved.userId, 'admin1');
  assert.equal(saved.credential, accountCredential(account));
  assert.equal(body.access_token, undefined);
  assert.equal(body.refresh_token, undefined);
});
test('activation rejects existing password-only admin/staff access and refresh tokens', async () => {
  const { authenticate } = await import('../middleware/auth.js');
  const { signAccess, signRefresh } = await import('../utils/auth.js');
  const { refreshToken } = await import('../controllers/authController.js');
  const old = process.env.ERP_REQUIRE_FIREBASE_OTP;
  process.env.ERP_REQUIRE_FIREBASE_OTP = 'true';
  try {
    for (const [col, role] of [['admin', 'owner'], ['staff', 'billing_staff']]) {
      const id = '507f1f77bcf86cd799439011';
      const access = signAccess({ id, col, role });
      let status = 0, called = false;
      const res = { status(v: number) { status = v; return this; }, json() { return this; } };
      await authenticate({ headers: { authorization: 'Bearer ' + access } }, res, () => { called = true; });
      assert.equal(status, 401); assert.equal(called, false);
      status = 0;
      await refreshToken({ body: { refresh_token: signRefresh({ id, col }) } }, res);
      assert.equal(status, 401);
    }
  } finally { if (old === undefined) delete process.env.ERP_REQUIRE_FIREBASE_OTP; else process.env.ERP_REQUIRE_FIREBASE_OTP = old; }
});
