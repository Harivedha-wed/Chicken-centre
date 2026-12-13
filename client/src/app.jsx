import { useEffect, useState } from 'react';
import { api } from './api';

const money = n => `₹${Number(n).toFixed(2)}`;
const emptyForm = {
  customerName: '', mobile: '', fulfillment: 'pickup', deliveryAddress: '',
  scheduledAt: '', paymentMethod: 'cod', notes: '',
};

function millisecondsUntilIndiaMidnight() {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date());
  const fields = Object.fromEntries(parts.map(part => [part.type, Number(part.value)]));
  const elapsed = fields.hour * 3600000 + fields.minute * 60000 + fields.second * 1000;
  return 86400000 - elapsed + 1500;
}

export default function App() {
  const [view, setView] = useState('shop');
  const [products, setProducts] = useState([]);
  const [settings, setSettings] = useState({});
  const [cart, setCart] = useState(() => JSON.parse(localStorage.getItem('cart') || '{}'));
  const [form, setForm] = useState(emptyForm);
  const [placed, setPlaced] = useState(null);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [quote, setQuote] = useState(null);
  const [quoteError, setQuoteError] = useState('');
  const [quoteLoading, setQuoteLoading] = useState(false);

  useEffect(() => {
    api('/products').then(setProducts).catch(e => setNotice(e.message));
    api('/settings').then(setSettings).catch(e => setNotice(e.message));
  }, []);
  useEffect(() => {
    let active = true;
    let timer;
    const refreshAtMidnight = async () => {
      try {
        const freshProducts = await api('/products');
        if (active) setProducts(freshProducts);
      } catch (e) {
        if (active) setNotice(e.message);
      }
      if (active) timer = window.setTimeout(refreshAtMidnight, millisecondsUntilIndiaMidnight());
    };

    timer = window.setTimeout(refreshAtMidnight, millisecondsUntilIndiaMidnight());
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, []);
  useEffect(() => { localStorage.setItem('cart', JSON.stringify(cart)); }, [cart]);
  useEffect(() => {
    if (view !== 'checkout' || lines.length === 0) {
      setQuote(null);
      setQuoteError('');
      setQuoteLoading(false);
      return;
    }

    let cancelled = false;
    setQuote(null);
    setQuoteError('');
    setQuoteLoading(true);
    api('/cart/price', {
      method: 'POST',
      body: {
        items: cartItems(),
        fulfillment: form.fulfillment,
      },
    })
      .then(result => { if (!cancelled) setQuote(result); })
      .catch(error => { if (!cancelled) setQuoteError(error.message); })
      .finally(() => { if (!cancelled) setQuoteLoading(false); });

    return () => { cancelled = true; };
  }, [view, cart, form.fulfillment, products]);

  const lines = products
    .filter(p => cart[p.id])
    .map(p => ({ ...p, qty: cart[p.id], total: cart[p.id] * Number(p.price) }));
  const subtotal = lines.reduce((s, l) => s + l.total, 0);
  const chickenPricePending = lines.some(
    line => line.category_type === 'chicken' && !line.price_confirmed_today);
  const cartItems = () => Object.entries(cart).map(([productId, quantity]) => ({
    productId: Number(productId), quantity,
  }));

  function setQty(p, qty) {
    setCart(c => {
      const next = { ...c };
      const max = p.max_order_qty ? Number(p.max_order_qty) : Infinity;
      if (qty < Number(p.min_order_qty)) delete next[p.id];
      else next[p.id] = Math.min(Math.round(qty * 100) / 100, max);
      return next;
    });
  }

  const update = (k, v) => setForm(f => ({ ...f, [k]: v }));

  async function placeOrder(e) {
    e.preventDefault();
    setBusy(true);
    setNotice('');
    try {
      const res = await api('/orders', {
        method: 'POST',
        body: {
          ...form,
          scheduledAt: form.scheduledAt ? new Date(form.scheduledAt).toISOString() : undefined,
          items: cartItems(),
        },
      });
      setPlaced({ ...res, mobile: form.mobile });
      setCart({});
      setForm(emptyForm);
      setView('done');
    } catch (err) {
      setNotice(err.message);
    } finally {
      setBusy(false);
    }
  }

  const shop = (
    <>
      <section className="hero">
        <h1>Fresh chicken, cut to order. Farm eggs by tray and carton.</h1>
        <p>Order online for pickup or home delivery, or message us on WhatsApp.</p>
        <div className="row">
          <button className="btn primary" onClick={() => document.getElementById('products').scrollIntoView({ behavior: 'smooth' })}>
            Shop now
          </button>
          {settings.whatsapp && (
            <a className="btn green" href={`https://wa.me/${settings.whatsapp}`}>WhatsApp order</a>
          )}
        </div>
      </section>
      {settings.hours && <p className="muted">{settings.hours}</p>}
      <div id="products" className="grid">
        {products.map(p => (
          <div className="card" key={p.id}>
            <h3>{p.name}</h3>
            <p className="muted">{p.description}</p>
            <p>
              {p.category_type === 'chicken' && !p.price_confirmed_today
                ? <span className="muted">Today's price pending</span>
                : <><strong>{money(p.price)}</strong> per {p.unit}</>}
            </p>
            {!p.in_stock ? (
              <span className="pill bad">Sold out</span>
            ) : p.category_type === 'chicken' && !p.price_confirmed_today ? (
              <span className="pill bad">Price pending</span>
            ) : (
              <div className="stepper">
                <button className="btn" onClick={() => setQty(p, (cart[p.id] || 0) - Number(p.qty_step))}>−</button>
                <span>{cart[p.id] || 0} {p.unit}</span>
                <button className="btn" onClick={() => setQty(p, cart[p.id]
                  ? cart[p.id] + Number(p.qty_step)
                  : Number(p.min_order_qty))}>+</button>
              </div>
            )}
          </div>
        ))}
      </div>
    </>
  );

  const cartView = (
    <div className="card">
      <h2>Your cart</h2>
      {lines.length === 0 && <p className="muted">Your cart is empty.</p>}
      {lines.map(l => (
        <div className="row" key={l.id} style={{ padding: '10px 0', borderBottom: '1px solid #eee' }}>
          <span>{l.name}</span>
          <span className="stepper">
            <button className="btn" onClick={() => setQty(l, l.qty - Number(l.qty_step))}>−</button>
            {l.qty} {l.unit}
            <button className="btn" onClick={() => setQty(l, l.qty + Number(l.qty_step))}>+</button>
          </span>
          <strong>
            {l.category_type === 'chicken' && !l.price_confirmed_today
              ? 'Price pending'
              : money(l.total)}
          </strong>
        </div>
      ))}
      {chickenPricePending && (
        <p className="error">Daily chicken prices are pending. Remove those items or check back after the shop confirms today’s prices.</p>
      )}
      {lines.length > 0 && (
        <>
          <p className="row"><span>Subtotal</span>
            <strong>{chickenPricePending ? 'Pending price' : money(subtotal)}</strong>
          </p>
          <p className="muted">Delivery fee is calculated at checkout.</p>
          <button className="btn primary" disabled={chickenPricePending}
            onClick={() => setView('checkout')}>Checkout</button>
        </>
      )}
    </div>
  );

  const checkout = (
    <form className="card" style={{ maxWidth: 520 }} onSubmit={placeOrder}>
      <h2>Checkout</h2>
      <input required placeholder="Your name" value={form.customerName}
        onChange={e => update('customerName', e.target.value)} />
      <input required inputMode="numeric" placeholder="Mobile number" value={form.mobile}
        onChange={e => update('mobile', e.target.value.replace(/\D/g, ''))} />
      <select value={form.fulfillment} onChange={e => update('fulfillment', e.target.value)}>
        <option value="pickup">Shop pickup</option>
        <option value="delivery">Home delivery</option>
      </select>
      {form.fulfillment === 'delivery' && (
        <textarea required rows={3} placeholder="Full delivery address" value={form.deliveryAddress}
          onChange={e => update('deliveryAddress', e.target.value)} />
      )}
      <label className="muted">Pickup or delivery time (optional)</label>
      <input type="datetime-local" value={form.scheduledAt}
        onChange={e => update('scheduledAt', e.target.value)} />
      <select value={form.paymentMethod} onChange={e => update('paymentMethod', e.target.value)}>
        <option value="cod">Cash on delivery / pay at pickup</option>
        <option value="upi">UPI</option>
        <option value="bank_transfer">Bank transfer</option>
      </select>
      <textarea rows={3} placeholder="Notes, e.g. cutting and cleaning preferences"
        value={form.notes} onChange={e => update('notes', e.target.value)} />
      <p className="row"><span>Subtotal</span><span>
        {quote ? money(quote.subtotal) : quoteLoading ? 'Calculating…' : quoteError ? 'Unavailable' : money(subtotal)}
      </span></p>
      <p className="row"><span>Delivery</span><span>
        {quote ? money(quote.delivery_charge) : quoteLoading ? 'Calculating…' : 'Unavailable'}
      </span></p>
      <p className="row"><strong>Total</strong><strong>
        {quote ? money(quote.total) : quoteLoading ? 'Calculating…' : 'Unavailable'}
      </strong></p>
      {quoteError && <p className="error">{quoteError}</p>}
      {notice && <p className="error">{notice}</p>}
      <button className="btn primary" disabled={busy || lines.length === 0 || !quote}>
        {busy ? 'Placing order…' : 'Confirm order'}
      </button>
    </form>
  );

  const done = placed && (
    <div className="card" style={{ maxWidth: 560 }}>
      <h2>Order {placed.order_number} received</h2>
      <p>Total <strong>{money(placed.total)}</strong>. We will confirm it shortly. Keep your order number to track it.</p>
      {placed.payment_method === 'cod' && <p>Pay in cash when you pick up or receive your order.</p>}
      {placed.payment_method === 'upi' && (
        <p>Pay by UPI to <strong>{placed.upi_id}</strong>, then send the transaction reference below.</p>
      )}
      {placed.payment_method === 'bank_transfer' && (
        <p>Transfer to: {placed.bank_details}. Then send the reference below.</p>
      )}
      {placed.payment_method !== 'cod' && <PaymentReference placed={placed} />}
    </div>
  );

  return (
    <>
      <header>
        <strong>{settings.name ?? 'Chicken Centre'}</strong>
        <nav>
          <button onClick={() => setView('shop')}>Shop</button>
          <button onClick={() => setView('cart')}>Cart ({lines.length})</button>
          <button onClick={() => setView('track')}>Track order</button>
          {settings.phone && <a className="call" href={`tel:${settings.phone}`}>Call</a>}
        </nav>
      </header>
      <main>
        {notice && view !== 'checkout' && <p className="error">{notice}</p>}
        {view === 'shop' && shop}
        {view === 'cart' && cartView}
        {view === 'checkout' && checkout}
        {view === 'done' && done}
        {view === 'track' && <Track />}
      </main>
    </>
  );
}

function PaymentReference({ placed }) {
  const [reference, setReference] = useState('');
  const [sent, setSent] = useState(false);
  const [err, setErr] = useState('');

  async function submit(e) {
    e.preventDefault();
    setErr('');
    try {
      await api(`/orders/${placed.order_number}/payment-reference`, {
        method: 'POST',
        body: { mobile: placed.mobile, reference },
      });
      setSent(true);
    } catch (x) {
      setErr(x.message);
    }
  }

  if (sent) return <p className="pill">Reference received. We will verify your payment.</p>;
  return (
    <form onSubmit={submit}>
      <input required minLength={4} placeholder="UPI or bank transaction reference"
        value={reference} onChange={e => setReference(e.target.value)} />
      {err && <p className="error">{err}</p>}
      <button className="btn green">Submit reference</button>
    </form>
  );
}

function Track() {
  const [form, setForm] = useState({ order_number: '', mobile: '' });
  const [result, setResult] = useState(null);
  const [err, setErr] = useState('');
  const [cancelMessage, setCancelMessage] = useState('');
  const [cancelling, setCancelling] = useState(false);
  const [archiveMessage, setArchiveMessage] = useState('');
  const [archiving, setArchiving] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setErr('');
    setCancelMessage('');
    setArchiveMessage('');
    setResult(null);
    try {
      setResult(await api(`/orders/track?${new URLSearchParams(form)}`));
    } catch (x) {
      setErr(x.message);
    }
  }

  async function cancelOrder() {
    const paidWarning = ['submitted', 'paid'].includes(result.payment_status)
      ? '\nIf you have paid, contact the shop to arrange a refund; refunds are not automatic.'
      : '';
    if (!window.confirm(`Cancel this order?${paidWarning}`)) return;

    setCancelling(true);
    setErr('');
    setCancelMessage('');
    try {
      const cancellation = await api(`/orders/${result.order_number}/cancel`, {
        method: 'POST',
        body: { mobile: form.mobile },
      });
      setResult(current => ({ ...current, ...cancellation }));
      setCancelMessage(cancellation.refund_required
        ? 'Order cancelled. Contact the shop to arrange a refund; it will not happen automatically.'
        : 'Order cancelled.');
    } catch (x) {
      setErr(x.message);
    } finally {
      setCancelling(false);
    }
  }

  async function archiveOrder() {
    if (!window.confirm('Archive this finished order? The shop will keep its records.')) return;

    setArchiving(true);
    setErr('');
    setArchiveMessage('');
    try {
      const archive = await api(`/orders/${result.order_number}/archive`, {
        method: 'POST',
        body: { mobile: form.mobile },
      });
      setResult(current => ({ ...current, ...archive }));
      setArchiveMessage('Order archived. The shop will keep its records.');
    } catch (x) {
      setErr(x.message);
    } finally {
      setArchiving(false);
    }
  }

  const steps = result ? [
    'received', 'confirmed', 'preparing',
    result.fulfillment === 'delivery' ? 'out_for_delivery' : 'ready_for_pickup',
    'completed',
  ] : [];
  const current = steps.indexOf(result?.status);

  return (
    <div className="card" style={{ maxWidth: 520 }}>
      <h2>Track your order</h2>
      <form onSubmit={submit}>
        <input required placeholder="Order number, e.g. CC-20261117-AB12" value={form.order_number}
          onChange={e => setForm({ ...form, order_number: e.target.value.trim() })} />
        <input required inputMode="numeric" placeholder="Mobile number used for the order" value={form.mobile}
          onChange={e => setForm({ ...form, mobile: e.target.value.replace(/\D/g, '') })} />
        <button className="btn primary" disabled={cancelling || archiving}>Track</button>
      </form>
      {err && <p className="error">{err}</p>}
      {result && (
        <>
          <p>Order <strong>{result.order_number}</strong> · payment {result.payment_status}</p>
          {cancelMessage && <p className="pill">{cancelMessage}</p>}
          {archiveMessage && <p className="pill">{archiveMessage}</p>}
          {result.archived_at && <p className="pill">Archived. The shop retains this order’s records.</p>}
          {result.refund_status === 'required' && (
            <p className="error">Payment review or manual refund is required. Please contact the shop.</p>
          )}
          {result.refund_status === 'refunded' && (
            <p className="pill">The shop marked the refund as sent.</p>
          )}
          {['rejected', 'cancelled'].includes(result.status) ? (
            <p className="pill bad">{result.status}</p>
          ) : (
            <ol>
              {steps.map((s, i) => (
                <li key={s} style={{ fontWeight: i <= current ? 700 : 400, color: i <= current ? 'var(--green)' : '#9ca3af' }}>
                  {s.replace(/_/g, ' ')}
                </li>
              ))}
            </ol>
          )}
          <ul>
            {result.items.map((it, i) => (
              <li key={i}>{it.name}: {it.quantity} {it.unit}, {money(it.line_total)}</li>
            ))}
          </ul>
          {result.can_cancel && (
            <button className="btn" type="button" disabled={cancelling} onClick={cancelOrder}>
              {cancelling ? 'Cancelling…' : 'Cancel order'}
            </button>
          )}
          {result.can_archive && (
            <button className="btn" type="button" disabled={archiving} onClick={archiveOrder}>
              {archiving ? 'Archiving…' : 'Archive order'}
            </button>
          )}
        </>
      )}
    </div>
  );
}