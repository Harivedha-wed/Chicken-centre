CREATE TABLE admins (
  id            BIGSERIAL PRIMARY KEY,
  name          VARCHAR(120) NOT NULL,
  email         VARCHAR(255) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  role          VARCHAR(20) NOT NULL DEFAULT 'staff' CHECK (role IN ('owner','manager','staff')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE product_categories (
  id         SERIAL PRIMARY KEY,
  name       VARCHAR(80)  NOT NULL,
  slug       VARCHAR(100) NOT NULL UNIQUE,
  type       VARCHAR(20)  NOT NULL CHECK (type IN ('chicken','egg','service')),
  sort_order INT NOT NULL DEFAULT 0
);

CREATE TABLE products (
  id            BIGSERIAL PRIMARY KEY,
  category_id   INT NOT NULL REFERENCES product_categories(id) ON DELETE RESTRICT,
  name          VARCHAR(150) NOT NULL,
  slug          VARCHAR(160) NOT NULL UNIQUE,
  description   TEXT,
  unit          VARCHAR(20) NOT NULL CHECK (unit IN ('kg','piece','tray','carton')),
  base_price    NUMERIC(10,2) NOT NULL CHECK (base_price >= 0),
  min_order_qty NUMERIC(10,2) NOT NULL DEFAULT 1 CHECK (min_order_qty > 0),
  max_order_qty NUMERIC(10,2) CHECK (max_order_qty IS NULL OR max_order_qty >= min_order_qty),
  qty_step      NUMERIC(10,2) NOT NULL DEFAULT 1 CHECK (qty_step > 0),
  is_featured   BOOLEAN NOT NULL DEFAULT FALSE,
  is_active     BOOLEAN NOT NULL DEFAULT TRUE,
  deleted_at    TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_products_category ON products(category_id);

CREATE TABLE inventory (
  product_id BIGINT PRIMARY KEY REFERENCES products(id) ON DELETE CASCADE,
  stock_qty  NUMERIC(10,2) NOT NULL DEFAULT 0 CHECK (stock_qty >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE orders (
  id                BIGSERIAL PRIMARY KEY,
  order_number      VARCHAR(20) NOT NULL UNIQUE,
  customer_name     VARCHAR(120) NOT NULL,
  customer_mobile   VARCHAR(15) NOT NULL CHECK (customer_mobile ~ '^[0-9]{10,15}$'),
  fulfillment       VARCHAR(10) NOT NULL CHECK (fulfillment IN ('pickup','delivery')),
  delivery_address  TEXT,
  scheduled_at      TIMESTAMPTZ,
  notes             TEXT,
  status            VARCHAR(20) NOT NULL DEFAULT 'received' CHECK (status IN (
                      'received','confirmed','preparing','ready_for_pickup',
                      'out_for_delivery','completed','rejected','cancelled')),
  subtotal          NUMERIC(10,2) NOT NULL CHECK (subtotal >= 0),
  delivery_charge   NUMERIC(10,2) NOT NULL DEFAULT 0 CHECK (delivery_charge >= 0),
  total             NUMERIC(10,2) NOT NULL CHECK (total >= 0),
  payment_method    VARCHAR(20) NOT NULL CHECK (payment_method IN ('cod','upi','bank_transfer')),
  payment_status    VARCHAR(20) NOT NULL DEFAULT 'unpaid'
                    CHECK (payment_status IN ('unpaid','submitted','paid','failed')),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_orders_status  ON orders(status, created_at DESC);
CREATE INDEX idx_orders_mobile  ON orders(customer_mobile);
CREATE INDEX idx_orders_created ON orders(created_at);

CREATE TABLE order_items (
  id              BIGSERIAL PRIMARY KEY,
  order_id        BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id      BIGINT NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  name_snapshot   VARCHAR(150) NOT NULL,
  unit_snapshot   VARCHAR(20) NOT NULL,
  quantity        NUMERIC(10,2) NOT NULL CHECK (quantity > 0),
  unit_price      NUMERIC(10,2) NOT NULL CHECK (unit_price >= 0),
  line_total      NUMERIC(10,2) NOT NULL CHECK (line_total >= 0)
);
CREATE INDEX idx_order_items_order ON order_items(order_id);

-- One payment record per order. Holds the method, amount, and the customer's reference.
CREATE TABLE payments (
  id           BIGSERIAL PRIMARY KEY,
  order_id     BIGINT NOT NULL UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
  method       VARCHAR(20) NOT NULL CHECK (method IN ('cod','upi','bank_transfer','online')),
  amount       NUMERIC(10,2) NOT NULL CHECK (amount > 0),
  status       VARCHAR(20) NOT NULL DEFAULT 'pending'
               CHECK (status IN ('pending','submitted','paid','failed','refunded')),
  reference    VARCHAR(100),
  verified_at  TIMESTAMPTZ,
  verified_by  BIGINT REFERENCES admins(id) ON DELETE SET NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE order_status_history (
  id            BIGSERIAL PRIMARY KEY,
  order_id      BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  from_status   VARCHAR(20),
  to_status     VARCHAR(20) NOT NULL,
  admin_id      BIGINT REFERENCES admins(id) ON DELETE SET NULL,
  note          TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_history_order ON order_status_history(order_id, created_at);

CREATE TABLE business_settings (
  key        VARCHAR(60) PRIMARY KEY,
  value      JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);