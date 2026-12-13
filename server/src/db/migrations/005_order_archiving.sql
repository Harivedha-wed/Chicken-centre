ALTER TABLE orders
  ADD COLUMN archived_at TIMESTAMPTZ,
  ADD COLUMN archived_by_admin BIGINT REFERENCES admins(id) ON DELETE SET NULL;

CREATE INDEX idx_orders_archived_created
  ON orders(created_at DESC)
  WHERE archived_at IS NOT NULL;
