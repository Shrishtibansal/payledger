import { ApiError } from '../common/errors/api-error';
import { ACTIONS, isTerminal, nextStatus, STATUSES, transition } from './state-machine';

/**
 * Every status × action combination (Section 5.3). The expected table is written out in full,
 * independently of the implementation, so a change to the machine must change this test too.
 */
const EXPECTED: Record<string, Record<string, string | null>> = {
  requires_payment_method: {
    attach_payment_method: 'requires_confirmation',
    confirm: null,
    cancel: 'canceled',
    processor_approved: null,
    processor_declined: null,
    recover_unseen: null,
  },
  requires_confirmation: {
    attach_payment_method: 'requires_confirmation',
    confirm: 'processing',
    cancel: 'canceled',
    processor_approved: null,
    processor_declined: null,
    recover_unseen: null,
  },
  processing: {
    attach_payment_method: null,
    confirm: null,
    cancel: null,
    processor_approved: 'succeeded',
    processor_declined: 'requires_payment_method',
    recover_unseen: 'requires_payment_method',
  },
  succeeded: Object.fromEntries(ACTIONS.map((a) => [a, null])),
  canceled: Object.fromEntries(ACTIONS.map((a) => [a, null])),
};

describe('payment intent state machine', () => {
  const cases = STATUSES.flatMap((status) => ACTIONS.map((action) => [status, action] as const));

  it.each(cases)('%s + %s', (status, action) => {
    const expected = EXPECTED[status][action];
    expect(nextStatus(status, action)).toBe(expected);
    if (expected) {
      expect(transition(status, action)).toBe(expected);
    } else {
      expect(() => transition(status, action)).toThrow(ApiError);
      try {
        transition(status, action);
      } catch (err) {
        expect((err as ApiError).status).toBe(409);
        expect((err as ApiError).code).toBe('payment_intent_unexpected_state');
        expect((err as ApiError).message).toContain(status);
      }
    }
  });

  it('only succeeded and canceled are terminal', () => {
    expect(STATUSES.filter(isTerminal)).toEqual(['succeeded', 'canceled']);
  });
});
