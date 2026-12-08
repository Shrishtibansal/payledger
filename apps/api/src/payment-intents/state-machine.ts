import { ApiError } from '../common/errors/api-error';

/**
 * The payment intent state machine (Section 5.3), in one place.
 *
 * Every status change in the codebase goes through `transition()`. A transition that is not in
 * this table is impossible by construction and becomes a 409 for the client.
 */
export const STATUSES = [
  'requires_payment_method',
  'requires_confirmation',
  'processing',
  'succeeded',
  'canceled',
] as const;
export type PaymentIntentStatus = (typeof STATUSES)[number];

export const ACTIONS = [
  'attach_payment_method', // client: set or replace the card
  'confirm', // client: try to charge
  'cancel', // client: give up
  'processor_approved', // system: the processor approved the charge
  'processor_declined', // system: the processor declined it
  'recover_unseen', // system: recovery found the processor never saw the charge
] as const;
export type PaymentIntentAction = (typeof ACTIONS)[number];

const TRANSITIONS: Readonly<
  Record<PaymentIntentStatus, Partial<Record<PaymentIntentAction, PaymentIntentStatus>>>
> = {
  requires_payment_method: {
    attach_payment_method: 'requires_confirmation',
    cancel: 'canceled',
  },
  requires_confirmation: {
    attach_payment_method: 'requires_confirmation',
    confirm: 'processing',
    cancel: 'canceled',
  },
  processing: {
    processor_approved: 'succeeded',
    processor_declined: 'requires_payment_method',
    recover_unseen: 'requires_payment_method',
  },
  succeeded: {},
  canceled: {},
};

export function nextStatus(
  from: PaymentIntentStatus,
  action: PaymentIntentAction,
): PaymentIntentStatus | null {
  return TRANSITIONS[from][action] ?? null;
}

const VERB: Record<PaymentIntentAction, string> = {
  attach_payment_method: 'update the payment method of',
  confirm: 'confirm',
  cancel: 'cancel',
  processor_approved: 'complete',
  processor_declined: 'fail',
  recover_unseen: 'recover',
};

/** The new status, or a 409 explaining why the action is not allowed now. */
export function transition(
  from: PaymentIntentStatus,
  action: PaymentIntentAction,
): PaymentIntentStatus {
  const to = nextStatus(from, action);
  if (!to) {
    throw ApiError.conflict(
      'payment_intent_unexpected_state',
      `You cannot ${VERB[action]} this PaymentIntent because it has a status of ${from}.`,
    );
  }
  return to;
}

export function isTerminal(status: PaymentIntentStatus): boolean {
  return Object.keys(TRANSITIONS[status]).length === 0;
}
