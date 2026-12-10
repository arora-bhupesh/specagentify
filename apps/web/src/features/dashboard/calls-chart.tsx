import type { ActivityStats } from '@specagentify/shared';
import { useState } from 'react';

const DAY_MS = 86_400_000;

export type DayCalls = { day: string; ok: number; errors: number };

/** The last `days` UTC days, oldest first, with zeros where nothing ran. */
export function fillDays(
  perDay: ActivityStats['perDay'],
  days: number,
  now = Date.now(),
): DayCalls[] {
  const byDay = new Map(perDay.map((d) => [d.day, d]));
  return Array.from({ length: days }, (_, i) => {
    const day = new Date(now - (days - 1 - i) * DAY_MS).toISOString().slice(0, 10);
    const found = byDay.get(day);
    return {
      day,
      ok: found ? found.calls - found.errors : 0,
      errors: found?.errors ?? 0,
    };
  });
}

const dayLabel = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, {
    weekday: 'short',
    timeZone: 'UTC',
  });

/**
 * Calls per day, successful and failed stacked (S16). Plain CSS bars: one
 * small chart doesn't justify a chart library. Failed calls use the status
 * color and are always named (legend, hover readout); a table carries the
 * same numbers for screen readers.
 */
export function CallsChart({ days }: { days: DayCalls[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...days.map((d) => d.ok + d.errors));
  const pct = (n: number) => `${(n / max) * 100}%`;
  const active = hover === null ? null : days[hover];

  return (
    <figure className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="size-2.5 rounded-sm bg-muted-foreground/50" />
          Successful
        </span>
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="size-2.5 rounded-sm bg-destructive" />
          Failed
        </span>
        <span className="ml-auto tabular-nums text-foreground" aria-hidden>
          {active
            ? `${dayLabel(active.day)}: ${active.ok + active.errors} calls, ${active.errors} failed`
            : `Peak ${max} ${max === 1 ? 'call' : 'calls'} a day`}
        </span>
      </div>
      <div
        aria-hidden="true"
        className="flex h-36 items-end border-b"
        onMouseLeave={() => setHover(null)}
      >
        {days.map((d, i) => (
          // The whole column is the hover target, bigger than the bar.
          <div
            key={d.day}
            className="flex h-full min-w-0 flex-1 flex-col justify-end"
            onMouseEnter={() => setHover(i)}
          >
            <div
              className="mx-auto flex w-[70%] max-w-12 flex-col gap-0.5 transition-opacity"
              style={{
                height: pct(d.ok + d.errors),
                opacity: hover === null || hover === i ? 1 : 0.55,
              }}
            >
              {d.errors > 0 && (
                <div
                  className="min-h-0.5 rounded-t bg-destructive"
                  style={{ flexGrow: d.errors }}
                />
              )}
              {d.ok > 0 && (
                <div
                  className={`min-h-0.5 bg-muted-foreground/50 ${d.errors > 0 ? '' : 'rounded-t'}`}
                  style={{ flexGrow: d.ok }}
                />
              )}
            </div>
          </div>
        ))}
      </div>
      <div className="flex text-xs text-muted-foreground" aria-hidden>
        {days.map((d) => (
          <span key={d.day} className="flex-1 text-center">
            {dayLabel(d.day)}
          </span>
        ))}
      </div>
      <table className="sr-only">
        <caption>Calls per day, last {days.length} days (UTC)</caption>
        <thead>
          <tr>
            <th scope="col">Day</th>
            <th scope="col">Successful</th>
            <th scope="col">Failed</th>
          </tr>
        </thead>
        <tbody>
          {days.map((d) => (
            <tr key={d.day}>
              <th scope="row">{d.day}</th>
              <td>{d.ok}</td>
              <td>{d.errors}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}
