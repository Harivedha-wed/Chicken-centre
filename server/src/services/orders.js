import { randomInt } from 'node:crypto';
import { query, withTx } from '../db.js';
import { env } from '../config.js';
import { HttpError } from '../lib/errors.js';

const money = n => Math.round(n * 100) / 100;

export const STATUSES = ['received','confirmed','preparing','ready_for_pickup',
  'out_for_delivery','completed','rejected','cancelled'];

const TRANSITIONS = {
  received:         ['confirmed', 'rejected', 'cancelled'],
  confirmed:        ['preparing', 'cancelled'],
  preparing:        ['ready_for_pickup', 'out_for_delivery'],
  ready_for_pickup: ['completed'],
  out_for_delivery: ['completed'],
  completed: [], rejected: [], cancelled: [],
};

const ARCHIVABLE_STATUSES = ['completed', 'rejected', 'cancelled'];

async function archiveOrder(db, order, adminId) {
  if (!ARCHIVABLE_STATUSES.includes(order.status)) {
    throw new HttpError(409, 'Only completed, rejected, or cancelled orders can be archived');
  }
  if (order.archived_at) return order.archived_at;

  const { rows: [archived] } = await db.query(
    `UPDATE orders
        SET archived_at = now(), archived_by_admin = $2
      WHERE id = $1
      RETURNING archived_at`,
    [order.id, adminId]);
  return archived.archived_at;
}

async function restoreOrderStock(db, orderId, reason) {
  const { rows } = await db.query(
    `SELECT i.product_id, i.stock_qty, oi.quantity
       FROM inventory i
       JOIN order_items oi ON oi.product_id = i.product_id
      WHERE oi.order_id = $1
      ORDER BY i.product_id
      FOR UPDATE OF i`, [orderId]);

  for (const row of rows) {
    const quantityBefore = Number(row.stock_qty);
    const quantityChange = Number(row.quantity);
    const quantityAfter = quantityBefore + quantityChange;
    await db.query(
      'UPDATE inventory SET stock_qty = $2, updated_at = now() WHERE product_id = $1',
      [row.product_id, quantityAfter]);
    await db.query(
      `INSERT INTO inventory_history
         (product_id, order_id, quantity_before, quantity_change, quantity_after, reason)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [row.product_id, orderId, quantityBefore, quantityChange, quantityAfter, reason]);
  }
}

async function updateOrderStatus(db, order, to, adminId, note) {
  if (to === 'rejected' || to === 'cancelled') {
    await restoreOrderStock(db, order.id, `Order ${to}`);
    if (['submitted', 'paid'].includes(order.payment_status)) {
      await db.query(
        `UPDATE payments
            SET refund_status = 'required',
                refund_required_at = COALESCE(refund_required_at, now())
          WHERE order_id = $1 AND refund_status = 'none'`,
        [order.id]);
    }
  }

  await db.query('UPDATE orders SET status = $2, updated_at = now() WHERE id = $1', [order.id, to]);
  await db.query(
    `INSERT INTO order_status_history (order_id, from_status, to_status, admin_id, note)
     VALUES ($1,$2,$3,$4,$5)`,
    [order.id, order.status, to, adminId, note ?? null]);
}

// Combine duplicate lines for the same product before checking stock.
export function mergeItems(items) {
  const map = new Map();
  for (const { productId, quantity } of items) {
    map.set(productId, (map.get(productId) ?? 0) + quantity);
  }
  return [...map].map(([productId, quantity]) => ({ productId, quantity }));
}

// Prices every line from the database. Client prices are never trusted.
export async function priceItems(items) {
  const { rows } = await query(
    `SELECT p.id, p.name, p.unit,
            CASE WHEN c.type = 'egg' THEN p.base_price * p.eggs_per_unit
                 ELSE p.base_price END AS base_price,
            p.min_order_qty, p.max_order_qty,
            p.qty_step, c.type AS category_type, COALESCE(i.stock_qty, 0) AS stock_qty,
            CASE WHEN c.type = 'chicken'
                 THEN COALESCE(
                   p.price_confirmed_on = (now() AT TIME ZONE 'Asia/Kolkata')::date,
                   false)
                 ELSE true
            END AS price_confirmed_today
       FROM products p
       JOIN product_categories c ON c.id = p.category_id
       LEFT JOIN inventory i ON i.product_id = p.id
      WHERE p.id = ANY($1::bigint[]) AND p.is_active AND p.deleted_at IS NULL`,
    [items.map(i => i.productId)]);

  const byId = new Map(rows.map(r => [Number(r.id), r]));
  const problems = [];
  const lines = [];

  for (const item of items) {
    const p = byId.get(item.productId);
    if (!p) { problems.push(`One item is no longer available`); continue; }
    const q = item.quantity;
    const price = Number(p.base_price);

    if (p.category_type === 'chicken' && !p.price_confirmed_today) {
      problems.push(`${p.name}: today's price is not confirmed yet`);
    }
    if (q < Number(p.min_order_qty)) problems.push(`${p.name}: minimum is ${p.min_order_qty} ${p.unit}`);
    if (p.max_order_qty && q > Number(p.max_order_qty)) problems.push(`${p.name}: maximum is ${p.max_order_qty} ${p.unit}`);
    const steps = q / Number(p.qty_step);
    if (Math.abs(steps - Math.round(steps)) > 1e-6) problems.push(`${p.name}: quantity must be in steps of ${p.qty_step}`);
    if (p.category_type !== 'service' && q > Number(p.stock_qty)) {
      problems.push(`${p.name}: only ${p.stock_qty} ${p.unit} left`);
    }

    lines.push({
      productId: Number(p.id), name: p.name, unit: p.unit, quantity: q,
      unitPrice: price, lineTotal: money(q * price),
      categoryType: p.category_type,
    });
  }

  if (problems.length) throw new HttpError(422, problems.join('; '));
  return lines;
}

export function computeTotals(lines, fulfillment) {
  const subtotal = money(lines.reduce((s, l) => s + l.lineTotal, 0));
  const delivery = fulfillment === 'delivery' && subtotal < env.FREE_DELIVERY_ABOVE
    ? env.DELIVERY_FEE : 0;
  return { subtotal, delivery_charge: delivery, total: money(subtotal + delivery) };
}

function makeOrderNumber() {
  const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const rand = randomInt(36 ** 7).toString(36).padStart(7, '0').toUpperCase();
  return `CC-${day}-${rand}`;
}

export async function placeOrder(input) {
  const lines = await priceItems(mergeItems(input.items));
  const totals = computeTotals(lines, input.fulfillment);
  const orderNumber = makeOrderNumber();

  return withTx(async db => {
    const stockMovements = [];

    // Reserve stock. Lock each row so two customers can't both buy the last tray.
    for (const l of [...lines].sort((a, b) => a.productId - b.productId)) {
      if (l.categoryType === 'service') continue;
      const { rows } = await db.query(
        'SELECT stock_qty FROM inventory WHERE product_id = $1 FOR UPDATE', [l.productId]);
      if (!rows[0] || Number(rows[0].stock_qty) < l.quantity) {
        throw new HttpError(409, `${l.name} just sold out. Please update your cart.`);
      }
      const quantityBefore = Number(rows[0].stock_qty);
      const quantityAfter = quantityBefore - l.quantity;
      await db.query(
        'UPDATE inventory SET stock_qty = stock_qty - $2, updated_at = now() WHERE product_id = $1',
        [l.productId, l.quantity]);
      stockMovements.push({
        productId: l.productId,
        quantityBefore,
        quantityChange: -l.quantity,
        quantityAfter,
      });
    }

    const { rows: [order] } = await db.query(
      `INSERT INTO orders (order_number, customer_name, customer_mobile, fulfillment,
         delivery_address, scheduled_at, notes, subtotal, delivery_charge, total, payment_method)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       RETURNING id, order_number, total, payment_method`,
      [orderNumber, input.customerName, input.mobile, input.fulfillment,
       input.fulfillment === 'delivery' ? input.deliveryAddress : null,
       input.scheduledAt ?? null, input.notes || null,
       totals.subtotal, totals.delivery_charge, totals.total, input.paymentMethod]);

    for (const movement of stockMovements) {
      await db.query(
        `INSERT INTO inventory_history
           (product_id, order_id, quantity_before, quantity_change, quantity_after, reason)
         VALUES ($1, $2, $3, $4, $5, 'Sale')`,
        [movement.productId, order.id, movement.quantityBefore,
         movement.quantityChange, movement.quantityAfter]);
    }

    for (const l of lines) {
      await db.query(
        `INSERT INTO order_items (order_id, product_id, name_snapshot, unit_snapshot,
           quantity, unit_price, line_total)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [order.id, l.productId, l.name, l.unit, l.quantity, l.unitPrice, l.lineTotal]);
    }

    await db.query(
      'INSERT INTO payments (order_id, method, amount) VALUES ($1,$2,$3)',
      [order.id, input.paymentMethod, totals.total]);

    await db.query(
      `INSERT INTO order_status_history (order_id, to_status, note) VALUES ($1, 'received', 'Order placed')`,
      [order.id]);

    return order;
  });
}

// Customer sends a UPI or bank transaction reference after paying.
export async function submitPaymentReference(orderNumber, mobile, reference) {
  return withTx(async db => {
    const { rows: [o] } = await db.query(
      'SELECT id, status, payment_method, payment_status FROM orders WHERE order_number = $1 AND customer_mobile = $2 FOR UPDATE',
      [orderNumber, mobile]);
    if (!o) throw new HttpError(404, 'No order matches that number and mobile');
    if (['rejected', 'cancelled'].includes(o.status)) {
      throw new HttpError(409, 'Payment references cannot be submitted for this order');
    }
    if (o.payment_method === 'cod') throw new HttpError(400, 'Cash on delivery does not need a reference');
    if (o.payment_status === 'paid') throw new HttpError(409, 'This order is already paid');

    await db.query(`UPDATE payments SET reference = $2, status = 'submitted' WHERE order_id = $1`,
      [o.id, reference]);
    await db.query(`UPDATE orders SET payment_status = 'submitted', updated_at = now() WHERE id = $1`,
      [o.id]);
  });
}

// Admin checks the bank or UPI statement, then marks the payment paid or failed.
// A payment gateway webhook would call this same function later.
export async function verifyPayment(paymentId, adminId, approve) {
  return withTx(async db => {
    const { rows: [p] } = await db.query(
      `SELECT p.id, p.order_id, o.status AS order_status, p.refund_status
         FROM payments p
         JOIN orders o ON o.id = p.order_id
        WHERE p.id = $1
        FOR UPDATE OF o, p`, [paymentId]);
    if (!p) throw new HttpError(404, 'Payment not found');
    if (['rejected', 'cancelled'].includes(p.order_status) || p.refund_status !== 'none') {
      throw new HttpError(409, 'Payment cannot be verified for a closed order');
    }

    const status = approve ? 'paid' : 'failed';
    await db.query(
      'UPDATE payments SET status = $2, verified_at = now(), verified_by = $3 WHERE id = $1',
      [p.id, status, adminId]);
    await db.query(
      'UPDATE orders SET payment_status = $2, updated_at = now() WHERE id = $1',
      [p.order_id, status]);
  });
}

export async function changeStatus(orderId, to, adminId, note) {
  return withTx(async db => {
    const { rows: [o] } = await db.query(
      'SELECT id, status, fulfillment, payment_status FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
    if (!o) throw new HttpError(404, 'Order not found');
    if (!TRANSITIONS[o.status].includes(to)) {
      throw new HttpError(409, `Cannot change from ${o.status} to ${to}`);
    }
    if (to === 'ready_for_pickup' && o.fulfillment !== 'pickup') {
      throw new HttpError(409, 'This is a delivery order');
    }
    if (to === 'out_for_delivery' && o.fulfillment !== 'delivery') {
      throw new HttpError(409, 'This is a pickup order');
    }

    await updateOrderStatus(db, o, to, adminId, note);
  });
}

export async function cancelCustomerOrder(orderNumber, mobile) {
  return withTx(async db => {
    const { rows: [o] } = await db.query(
      `SELECT id, status, payment_status
         FROM orders
        WHERE order_number = $1 AND customer_mobile = $2
        FOR UPDATE`, [orderNumber, mobile]);
    if (!o) throw new HttpError(404, 'No order matches that number and mobile');

    if (o.status !== 'cancelled') {
      if (!['received', 'confirmed'].includes(o.status)) {
        throw new HttpError(409, 'This order can no longer be cancelled online');
      }
      await updateOrderStatus(db, o, 'cancelled', null, 'Cancelled by customer');
    }

    const { rows: [payment] } = await db.query(
      'SELECT refund_status FROM payments WHERE order_id = $1', [o.id]);
    return {
      status: 'cancelled',
      can_cancel: false,
      refund_status: payment?.refund_status ?? 'none',
      refund_required: payment?.refund_status === 'required',
    };
  });
}

export async function markPaymentRefunded(paymentId, adminId) {
  return withTx(async db => {
    const { rows: [payment] } = await db.query(
      `SELECT p.id, p.order_id, p.refund_status, o.status AS order_status
         FROM payments p
         JOIN orders o ON o.id = p.order_id
        WHERE p.id = $1
        FOR UPDATE OF o, p`, [paymentId]);
    if (!payment) throw new HttpError(404, 'Payment not found');
    if (!['cancelled', 'rejected'].includes(payment.order_status) ||
        payment.refund_status !== 'required') {
      throw new HttpError(409, 'This payment is not awaiting a refund');
    }

    await db.query(
      `UPDATE payments
          SET refund_status = 'refunded', refunded_at = now(), refunded_by = $2
        WHERE id = $1`, [payment.id, adminId]);
    await db.query(
      `UPDATE orders SET payment_status = 'refunded', updated_at = now()
        WHERE id = $1`, [payment.order_id]);
  });
}

export async function archiveCustomerOrder(orderNumber, mobile) {
  return withTx(async db => {
    const { rows: [order] } = await db.query(
      `SELECT id, status, archived_at
         FROM orders
        WHERE order_number = $1 AND customer_mobile = $2
        FOR UPDATE`, [orderNumber, mobile]);
    if (!order) throw new HttpError(404, 'No order matches that number and mobile');

    const archivedAt = await archiveOrder(db, order, null);
    return {
      archived: true,
      archived_at: archivedAt,
      can_archive: false,
      can_cancel: false,
    };
  });
}

export async function archiveAdminOrder(orderId, adminId) {
  return withTx(async db => {
    const { rows: [order] } = await db.query(
      'SELECT id, status, archived_at FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
    if (!order) throw new HttpError(404, 'Order not found');

    const archivedAt = await archiveOrder(db, order, adminId);
    return { archived: true, archived_at: archivedAt };
  });
}

export async function restoreAdminOrder(orderId) {
  return withTx(async db => {
    const { rows: [order] } = await db.query(
      'SELECT id, archived_at FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
    if (!order) throw new HttpError(404, 'Order not found');
    if (!order.archived_at) throw new HttpError(409, 'Order is not archived');

    await db.query(
      'UPDATE orders SET archived_at = NULL, archived_by_admin = NULL WHERE id = $1',
      [order.id]);
  });
}

export async function trackOrder(orderNumber, mobile) {
  const { rows: [o] } = await query(
    `SELECT o.id, o.order_number, o.status, o.fulfillment, o.scheduled_at, o.total,
            o.payment_method, o.payment_status, o.created_at,
            o.archived_at,
            (o.archived_at IS NULL AND o.status IN ('received', 'confirmed')) AS can_cancel,
            (o.archived_at IS NULL AND o.status IN ('completed', 'rejected', 'cancelled')) AS can_archive,
            COALESCE(p.refund_status, 'none') AS refund_status
       FROM orders o
       LEFT JOIN payments p ON p.order_id = o.id
      WHERE o.order_number = $1 AND o.customer_mobile = $2`,
    [orderNumber, mobile]);
  if (!o) throw new HttpError(404, 'No order matches that number and mobile');

  const { rows: items } = await query(
    `SELECT name_snapshot AS name, unit_snapshot AS unit, quantity, line_total
       FROM order_items WHERE order_id = $1`, [o.id]);
  const { id, ...publicFields } = o;
  return { ...publicFields, items };
}