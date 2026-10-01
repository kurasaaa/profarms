// routes/buyRequests.js
// ---------------------------------------------------------------------------
// A buy request is the reverse of a listing: a buyer posts "I need 30kg of
// bangus by Friday" and sellers can see it and message the buyer.
//
//   buyers  : post, see, close and delete their OWN requests
//   sellers : see open requests from all buyers
// ---------------------------------------------------------------------------

const express = require("express");
const db = require("../db");
const map = require("../lib/mappers");
const { requireAuth, requireRole } = require("../lib/auth");
const { ah } = require("../lib/http");
const { str, id: parseId } = require("../lib/validate");

const router = express.Router();

// POST /api/buy-requests
// body: { product, qty, budget, location, deadline }
router.post("/", requireRole("buyer"), ah(async (req, res) => {
  const product = str(req.body.product, 120);
  if (!product) return res.status(400).json({ error: "product is required" });

  const { rows: [inserted] } = await db.query(
    `INSERT INTO buy_requests (buyer_id, product, qty, budget, location, deadline)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [
      req.user.id,
      product,
      // Free text on purpose: "around 30kg" or "P5,000 max".
      str(req.body.qty, 60),
      str(req.body.budget, 60),
      str(req.body.location, 120),
      str(req.body.deadline, 60)
    ]
  );
  const { rows: [row] } = await db.query(`${map.BUY_REQUEST_SELECT} WHERE br.id = $1`, [inserted.id]);
  res.status(201).json({ request: map.buyRequest(row) });
}));

// GET /api/buy-requests
//   buyer : their own requests (open and closed); ?buyerId= must be their id
//   seller: open requests from everyone; ?includeClosed=1 adds closed ones
router.get("/", requireAuth, ah(async (req, res) => {
  const me = req.user;
  if (req.query.buyerId !== undefined && String(req.query.buyerId) !== me.id) {
    return res.status(403).json({ error: "You can only list your own requests" });
  }

  let rows;
  if (me.role === "buyer") {
    ({ rows } = await db.query(
      `${map.BUY_REQUEST_SELECT} WHERE br.buyer_id = $1 ORDER BY br.created_at DESC, br.id DESC LIMIT 200`,
      [me.id]
    ));
  } else if (me.role === "seller") {
    const includeClosed = req.query.includeClosed === "1";
    ({ rows } = await db.query(
      `${map.BUY_REQUEST_SELECT} ${includeClosed ? "" : "WHERE br.status = 'open'"}
       ORDER BY br.created_at DESC, br.id DESC LIMIT 200`
    ));
  } else {
    return res.status(403).json({ error: "Only buyer or seller accounts can see buy requests." });
  }
  res.json({ requests: rows.map(map.buyRequest) });
}));

async function ownedRequest(req, res) {
  const id = parseId(req.params.id);
  const { rows: [row] } = id ? await db.query("SELECT id, buyer_id FROM buy_requests WHERE id = $1", [id]) : { rows: [] };
  if (!row) { res.status(404).json({ error: "Buy request not found" }); return null; }
  if (String(row.buyer_id) !== req.user.id) {
    res.status(403).json({ error: "That request belongs to a different buyer" });
    return null;
  }
  return id;
}

// PATCH /api/buy-requests/:id/close
router.patch("/:id/close", requireRole("buyer"), ah(async (req, res) => {
  const id = await ownedRequest(req, res);
  if (!id) return;
  await db.query("UPDATE buy_requests SET status = 'closed', closed_at = now() WHERE id = $1", [id]);
  const { rows: [row] } = await db.query(`${map.BUY_REQUEST_SELECT} WHERE br.id = $1`, [id]);
  res.json({ request: map.buyRequest(row) });
}));

// DELETE /api/buy-requests/:id
router.delete("/:id", requireRole("buyer"), ah(async (req, res) => {
  const id = await ownedRequest(req, res);
  if (!id) return;
  await db.query("DELETE FROM buy_requests WHERE id = $1", [id]);
  res.json({ deleted: true });
}));

module.exports = router;
