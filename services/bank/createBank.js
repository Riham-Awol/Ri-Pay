'use strict';

const path = require('path');
const fs = require('fs');
const express = require('express');
const cors = require('cors');
const Database = require('better-sqlite3');

const logger = require('../../shared/logger');
const { maskAccount, tokenize } = require('../../shared/crypto');

/**
 * Bank service factory.
 *
 * Each participant bank is a *separate process* with its own database, exposing
 * debit / credit endpoints to the switch. This is where real-money-safety lives:
 *
 *  - Balance checks and updates happen inside a single SQLite transaction opened
 *    with BEGIN IMMEDIATE, so two concurrent payments against the same account
 *    can never both "see" the old balance and overspend (row-lock semantics).
 *  - Every operation is idempotent on (txn_ref, operation): a network retry of
 *    the same debit does not debit twice.
 *  - Every movement is written to an immutable ledger for audit.
 */
function createBank({ code, name, dbFile, seedAccounts = [] }) {
  const log = logger.make(`bank:${code}`);
  fs.mkdirSync(path.dirname(dbFile), { recursive: true });
  const db = new Database(dbFile);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  db.exec(`
    CREATE TABLE IF NOT EXISTS accounts (
      account_no   TEXT PRIMARY KEY,
      holder       TEXT NOT NULL,
      balance      INTEGER NOT NULL,          -- stored in minor units (cents)
      currency     TEXT NOT NULL DEFAULT 'ETB',
      status       TEXT NOT NULL DEFAULT 'ACTIVE',
      created_at   TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS ledger (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      txn_ref      TEXT NOT NULL,
      operation    TEXT NOT NULL,             -- DEBIT | CREDIT | REVERSAL
      account_no   TEXT NOT NULL,
      amount       INTEGER NOT NULL,
      balance_after INTEGER NOT NULL,
      created_at   TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (txn_ref, operation)             -- idempotency key
    );
  `);

  // Seed demo accounts (idempotent — only inserts if missing).
  const insertAccount = db.prepare(
    `INSERT OR IGNORE INTO accounts (account_no, holder, balance, currency)
     VALUES (@account_no, @holder, @balance, @currency)`
  );
  for (const a of seedAccounts) {
    insertAccount.run({
      account_no: a.accountNo,
      holder: a.holder,
      balance: Math.round(a.balance * 100),
      currency: a.currency || 'ETB',
    });
  }

  // ---- Prepared statements ----
  const getAccount = db.prepare('SELECT * FROM accounts WHERE account_no = ?');
  const findLedger = db.prepare(
    'SELECT * FROM ledger WHERE txn_ref = ? AND operation = ?'
  );
  const updateBalance = db.prepare(
    'UPDATE accounts SET balance = ? WHERE account_no = ?'
  );
  const insertLedger = db.prepare(
    `INSERT INTO ledger (txn_ref, operation, account_no, amount, balance_after)
     VALUES (@txn_ref, @operation, @account_no, @amount, @balance_after)`
  );

  const toMajor = (minor) => Math.round(minor) / 100;

  /**
   * Atomic money movement. `sign` is -1 for a debit, +1 for a credit/reversal.
   * The whole check-and-update runs inside one IMMEDIATE transaction so the row
   * is locked for the duration — concurrent movements serialize instead of
   * racing on a stale balance.
   */
  function move({ txnRef, operation, accountNo, amountMinor, sign, enforceFunds }) {
    const runTxn = db.transaction(() => {
      // Idempotency: same (txnRef, operation) already applied -> return as-is.
      const existing = findLedger.get(txnRef, operation);
      if (existing) {
        const acct = getAccount.get(accountNo);
        return {
          duplicate: true,
          balance: toMajor(acct ? acct.balance : existing.balance_after),
        };
      }

      const acct = getAccount.get(accountNo);
      if (!acct) throw httpError(404, 'ACCOUNT_NOT_FOUND');
      if (acct.status !== 'ACTIVE') throw httpError(409, 'ACCOUNT_INACTIVE');

      if (sign < 0 && enforceFunds && acct.balance < amountMinor) {
        throw httpError(402, 'INSUFFICIENT_FUNDS');
      }

      const newBalance = acct.balance + sign * amountMinor;
      updateBalance.run(newBalance, accountNo);
      insertLedger.run({
        txn_ref: txnRef,
        operation,
        account_no: accountNo,
        amount: amountMinor,
        balance_after: newBalance,
      });
      return { duplicate: false, balance: toMajor(newBalance) };
    });
    // .immediate() => BEGIN IMMEDIATE: acquire the write lock up front so
    // concurrent movements against the same account serialize.
    return runTxn.immediate();
  }

  function httpError(status, codeStr) {
    const e = new Error(codeStr);
    e.status = status;
    e.code = codeStr;
    return e;
  }

  // ---- HTTP API ----
  const app = express();
  app.use(cors());
  app.use(express.json());

  app.get('/health', (_req, res) =>
    res.json({ ok: true, bank: code, name })
  );

  // List accounts (balances shown for the demo UI; account numbers masked).
  app.get('/accounts', (_req, res) => {
    const rows = db.prepare('SELECT * FROM accounts ORDER BY created_at').all();
    res.json(
      rows.map((r) => ({
        accountNo: r.account_no,
        maskedAccountNo: maskAccount(r.account_no),
        holder: r.holder,
        balance: toMajor(r.balance),
        currency: r.currency,
        status: r.status,
      }))
    );
  });

  app.get('/accounts/:accountNo', (req, res) => {
    const r = getAccount.get(req.params.accountNo);
    if (!r) return res.status(404).json({ error: 'ACCOUNT_NOT_FOUND' });
    res.json({
      accountNo: r.account_no,
      maskedAccountNo: maskAccount(r.account_no),
      holder: r.holder,
      balance: toMajor(r.balance),
      currency: r.currency,
      status: r.status,
    });
  });

  // Ledger for an account (audit view).
  app.get('/accounts/:accountNo/ledger', (req, res) => {
    const rows = db
      .prepare(
        'SELECT * FROM ledger WHERE account_no = ? ORDER BY id DESC LIMIT 50'
      )
      .all(req.params.accountNo);
    res.json(
      rows.map((r) => ({
        txnRef: r.txn_ref,
        operation: r.operation,
        amount: toMajor(r.amount),
        balanceAfter: toMajor(r.balance_after),
        createdAt: r.created_at,
      }))
    );
  });

  function handleMovement(operation, sign, enforceFunds) {
    return (req, res) => {
      const { txnRef, accountNo, amount } = req.body || {};
      if (!txnRef || !accountNo || !(amount > 0)) {
        return res.status(400).json({ error: 'INVALID_REQUEST' });
      }
      try {
        const result = move({
          txnRef,
          operation,
          accountNo,
          amountMinor: Math.round(amount * 100),
          sign,
          enforceFunds,
        });
        log.info(`${operation.toLowerCase()}_ok`, {
          txnRef,
          account: accountNo, // masked by logger
          acctToken: tokenize(accountNo),
          amount,
          duplicate: result.duplicate,
        });
        res.json({ ok: true, bank: code, operation, ...result });
      } catch (e) {
        log.warn(`${operation.toLowerCase()}_fail`, {
          txnRef,
          account: accountNo,
          reason: e.code || e.message,
        });
        res.status(e.status || 500).json({ error: e.code || 'BANK_ERROR' });
      }
    };
  }

  // Debit the customer's account (enforces sufficient funds).
  app.post('/debit', handleMovement('DEBIT', -1, true));
  // Credit the merchant's account.
  app.post('/credit', handleMovement('CREDIT', +1, false));
  // Reversal = refund a previously debited customer (distinct operation so it
  // has its own idempotency key and can co-exist with the original debit).
  app.post('/reverse', handleMovement('REVERSAL', +1, false));

  return {
    app,
    listen(port) {
      return app.listen(port, () =>
        log.info('bank_listening', { port, bank: code, name })
      );
    },
  };
}

module.exports = { createBank };
