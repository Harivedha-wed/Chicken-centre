ALTER TABLE payments
  ADD COLUMN refund_status VARCHAR(20) NOT NULL DEFAULT 'none'
    CHECK (refund_status IN ('none', 'required', 'refunded')),
  ADD COLUMN refund_required_at TIMESTAMPTZ,
  ADD COLUMN refunded_at TIMESTAMPTZ,
  ADD COLUMN refunded_by BIGINT REFERENCES admins(id) ON DELETE SET NULL;

ALTER TABLE orders DROP CONSTRAINT orders_payment_status_check;
ALTER TABLE orders ADD CONSTRAINT orders_payment_status_check
  CHECK (payment_status IN ('unpaid', 'submitted', 'paid', 'failed', 'refunded'));

UPDATE payments p
   SET refund_status = 'required',
       refund_required_at = o.updated_at
  FROM orders o
 WHERE p.order_id = o.id
   AND o.status IN ('cancelled', 'rejected')
   AND o.payment_status IN ('submitted', 'paid');
