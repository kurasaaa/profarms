// runtime-config.js -- where this copy of the app finds the API.
//
// This file is the WEB version, served by the ProFarms server itself, so the
// API is on the same origin ("" = the address the page was loaded from).
//
// The Android app does not use this file: mobile/scripts/build-web.js writes
// its own runtime-config.js into mobile/www with the API URL for the chosen
// build (emulator, LAN testing, or production HTTPS).
window.PROFARMS_CONFIG = {
  apiOrigin: "",
  env: "web",
  allowServerOverride: false
};
