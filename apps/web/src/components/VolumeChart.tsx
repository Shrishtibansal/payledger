import { useState } from 'react';
import { money } from '../lib/format';

export interface DayVolume {
  day: string; // YYYY-MM-DD
  amount: number;
  count: number;
}

const W = 720;
const H = 200;
const PAD = { top: 12, right: 8, bottom: 24, left: 8 };

/** The last 30 days, including days with no volume, oldest first. */
export function last30Days(data: DayVolume[]): DayVolume[] {
  const byDay = new Map(data.map((d) => [d.day, d]));
  const days: DayVolume[] = [];
  const today = new Date();
  for (let i = 29; i >= 0; i--) {
    const d = new Date(
      Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - i),
    );
    const key = d.toISOString().slice(0, 10);
    days.push(byDay.get(key) ?? { day: key, amount: 0, count: 0 });
  }
  return days;
}

/**
 * One series (succeeded volume per day), so one hue and no legend: the card title names it.
 * Thin bars with a 2px gap, rounded data-end at the top, recessive baseline, hover tooltip,
 * and a table view for screen readers and exact values.
 */
export function VolumeChart({ data, currency }: { data: DayVolume[]; currency: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const [asTable, setAsTable] = useState(false);
  const days = last30Days(data);
  const max = Math.max(...days.map((d) => d.amount), 1);
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const slot = plotW / days.length;
  const barW = Math.max(2, slot - 2); // 2px surface gap between bars
  const total = days.reduce((s, d) => s + d.amount, 0);

  if (asTable) {
    return (
      <div>
        <TableToggle asTable onToggle={() => setAsTable(false)} />
        <div className="max-h-64 overflow-y-auto">
          <table className="min-w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-slate-500">
                <th className="py-1 font-medium">Day</th>
                <th className="py-1 text-right font-medium">Payments</th>
                <th className="py-1 text-right font-medium">Volume</th>
              </tr>
            </thead>
            <tbody>
              {days.map((d) => (
                <tr key={d.day} className="border-t border-slate-100">
                  <td className="py-1">{d.day}</td>
                  <td className="py-1 text-right tabular-nums">{d.count}</td>
                  <td className="py-1 text-right tabular-nums">{money(d.amount, currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  const h = hover === null ? null : days[hover];
  return (
    <div>
      <TableToggle asTable={false} onToggle={() => setAsTable(true)} />
      <div className="relative">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="h-auto w-full"
          role="img"
          aria-label={`Succeeded volume per day over the last 30 days: ${money(total, currency)} in total`}
          onMouseLeave={() => setHover(null)}
        >
          {/* recessive baseline */}
          <line
            x1={PAD.left}
            x2={W - PAD.right}
            y1={H - PAD.bottom}
            y2={H - PAD.bottom}
            stroke="#e2e8f0"
            strokeWidth={1}
          />
          {days.map((d, i) => {
            const x = PAD.left + i * slot + (slot - barW) / 2;
            const bh = d.amount === 0 ? 0 : Math.max(2, (d.amount / max) * plotH);
            const y = H - PAD.bottom - bh;
            const r = Math.min(4, barW / 2, bh);
            return (
              <g key={d.day} onMouseEnter={() => setHover(i)}>
                {/* hit target: the full column, larger than the mark */}
                <rect
                  x={PAD.left + i * slot}
                  y={PAD.top}
                  width={slot}
                  height={plotH}
                  fill="transparent"
                />
                {bh > 0 && (
                  <path
                    d={`M${x},${H - PAD.bottom} V${y + r} Q${x},${y} ${x + r},${y} H${x + barW - r} Q${x + barW},${y} ${x + barW},${y + r} V${H - PAD.bottom} Z`}
                    fill={hover === null || hover === i ? '#4f46e5' : '#a5b4fc'}
                  />
                )}
              </g>
            );
          })}
          {[0, 15, 29].map((i) => (
            <text
              key={i}
              x={PAD.left + i * slot + slot / 2}
              y={H - 6}
              textAnchor={i === 0 ? 'start' : i === 29 ? 'end' : 'middle'}
              className="fill-slate-400"
              fontSize={11}
            >
              {days[i].day.slice(5)}
            </text>
          ))}
        </svg>
        {h && (
          <div
            className="pointer-events-none absolute top-0 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs shadow-md"
            style={{
              left: `${((PAD.left + hover! * slot + slot / 2) / W) * 100}%`,
              transform: 'translateX(-50%)',
            }}
          >
            <div className="font-medium text-slate-700">{h.day}</div>
            <div className="tabular-nums text-slate-900">{money(h.amount, currency)}</div>
            <div className="text-slate-500">
              {h.count} payment{h.count === 1 ? '' : 's'}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function TableToggle({ asTable, onToggle }: { asTable: boolean; onToggle: () => void }) {
  return (
    <div className="mb-2 flex justify-end">
      <button onClick={onToggle} className="text-xs text-indigo-600 hover:underline">
        {asTable ? 'View as chart' : 'View as table'}
      </button>
    </div>
  );
}
