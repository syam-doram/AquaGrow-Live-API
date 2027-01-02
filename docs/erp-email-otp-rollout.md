# ERP email OTP fallback (Admin + Staff)

Password verification is still mandatory. With the email feature enabled, accounts with a real registered mailbox can choose email OTP or the existing Firebase SMS OTP. Email is the initial choice when available. Accounts without a usable email retain their SMS flow. Email verification needs no Firebase SMS/CAPTCHA, but the existing Firebase Admin SDK configuration remains required for the ERP SMS/security flag.

## Rollout (production)
1. In Resend (https://resend.com/domains), add and verify the **mail.kakatiyaaquaneeds.com** sending subdomain.
2. Copy the exact generated DNS records into Cloudflare DNS; wait for Resend's Verified status. Do not replace existing API/website DNS or root-domain email records.
3. In https://resend.com/api-keys create a **sending-access** key limited to the verified domain. Keep the key and OTP secret private.
4. Verify that the intended owner/admin has a real accessible email in `adminusers.email` and each staff member has their own real email in `staffusers.email`. Have the owner correct outdated, shared, or placeholder inboxes before enabling. Only authorized owner/super-admin roles can change existing staff OTP emails.
5. Deploy the backend patch with `ERP_EMAIL_OTP_ENABLED` absent or false, then deploy both frontend patches. This prevents an older client from receiving an email-only challenge that it cannot handle.
6. Add the following environment variables **only in the Render backend service**:
   - ERP_REQUIRE_FIREBASE_OTP=true (existing; do not disable)
   - RESEND_API_KEY=(actual domain-limited sending-access API key)
   - ERP_EMAIL_OTP_FROM=otp@mail.kakatiyaaquaneeds.com (bare email address)
   - ERP_EMAIL_OTP_SECRET=(unique random secret of at least 32 characters, separate from JWT)
   - ERP_EMAIL_OTP_ENABLED=true (enable after both frontends deployed)
   Generate a secret in PowerShell: `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`.
   Never place secret values in Git, Vercel VITE_ variables, screenshots, or chat.
7. Confirm that both portals show Email OTP and SMS OTP after the password. Send and verify a code using each registered account. Verify the SMS path still works; check three failures, expiry, resend, logout, and role restrictions on test accounts before wider use. If email is not arriving, check Resend logs, inbox/spam, DNS verification and Render variables. If needed, set ERP_EMAIL_OTP_ENABLED=false and redeploy to restore SMS-only behavior.
8. Preserve all existing login and MongoDB configuration. No destructive migration or new dependency is required; existing challenge, proof and session collections are used. Existing SMS sessions retain their credentials. Email sessions are invalidated if the account email changes; the idle timeout remains 2 hours and absolute session limit 12 hours.

## Security notes
- Server accepts only the email registered to the account after the password challenge, never an arbitrary destination supplied by the browser.
- Random 6-digit code, challenge-bound keyed digest, shared 5-attempt cap, 5-minute login challenge, one-minute per-challenge resend interval and max 3 sends per challenge. An additional uniqueness gate limits sending across login challenges per account and fixed minute.
- Successful verification atomically consumes the challenge, including across delivery methods. Resending invalidates the previous email code. OTP or email provider secrets are never logged by this code.
- Email is a fallback, not phishing-resistant MFA; protect registered mailboxes (unique passwords and mailbox MFA). Disabling the existing ERP security flag disables the password+OTP enforcement and is NOT part of rollout.
- The existing IP-based auth limiter remains unchanged; repeated calls can still trigger a temporary rate limit.
- Existing Admin sign-in uses phone + password; Staff uses email + password. The email alternative changes the second verification step, not the password/identity requirement.
