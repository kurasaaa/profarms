-- 002_tracking.sql
-- Live delivery tracking (foreground only; see docs on the background gap).
--
-- dropoff_*  : where the buyer wants the order, captured from the buyer's
--              phone GPS at checkout (optional; the text address stays).
-- rider_*    : the assigned rider's LATEST position while out for delivery.
--              Only the newest point is kept -- no movement history -- and it
--              is erased when the order is delivered.

ALTER TABLE orders
  ADD COLUMN dropoff_lat       DOUBLE PRECISION,
  ADD COLUMN dropoff_lng       DOUBLE PRECISION,
  ADD COLUMN rider_lat         DOUBLE PRECISION,
  ADD COLUMN rider_lng         DOUBLE PRECISION,
  ADD COLUMN rider_location_at TIMESTAMPTZ;
