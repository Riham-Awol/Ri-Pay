import React, { useEffect, useMemo, useState } from 'react';
import { api } from '../api.js';
import { money, Badge, usePoll, time, shortRef } from '../components/common.jsx';

function Countdown({ expiry }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  const left = Math.max(0, Math.floor((expiry - now) / 1000));
  const m = String(Math.floor(left / 60)).padStart(2, '0');
  const s = String(left % 60).padStart(2, '0');
  return (
    <span className={`pill ${left === 0 ? '' : ''}`}>
      {left === 0 ? '⛔ Expired' : `⏱ Expires in ${m}:${s}`}
    </span>
  );
}

export default function MerchantView() {
  const [cart, setCart] = useState({}); // {productId: qty}
  const [qr, setQr] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const { data: dash } = usePoll(api.merchantDashboard, 2500);
  const { data: sales } = usePoll(api.sales, 2500);

  const products = dash?.inventory || [];

  const total = useMemo(
    () =>
      products.reduce(
        (s, p) => s + (cart[p.id] || 0) * p.price,
        0
      ),
    [cart, products]
  );

  const setQty = (id, delta, max) =>
    setCart((c) => {
      const next = Math.max(0, Math.min(max, (c[id] || 0) + delta));
      return { ...c, [id]: next };
    });

  async function generate() {
    setError(null);
    setBusy(true);
    try {
      const items = Object.entries(cart)
        .filter(([, q]) => q > 0)
        .map(([id, qty]) => ({ id: Number(id), qty }));
      if (!items.length) throw new Error('Add at least one item to the order');
      const res = await api.generateQR(items);
      setQr(res);
      // Bridge to the Customer tab so it can "scan" this QR without a camera.
      try {
        localStorage.setItem('ripay:lastQR', JSON.stringify(res));
      } catch { /* ignore storage failures */ }
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="grid cols-4">
        <div className="card stat">
          <div className="label">Today's Income</div>
          <div className="value">{money(dash?.dailyIncome, dash?.currency)}</div>
        </div>
        <div className="card stat">
          <div className="label">Bank Balance (settled)</div>
          <div className="value" style={{ color: 'var(--green)' }}>
            {dash?.bankBalance == null ? '—' : money(dash.bankBalance, dash?.currency)}
          </div>
        </div>
        <div className="card stat">
          <div className="label">Orders Today</div>
          <div className="value">{dash?.dailyOrders ?? 0}</div>
        </div>
        <div className="card stat">
          <div className="label">Units Sold (all time)</div>
          <div className="value">{dash?.unitsSold ?? 0}</div>
        </div>
      </div>

      <div className="grid cols-2" style={{ marginTop: 16 }}>
        {/* Order builder + QR */}
        <div className="card">
          <div className="spread">
            <div>
              <h2>🎂 {dash?.merchant?.name || 'Cake House'} — New Sale</h2>
              <div className="sub">
                Banking with {dash?.merchant?.bankName} · Pick items, generate a dynamic QR
              </div>
            </div>
            <span className="pill">{dash?.merchant?.merchantId}</span>
          </div>

          <div className="products">
            {products.map((p) => (
              <div className="product" key={p.id}>
                <div className="emoji">{p.emoji}</div>
                <div>
                  <div className="pname">{p.name}</div>
                  <div className="pmeta">
                    {money(p.price, dash?.currency)} · {p.inventory} in stock
                  </div>
                </div>
                <div className="qtybox">
                  <button onClick={() => setQty(p.id, -1, p.inventory)}>−</button>
                  <span>{cart[p.id] || 0}</span>
                  <button onClick={() => setQty(p.id, +1, p.inventory)}>＋</button>
                </div>
              </div>
            ))}
          </div>

          <div className="spread" style={{ marginTop: 16 }}>
            <div className="stat">
              <div className="label">Order Total</div>
              <div className="value">{money(total, dash?.currency)}</div>
            </div>
            <button className="btn" disabled={busy || total <= 0} onClick={generate}>
              {busy ? 'Generating…' : 'Generate Dynamic QR'}
            </button>
          </div>
          {error && <div className="notice err">{error}</div>}
        </div>

        {/* QR display */}
        <div className="card">
          <h2>Payment QR</h2>
          <div className="sub">
            Dynamic QR — unique reference, expiry & HMAC signature per sale
          </div>
          {!qr ? (
            <div className="muted" style={{ textAlign: 'center', padding: '40px 0' }}>
              Build an order and generate a QR to display at the counter.
            </div>
          ) : (
            <div className="qr-wrap">
              <img src={qr.qrImage} alt="payment qr" width={220} height={220} />
              <div className="spread" style={{ marginTop: 10 }}>
                <div className="stat" style={{ textAlign: 'left' }}>
                  <div className="label">Amount</div>
                  <div className="value">{money(qr.amount, qr.currency)}</div>
                </div>
                <Countdown expiry={qr.expiry} />
              </div>
              <details style={{ marginTop: 12, textAlign: 'left' }}>
                <summary className="muted" style={{ cursor: 'pointer', fontSize: 13 }}>
                  Signed payload (what's inside the QR)
                </summary>
                <div style={{ marginTop: 8 }}>
                  {Object.entries(qr.payloadPreview).map(([k, v]) => (
                    <div className="kv" key={k}>
                      <span className="k">{k}</span>
                      <span className="mono">
                        {k === 'signature' ? String(v).slice(0, 24) + '…' : String(v)}
                      </span>
                    </div>
                  ))}
                </div>
              </details>
              <div className="notice ok" style={{ marginTop: 12 }}>
                Show this to the customer's bank app (Customer tab) to pay.
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Inventory + recent sales */}
      <div className="grid cols-2" style={{ marginTop: 16 }}>
        <div className="card">
          <h2>Inventory</h2>
          <div className="sub">Decremented automatically on completed payments</div>
          <table>
            <thead>
              <tr>
                <th>Item</th>
                <th>Price</th>
                <th>In stock</th>
                <th>Sold</th>
              </tr>
            </thead>
            <tbody>
              {products.map((p) => (
                <tr key={p.id}>
                  <td>{p.emoji} {p.name}</td>
                  <td>{money(p.price, dash?.currency)}</td>
                  <td>{p.inventory}</td>
                  <td>{p.sold}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="card">
          <h2>Recent Payments</h2>
          <div className="sub">Live feed of sales settling into the merchant account</div>
          <table>
            <thead>
              <tr>
                <th>Ref</th>
                <th>Items</th>
                <th>Amount</th>
                <th>Status</th>
                <th>Time</th>
              </tr>
            </thead>
            <tbody>
              {(sales || []).slice(0, 8).map((s) => (
                <tr key={s.txnRef}>
                  <td className="mono">{shortRef(s.txnRef)}</td>
                  <td>{s.items.reduce((n, i) => n + (i.qty || 0), 0)} item(s)</td>
                  <td>{money(s.amount, dash?.currency)}</td>
                  <td><Badge status={s.status} /></td>
                  <td className="muted">{time(s.createdAt)}</td>
                </tr>
              ))}
              {!sales?.length && (
                <tr><td colSpan={5} className="muted">No sales yet.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}
