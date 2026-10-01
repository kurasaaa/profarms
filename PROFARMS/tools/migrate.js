// tools/migrate.js
// ---------------------------------------------------------------------------
//   npm run migrate
//
// Applies any pending db/migrations/*.sql to the database in DATABASE_URL.
// The server also does this automatically on startup; this script exists so
// migrations can be run (and checked) on their own, e.g. before a deploy.
// ---------------------------------------------------------------------------

const db = require("../db");

(async () => {
  try {
    await db.connect();
    console.log(`Database: ${db.kind()}`);
    const applied = await db.migrate();
    console.log(applied.length ? `Applied ${applied.length} migration(s).` : "Schema is up to date.");
    await db.close();
  } catch (err) {
    console.error("Migration failed:", err.message);
    await db.close();
    process.exit(1);
  }
})();
