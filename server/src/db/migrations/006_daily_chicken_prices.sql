ALTER TABLE products
  ADD COLUMN price_confirmed_on DATE,
  ADD COLUMN price_confirmed_by BIGINT REFERENCES admins(id) ON DELETE SET NULL;
