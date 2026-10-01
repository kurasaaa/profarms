// server.js
// ---------------------------------------------------------------------------
// Entry point:  npm start   (production: the host runs this same command)
//
// Serves the JSON API under /api, uploaded photos under /uploads, and (unless
// SERVE_WEB=false) the web version of the frontend from public/.
//
// All configuration comes from environment variables -- see .env.example.
// ---------------------------------------------------------------------------

const os = require("os");
const config = require("./config");
const db = require("./db");
const storage = require("./lib/storage");
const { start } = require("./app");

// On a laptop, list the addresses a phone on the same Wi-Fi can use.
function lanAddresses() {
  const found = [];
  for (const nets of Object.values(os.networkInterfaces())) {
    for (const net of nets || []) {
      if (net.family === "IPv4" && !net.internal) found.push(net.address);
    }
  }
  return found;
}

async function main() {
  const running = await start();

  console.log(`ProFarms API listening on ${config.HOST}:${running.port} (${config.NODE_ENV})`);
  console.log(`  database : ${db.kind()}`);
  console.log(`  uploads  : ${storage.get().describe()}`);
  if (!config.IS_PRODUCTION) {
    console.log(`  this computer : http://localhost:${running.port}`);
    lanAddresses().forEach((ip) => console.log(`  same Wi-Fi    : http://${ip}:${running.port}`));
  }

  // Hosts send SIGTERM before replacing the process (deploys, restarts).
  // Finish in-flight requests and close database connections cleanly.
  let stopping = false;
  const shutdown = (signal) => {
    if (stopping) return;
    stopping = true;
    console.log(`${signal} received, shutting down...`);
    const force = setTimeout(() => process.exit(1), 10000);
    force.unref();
    running.close().then(() => process.exit(0), () => process.exit(1));
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

main().catch((err) => {
  console.error("[startup] ProFarms could not start:", err.message);
  process.exit(1);
});
