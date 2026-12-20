# AquaGrow Live API

Fresh production release of the unified AquaGrow mobile, IoT, Kakatiya Aqua
Needs Admin, and Staff API, based on staging backend commit b25a17b (Phases A–H).

**Production data target:** `aquagrow_live`, with dedicated
`aquagrow_live_user` scoped only to it. No staging business data is included.
Production startup rejects staging and other DB targets. Application credentials
are not included.

Follow [FRESH_PRODUCTION_SETUP.md](FRESH_PRODUCTION_SETUP.md) to bootstrap the
database and deploy to Render. Do not reuse the staging backend's environment
variables. Configure Admin, Staff and the mobile app to the actual production
API only after bootstrapping and verification.

## Import this clean snapshot into the empty GitHub repository

From the extracted AquaGrow-Live-API directory (not an existing staging repo):

```powershell
git init -b main
git add .
git commit -m "Initial production release"
git remote add origin https://github.com/syam-doram/AquaGrow-Live-API.git
git push -u origin main
```

Use GitHub Credential Manager or other authorized GitHub authentication on
your computer. Never share GitHub tokens in chat. If the remote already contains
commits, stop and inspect its history rather than force-pushing.

This snapshot contains no database data, credentials, .git history or
node_modules. Staging source code and services are unchanged. Test and
production environment configuration and live deployment remain separate.
