<div align="center">

# RiPay

**Interoperable QR merchant payment system: a customer from any bank scans a merchant's QR and pays in real time through a central switch.**

![React](https://img.shields.io/badge/React-20232A?style=flat-square&logo=react&logoColor=white) ![Vite](https://img.shields.io/badge/Vite-646CFF?style=flat-square&logo=vite&logoColor=white) ![Node.js](https://img.shields.io/badge/Node.js-339933?style=flat-square&logo=nodedotjs&logoColor=white) ![Express](https://img.shields.io/badge/Express-000000?style=flat-square&logo=express&logoColor=white) ![SQLite](https://img.shields.io/badge/SQLite-003B57?style=flat-square&logo=sqlite&logoColor=white)

</div>

---
> An **interoperable QR merchant payment system**: a customer from *any* bank
> scans a merchant's QR and pays in real time, with a central **switch** routing
> the transaction between the customer's bank and the merchant's bank — modeling
> how a national switch (e.g. EthSwitch) enables cross‑bank interoperability.

This is an educational model, not a production banking network. It exists to
demonstrate the architecture, reliability and transaction‑processing concepts of
a central payment switch.

---

## The 60‑second pitch

A merchant (a cake shop) generates a **dynamic QR** containing the merchant ID,
bank code, amount, a unique transaction reference, an expiry and an **HMAC
signature**. A customer at a *different* bank scans it. The request goes to the
**switch**, which verifies the QR, checks idempotency, resolves the source and
destination banks from a routing registry, then debits the customer's bank and
credits the merchant's bank. The payment is modeled as an explicit **state
machine** — `INITIATED → VALIDATED → DEBITED → CREDITED → COMPLETED`. If the
debit succeeds but the credit fails, the switch automatically **reverses** to
refund the customer, so money never vanishes. Idempotency on the transaction
reference means a network retry can never debit twice.

---

## Architecture

```
                        ┌─────────────────────┐
                        │   Customer Web App  │  React (bank wallet)
                        │   scan QR · confirm │
                        └──────────┬──────────┘
                                   │  POST /pay (signed QR)
                                   ▼
                        ┌─────────────────────┐
                        │    PAYMENT SWITCH    │  :4000
                        │  • HMAC verify       │
                        │  • Idempotency       │
                        │  • Route by bankCode │
                        │  • State machine     │
                        │  • Timeout handling  │
                        │  • Reversal          │
                        │  • Audit trail       │
                        │  • Net settlement    │
                        └───────┬──────────┬───┘
                       /debit   │          │   /credit
                                ▼          ▼
                   ┌──────────────┐   ┌──────────────┐
                   │ CUSTOMER BANK│   │ MERCHANT BANK│
                   │   (CB) :4001 │   │   (MB) :4002 │
                   │ balances,    │   │ balances,    │
                   │ debit/credit │   │ debit/credit │
                   │ row‑locking  │   │ row‑locking  │
                   └──────────────┘   └──────▲───────┘
                                             │ balance
                        ┌────────────────────┴┐
                        │   MERCHANT SERVICE   │  :4003
                        │  cake shop · QR gen  │
                        │  dashboard · callback│
                        └──────────────────────┘
```

Four independent Node/Express processes + a React (Vite) front end with three
screens (Customer wallet, Merchant dashboard, Switch operations).

### Why a central switch? (interoperability)

Without a switch, every bank needs a bilateral integration with every other bank
— **N×N** connections. With a switch, each bank integrates **once**:

```
   Bank A ─┐
   Bank B ─┤
   Bank C ─┼──►  SWITCH   ← N banks, N connections (not N×N)
   Bank D ─┤
   Bank E ─┘
```

---

## Transaction lifecycle (the state machine)

Every payment is a sequence of **persisted state transitions**, not a single
success/fail flag. Illegal transitions are rejected by the switch.

```
 Happy path:   INITIATED → VALIDATED → DEBITED → CREDITED → COMPLETED

 Credit fails: INITIATED → VALIDATED → DEBITED → REVERSING → REVERSED
                                       (customer automatically refunded)

 Early fail:   INITIATED → VALIDATED → FAILED        (e.g. insufficient funds)
```

Each transition is written to a `transaction_events` audit log with a timestamp,
so any transaction can be traced end‑to‑end in the Switch dashboard.

---

## Reliability & correctness features

| Concern            | How it's handled |
|--------------------|------------------|
| **Idempotency**    | Every txn carries a unique `txnRef`. A repeat request is detected by the switch and returns the original result — **no second debit**. Banks are also idempotent per `(txnRef, operation)`. |
| **Reversal**       | If debit succeeds but credit fails (or times out), the switch runs a compensating **reversal** to refund the customer. |
| **Timeouts**       | Bank calls have a timeout. If a bank doesn't respond, the leg fails and the switch reverses cleanly rather than hanging. |
| **Concurrency**    | Balance check + update happen inside a single `BEGIN IMMEDIATE` SQLite transaction (row‑lock). Two concurrent payments on one account can't both spend the same balance. |
| **Money in cents** | Balances are stored in minor units (integers) to avoid floating‑point drift. |

## Security (PCI‑DSS‑aligned thinking)

- **HMAC‑signed QR** — the payload (merchantId, amount, txnRef, expiry…) is
  signed with HMAC‑SHA256. A tampered amount fails verification (constant‑time
  comparison via `timingSafeEqual`).
- **QR expiry** — dynamic QRs are time‑boxed and single‑use; expired QRs are
  rejected by the switch.
- **Server‑side amount validation** — the authoritative amount is the *signed*
  one inside the QR; the client‑supplied amount is never trusted.
- **No sensitive data in plaintext** — account numbers are **masked** in API
  responses and **masked/tokenized** in logs (never logged raw).

## Settlement (domain maturity)

Real interbank networks don't move central‑bank money per transaction; they
**net** each participant's position and settle once (e.g. end of day). The
`/settlement` endpoint and the Switch dashboard compute those net positions from
completed transactions to make the concept tangible.

---

## Running it

```bash
# 1) install (root = backend, then frontend)
npm run install:all

# 2) start the 4 backend services (bank A, bank B, switch, merchant)
npm run backend

# 3) in another terminal, start the React front end
npm run frontend      # http://localhost:5173

# …or run everything at once:
npm run dev
```

Then open **http://localhost:5173** and use the three tabs.

### Try the demo flow
1. **Merchant** tab → add cakes → **Generate Dynamic QR**.
2. **Customer** tab → **Load latest merchant QR** (or scan with camera) →
   **Confirm & Pay**. Watch the state timeline.
3. Press **Confirm & Pay** again → **idempotency**: flagged as a duplicate, no
   second debit.
4. Generate a new QR, on the Customer tab pick **"Merchant‑bank credit fails →
   reversal"**, and pay → watch the **automatic reversal / refund**.
5. **Switch Ops** tab → live transactions, click any row for its state machine,
   plus net settlement and the routing registry.

### Automated tests

```bash
npm run backend        # in one terminal
npm run smoke          # in another — 10 assertions across the whole flow
```

Covers: happy path, idempotent retry, HMAC tamper rejection, credit‑failure
reversal, and insufficient funds.

---

## Ports

| Service        | Port | Bank code |
|----------------|------|-----------|
| Switch         | 4000 | —         |
| Customer Bank  | 4001 | CB        |
| Merchant Bank  | 4002 | MB        |
| Merchant       | 4003 | —         |
| Front end (Vite)| 5173| —         |

## API reference (selected)

**Switch**
- `POST /pay` — `{ qr, customerAccount, customerBankCode, simulate? }` → runs the payment
- `GET  /transactions` · `GET /transactions/:ref` (with audit trail)
- `GET  /stats` · `GET /settlement` · `GET /banks`

**Bank (CB / MB)**
- `POST /debit` · `POST /credit` · `POST /reverse` — `{ txnRef, accountNo, amount }` (idempotent)
- `GET  /accounts` · `GET /accounts/:no` · `GET /accounts/:no/ledger`

**Merchant**
- `POST /qr/generate` — `{ items:[{id,qty}] }` → signed dynamic QR + image
- `POST /payment/callback` — called by the switch on a terminal state
- `GET  /dashboard` · `GET /products` · `GET /sales`

---

## What I'd add to scale to millions of txns

- A **message queue** in front of the switch and **async settlement**.
- **Horizontal scaling** of the (stateless) switch behind a load balancer.
- A real datastore with partitioning; the state machine + idempotency keys are
  already the right primitives for at‑least‑once delivery.

## Tech

Node + Express · better‑sqlite3 (row‑locking transactions) · `qrcode` · `uuid` ·
`crypto` HMAC · React + Vite · `html5-qrcode` for optional camera scanning.

## Data model

- **Bank**: `accounts(account_no, holder, balance, currency, status)`,
  `ledger(txn_ref, operation, account_no, amount, balance_after)` — unique on
  `(txn_ref, operation)` for idempotency.
- **Switch**: `transactions(txn_ref, merchant_id, amount, source_bank,
  dest_bank, …, status)`, `transaction_events(txn_ref, state, message, at)`.
- **Merchant**: `products(…, inventory, sold)`, `sales(txn_ref, items, amount, status)`.

> Static vs dynamic QR: a **static** QR encodes only the merchant ID (customer
> types the amount, printed once). A **dynamic** QR encodes merchant ID + amount
> + unique reference + expiry + signature, generated per sale — more secure, and
> the one built here.

---

## 👩‍💻 Author

**Riham Awol**: Full-Stack Developer

[![GitHub](https://img.shields.io/badge/GitHub-Riham--Awol-181717?style=flat-square&logo=github)](https://github.com/Riham-Awol) [![Portfolio](https://img.shields.io/badge/Portfolio-Visit-E11D48?style=flat-square&logo=googlechrome&logoColor=white)](https://portfolio-psi-five-pybfliaesh.vercel.app)
