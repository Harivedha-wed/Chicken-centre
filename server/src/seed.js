import bcrypt from 'bcryptjs';
import { pool } from './db.js';
import { env } from './config.js';

const client = await pool.connect();
try {
  await client.query('BEGIN');

  if (env.ADMIN_EMAIL && env.ADMIN_PASSWORD) {
    const hash = await bcrypt.hash(env.ADMIN_PASSWORD, 12);
    await client.query(
      `INSERT INTO admins (name, email, password_hash, role)
       VALUES ('Owner', $1, $2, 'owner') ON CONFLICT (email) DO NOTHING`,
      [env.ADMIN_EMAIL, hash]);
  }

  await client.query(`
    INSERT INTO product_categories (name, slug, type, sort_order) VALUES
      ('Fresh Chicken', 'fresh-chicken', 'chicken', 1),
      ('Chicken Cutting', 'chicken-cutting', 'service', 2),
      ('Wholesale Eggs', 'wholesale-eggs', 'egg', 3)
    ON CONFLICT (slug) DO NOTHING`);

  // [name, slug, categorySlug, unit, price, eggsPerUnit, minQty, step, featured, description]
  const products = [
    ['Fresh Whole Chicken', 'whole-chicken', 'fresh-chicken', 'kg', 180, 1, 0.5, 0.5, true, 'Fresh whole chicken, sold by the kilogram.'],
    ['Curry Cut Chicken', 'curry-cut-chicken', 'fresh-chicken', 'kg', 200, 1, 0.5, 0.5, true, 'Cut into curry pieces with bone.'],
    ['Boneless Chicken', 'boneless-chicken', 'fresh-chicken', 'kg', 280, 1, 0.5, 0.5, false, 'Boneless meat, ready to cook.'],
    ['Skinless Chicken Breast', 'skinless-breast', 'fresh-chicken', 'kg', 260, 1, 0.5, 0.5, false, 'Skinless breast meat.'],
    ['Live Chicken Cutting Service', 'cutting-service', 'chicken-cutting', 'kg', 40, 1, 0.5, 0.5, false, 'Per kg service charge. Add cutting and cleaning preferences in the notes at checkout.'],
    ['Egg (each)', 'egg-each', 'wholesale-eggs', 'piece', 7, 1, 1, 1, true, 'Fresh eggs sold individually. Choose any whole-number quantity.'],
    ['Eggs, Tray of 30', 'egg-tray-30', 'wholesale-eggs', 'tray', 7, 30, 1, 1, true, 'Farm eggs, one tray of 30.'],
    ['Eggs, Carton of 180', 'egg-carton-180', 'wholesale-eggs', 'carton', 7, 180, 1, 1, false, 'Bulk carton of 180 eggs.'],
  ];

  for (const [name, slug, catSlug, unit, price, eggsPerUnit, minQty, step, featured, description] of products) {
    await client.query(
      `INSERT INTO products
         (category_id, name, slug, description, unit, base_price, eggs_per_unit,
          min_order_qty, qty_step, is_featured)
       SELECT c.id, $1, $2, $3, $4, $5, $6, $7, $8, $9
         FROM product_categories c WHERE c.slug = $10
       ON CONFLICT (slug) DO NOTHING`,
      [name, slug, description, unit, price, eggsPerUnit, minQty, step, featured, catSlug]);
  }

  // Starting stock for physical products. Cutting service is not stock-tracked.
  const { rows: initialStock } = await client.query(`
    INSERT INTO inventory (product_id, stock_qty)
    SELECT p.id, CASE WHEN p.slug = 'egg-each' THEN 0 ELSE 50 END
      FROM products p JOIN product_categories c ON c.id = p.category_id
    WHERE c.type <> 'service'
    ON CONFLICT (product_id) DO NOTHING
    RETURNING product_id, stock_qty`);

  for (const stock of initialStock) {
    await client.query(
      `INSERT INTO inventory_history
         (product_id, quantity_before, quantity_change, quantity_after, reason)
       VALUES ($1, 0, $2, $2, 'Opening balance')`,
      [stock.product_id, stock.stock_qty]);
  }

  await client.query(
    `INSERT INTO business_settings (key, value) VALUES ('business', $1)
     ON CONFLICT (key) DO NOTHING`,
    [JSON.stringify({
      name: env.BUSINESS_NAME,
      phone: env.BUSINESS_PHONE,
      whatsapp: env.BUSINESS_WHATSAPP,
      address: env.BUSINESS_ADDRESS,
      hours: env.BUSINESS_HOURS,
    })]);

  await client.query('COMMIT');
  console.log('Seed complete');
} catch (err) {
  await client.query('ROLLBACK');
  throw err;
} finally {
  client.release();
  await pool.end();
}