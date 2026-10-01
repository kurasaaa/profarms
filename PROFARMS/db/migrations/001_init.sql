-- 001_init.sql
-- Initial PostgreSQL schema. Mirrors the collections of the original
-- data/db.json one-to-one (see DATABASE.md for the mapping).
--
-- One shared id sequence, exactly like the old global _nextId counter, so an
-- order id can never equal a user id and ids imported from db.json keep their
-- values.

CREATE SEQUENCE IF NOT EXISTS profarms_id_seq;

CREATE TABLE users (
  id            BIGINT PRIMARY KEY DEFAULT nextval('profarms_id_seq'),
  name          TEXT        NOT NULL,
  email         TEXT        NOT NULL UNIQUE,          -- stored lower-cased
  password_hash TEXT        NOT NULL,
  role          TEXT        NOT NULL CHECK (role IN ('buyer', 'seller', 'rider')),
  phone         TEXT        NOT NULL DEFAULT '',
  address       TEXT        NOT NULL DEFAULT '',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Login sessions. Only a SHA-256 of the token is stored, so a database leak
-- does not hand out working tokens.
CREATE TABLE sessions (
  token_hash   TEXT        PRIMARY KEY,
  user_id      BIGINT      NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at   TIMESTAMPTZ NOT NULL,
  user_agent   TEXT        NOT NULL DEFAULT ''
);
CREATE INDEX sessions_user_id_idx ON sessions (user_id);
CREATE INDEX sessions_expires_at_idx ON sessions (expires_at);

CREATE TABLE listings (
  id                 BIGINT PRIMARY KEY DEFAULT nextval('profarms_id_seq'),
  seller_id          BIGINT        NOT NULL REFERENCES users(id),
  name               TEXT          NOT NULL,
  category           TEXT          NOT NULL DEFAULT 'Uncategorized',
  price              NUMERIC(12,2) NOT NULL CHECK (price >= 0),
  qty                NUMERIC(12,3) NOT NULL DEFAULT 0 CHECK (qty >= 0),
  unit               TEXT          NOT NULL DEFAULT 'kg',
  freshness          TEXT          NOT NULL DEFAULT '',
  description        TEXT          NOT NULL DEFAULT '',
  delivery_available BOOLEAN       NOT NULL DEFAULT true,
  image_url          TEXT,
  active             BOOLEAN       NOT NULL DEFAULT true,   -- false = soft-deleted
  created_at         TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ   NOT NULL DEFAULT now()
);
CREATE INDEX listings_seller_id_idx ON listings (seller_id);
CREATE INDEX listings_active_created_idx ON listings (active, created_at DESC);

CREATE TABLE buy_requests (
  id         BIGINT PRIMARY KEY DEFAULT nextval('profarms_id_seq'),
  buyer_id   BIGINT      NOT NULL REFERENCES users(id),
  product    TEXT        NOT NULL,
  -- free text on purpose ("around 30kg", "P5,000 max")
  qty        TEXT        NOT NULL DEFAULT '',
  budget     TEXT        NOT NULL DEFAULT '',
  location   TEXT        NOT NULL DEFAULT '',
  deadline   TEXT        NOT NULL DEFAULT '',
  status     TEXT        NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at  TIMESTAMPTZ
);
CREATE INDEX buy_requests_buyer_id_idx ON buy_requests (buyer_id);
CREATE INDEX buy_requests_status_idx ON buy_requests (status, created_at DESC);

CREATE TABLE orders (
  id              BIGINT PRIMARY KEY DEFAULT nextval('profarms_id_seq'),
  buyer_id        BIGINT        NOT NULL REFERENCES users(id),
  seller_id       BIGINT        NOT NULL REFERENCES users(id),
  listing_id      BIGINT        REFERENCES listings(id) ON DELETE SET NULL,
  -- snapshot of the listing at the moment of purchase
  product_name    TEXT          NOT NULL,
  image_url       TEXT,
  qty             INTEGER       NOT NULL CHECK (qty > 0),
  unit            TEXT          NOT NULL DEFAULT '',
  unit_price      NUMERIC(12,2) NOT NULL,
  -- money, spelled out so nothing has to be re-derived later
  subtotal        NUMERIC(12,2) NOT NULL,
  delivery_fee    NUMERIC(12,2) NOT NULL,
  total           NUMERIC(12,2) NOT NULL,
  rider_fee       NUMERIC(12,2) NOT NULL,
  status          TEXT          NOT NULL CHECK (status IN
                    ('pending', 'accepted', 'ready_for_pickup', 'out_for_delivery',
                     'delivered', 'declined', 'cancelled')),
  rider_id        BIGINT        REFERENCES users(id),
  proof_image_url TEXT,
  note            TEXT          NOT NULL DEFAULT '',
  timeline        JSONB         NOT NULL DEFAULT '[]'::jsonb,  -- [{status, note, at}]
  -- client-generated key so a checkout retried after a timeout cannot create
  -- the same order twice
  idempotency_key TEXT,
  created_at      TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ   NOT NULL DEFAULT now(),
  delivered_at    TIMESTAMPTZ,
  UNIQUE (buyer_id, idempotency_key)
);
CREATE INDEX orders_buyer_id_idx ON orders (buyer_id, created_at DESC);
CREATE INDEX orders_seller_id_idx ON orders (seller_id, created_at DESC);
CREATE INDEX orders_rider_id_idx ON orders (rider_id, created_at DESC);
CREATE INDEX orders_available_idx ON orders (status) WHERE rider_id IS NULL;

CREATE TABLE messages (
  id           BIGINT PRIMARY KEY DEFAULT nextval('profarms_id_seq'),
  thread_key   TEXT        NOT NULL,   -- the two user ids sorted, joined by "|"
  from_user_id BIGINT      NOT NULL REFERENCES users(id),
  to_user_id   BIGINT      NOT NULL REFERENCES users(id),
  order_id     BIGINT      REFERENCES orders(id) ON DELETE SET NULL,
  text         TEXT        NOT NULL,
  read         BOOLEAN     NOT NULL DEFAULT false,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX messages_thread_idx ON messages (thread_key, created_at);
CREATE INDEX messages_from_idx ON messages (from_user_id);
CREATE INDEX messages_to_idx ON messages (to_user_id);

CREATE TABLE notifications (
  id         BIGINT PRIMARY KEY DEFAULT nextval('profarms_id_seq'),
  user_id    BIGINT      NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  icon       TEXT        NOT NULL DEFAULT '',
  title      TEXT        NOT NULL,
  body       TEXT        NOT NULL DEFAULT '',
  order_id   BIGINT      REFERENCES orders(id) ON DELETE SET NULL,
  read       BOOLEAN     NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX notifications_user_idx ON notifications (user_id, created_at DESC);
