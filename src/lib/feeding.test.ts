import { describe, expect, it } from 'vitest';
import { ageTarget, dayProfiles, aimAt, anchoredGap, anchorShape, pickGaps, slotKind, anchoredGapMin, anchoredAim, anchorsAround, feedsPerDay, intakeLast24, planAim, planSlots, feedEveryMin, medianFeedByDay, dailyTargetAt, openFeed, schedule, topUp, DEFAULT_PLAN, feeds, nextFeed, pumpsWithFeeds, readPlan, targetAt } from './feeding';

const at = (hhmm: string) => `2026-10-24T${hhmm}:00`;
const bottle = (start: string, ml: number) => ({ type: 'bottle', started_at: at(start), ended_at: at(start), bottle_ml: ml });
const nurse = (start: string, end: string) => ({ type: 'nursing', started_at: at(start), ended_at: at(end), bottle_ml: null });
const fixed = readPlan({ target: { min_ml: 75, max_ml: 90 }, nursing_ml_per_min: 3, every_min: 180 });

describe('feeding plan', () => {
  it('falls back to the defaults for missing or bad values', () => {
    expect(readPlan(null)).toEqual(DEFAULT_PLAN);
    expect(readPlan({ target: { min_ml: 90, max_ml: 60 }, every_min: 5 })).toEqual(DEFAULT_PLAN);
    expect(fixed.target).toEqual({ min_ml: 75, max_ml: 90 });
  });
  it('age curve: handout ranges at mid-week, straight lines between, flat at the ends', () => {
    expect(ageTarget(3)).toEqual({ min: 45, max: 60 });
    expect(ageTarget(11)).toEqual({ min: 75, max: 90 });
    expect(ageTarget(10)).toEqual({ min: 70, max: 85 });
    expect(ageTarget(18)).toEqual({ min: 105, max: 120 });
    expect(ageTarget(25)).toEqual({ min: 120, max: 150 });
    // Then toward the AAP's 6–8 oz at 6 months (day 182), flat after.
    expect(ageTarget(60)).toEqual({ min: 133, max: 170 });
    expect(ageTarget(182)).toEqual({ min: 180, max: 240 });
    expect(ageTarget(300)).toEqual({ min: 180, max: 240 });
    expect(targetAt(DEFAULT_PLAN, null, new Date())).toBeNull();
    expect(targetAt(fixed, null, new Date())).toEqual({ min: 75, max: 90 });
  });
});

describe('feeds', () => {
  it('groups entries starting within 20 min of the previous one ending, and estimates intake', () => {
    const f = feeds([nurse('11:37', '11:54'), bottle('12:10', 15), bottle('12:20', 25), bottle('15:00', 60)], fixed);
    expect(f).toHaveLength(2);
    expect(f[0]).toMatchObject({ bottleMl: 40, nursingMin: 17, estMl: 91 });
    expect(f[1].estMl).toBe(60);
  });
  it('your two examples are both a full 90 ml feed', () => {
    expect(feeds([nurse('10:00', '10:20'), bottle('10:25', 30)], fixed)[0].estMl).toBe(90);
    expect(feeds([nurse('10:00', '10:10'), bottle('10:15', 60)], fixed)[0].estMl).toBe(90);
  });
});

describe('next feed', () => {
  const now = new Date(at('13:00'));
  const plan = readPlan({ target: { min_ml: 80, max_ml: 100 }, nursing_ml_per_min: 3, every_min: 180 }); // middle 90 ml
  const due = (f: ReturnType<typeof feeds>) => nextFeed(f, plan, null, now)!.due;
  it('the middle of the target buys exactly the interval', () => {
    expect(due(feeds([bottle('12:00', 90)], plan))).toEqual(new Date(at('15:00')));
  });
  it('less brings it closer in proportion', () => {
    expect(due(feeds([bottle('12:00', 60)], plan))).toEqual(new Date(at('14:00')));
  });
  it('more pushes it later in proportion, up to what the top of the target buys', () => {
    expect(due(feeds([bottle('12:00', 100)], plan))).toEqual(new Date(at('15:20')));
    expect(due(feeds([bottle('12:00', 150)], plan))).toEqual(new Date(at('15:20')));
  });
  it('a top-up adds to the time left, within the same cap from the top-up', () => {
    expect(due(feeds([bottle('09:00', 60), bottle('10:00', 30)], plan))).toEqual(new Date(at('12:00')));
    expect(due(feeds([bottle('09:00', 90), bottle('10:00', 90)], plan))).toEqual(new Date(at('13:20')));
  });
  it('a sip after an overdue gap counts from the sip', () => {
    expect(due(feeds([bottle('06:00', 90), bottle('10:00', 30)], plan))).toEqual(new Date(at('11:00')));
  });
  it('averages estimated intake per feed by day', () => {
    const f = feeds([bottle('08:00', 60), bottle('12:00', 90)], fixed);
    expect(medianFeedByDay(f, ['2026-10-23', '2026-10-24'], () => '2026-10-24')).toEqual([null, 75]); // two feeds: the middle of 60 and 90
    // One or two snacks barely move the median; a day of mostly small feeds pulls it down.
    const day = (mls: number[]) => medianFeedByDay(feeds(mls.map((ml, k) => bottle(`${String(1 + k * 2).padStart(2, '0')}:00`, ml)), fixed), ['d'], () => 'd')[0];
    expect(day([85, 90, 80, 85, 82, 88, 80, 45, 40])).toBe(82);
    expect(day([50, 45, 55, 85, 40, 50, 80])).toBe(50);
  });
});

describe('pumps with feeds', () => {
  it('counts pump sessions starting within 30 min of a feed', () => {
    const f = feeds([bottle('09:00', 60), nurse('12:00', '12:20')], fixed);
    const pump = (s: string) => ({ type: 'pump', started_at: at(s), ended_at: at(s) });
    const r = pumpsWithFeeds([pump('08:40'), pump('12:45'), pump('15:00')], f, new Date(at('00:00')));
    expect(r).toEqual({ aligned: 2, total: 3 });
  });
});

describe('pump and feed schedule', () => {
  const now = new Date(at('12:00'));
  const T = (hhmm: string) => new Date(at(hhmm));
  const pump = (last: string, due: string) => ({ last: T(last), due: T(due), side: 'both' as const });
  const next = (due: string) => ({ due: T(due), last: { start: T('09:00'), end: T('09:20'), bottleMl: 90, nursingMin: 0, estMl: 90, ids: [] }, target: null });
  it('pump and next feed within 30 min both move to meet halfway', () => {
    const s = schedule(next('13:00'), pump('10:00', '12:40'), [], now);
    expect(s.feed!.due).toEqual(T('12:50'));
    expect(s.pump!.due).toEqual(T('12:50'));
    expect(s.feed!.withPump && s.pump!.withFeed).toBe(true);
  });
  it('pumping never under 2 h after the last session; the feed meets it there', () => {
    const s = schedule(next('12:10'), pump('10:30', '12:40'), [], now); // halfway 12:25 < floor 12:30
    expect(s.pump!.due).toEqual(T('12:30'));
    expect(s.feed!.due).toEqual(T('12:30'));
  });
  it('more than 30 min apart: nothing moves', () => {
    const s = schedule(next('13:30'), pump('10:00', '12:20'), [], now);
    expect(s.feed!.due).toEqual(T('13:30'));
    expect(s.pump!.due).toEqual(T('12:20'));
    expect(s.pump!.withFeed || s.feed!.withPump).toBe(false);
  });
  it('pump joins a feed that is happening now', () => {
    const s = schedule(next('15:00'), pump('09:30', '12:10'), [T('11:45')], now);
    expect(s.pump!.due).toEqual(T('11:45'));
    expect(s.feed!.due).toEqual(T('15:00'));
  });
  it('no pump reminder: the feed stays as forecast', () => {
    expect(schedule(next('13:00'), null, [], now)).toEqual({ feed: { ...next('13:00'), withPump: false }, pump: null });
  });
});

describe('open feed and top-up', () => {
  const plan = readPlan({ target: { min_ml: 75, max_ml: 90 }, nursing_ml_per_min: 2, every_min: 180 });
  it('a nursing session that ended under 20 min ago is open; its top-up fills the target', () => {
    const f = openFeed([nurse('10:00', '10:15')], plan, new Date(at('10:25')))!;
    expect(f.estMl).toBe(30);
    expect(topUp(f.estMl, { min: 75, max: 90 })).toEqual({ min: 45, max: 60 });
  });
  it('nursing in progress counts up to now; a bottle already given counts too', () => {
    const running = { type: 'nursing', started_at: at('10:00'), ended_at: null, bottle_ml: null };
    expect(openFeed([running], plan, new Date(at('10:10')))!.estMl).toBe(20);
    const f = openFeed([nurse('10:00', '10:15'), bottle('10:20', 40)], plan, new Date(at('10:30')))!;
    expect(f.estMl).toBe(70);
    expect(topUp(f.estMl, { min: 75, max: 90 })).toEqual({ min: 5, max: 20 });
  });
  it('more than 20 min after it ended, nothing is open; a full feed needs no top-up', () => {
    expect(openFeed([nurse('10:00', '10:15')], plan, new Date(at('10:40')))).toBeNull();
    expect(topUp(95, { min: 75, max: 90 })).toEqual({ min: 0, max: 0 });
  });
  it('spacing by age: daily amount ÷ per-feed amount, within 2–4 h', () => {
    const day = (d: number) => new Date(2026, 9, 14 + d);
    expect(feedEveryMin(DEFAULT_PLAN, '2026-10-14', day(11))).toBe(183); // 82.5 of 650 ml
    expect(feedEveryMin(DEFAULT_PLAN, '2026-10-14', day(18))).toBe(203); // 112.5 of 800 ml
    expect(feedEveryMin(DEFAULT_PLAN, '2026-10-14', day(40))).toBe(231); // 142.5 of 887.5 ml: per feed rising toward 6–8 oz at 6 months
    expect(feedEveryMin(DEFAULT_PLAN, '2026-10-14', day(120))).toBe(240); // capped at 4 h
    expect(feedEveryMin(DEFAULT_PLAN, null, day(11))).toBe(180);
    expect(feedEveryMin(fixed, '2026-10-14', day(11))).toBe(180); // a number is used as is
    expect(readPlan({ every_min: 'age' }).every_min).toBe('age');
  });
  it('by-age spacing moves the next feed', () => {
    const p = readPlan(null), birth = '2026-09-30'; // day 24.5 at noon: 133.5 of 881.5 ml → 3 h 38 m
    const f = feeds([bottle('12:00', 133.5)], p);
    expect(nextFeed(f, p, birth, new Date(at('13:00')))!.due).toEqual(new Date(at('15:38')));
  });
  it('catch-up: a third of the 24 h shortfall raises the bottom of the aim, never past the top', () => {
    const p = readPlan({ target: { min_ml: 75, max_ml: 90 }, nursing_ml_per_min: 3, every_min: 180 }); // daily 600–720
    const now = new Date(at('23:00'));
    const day = (ml: number) => ['00:00', '03:00', '06:00', '09:00', '12:00', '15:00', '18:00', '21:00'].map((t) => bottle(t, ml));
    expect(aimAt(day(80), p, null, now)).toEqual({ min: 75, max: 90, catchUp: false }); // 640 ml: on track
    expect(aimAt(day(72), p, null, now)).toEqual({ min: 83, max: 90, catchUp: true }); // 576: 24 short → +8
    expect(aimAt(day(50), p, null, now)).toEqual({ min: 90, max: 90, catchUp: true }); // 400: capped at the top
  });
  it('catch-up judges the last 24 h against the target at the middle of the window', () => {
    const now = new Date(2026, 9, 29, 22, 0); // day 15.92 for a 2026-10-14 birth
    const mid = dailyTargetAt(DEFAULT_PLAN, '2026-10-14', new Date(2026, 9, 29, 10, 0))!;
    const end = dailyTargetAt(DEFAULT_PLAN, '2026-10-14', now)!;
    expect(end.min).toBeGreaterThan(mid.min);
    const evs = [{ type: 'bottle', started_at: new Date(2026, 9, 29, 12, 0).toISOString(), ended_at: new Date(2026, 9, 29, 12, 0).toISOString(), bottle_ml: mid.min }];
    expect(aimAt(evs, DEFAULT_PLAN, '2026-10-14', now)?.catchUp).toBe(false);
  });
  it('catch-up counts the same 24 h as Reports → Daily, even when a feed straddles the start', () => {
    // Nursing 22:50 the day before (outside), then a 90 ml bottle at 23:05 (inside, same feed).
    const p = readPlan({ target: { min_ml: 75, max_ml: 90 }, nursing_ml_per_min: 3, every_min: 180 });
    const now = new Date(at('23:00'));
    const evs = [
      { type: 'nursing', started_at: '2026-10-23T22:50:00', ended_at: '2026-10-23T23:00:00', bottle_ml: null },
      { type: 'bottle', started_at: '2026-10-23T23:05:00', ended_at: '2026-10-23T23:05:00', bottle_ml: 90 },
      ...['02:00', '05:00', '08:00', '11:00', '14:00', '17:00', '20:00'].map((t) => bottle(t, 80)),
    ];
    expect(intakeLast24(evs, p, now)).toBe(650);
    expect(aimAt(evs, p, null, now)?.catchUp).toBe(false); // 650 ≥ 600: on track
  });
  it('daily target: the handout curve by age, or 8 × the family range', () => {
    expect(dailyTargetAt(DEFAULT_PLAN, '2026-10-14', new Date(2026, 9, 25))).toEqual({ min: 590, max: 710 }); // day 11
    expect(dailyTargetAt(plan, null, new Date())).toEqual({ min: 600, max: 720 });
  });
});

describe('anchored schedule', () => {
  const anchor = { bedtime_min: 23 * 60, night_min: 240, tz: 'America/New_York', night2_min: null, day_gap_min: 150, day_gap_max: 180 };
  const plan = readPlan({ target: { min_ml: 90, max_ml: 110 }, nursing_ml_per_min: 3, every_min: 180, anchor, min_feeds: 8 });
  const Z = (iso: string) => new Date(iso);
  const bottleAt = (iso: string, ml: number) => ({ type: 'bottle', started_at: iso, ended_at: iso, bottle_ml: ml });
  const gapH = (iso: string) => anchoredGapMin(Date.parse(iso), anchor, 8) / 60;

  it('finds the bedtime feed in the household time zone, including across a DST change', () => {
    const { prev, next } = anchorsAround(Date.parse('2026-11-03T12:00:00Z'), anchor); // 7 AM EST
    expect(new Date(prev).toISOString()).toBe('2026-11-03T04:00:00.000Z'); // 11 PM EST the night before
    expect(new Date(next).toISOString()).toBe('2026-11-04T04:00:00.000Z');
    // 2026-11-01 is the fall-back day: 11 PM EDT on Oct 31 is 03:00Z, 11 PM EST on Nov 1 is 04:00Z.
    const dst = anchorsAround(Date.parse('2026-11-01T15:00:00Z'), anchor);
    expect(new Date(dst.prev).toISOString()).toBe('2026-11-01T03:00:00.000Z');
    expect(new Date(dst.next).toISOString()).toBe('2026-11-02T04:00:00.000Z');
  });
  it('bedtime feed buys the night stretch; the day splits into equal gaps that land on 11 PM', () => {
    expect(gapH('2026-11-03T04:00:00Z')).toBe(4); // 11 PM → 3 AM
    expect(gapH('2026-11-03T04:45:00Z')).toBe(4); // a 11:45 PM feed is still the bedtime feed
    expect(gapH('2026-11-03T08:00:00Z')).toBeCloseTo(20 / 7); // 3 AM: 7 gaps of 2 h 51 m to 11 PM
    expect(gapH('2026-11-03T10:30:00Z')).toBeCloseTo(17.5 / 6); // a late 5:30 AM feed: the rest re-divided (gaps up to 15% over 2 h 51 m)
  });
  it('the evening never gets one long gap, and only a feed from 10 PM is the bedtime feed', () => {
    expect(gapH('2026-11-03T23:45:00Z')).toBeCloseTo(4.25 / 2); // 6:45 PM, 4¼ h left: two gaps, not one of 4¼ h
    expect(gapH('2026-11-04T01:04:00Z')).toBeCloseTo(176 / 60); // 8:04 PM, 2 h 56 m left: one gap, not two of 1½ h
    expect(gapH('2026-11-04T02:35:00Z')).toBe(4); // 9:35 PM: too close to 11 PM for a gap, so it's the bedtime feed (2026-11-07)
    expect(gapH('2026-11-04T01:30:00Z')).toBeCloseTo(150 / 60); // 8:30 PM, 2½ h left: still a day feed
    expect(gapH('2026-11-04T03:00:00Z')).toBe(4); // 10:00 PM is the bedtime feed
    expect(gapH('2026-11-04T05:20:00Z')).toBeCloseTo(4); // 12:20 AM still is (up to 1½ h after)
  });
  it('next feed: a full feed buys the planned gap, more buys no more, a half feed half', () => {
    const now = Z('2026-11-03T08:30:00Z');
    const aim = planAim(plan, null, now)!; // 8 × 90–110 ml a day ÷ 8 feeds = 100 ml each, ±5%
    expect(aim).toEqual({ min: 95, max: 105 });
    const due = (ml: number) => nextFeed(feeds([bottleAt('2026-11-03T08:00:00Z', ml)], plan), plan, null, now)!.due.getTime();
    const g = (20 / 7) * 3_600_000, t0 = Date.parse('2026-11-03T08:00:00Z');
    expect(due(100)).toBeCloseTo(t0 + g, -3);
    expect(due(140)).toBeCloseTo(t0 + g, -3);
    expect(due(50)).toBeCloseTo(t0 + g / 2, -3);
  });
  it('plans at least the minimum feeds; the slots run from bedtime to bedtime', () => {
    const slots = planSlots(plan, null, Z('2026-11-03T12:00:00Z')).map((d) => d.toISOString().slice(11, 16));
    expect(slots).toEqual(['04:00', '08:00', '10:51', '13:42', '16:34', '19:25', '22:17', '01:08']);
    expect(feedsPerDay(readPlan({ ...plan, min_feeds: 9 }), null, new Date())).toBe(9);
  });
});

describe('anchored aim: even feeds, catch-up from the last 24 hours', () => {
  const anchor = { bedtime_min: 23 * 60, night_min: 240, tz: 'America/New_York', night2_min: null, day_gap_min: 150, day_gap_max: 180 };
  const plan = readPlan({ target: { min_ml: 90, max_ml: 110 }, nursing_ml_per_min: 3, every_min: 180, anchor, min_feeds: 8 }); // band 720–880 ml a day, 100 ml a feed
  const b = (iso: string, ml: number) => ({ type: 'bottle', started_at: iso, ended_at: iso, bottle_ml: ml });
  // A full planned day: 11 PM, 3:00, 5:51, 8:43, 11:34 AM, 2:26, 5:17, 8:09 PM (EST = UTC−5)
  const slots = ['2026-11-04T04:00:00Z', '2026-11-04T08:00:00Z', '2026-11-04T10:51:00Z', '2026-11-04T13:43:00Z', '2026-11-04T16:34:00Z', '2026-11-04T19:26:00Z', '2026-11-04T22:17:00Z', '2026-11-05T01:09:00Z'];
  const at = (iso: string) => new Date(iso);

  it('on track or ahead over 24 h: the planned feed, never lowered', () => {
    const now = at('2026-11-04T20:00:00Z'); // 3 PM, after the 2:26 feed
    expect(anchoredAim(slots.slice(0, 6).map((t) => b(t, 100)).concat(b('2026-11-03T22:17:00Z', 100), b('2026-11-04T01:09:00Z', 100)), plan, null, now))
      .toEqual({ min: 95, max: 105, catchUp: false });
    expect(anchoredAim(slots.slice(0, 6).map((t) => b(t, 150)), plan, null, now)!.min).toBe(95); // ahead: still a normal feed
  });
  it('behind over 24 h: a third of the shortfall, capped at 1¼ of a feed and the top value', () => {
    const now = at('2026-11-04T20:00:00Z');
    const a = anchoredAim(slots.slice(0, 6).map((t) => b(t, 100)), plan, null, now)!; // 600 in 24 h: 120 short → +40, capped at 110
    expect(a.catchUp).toBe(true);
    expect(a.max).toBe(110);
    const small = anchoredAim(slots.slice(0, 6).map((t) => b(t, 100)).concat(b('2026-11-03T22:17:00Z', 100)), plan, null, now)!; // 700: 20 short → +7
    expect(small).toEqual({ min: 101, max: 110, catchUp: true });
  });
  it('a shorter gap gets a proportionally smaller planned feed', () => {
    // On track, last feed 6:45 PM: 4¼ h to bedtime is split in two, so 8:53 PM follows ~2 h 8 m (0.74 of a feed).
    const evs = [...slots.slice(0, 6).map((t) => b(t, 100)), b('2026-11-04T23:45:00Z', 100), b('2026-11-04T01:09:00Z', 100)];
    const aim = anchoredAim(evs, plan, null, at('2026-11-05T00:30:00Z'))!;
    expect(aim).toEqual({ min: 71, max: 78, catchUp: false });
  });
  it('8:04 PM, 82 ml: no full feed asked 70 minutes later; the next one is the bedtime feed', () => {
    const evs = [...slots.slice(0, 7).map((t) => b(t, 100)), b('2026-11-04T01:09:00Z', 100), b('2026-11-05T01:04:00Z', 82)];
    const due = nextFeed(feeds(evs, plan), plan, null, at('2026-11-05T01:10:00Z'))!.due;
    expect(due.getTime() - Date.parse('2026-11-05T01:04:00Z')).toBeGreaterThan(2 * 3_600_000); // not ~1 h
    expect(anchoredAim(evs, plan, null, at('2026-11-05T01:30:00Z'))).toEqual({ min: 95, max: 105, catchUp: false }); // bedtime feed: a full feed
  });
  it("while a feed is open, the next feed gets its own aim (not the open feed's)", () => {
    // On track; a feed at 8:43 AM, then an early one at 9:43 AM (1 h gap) still open at 9:50.
    const evs = [b('2026-11-03T22:17:00Z', 100), b('2026-11-04T01:09:00Z', 100), ...slots.slice(0, 4).map((t) => b(t, 100)), b('2026-11-04T14:43:00Z', 95)];
    const now = at('2026-11-04T14:50:00Z');
    const open = anchoredAim(evs, plan, null, now)!; // the early feed: planned ~35 ml for its 1 h gap
    const next = anchoredAim(evs, plan, null, now, { next: true })!; // the following feed: ~93 ml for its ~2 h 39 m gap
    expect(open.max).toBeLessThan(50); // ~35 planned, catch-up up to 1¼ (+5% range)
    expect(next.min).toBeGreaterThan(85);
  });
  it("yesterday evening's big feeds count: no catch-up when the last 24 h are over the band", () => {
    // The case from 2026-11-05: on the bedtime-to-bedtime budget this asked ~130 ml.
    const evs = [b('2026-11-04T00:00:00Z', 160), b('2026-11-04T01:30:00Z', 150), ...slots.slice(0, 6).map((t) => b(t, 98))];
    const aim = anchoredAim(evs, plan, null, at('2026-11-04T20:00:00Z'))!;
    expect(aim.catchUp).toBe(false); // ~a normal feed (98 ml after a slightly short gap), not ~130
    expect(aim.max).toBeLessThanOrEqual(105);
  });
});

describe('two night gaps (from day 21)', () => {
  const anchor = { bedtime_min: 23 * 60, night_min: 300, tz: 'America/New_York', night2_min: 300, day_gap_min: 150, day_gap_max: 180 };
  const plan = readPlan({ target: { min_ml: 90, max_ml: 110 }, nursing_ml_per_min: 3, every_min: 180, anchor, min_feeds: 8 });
  const t = new Date('2026-11-08T17:00:00Z'); // noon EST
  const gapH = (iso: string) => anchoredGap(Date.parse(iso), plan.anchor!, anchorShape(plan, null, new Date(iso))).min / 60;

  it('11 PM, 5 h, a night feed, 5 h, then the day in 2½–3 h gaps: no feed count to meet', () => {
    expect(anchorShape(plan, null, t)).toMatchObject({ two: true, feeds: 7, daySpacing: 168 }); // 14 h ÷ 5 gaps = 2 h 48 m
    expect(planSlots(plan, null, t).map((d) => d.toISOString().slice(11, 16)))
      .toEqual(['04:00', '09:00', '14:00', '16:48', '19:36', '22:24', '01:12']); // 11 PM, 4 AM, 9 AM, 11:48, 2:36, 5:24, 8:12 PM
  });
  it('the bedtime feed and the night feed each buy a night gap; day feeds re-divide the time to bedtime', () => {
    expect(gapH('2026-11-08T04:00:00Z')).toBe(5); // 11 PM
    expect(gapH('2026-11-08T09:00:00Z')).toBe(5); // 4 AM night feed
    expect(gapH('2026-11-08T07:30:00Z')).toBe(5); // woke early at 2:30 AM: still the night feed
    expect(gapH('2026-11-08T14:00:00Z')).toBeCloseTo(2.8); // 9 AM: 14 h ÷ 5
    expect(gapH('2026-11-08T15:00:00Z')).toBeCloseTo(13 / 5); // a late 10 AM: 13 h ÷ 5 = 2 h 36 m
    expect(gapH('2026-11-09T02:50:00Z')).toBe(5); // 9:50 PM: under 2½ h before 11 PM → the bedtime feed, then 5 h (2026-11-07)
    expect(gapH('2026-11-09T01:20:00Z')).toBeCloseTo(160 / 60); // 8:20 PM, 2 h 40 m left: one more day gap to 11 PM
  });
  it('a feed under 2 h before bedtime is the bedtime feed; the evening is never split so a feed lands in that window', () => {
    expect(slotKind(Date.parse('2026-11-09T02:05:00Z'), plan.anchor!, anchorShape(plan, null, t))).toBe('bedtime'); // 9:05 PM
    expect(slotKind(Date.parse('2026-11-09T01:55:00Z'), plan.anchor!, anchorShape(plan, null, t))).toBe('day'); // 8:55 PM, 2 h 5 m left
    expect(gapH('2026-11-09T00:10:00Z')).toBeCloseTo(230 / 60); // 7:10 PM, 3 h 50 m left: one gap, not two of 1 h 55 m
  });
  it('splits awkward stretches toward the range, shorter on a tie', () => {
    expect(pickGaps(840, 150, 180)).toBe(5);
    expect(pickGaps(240, 150, 180)).toBe(2); // two of 2 h beat one of 4 h
    expect(pickGaps(170, 150, 180)).toBe(1);
  });
  it('only from day 21: before that the one-night plan applies', () => {
    expect(anchorShape(plan, '2026-10-25', t).two).toBe(false); // day 14
    expect(anchorShape(plan, '2026-10-14', t).two).toBe(true); // day 25
    expect(anchorShape(readPlan({ ...plan, anchor: { ...anchor, night2_min: null } }), null, t).two).toBe(false);
  });
  it('the amount per feed follows the planned feeds (daily target ÷ 7), within the top value', () => {
    expect(planAim(plan, null, t)).toEqual({ min: 109, max: 110 }); // 800 ÷ 7 ≈ 114, capped at 110
  });
});

describe('feeds across the day', () => {
  const anchor = { bedtime_min: 23 * 60, night_min: 300, tz: 'America/New_York', night2_min: 300, day_gap_min: 150, day_gap_max: 180 };
  const plan = readPlan({ target: { min_ml: 90, max_ml: 110 }, nursing_ml_per_min: 3, every_min: 180, anchor, min_feeds: 8 });
  const b = (iso: string, ml: number) => ({ type: 'bottle', started_at: iso, ended_at: iso, bottle_ml: ml });
  const evs = [b('2026-11-07T04:10:00Z', 120), b('2026-11-07T09:00:00Z', 110), b('2026-11-07T14:00:00Z', 90), // yesterday's day
    b('2026-11-08T04:05:00Z', 130), b('2026-11-08T09:10:00Z', 100), b('2026-11-08T14:00:00Z', 80)]; // today's, so far
  const now = new Date('2026-11-08T17:00:00Z'); // noon EST

  it('one window per day from the bedtime moment, newest first, today still filling', () => {
    const d = dayProfiles(feeds(evs, plan), plan, 3, now);
    expect(d.map((x) => x.start.toISOString())).toEqual(['2026-11-08T04:00:00.000Z', '2026-11-07T04:00:00.000Z', '2026-11-06T04:00:00.000Z']);
    expect(d[0].points.map((p) => [p.x, p.y])).toEqual([[5, 130], [310, 100], [600, 80]]);
    expect(d[1].points).toHaveLength(3);
    expect(d[2].points).toHaveLength(0);
  });
  it('the smooth line runs between the first and last feed and stays within their amounts', () => {
    const s = dayProfiles(feeds(evs, plan), plan, 1, now)[0].smooth;
    expect(s[0].x).toBe(5);
    expect(s[s.length - 1].x).toBe(600);
    expect(Math.max(...s.map((p) => p.y))).toBeLessThanOrEqual(130);
    expect(Math.min(...s.map((p) => p.y))).toBeGreaterThanOrEqual(80);
  });
  it('without an anchor, days run midnight to midnight', () => {
    const d = dayProfiles(feeds(evs, readPlan({ ...plan, anchor: null })), readPlan({ ...plan, anchor: null }), 1, now);
    expect(d[0].start.getHours()).toBe(0);
  });
});

describe('long nights (design doc §8a AF)', () => {
  const anchor = (n1: number, n2: number | null) => ({ bedtime_min: 1380, night_min: n1, night2_min: n2, tz: 'America/New_York', day_gap_min: 150, day_gap_max: 180 });
  it('night gaps up to 10 h; both together at most 12 h', () => {
    expect(readPlan({ anchor: anchor(540, null) }).anchor?.night_min).toBe(540);
    expect(readPlan({ anchor: anchor(600, null) }).anchor?.night_min).toBe(600);
    expect(readPlan({ anchor: anchor(660, null) }).anchor).toBeNull();
    expect(readPlan({ anchor: anchor(420, 300) }).anchor?.night2_min).toBe(300);
    expect(readPlan({ anchor: anchor(480, 300) }).anchor?.night2_min).toBeNull(); // 13 h: back to one night gap
  });
  it('a 9 h night spreads the feeds over the other 15 h', () => {
    const plan = readPlan({ anchor: anchor(540, null), min_feeds: 6 });
    expect(anchorShape(plan, null, new Date('2026-12-15T12:00:00Z'))).toMatchObject({ two: false, feeds: 6, daySpacing: 180 });
    const eight = readPlan({ anchor: anchor(540, null) });
    expect(anchorShape(eight, null, new Date('2026-12-15T12:00:00Z')).daySpacing).toBeCloseTo(900 / 7); // 8 feeds: about 2 h 9 m apart
  });
});
