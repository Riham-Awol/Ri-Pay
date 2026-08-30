import React from 'react';

export const money = (n, ccy = 'ETB') =>
  `${Number(n ?? 0).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} ${ccy}`;

export const shortRef = (r) => (r ? `${String(r).slice(0, 8)}…` : '—');

export const time = (t) => {
  if (!t) return '—';
  const d = new Date(t.includes('T') ? t : t.replace(' ', 'T') + 'Z');
  return isNaN(d) ? t : d.toLocaleTimeString();
};

export function Badge({ status }) {
  return <span className={`badge ${status}`}>{status}</span>;
}

export function Stat({ label, value, sub }) {
  return (
    <div className="card stat">
      <div className="label">{label}</div>
      <div className="value">
        {value} {sub && <small>{sub}</small>}
      </div>
    </div>
  );
}

// Poll a fetcher on an interval and expose {data, error, refresh}.
export function usePoll(fetcher, intervalMs = 2500, deps = []) {
  const [data, setData] = React.useState(null);
  const [error, setError] = React.useState(null);
  const run = React.useCallback(async () => {
    try {
      setData(await fetcher());
      setError(null);
    } catch (e) {
      setError(e.message || 'error');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  React.useEffect(() => {
    run();
    const id = setInterval(run, intervalMs);
    return () => clearInterval(id);
  }, [run, intervalMs]);
  return { data, error, refresh: run };
}
