import React, { useEffect, useState } from 'react';
import { api } from '../api.js';
import { money, Badge, usePoll, time, shortRef } from '../components/common.jsx';
import StateTimeline from '../components/StateTimeline.jsx';

export default function SwitchView() {
  const { data: stats } = usePoll(api.stats, 2000);
  const { data: txns } = usePoll(api.transactions, 2000);
  const { data: settlement } = usePoll(api.settlement, 3000);
  const { data: banks } = usePoll(api.banks, 5000);
  const [selected, setSelected] = useState(null);
  const [detail, setDetail] = useState(null);

  useEffect(() => {
    if (!selected) return setDetail(null);
    let alive = true;
    const load = () =>
      api.transaction(selected).then((d) => alive && setDetail(d)).catch(() => {});
    load();
    const id = setInterval(load, 1500);
    return () => { alive = false; clearInterval(id); };
  }, [selected]);

  return (
    <>
      {/* KPI header */}
      <div className="grid cols-4">
        <div className="card stat">
          <div className="label">Transactions</div>
          <div className="value">{stats?.total ?? 0}</div>
        </div>
        <div className="card stat">
          <div className="label">Success Rate</div>
          <div className="value" style={{ color: 'var(--green)' }}>{stats?.successRate ?? 0}%</div>
        </div>
        <div className="card stat">
          <div className="label">Failed / Reversed</div>
          <div className="value">
            <span style={{ color: 'var(--red)' }}>{stats?.failed ?? 0}</span>
            <small> / </small>
            <span style={{ color: 'var(--amber)' }}>{stats?.reversed ?? 0}</span>
          </div>
        </div>
        <div className="card stat">
          <div className="label">Settled Value</div>
          <div className="value">{money(stats?.settledValue, stats?.currency)}</div>
        </div>
      </div>

      <div className="grid cols-2" style={{ marginTop: 16 }}>
        {/* Live transactions */}
        <div className="card">
          <div className="spread">
            <div>
              <h2><span className="dot-live" /> Live Transactions</h2>
              <div className="sub">Routed across participant banks in real time — click a row for its state machine</div>
            </div>
          </div>
          <table>
            <thead>
              <tr>
                <th>Ref</th><th>Route</th><th>Amount</th><th>Status</th><th>Time</th>
              </tr>
            </thead>
            <tbody>
              {(txns || []).map((t) => (
                <tr
                  key={t.txnRef}
                  className="clickable"
                  onClick={() => setSelected(t.txnRef)}
                  style={selected === t.txnRef ? { background: 'rgba(109,94,252,0.12)' } : {}}
                >
                  <td className="mono">{shortRef(t.txnRef)}</td>
                  <td>{t.sourceBank} → {t.destBank}</td>
                  <td>{money(t.amount, t.currency)}</td>
                  <td><Badge status={t.status} /></td>
                  <td className="muted">{time(t.createdAt)}</td>
                </tr>
              ))}
              {!txns?.length && <tr><td colSpan={5} className="muted">No transactions yet.</td></tr>}
            </tbody>
          </table>
        </div>

        {/* Detail / state machine */}
        <div className="card">
          <h2>Transaction State Machine</h2>
          <div className="sub">Explicit lifecycle & audit trail for the selected transaction</div>
          {!detail ? (
            <div className="muted" style={{ padding: '30px 0', textAlign: 'center' }}>
              Select a transaction to trace it from INITIATED → COMPLETED (or its reversal).
            </div>
          ) : (
            <>
              <div className="kv"><span className="k">Reference</span><span className="mono">{detail.txnRef}</span></div>
              <div className="kv"><span className="k">Amount</span><span>{money(detail.amount, detail.currency)}</span></div>
              <div className="kv"><span className="k">Route</span><span>{detail.sourceBank} → {detail.destBank}</span></div>
              <div className="kv"><span className="k">Customer</span><span className="mono">{detail.customerAccount}</span></div>
              <div className="kv"><span className="k">Merchant</span><span className="mono">{detail.merchantAccount}</span></div>
              <div className="kv"><span className="k">Status</span><span><Badge status={detail.status} /></span></div>
              {detail.failureReason && (
                <div className="notice warn" style={{ marginTop: 8 }}>{detail.failureReason}</div>
              )}
              <div className="section-title">Audit trail</div>
              <StateTimeline events={detail.events} />
            </>
          )}
        </div>
      </div>

      {/* Settlement + registry */}
      <div className="grid cols-2" style={{ marginTop: 16 }}>
        <div className="card">
          <h2>Net Settlement (end-of-day model)</h2>
          <div className="sub">
            Real switches net each participant's position and settle once, not per transaction
          </div>
          <div className="spread" style={{ margin: '6px 0 12px' }}>
            <span className="pill">Window: {settlement?.window || '—'}</span>
            <Badge status={settlement?.status === 'PENDING' ? 'PENDING' : 'COMPLETED'} />
          </div>
          <table>
            <thead>
              <tr><th>Bank</th><th>Net position</th></tr>
            </thead>
            <tbody>
              {(settlement?.positions || []).map((p) => (
                <tr key={p.bank}>
                  <td>{p.name} <span className="muted">({p.bank})</span></td>
                  <td style={{ color: p.netPosition < 0 ? 'var(--red)' : 'var(--green)', fontWeight: 700 }}>
                    {p.netPosition >= 0 ? '+' : ''}{money(p.netPosition, settlement?.currency)}
                  </td>
                </tr>
              ))}
              {!settlement?.positions?.length && (
                <tr><td colSpan={2} className="muted">No settled transactions yet.</td></tr>
              )}
            </tbody>
          </table>
          <div className="kv" style={{ marginTop: 10 }}>
            <span className="k">Gross cleared</span>
            <span>{settlement?.grossCount ?? 0} txns · {money(settlement?.grossValue, settlement?.currency)}</span>
          </div>
        </div>

        <div className="card">
          <h2>Bank Registry & Routing</h2>
          <div className="sub">
            Each bank integrates once with the switch — not N×N bilateral links
          </div>
          <div className="flow-diagram">
            <span className="node">CB</span>
            <span className="arrow">→</span>
            <span className="node" style={{ background: 'linear-gradient(135deg,var(--brand),var(--blue))', color: '#fff' }}>SWITCH</span>
            <span className="arrow">→</span>
            <span className="node">MB</span>
          </div>
          <table style={{ marginTop: 14 }}>
            <thead>
              <tr><th>Code</th><th>Bank</th><th>Status</th></tr>
            </thead>
            <tbody>
              {(banks || []).map((b) => (
                <tr key={b.code}>
                  <td className="mono">{b.code}</td>
                  <td>{b.name}</td>
                  <td><Badge status={b.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}
