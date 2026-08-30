import React, { useEffect, useRef, useState } from 'react';
import { Html5Qrcode } from 'html5-qrcode';
import { api } from '../api.js';
import { money, Badge, usePoll, time, shortRef } from '../components/common.jsx';
import StateTimeline from '../components/StateTimeline.jsx';

function decodePayload(b64) {
  try {
    return JSON.parse(decodeURIComponent(escape(atob(b64.trim()))));
  } catch {
    try {
      return JSON.parse(atob(b64.trim()));
    } catch {
      return null;
    }
  }
}

export default function CustomerView() {
  const [account, setAccount] = useState('CB-1001');
  const [qrText, setQrText] = useState('');
  const [decoded, setDecoded] = useState(null);
  const [simulate, setSimulate] = useState('');
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [scanning, setScanning] = useState(false);
  const scannerRef = useRef(null);

  const { data: accounts } = usePoll(api.custAccounts, 2000);
  const { data: ledger } = usePoll(
    () => api.custLedger(account),
    2000,
    [account]
  );

  const current = (accounts || []).find((a) => a.accountNo === account);

  // Re-decode whenever the QR text changes.
  useEffect(() => {
    setDecoded(qrText.trim() ? decodePayload(qrText) : null);
  }, [qrText]);

  function loadLatestMerchantQR() {
    try {
      const raw = localStorage.getItem('ripay:lastQR');
      if (!raw) return setError('No merchant QR found — generate one on the Merchant tab.');
      const q = JSON.parse(raw);
      setQrText(q.qrPayload);
      setResult(null);
      setError(null);
    } catch {
      setError('Could not read merchant QR.');
    }
  }

  async function startScan() {
    setScanning(true);
    setError(null);
    // Give React a tick to render the #reader element.
    setTimeout(async () => {
      try {
        const html5 = new Html5Qrcode('reader');
        scannerRef.current = html5;
        await html5.start(
          { facingMode: 'environment' },
          { fps: 10, qrbox: 220 },
          (text) => {
            setQrText(text);
            stopScan();
          },
          () => {}
        );
      } catch (e) {
        setError('Camera unavailable — paste the QR payload or use "Load latest".');
        setScanning(false);
      }
    }, 50);
  }

  async function stopScan() {
    try {
      if (scannerRef.current) {
        await scannerRef.current.stop();
        scannerRef.current.clear();
      }
    } catch { /* ignore */ }
    scannerRef.current = null;
    setScanning(false);
  }

  useEffect(() => () => { stopScan(); }, []);

  async function pay() {
    setError(null);
    setResult(null);
    setBusy(true);
    try {
      const res = await api.pay({
        qr: qrText.trim(),
        customerAccount: account,
        customerBankCode: 'CB',
        simulate: simulate || undefined,
      });
      setResult(res);
    } catch (e) {
      setError(e.data?.reason ? `${e.message} (${e.data.reason})` : e.message);
      if (e.data?.transaction) setResult({ transaction: e.data.transaction });
    } finally {
      setBusy(false);
    }
  }

  const expired = decoded?.expiry && Date.now() > Number(decoded.expiry);

  return (
    <div className="grid cols-2">
      {/* Bank app / wallet */}
      <div>
        <div className="card" style={{ background: 'linear-gradient(135deg,#3a2fb0,#4aa8ff)' }}>
          <div className="spread">
            <div>
              <div className="label" style={{ color: '#dfe6ff' }}>Customer Bank · Available Balance</div>
              <div style={{ fontSize: 36, fontWeight: 800, marginTop: 6 }}>
                {current ? money(current.balance, current.currency) : '—'}
              </div>
              <div style={{ marginTop: 6, color: '#e7ecff' }}>
                {current?.holder} · {current?.maskedAccountNo}
              </div>
            </div>
            <div style={{ fontSize: 34 }}>💳</div>
          </div>
        </div>

        <div className="card" style={{ marginTop: 16 }}>
          <h2>Switch account</h2>
          <div className="sub">Choose which Customer Bank account is paying</div>
          <select value={account} onChange={(e) => { setAccount(e.target.value); setResult(null); }}>
            {(accounts || []).map((a) => (
              <option key={a.accountNo} value={a.accountNo}>
                {a.holder} — {a.maskedAccountNo} ({money(a.balance, a.currency)})
              </option>
            ))}
          </select>

          <div className="section-title">Account activity</div>
          <table>
            <thead>
              <tr><th>Ref</th><th>Type</th><th>Amount</th><th>Balance</th></tr>
            </thead>
            <tbody>
              {(ledger || []).slice(0, 6).map((l, i) => {
                const debit = l.operation === 'DEBIT';
                return (
                  <tr key={i}>
                    <td className="mono">{shortRef(l.txnRef)}</td>
                    <td>{l.operation === 'REVERSAL' ? '↩ Refund' : debit ? 'Payment' : 'Credit'}</td>
                    <td style={{ color: debit ? 'var(--red)' : 'var(--green)', fontWeight: 600 }}>
                      {debit ? '−' : '+'}{money(l.amount, current?.currency)}
                    </td>
                    <td>{money(l.balanceAfter, current?.currency)}</td>
                  </tr>
                );
              })}
              {!ledger?.length && <tr><td colSpan={4} className="muted">No activity yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      {/* Scan & pay */}
      <div>
        <div className="card">
          <h2>Scan & Pay</h2>
          <div className="sub">Scan the merchant's QR, or paste / load its payload</div>

          <div className="row" style={{ marginBottom: 8 }}>
            {!scanning ? (
              <button className="btn sm" onClick={startScan}>📷 Scan with camera</button>
            ) : (
              <button className="btn sm danger" onClick={stopScan}>Stop camera</button>
            )}
            <button className="btn sm ghost" onClick={loadLatestMerchantQR}>⤵ Load latest merchant QR</button>
          </div>

          {scanning && <div id="reader" className="scanner-box" style={{ width: '100%' }} />}

          <label className="field">QR payload (base64)</label>
          <textarea
            rows={3}
            placeholder="Paste the QR payload here…"
            value={qrText}
            onChange={(e) => setQrText(e.target.value)}
          />

          {decoded && (
            <div className="card" style={{ background: 'var(--panel-2)', marginTop: 12 }}>
              <div className="spread">
                <div>
                  <div className="muted" style={{ fontSize: 12 }}>Paying</div>
                  <div style={{ fontWeight: 700 }}>{decoded.merchantName || decoded.merchantId}</div>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <div className="muted" style={{ fontSize: 12 }}>Amount</div>
                  <div style={{ fontSize: 22, fontWeight: 800 }}>{money(decoded.amount, decoded.currency)}</div>
                </div>
              </div>
              <div className="kv"><span className="k">Destination bank</span><span>{decoded.bankCode}</span></div>
              <div className="kv"><span className="k">Reference</span><span className="mono">{shortRef(decoded.txnRef)}</span></div>
              <div className="kv">
                <span className="k">QR status</span>
                <span>{expired ? <Badge status="FAILED" /> : <Badge status="ACTIVE" />}</span>
              </div>
            </div>
          )}

          <label className="field">Demo: simulate a failure (optional)</label>
          <select value={simulate} onChange={(e) => setSimulate(e.target.value)}>
            <option value="">Normal payment</option>
            <option value="CREDIT_FAIL">Merchant-bank credit fails → reversal</option>
            <option value="TIMEOUT">Merchant bank times out → reversal</option>
            <option value="DEBIT_FAIL">Customer-bank debit fails</option>
          </select>

          <button
            className="btn block"
            style={{ marginTop: 14 }}
            disabled={busy || !decoded || expired}
            onClick={pay}
          >
            {busy ? 'Processing…' : decoded ? `Confirm & Pay ${money(decoded.amount, decoded.currency)}` : 'Confirm & Pay'}
          </button>

          {error && <div className="notice err">{error}</div>}
        </div>

        {result && (
          <div className="card" style={{ marginTop: 16 }}>
            <div className="spread">
              <h2>Payment result</h2>
              {result.duplicate && <span className="badge REVERSED">DUPLICATE</span>}
            </div>
            {result.duplicate && (
              <div className="notice warn">
                Idempotency: this reference was already processed — no second debit performed.
              </div>
            )}
            {result.transaction && (
              <>
                <div className="row" style={{ margin: '6px 0 12px' }}>
                  <Badge status={result.transaction.status} />
                  <span className="muted">{money(result.transaction.amount, result.transaction.currency)}</span>
                  <span className="pill">{result.transaction.sourceBank} → {result.transaction.destBank}</span>
                </div>
                <LiveTimeline txnRef={result.transaction.txnRef} />
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// Fetch full event trail for the just-completed payment.
function LiveTimeline({ txnRef }) {
  const [txn, setTxn] = useState(null);
  useEffect(() => {
    let alive = true;
    api.transaction(txnRef).then((t) => alive && setTxn(t)).catch(() => {});
    return () => { alive = false; };
  }, [txnRef]);
  if (!txn) return null;
  return <StateTimeline events={txn.events} />;
}
