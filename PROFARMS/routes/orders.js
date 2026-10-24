// routes/orders.js
// ---------------------------------------------------------------------------
// This is where buyer, seller and rider meet: all three work on the SAME
// order row, pushing it through different stages.
//
//   pending -> accepted -> ready_for_pickup -> out_for_delivery -> delivered
//     (seller)   (seller)      (rider grabs)         (rider)
//   pending -> declined   (seller says no; stock goes back)
//   pending/accepted -> cancelled  (buyer changes their mind; stock goes back)
//
// Who may do what is decided from the login token (req.user), never from an
// id in the request. Every change runs in a database transaction that locks
// the rows it touches (SELECT ... FOR UPDATE), so two buyers cannot both buy
// the last kilo and two riders cannot both grab one order, even when their
// requests arrive at the same instant on a multi-connection database.
// ---------------------------------------------------------------------------

const express = require("express");
const db = require("../db");
const map = require("../lib/mappers");
const notify = require("../lib/notify");
const { requireAuth, requireRole } = require("../lib/auth");
const { uploadProofImage, saveImage, discardImage } = require("../middleware/upload");
const { ah } = require("../lib/http");
const { str, positiveInt, money, latLng, id: parseId } = require("../lib/validate");
const {
  DELIVERY_FEE,
  RIDER_FEE,
  ORDER_TRANSITIONS,
  ORDER_STATUS_LABELS,
  APP_TIMEZONE
} = require("../config");

const router = express.Router();

function timelineEntry(status, note = "") {
  return JSON.stringify([{ status, note, at: new Date().toISOString() }]);
}

// Returns an error string when the move is not allowed, or null when it is.
function checkTransition(order, nextStatus) {
  const allowed = ORDER_TRANSITIONS[order.status] || [];
  if (allowed.includes(nextStatus)) return null;
  const from = ORDER_STATUS_LABELS[order.status] || order.status;
  return `This order is "${from}" and cannot move to "${nextStatus}"`;
}

async function loadOrder(q, id) {
  const { rows: [row] } = await q.query(`${map.ORDER_SELECT} WHERE o.id = $1`, [id]);
  return row ? map.order(row) : null;
}

async function lockOrder(q, id) {
  const { rows: [row] } = await q.query("SELECT * FROM orders WHERE id = $1 FOR UPDATE", [id]);
  return row || null;
}

async function setStatus(q, id, status, note = "", extraSql = "") {
  await q.query(
    `UPDATE orders SET status = $2, updated_at = now(), timeline = timeline || $3::jsonb ${extraSql}
     WHERE id = $1`,
    [id, status, timelineEntry(status, note)]
  );
}

// Give a listing its stock back (declined / cancelled orders).
async function restock(q, order) {
  if (order.listing_id) {
    await q.query("UPDATE listings SET qty = qty + $2, updated_at = now() WHERE id = $1", [order.listing_id, order.qty]);
  }
}

const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{8,80}$/;

// ---------------------------------------------------------------------------
// BUYER: place an order
// ---------------------------------------------------------------------------
// POST /api/orders
// body: { listingId, qty, note?, idempotencyKey?, dropoffLat?, dropoffLng? }
//
// dropoffLat/Lng: the buyer's GPS position at checkout, used for the rider's
// map and the buyer's ETA. Optional; the typed address in `note` is required
// by the app either way.
//
// idempotencyKey: a random string the app generates once per cart line. If
// the phone loses signal after the server saved the order, the retry sends
// the same key and gets the existing order back instead of a duplicate.
router.post("/", requireRole("buyer"), ah(async (req, res) => {
  const buyer = req.user;
  const listingId = parseId(req.body.listingId);
  const qty = positiveInt(req.body.qty);
  const idempotencyKey = str(req.body.idempotencyKey || req.get("idempotency-key"), 80) || null;

  if (!listingId) return res.status(400).json({ error: "listingId is required" });
  if (qty === null || qty > 100000) return res.status(400).json({ error: "qty must be a whole number of 1 or more" });
  if (idempotencyKey && !IDEMPOTENCY_KEY.test(idempotencyKey)) {
    return res.status(400).json({ error: "idempotencyKey must be 8-80 letters, digits, - or _" });
  }
  const dropoff = latLng(req.body.dropoffLat, req.body.dropoffLng);
  if (!dropoff && (req.body.dropoffLat != null || req.body.dropoffLng != null)) {
    return res.status(400).json({ error: "dropoffLat/dropoffLng must be a valid GPS position" });
  }

  const findExisting = async (q) => {
    if (!idempotencyKey) return null;
    const { rows: [row] } = await q.query(
      "SELECT id FROM orders WHERE buyer_id = $1 AND idempotency_key = $2",
      [buyer.id, idempotencyKey]
    );
    return row ? loadOrder(q, row.id) : null;
  };

  let result;
  try {
    result = await db.tx(async (q) => {
      const existing = await findExisting(q);
      if (existing) return { order: existing, replayed: true };

      const { rows: [listing] } = await q.query("SELECT * FROM listings WHERE id = $1 FOR UPDATE", [listingId]);
      if (!listing) return { status: 404, error: "Listing not found" };
      if (!listing.active) return { status: 410, error: "That listing is no longer available" };
      const stock = Number(listing.qty);
      if (stock < qty) {
        return { status: 409, error: stock > 0 ? `Only ${stock} left in stock` : "That product is sold out" };
      }

      const unitPrice = Number(listing.price);
      const subtotal = money(qty * unitPrice);

      // Reserve the stock now; it is given back if the order is declined/cancelled.
      await q.query("UPDATE listings SET qty = qty - $2, updated_at = now() WHERE id = $1", [listingId, qty]);

      const { rows: [created] } = await q.query(
        `INSERT INTO orders (buyer_id, seller_id, listing_id, product_name, image_url, qty, unit, unit_price,
                             subtotal, delivery_fee, total, rider_fee, status, note, timeline, idempotency_key,
                             dropoff_lat, dropoff_lng)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'pending', $13, $14::jsonb, $15, $16, $17)
         RETURNING id`,
        [
          buyer.id, listing.seller_id, listingId, listing.name, listing.image_url, qty, listing.unit, unitPrice,
          subtotal, DELIVERY_FEE, money(subtotal + DELIVERY_FEE), RIDER_FEE,
          str(req.body.note, 300), timelineEntry("pending", "Buyer placed the order"), idempotencyKey,
          dropoff ? dropoff.lat : null, dropoff ? dropoff.lng : null
        ]
      );

      await notify.push(q, {
        userId: listing.seller_id,
        icon: "receipt",
        title: "New order received",
        body: `${buyer.name} ordered ${qty}${listing.unit} ${listing.name}`,
        orderId: created.id
      });

      return { order: await loadOrder(q, created.id) };
    });
  } catch (err) {
    // Two identical retries raced each other; the other one won.
    if (err.code === "23505" && idempotencyKey) {
      const existing = await findExisting(db);
      if (existing) return res.status(200).json({ order: existing, replayed: true });
    }
    throw err;
  }

  if (result.error) return res.status(result.status).json({ error: result.error });
  res.status(result.replayed ? 200 : 201).json(result.replayed ? { order: result.order, replayed: true } : { order: result.order });
}));

// ---------------------------------------------------------------------------
// SHARED: list and inspect orders
// ---------------------------------------------------------------------------
// GET /api/orders[?status=..]
//
// Always limited to the caller's own orders: a buyer sees what they bought, a
// seller what they sold, a rider what they delivered. The old ?buyerId= /
// ?sellerId= / ?riderId= filters are still accepted, but only with your own id.
router.get("/", requireAuth, ah(async (req, res) => {
  const me = req.user;
  for (const key of ["buyerId", "sellerId", "riderId"]) {
    if (req.query[key] !== undefined && String(req.query[key]) !== me.id) {
      return res.status(403).json({ error: "You can only list your own orders" });
    }
  }
  const column = { buyer: "o.buyer_id", seller: "o.seller_id", rider: "o.rider_id" }[me.role];
  const params = [me.id];
  let sql = `${map.ORDER_SELECT} WHERE ${column} = $1`;
  if (req.query.status !== undefined) {
    const status = String(req.query.status);
    if (!(status in ORDER_TRANSITIONS)) return res.status(400).json({ error: "Unknown status" });
    params.push(status);
    sql += " AND o.status = $2";
  }
  const { rows } = await db.query(`${sql} ORDER BY o.created_at DESC, o.id DESC LIMIT 500`, params);
  res.json({ orders: rows.map(map.order) });
}));

// GET /api/orders/available -> ready orders no rider has grabbed yet.
// MUST stay above "/:id" or Express reads "available" as an order id.
router.get("/available", requireRole("rider"), ah(async (req, res) => {
  const { rows } = await db.query(
    `${map.ORDER_SELECT} WHERE o.status = 'ready_for_pickup' AND o.rider_id IS NULL
     ORDER BY o.created_at DESC, o.id DESC LIMIT 200`
  );
  res.json({ orders: rows.map(map.order) });
}));

// GET /api/orders/:id -> only for the buyer, the seller, the assigned rider,
// or any rider while the order is waiting to be grabbed.
router.get("/:id", requireAuth, ah(async (req, res) => {
  const id = parseId(req.params.id);
  const order = id ? await loadOrder(db, id) : null;
  const me = req.user;
  const visible = order && (
    order.buyerId === me.id || order.sellerId === me.id || order.riderId === me.id ||
    (me.role === "rider" && order.status === "ready_for_pickup" && !order.riderId)
  );
  if (!visible) return res.status(404).json({ error: "Order not found" });
  res.json({ order });
}));

// ---------------------------------------------------------------------------
// One helper behind accept / decline / ready, since they differ only in the
// target status, the buyer notification, and whether stock comes back.
// ---------------------------------------------------------------------------
function sellerStatusRoute({ nextStatus, notifyBuyer, restockOnMove }) {
  return ah(async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return res.status(404).json({ error: "Order not found" });

    const result = await db.tx(async (q) => {
      const order = await lockOrder(q, id);
      if (!order) return { status: 404, error: "Order not found" };
      if (String(order.seller_id) !== req.user.id) return { status: 403, error: "That order belongs to someone else" };
      const problem = checkTransition(order, nextStatus);
      if (problem) return { status: 409, error: problem };

      await setStatus(q, id, nextStatus);
      if (restockOnMove) await restock(q, order);
      await notify.push(q, {
        userId: order.buyer_id,
        icon: notifyBuyer.icon,
        title: notifyBuyer.title,
        body: `${order.product_name} - order #${order.id}`,
        orderId: order.id
      });
      return { order: await loadOrder(q, id) };
    });

    if (result.error) return res.status(result.status).json({ error: result.error });
    res.json({ order: result.order });
  });
}

// ---------------------------------------------------------------------------
// SELLER actions
// ---------------------------------------------------------------------------
router.patch("/:id/accept", requireRole("seller"), sellerStatusRoute({
  nextStatus: "accepted",
  notifyBuyer: { icon: "check", title: "Seller accepted your order" }
}));

router.patch("/:id/decline", requireRole("seller"), sellerStatusRoute({
  nextStatus: "declined",
  notifyBuyer: { icon: "x", title: "Seller declined your order" },
  restockOnMove: true
}));

router.patch("/:id/ready", requireRole("seller"), sellerStatusRoute({
  nextStatus: "ready_for_pickup",
  notifyBuyer: { icon: "box", title: "Your order is packed and waiting for a rider" }
}));

// ---------------------------------------------------------------------------
// BUYER action
// ---------------------------------------------------------------------------
router.patch("/:id/cancel", requireRole("buyer"), ah(async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(404).json({ error: "Order not found" });

  const result = await db.tx(async (q) => {
    const order = await lockOrder(q, id);
    if (!order) return { status: 404, error: "Order not found" };
    if (String(order.buyer_id) !== req.user.id) return { status: 403, error: "That order belongs to a different buyer" };
    const problem = checkTransition(order, "cancelled");
    if (problem) return { status: 409, error: problem };

    await setStatus(q, id, "cancelled", "Cancelled by the buyer");
    await restock(q, order);
    await notify.push(q, {
      userId: order.seller_id,
      icon: "x",
      title: "Buyer cancelled an order",
      body: `${order.product_name} - order #${order.id}`,
      orderId: order.id
    });
    return { order: await loadOrder(q, id) };
  });

  if (result.error) return res.status(result.status).json({ error: result.error });
  res.json({ order: result.order });
}));

// ---------------------------------------------------------------------------
// RIDER actions
// ---------------------------------------------------------------------------
router.patch("/:id/grab", requireRole("rider"), ah(async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(404).json({ error: "Order not found" });
  const rider = req.user;

  const result = await db.tx(async (q) => {
    const order = await lockOrder(q, id);
    if (!order) return { status: 404, error: "Order not found" };
    // Checked before the transition so a second rider gets the clearer
    // "someone already took it" message.
    if (order.rider_id) return { status: 409, error: "Another rider already grabbed this order" };
    const problem = checkTransition(order, "out_for_delivery");
    if (problem) return { status: 409, error: problem };

    await q.query("UPDATE orders SET rider_id = $2 WHERE id = $1", [id, rider.id]);
    await setStatus(q, id, "out_for_delivery", `Picked up by ${rider.name}`);

    await notify.push(q, {
      userId: order.buyer_id,
      icon: "bike",
      title: "A rider is on the way",
      body: `${rider.name} is delivering order #${order.id}`,
      orderId: order.id
    });
    await notify.push(q, {
      userId: order.seller_id,
      icon: "bike",
      title: "Rider picked up an order",
      body: `${rider.name} took order #${order.id}`,
      orderId: order.id
    });
    return { order: await loadOrder(q, id) };
  });

  if (result.error) return res.status(result.status).json({ error: result.error });
  res.json({ order: result.order });
}));

// PATCH /api/orders/:id/location   body: { lat, lng }
// The assigned rider's phone reports its GPS position (~every 10 s while the
// app is open). Only the latest point is stored; the buyer's tracking screen
// polls the order and draws it. One guarded UPDATE, so no lock is needed: a
// position for an order that is not this rider's active delivery changes nothing.
router.patch("/:id/location", requireRole("rider"), ah(async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(404).json({ error: "Order not found" });
  const point = latLng(req.body.lat, req.body.lng);
  if (!point) return res.status(400).json({ error: "lat and lng must be a valid GPS position" });

  const { rowCount } = await db.query(
    `UPDATE orders SET rider_lat = $3, rider_lng = $4, rider_location_at = now()
     WHERE id = $1 AND rider_id = $2 AND status = 'out_for_delivery'`,
    [id, req.user.id, point.lat, point.lng]
  );
  if (!rowCount) return res.status(409).json({ error: "This is not your active delivery" });
  res.json({ ok: true });
}));

// PATCH /api/orders/:id/deliver  (multipart/form-data)   file: proof (optional)
router.patch("/:id/deliver", requireRole("rider"), uploadProofImage, ah(async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(404).json({ error: "Order not found" });

  const check = (order) => {
    if (!order) return { status: 404, error: "Order not found" };
    if (String(order.rider_id) !== req.user.id) return { status: 403, error: "This order was grabbed by a different rider" };
    const problem = checkTransition(order, "delivered");
    return problem ? { status: 409, error: problem } : null;
  };

  // Check before storing the photo, so rejected requests never upload files.
  const { rows: [pre] } = await db.query("SELECT * FROM orders WHERE id = $1", [id]);
  const early = check(pre);
  if (early) return res.status(early.status).json({ error: early.error });

  const proofUrl = req.file ? await saveImage(req.file, "proof") : null;
  let result;
  try {
    result = await db.tx(async (q) => {
      const order = await lockOrder(q, id);
      const problem = check(order);
      if (problem) return problem;

      if (proofUrl) await q.query("UPDATE orders SET proof_image_url = $2 WHERE id = $1", [id, proofUrl]);
      // The rider's position is only shared during the trip; erase it on arrival.
      await setStatus(q, id, "delivered", proofUrl ? "Proof photo uploaded" : "",
        ", delivered_at = now(), rider_lat = NULL, rider_lng = NULL, rider_location_at = NULL");

      await notify.push(q, {
        userId: order.buyer_id,
        icon: "check",
        title: "Order delivered",
        body: `${order.product_name} has arrived`,
        orderId: order.id
      });
      const { rows: [buyer] } = await q.query("SELECT name FROM users WHERE id = $1", [order.buyer_id]);
      await notify.push(q, {
        userId: order.seller_id,
        icon: "check",
        title: "Order delivered",
        body: `Order #${order.id} reached ${buyer ? buyer.name : "the buyer"}`,
        orderId: order.id
      });
      return { order: await loadOrder(q, id) };
    });
  } catch (err) {
    if (proofUrl) await discardImage(proofUrl);
    throw err;
  }

  if (result.error) {
    if (proofUrl) await discardImage(proofUrl);
    return res.status(result.status).json({ error: result.error });
  }
  res.json({ order: result.order });
}));

// ---------------------------------------------------------------------------
// STATS -- your own numbers only.
// ---------------------------------------------------------------------------
// GET /api/orders/stats/seller/:sellerId
router.get("/stats/seller/:sellerId", requireRole("seller"), ah(async (req, res) => {
  if (req.params.sellerId !== req.user.id) return res.status(403).json({ error: "You can only see your own stats" });
  const { rows } = await db.query(
    "SELECT status, product_name, unit, qty, subtotal, total, created_at, updated_at FROM orders WHERE seller_id = $1",
    [req.user.id]
  );
  const delivered = rows.filter((o) => o.status === "delivered");
  const goods = (o) => Number(o.subtotal ?? o.total ?? 0);

  const byProduct = {};
  delivered.forEach((o) => {
    const key = o.product_name || "Unknown product";
    if (!byProduct[key]) byProduct[key] = { name: key, qty: 0, revenue: 0, unit: o.unit || "" };
    byProduct[key].qty += Number(o.qty || 0);
    // Revenue is the goods only. The delivery fee is not the seller's money.
    byProduct[key].revenue = money(byProduct[key].revenue + goods(o));
  });

  res.json({
    totalOrders: rows.length,
    pendingOrders: rows.filter((o) => o.status === "pending").length,
    deliveredOrders: delivered.length,
    revenue: money(delivered.reduce((sum, o) => sum + goods(o), 0)),
    daily: dailyBuckets(delivered, goods),
    bestSellers: Object.values(byProduct).sort((a, b) => b.revenue - a.revenue).slice(0, 5)
  });
}));

// GET /api/orders/stats/rider/:riderId
router.get("/stats/rider/:riderId", requireRole("rider"), ah(async (req, res) => {
  if (req.params.riderId !== req.user.id) return res.status(403).json({ error: "You can only see your own stats" });
  const { rows } = await db.query(
    `SELECT o.id, o.status, o.product_name, o.qty, o.unit, o.rider_fee, o.created_at, o.updated_at, b.name AS buyer_name
     FROM orders o JOIN users b ON b.id = o.buyer_id WHERE o.rider_id = $1`,
    [req.user.id]
  );
  const delivered = rows.filter((o) => o.status === "delivered");
  // Earnings come from the riderFee stored on each order, so changing
  // RIDER_FEE later does not rewrite what past deliveries paid.
  const fee = (o) => Number(o.rider_fee ?? RIDER_FEE);

  res.json({
    completedTrips: delivered.length,
    inProgress: rows.filter((o) => o.status === "out_for_delivery").length,
    earnings: money(delivered.reduce((sum, o) => sum + fee(o), 0)),
    daily: dailyBuckets(delivered, fee),
    recent: [...delivered]
      .sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at))
      .slice(0, 10)
      .map((o) => ({
        id: String(o.id),
        productName: o.product_name,
        buyerName: o.buyer_name,
        qty: Number(o.qty),
        unit: o.unit,
        amount: fee(o),
        at: new Date(o.updated_at).toISOString()
      }))
  });
}));

// Sum `valueOf(order)` per calendar day for the last 7 days, oldest first.
// Days are counted in APP_TIMEZONE (default Asia/Manila), not the server's own
// clock -- cloud servers run in UTC, which would put a 7am Cebu sale into the
// previous day.
const dayFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: APP_TIMEZONE, year: "numeric", month: "2-digit", day: "2-digit"
});
function dailyBuckets(orders, valueOf) {
  const today = dayFormat.format(new Date());
  const noonUtc = new Date(`${today}T12:00:00Z`).getTime();
  const buckets = {};
  for (let i = 6; i >= 0; i--) {
    buckets[new Date(noonUtc - i * 86400000).toISOString().slice(0, 10)] = 0;
  }
  orders.forEach((o) => {
    const key = dayFormat.format(new Date(o.updated_at || o.created_at));
    if (key in buckets) buckets[key] = money(buckets[key] + valueOf(o));
  });
  return buckets;
}

module.exports = router;
