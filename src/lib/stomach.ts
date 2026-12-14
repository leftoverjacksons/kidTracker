import { nursingMinutes, type FeedingPlan } from './feeding';
import type { EventRow } from './types';

/**
 * Milk in his stomach, modelled (design doc §8a AE). Each feed goes in evenly over its
 * duration (a bottle logged with no length counts at once) and leaves exponentially with its
 * kind's half-time: breast milk (bottles and nursing at the plan's ml/min) and formula each
 * have their own; mixed or unlabelled bottles use the average of the two. A model from
 * published half-times, not a measurement.
 */
type Ev = Pick<EventRow, 'type' | 'started_at' | 'ended_at' | 'bottle_ml' | 'bottle_contents' | 'deleted_at'> & { nursing_segments?: EventRow['nursing_segments'] };
export type StomachKind = 'bm' | 'formula' | 'other' | 'nursing';
export const STOMACH_KINDS: StomachKind[] = ['bm', 'formula', 'other', 'nursing'];

const MIN = 60_000;
/** Feeds this long before the window still count (at a 4 h half-time, under 1/2 of 1% is left). */
const LEAD_MIN = 6 * 60 * 5;

export function halfTimes(plan: FeedingPlan): Record<StomachKind, number> {
  return { bm: plan.bm_half_min, nursing: plan.bm_half_min, formula: plan.formula_half_min, other: (plan.bm_half_min + plan.formula_half_min) / 2 };
}

/** Sampled every `stepMin` minutes over the `hours` ending at `now` (the last point is `now`). */
export function stomachSeries(events: Ev[], plan: FeedingPlan, now: Date, hours = 24, stepMin = 5) {
  const end = Math.floor(now.getTime() / MIN), start = end - hours * 60, from = start - LEAD_MIN;
  const n = end - from; // minute i runs from (from + i) to (from + i + 1)
  const inflow: Record<StomachKind, Float64Array> = { bm: new Float64Array(n), formula: new Float64Array(n), other: new Float64Array(n), nursing: new Float64Array(n) };
  const pour = (kind: StomachKind, s: number, e: number, ml: number) => {
    if (!(ml > 0)) return;
    const a = Math.floor(s / MIN), b = Math.max(a + 1, Math.ceil(e / MIN)); // at least one minute
    for (let m = a; m < b; m++) if (m >= from && m < end) inflow[kind][m - from] += ml / (b - a);
  };
  for (const e of events) {
    if (e.deleted_at) continue;
    const s = Date.parse(e.started_at);
    if (s > now.getTime() || s < from * MIN - 6 * 3_600_000) continue;
    if (e.type === 'bottle' && e.ended_at) {
      const kind: StomachKind = e.bottle_contents === 'breast_milk' ? 'bm' : e.bottle_contents === 'formula' ? 'formula' : 'other';
      pour(kind, s, Date.parse(e.ended_at), Number(e.bottle_ml ?? 0));
    } else if (e.type === 'nursing') {
      const done = e.ended_at ? e : { ...e, ended_at: now.toISOString(), nursing_segments: (e.nursing_segments ?? []).map((g) => (g.ended_at ? g : { ...g, ended_at: now.toISOString() })) };
      pour('nursing', s, Math.min(Date.parse(done.ended_at!), now.getTime()), nursingMinutes(done) * plan.nursing_ml_per_min);
    }
  }
  const half = halfTimes(plan);
  const times: number[] = [];
  const out: Record<StomachKind, number[]> = { bm: [], formula: [], other: [], nursing: [] };
  const level: Record<StomachKind, number> = { bm: 0, formula: 0, other: 0, nursing: 0 };
  const keep = Object.fromEntries(STOMACH_KINDS.map((k) => [k, Math.pow(0.5, 1 / half[k])])) as Record<StomachKind, number>;
  for (let i = 0; i < n; i++) {
    const m = from + i + 1; // the level at the end of this minute
    // Milk poured during the minute has had half a minute of emptying on average.
    for (const k of STOMACH_KINDS) level[k] = level[k] * keep[k] + inflow[k][i] * Math.sqrt(keep[k]);
    if (m >= start && ((m - start) % stepMin === 0 || m === end)) {
      times.push(m * MIN);
      for (const k of STOMACH_KINDS) out[k].push(level[k]);
    }
  }
  return { times, ...out };
}

/** Sleep in the window as [from, to] spans (ms), clipped to it; a running sleep lasts to `to`. */
export function sleepSpans(events: Pick<EventRow, 'type' | 'started_at' | 'ended_at' | 'deleted_at'>[], from: number, to: number) {
  return events
    .filter((e) => e.type === 'sleep' && !e.deleted_at)
    .map((e) => ({ from: Math.max(from, Date.parse(e.started_at)), to: Math.min(to, e.ended_at ? Date.parse(e.ended_at) : to) }))
    .filter((r) => r.to > r.from)
    .sort((a, b) => a.from - b.from);
}
