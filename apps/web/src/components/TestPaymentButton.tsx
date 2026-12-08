import { FormEvent, useState } from 'react';
import { api, ApiError } from '../lib/api';
import { parseAmount } from '../lib/format';
import { PaymentIntent, TEST_CARDS } from '../lib/types';
import { Button, ErrorBox, Field, inputClass, Modal } from './ui';

/** "Create test payment" (Section 12): card + intent + confirm in one click, for demos. */
export function TestPaymentButton({ onDone }: { onDone: (pi: PaymentIntent) => void }) {
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState('25.00');
  const [currency, setCurrency] = useState('usd');
  const [card, setCard] = useState<string>(TEST_CARDS[0].number);
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const minor = parseAmount(amount, currency);
    if (minor === null) {
      setError(
        new ApiError(400, {
          type: 'invalid_request',
          code: 'amount_invalid',
          message: 'Enter an amount like 25.00',
          request_id: '',
        }),
      );
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const pi = await api<PaymentIntent>('/dashboard/test-payment', {
        method: 'POST',
        body: { amount: minor, currency, card },
      });
      setOpen(false);
      onDone(pi);
    } catch (err) {
      setError(err as ApiError);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button onClick={() => setOpen(true)}>Create test payment</Button>
      {open && (
        <Modal title="Create test payment" onClose={() => setOpen(false)}>
          <form onSubmit={submit} className="space-y-4">
            <ErrorBox error={error} />
            <div className="grid grid-cols-3 gap-3">
              <div className="col-span-2">
                <Field label="Amount">
                  <input
                    className={inputClass}
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    inputMode="decimal"
                  />
                </Field>
              </div>
              <Field label="Currency">
                <select
                  className={inputClass}
                  value={currency}
                  onChange={(e) => setCurrency(e.target.value)}
                >
                  <option value="usd">USD</option>
                  <option value="inr">INR</option>
                  <option value="jpy">JPY</option>
                </select>
              </Field>
            </div>
            <Field label="Test card" hint="Fake test numbers only. Nothing is charged.">
              <select className={inputClass} value={card} onChange={(e) => setCard(e.target.value)}>
                {TEST_CARDS.map((c) => (
                  <option key={c.number} value={c.number}>
                    {c.label}
                  </option>
                ))}
              </select>
            </Field>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={busy}>
                {busy ? 'Charging…' : 'Charge test card'}
              </Button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
