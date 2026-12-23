# ERP Firebase phone verification and idle-session rollout

This change affects Admin Portal and Shop Staff Portal only. Farmer/provider mobile auth is unchanged. It uses the existing AquaGrow MongoDB password check, then a fresh Firebase Phone sign-in proof for the account's registered Indian mobile. No password-stage ERP JWT is issued when enforcement is enabled. This is application-level two-step verification; do not confuse it with enrolling all Firebase users in native Firebase SMS MFA.

## Deployment order (do not enable until ready)

1. Confirm the intended AquaGrow Firebase project and Phone sign-in provider. Check Authentication Settings: allow India SMS and add the actual production Admin and Staff web domains to Authorized domains. Confirm Cloud Billing / SMS quotas. Do not configure real production staff numbers as fictional Firebase test numbers.
2. In Firebase Project settings > Your apps, register or reuse a Firebase Web app. Copy public web config into both Vercel projects: VITE_FIREBASE_API_KEY, VITE_FIREBASE_AUTH_DOMAIN, VITE_FIREBASE_PROJECT_ID, VITE_FIREBASE_APP_ID. Never put a service account key in Vercel, a git commit, or chat.
3. Confirm the Render backend has a valid FIREBASE_SERVICE_ACCOUNT_KEY for the same project. Keep ERP_REQUIRE_FIREBASE_OTP=false (or unset). Backend startup fails if enforcement is true and the Firebase Admin SDK did not initialize.
4. Apply/deploy all three matching patches with the flag off. Check the Admin and Staff builds and verify login still works. In Admin > Staff Management, set the personal 10-digit Indian OTP mobile for every active staff account, including the owner if they use the staff portal. Verify the existing registered Admin phone numbers. Mobile changes are restricted to owner/super-admin.
5. In an isolated staging deployment using the intended Firebase project (or a separate staging Firebase project with corresponding web config and Admin SDK key), enable ERP_REQUIRE_FIREBASE_OTP=true. Test correct and wrong SMS codes, a different phone proof, missing mobile, password-only login, refresh-token rejection, logout/replay, expired challenges and idle timeout. Confirm users actually receive SMS. Use staging test numbers only for synthetic accounts, not production user numbers.
6. When all checks pass and owner has access to Render settings, enable ERP_REQUIRE_FIREBASE_OTP=true on the production API. Existing admin/staff password-only tokens will be rejected and users must sign in again. The new token is subject to a server-enforced 2h inactivity limit and 12h absolute maximum; no legacy refresh token can extend it. Background GET polling without recent interaction does not renew the session. The UI warns 5 minutes before idle/absolute expiry.

## MongoDB

Three additive collections: erpLoginChallenges, erpLoginProofs, erpLoginSessions. Expiry and one-time-use checks run independently of background TTL deletion. If MongoDB auto-index is disabled, the DBA can explicitly add the TTL indexes (after taking the usual backup and selecting the intended database):

```js
db.getCollection("erpLoginChallenges").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 })
db.getCollection("erpLoginProofs").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 })
db.getCollection("erpLoginSessions").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 })
```

No existing invoices, users, products, stock or farmer documents need migration. Staff phone numbers must be enrolled using Admin UI. OTP is handled by Firebase, never stored or logged by AquaGrow. Firebase verification request rate limits apply; the ERP proof endpoint also rate-limits attempts. No real SMS or production session was tested by this patch author.

## Emergency rollback

If the owner cannot receive SMS, temporarily set ERP_REQUIRE_FIREBASE_OTP=false in Render and redeploy only while correcting setup. This deliberately restores password-only portal login; it is not the intended secure configuration. Existing hardened sessions still enforce their server-side expiry. Do not publish the feature flag as a client-side switch. Re-enable after confirming the cause. Rotate previously exposed credentials and keep all service-account and JWT secrets private.
