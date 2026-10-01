// capacitor.config.js
// ---------------------------------------------------------------------------
// Read by `npx cap sync android`. Settings that must differ between a
// development build (plain-http laptop server) and the production build
// follow whichever environment scripts/build-web.js last produced in www/.
// ---------------------------------------------------------------------------

const fs = require("fs");
const path = require("path");

let build = { env: "production" };
try {
  build = JSON.parse(fs.readFileSync(path.join(__dirname, "www", "build-info.json"), "utf-8"));
} catch (_) {
  // www not built yet: assume the strictest settings.
}
const development = build.env !== "production";

/** @type {import('@capacitor/cli').CapacitorConfig} */
module.exports = {
  appId: "com.profarms.app",
  appName: "ProFarms",
  webDir: "www",
  server: {
    // The app's own pages are served at https://localhost inside the phone.
    // This origin is what the API's CORS_ORIGINS must allow.
    androidScheme: "https"
  },
  android: {
    // Development builds call http://<laptop>:4001 from an https page, which
    // Android blocks as "mixed content" unless allowed. Never in production.
    allowMixedContent: development
  },
  plugins: {
    // Use the WebView's normal fetch (with CORS), not the native HTTP bridge.
    CapacitorHttp: { enabled: false }
  }
};
