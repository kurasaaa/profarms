# ProFarms Android APK / AAB

Status (2026-09-30): **debug APK compiles on the developer PC** (`npm run apk:debug`,
LAN build, from `C:\dev\profarms`). Toolchain: Microsoft OpenJDK 21 + Android
command-line tools (platforms/android-36, build-tools/36.0.0) — Android Studio is
not required. Not yet done: production/release build (needs the deployed API URL
and a keystore), installation and testing on a phone.

Note: `sdkmanager` now forwards to Google's new `android` CLI, which uses `/` in
package names: `android sdk install platforms/android-36 build-tools/36.0.0`.

## Approach

Capacitor 8 wraps the existing frontend (`PROFARMS/public/index.html`) — no
rewrite. The frontend is **bundled inside the APK**; only API calls and photos go
over the internet.

```text
PROFARMS/public/  --(npm run build:<env>)-->  PROFARMS/mobile/www/  --(npx cap sync)-->  android/  -->  APK / AAB
                     writes runtime-config.js with the API URL,
                     adds Capacitor runtime + App plugin + CSP
```

| Item | Value |
|---|---|
| App id | `com.profarms.app` (change before the first Play upload if you want another) |
| App name | ProFarms |
| minSdk / target / compile | 24 (Android 7) / 36 / 36 |
| WebView origin | `https://localhost` (the API's `CORS_ORIGINS` must include it — it does by default) |
| Plugins | `@capacitor/app` (hardware Back button) |
| Permissions | `INTERNET` only. Camera capture for proof photos uses the system camera app, which needs no permission. |
| Icons / splash | ProFarms logo, generated from `mobile/assets/logo.svg` |

## One-time setup (developer machine)

1. Install **Android Studio** (bundles JDK 21 and the Android SDK). Open it once, finish the SDK setup and accept the licences.
2. Point the command line at them (PowerShell, then open a new terminal):
   ```powershell
   setx JAVA_HOME "C:\Program Files\Android\Android Studio\jbr"
   setx ANDROID_HOME "$env:LOCALAPPDATA\Android\Sdk"
   setx PATH "$env:PATH;$env:LOCALAPPDATA\Android\Sdk\platform-tools"
   ```
3. Gradle builds inside OneDrive-synced folders often fail on locked files. Build from a clone outside OneDrive, e.g. `C:\dev\profarms`.
4. `cd PROFARMS/mobile && npm install`

## Builds

All commands run in `PROFARMS/mobile`.

### A. Test against the laptop (debug APK, phone on the same Wi-Fi)

```bash
# terminal 1 (PROFARMS/):  npm start
npm run build:lan          # auto-detects the laptop's Wi-Fi IP, or: npm run build:lan -- --api http://192.168.1.20:4001
npx cap sync android
npm run apk:debug          # -> android/app/build/outputs/apk/debug/app-debug.apk
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
```
Allow Node.js through Windows Firewall on private networks if the phone cannot connect.
Emulator instead of a phone: `npm run build:emulator` (uses `http://10.0.2.2:4001`).

Plain `http://` works **only in debug builds** (`android/app/src/debug/AndroidManifest.xml`).

### B. Production (talks to the deployed HTTPS API)

```bash
npm run build:production -- --api https://api.<your-domain>
#   (or put the URL in mobile/environments.json -> production.apiOrigin, then: npm run build:production)
npx cap sync android
npm run check:production   # must print "No localhost / LAN / plain-http server addresses found."
npm run apk:debug          # a debuggable APK pointing at production, for your own testing
npm run apk:release        # signed release APK (direct distribution)
npm run aab:release        # signed App Bundle (Google Play)
```

The build **refuses** a production URL that is not `https://`, points at
localhost/LAN, or is still the placeholder. `apk:release`/`aab:release`
refuse if the Android project contains a non-production build.

Outputs:
- `android/app/build/outputs/apk/debug/app-debug.apk`
- `android/app/build/outputs/apk/release/app-release.apk`
- `android/app/build/outputs/bundle/release/app-release.aab`

Android Studio alternative: `npx cap open android`, then Build → Generate Signed App Bundle / APK.

## Release signing (once)

```powershell
& "$env:JAVA_HOME\bin\keytool.exe" -genkeypair -v -keystore C:\Users\<you>\keys\profarms-release.jks -keyalg RSA -keysize 2048 -validity 10000 -alias profarms
```

Then copy `android/keystore.properties.example` → `android/keystore.properties`
and fill in the path and passwords. Both files are git-ignored.
**Back up the keystore and passwords somewhere safe** — without them you can
never publish an update to the same app. On Google Play, enrol in Play App
Signing (Play keeps the app-signing key; yours becomes the upload key).

CI alternative: set `PROFARMS_KEYSTORE_FILE`, `PROFARMS_KEYSTORE_PASSWORD`,
`PROFARMS_KEY_ALIAS`, `PROFARMS_KEY_PASSWORD` instead of the properties file.

Before each distributed build: increase `versionCode` (and `versionName`) in `android/app/build.gradle`.

## Install

First release is **sideloaded** (no Google Play): distribute the signed
`app-release.apk` (from `npm run apk:release`).

- Without a cable: send the APK (Messenger/Viber/Telegram, a download link, USB copy), open it on the phone and allow **Install unknown apps** for that app when Android asks. Play Protect may show "unknown developer" → **Install anyway** — expected for apps outside Play.
- Phone via USB: enable Developer options → USB debugging, then `adb install -r <apk>`.
- **Updates:** build with a higher `versionCode` and the **same keystore**; installing the new APK over the old one keeps the user logged in and keeps their data. A different keystore forces users to uninstall first (and lose the saved session).
- Later, Google Play: upload the `.aab` (`npm run aab:release`) in Play Console, using the same keystore as the upload key.

## Behaviour implemented for Android

| Topic | Behaviour |
|---|---|
| Back button | walks back through screens; on another tab → role home; on home → app minimized (stays logged in); never exits from inside a flow |
| Session | token saved on device; restored on restart straight into the correct role home; expired/revoked → login with a message; server unreachable → opens the role home from the saved copy (below), or "couldn't connect" + Try again if this phone has none |
| Phone caching | the screens themselves are inside the APK. Every successful read (listings, orders, messages, notifications, stats…) is saved per user in the WebView's storage (max 60 entries, 7 days). With no connection, or while the server restarts/wakes (502–504), screens show that copy with a "showing saved data from …" toast. Changes (orders, messages, uploads) are never faked offline — they fail with the normal message. Photos are cached by the WebView's HTTP cache (served `immutable`). Logout / expired session wipes all of it. Tests: `PROFARMS/tests/offline-cache.test.js`. |
| Network loss | "You're offline…" toast; screens with no saved copy show a retry block; on reconnect the current data screen reloads |
| Cold server | splash waits up to 45 s, shows "Still connecting…" after 6 s |
| Uploads | gallery or camera (proof photo opens the camera); photos shrunk to ≤1600 px JPEG before upload |
| Keyboard | Capacitor default (window resizes); forms are in scrollable screens |
| Developer UI | none (no localhost text, no backend badge, no role switch) |
| Security | release: HTTPS only, no mixed content, `allowBackup=false`, CSP restricting network access to the API |

What was verified here (in desktop Edge with a phone-sized viewport and a
simulated Capacitor bridge, see the final report): back-button logic, session
restore, offline/online handling, backend-down startup, photo downscaling,
cross-origin API + photo loading from the bundled page. **Not** verified: the
real WebView, real camera/file picker, real Android back gesture, install.

## Physical-device test checklist (to do)

| Area | Checks | Done |
|---|---|---|
| Install | clean install of release APK; icon + name; splash | ☐ |
| Auth | register (each role), login, logout, wrong password, 8-char rule | ☐ |
| Session | force-close and reopen → correct role home, no login flash; reinstall → logged out | ☐ |
| Buyer | home, search, category, product, cart (multi-seller), checkout, orders, tracking updates, cancel, buy request, messages, notifications | ☐ |
| Seller | dashboard numbers, new listing with camera photo, edit listing (change photo), delete, accept/decline/ready, buy requests → message buyer | ☐ |
| Rider | available deliveries, accept, active delivery, proof photo via camera, delivered, deliveries list, wallet, earnings | ☐ |
| Network | Wi-Fi, mobile data, airplane mode mid-screen, backend down, slow network (Developer options → network throttling), reconnect | ☐ |
| Android | back button on every screen, keyboard covers inputs?, rotation, app switch + return after >30 s | ☐ |
| Photos | listing and proof photos display on other accounts' phones; large photo upload on mobile data | ☐ |
