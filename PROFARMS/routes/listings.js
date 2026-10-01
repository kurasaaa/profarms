// routes/listings.js
// ---------------------------------------------------------------------------
// A "listing" is one product a seller has put up for sale.
//
// Anyone (including guests) can browse. Only seller accounts can create
// listings, and a seller can only edit or delete their OWN listings -- the
// seller is taken from the login token, never from the request body.
//
// Deleting is "soft": the row is marked inactive rather than erased, so old
// orders that point at it still know what was bought.
// ---------------------------------------------------------------------------

const express = require("express");
const db = require("../db");
const map = require("../lib/mappers");
const { optionalAuth, requireRole } = require("../lib/auth");
const { uploadListingImage, saveImage, discardImage } = require("../middleware/upload");
const { ah } = require("../lib/http");
const { str, nonNegativeNumber, money, bool, id: parseId, likeContains } = require("../lib/validate");

const router = express.Router();

// POST /api/listings          (multipart/form-data when sending a photo)
// fields: name, category, price, qty, unit, freshness, description,
//         deliveryAvailable      file: image (optional)
router.post("/", requireRole("seller"), uploadListingImage, ah(async (req, res) => {
  const name = str(req.body.name, 120);
  const price = nonNegativeNumber(req.body.price);
  const qty = nonNegativeNumber(req.body.qty) ?? 0;

  if (!name) return res.status(400).json({ error: "name is required" });
  if (price === null) return res.status(400).json({ error: "price must be a number, 0 or higher" });
  if (price > 9999999999 || qty > 999999999) return res.status(400).json({ error: "price or quantity is too large" });

  const imageUrl = req.file ? await saveImage(req.file, "listing") : null;
  try {
    const { rows: [inserted] } = await db.query(
      `INSERT INTO listings (seller_id, name, category, price, qty, unit, freshness, description, delivery_available, image_url)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
      [
        req.user.id,
        name,
        str(req.body.category, 60) || "Uncategorized",
        money(price),
        qty,
        str(req.body.unit, 12) || "kg",
        str(req.body.freshness, 60) || "Bagong ani ngayon",
        str(req.body.description, 1000),
        bool(req.body.deliveryAvailable, true),
        imageUrl
      ]
    );
    const { rows: [row] } = await db.query(`${map.LISTING_SELECT} WHERE l.id = $1`, [inserted.id]);
    res.status(201).json({ listing: map.listing(row) });
  } catch (err) {
    if (imageUrl) await discardImage(imageUrl);
    throw err;
  }
}));

// GET /api/listings
//   ?sellerId=..        one seller's listings (includes sold-out ones)
//   ?q=bangus           text search on name / description / category / seller
//   ?category=Isda      exact category match (case-insensitive)
//   ?includeInactive=1  include deleted listings -- only for the seller's own
//   ?includeSoldOut=1   include listings whose qty has reached 0
router.get("/", optionalAuth, ah(async (req, res) => {
  const { q, category, includeInactive, includeSoldOut } = req.query;
  const where = [];
  const params = [];
  const add = (sqlWithPlaceholder, value) => {
    params.push(value);
    where.push(sqlWithPlaceholder.replace("?", () => `$${params.length}`));
  };

  let sellerId = null;
  if (req.query.sellerId !== undefined) {
    sellerId = parseId(req.query.sellerId);
    if (!sellerId) return res.json({ listings: [] });
    add("l.seller_id = ?", sellerId);
  }
  const isOwner = sellerId && req.user && req.user.id === sellerId;
  if (!(bool(includeInactive) && isOwner)) where.push("l.active = true");
  if (!bool(includeSoldOut) && !sellerId) where.push("l.qty > 0");
  if (category) add("lower(l.category) = lower(?)", str(category, 60));
  if (q) {
    params.push(likeContains(str(q, 100)));
    const p = `$${params.length}`;
    where.push(`(l.name ILIKE ${p} OR l.description ILIKE ${p} OR l.category ILIKE ${p} OR u.name ILIKE ${p})`);
  }

  const { rows } = await db.query(
    `${map.LISTING_SELECT} ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
     ORDER BY l.created_at DESC, l.id DESC LIMIT 200`,
    params
  );
  res.json({ listings: rows.map(map.listing) });
}));

// GET /api/listings/categories -> distinct category names, for filter chips.
// Declared BEFORE "/:id" so "categories" is not read as an id.
router.get("/categories", ah(async (req, res) => {
  const { rows } = await db.query("SELECT DISTINCT category FROM listings WHERE active = true ORDER BY category");
  res.json({ categories: rows.map((r) => r.category) });
}));

// GET /api/listings/:id
router.get("/:id", ah(async (req, res) => {
  const id = parseId(req.params.id);
  const { rows: [row] } = id ? await db.query(`${map.LISTING_SELECT} WHERE l.id = $1`, [id]) : { rows: [] };
  if (!row) return res.status(404).json({ error: "Listing not found" });
  res.json({ listing: map.listing(row) });
}));

// Loads a listing and checks the logged-in seller owns it.
async function ownedListing(req, res) {
  const id = parseId(req.params.id);
  const { rows: [row] } = id ? await db.query("SELECT id, seller_id FROM listings WHERE id = $1", [id]) : { rows: [] };
  if (!row) { res.status(404).json({ error: "Listing not found" }); return null; }
  if (String(row.seller_id) !== req.user.id) {
    res.status(403).json({ error: "That listing belongs to a different seller" });
    return null;
  }
  return id;
}

// PATCH /api/listings/:id     (multipart/form-data when replacing the photo)
router.patch("/:id", requireRole("seller"), uploadListingImage, ah(async (req, res) => {
  const id = await ownedListing(req, res);
  if (!id) return;

  const sets = [];
  const params = [id];
  const set = (column, value) => { params.push(value); sets.push(`${column} = $${params.length}`); };

  if (req.body.name !== undefined) {
    const name = str(req.body.name, 120);
    if (!name) return res.status(400).json({ error: "name cannot be empty" });
    set("name", name);
  }
  if (req.body.price !== undefined) {
    const price = nonNegativeNumber(req.body.price);
    if (price === null || price > 9999999999) return res.status(400).json({ error: "price must be a number, 0 or higher" });
    set("price", money(price));
  }
  if (req.body.qty !== undefined) {
    const qty = nonNegativeNumber(req.body.qty);
    if (qty === null || qty > 999999999) return res.status(400).json({ error: "qty must be a number, 0 or higher" });
    set("qty", qty);
  }
  if (req.body.category !== undefined) set("category", str(req.body.category, 60) || "Uncategorized");
  if (req.body.unit !== undefined) set("unit", str(req.body.unit, 12) || "kg");
  if (req.body.freshness !== undefined) set("freshness", str(req.body.freshness, 60));
  if (req.body.description !== undefined) set("description", str(req.body.description, 1000));
  if (req.body.deliveryAvailable !== undefined) set("delivery_available", bool(req.body.deliveryAvailable, true));

  // The old photo is kept: past orders still show the picture they were placed with.
  const imageUrl = req.file ? await saveImage(req.file, "listing") : null;
  if (imageUrl) set("image_url", imageUrl);

  try {
    sets.push("updated_at = now()");
    await db.query(`UPDATE listings SET ${sets.join(", ")} WHERE id = $1`, params);
  } catch (err) {
    if (imageUrl) await discardImage(imageUrl);
    throw err;
  }
  const { rows: [row] } = await db.query(`${map.LISTING_SELECT} WHERE l.id = $1`, [id]);
  res.json({ listing: map.listing(row) });
}));

// DELETE /api/listings/:id   (soft delete)
router.delete("/:id", requireRole("seller"), ah(async (req, res) => {
  const id = await ownedListing(req, res);
  if (!id) return;
  await db.query("UPDATE listings SET active = false, updated_at = now() WHERE id = $1", [id]);
  const { rows: [row] } = await db.query(`${map.LISTING_SELECT} WHERE l.id = $1`, [id]);
  res.json({ listing: map.listing(row), deleted: true });
}));

module.exports = router;
