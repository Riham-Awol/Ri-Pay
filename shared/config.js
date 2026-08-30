'use strict';

/**
 * Central configuration shared by every service.
 *
 * In a real interbank network these values would live in a secure config
 * store / HSM. For this educational demo they are kept in one place so the
 * "switch" and its participant banks agree on ports, routing and the signing
 * secret used for QR payloads.
 */

// Secret used to HMAC-sign QR payloads. The merchant signs, the switch
// verifies. Override with an env var in anything resembling production.
const QR_SECRET =
  process.env.QR_SECRET || 'ripay-demo-hmac-secret-do-not-use-in-prod';

const CURRENCY = 'ETB';

// How long a dynamic QR is valid for (dynamic QR = single-use, expires).
const QR_TTL_SECONDS = Number(process.env.QR_TTL_SECONDS || 300); // 5 min

// How long the switch waits for a bank to respond before treating the leg
// as failed and reversing (reliability requirement).
const BANK_TIMEOUT_MS = Number(process.env.BANK_TIMEOUT_MS || 4000);

const PORTS = {
  SWITCH: 4000,
  BANK_A: 4001, // Customer Bank  (CB)
  BANK_B: 4002, // Merchant Bank  (MB)
  MERCHANT: 4003,
};

const HOST = process.env.SERVICE_HOST || 'localhost';
const url = (port) => `http://${HOST}:${port}`;

/**
 * Bank registry — the routing table at the heart of the switch.
 *
 * The switch never hardcodes bank business logic; it looks a participant up
 * by its bank code and forwards debit/credit requests to the registered
 * endpoint. N banks each need ONE connection to the switch instead of N x N
 * bilateral integrations. This is the interoperability story.
 */
const BANK_REGISTRY = {
  CB: {
    code: 'CB',
    name: 'Customer Bank',
    endpoint: url(PORTS.BANK_A),
    status: 'ACTIVE',
  },
  MB: {
    code: 'MB',
    name: 'Merchant Bank',
    endpoint: url(PORTS.BANK_B),
    status: 'ACTIVE',
  },
  // AB is registered but has no running instance — used to demonstrate that
  // the switch fails cleanly when routing to an unreachable participant.
  AB: {
    code: 'AB',
    name: 'Another Bank',
    endpoint: url(4009),
    status: 'ACTIVE',
  },
};

// The merchant in this demo (a cake shop) banks with the Merchant Bank.
const MERCHANT = {
  merchantId: 'M1001',
  name: 'RiPay Cake House',
  bankCode: 'MB',
  accountNo: 'MB-MERCHANT-001',
};

module.exports = {
  QR_SECRET,
  CURRENCY,
  QR_TTL_SECONDS,
  BANK_TIMEOUT_MS,
  PORTS,
  HOST,
  url,
  BANK_REGISTRY,
  MERCHANT,
  SWITCH_URL: url(PORTS.SWITCH),
  MERCHANT_URL: url(PORTS.MERCHANT),
};
