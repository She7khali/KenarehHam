import type { StatsDay } from '../../api';

/** A year is too many columns to read: it is shown week by week (sums for counts, the highest value for peaks, the last for sizes). */
export interface Slot {
  key: string;
  from: string;
  to: string;
  messages: number;
  activePeople: number;
  newAccounts: number;
  reports: number;
  peakOnline: number | null;
  storage: number | null;
}

export function slotsOf(days: StatsDay[], weekly: boolean): Slot[] {
  const size = weekly ? 7 : 1;
  const out: Slot[] = [];
  // weeks end on the last day, so the newest week is complete
  for (let end = days.length; end > 0; end -= size) {
    const part = days.slice(Math.max(0, end - size), end);
    const peaks = part.map((d) => d.peakOnline).filter((v): v is number => v !== null);
    const last = [...part].reverse().find((d) => d.fileBytes !== null);
    out.unshift({
      key: part[0].day,
      from: part[0].day,
      to: part[part.length - 1].day,
      messages: part.reduce((n, d) => n + d.messages, 0),
      // people active in a week cannot be added up from days: the busiest day of the week is shown instead
      activePeople: Math.max(...part.map((d) => d.activePeople)),
      newAccounts: part.reduce((n, d) => n + d.newAccounts, 0),
      reports: part.reduce((n, d) => n + d.reports, 0),
      peakOnline: peaks.length ? Math.max(...peaks) : null,
      storage: last ? (last.fileBytes ?? 0) + (last.dbBytes ?? 0) : null,
    });
  }
  return out;
}
