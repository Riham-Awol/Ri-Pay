'use strict';

const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

const dir = path.join(__dirname, 'data');
fs.mkdirSync(dir, { recursive: true });

const db = new Database(path.join(dir, 'switch.sqlite'));
db.pragma('journal_mode = WAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS transactions (
    txn_ref          TEXT PRIMARY KEY,
    merchant_id      TEXT NOT NULL,
    amount           INTEGER NOT NULL,          -- minor units
    currency         TEXT NOT NULL DEFAULT 'ETB',
    source_bank      TEXT NOT NULL,
    dest_bank        TEXT NOT NULL,
    customer_account TEXT NOT NULL,
    merchant_account TEXT NOT NULL,
    status           TEXT NOT NULL,
    failure_reason   TEXT,
    retries          INTEGER NOT NULL DEFAULT 0,
    created_at       TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at       TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS transaction_events (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    txn_ref    TEXT NOT NULL,
    state      TEXT NOT NULL,
    message    TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now','subsec'))
  );

  CREATE INDEX IF NOT EXISTS idx_events_ref ON transaction_events(txn_ref);
`);

module.exports = db;
