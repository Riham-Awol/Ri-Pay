'use strict';

const crypto = require('crypto');
const { QR_SECRET } = require('./config');

/**
 * Security helpers.
 *
 * PCI-DSS thinking applied to a demo:
 *  - QR payloads are HMAC-SHA256 signed so a tampered amount is rejected.
 *  - Signature comparison is constant-time (timingSafeEqual) to avoid
 *    leaking information through timing.
 *  - Account identifiers are masked in logs and tokenized (hashed) for audit
 *    correlation so we never persist/emit raw identifiers in the clear.
 */

// Deterministic JSON so signing/verifying always sees the same byte string,
// regardless of key insertion order.
function canonical(obj) {
  const keys = Object.keys(obj)
    .filter((k) => k !== 'signature')
    .sort();
  const ordered = {};
  for (const k of keys) ordered[k] = obj[k];
  return JSON.stringify(ordered);
}

function hmac(data, secret = QR_SECRET) {
  return crypto.createHmac('sha256', secret).update(data).digest('hex');
}

/**
 * Sign a QR payload. Returns a new object with a `signature` field.
 * The signature covers merchantId, bankCode, amount, txnRef, expiry, nonce —
 * so none of them can be altered without detection.
 */
function signPayload(payload) {
  const signature = hmac(canonical(payload));
  return { ...payload, signature };
}

/**
 * Verify a signed payload. Returns { valid, reason }.
 * Uses timingSafeEqual for the comparison.
 */
function verifyPayload(payload) {
  if (!payload || typeof payload !== 'object') {
    return { valid: false, reason: 'MALFORMED_PAYLOAD' };
  }
  const { signature } = payload;
  if (!signature) return { valid: false, reason: 'MISSING_SIGNATURE' };

  const expected = hmac(canonical(payload));
  const a = Buffer.from(String(signature), 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return { valid: false, reason: 'BAD_SIGNATURE' };
  if (!crypto.timingSafeEqual(a, b)) {
    return { valid: false, reason: 'BAD_SIGNATURE' };
  }
  return { valid: true };
}

// Base64 encode/decode of the JSON payload that goes inside the QR image.
function encodeQR(signedPayload) {
  return Buffer.from(JSON.stringify(signedPayload), 'utf8').toString('base64');
}

function decodeQR(b64) {
  const json = Buffer.from(String(b64).trim(), 'base64').toString('utf8');
  return JSON.parse(json);
}

// Mask an account identifier for display / logs: keep prefix + last 3.
function maskAccount(accountNo) {
  const s = String(accountNo || '');
  if (s.length <= 4) return '****';
  return `${s.slice(0, 3)}***${s.slice(-3)}`;
}

// Tokenize an identifier for audit correlation without storing it raw.
function tokenize(id) {
  return hmac(String(id)).slice(0, 16);
}

module.exports = {
  signPayload,
  verifyPayload,
  encodeQR,
  decodeQR,
  maskAccount,
  tokenize,
  hmac,
};
