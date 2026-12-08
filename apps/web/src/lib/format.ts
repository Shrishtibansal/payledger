const EXPONENT: Record<string, number> = { usd: 2, inr: 2, jpy: 0 };

/** Minor units → "$100.00" / "₹500.00" / "¥100". Amounts are integers end to end. */
export function money(minor: number, currency: string): string {
  const exponent = EXPONENT[currency] ?? 2;
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: currency.toUpperCase(),
    minimumFractionDigits: exponent,
    maximumFractionDigits: exponent,
  }).format(minor / 10 ** exponent);
}

/** "100.50" typed by a person → 10050 minor units, or null if invalid. No floating point. */
export function parseAmount(text: string, currency: string): number | null {
  const exponent = EXPONENT[currency] ?? 2;
  const match = new RegExp(`^(\\d{1,9})(?:\\.(\\d{0,${exponent}}))?$`).exec(text.trim());
  if (!match || (exponent === 0 && text.includes('.'))) return null;
  const whole = Number(match[1]);
  const fraction = Number((match[2] ?? '').padEnd(exponent, '0') || '0');
  return whole * 10 ** exponent + fraction;
}

export function dateTime(unixSeconds: number | null | undefined): string {
  if (!unixSeconds) return '—';
  return new Date(unixSeconds * 1000).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

/** "8 Dec, 19:06:32": for dense, recent lists where the year is noise. */
export function shortTime(unixSeconds: number): string {
  return new Date(unixSeconds * 1000).toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function shortId(id: string): string {
  return id.length > 12 ? `${id.slice(0, 8)}…` : id;
}
