// tools/seed.js
// ---------------------------------------------------------------------------
// Adds three demo accounts and a few products, so there is something to look
// at the first time you open the app locally.
//
//   npm run seed
//
// Safe to run twice (nothing is duplicated). Refuses to run against a
// production database unless you pass --allow-production, because the demo
// accounts share a well-known password.
// ---------------------------------------------------------------------------

const config = require("../config");
const db = require("../db");
const password = require("../lib/password");

const DEMO_PASSWORD = "profarms123";

const DEMO_USERS = [
  { name: "Ana Buyer",  email: "buyer@profarms.test",  role: "buyer"  },
  { name: "Aling Nena", email: "seller@profarms.test", role: "seller" },
  { name: "Kuya Marco", email: "rider@profarms.test",  role: "rider"  }
];

const DEMO_LISTINGS = [
  { name: "Sariwang Bangus", category: "Isda",   price: 180, qty: 40, unit: "kg",
    freshness: "Huli ngayong umaga", description: "Fresh milkfish, caught this morning and kept on ice." },
  { name: "Talong",          category: "Gulay",  price: 65,  qty: 25, unit: "kg",
    freshness: "Bagong ani ngayon",  description: "Eggplant harvested yesterday afternoon." },
  { name: "Kamatis",         category: "Gulay",  price: 55,  qty: 30, unit: "kg",
    freshness: "Bagong ani ngayon",  description: "Firm tomatoes, good for sinigang." },
  { name: "Saging na Saba",  category: "Prutas", price: 45,  qty: 60, unit: "kg",
    freshness: "2 araw na ani",      description: "Cooking bananas, still slightly green." }
];

async function seed() {
  if (config.IS_PRODUCTION && !process.argv.includes("--allow-production")) {
    console.error("Refusing to add demo accounts to a production database (use --allow-production to override).");
    process.exit(1);
  }
  await db.connect();
  await db.migrate();

  const hash = await password.hash(DEMO_PASSWORD);
  let users = 0;
  let listings = 0;
  for (const u of DEMO_USERS) {
    const { rowCount } = await db.query(
      `INSERT INTO users (name, email, password_hash, role) VALUES ($1, $2, $3, $4)
       ON CONFLICT (email) DO NOTHING`,
      [u.name, u.email, hash, u.role]
    );
    users += rowCount;
  }

  const { rows: [seller] } = await db.query("SELECT id FROM users WHERE email = $1", ["seller@profarms.test"]);
  if (seller) {
    for (const l of DEMO_LISTINGS) {
      const { rows } = await db.query("SELECT 1 FROM listings WHERE seller_id = $1 AND name = $2", [seller.id, l.name]);
      if (rows.length) continue;
      await db.query(
        `INSERT INTO listings (seller_id, name, category, price, qty, unit, freshness, description)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [seller.id, l.name, l.category, l.price, l.qty, l.unit, l.freshness, l.description]
      );
      listings += 1;
    }
  }

  console.log("\nDemo data ready. Log in with any of these (password for all three: %s):\n", DEMO_PASSWORD);
  DEMO_USERS.forEach((u) => console.log(`    ${u.role.padEnd(7)}  ${u.email}`));
  console.log(`\n  Added this run: ${users} account(s), ${listings} listing(s).\n`);
  await db.close();
}

seed().catch(async (err) => {
  console.error("Seeding failed:", err.message);
  await db.close();
  process.exit(1);
});
