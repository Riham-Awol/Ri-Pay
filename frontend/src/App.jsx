import React, { useState } from 'react';
import CustomerView from './views/CustomerView.jsx';
import MerchantView from './views/MerchantView.jsx';
import SwitchView from './views/SwitchView.jsx';

const TABS = [
  { id: 'customer', label: 'Customer App', icon: '📱' },
  { id: 'merchant', label: 'Merchant', icon: '🎂' },
  { id: 'switch', label: 'Switch Ops', icon: '🔀' },
];

export default function App() {
  const [tab, setTab] = useState('customer');
  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <div className="logo">🔀</div>
          <div>
            <h1>RiPay · InterBank QR</h1>
            <p>Interoperable QR merchant payments through a central switch</p>
          </div>
        </div>
        <nav className="tabs">
          {TABS.map((t) => (
            <button
              key={t.id}
              className={`tab ${tab === t.id ? 'active' : ''}`}
              onClick={() => setTab(t.id)}
            >
              <span>{t.icon}</span>
              {t.label}
            </button>
          ))}
        </nav>
      </header>

      {tab === 'customer' && <CustomerView />}
      {tab === 'merchant' && <MerchantView />}
      {tab === 'switch' && <SwitchView />}
    </div>
  );
}
