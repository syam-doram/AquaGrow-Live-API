import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { AdminUser as Admin } from '../db.js';
import { AdminUser as Staff } from '../models/adminUser.js';
import { ShopRole } from '../models/role.js';
import { canonicalEmail, emailOtpEnabled, emailOtpDigest, maskEmail, matchEmailOtp, makeEmailOtp, deliverEmailOtp } from '../services/erpEmailOtp.js';
import { beginErpOtp, sendErpEmailOtp, completeErpOtp, ErpLoginChallenge, ErpLoginProof, ErpLoginSession,
  accountCredential, ERP_IDLE_MS, enforceErpSession } from '../services/erpLoginSecurity.js';

function configured(t: any) {
  const values = { ERP_REQUIRE_FIREBASE_OTP: 'true', ERP_EMAIL_OTP_ENABLED: 'true',
    RESEND_API_KEY: 'test-key', ERP_EMAIL_OTP_FROM: 'otp@example.com', ERP_EMAIL_OTP_SECRET: 'synthetic-secret-not-for-prod-123456789' };
  const saved = Object.fromEntries(Object.keys(values).map(k => [k, process.env[k]]));
  Object.assign(process.env, values);
  t.after(() => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = String(v); } });
}

function fakeDbReady(t: any) {
  const connection = mongoose.connection as any;
  const previous = connection._readyState;
  connection._readyState = 1;
  t.after(() => { connection._readyState = previous; });
}
function response() {
  return { code: 200, body: {} as any, status(n: number) { this.code = n; return this; },
    set() { return this; }, json(body: any) { this.body = body; return this; } };
}
const challengeId = 'dc47f532-34da-4dde-a8d6-2f07b18da90d';
const admin = { _id: '507f1f77bcf86cd799439011', role: 'owner', isActive: true, phoneNumber: '9876543210',
  email: 'owner@example.com', password: 'hash', toObject() { return { ...this }; } };
const staff = { ...admin, role: 'billing_staff', active: true, email: 'staff@example.com' };
const challengeFor = (account: any, portal: string) => ({ _id: challengeId, userId: account._id, portal,
  email: account.email, phone: '+919876543210', credential: accountCredential(account),
  expiresAt: new Date(Date.now() + 300_000), emailDigest: emailOtpDigest(challengeId, '123456') });

test('separate secret produces challenge-bound OTP digest; only registered emails accepted', t => {
  configured(t);
  assert.equal(canonicalEmail(' Staff@Example.COM '), 'staff@example.com');
  assert.equal(canonicalEmail('x@example.com\nBCC:y@example.com'), null);
  assert.equal(maskEmail('staff@example.com'), 's***@example.com');
  assert.match(makeEmailOtp(), /^\d{6}$/);
  const h = emailOtpDigest(challengeId, '123456');
  assert.ok(matchEmailOtp(challengeId, '123456', h));
  assert.equal(matchEmailOtp('another-challenge', '123456', h), false);
  assert.equal(matchEmailOtp(challengeId, '123457', h), false);
  assert.equal(matchEmailOtp(challengeId, '12345', h), false);
  assert.equal(matchEmailOtp(challengeId, '123456', 'invalid'), false);
  assert.ok(emailOtpEnabled());
  process.env.ERP_EMAIL_OTP_SECRET = 'short';
  assert.equal(emailOtpEnabled(), false);
});

test('registered email is an alternative even without phone; no email address or session returned', async t => {
  configured(t);
  let saved: any;
  t.mock.method(ErpLoginChallenge, 'create', async (x: any) => { saved = x; return x; });
  const res = response();
  await beginErpOtp({ ...staff, phoneNumber: undefined }, 'staff', res);
  assert.equal(res.body.phone_number, null);
  assert.equal(res.body.email_masked, 's***@example.com');
  assert.equal(res.body.email, undefined);
  assert.equal(res.body.access_token, undefined);
  assert.equal(saved.email, staff.email);
});

test('email delivery uses HTTPS provider and recipient from account only', async t => {
  configured(t);
  let called = 0;
  t.mock.method(globalThis, 'fetch', async (url: any, opts: any) => {
    called++;
    assert.equal(url, 'https://api.resend.com/emails');
    const body = JSON.parse(opts.body);
    assert.deepEqual(body.to, [staff.email]);
    assert.match(body.text, /123456/);
    return { ok: true };
  });
  await deliverEmailOtp(staff.email, '123456', 'staff');
  assert.equal(called, 1);
});

test('email send reserves attempt before sending and never uses submitted destination', async t => {
  configured(t);
  fakeDbReady(t);
  const challenge = challengeFor(admin, 'admin');
  t.mock.method(ErpLoginChallenge, 'findOne', () => ({ lean: async () => challenge }));
  t.mock.method(Admin, 'findById', async () => admin);
  t.mock.method(ErpLoginProof, 'create', async () => ({}));
  let saved: any;
  t.mock.method(ErpLoginChallenge, 'updateOne', async (_q: any, update: any) => { saved = update.$set; return { modifiedCount: 1 }; });
  t.mock.method(globalThis, 'fetch', async (_url: any, opts: any) => {
    const body = JSON.parse(opts.body);
    assert.deepEqual(body.to, [admin.email]);
    const code = body.text.match(/\b\d{6}\b/)[0];
    assert.ok(matchEmailOtp(challengeId, code, saved.emailDigest));
    assert.notEqual(saved.emailDigest, code);
    return { ok: true };
  });
  const res = response();
  await sendErpEmailOtp({ body: { challenge_id: challengeId, email: 'attacker@example.net' } }, res);
  assert.equal(res.code, 200);
  assert.deepEqual(res.body, { sent: true, retry_after_seconds: 60 });
});

test('wrong email code, changed email, and already consumed challenge cannot issue a session', async t => {
  configured(t);
  fakeDbReady(t);
  const challenge = challengeFor(admin, 'admin');
  let current: any = challenge;
  t.mock.method(ErpLoginChallenge, 'findOneAndUpdate', () => ({ lean: async () => current }));
  t.mock.method(Admin, 'findById', async () => ({ ...admin, email: 'changed@example.com' }));
  let sessions = 0;
  t.mock.method(ErpLoginSession, 'create', async () => { sessions++; return {}; });
  for (const code of ['123457', '123456']) {
    const res = response();
    await completeErpOtp({ body: { challenge_id: challengeId, method: 'email', email_code: code } }, res);
    assert.equal(res.code, 401);
  }
  current = null;
  const res = response();
  await completeErpOtp({ body: { challenge_id: challengeId, method: 'email', email_code: '123456' } }, res);
  assert.equal(res.code, 401);
  assert.equal(sessions, 0);
});

test('successful email verification issues the same secured admin session only once', async t => {
  configured(t);
  fakeDbReady(t);
  const challenge = challengeFor(admin, 'admin');
  let consumed = false;
  t.mock.method(ErpLoginChallenge, 'findOneAndUpdate', () => ({ lean: async () => consumed ? null : challenge }));
  t.mock.method(Admin, 'findById', async () => admin);
  t.mock.method(Admin, 'updateOne', async () => ({}));
  t.mock.method(ErpLoginChallenge, 'updateOne', async (query: any) => {
    assert.equal(query.emailDigest, challenge.emailDigest);
    if (consumed) return { modifiedCount: 0 };
    consumed = true; return { modifiedCount: 1 };
  });
  let saved: any;
  t.mock.method(ErpLoginSession, 'create', async (x: any) => { saved = x; return x; });
  const req = { body: { challenge_id: challengeId, method: 'email', email_code: '123456' } };
  const res = response();
  await completeErpOtp(req, res);
  assert.equal(res.code, 200);
  assert.ok(res.body.access_token);
  assert.equal(res.body.user.password, undefined);
  assert.equal(saved.email, admin.email);
  assert.equal(saved.portal, 'admin');
  assert.ok(Math.abs(saved.idleExpiresAt.getTime() - Date.now() - ERP_IDLE_MS) < 5000);
  const repeat = response();
  await completeErpOtp(req, repeat);
  assert.equal(repeat.code, 401);
});

test('email-based sessions are invalid if the email changes', async t => {
  configured(t);
  fakeDbReady(t);
  t.mock.method(ErpLoginSession, 'findOne', () => ({ lean: async () => ({ email: admin.email, idleExpiresAt: new Date(Date.now() + 1000) }) }));
  assert.equal(await enforceErpSession({ sid: 's', col: 'admin', id: admin._id }, { ...admin, email: 'new@example.com' },
    { method: 'GET' }, response()), false);
});

test('staff email verification keeps server-resolved staff permissions', async t => {
  configured(t);
  fakeDbReady(t);
  const challenge = challengeFor(staff, 'staff');
  t.mock.method(ErpLoginChallenge, 'findOneAndUpdate', () => ({ lean: async () => challenge }));
  t.mock.method(Staff, 'findById', async () => staff);
  t.mock.method(ShopRole, 'findOne', () => ({ lean: async () => ({ permissions: ['sales:create'], isSystem: false }) }));
  t.mock.method(ErpLoginChallenge, 'updateOne', async () => ({ modifiedCount: 1 }));
  let session: any;
  t.mock.method(ErpLoginSession, 'create', async (x: any) => { session = x; return x; });
  const res = response();
  await completeErpOtp({ body: { challenge_id: challengeId, method: 'email', email_code: '123456' } }, res);
  assert.equal(res.code, 200);
  assert.ok(res.body.access_token);
  assert.deepEqual(res.body.user.permissions, ['sales:create']);
  assert.equal(res.body.user.role, 'billing_staff');
  assert.equal(session.portal, 'staff');
  assert.equal(session.email, staff.email);
});

test('email delivery throttling prevents repeat send across login challenges', async t => {
  configured(t);
  fakeDbReady(t);
  const challenge = challengeFor(admin, 'admin');
  t.mock.method(ErpLoginChallenge, 'findOne', () => ({ lean: async () => challenge }));
  t.mock.method(Admin, 'findById', async () => admin);
  t.mock.method(ErpLoginProof, 'create', async () => { throw Object.assign(new Error('duplicate'), { code: 11000 }); });
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return { ok: true }; });
  const res = response();
  await sendErpEmailOtp({ body: { challenge_id: challengeId } }, res);
  assert.equal(res.code, 429);
  assert.equal(calls, 0);
});
