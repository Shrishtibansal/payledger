import { useState } from 'react';
import { Button } from './ui';

/** Shows a secret exactly once, with a copy button and a clear warning. */
export function SecretOnce({
  label,
  secret,
  onDone,
}: {
  label: string;
  secret: string;
  onDone: () => void;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-3">
      <p className="text-sm text-slate-600">
        Copy your {label} now. For your security it is <strong>never shown again</strong>; it cannot
        be shown again later.
      </p>
      <div className="break-all rounded-lg bg-slate-900 p-3 font-mono text-xs text-emerald-300">
        {secret}
      </div>
      <div className="flex justify-end gap-2">
        <Button
          variant="secondary"
          onClick={() => navigator.clipboard.writeText(secret).then(() => setCopied(true))}
        >
          {copied ? 'Copied' : 'Copy'}
        </Button>
        <Button onClick={onDone}>Done</Button>
      </div>
    </div>
  );
}
