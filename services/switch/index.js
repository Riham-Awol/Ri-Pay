'use strict';

const express = require('express');
const cors = require('cors');
const axios = require('axios');

const db = require('./db');
const logger = require('../../shared/logger');
const {
  PORTS,
  BANK_REGISTRY,
  BANK_TIMEOUT_MS,
  CURRENCY,
  MERCHANT_URL,
} = require('../../shared/config');
const { verifyPayload, decodeQR, maskAccount, tokenize } = require('../../shared/crypto');
const { STATES, canTransition } = require('../../shared/states');

const log = logger.make('switch');
const app = express();
app.use(cors());
app.use(express.json());

const toMinor = (major) => Math.round(major * 100);
const toMajor = (minor) => Math.round(minor) / 100;

// ---- persistence helpers -------------------------------------------------

const insertTxn = db.prepare(`
  INSERT INTO transactions
    (txn_ref, merchant_id, amount, currency, source_bank, dest_bank,
     customer_account, merchant_account, status)
  VALUES
    (@txn_ref, @merchant_id, @amount, @currency, @source_bank, @dest_bank,
     @customer_account, @merchant_account, @status)
`);
const getTxn = db.prepare('SELECT * FROM transactions WHERE txn_ref = ?');
const setStatus = db.prepare(
  `UPDATE transactions SET status = ?, failure_reason = ?, updated_at = datetime('now') WHERE txn_ref = ?`
);
const bumpRetries = db.prepare(
  'UPDATE transactions SET retries = retries + 1 WHERE txn_ref = ?'
);
const insertEvent = db.prepare(
  'INSERT INTO transaction_events (txn_ref, state, message) VALUES (?, ?, ?)'
);
const getEvents = db.prepare(
  'SELECT state, message, created_at FROM transaction_events WHERE txn_ref = ? ORDER BY id'
);

/**
 * Record a state transition. Guards the state machine: an illegal jump (e.g.
 * INITIATED -> COMPLETED) throws instead of silently corrupting the record.
 */
function transition(txnRef, from, to, message) {
  if (!canTransition(from, to)) {
    throw new Error(`ILLEGAL_TRANSITION ${from} -> ${to}`);
  }
  setStatus.run(to, to === STATES.FAILED || to === STATES.REVERSED ? message : null, txnRef);
  insertEvent.run(txnRef, to, message || null);
  log.info('state', { txnRef, from, to, message });
  return to;
}

function apiView(row) {
  return {
    txnRef: row.txn_ref,
    merchantId: row.merchant_id,
    amount: toMajor(row.amount),
    currency: row.currency,
    sourceBank: row.source_bank,
    destBank: row.dest_bank,
    customerAccount: maskAccount(row.customer_account),
    merchantAccount: maskAccount(row.merchant_account),
    status: row.status,
    failureReason: row.failure_reason,
    retries: row.retries,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// ---- bank calls (with timeout + simulation hooks) ------------------------

async function callBank(bankCode, route, body, { simulateTimeout } = {}) {
  const bank = BANK_REGISTRY[bankCode];
  if (!bank) {
    const e = new Error('UNKNOWN_BANK');
    e.reason = 'UNKNOWN_BANK';
    throw e;
  }
  // Demo hook: force a timeout to a real-looking endpoint.
  const timeout = simulateTimeout ? 1 : BANK_TIMEOUT_MS;
  try {
    const { data } = await axios.post(`${bank.endpoint}${route}`, body, {
      timeout,
    });
    return data;
  } catch (err) {
    if (err.code === 'ECONNABORTED') {
      const e = new Error('BANK_TIMEOUT');
      e.reason = 'BANK_TIMEOUT';
      throw e;
    }
    if (err.response) {
      const e = new Error(err.response.data?.error || 'BANK_DECLINED');
      e.reason = err.response.data?.error || 'BANK_DECLINED';
      e.status = err.response.status;
      throw e;
    }
    const e = new Error('BANK_UNREACHABLE');
    e.reason = 'BANK_UNREACHABLE';
    throw e;
  }
}

// Best-effort merchant notification (never blocks / fails the payment).
async function notifyMerchant(txnRef, status) {
  try {
    await axios.post(
      `${MERCHANT_URL}/payment/callback`,
      { txnRef, status },
      { timeout: 2000 }
    );
  } catch (e) {
    log.warn('merchant_callback_failed', { txnRef, reason: e.message });
  }
}

// ---- the payment flow ----------------------------------------------------

/**
 * Orchestrate a single payment across the two banks, driving the state machine
 * and reversing cleanly on any post-debit failure.
 */
async function processPayment({ payload, customerAccount, customerBankCode, simulate }) {
  const txnRef = payload.txnRef;
  const amountMinor = toMinor(payload.amount);
  const destBank = payload.bankCode;

  insertTxn.run({
    txn_ref: txnRef,
    merchant_id: payload.merchantId,
    amount: amountMinor,
    currency: CURRENCY,
    source_bank: customerBankCode,
    dest_bank: destBank,
    customer_account: customerAccount,
    merchant_account: payload.merchantAccount || 'UNKNOWN',
    status: STATES.INITIATED,
  });
  insertEvent.run(txnRef, STATES.INITIATED, 'Payment request received by switch');
  log.info('initiated', {
    txnRef,
    account: customerAccount,
    acctToken: tokenize(customerAccount),
    amount: payload.amount,
    route: `${customerBankCode} -> ${destBank}`,
  });

  let state = STATES.INITIATED;

  // 1) VALIDATED — signature + routing already checked by caller; record it.
  state = transition(
    txnRef,
    state,
    STATES.VALIDATED,
    'QR signature verified, amount validated server-side, banks resolved'
  );

  // 2) DEBIT the customer.
  if (simulate === 'DEBIT_FAIL') {
    transition(txnRef, state, STATES.FAILED, 'Simulated debit failure at customer bank');
    await notifyMerchant(txnRef, STATES.FAILED);
    return getTxn.get(txnRef);
  }
  try {
    await callBank(customerBankCode, '/debit', {
      txnRef,
      accountNo: customerAccount,
      amount: payload.amount,
    });
    state = transition(txnRef, state, STATES.DEBITED, `Debited ${customerBankCode}`);
  } catch (e) {
    transition(txnRef, state, STATES.FAILED, `Debit failed: ${e.reason || e.message}`);
    await notifyMerchant(txnRef, STATES.FAILED);
    return getTxn.get(txnRef);
  }

  // 3) CREDIT the merchant. Any failure here means money left the customer but
  //    never reached the merchant => we MUST reverse.
  try {
    if (simulate === 'CREDIT_FAIL') {
      const e = new Error('SIMULATED_CREDIT_FAILURE');
      e.reason = 'SIMULATED_CREDIT_FAILURE';
      throw e;
    }
    await callBank(
      destBank,
      '/credit',
      { txnRef, accountNo: payload.merchantAccount, amount: payload.amount },
      { simulateTimeout: simulate === 'TIMEOUT' }
    );
    state = transition(txnRef, state, STATES.CREDITED, `Credited ${destBank}`);
  } catch (e) {
    await reverse(txnRef, state, customerBankCode, customerAccount, payload.amount, e.reason || e.message);
    await notifyMerchant(txnRef, STATES.REVERSED);
    return getTxn.get(txnRef);
  }

  // 4) COMPLETED.
  transition(txnRef, state, STATES.COMPLETED, 'Payment settled to merchant');
  await notifyMerchant(txnRef, STATES.COMPLETED);
  return getTxn.get(txnRef);
}

/**
 * Reversal: refund the customer for a debit whose credit leg failed. The refund
 * uses the same txnRef (operation REVERSAL) so the bank treats it idempotently.
 */
async function reverse(txnRef, fromState, bankCode, accountNo, amount, reason) {
  transition(txnRef, fromState, STATES.REVERSING, `Credit failed (${reason}); reversing debit`);
  try {
    await callBank(bankCode, '/reverse', { txnRef, accountNo, amount });
    transition(txnRef, STATES.REVERSING, STATES.REVERSED, `Customer refunded (${reason})`);
  } catch (e) {
    // Refund itself failed — the worst case. Mark FAILED and flag for manual
    // intervention; in production this would page an operator / go to a queue.
    transition(txnRef, STATES.REVERSING, STATES.FAILED, `REVERSAL FAILED: ${e.reason || e.message} — manual intervention required`);
  }
}

// ---- routes --------------------------------------------------------------

app.get('/health', (_req, res) => res.json({ ok: true, service: 'switch' }));

app.get('/banks', (_req, res) =>
  res.json(Object.values(BANK_REGISTRY).map(({ code, name, status }) => ({ code, name, status })))
);

/**
 * POST /pay — the single entry point a customer app hits to pay.
 * Body: { qr?: base64String, payload?: object, customerAccount, customerBankCode, simulate? }
 */
app.post('/pay', async (req, res) => {
  const { qr, payload: rawPayload, customerAccount, customerBankCode, simulate } = req.body || {};

  // Decode the QR payload (accept either the base64 QR string or a raw object).
  let payload;
  try {
    payload = qr ? decodeQR(qr) : rawPayload;
  } catch (e) {
    return res.status(400).json({ error: 'MALFORMED_QR' });
  }
  if (!payload || !payload.txnRef) {
    return res.status(400).json({ error: 'MALFORMED_QR' });
  }
  if (!customerAccount || !customerBankCode) {
    return res.status(400).json({ error: 'MISSING_CUSTOMER_DETAILS' });
  }

  // ---- Idempotency: a retry of an already-seen txnRef is NOT reprocessed.
  const existing = getTxn.get(payload.txnRef);
  if (existing) {
    log.warn('duplicate_request', {
      txnRef: payload.txnRef,
      originalStatus: existing.status,
    });
    return res.json({
      duplicate: true,
      message: 'Transaction already processed; no second debit performed.',
      transaction: apiView(existing),
    });
  }

  // ---- Security gate: HMAC signature (tamper detection).
  const sig = verifyPayload(payload);
  if (!sig.valid) {
    log.warn('bad_signature', { txnRef: payload.txnRef, reason: sig.reason });
    return res.status(400).json({ error: 'QR_SIGNATURE_INVALID', reason: sig.reason });
  }

  // ---- Security gate: expiry (dynamic QR is single-use / time-boxed).
  if (payload.expiry && Date.now() > Number(payload.expiry)) {
    return res.status(400).json({ error: 'QR_EXPIRED' });
  }

  // ---- Server-side amount validation (never trust a client-supplied amount;
  //      the authoritative amount is the signed one inside the QR).
  if (!(Number(payload.amount) > 0)) {
    return res.status(400).json({ error: 'INVALID_AMOUNT' });
  }

  // ---- Routing: resolve source & destination banks via the registry.
  if (!BANK_REGISTRY[customerBankCode]) {
    return res.status(400).json({ error: 'UNKNOWN_SOURCE_BANK' });
  }
  if (!BANK_REGISTRY[payload.bankCode]) {
    return res.status(400).json({ error: 'UNKNOWN_DEST_BANK' });
  }

  try {
    const row = await processPayment({
      payload,
      customerAccount,
      customerBankCode,
      simulate,
    });
    const view = apiView(row);
    const ok = row.status === STATES.COMPLETED;
    return res.status(ok ? 200 : 402).json({
      ok,
      transaction: view,
    });
  } catch (e) {
    log.error('pay_unhandled', { txnRef: payload.txnRef, error: e.message });
    return res.status(500).json({ error: 'SWITCH_ERROR', detail: e.message });
  }
});

// List recent transactions (for the switch dashboard live feed).
app.get('/transactions', (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 50, 200);
  const rows = db
    .prepare('SELECT * FROM transactions ORDER BY created_at DESC, rowid DESC LIMIT ?')
    .all(limit);
  res.json(rows.map(apiView));
});

// One transaction + its full audit trail (state timeline).
app.get('/transactions/:txnRef', (req, res) => {
  const row = getTxn.get(req.params.txnRef);
  if (!row) return res.status(404).json({ error: 'NOT_FOUND' });
  res.json({
    ...apiView(row),
    events: getEvents.all(req.params.txnRef).map((e) => ({
      state: e.state,
      message: e.message,
      at: e.created_at,
    })),
  });
});

// Aggregate stats for the dashboard header.
app.get('/stats', (_req, res) => {
  const total = db.prepare('SELECT COUNT(*) c FROM transactions').get().c;
  const byStatus = db
    .prepare('SELECT status, COUNT(*) c FROM transactions GROUP BY status')
    .all()
    .reduce((acc, r) => ((acc[r.status] = r.c), acc), {});
  const completed = byStatus[STATES.COMPLETED] || 0;
  const failed = byStatus[STATES.FAILED] || 0;
  const reversed = byStatus[STATES.REVERSED] || 0;
  const settled = db
    .prepare(`SELECT COALESCE(SUM(amount),0) s FROM transactions WHERE status = ?`)
    .get(STATES.COMPLETED).s;
  res.json({
    total,
    completed,
    failed,
    reversed,
    inFlight: total - completed - failed - reversed,
    successRate: total ? Number(((completed / total) * 100).toFixed(1)) : 0,
    settledValue: toMajor(settled),
    currency: CURRENCY,
    byStatus,
  });
});

/**
 * GET /settlement — net positions per bank.
 *
 * Real interbank networks don't move central-bank money per transaction; they
 * net each participant's position and settle once (e.g. end of day). This
 * endpoint computes those net positions from completed transactions to make
 * the settlement concept tangible.
 */
app.get('/settlement', (_req, res) => {
  const rows = db
    .prepare(`SELECT source_bank, dest_bank, amount FROM transactions WHERE status = ?`)
    .all(STATES.COMPLETED);
  const positions = {};
  const bump = (bank, delta) => {
    positions[bank] = (positions[bank] || 0) + delta;
  };
  for (const r of rows) {
    bump(r.source_bank, -r.amount); // owes the network
    bump(r.dest_bank, +r.amount); // owed by the network
  }
  res.json({
    currency: CURRENCY,
    status: 'PENDING',
    window: 'Intraday (net settlement at end of day)',
    grossCount: rows.length,
    grossValue: toMajor(rows.reduce((s, r) => s + r.amount, 0)),
    positions: Object.entries(positions).map(([bank, minor]) => ({
      bank,
      name: BANK_REGISTRY[bank]?.name || bank,
      netPosition: toMajor(minor),
    })),
  });
});

app.listen(PORTS.SWITCH, () =>
  log.info('switch_listening', { port: PORTS.SWITCH })
);
