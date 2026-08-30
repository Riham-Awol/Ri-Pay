'use strict';

const path = require('path');
const fs = require('fs');
const express = require('express');
const cors = require('cors');
const axios = require('axios');
const { v4: uuidv4 } = require('uuid');
const QRCode = require('qrcode');
const Database = require('better-sqlite3');

const logger = require('../../shared/logger');
const {
  PORTS,
  MERCHANT,
  CURRENCY,
  QR_TTL_SECONDS,
  BANK_REGISTRY,
} = require('../../shared/config');
const { signPayload, encodeQR } = require('../../shared/crypto');
const { STATES } = require('../../shared/states');

const log = logger.make('merchant');

const dir = path.join(__dirname, 'data');
fs.mkdirSync(dir, { recursive: true });
const db = new Database(path.join(dir, 'merchant.sqlite'));
db.pragma('journal_mode = WAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS products (
    id        INTEGER PRIMARY KEY,
    name      TEXT NOT NULL,
    emoji     TEXT,
    price     INTEGER NOT NULL,          -- minor units
    inventory INTEGER NOT NULL,
    sold      INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS sales (
    txn_ref    TEXT PRIMARY KEY,
    items      TEXT NOT NULL,            -- JSON [{id,name,qty,price}]
    amount     INTEGER NOT NULL,
    status     TEXT NOT NULL,            -- PENDING | COMPLETED | FAILED | REVERSED
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    settled_at TEXT
  );
`);

// Seed the cake shop catalogue (idempotent).
const seedProduct = db.prepare(
  `INSERT OR IGNORE INTO products (id, name, emoji, price, inventory)
   VALUES (@id, @name, @emoji, @price, @inventory)`
);
[
  { id: 1, name: 'Chocolate Cake', emoji: '🍫', price: 250, inventory: 20 },
  { id: 2, name: 'Red Velvet Slice', emoji: '🍰', price: 120, inventory: 40 },
  { id: 3, name: 'Cheesecake', emoji: '🧀', price: 180, inventory: 25 },
  { id: 4, name: 'Croissant', emoji: '🥐', price: 60, inventory: 60 },
  { id: 5, name: 'Cupcake', emoji: '🧁', price: 45, inventory: 80 },
  { id: 6, name: 'Doughnut', emoji: '🍩', price: 40, inventory: 50 },
].forEach((p) =>
  seedProduct.run({ ...p, price: Math.round(p.price * 100) })
);

const toMajor = (m) => Math.round(m) / 100;

// ---- statements ----
const listProducts = db.prepare('SELECT * FROM products ORDER BY id');
const getProduct = db.prepare('SELECT * FROM products WHERE id = ?');
const insertSale = db.prepare(
  `INSERT INTO sales (txn_ref, items, amount, status) VALUES (?, ?, ?, ?)`
);
const getSale = db.prepare('SELECT * FROM sales WHERE txn_ref = ?');
const setSaleStatus = db.prepare(
  `UPDATE sales SET status = ?, settled_at = datetime('now') WHERE txn_ref = ?`
);
const decInventory = db.prepare(
  'UPDATE products SET inventory = inventory - ?, sold = sold + ? WHERE id = ?'
);

const app = express();
app.use(cors());
app.use(express.json());

app.get('/health', (_req, res) => res.json({ ok: true, service: 'merchant' }));

app.get('/merchant', (_req, res) =>
  res.json({
    ...MERCHANT,
    bankName: BANK_REGISTRY[MERCHANT.bankCode]?.name,
    currency: CURRENCY,
  })
);

app.get('/products', (_req, res) =>
  res.json(
    listProducts.all().map((p) => ({
      id: p.id,
      name: p.name,
      emoji: p.emoji,
      price: toMajor(p.price),
      inventory: p.inventory,
      sold: p.sold,
    }))
  )
);

/**
 * POST /qr/generate — create a DYNAMIC QR for a specific sale.
 *
 * Dynamic (vs static) QR encodes merchantId + amount + a unique txnRef + expiry
 * + HMAC signature. It is single-use and tamper-evident — the interview-grade
 * choice. Body: { items: [{ id, qty }] }  (or { amount } for an ad-hoc charge).
 */
app.post('/qr/generate', async (req, res) => {
  const { items = [], amount: adhocAmount } = req.body || {};

  let amountMinor = 0;
  const lineItems = [];
  if (items.length) {
    for (const it of items) {
      const p = getProduct.get(it.id);
      const qty = Number(it.qty) || 0;
      if (!p || qty <= 0) continue;
      if (qty > p.inventory) {
        return res.status(409).json({ error: 'OUT_OF_STOCK', product: p.name });
      }
      amountMinor += p.price * qty;
      lineItems.push({ id: p.id, name: p.name, emoji: p.emoji, qty, price: toMajor(p.price) });
    }
  } else if (adhocAmount > 0) {
    amountMinor = Math.round(adhocAmount * 100);
    lineItems.push({ name: 'Custom charge', qty: 1, price: toMajor(amountMinor) });
  }

  if (amountMinor <= 0) {
    return res.status(400).json({ error: 'EMPTY_ORDER' });
  }

  const txnRef = uuidv4();
  const expiry = Date.now() + QR_TTL_SECONDS * 1000;

  // The signed payload that lives inside the QR image.
  const payload = signPayload({
    merchantId: MERCHANT.merchantId,
    merchantName: MERCHANT.name,
    merchantAccount: MERCHANT.accountNo,
    bankCode: MERCHANT.bankCode,
    amount: toMajor(amountMinor),
    currency: CURRENCY,
    txnRef,
    expiry,
  });

  const encoded = encodeQR(payload);
  const qrImage = await QRCode.toDataURL(encoded, { margin: 1, width: 260 });

  insertSale.run(txnRef, JSON.stringify(lineItems), amountMinor, 'PENDING');
  log.info('qr_generated', { txnRef, amount: toMajor(amountMinor), items: lineItems.length });

  res.json({
    txnRef,
    amount: toMajor(amountMinor),
    currency: CURRENCY,
    items: lineItems,
    expiry,
    expiresInSeconds: QR_TTL_SECONDS,
    qrPayload: encoded, // base64 string (what a scanner decodes)
    qrImage, // data URL for <img>
    payloadPreview: payload, // shown in UI to explain the signed fields
  });
});

/**
 * POST /payment/callback — called by the SWITCH when a payment reaches a
 * terminal state. On COMPLETED we finalize the sale and decrement inventory.
 */
app.post('/payment/callback', (req, res) => {
  const { txnRef, status } = req.body || {};
  const sale = getSale.get(txnRef);
  if (!sale) return res.status(404).json({ error: 'SALE_NOT_FOUND' });

  if (sale.status !== 'PENDING') {
    return res.json({ ok: true, note: 'already finalized' });
  }

  if (status === STATES.COMPLETED) {
    const finalize = db.transaction(() => {
      const items = JSON.parse(sale.items);
      for (const it of items) {
        if (it.id) decInventory.run(it.qty, it.qty, it.id);
      }
      setSaleStatus.run('COMPLETED', txnRef);
    });
    finalize();
    log.info('sale_completed', { txnRef, amount: toMajor(sale.amount) });
  } else {
    setSaleStatus.run(status === STATES.REVERSED ? 'REVERSED' : 'FAILED', txnRef);
    log.warn('sale_not_completed', { txnRef, status });
  }
  res.json({ ok: true });
});

// Recent sales feed.
app.get('/sales', (_req, res) => {
  const rows = db.prepare('SELECT * FROM sales ORDER BY created_at DESC LIMIT 50').all();
  res.json(
    rows.map((s) => ({
      txnRef: s.txn_ref,
      items: JSON.parse(s.items),
      amount: toMajor(s.amount),
      status: s.status,
      createdAt: s.created_at,
      settledAt: s.settled_at,
    }))
  );
});

/**
 * GET /dashboard — everything the merchant screen needs:
 * daily income, units sold, inventory, recent payments, and the live balance
 * of the merchant's settlement account fetched from the Merchant Bank.
 */
app.get('/dashboard', async (_req, res) => {
  const products = listProducts.all();
  const completed = db
    .prepare(`SELECT * FROM sales WHERE status = 'COMPLETED'`)
    .all();
  const today = new Date().toISOString().slice(0, 10);
  const todaySales = completed.filter((s) => (s.created_at || '').startsWith(today));

  // Live merchant balance from the Merchant Bank (interoperability in action:
  // the merchant service does not hold balances, the bank does).
  let bankBalance = null;
  try {
    const { data } = await axios.get(
      `${BANK_REGISTRY[MERCHANT.bankCode].endpoint}/accounts/${MERCHANT.accountNo}`,
      { timeout: 2000 }
    );
    bankBalance = data.balance;
  } catch (e) {
    log.warn('bank_balance_unavailable', { reason: e.message });
  }

  res.json({
    merchant: { ...MERCHANT, bankName: BANK_REGISTRY[MERCHANT.bankCode]?.name },
    currency: CURRENCY,
    bankBalance,
    dailyIncome: toMajor(todaySales.reduce((s, x) => s + x.amount, 0)),
    dailyOrders: todaySales.length,
    totalIncome: toMajor(completed.reduce((s, x) => s + x.amount, 0)),
    totalOrders: completed.length,
    unitsSold: products.reduce((s, p) => s + p.sold, 0),
    inventory: products.map((p) => ({
      id: p.id,
      name: p.name,
      emoji: p.emoji,
      price: toMajor(p.price),
      inventory: p.inventory,
      sold: p.sold,
    })),
  });
});

app.listen(PORTS.MERCHANT, () =>
  log.info('merchant_listening', { port: PORTS.MERCHANT })
);
