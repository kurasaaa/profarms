// db.js
// ---------------------------------------------------------------------------
// PostgreSQL access for the whole app.
//
//   * Production: a real PostgreSQL server (DATABASE_URL=postgres://...),
//     via the `pg` connection pool.
//   * Development: if DATABASE_URL is not set, an embedded PostgreSQL (PGlite)
//     stored in data/pglite -- nothing to install, same SQL as production.
//   * Tests: DATABASE_URL=memory -> embedded PostgreSQL that lives in memory.
//
// The rest of the app only uses three functions:
//
//   await db.query(sql, params)      -> { rows, rowCount }
//   await db.tx(async (q) => { ... }) run several queries atomically; use the
//                                     `q` handle inside, never `db` itself
//   await db.exec(sql)               multi-statement SQL (migrations only)
//
// Always pass values as $1, $2 ... parameters, never by building SQL strings.
// ---------------------------------------------------------------------------

const fs = require("fs");
const path = require("path");
const config = require("./config");

let impl = null;

function isPostgresUrl(url) {
  return /^postgres(ql)?:\/\//i.test(url || "");
}

function sslOption() {
  switch (config.DATABASE_SSL) {
    case "require": return { rejectUnauthorized: true };
    case "no-verify": return { rejectUnauthorized: false };
    case "disable": return false;
    default: return undefined; // let ?sslmode= in the URL decide
  }
}

// The non-secret parts of DATABASE_URL, for startup logs and error messages.
function describeUrl() {
  try {
    const { parse } = require("pg-connection-string");
    const c = parse(config.DATABASE_URL);
    return `host "${c.host}", database "${c.database}", user "${c.user}"`;
  } catch (err) {
    return `unparseable (${err.message})`;
  }
}

async function connectPostgres() {
  const { Pool } = require("pg");
  console.log(`[db] connecting to ${describeUrl()}`);
  const pool = new Pool({
    connectionString: config.DATABASE_URL,
    ssl: sslOption(),
    max: config.DATABASE_POOL_MAX,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 15000
  });
  // An idle client losing its connection must not crash the process.
  pool.on("error", (err) => console.error("[db] idle connection error:", err.message));

  const wrap = (client) => ({
    query: async (text, params) => {
      const r = await client.query(text, params);
      return { rows: r.rows, rowCount: r.rowCount };
    },
    exec: (text) => client.query(text)
  });

  return {
    kind: "postgres",
    ...wrap(pool),
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await fn(wrap(client));
        await client.query("COMMIT");
        return result;
      } catch (err) {
        try { await client.query("ROLLBACK"); } catch (_) { /* connection gone */ }
        throw err;
      } finally {
        client.release();
      }
    },
    close: () => pool.end()
  };
}

async function connectPglite() {
  const { PGlite } = require("@electric-sql/pglite");
  let pg;
  if (config.DATABASE_URL === "memory") {
    pg = new PGlite();
  } else {
    const dir = path.join(config.DATA_DIR, "pglite");
    fs.mkdirSync(dir, { recursive: true });
    pg = new PGlite(dir);
  }
  await pg.waitReady;

  const wrap = (h) => ({
    query: async (text, params) => {
      const r = await h.query(text, params);
      return { rows: r.rows, rowCount: r.affectedRows ?? r.rows.length };
    },
    exec: (text) => h.exec(text)
  });

  return {
    kind: config.DATABASE_URL === "memory" ? "embedded (memory)" : "embedded (PGlite)",
    ...wrap(pg),
    tx: (fn) => pg.transaction((t) => fn(wrap(t))),
    close: () => pg.close()
  };
}

async function connect() {
  if (impl) return impl;
  if (isPostgresUrl(config.DATABASE_URL)) {
    let pgImpl;
    try {
      pgImpl = await connectPostgres();
      await pgImpl.query("SELECT 1");
    } catch (err) {
      if (/ENOTFOUND|EAI_AGAIN/.test(err.message)) {
        throw new Error(`cannot find the database server (${describeUrl()}). Check DATABASE_URL: the part after '@' must be the full Neon host, e.g. ep-xxx.ap-southeast-1.aws.neon.tech`);
      }
      throw err;
    }
    // Names, messages and notification icons contain non-Latin characters
    // (e.g. emoji); a database created with a legacy encoding such as
    // WIN1252/LATIN1 would reject them and make order creation fail.
    const { rows: [enc] } = await pgImpl.query("SHOW server_encoding");
    if (String(enc.server_encoding).toUpperCase() !== "UTF8") {
      await pgImpl.close();
      throw new Error(`The database uses ${enc.server_encoding} encoding; ProFarms needs a UTF8 database (CREATE DATABASE ... ENCODING 'UTF8').`);
    }
    impl = pgImpl;
  } else if (!config.DATABASE_URL || config.DATABASE_URL === "memory") {
    if (config.IS_PRODUCTION) {
      throw new Error("DATABASE_URL must be a postgres:// URL in production (the embedded database is for development only).");
    }
    impl = await connectPglite();
  } else {
    // Describe what was received without ever printing a password: only the
    // first word (up to ':', '/', '@', '=', space) and the length.
    const head = config.DATABASE_URL.split(/[:/@=\s?]/)[0].slice(0, 20);
    throw new Error(`DATABASE_URL must start with postgres:// or postgresql:// (got a value starting with "${head}", ${config.DATABASE_URL.length} characters). Paste the whole connection string from Neon -> Connect, e.g. postgresql://USER:PASSWORD@HOST/DB?sslmode=require`);
  }
  return impl;
}

function ready() {
  if (!impl) throw new Error("Database not connected yet; call db.connect() first.");
  return impl;
}

// Apply every db/migrations/*.sql file that has not been applied yet, in
// filename order, each in its own transaction. An advisory lock makes two
// server instances starting at once take turns instead of racing.
async function migrate({ log = console.log } = {}) {
  const d = ready();
  const dir = path.join(__dirname, "db", "migrations");
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();

  await d.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name TEXT PRIMARY KEY,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`);

  const applied = [];
  for (const file of files) {
    const didApply = await d.tx(async (q) => {
      await q.query("SELECT pg_advisory_xact_lock(424242)");
      const { rows } = await q.query("SELECT 1 FROM schema_migrations WHERE name = $1", [file]);
      if (rows.length) return false;
      await q.exec(fs.readFileSync(path.join(dir, file), "utf-8"));
      await q.query("INSERT INTO schema_migrations (name) VALUES ($1)", [file]);
      return true;
    });
    if (didApply) {
      applied.push(file);
      log(`[db] applied migration ${file}`);
    }
  }
  return applied;
}

module.exports = {
  connect,
  migrate,
  query: (text, params) => ready().query(text, params),
  tx: (fn) => ready().tx(fn),
  exec: (text) => ready().exec(text),
  close: async () => { if (impl) { const d = impl; impl = null; await d.close(); } },
  kind: () => (impl ? impl.kind : "not connected")
};
