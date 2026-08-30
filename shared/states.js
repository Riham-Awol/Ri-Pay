'use strict';

/**
 * The transaction lifecycle, modeled as an explicit state machine rather than
 * a single "success/fail" flag. This is the strongest talking point of the
 * project: every payment is a sequence of persisted state transitions, so an
 * interrupted payment is never left in an ambiguous state.
 *
 *   INITIATED -> VALIDATED -> DEBITED -> CREDITED -> COMPLETED
 *
 * Failure branches:
 *   ... DEBITED -> (credit fails) -> REVERSING -> REVERSED  (customer refunded)
 *   ... any step -> FAILED
 */

const STATES = {
  INITIATED: 'INITIATED',
  VALIDATED: 'VALIDATED',
  DEBITED: 'DEBITED',
  CREDITED: 'CREDITED',
  COMPLETED: 'COMPLETED',
  REVERSING: 'REVERSING',
  REVERSED: 'REVERSED',
  FAILED: 'FAILED',
};

// Terminal states — a transaction that reaches one of these is finished.
const TERMINAL = new Set([STATES.COMPLETED, STATES.REVERSED, STATES.FAILED]);

// Allowed transitions. Used to guard the state machine so we can never make an
// illegal jump (e.g. INITIATED -> COMPLETED skipping debit).
const TRANSITIONS = {
  [STATES.INITIATED]: [STATES.VALIDATED, STATES.FAILED],
  [STATES.VALIDATED]: [STATES.DEBITED, STATES.FAILED],
  [STATES.DEBITED]: [STATES.CREDITED, STATES.REVERSING, STATES.FAILED],
  [STATES.CREDITED]: [STATES.COMPLETED, STATES.REVERSING],
  [STATES.REVERSING]: [STATES.REVERSED, STATES.FAILED],
  [STATES.COMPLETED]: [],
  [STATES.REVERSED]: [],
  [STATES.FAILED]: [],
};

function canTransition(from, to) {
  if (!from) return to === STATES.INITIATED;
  return (TRANSITIONS[from] || []).includes(to);
}

function isTerminal(state) {
  return TERMINAL.has(state);
}

// The "happy path" order, used by the UI to render a progress timeline.
const HAPPY_PATH = [
  STATES.INITIATED,
  STATES.VALIDATED,
  STATES.DEBITED,
  STATES.CREDITED,
  STATES.COMPLETED,
];

module.exports = { STATES, TERMINAL, TRANSITIONS, canTransition, isTerminal, HAPPY_PATH };
