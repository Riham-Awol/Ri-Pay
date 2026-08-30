import React from 'react';
import { time } from './common.jsx';

// Render the transaction state machine as a vertical timeline.
const FAIL_STATES = new Set(['FAILED']);
const WARN_STATES = new Set(['REVERSING', 'REVERSED']);

export default function StateTimeline({ events = [] }) {
  if (!events.length) return <div className="muted">No events.</div>;
  return (
    <div className="timeline">
      {events.map((e, i) => {
        const cls = FAIL_STATES.has(e.state)
          ? 'fail'
          : WARN_STATES.has(e.state)
          ? 'warn'
          : 'done';
        const icon = cls === 'fail' ? '✕' : cls === 'warn' ? '↩' : '✓';
        return (
          <div key={i}>
            <div className={`tl-item ${cls}`}>
              <div className="tl-dot">{icon}</div>
              <div className="tl-body">
                <div className="tl-state">{e.state}</div>
                {e.message && <div className="tl-msg">{e.message}</div>}
                <div className="tl-time">{time(e.at || e.created_at)}</div>
              </div>
            </div>
            {i < events.length - 1 && <div className="tl-line" />}
          </div>
        );
      })}
    </div>
  );
}
