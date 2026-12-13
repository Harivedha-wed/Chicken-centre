ALTER TABLE products
  ADD COLUMN eggs_per_unit SMALLINT NOT NULL DEFAULT 1
  CHECK (eggs_per_unit > 0);

UPDATE products
   SET eggs_per_unit = CASE slug
     WHEN 'egg-tray-30' THEN 30
     WHEN 'egg-carton-180' THEN 180
     ELSE 1
   END
 WHERE category_id IN (
   SELECT id FROM product_categories WHERE type = 'egg'
 );

WITH retail_rate AS (
  SELECT base_price / 30 AS price_per_egg
    FROM products
   WHERE slug = 'egg-tray-30'
)
UPDATE products p
   SET base_price = retail_rate.price_per_egg
  FROM product_categories c, retail_rate
 WHERE p.category_id = c.id AND c.type = 'egg';
