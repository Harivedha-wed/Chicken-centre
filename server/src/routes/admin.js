import { Router } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { query, withTx } from '../db.js';
import { env } from '../config.js';
import { requireAdmin } from '../middleware/auth.js';
import {
  changeStatus, verifyPayment, markPaymentRefunded, archiveAdminOrder,
  restoreAdminOrder, STATUSES,
} from '../services/orders.js';
import { HttpError } from '../lib/errors.js';

const r = Router();
const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10 });

// Store opening is in Indian time, so "today" means the Indian date.
const TODAY = `(created_at AT TIME ZONE 'Asia/Kolkata')::date = (now() AT TIME ZONE 'Asia/Kolkata')::date`;
const reportDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const timestamp = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value;
}, 'Enter a valid date');
const historyRange = z.object({ from: reportDate, to: reportDate })
  .refine(({ from, to }) => from <= to, {
    message: 'From date must not be after to date',
    path: ['from'],
  })
  .refine(({ from, to }) => Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`) <= 90 * 86400000, {
    message: 'Choose a date range of 91 days or less',
    path: ['to'],
  });

r.post('/login', loginLimiter, async (req, res) => {
  const { email, password } = z.object({
    email: z.string().email(),
    password: z.string().min(1),
  }).parse(req.body);

  const { rows: [admin] } = await query(
    'SELECT id, name, password_hash, role FROM admins WHERE email = $1', [email]);
  if (!admin || !(await bcrypt.compare(password, admin.password_hash))) {
    throw new HttpError(401, 'Invalid email or password');
  }
  const token = jwt.sign(
    { sub: admin.id, role: admin.role, name: admin.name },
    env.JWT_SECRET,
    { expiresIn: '12h' });
  res.json({ token, name: admin.name });
});

r.use(requireAdmin);

r.get('/dashboard', async (req, res) => {
  const { rows: [totals] } = await query(`
    SELECT
      COUNT(*) FILTER (WHERE ${TODAY}) AS orders_today,
      COALESCE(SUM(total) FILTER (WHERE ${TODAY} AND status NOT IN ('rejected','cancelled')), 0) AS revenue_today,
      COUNT(*) FILTER (WHERE status IN ('received','confirmed','preparing')) AS pending,
      COUNT(*) FILTER (WHERE status = 'completed') AS completed
    FROM orders`);

  const { rows: sales } = await query(`
    SELECT c.type, COALESCE(SUM(oi.line_total), 0) AS sales
      FROM order_items oi
      JOIN orders o ON o.id = oi.order_id
      JOIN products p ON p.id = oi.product_id
      JOIN product_categories c ON c.id = p.category_id
     WHERE (o.created_at AT TIME ZONE 'Asia/Kolkata')::date = (now() AT TIME ZONE 'Asia/Kolkata')::date
       AND o.status NOT IN ('rejected','cancelled')
     GROUP BY c.type`);

  res.json({
    ...totals,
    sales_by_type: Object.fromEntries(sales.map(s => [s.type, Number(s.sales)])),
  });
});

r.get('/orders', async (req, res) => {
  const { status, archived } = z.object({
    status: z.enum(STATUSES).optional(),
    archived: z.enum(['true', 'false']).default('false'),
  }).parse(req.query);
  const { rows } = await query(`
    SELECT o.id, o.order_number, o.customer_name, o.customer_mobile, o.fulfillment,
           o.delivery_address, o.scheduled_at, o.notes, o.status, o.subtotal,
           o.delivery_charge, o.total, o.payment_method, o.payment_status, o.created_at,
           o.archived_at,
           p.id AS payment_id, p.status AS payment_row_status, p.reference AS payment_reference,
           p.refund_status, p.refund_required_at, p.refunded_at,
           (SELECT json_agg(json_build_object('name', oi.name_snapshot, 'unit', oi.unit_snapshot,
                                              'quantity', oi.quantity, 'line_total', oi.line_total))
              FROM order_items oi WHERE oi.order_id = o.id) AS items
      FROM orders o
      LEFT JOIN payments p ON p.order_id = o.id
     WHERE ($1::text IS NULL OR o.status = $1)
       AND (($2::boolean AND o.archived_at IS NOT NULL)
         OR (NOT $2::boolean AND o.archived_at IS NULL))
     ORDER BY o.created_at DESC
     LIMIT 200`, [status ?? null, archived === 'true']);
  res.json(rows);
});

r.get('/order-notifications', async (req, res) => {
  const { after_id: afterId } = z.object({
    after_id: z.coerce.number().int().nonnegative(),
  }).parse(req.query);
  const { rows } = await query(`
    SELECT id, order_number, customer_name, total, fulfillment, created_at
      FROM orders
     WHERE id > $1 AND archived_at IS NULL
     ORDER BY id
     LIMIT 100`, [afterId]);
  res.json(rows);
});

r.post('/orders/:id/archive', async (req, res) => {
  const result = await archiveAdminOrder(Number(req.params.id), req.admin.sub);
  res.json(result);
});

r.post('/orders/:id/restore', async (req, res) => {
  await restoreAdminOrder(Number(req.params.id));
  res.json({ restored: true });
});

r.patch('/orders/:id/status', async (req, res) => {
  const body = z.object({
    status: z.enum(STATUSES),
    note: z.string().max(300).optional(),
  }).parse(req.body);
  await changeStatus(Number(req.params.id), body.status, req.admin.sub, body.note);
  res.json({ ok: true });
});

r.post('/payments/:id/verify', async (req, res) => {
  const { approve } = z.object({ approve: z.boolean() }).parse(req.body);
  await verifyPayment(Number(req.params.id), req.admin.sub, approve);
  res.json({ ok: true });
});

r.post('/payments/:id/refund', async (req, res) => {
  await markPaymentRefunded(Number(req.params.id), req.admin.sub);
  res.json({ ok: true });
});

r.get('/inventory', async (req, res) => {
  const { rows } = await query(`
    SELECT p.id, p.name, p.unit, p.eggs_per_unit, p.is_active,
           CASE WHEN c.type = 'egg' THEN p.base_price * p.eggs_per_unit
                ELSE p.base_price END AS price,
           c.type AS category_type, COALESCE(i.stock_qty, 0) AS stock_qty,
           CASE WHEN c.type = 'chicken'
                THEN COALESCE(
                  p.price_confirmed_on = (now() AT TIME ZONE 'Asia/Kolkata')::date,
                  false)
                ELSE true
           END AS price_confirmed_today
      FROM products p
      JOIN product_categories c ON c.id = p.category_id
      LEFT JOIN inventory i ON i.product_id = p.id
     WHERE p.deleted_at IS NULL
     ORDER BY c.sort_order, p.name`);
  res.json(rows);
});

r.get('/egg-price', async (req, res) => {
  const { rows: [product] } = await query(
    `SELECT base_price AS price FROM products
      WHERE slug = 'egg-each' AND deleted_at IS NULL`);
  if (!product) throw new HttpError(404, 'Loose egg product is not configured; run the seed script.');
  res.json({ price: product.price });
});

r.patch('/egg-price', async (req, res) => {
  const { price } = z.object({ price: z.number().nonnegative() }).parse(req.body);
  const { rows } = await query(
    `UPDATE products p SET base_price = $1
       FROM product_categories c
      WHERE p.category_id = c.id AND c.type = 'egg' AND p.deleted_at IS NULL
      RETURNING p.id`, [price]);
  if (!rows.length) throw new HttpError(404, 'No egg products are configured.');
  res.json({ price });
});

r.get('/history', async (req, res) => {
  const { from, to } = historyRange.parse(req.query);
  const { rows: sales } = await query(`
    SELECT (o.created_at AT TIME ZONE 'Asia/Kolkata')::date AS day,
           p.id AS product_id, p.name, p.unit, c.type AS category_type,
           SUM(oi.quantity) AS quantity_sold, SUM(oi.line_total) AS sales
      FROM orders o
      JOIN order_items oi ON oi.order_id = o.id
      JOIN products p ON p.id = oi.product_id
      JOIN product_categories c ON c.id = p.category_id
     WHERE (o.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1::date AND $2::date
       AND o.status NOT IN ('rejected', 'cancelled')
       AND c.type IN ('chicken', 'egg')
     GROUP BY day, p.id, p.name, p.unit, c.type
     ORDER BY day DESC, c.type, p.name`, [from, to]);

  const { rows: stockMovements } = await query(`
    SELECT h.id, h.created_at, h.quantity_before, h.quantity_change, h.quantity_after,
           h.reason, o.order_number, p.id AS product_id, p.name, p.unit,
           c.type AS category_type
      FROM inventory_history h
      JOIN products p ON p.id = h.product_id
      JOIN product_categories c ON c.id = p.category_id
      LEFT JOIN orders o ON o.id = h.order_id
     WHERE (h.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1::date AND $2::date
       AND c.type IN ('chicken', 'egg')
     ORDER BY h.created_at DESC, h.id DESC`, [from, to]);

  const { rows: closingStock } = await query(`
    WITH days AS (
      SELECT generate_series($1::date, $2::date, interval '1 day')::date AS day
    ), products AS (
      SELECT p.id, p.name, p.unit, c.type AS category_type
        FROM products p
        JOIN product_categories c ON c.id = p.category_id
       WHERE p.deleted_at IS NULL AND c.type IN ('chicken', 'egg')
    )
    SELECT d.day, p.id AS product_id, p.name, p.unit, p.category_type,
           (SELECT h.quantity_after
              FROM inventory_history h
             WHERE h.product_id = p.id
               AND h.created_at < ((d.day + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')
             ORDER BY h.created_at DESC, h.id DESC
             LIMIT 1) AS closing_stock
      FROM days d
      CROSS JOIN products p
     ORDER BY d.day DESC, p.category_type, p.name`, [from, to]);

  const { rows: [historyStart] } = await query(`
    SELECT MIN(h.created_at) AS stock_history_since
      FROM inventory_history h
      JOIN products p ON p.id = h.product_id
      JOIN product_categories c ON c.id = p.category_id
     WHERE c.type IN ('chicken', 'egg')`);

  res.json({ from, to, sales, stockMovements, closingStock, stockHistorySince: historyStart.stock_history_since });
});

r.patch('/products/:id', async (req, res) => {
  const id = Number(req.params.id);
  const body = z.object({
    price: z.number().nonnegative().optional(),
    is_active: z.boolean().optional(),
    stock_qty: z.number().nonnegative().optional(),
    stock_reason: z.string().trim().min(3).max(120).optional(),
  }).superRefine((data, ctx) => {
    if (data.stock_qty !== undefined && !data.stock_reason) {
      ctx.addIssue({
        code: 'custom',
        path: ['stock_reason'],
        message: 'Enter a reason for the stock change',
      });
    }
    if (data.stock_qty === undefined && data.stock_reason !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['stock_reason'],
        message: 'A stock reason requires a stock quantity',
      });
    }
  }).parse(req.body);

  if (body.price !== undefined) {
    const { rows: [product] } = await query(
      `SELECT c.type AS category_type FROM products p
       JOIN product_categories c ON c.id = p.category_id
       WHERE p.id = $1`, [id]);
    if (!product) throw new HttpError(404, 'Product not found');
    if (product.category_type === 'egg') {
      throw new HttpError(400, 'Change egg prices using the per-egg price setting.');
    }
    if (product.category_type === 'chicken') {
      await query(
        `UPDATE products
            SET base_price = $2,
                price_confirmed_on = (now() AT TIME ZONE 'Asia/Kolkata')::date,
                price_confirmed_by = $3
          WHERE id = $1`,
        [id, body.price, req.admin.sub]);
    } else {
      await query('UPDATE products SET base_price = $2 WHERE id = $1', [id, body.price]);
    }
  }
  if (body.is_active !== undefined) {
    await query('UPDATE products SET is_active = $2 WHERE id = $1', [id, body.is_active]);
  }
  if (body.stock_qty !== undefined) {
    await withTx(async db => {
      await db.query(
        `INSERT INTO inventory (product_id, stock_qty) VALUES ($1, 0)
         ON CONFLICT (product_id) DO NOTHING`, [id]);
      const { rows: [current] } = await db.query(
        'SELECT stock_qty FROM inventory WHERE product_id = $1 FOR UPDATE', [id]);
      const quantityBefore = Number(current?.stock_qty ?? 0);
      const { rows: [updated] } = await db.query(
        `UPDATE inventory SET stock_qty = $2, updated_at = now()
          WHERE product_id = $1
          RETURNING stock_qty`, [id, body.stock_qty]);
      const quantityAfter = Number(updated.stock_qty);

      if (quantityBefore !== quantityAfter) {
        await db.query(
          `INSERT INTO inventory_history
             (product_id, quantity_before, quantity_change, quantity_after, reason)
           VALUES ($1, $2, $3, $4, $5)`,
          [id, quantityBefore, quantityAfter - quantityBefore, quantityAfter, body.stock_reason]);
      }
    });
  }
  res.json({ ok: true });
});

r.post('/products/:id/confirm-price', async (req, res) => {
  const { rows: [product] } = await query(
    `UPDATE products p
        SET price_confirmed_on = (now() AT TIME ZONE 'Asia/Kolkata')::date,
            price_confirmed_by = $2
       FROM product_categories c
      WHERE p.id = $1 AND c.id = p.category_id
        AND c.type = 'chicken' AND p.deleted_at IS NULL
      RETURNING p.id, p.base_price, p.price_confirmed_on`,
    [Number(req.params.id), req.admin.sub]);
  if (!product) throw new HttpError(404, 'Chicken product not found');
  res.json({ ok: true, price: product.base_price, price_confirmed_on: product.price_confirmed_on });
});

export default r;