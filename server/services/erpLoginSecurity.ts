import mongoose from 'mongoose';
import { createHash, randomUUID } from 'node:crypto';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import { AdminUser as Admin } from '../db.js';
import { AdminUser as Staff } from '../models/adminUser.js';
import { isAdminRole, resolveRolePermissions } from '../middleware/auth.js';
import { ROLES } from '../constants/roles.js';
import { signAccess } from '../utils/auth.js';
import { canonicalEmail, maskEmail, emailOtpEnabled, makeEmailOtp, emailOtpDigest, matchEmailOtp,
  deliverEmailOtp, EMAIL_OTP_RESEND_MS, EMAIL_OTP_MAX_SENDS } from './erpEmailOtp.js';

export const ERP_IDLE_MS = 2 * 60 * 60 * 1000;
export const ERP_ABSOLUTE_MS = 12 * 60 * 60 * 1000;
export const ERP_CHALLENGE_MS = 5 * 60 * 1000;
export const erpSecurityEnabled = () => process.env.ERP_REQUIRE_FIREBASE_OTP === 'true';
type Portal = 'admin' | 'staff';
const staffRoles = new Set<string>([ROLES.STOCK_STAFF, ROLES.BILLING_STAFF, ROLES.SHOP_MANAGER,
  ROLES.OWNER, ROLES.INVENTORY_ADMIN, ROLES.SALES_ADMIN, ROLES.FINANCE_ADMIN,
  ROLES.OPERATIONS_ADMIN, ROLES.SUPPORT_ADMIN, ROLES.HR_ADMIN, ROLES.TECHNICAL_ADMIN]);
export const isStaffPortalRole = (role: string) => staffRoles.has(role);

const schema = (fields: any, collection: string) => new mongoose.Schema(fields, { collection, versionKey: false });
const ChallengeSchema = schema({
  _id: String, userId: String, portal: String, phone: String, credential: String,
  email: String, emailDigest: String, emailSentAt: Date, emailSendCount: { type: Number, default: 0 },
  issuedAt: Date, expiresAt: Date, consumedAt: Date, attempts: { type: Number, default: 0 },
}, 'erpLoginChallenges');
ChallengeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
const ProofSchema = schema({ _id: String, expiresAt: Date }, 'erpLoginProofs');
ProofSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
const SessionSchema = schema({
  _id: String, userId: String, portal: String, credential: String, email: String,
  idleExpiresAt: Date, expiresAt: Date, revokedAt: Date,
}, 'erpLoginSessions');
SessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const ErpLoginChallenge = mongoose.models.ErpLoginChallenge || mongoose.model('ErpLoginChallenge', ChallengeSchema);
export const ErpLoginProof = mongoose.models.ErpLoginProof || mongoose.model('ErpLoginProof', ProofSchema);
export const ErpLoginSession = mongoose.models.ErpLoginSession || mongoose.model('ErpLoginSession', SessionSchema);

export function canonicalIndianPhone(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const raw = value.trim().replace(/[\s()-]/g, '');
  const national = raw.startsWith('+91') ? raw.slice(3) : raw.startsWith('91') && raw.length === 12 ? raw.slice(2) : raw;
  return /^[6-9]\d{9}$/.test(national) ? '+91' + national : null;
}
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
export const accountCredential = (account: any) => digest(JSON.stringify([String(account.password || ''), canonicalIndianPhone(account.phoneNumber)]));
const validPortalAccount = (account: any, portal: Portal) => Boolean(account && (portal === 'admin'
  ? account.isActive && isAdminRole(account.role)
  : account.active && isStaffPortalRole(account.role)));

/** Called only after the existing password and account checks succeed. */
export async function beginErpOtp(account: any, portal: Portal, res: any) {
  if (!validPortalAccount(account, portal)) return res.status(403).json({ error: 'Account cannot sign in to this portal.' });
  const phone = canonicalIndianPhone(account.phoneNumber);
  const email = emailOtpEnabled() ? canonicalEmail(account.email) : null;
  if (!phone && !email) return res.status(409).json({ error: 'A registered mobile number or email verification method is required. Contact the owner.' });
  const now = new Date();
  const id = randomUUID();
  await ErpLoginChallenge.create({ _id: id, userId: String(account._id), portal, phone, ...(email ? { email } : {}),
    credential: accountCredential(account), issuedAt: now, expiresAt: new Date(now.getTime() + ERP_CHALLENGE_MS) });
  return res.set('Cache-Control', 'no-store').json({ otp_required: true, challenge_id: id, phone_number: phone, ...(email ? { email_masked: maskEmail(email) } : {}),
    challenge_expires_at: new Date(now.getTime() + ERP_CHALLENGE_MS).toISOString() });
}

/** Require a real, newly authenticated phone proof, not a refreshed/cached ID token. */
export function validFirebaseProof(proof: Partial<DecodedIdToken>, challenge: any, now: Date): boolean {
  const authTime = Number(proof.auth_time);
  return Boolean(challenge.phone && proof.uid && proof.firebase?.sign_in_provider === 'phone' &&
    canonicalIndianPhone(proof.phone_number) === challenge.phone &&
    Number.isInteger(authTime) && authTime >= Math.ceil(new Date(challenge.issuedAt).getTime() / 1000) &&
    authTime <= Math.floor(now.getTime() / 1000) + 5 && now.getTime() - authTime * 1000 <= ERP_CHALLENGE_MS);
}

const challengeIdIsValid = (id: unknown): id is string =>
  typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id);
const readAccount = (portal: Portal, id: string) => portal === 'admin' ? Admin.findById(id) : Staff.findById(id);

/** Only a password-authenticated challenge can request email; destination is never
 * accepted from the browser. Rate limits apply to the account across challenges. */
export const sendErpEmailOtp = async (req: any, res: any) => {
  if (!erpSecurityEnabled() || !emailOtpEnabled()) return res.status(404).json({ error: 'Email verification is not enabled.' });
  const id = req.body?.challenge_id;
  if (!challengeIdIsValid(id)) return res.status(400).json({ error: 'Invalid OTP request.' });
  if (mongoose.connection.readyState !== 1) return res.status(503).json({ error: 'Database unavailable.' });
  try {
    const now = new Date();
    const query = { _id: id, expiresAt: { $gt: now }, consumedAt: { $exists: false }, attempts: { $lt: 5 } };
    const challenge: any = await ErpLoginChallenge.findOne(query).lean();
    if (!challenge || !challenge.email) return res.status(401).json({ error: 'Email verification unavailable for this login. Sign in again.' });
    const portal = challenge.portal as Portal;
    if (portal !== 'admin' && portal !== 'staff') return res.status(401).json({ error: 'Invalid login challenge.' });
    const account: any = await readAccount(portal, challenge.userId);
    if (!validPortalAccount(account, portal) || accountCredential(account) !== challenge.credential ||
      canonicalEmail(account.email) !== challenge.email)
      return res.status(401).json({ error: 'Account details changed. Sign in again.' });

    // Unique proof key limits email sends across password challenges and replicas.
    const bucket = Math.floor(now.getTime() / EMAIL_OTP_RESEND_MS);
    try {
      await ErpLoginProof.create({ _id: digest(JSON.stringify(['email-send', portal, challenge.userId, bucket])),
        expiresAt: new Date(now.getTime() + ERP_CHALLENGE_MS * 2) });
    } catch (e: any) {
      if (e?.code === 11000) return res.status(429).json({ error: 'Please wait one minute before requesting another email code.' });
      throw e;
    }
    const code = makeEmailOtp();
    const codeDigest = emailOtpDigest(id, code);
    const reserved = await ErpLoginChallenge.updateOne({ ...query,
      $and: [
        { $or: [{ emailSendCount: { $exists: false } }, { emailSendCount: { $lt: EMAIL_OTP_MAX_SENDS } }] },
        { $or: [{ emailSentAt: { $exists: false } }, { emailSentAt: { $lte: new Date(now.getTime() - EMAIL_OTP_RESEND_MS) } }] },
      ],
    }, { $set: { emailDigest: codeDigest, emailSentAt: now }, $inc: { emailSendCount: 1 } });
    if (reserved.modifiedCount !== 1) return res.status(429).json({ error: 'Email code request limit reached. Wait or sign in again.' });
    try { await deliverEmailOtp(challenge.email, code, portal); }
    catch {
      await ErpLoginChallenge.updateOne({ _id: id, emailDigest: codeDigest }, { $unset: { emailDigest: 1 } });
      return res.status(503).json({ error: 'Email could not be sent. Try SMS or retry email in one minute.' });
    }
    return res.set('Cache-Control', 'no-store').json({ sent: true, retry_after_seconds: 60 });
  } catch {
    return res.status(503).json({ error: 'Email verification temporarily unavailable.' });
  }
};

export const completeErpOtp = async (req: any, res: any) => {
  if (!erpSecurityEnabled()) return res.status(404).json({ error: 'ERP OTP is not enabled.' });
  const { challenge_id, firebase_token, email_code, method = 'sms' } = req.body || {};
  if (!challengeIdIsValid(challenge_id) || (method !== 'sms' && method !== 'email') ||
      (method === 'sms' && (typeof firebase_token !== 'string' || firebase_token.length > 12_000 || email_code !== undefined)) ||
      (method === 'email' && (!emailOtpEnabled() || typeof email_code !== 'string' || !/^\d{6}$/.test(email_code) || firebase_token !== undefined))) {
    return res.status(400).json({ error: 'Invalid OTP verification request.' });
  }
  if (mongoose.connection.readyState !== 1) return res.status(503).json({ error: 'Database unavailable.' });
  try {
    const now = new Date();
    // Limit server-side attempts even for simultaneous requests.
    const challenge: any = await ErpLoginChallenge.findOneAndUpdate({
      _id: challenge_id, expiresAt: { $gt: now }, consumedAt: { $exists: false }, attempts: { $lt: 5 },
    }, { $inc: { attempts: 1 } }, { new: true }).lean();
    if (!challenge) return res.status(401).json({ error: 'OTP challenge expired or used. Sign in again.' });
    let proof: DecodedIdToken | undefined;
    if (method === 'sms') {
      try { proof = await getAuth().verifyIdToken(firebase_token, true); }
      catch { return res.status(401).json({ error: 'Firebase phone verification failed. Sign in again.' }); }
      if (!validFirebaseProof(proof, challenge, new Date())) return res.status(401).json({ error: 'OTP does not match this login or is not fresh.' });
    } else if (!challenge.email || !matchEmailOtp(challenge_id, email_code, challenge.emailDigest)) {
      return res.status(401).json({ error: 'Incorrect or expired email OTP.' });
    }
    const portal = challenge.portal as Portal;
    if (portal !== 'admin' && portal !== 'staff') return res.status(401).json({ error: 'Invalid login challenge.' });
    const account: any = await readAccount(portal, challenge.userId);
    if (!validPortalAccount(account, portal) || accountCredential(account) !== challenge.credential ||
        (method === 'email' && canonicalEmail(account.email) !== challenge.email))
      return res.status(401).json({ error: 'Account details changed. Sign in again.' });
    if (proof) {
      // _id is unique even when production auto-index creation is disabled.
      const proofId = digest(JSON.stringify([proof.uid, proof.auth_time]));
      try {
        await ErpLoginProof.create({ _id: proofId, expiresAt: new Date(Date.now() + ERP_CHALLENGE_MS * 2) });
      } catch (e: any) {
        if (e?.code === 11000) return res.status(401).json({ error: 'OTP already used. Sign in again.' });
        throw e;
      }
    }
    // One atomic consume for both methods, and ensure a resent email cannot verify
    // using a stale code. This also prevents races between SMS and email submissions.
    const used = await ErpLoginChallenge.updateOne({ _id: challenge_id, consumedAt: { $exists: false },
      expiresAt: { $gt: new Date() }, ...(method === 'email' ? { emailDigest: challenge.emailDigest } : {}) },
      { $set: { consumedAt: new Date() }, $unset: { emailDigest: 1 } });
    if (used.modifiedCount !== 1) return res.status(401).json({ error: 'OTP challenge expired or used.' });
    const sid = randomUUID(), issued = Date.now();
    const idleExpiresAt = new Date(issued + ERP_IDLE_MS);
    const expiresAt = new Date(issued + ERP_ABSOLUTE_MS);
    const id = String(account._id);
    await ErpLoginSession.create({ _id: sid, userId: id, portal, credential: accountCredential(account), ...(method === 'email' ? { email: challenge.email } : {}), idleExpiresAt, expiresAt });
    const access = signAccess({ id, role: account.role, col: portal, sid,
      ...(portal === 'staff' ? { tenantId: account.tenantId } : { subscriptionStatus: 'n/a' }) }, '12h');
    if (portal === 'admin') await Admin.updateOne({ _id: id }, { $set: { lastLogin: new Date() } });
    const safe = account.toObject(); delete safe.password;
    const user = portal === 'staff' ? { ...safe, permissions: Array.from(await resolveRolePermissions(account.role, account.permissions)) } : safe;
    return res.set('Cache-Control', 'no-store').json({ user, access_token: access, session_expires_at: idleExpiresAt.toISOString() });
  } catch {
    return res.status(503).json({ error: 'Secure login temporarily unavailable. Try again.' });
  }
};

export function sessionQuery(payload: any, credential: string, now: Date) {
  return { _id: payload.sid, userId: String(payload.id), portal: payload.col, credential,
    revokedAt: { $exists: false }, idleExpiresAt: { $gt: now }, expiresAt: { $gt: now } };
}
export function shouldTouchErpSession(req: any): boolean {
  // Browser API adapters mark activity only after trusted user input. GET polling/refresh
  // without that header does not extend idle time. Mutations are meaningful requests.
  const path = String(req.originalUrl || '').split('?')[0];
  if (path.endsWith('/auth/logout') || path.endsWith('/auth/refresh') || path.endsWith('/batch-price-approvals')) return false;
  return req.get?.('X-ERP-Activity') === '1' || !['GET', 'HEAD', 'OPTIONS'].includes(String(req.method).toUpperCase());
}
export async function enforceErpSession(payload: any, account: any, req: any, res: any): Promise<boolean> {
  if (!payload.sid || typeof payload.sid !== 'string' || mongoose.connection.readyState !== 1) return false;
  const now = new Date();
  const query = sessionQuery(payload, accountCredential(account), now);
  const session: any = await ErpLoginSession.findOne(query).lean();
  if (!session || (session.email && session.email !== canonicalEmail(account.email))) return false;
  let idle = new Date(session.idleExpiresAt);
  if (shouldTouchErpSession(req)) {
    const nextIdle = new Date(Math.min(now.getTime() + ERP_IDLE_MS, new Date(session.expiresAt).getTime()));
    const updated: any = await ErpLoginSession.findOneAndUpdate(query, { $max: { idleExpiresAt: nextIdle } }, { new: true }).lean();
    if (!updated) return false;
    idle = new Date(updated.idleExpiresAt);
  }
  res.set('X-ERP-Session-Expires-At', idle.toISOString());
  res.set('Cache-Control', 'no-store');
  return true;
}

export async function revokeErpSession(payload: any) {
  if (typeof payload?.sid === 'string') await ErpLoginSession.updateOne({
    _id: payload.sid, userId: String(payload.id), portal: payload.col,
  }, { $set: { revokedAt: new Date() } });
}
