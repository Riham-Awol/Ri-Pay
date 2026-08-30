'use strict';

// Merchant Bank (MB) — holds the cake shop's settlement account.
const path = require('path');
const { createBank } = require('./createBank');
const { PORTS, MERCHANT } = require('../../shared/config');

const bank = createBank({
  code: 'MB',
  name: 'Merchant Bank',
  dbFile: path.join(__dirname, 'data', 'bank-mb.sqlite'),
  seedAccounts: [
    { accountNo: MERCHANT.accountNo, holder: MERCHANT.name, balance: 0.0 },
  ],
});

bank.listen(PORTS.BANK_B);
