import { useEffect, useRef, useState } from 'react';
import { api } from './api';

const STATUSES = ['received','confirmed','preparing','ready_for_pickup',
  'out_for_delivery','completed','rejected','cancelled'];
const money = n => `₹${Number(n).toFixed(2)}`;

function indiaDate(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const fields = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${fields.year}-${fields.month}-${fields.day}`;
}

function daysFrom(date, days) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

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
  const [token, setToken] = useState(localStorage.getItem('adminToken'));
  if (!token) {
    return <Login onLogin={t => { localStorage.setItem('adminToken', t); setToken(t); }} />;
  }
  return <Dashboard token={token} onLogout={() => { localStorage.removeItem('adminToken'); setToken(null); }} />;
}

function Login({ onLogin }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');

  async function submit(e) {
    e.preventDefault();
    try {
      const res = await api('/admin/login', { method: 'POST', body: { email, password } });
      onLogin(res.token);
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <div className="login">
      <form className="card" onSubmit={submit}>
        <h2>Admin login</h2>
        <input placeholder="Email" value={email} onChange={e => setEmail(e.target.value)} />
        <input type="password" placeholder="Password" value={password} onChange={e => setPassword(e.target.value)} />
        {error && <p className="error">{error}</p>}
        <button className="btn primary">Sign in</button>
      </form>
    </div>
  );
}

function Dashboard({ token, onLogout }) {
  const [stats, setStats] = useState(null);
  const [orders, setOrders] = useState([]);
  const [inventory, setInventory] = useState([]);
  const [eggPrice, setEggPrice] = useState(null);
  const [filter, setFilter] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [error, setError] = useState('');
  const [page, setPage] = useState('dashboard');
  const [newOrderNotifications, setNewOrderNotifications] = useState([]);
  const [notificationsReady, setNotificationsReady] = useState(false);
  const [browserPermission, setBrowserPermission] = useState(() =>
    typeof window === 'undefined' || !('Notification' in window)
      ? 'unsupported'
      : window.Notification.permission);
  const chickenPricesPending = inventory.filter(
    product => product.category_type === 'chicken' && !product.price_confirmed_today).length;
  const latestOrderId = useRef(0);
  const initialLoadDone = useRef(false);
  const loadRef = useRef();

  async function load() {
    try {
      const orderQuery = new URLSearchParams({ archived: String(showArchived) });
      if (filter) orderQuery.set('status', filter);
      const [s, o, inv, eggRate] = await Promise.all([
        api('/admin/dashboard', { token }),
        api(`/admin/orders?${orderQuery}`, { token }),
        api('/admin/inventory', { token }),
        api('/admin/egg-price', { token }),
      ]);
      setStats(s);
      setOrders(o);
      setInventory(inv);
      setEggPrice(Number(eggRate.price));
      if (!initialLoadDone.current) {
        latestOrderId.current = o.reduce(
          (highest, order) => Math.max(highest, Number(order.id)), 0);
        initialLoadDone.current = true;
        setNotificationsReady(true);
      }
      setError('');
    } catch (e) {
      setError(e.message);
      if (/login/i.test(e.message)) onLogout();
    }
  }

  loadRef.current = load;

  useEffect(() => { load(); }, [filter, showArchived]);

  useEffect(() => {
    let active = true;
    let timer;
    const refreshDailyPrices = async () => {
      try {
        const freshInventory = await api('/admin/inventory', { token });
        if (active) setInventory(freshInventory);
      } catch (e) {
        if (active) setError(e.message);
        if (active && /login/i.test(e.message)) onLogout();
      }
      if (active) timer = window.setTimeout(refreshDailyPrices, millisecondsUntilIndiaMidnight());
    };

    timer = window.setTimeout(refreshDailyPrices, millisecondsUntilIndiaMidnight());
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [token]);

  useEffect(() => {
    if (!notificationsReady) return undefined;

    let active = true;
    let inFlight = false;
    const checkForOrders = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const freshOrders = await api(
          `/admin/order-notifications?after_id=${latestOrderId.current}`, { token });
        if (!active || freshOrders.length === 0) return;

        latestOrderId.current = Math.max(
          latestOrderId.current,
          ...freshOrders.map(order => Number(order.id)));
        setNewOrderNotifications(current => [...freshOrders, ...current].slice(0, 20));
        if (typeof window !== 'undefined' && browserPermission === 'granted') {
          for (const order of freshOrders) {
            const notice = new window.Notification('New order placed', {
              body: `${order.order_number} · ${order.customer_name} · ${money(order.total)}`,
              tag: `order-${order.id}`,
            });
            notice.onclick = () => window.focus();
          }
        }
        await loadRef.current();
      } catch (e) {
        if (!active) return;
        setError(e.message);
        if (/login/i.test(e.message)) onLogout();
      } finally {
        inFlight = false;
      }
    };

    const timer = window.setInterval(checkForOrders, 10000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [token, notificationsReady, browserPermission]);

  async function enableBrowserNotifications() {
    if (typeof window === 'undefined' || !('Notification' in window)) {
      setError('Browser notifications are not supported here.');
      return;
    }
    try {
      setBrowserPermission(await window.Notification.requestPermission());
    } catch (e) {
      setError(`Could not enable browser notifications: ${e.message}`);
    }
  }

  async function send(method, path, body) {
    try {
      await api(path, { method, body, token });
      await load();
      return true;
    } catch (e) {
      setError(e.message);
      if (/login/i.test(e.message)) onLogout();
      return false;
    }
  }

  return (
    <main>
      <div className="row" style={{ marginBottom: 16 }}>
        <h1>Shop dashboard</h1>
        <div className="row">
          <button className="btn" disabled={browserPermission !== 'default'}
            onClick={enableBrowserNotifications}>
            {browserPermission === 'granted' ? 'Browser alerts on'
              : browserPermission === 'denied' ? 'Browser alerts blocked'
                : browserPermission === 'unsupported' ? 'Browser alerts unavailable'
                  : 'Enable browser alerts'}
          </button>
          <button className="btn" onClick={() => setPage('dashboard')}>Dashboard</button>
          <button className="btn" onClick={() => setPage('history')}>History</button>
          <button className="btn" onClick={onLogout}>Log out</button>
        </div>
      </div>
      {error && <p className="error">{error}</p>}
      {page === 'dashboard' && chickenPricesPending > 0 && (
        <div className="card daily-price-alert" role="alert">
          <div className="row">
            <div>
              <strong>Daily chicken prices need confirmation</strong>
              <p>{chickenPricesPending} chicken product{chickenPricesPending === 1 ? '' : 's'} still need today’s price.</p>
            </div>
            <button className="btn" onClick={() => document.getElementById('products-stock')
              ?.scrollIntoView({ behavior: 'smooth' })}>
              Review prices
            </button>
          </div>
        </div>
      )}
      {newOrderNotifications.length > 0 && (
        <div className="card new-order-alert" role="status" aria-live="polite">
          <div className="row">
            <strong>{newOrderNotifications.length} new order{newOrderNotifications.length === 1 ? '' : 's'}</strong>
            <button className="btn" onClick={() => setNewOrderNotifications([])}>Dismiss</button>
          </div>
          <ul>
            {newOrderNotifications.slice(0, 5).map(order => (
              <li key={order.id}>
                {order.order_number} · {order.customer_name} · {money(order.total)}
              </li>
            ))}
          </ul>
        </div>
      )}

      {page === 'history' ? (
        <History token={token} onLogout={onLogout} />
      ) : (
        <>
      {stats && (
        <div className="stats">
          <div className="card stat"><span className="muted">Orders today</span><strong>{stats.orders_today}</strong></div>
          <div className="card stat"><span className="muted">Revenue today</span><strong>{money(stats.revenue_today)}</strong></div>
          <div className="card stat"><span className="muted">Chicken sales today</span><strong>{money(stats.sales_by_type.chicken ?? 0)}</strong></div>
          <div className="card stat"><span className="muted">Egg sales today</span><strong>{money(stats.sales_by_type.egg ?? 0)}</strong></div>
          <div className="card stat"><span className="muted">Pending</span><strong>{stats.pending}</strong></div>
          <div className="card stat"><span className="muted">Completed</span><strong>{stats.completed}</strong></div>
        </div>
      )}

      <div className="row" style={{ marginBottom: 12 }}>
        <h2>
          {showArchived ? 'Archived orders' : 'Orders'}
          {newOrderNotifications.length > 0 && (
            <span className="pill new-order-count">{newOrderNotifications.length} new</span>
          )}
        </h2>
        <div className="row">
          <select aria-label="Order archive view" style={{ width: 180 }}
            value={showArchived ? 'archived' : 'active'}
            onChange={e => setShowArchived(e.target.value === 'archived')}>
            <option value="active">Current orders</option>
            <option value="archived">Archived</option>
          </select>
          <select aria-label="Order status filter" style={{ width: 220 }}
            value={filter} onChange={e => setFilter(e.target.value)}>
            <option value="">All statuses</option>
            {STATUSES.map(s => <option key={s} value={s}>{s.replace(/_/g, ' ')}</option>)}
          </select>
        </div>
      </div>

      {orders.map(o => (
        <div className="card order" key={o.id}>
          <div className="row">
            <strong>{o.order_number}</strong>
            <span className={`pill ${['rejected','cancelled'].includes(o.status) ? 'bad' : ''}`}>
              {o.status.replace(/_/g, ' ')}
            </span>
          </div>
          <p>
            {o.customer_name} · {o.customer_mobile} · {o.fulfillment}
            {o.fulfillment === 'delivery' && ` · ${o.delivery_address}`}
            {o.scheduled_at && ` · ${new Date(o.scheduled_at).toLocaleString('en-IN')}`}
          </p>
          <ul>
            {o.items?.map((it, i) => (
              <li key={i}>{it.name}: {it.quantity} {it.unit}, {money(it.line_total)}</li>
            ))}
          </ul>
          {o.notes && <p className="muted">Note: {o.notes}</p>}
          <p>
            Total <strong>{money(o.total)}</strong> · {o.payment_method.replace('_', ' ')} ·
            payment {o.payment_status}
            {o.payment_reference && ` · ref ${o.payment_reference}`}
          </p>
          {o.refund_status === 'required' && (
            <p className="error">Payment review or manual refund required.</p>
          )}
          {o.refund_status === 'refunded' && (
            <p className="pill">Refund marked as sent</p>
          )}
          <div className="row">
            <select style={{ width: 240 }} value={o.status} disabled={showArchived}
              onChange={e => send('PATCH', `/admin/orders/${o.id}/status`, { status: e.target.value })}>
              {STATUSES.map(s => <option key={s} value={s}>{s.replace(/_/g, ' ')}</option>)}
            </select>
            {showArchived ? (
              <button className="btn" onClick={() => send('POST', `/admin/orders/${o.id}/restore`)}>
                Restore order
              </button>
            ) : ['completed', 'cancelled', 'rejected'].includes(o.status) && (
              <button className="btn" onClick={() => {
                if (window.confirm('Archive this order? Its sales and stock history will be kept.')) {
                  send('POST', `/admin/orders/${o.id}/archive`);
                }
              }}>
                Archive order
              </button>
            )}
            {o.payment_id && o.refund_status === 'required' && (
              <button className="btn" onClick={() => {
                if (window.confirm('Confirm that the manual refund has been sent?')) {
                  send('POST', `/admin/payments/${o.payment_id}/refund`);
                }
              }}>
                Mark refund sent
              </button>
            )}
            {o.payment_id && o.payment_status !== 'paid' && !['rejected','cancelled'].includes(o.status) && (
              <div className="row">
                <button className="btn green" onClick={() => send('POST', `/admin/payments/${o.payment_id}/verify`, { approve: true })}>
                  Mark paid
                </button>
                <button className="btn" onClick={() => send('POST', `/admin/payments/${o.payment_id}/verify`, { approve: false })}>
                  Payment not received
                </button>
              </div>
            )}
          </div>
        </div>
      ))}

      <div className="row products-heading" id="products-stock">
        <h2>Products and stock</h2>
        {eggPrice !== null && (
          <EggPriceEditor
            price={eggPrice}
            onSave={price => send('PATCH', '/admin/egg-price', { price })}
          />
        )}
      </div>
      <p className="muted daily-price-note">
        Chicken prices must be saved or confirmed each business day before customers can order them.
      </p>
      <div className="card inventory-card">
        <div className="inventory-header">
          <strong>Product</strong>
          <strong>Stock adjustment</strong>
          <strong>Price</strong>
          <strong>Store</strong>
        </div>
        {inventory.map(p => (
          <div className="inventory-row" key={p.id}>
            <strong className="inventory-product">{p.name}</strong>
            <StockEditor
              product={p}
              disabled={p.category_type === 'service'}
              onSave={(quantity, reason) => send('PATCH', `/admin/products/${p.id}`, {
                stock_qty: quantity,
                stock_reason: reason,
              })}
            />
            {p.category_type === 'egg' ? (
              <span className="muted inventory-price">
                {money(p.price)} / {p.eggs_per_unit === 1 ? 'egg' : `${p.eggs_per_unit} eggs`}
              </span>
            ) : p.category_type === 'chicken' ? (
              <DailyPriceEditor
                product={p}
                onSave={price => send('PATCH', `/admin/products/${p.id}`, { price })}
                onConfirm={() => send('POST', `/admin/products/${p.id}/confirm-price`)}
              />
            ) : (
              <label className="muted inventory-price">Price ₹
                <input type="number" defaultValue={p.price} min="0" step="0.01"
                  onBlur={e => send('PATCH', `/admin/products/${p.id}`, { price: Number(e.target.value) })} />
              </label>
            )}
            <button className="btn inventory-toggle" onClick={() => send('PATCH', `/admin/products/${p.id}`, { is_active: !p.is_active })}>
              {p.is_active ? 'Hide from shop' : 'Show in shop'}
            </button>
          </div>
        ))}
      </div>
        </>
      )}
    </main>
  );
}

function DailyPriceEditor({ product, onSave, onConfirm }) {
  const [value, setValue] = useState(String(product.price));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  useEffect(() => { setValue(String(product.price)); }, [product.price]);

  async function savePrice() {
    if (value === '' || !Number.isFinite(Number(value)) || Number(value) < 0) {
      setError('Enter a valid price');
      return;
    }

    setSaving(true);
    setError('');
    setMessage('');
    const saved = await onSave(Number(value));
    if (saved) setMessage("Price saved and confirmed for today's orders");
    else setError('Could not save price');
    setSaving(false);
  }

  async function confirmSamePrice() {
    setSaving(true);
    setError('');
    setMessage('');
    const confirmed = await onConfirm();
    if (confirmed) setMessage("Same price confirmed for today's orders");
    else setError('Could not confirm price');
    setSaving(false);
  }

  const changed = Number(value) !== Number(product.price);

  return (
    <div className="daily-price-editor inventory-price">
      <label className="muted">Price ₹
        <input type="number" min="0" step="0.01" value={value}
          disabled={saving} onChange={e => setValue(e.target.value)} />
      </label>
      <div className="daily-price-actions">
        <button className="btn" type="button" disabled={saving || !changed} onClick={savePrice}>
          Save price
        </button>
        <button className="btn" type="button"
          disabled={saving || changed || product.price_confirmed_today}
          onClick={confirmSamePrice}>
          Same price
        </button>
      </div>
      <span className={product.price_confirmed_today ? 'muted' : 'error'}>
        {product.price_confirmed_today ? 'Confirmed today' : 'Needs today’s confirmation'}
      </span>
      {message && <span className="muted">{message}</span>}
      {error && <span className="error">{error}</span>}
    </div>
  );
}

function StockEditor({ product, disabled, onSave }) {
  const [quantity, setQuantity] = useState(String(product.stock_qty));
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => { setQuantity(String(product.stock_qty)); }, [product.stock_qty]);

  async function submit(e) {
    e.preventDefault();
    setError('');
    setSaving(true);
    const saved = await onSave(Number(quantity), reason.trim());
    if (saved) setReason('');
    else setError('Could not save stock change');
    setSaving(false);
  }

  return (
    <form className="stock-editor" onSubmit={submit}>
      <label className="muted">Stock ({product.unit})
        <input type="number" min="0" step="0.01" required value={quantity}
          disabled={disabled || saving}
          onChange={e => setQuantity(e.target.value)} />
      </label>
      <label className="muted">Reason
        <input type="text" minLength="3" maxLength="120" required value={reason}
          disabled={disabled || saving} placeholder="Restock, correction..."
          onChange={e => setReason(e.target.value)} />
      </label>
      <button className="btn" disabled={disabled || saving || Number(quantity) === Number(product.stock_qty)}>
        {saving ? 'Saving…' : 'Save stock'}
      </button>
      {error && <span className="error">{error}</span>}
    </form>
  );
}

function EggPriceEditor({ price, onSave }) {
  const [value, setValue] = useState(String(price));
  const [saving, setSaving] = useState(false);

  useEffect(() => { setValue(String(price)); }, [price]);

  async function submit(e) {
    e.preventDefault();
    setSaving(true);
    await onSave(Number(value));
    setSaving(false);
  }

  return (
    <form className="egg-price-editor" onSubmit={submit}>
      <label className="muted">Price per egg ₹
        <input type="number" min="0" step="0.01" required value={value}
          disabled={saving} onChange={e => setValue(e.target.value)} />
      </label>
      <button className="btn" disabled={saving || Number(value) === Number(price)}>
        {saving ? 'Saving…' : 'Update egg prices'}
      </button>
    </form>
  );
}

function History({ token, onLogout }) {
  const today = indiaDate();
  const [from, setFrom] = useState(() => daysFrom(today, -6));
  const [to, setTo] = useState(today);
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    const params = new URLSearchParams({ from, to });
    api(`/admin/history?${params}`, { token })
      .then(result => { if (active) setReport(result); })
      .catch(e => {
        if (!active) return;
        setError(e.message);
        if (/login/i.test(e.message)) onLogout();
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [from, to, token, onLogout]);

  return (
    <section>
      <div className="row">
        <h2>Chicken and egg history</h2>
        <div className="row">
          <label className="muted">From
            <input type="date" value={from} max={to} onChange={e => setFrom(e.target.value)} />
          </label>
          <label className="muted">To
            <input type="date" value={to} min={from} max={today} onChange={e => setTo(e.target.value)} />
          </label>
        </div>
      </div>
      <p className="muted">
        Sales use order date and exclude rejected or cancelled orders. Stock history starts
        {report?.stockHistorySince ? ` ${new Date(report.stockHistorySince).toLocaleDateString('en-IN')}` : ' after migration'}.
      </p>
      {loading && <p className="muted">Loading history…</p>}
      {error && <p className="error">{error}</p>}
      {report && !loading && (
        <>
          <h3>Daily sales</h3>
          {report.sales.length === 0 ? <p className="muted">No sales in this date range.</p> : (
            <div className="table-wrap">
              <table className="history-table">
                <thead><tr><th>Date</th><th>Category</th><th>Product</th><th>Quantity</th><th>Sales</th></tr></thead>
                <tbody>
                  {report.sales.map(row => (
                    <tr key={`${row.day}-${row.product_id}`}>
                      <td>{new Date(`${row.day}T00:00:00`).toLocaleDateString('en-IN')}</td>
                      <td>{row.category_type}</td>
                      <td>{row.name}</td>
                      <td>{row.quantity_sold} {row.unit}</td>
                      <td>{money(row.sales)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <h3>Daily closing stock</h3>
          {report.closingStock.length === 0 ? <p className="muted">No stock history in this date range.</p> : (
            <div className="table-wrap">
              <table className="history-table">
                <thead><tr><th>Date</th><th>Category</th><th>Product</th><th>Closing stock</th></tr></thead>
                <tbody>
                  {report.closingStock.map(row => (
                    <tr key={`${row.day}-${row.product_id}`}>
                      <td>{new Date(`${row.day}T00:00:00`).toLocaleDateString('en-IN')}</td>
                      <td>{row.category_type}</td>
                      <td>{row.name}</td>
                      <td>{row.closing_stock === null ? 'No history' : `${row.closing_stock} ${row.unit}`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <h3>Stock changes</h3>
          {report.stockMovements.length === 0 ? <p className="muted">No stock changes in this date range.</p> : (
            <div className="table-wrap">
              <table className="history-table">
                <thead><tr><th>Time</th><th>Category</th><th>Product</th><th>Reason</th><th>Change</th><th>Balance</th></tr></thead>
                <tbody>
                  {report.stockMovements.map(row => (
                    <tr key={row.id}>
                      <td>{new Date(row.created_at).toLocaleString('en-IN')}</td>
                      <td>{row.category_type}</td>
                      <td>{row.name}</td>
                      <td>{row.reason}{row.order_number ? ` (${row.order_number})` : ''}</td>
                      <td>{row.quantity_change > 0 ? '+' : ''}{row.quantity_change} {row.unit}</td>
                      <td>{row.quantity_after} {row.unit}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  );
}