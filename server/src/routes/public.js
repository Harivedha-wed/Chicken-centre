import { Router } from 'express';
import { z } from 'zod';
import rateLimit from 'express-rate-limit';
import { query } from '../db.js';
import { env } from '../config.js';
import {
  placeOrder, submitPaymentReference, trackOrder, priceItems,
  computeTotals, mergeItems, cancelCustomerOrder, archiveCustomerOrder,
} from '../services/orders.js';

const r = Router();
const writeLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30 });
const trackLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10 });

const mobile = z.string().regex(/^[0-9]{10,15}$/, 'Enter a valid mobile number');
const itemSchema = z.object({
  productId: z.number().int().positive(),
  quantity: z.number().positive().max(10000),
});

const orderSchema = z.object({
  customerName: z.string().trim().min(2).max(120),
  mobile,
  fulfillment: z.enum(['pickup', 'delivery']),
  deliveryAddress: z.string().max(500).optional(),
  scheduledAt: z.string().datetime().optional(),
  notes: z.string().max(1000).optional(),
  paymentMethod: z.enum(['cod', 'upi', 'bank_transfer']),
  items: z.array(itemSchema).min(1).max(50),
}).refine(d => d.fulfillment === 'pickup' || (d.deliveryAddress && d.deliveryAddress.trim().length >= 10),
  { message: 'Enter a delivery address (at least 10 characters)', path: ['deliveryAddress'] });

r.get('/health', async (req, res) => {
  await query('SELECT 1');
  res.json({ ok: true });
});

r.get('/products', async (req, res) => {
  const { rows } = await query(
    `SELECT p.id, p.name, p.slug, p.description, p.unit,
            CASE WHEN c.type = 'egg' THEN p.base_price * p.eggs_per_unit
                 ELSE p.base_price END AS price,
            p.min_order_qty, p.max_order_qty, p.qty_step, p.is_featured,
            CASE WHEN c.type = 'chicken'
                 THEN COALESCE(
                   p.price_confirmed_on = (now() AT TIME ZONE 'Asia/Kolkata')::date,
                   false)
                 ELSE true
            END AS price_confirmed_today,
            c.name AS category, c.type AS category_type,
            COALESCE(i.stock_qty, 1) > 0 AS in_stock
       FROM products p
       JOIN product_categories c ON c.id = p.category_id
       LEFT JOIN inventory i ON i.product_id = p.id
      WHERE p.is_active AND p.deleted_at IS NULL
      ORDER BY c.sort_order, p.name`);
  res.json(rows);
});

r.get('/settings', async (req, res) => {
  const { rows } = await query(`SELECT value FROM business_settings WHERE key = 'business'`);
  res.json({
    ...(rows[0]?.value ?? {}),
    upi_id: env.UPI_ID,
    bank_details: env.BANK_DETAILS,
    delivery_fee: env.DELIVERY_FEE,
    free_delivery_above: env.FREE_DELIVERY_ABOVE,
  });
});

// Used by the cart to show server-side prices before checkout.
r.post('/cart/price', async (req, res) => {
  const body = z.object({
    items: z.array(itemSchema).min(1),
    fulfillment: z.enum(['pickup', 'delivery']).default('pickup'),
  }).parse(req.body);
  const lines = await priceItems(mergeItems(body.items));
  res.json({ lines, ...computeTotals(lines, body.fulfillment) });
});

r.post('/orders', writeLimiter, async (req, res) => {
  const input = orderSchema.parse(req.body);
  const order = await placeOrder(input);
  res.status(201).json({
    order_number: order.order_number,
    total: order.total,
    payment_method: order.payment_method,
    upi_id: env.UPI_ID,
    bank_details: env.BANK_DETAILS,
  });
});

r.get('/orders/track', trackLimiter, async (req, res) => {
  const q = z.object({
    order_number: z.string().min(5).max(20),
    mobile,
  }).parse(req.query);
  res.json(await trackOrder(q.order_number, q.mobile));
});

r.post('/orders/:orderNumber/cancel', writeLimiter, async (req, res) => {
  const orderNumber = z.string().min(5).max(20).parse(req.params.orderNumber);
  const body = z.object({ mobile }).parse(req.body);
  res.json(await cancelCustomerOrder(orderNumber, body.mobile));
});

r.post('/orders/:orderNumber/archive', writeLimiter, async (req, res) => {
  const orderNumber = z.string().min(5).max(20).parse(req.params.orderNumber);
  const body = z.object({ mobile }).parse(req.body);
  res.json(await archiveCustomerOrder(orderNumber, body.mobile));
});

r.post('/orders/:orderNumber/payment-reference', writeLimiter, async (req, res) => {
  const body = z.object({
    mobile,
    reference: z.string().trim().min(4).max(100),
  }).parse(req.body);
  await submitPaymentReference(req.params.orderNumber, body.mobile, body.reference);
  res.json({ ok: true });
});

export default r;