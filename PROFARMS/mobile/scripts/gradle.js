#!/usr/bin/env node
// mobile/scripts/gradle.js
// ---------------------------------------------------------------------------
//   npm run apk:debug      -> android/app/build/outputs/apk/debug/app-debug.apk
//   npm run apk:release    -> android/app/build/outputs/apk/release/app-release.apk
//   npm run aab:release    -> android/app/build/outputs/bundle/release/app-release.aab
//
// Runs the Gradle wrapper in android/ after checking that the web assets in
// the Android project match the kind of build being made: release builds
// must contain the PRODUCTION web build (no localhost / LAN addresses).
// Requires JDK 21 and the Android SDK (both come with Android Studio).
// ---------------------------------------------------------------------------

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const { findDevAddresses } = require("./check-bundle");

const task = process.argv[2];
const android = path.join(__dirname, "..", "android");
const assets = path.join(android, "app", "src", "main", "assets", "public");

function fail(msg) {
  console.error(`\n✖ ${msg}\n`);
  process.exit(1);
}

if (!fs.existsSync(android)) fail("No android/ project. Run: npx cap add android");
const infoFile = path.join(assets, "build-info.json");
if (!fs.existsSync(infoFile)) fail("Web assets are missing. Run: npm run build:<env> && npx cap sync android");
const info = JSON.parse(fs.readFileSync(infoFile, "utf-8"));

if (/Release$/.test(task)) {
  if (info.env !== "production") {
    fail(`The Android project contains a "${info.env}" build (${info.apiOrigin}). Release builds must use production:\n  npm run build:production && npx cap sync android`);
  }
  const problems = findDevAddresses(assets);
  if (problems.length) fail(`Release bundle references development addresses:\n  ${problems.join("\n  ")}`);
  if (!fs.existsSync(path.join(android, "keystore.properties")) && !process.env.PROFARMS_KEYSTORE_FILE) {
    console.warn("! No signing key configured (android/keystore.properties or PROFARMS_KEYSTORE_* env vars).");
    console.warn("  The release output will be UNSIGNED and cannot be installed or uploaded. See ANDROID.md.\n");
  }
}

console.log(`Building ${task} with API ${info.apiOrigin} (${info.env})...`);
// Full path to the wrapper: cmd.exe does not search the current folder when
// NoDefaultCurrentDirectoryInExePath is set, and the path may contain spaces.
const isWin = process.platform === "win32";
const result = isWin
  ? spawnSync(`"${path.join(android, "gradlew.bat")}" ${task}`, { cwd: android, stdio: "inherit", shell: true })
  : spawnSync(path.join(android, "gradlew"), [task], { cwd: android, stdio: "inherit" });
if (result.error) fail(`Could not start Gradle: ${result.error.message}`);
if (result.status !== 0) process.exit(result.status || 1);

const outputs = {
  assembleDebug: "app/build/outputs/apk/debug/app-debug.apk",
  assembleRelease: "app/build/outputs/apk/release",
  bundleRelease: "app/build/outputs/bundle/release"
};
if (outputs[task]) console.log(`\n✔ Output: ${path.join(android, outputs[task])}`);
