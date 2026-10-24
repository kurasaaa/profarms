// lib/mappers.js
// ---------------------------------------------------------------------------
// Database rows (snake_case, numeric columns as strings) -> the JSON shapes
// the API returns (camelCase, ids as strings, money as numbers). Keeping this
// in one file keeps the database layout and the app's data format independent.
// ---------------------------------------------------------------------------

const idStr = (v) => (v === null || v === undefined ? null : String(v));
const num = (v) => (v === null || v === undefined ? null : Number(v));
const iso = (v) => (v ? new Date(v).toISOString() : null);

function user(r) {
  return {
    id: idStr(r.id),
    name: r.name,
    email: r.email,
    role: r.role,
    phone: r.phone,
    address: r.address,
    createdAt: iso(r.created_at)
  };
}

// Expects the row to carry seller_name (see LISTING_SELECT).
function listing(r) {
  return {
    id: idStr(r.id),
    sellerId: idStr(r.seller_id),
    sellerName: r.seller_name,
    name: r.name,
    category: r.category,
    price: num(r.price),
    qty: num(r.qty),
    unit: r.unit,
    freshness: r.freshness,
    description: r.description,
    deliveryAvailable: r.delivery_available,
    imageUrl: r.image_url,
    active: r.active,
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at)
  };
}

function buyRequest(r) {
  return {
    id: idStr(r.id),
    buyerId: idStr(r.buyer_id),
    buyerName: r.buyer_name,
    product: r.product,
    qty: r.qty,
    budget: r.budget,
    location: r.location,
    deadline: r.deadline,
    status: r.status,
    createdAt: iso(r.created_at),
    ...(r.closed_at ? { closedAt: iso(r.closed_at) } : {})
  };
}

// Expects buyer_name, seller_name, rider_name (see ORDER_SELECT).
function order(r) {
  return {
    id: idStr(r.id),
    buyerId: idStr(r.buyer_id),
    buyerName: r.buyer_name,
    sellerId: idStr(r.seller_id),
    sellerName: r.seller_name,
    listingId: idStr(r.listing_id),
    productName: r.product_name,
    imageUrl: r.image_url,
    qty: num(r.qty),
    unit: r.unit,
    unitPrice: num(r.unit_price),
    subtotal: num(r.subtotal),
    deliveryFee: num(r.delivery_fee),
    total: num(r.total),
    riderFee: num(r.rider_fee),
    status: r.status,
    riderId: idStr(r.rider_id),
    riderName: r.rider_name ?? null,
    proofImageUrl: r.proof_image_url,
    note: r.note,
    dropoff: r.dropoff_lat != null ? { lat: r.dropoff_lat, lng: r.dropoff_lng } : null,
    riderLocation: r.rider_lat != null
      ? { lat: r.rider_lat, lng: r.rider_lng, at: iso(r.rider_location_at) }
      : null,
    timeline: Array.isArray(r.timeline) ? r.timeline : [],
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
    ...(r.delivered_at ? { deliveredAt: iso(r.delivered_at) } : {})
  };
}

function message(r) {
  return {
    id: idStr(r.id),
    threadKey: r.thread_key,
    fromUserId: idStr(r.from_user_id),
    fromName: r.from_name,
    toUserId: idStr(r.to_user_id),
    toName: r.to_name,
    orderId: idStr(r.order_id),
    text: r.text,
    read: r.read,
    createdAt: iso(r.created_at)
  };
}

function notification(r) {
  return {
    id: idStr(r.id),
    userId: idStr(r.user_id),
    icon: r.icon,
    title: r.title,
    body: r.body,
    orderId: idStr(r.order_id),
    read: r.read,
    createdAt: iso(r.created_at)
  };
}

// Shared SELECTs that join in display names. Names used to be copied onto
// every row and re-synced on rename; a JOIN makes that bookkeeping unnecessary.
const LISTING_SELECT = `
  SELECT l.*, u.name AS seller_name
  FROM listings l JOIN users u ON u.id = l.seller_id`;

const ORDER_SELECT = `
  SELECT o.*, b.name AS buyer_name, s.name AS seller_name, r.name AS rider_name
  FROM orders o
  JOIN users b ON b.id = o.buyer_id
  JOIN users s ON s.id = o.seller_id
  LEFT JOIN users r ON r.id = o.rider_id`;

const BUY_REQUEST_SELECT = `
  SELECT br.*, u.name AS buyer_name
  FROM buy_requests br JOIN users u ON u.id = br.buyer_id`;

const MESSAGE_SELECT = `
  SELECT m.*, f.name AS from_name, t.name AS to_name
  FROM messages m
  JOIN users f ON f.id = m.from_user_id
  JOIN users t ON t.id = m.to_user_id`;

module.exports = {
  user, listing, buyRequest, order, message, notification,
  LISTING_SELECT, ORDER_SELECT, BUY_REQUEST_SELECT, MESSAGE_SELECT
};
