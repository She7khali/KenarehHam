import { useState, type KeyboardEvent, type PointerEvent } from 'react';
import { useTranslation } from 'react-i18next';

export interface ColumnDatum {
  key: string;
  /** shown under the chart (first and last) and in the tooltip */
  label: string;
  /** null = no data for that slot (drawn as a gap, said so in the tooltip) */
  value: number | null;
}

/**
 * One series of columns over time: thin bars from one baseline, a 2px gap between them, 4px rounded tops, a hairline
 * grid, the top value and zero on the axis. Hover or the arrow keys show one column's value; the same numbers are in
 * the table view below the charts, so nothing depends on hovering.
 */
export function ColumnChart({ title, data, format }: { title: string; data: ColumnDatum[]; format: (n: number) => string }) {
  const { t } = useTranslation();
  const [active, setActive] = useState<number | null>(null);
  const values = data.map((d) => d.value ?? 0);
  const max = Math.max(0, ...values);
  const top = niceCeil(max);
  const known = data.filter((d) => d.value !== null);
  const peakIdx = values.indexOf(max);
  const summary =
    known.length === 0
      ? t('chart.noData', { title })
      : t('chart.summary', { title, from: data[0].label, to: data[data.length - 1].label, max: format(max), at: data[peakIdx]?.label ?? '' });

  const pick = (e: PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const rtl = getComputedStyle(e.currentTarget).direction === 'rtl';
    const x = rtl ? r.right - e.clientX : e.clientX - r.left;
    setActive(Math.max(0, Math.min(data.length - 1, Math.floor((x / r.width) * data.length))));
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const rtl = getComputedStyle(e.currentTarget).direction === 'rtl';
    const fwd = rtl ? 'ArrowLeft' : 'ArrowRight';
    const back = rtl ? 'ArrowRight' : 'ArrowLeft';
    const cur = active ?? data.length - 1;
    const next = e.key === fwd ? cur + 1 : e.key === back ? cur - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? data.length - 1 : null;
    if (next === null) return;
    e.preventDefault();
    setActive(Math.max(0, Math.min(data.length - 1, next)));
  };

  const a = active !== null ? data[active] : null;
  const pos = active !== null ? ((active + 0.5) / data.length) * 100 : 0;
  return (
    <figure className="chart">
      <figcaption className="chart-title">{title}</figcaption>
      <div className="chart-body">
        <div className="chart-axis" aria-hidden>
          <span>{format(top)}</span>
          <span>0</span>
        </div>
        <div
          className="chart-plot"
          role="img"
          aria-label={summary}
          tabIndex={0}
          onPointerMove={pick}
          onPointerLeave={() => setActive(null)}
          onFocus={() => setActive((v) => v ?? data.length - 1)}
          onBlur={() => setActive(null)}
          onKeyDown={onKey}
        >
          <div className="chart-cols">
            {data.map((d, i) => (
              <div key={d.key} className={`chart-col${i === active ? ' active' : ''}`}>
                {d.value !== null && d.value > 0 && <div className="chart-bar" style={{ height: `${(d.value / top) * 100}%` }} />}
              </div>
            ))}
          </div>
          {a && (
            <div className="chart-tip" style={{ insetInlineStart: `clamp(4.5rem, ${pos}%, calc(100% - 4.5rem))` }} aria-hidden>
              <strong>{a.value === null ? t('chart.none') : format(a.value)}</strong>
              <span>{a.label}</span>
            </div>
          )}
        </div>
      </div>
      <div className="chart-x" aria-hidden>
        <span>{data[0]?.label}</span>
        <span>{data[data.length - 1]?.label}</span>
      </div>
    </figure>
  );
}

/** A clean round number at or above n (0, 5, 10, 20, 50, 100 ...), so the axis reads easily. */
export function niceCeil(n: number): number {
  if (n <= 0) return 1;
  const mag = 10 ** Math.floor(Math.log10(n));
  for (const step of [1, 2, 5, 10]) if (step * mag >= n) return step * mag;
  return 10 * mag;
}
