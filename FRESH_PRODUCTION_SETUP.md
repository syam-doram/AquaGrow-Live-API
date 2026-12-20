# Fresh unified production (AquaGrow + Kakatiya)

Target `aquagrow_live` only. Dedicated Atlas database user `aquagrow_live_user`
with exactly `readWrite` scoped to `aquagrow_live`. Never change the staging
service's `MONGODB_URI` or seed staging data. Do not repoint the existing mobile
production service if it has real users/ponds/devices without a separate owner
decision and data preservation plan.

## 1. Run local checks

This clean production source snapshot is based on the backend Phases A–H commit b25a17b. It includes the fresh bootstrap and a duplicate IoT boxId index fix. The live backend rejects other database targets, disables automatic collection/index creation, and verifies the production DB user's scope. Missing SMS configuration fails closed in production. No existing database migration or index drop was performed.

```powershell
cd server
npm ci
node --import tsx --test test/fresh_production_bootstrap.test.ts
node --import tsx scripts/bootstrap-fresh-production.mjs --plan
```

The plan only loads the model registry; it never makes a MongoDB connection.
Expected from the current code: 94 model collections, 334 declared indexes, 13
roles and 16 system expense categories (including legacy aliases). No business
records. The script deliberately suppresses the HTTP server, background jobs
and dotenv file loading while collecting schema definitions.

## 2. Create the production Atlas user, then dry-run

Create the dedicated user and database in Atlas. Use only its actual connection
URI, including the explicit `/aquagrow_live` path, with the new password URL
encoded if necessary. The URI must use Atlas SRV and TLS. Do not store it in
Git, chat, or the staging .env. Use a separate PowerShell session from staging.

```powershell
$env:PRODUCTION_MONGODB_URI = [System.Net.NetworkCredential]::new('', (Read-Host 'Production Atlas URI' -AsSecureString)).Password
node --import tsx scripts/bootstrap-fresh-production.mjs --dry-run
```

Only proceed if the dry-run confirms the exact database, scoped readWrite role
and no existing business data. Leave all production services stopped or
unconnected to the new database during initialization. An existing populated
database is NOT a valid target. Do not run staging migration scripts on it.

## 3. Initialize fresh production

Enter your actual admin identity and a new, private password (12+ characters,
at most 72 UTF-8 bytes).

```powershell
$env:SEED_ADMIN_NAME = Read-Host 'Admin name'
$env:SEED_ADMIN_PHONE = Read-Host 'Admin 10-digit phone'
$env:SEED_ADMIN_EMAIL = Read-Host 'Admin email'
$env:SEED_ADMIN_PASSWORD = [System.Net.NetworkCredential]::new('', (Read-Host 'New admin password' -AsSecureString)).Password
node --import tsx scripts/bootstrap-fresh-production.mjs --execute --confirm-fresh-production YES
Remove-Item Env:PRODUCTION_MONGODB_URI,Env:SEED_ADMIN_PASSWORD -ErrorAction SilentlyContinue
```

Verify the final output says `executed: true`, 13 canonical roles, 16 canonical
expense categories, one admin, zero business data. The script does not drop
collections, overwrite records, seed staff, adjust cash, create farmers, send
WhatsApp, or create products. If an index creation fails, do not deploy until
the error is resolved; existing successful additions may remain. A failed run
before business use can generally be retried with the same owner identity, but
no automatic repair or index drop is attempted. Do not run concurrently.

## 4. Provision isolated release services

Use separate production release branches/projects for all three repos; production
frontends must not follow a branch used by staging auto-deploys. Preserve the
existing mobile/IoT service, staging service, and their environment variables.
The exact Render host and Vercel domains are assigned by your dashboards.

New Render service: `aquagrow-live-api` (or an available equivalent).
Root directory `server`; build `npm ci`; start `npm start`; health path
`/api/v1/ready`. Set:
- `MONGODB_URI`: fresh production URI only
- `NODE_ENV=production`
- `ENABLE_TEST_AUTH_BYPASS=false`, `DISABLE_AUTO_INDEX=true`
- `ENABLE_BACKGROUND_JOBS=false` initially
- New private `JWT_SECRET`, `REFRESH_TOKEN_SECRET`, and `FACTORY_KEY`
- `CORS_ORIGINS`: exact new Admin and Staff production origins
- Configure production Firebase, Gemini, Fast2SMS separately when needed.
  Leave real WhatsApp sending disabled initially. Never expose secrets in Vite.

New Vercel Admin and Staff projects: use the isolated production release
branches and `VITE_APP_ENV=production`. Set `VITE_API_BASE_URL` to the actual
new production Render URL ending in `/api`. Do not edit the staging project
environment variables. First verify health, admin login, permissions, and
empty business pages. Create staff accounts in the Admin portal. Implement and
verify a separate AquaGrow mobile release pointing at the same production API;
do not switch existing clients/devices or rotate their live keys without an
approved transition plan.

Before operational use: reconcile starting stock and cash/bank opening balances,
confirm company details and invoice settings, verify backup and restore, test
cash/credit invoicing, return, harvest, ledger and PDF flows with controlled
fixtures outside the real production records. The bootstrap does not run or
verify an actual Atlas instance, Render, Vercel or mobile production deployment.
