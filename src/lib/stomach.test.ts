import { describe, expect, it } from 'vitest';
import { readPlan } from './feeding';
import { sleepSpans, stomachSeries } from './stomach';
import type { EventRow } from './types';

const now = new Date('2026-12-08T20:00:00Z');
const ago = (m: number) => new Date(now.getTime() - m * 60_000).toISOString();
const base = { ended_at: null, bottle_ml: null, bottle_contents: null, deleted_at: null };
const plan = readPlan({ nursing_ml_per_min: 2 });
const ev = (x: object) => ({ ...base, ...x }) as unknown as EventRow;
const at = (s: ReturnType<typeof stomachSeries>, minAgo: number) => s.times.indexOf(now.getTime() - minAgo * 60_000);

describe('milk in his stomach (model)', () => {
  it('halves every half-time: breast milk 36 min, formula 72 min by default', () => {
    const s = stomachSeries([ev({ type: 'bottle', started_at: ago(144), ended_at: ago(144), bottle_ml: 100, bottle_contents: 'breast_milk' }),
      ev({ type: 'bottle', started_at: ago(144), ended_at: ago(144), bottle_ml: 100, bottle_contents: 'formula' })], plan, now);
    expect(s.bm[at(s, 144 - 4)]).toBeCloseTo(100 * 0.5 ** (3.5 / 36), 1); // 4 min after the minute it went in
    expect(s.bm.at(-1)).toBeCloseTo(100 / 16, 0); // 144 min = 4 half-times
    expect(s.formula.at(-1)).toBeCloseTo(25, 0);   // 2 half-times
    expect(s.times).toHaveLength(24 * 12 + 1);
  });
  it('mixed bottles use the average half-time; nursing uses breast milk; settings change them', () => {
    const p = readPlan({ nursing_ml_per_min: 2, bm_half_min: 60, formula_half_min: 120 });
    const s = stomachSeries([ev({ type: 'bottle', started_at: ago(90), ended_at: ago(90), bottle_ml: 80 }),
      ev({ type: 'nursing', started_at: ago(70), ended_at: ago(60) })], p, now);
    expect(s.other.at(-1)).toBeCloseTo(40, 0);   // 90 min at 90 min
    expect(s.nursing.at(-1)).toBeCloseTo(9.4, 0); // 20 ml poured over 10 min, 65 min ago on average
  });
  it('counts feeds from before the window, skips deleted ones and unfinished bottles', () => {
    const s = stomachSeries([ev({ type: 'bottle', started_at: ago(24 * 60 + 36), ended_at: ago(24 * 60 + 36), bottle_ml: 100, bottle_contents: 'breast_milk' }),
      ev({ type: 'bottle', started_at: ago(10), ended_at: ago(10), bottle_ml: 100, bottle_contents: 'formula', deleted_at: ago(1) }),
      ev({ type: 'bottle', started_at: ago(5), bottle_ml: 100, bottle_contents: 'formula' })], plan, now);
    expect(s.bm[0]).toBeCloseTo(50, 0);
    expect(s.formula.every((v) => v === 0)).toBe(true);
  });
});

describe('sleep spans for the stomach chart', () => {
  it('clips to the window, runs an open sleep to the end, skips deleted ones', () => {
    const from = now.getTime() - 24 * 3_600_000, to = now.getTime();
    const r = sleepSpans([ev({ type: 'sleep', started_at: ago(25 * 60), ended_at: ago(23 * 60) }),
      ev({ type: 'sleep', started_at: ago(30) }),
      ev({ type: 'sleep', started_at: ago(300), ended_at: ago(200), deleted_at: ago(1) }),
      ev({ type: 'sleep', started_at: ago(26 * 60), ended_at: ago(25 * 60) })], from, to);
    expect(r).toEqual([{ from, to: now.getTime() - 23 * 3_600_000 }, { from: now.getTime() - 30 * 60_000, to }]);
  });
});
