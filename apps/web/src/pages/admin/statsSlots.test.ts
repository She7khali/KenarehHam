import { describe, expect, it } from 'vitest';
import { niceCeil } from '../../components/ColumnChart';
import { slotsOf } from './statsSlots';

const day = (i: number, extra: Partial<Record<string, number | null>> = {}) => ({
  day: `2026-01-${String(i + 1).padStart(2, '0')}`,
  messages: 1,
  activePeople: i % 3,
  newAccounts: 1,
  newServers: 0,
  reports: i === 4 ? 2 : 0,
  accounts: null,
  peakOnline: null,
  peakVoice: null,
  dbBytes: null,
  fileBytes: null,
  ...extra,
});

describe('statistics slots', () => {
  it('keep days as they are for the shorter periods', () => {
    const s = slotsOf([day(0), day(1)], false);
    expect(s.map((x) => [x.from, x.to, x.messages])).toEqual([
      ['2026-01-01', '2026-01-01', 1],
      ['2026-01-02', '2026-01-02', 1],
    ]);
  });

  it('group a year into weeks that end on the last day: sums for counts, the busiest day for people, the highest peak, the last size', () => {
    const days = Array.from({ length: 10 }, (_, i) => day(i, i === 9 ? { peakOnline: 3, fileBytes: 100, dbBytes: 50 } : i === 8 ? { peakOnline: 7, fileBytes: 90, dbBytes: 40 } : {}));
    const s = slotsOf(days, true);
    expect(s).toHaveLength(2);
    expect(s[1]).toMatchObject({ from: '2026-01-04', to: '2026-01-10', messages: 7, newAccounts: 7, reports: 2, activePeople: 2, peakOnline: 7, storage: 150 });
    expect(s[0]).toMatchObject({ from: '2026-01-01', to: '2026-01-03', messages: 3, peakOnline: null, storage: null });
  });
});

describe('axis top', () => {
  it('rounds up to an easy number', () => {
    expect([0, 1, 3, 7, 12, 99, 101, 2400].map(niceCeil)).toEqual([1, 1, 5, 10, 20, 100, 200, 5000]);
  });
});
