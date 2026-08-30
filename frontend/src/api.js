// Simple typed-ish API client pointing at the four backend services.
const H = window.location.hostname || 'localhost';

export const ENDPOINTS = {
  switch: `http://${H}:4000`,
  bankA: `http://${H}:4001`, // Customer Bank (CB)
  bankB: `http://${H}:4002`, // Merchant Bank (MB)
  merchant: `http://${H}:4003`,
};

async function req(url, opts = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...opts,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `HTTP ${res.status}`);
    err.data = data;
    err.status = res.status;
    throw err;
  }
  return data;
}

export const api = {
  // Customer Bank
  custAccounts: () => req(`${ENDPOINTS.bankA}/accounts`),
  custAccount: (a) => req(`${ENDPOINTS.bankA}/accounts/${a}`),
  custLedger: (a) => req(`${ENDPOINTS.bankA}/accounts/${a}/ledger`),

  // Merchant Bank
  merchantBankAccounts: () => req(`${ENDPOINTS.bankB}/accounts`),

  // Merchant service
  merchant: () => req(`${ENDPOINTS.merchant}/merchant`),
  products: () => req(`${ENDPOINTS.merchant}/products`),
  generateQR: (items) =>
    req(`${ENDPOINTS.merchant}/qr/generate`, { method: 'POST', body: { items } }),
  merchantDashboard: () => req(`${ENDPOINTS.merchant}/dashboard`),
  sales: () => req(`${ENDPOINTS.merchant}/sales`),

  // Switch
  pay: (body) => req(`${ENDPOINTS.switch}/pay`, { method: 'POST', body }),
  transactions: () => req(`${ENDPOINTS.switch}/transactions`),
  transaction: (ref) => req(`${ENDPOINTS.switch}/transactions/${ref}`),
  stats: () => req(`${ENDPOINTS.switch}/stats`),
  settlement: () => req(`${ENDPOINTS.switch}/settlement`),
  banks: () => req(`${ENDPOINTS.switch}/banks`),
};
