CREATE TABLE inventory_history (
  id              BIGSERIAL PRIMARY KEY,
  product_id       BIGINT NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  order_id         BIGINT REFERENCES orders(id) ON DELETE SET NULL,
  quantity_before NUMERIC(10,2) NOT NULL CHECK (quantity_before >= 0),
  quantity_change NUMERIC(10,2) NOT NULL,
  quantity_after  NUMERIC(10,2) NOT NULL CHECK (quantity_after >= 0),
  reason           VARCHAR(120) NOT NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (quantity_before + quantity_change = quantity_after)
);

CREATE INDEX idx_inventory_history_product_time
  ON inventory_history(product_id, created_at DESC, id DESC);
CREATE INDEX idx_inventory_history_time
  ON inventory_history(created_at DESC);

INSERT INTO inventory_history
  (product_id, quantity_before, quantity_change, quantity_after, reason)
SELECT product_id, stock_qty, 0, stock_qty, 'Opening balance'
  FROM inventory;
