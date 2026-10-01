# ProFarms — Production Runbook

Start here. Details live in:

| File | Contents |
|---|---|
| `CLAUDE.md` | master specification + as-built summary |
| `AUDIT.md` | what the project looked like before this work, and every problem found |
| `ARCHITECTURE.md` | final architecture, security layers, session/startup flow |
| `DATABASE.md` | PostgreSQL schema, integrity rules, migrations, JSON import, photo storage, backups |
| `DEPLOYMENT.md` | GitHub → Render + Neon + R2, verification, rollback |
| `ANDROID.md` | Capacitor project, APK/AAB builds, signing, device test checklist |
| `ENVIRONMENT.md` | every environment variable and build setting |
| `PROFARMS/README.md` | developer quick start + API reference |

## Final architecture

```text
ProFarms APK (sideloaded) --HTTPS--> Node.js/Express API (Render) --> PostgreSQL (Render, same blueprint)
   saved offline copy                                  \------> Cloudflare R2 for photos
```

## Runbook: fresh clone → app working online

Things only you can do are marked **[you]** (accounts, credentials, device).

### 1. Fresh clone (outside OneDrive for Android builds)
```bash
git clone https://github.com/<you>/profarms.git C:\dev\profarms
cd C:\dev\profarms\PROFARMS
```
(First time only, the code must be pushed to GitHub — see `DEPLOYMENT.md` §1.)

### 2. Install dependencies
Node.js 22+ required.
```bash
npm install                 # backend (PROFARMS/)
cd mobile && npm install && cd ..
```

### 3. Configure environment (development)
Nothing required. Optional: `copy .env.example .env` and edit.

### 4. Start development
```bash
npm test          # 17 tests, ~10 s
npm run seed      # demo accounts (password profarms123)
npm start         # http://localhost:4001
```

### 5. Deploy the backend **[you: accounts]**
1. Cloudflare R2: create bucket + API token → endpoint, key id, secret.
2. Render: New → Blueprint → this repo → paste the four R2 values it asks for → Apply.
   This creates both the PostgreSQL database (paid `basic-256mb`, ~US$6/month —
   the free one is deleted after 30 days) and the API, already connected.
4. Verify:
   ```bash
   curl https://<api-host>/api/health        # {"status":"ok",...}
   ```
5. Optional: custom domain `api.<your-domain>` on Render (recommended before publishing the APK).

### 6. Configure the production API in the app
```bash
cd mobile
npm run build:production -- --api https://<api-host>
npx cap sync android
npm run check:production
```
(Or store the URL once in `mobile/environments.json` → `production.apiOrigin`.)

### 7. Build the APK **[you: Android Studio installed, keystore created]**
```bash
npm run apk:debug      # quick test build pointing at production
npm run apk:release    # signed APK for direct install (needs android/keystore.properties)
npm run aab:release    # only later, for Google Play
```

### 8. Install the APK **[you: phone]**
```bash
adb install -r android/app/build/outputs/apk/release/app-release.apk
```
or copy the APK to the phone and open it.

### 9. Test online **[you: phone]**
Turn the laptop **off** (or at least stop `npm start`), use mobile data, and go
through the checklist in `ANDROID.md` ("Physical-device test checklist"):
register a seller, buyer and rider on three accounts, list a product with a
camera photo, buy it, accept → ready, grab → deliver with proof, check
notifications/messages, force-close and reopen, airplane-mode recovery.

## Current status

| Area | State |
|---|---|
| Backend production-ready code | done; 17 automated tests + real-PostgreSQL run + production-mode simulation pass |
| Database | PostgreSQL with migrations; local data imported into the dev DB |
| Photo storage | S3-compatible driver, tested against an S3 emulator |
| Frontend | token auth, environment config, listing edit, offline handling, Android back button; 44-check browser E2E passes |
| Android project | generated, branded, signing/cleartext configured; **not compiled here** (no SDK/JDK 17+) |
| Deployment | `render.yaml` + CI ready; **not deployed** (needs your accounts) |
| Device testing | **not performed** (no device available) |
