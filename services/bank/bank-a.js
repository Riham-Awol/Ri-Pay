'use strict';

// Customer Bank (CB) — where the paying customers hold their accounts.
const path = require('path');
const { createBank } = require('./createBank');
const { PORTS } = require('../../shared/config');

const bank = createBank({
  code: 'CB',
  name: 'Customer Bank',
  dbFile: path.join(__dirname, 'data', 'bank-cb.sqlite'),
  seedAccounts: [
    { accountNo: 'CB-1001', holder: 'Abebe Bikila', balance: 1000.0 },
    { accountNo: 'CB-1002', holder: 'Meron Tesfaye', balance: 500.0 },
    { accountNo: 'CB-1003', holder: 'Dawit Alemu', balance: 2500.0 },
  ],
});

bank.listen(PORTS.BANK_A);
