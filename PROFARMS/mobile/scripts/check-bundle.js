#!/usr/bin/env node
// mobile/scripts/check-bundle.js
// ---------------------------------------------------------------------------
// Scans the app bundle for development-only server addresses.
//
//   npm run check:production    # checks mobile/www and, if present, the
//                               # copy inside the Android project
//
// Capacitor's own vendored runtime files are skipped: they legitimately
// mention "localhost" (the WebView's own origin), not a server.
// ---------------------------------------------------------------------------

const fs = require("fs");
const path = require("path");

const VENDOR_FILES = new Set(["capacitor.js", "capacitor-app.js", "native-bridge.js", "cordova.js", "cordova_plugins.js"]);
const PATTERNS = [
  /\blocalhost(:\d+)?\b/gi,
  /\b127\.0\.0\.1\b/g,
  /\b10\.0\.2\.2\b/g,
  /\b192\.168\.\d{1,3}\.\d{1,3}\b/g,
  /\b10\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g,
  /\b172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}\b/g,
  /http:\/\/(?!www\.w3\.org)[a-z0-9.-]+/gi
];

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(p, out);
    else if (/\.(html|js|json|css)$/i.test(entry.name) && !VENDOR_FILES.has(entry.name)) out.push(p);
  }
  return out;
}

function findDevAddresses(dir) {
  const problems = [];
  for (const file of walk(dir)) {
    const text = fs.readFileSync(file, "utf-8");
    for (const re of PATTERNS) {
      for (const m of text.matchAll(re)) {
        const line = text.slice(0, m.index).split("\n").length;
        problems.push(`${path.relative(process.cwd(), file)}:${line}  "${m[0]}"`);
      }
    }
  }
  return problems;
}

module.exports = { findDevAddresses };

if (require.main === module) {
  const mobile = path.join(__dirname, "..");
  const targets = [path.join(mobile, "www"), path.join(mobile, "android", "app", "src", "main", "assets", "public")];
  let problems = [];
  for (const t of targets) problems = problems.concat(findDevAddresses(t));
  const info = path.join(mobile, "android", "app", "src", "main", "assets", "public", "build-info.json");
  if (fs.existsSync(info)) {
    const { env, apiOrigin } = JSON.parse(fs.readFileSync(info, "utf-8"));
    console.log(`Android project contains a "${env}" build -> ${apiOrigin}`);
    if (env !== "production") problems.push(`android assets were synced from a "${env}" build, not production`);
  }
  if (problems.length) {
    console.error(`✖ Not production-clean:\n  ${problems.join("\n  ")}`);
    process.exit(1);
  }
  console.log("✔ No localhost / LAN / plain-http server addresses found.");
}
