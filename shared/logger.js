'use strict';

const { maskAccount } = require('./crypto');

/**
 * Tiny structured logger that masks sensitive identifiers.
 *
 * Rule: never log raw account numbers / PII in plaintext. Any field whose key
 * looks account-ish is masked before it hits the log stream.
 */
const SENSITIVE = /account|acct|pan|card/i;

function scrub(meta) {
  if (!meta || typeof meta !== 'object') return meta;
  const out = {};
  for (const [k, v] of Object.entries(meta)) {
    out[k] = SENSITIVE.test(k) && typeof v === 'string' ? maskAccount(v) : v;
  }
  return out;
}

function make(service) {
  const emit = (level, msg, meta) => {
    const line = {
      t: new Date().toISOString(),
      svc: service,
      level,
      msg,
      ...(meta ? scrub(meta) : {}),
    };
    // eslint-disable-next-line no-console
    console.log(JSON.stringify(line));
  };
  return {
    info: (msg, meta) => emit('info', msg, meta),
    warn: (msg, meta) => emit('warn', msg, meta),
    error: (msg, meta) => emit('error', msg, meta),
  };
}

module.exports = { make };
