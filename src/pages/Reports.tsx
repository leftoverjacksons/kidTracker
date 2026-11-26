import {
  IonButton, IonContent, IonHeader, IonItem, IonLabel, IonList, IonListHeader, IonPage, IonRefresher,
  IonRefresherContent, IonSegment, IonSegmentButton, IonSelect, IonSelectOption, IonSpinner, IonTitle, IonToolbar, useIonToast,
} from '@ionic/react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import BarChart from '../components/charts/BarChart';
import LineChart from '../components/charts/LineChart';
import GrowthChart from '../components/charts/GrowthChart';
import WeightChangeChart from '../components/charts/WeightChangeChart';
import { weightChange } from '../lib/weight';
import { dailyTargetAt, dayProfiles, feedsPerDay, feedTarget, medianFeedByDay, feeds, pumpsWithFeeds, readPlan } from '../lib/feeding';
import DayProfileChart from '../components/charts/DayProfileChart';
import { useData } from '../lib/data';
import { formatDuration, formatLength, formatVolume, formatWeight, startOfDay } from '../lib/format';
import { useHousehold } from '../lib/household';
import BottleReport from '../components/BottleReport';
import DailyReport from '../components/DailyReport';
import ReportSection from '../components/ReportSection';
import { bottleByContents, dailyCharts, fillDays, isoDay, trimLeading, type DailyRow } from '../lib/reports';
import { EXPORTS, runExport } from '../lib/exports';
import { supabase } from '../lib/supabase';
import { cmToIn, mlToOz } from '../lib/units';
import { ageInMonths, chartMonths, normalCdf, ordinal, percentile, RAPID_GAIN_Z, weightGuard, type GuardBaseline, type Measure } from '../lib/who';

export interface GrowthRow { started_at: string; weight_g: number | null; length_cm: number | null; head_cm: number | null }

export default function Reports() {
  const { baby, settings, me, viewer } = useHousehold();
  const data = useData();
  const [toast] = useIonToast();
  const [days, setDays] = useState(14);
  // Overview (daily charts) or Bottles (per-feed comparison by bottle brand), remembered per phone.
  // Overview, Bottles (per-feed comparison by bottle brand) or Daily (last 24 h), remembered per phone.
  type Tab = 'overview' | 'bottles' | 'daily';
  const [tab, setTab] = useState<Tab>(() => { try { const t = localStorage.getItem('kt.reportsTab'); return t === 'bottles' || t === 'daily' ? t : 'overview'; } catch { return 'overview'; } });
  const pickTab = (t: Tab) => { setTab(t); try { localStorage.setItem('kt.reportsTab', t); } catch { /* ignore */ } };
  const [rows, setRows] = useState<DailyRow[] | null>(null);
  const [growth, setGrowth] = useState<GrowthRow[]>([]);
  const [sleeps, setSleeps] = useState<{ start_date: string; duration_min: number }[]>([]);
  const [bottles, setBottles] = useState<{ start_date: string; bottle_ml: number | null; bottle_contents: string | null }[]>([]);
  const [pumps, setPumps] = useState<{ start_date: string; pump_left_ml: number | null; pump_right_ml: number | null }[]>([]);
  const [missing, setMissing] = useState(false);

  const load = useCallback(async () => {
    if (!supabase || !baby) return;
    const from = isoDay(new Date(startOfDay(new Date()).getTime() - (days - 1) * 86_400_000));
    const [d, g, sl, pu, bo] = await Promise.all([
      supabase.from('v_daily_summary').select('*').eq('baby_id', baby.id).gte('day', from),
      supabase.from('v_growth').select('started_at,weight_g,length_cm,head_cm').eq('baby_id', baby.id).order('started_at'),
      supabase.from('v_sleep').select('start_date,duration_min').eq('baby_id', baby.id).gte('start_date', from),
      supabase.from('v_pumps').select('start_date,pump_left_ml,pump_right_ml').eq('baby_id', baby.id).gte('start_date', from),
      supabase.from('v_feeds').select('start_date,bottle_ml,bottle_contents').eq('baby_id', baby.id).eq('feed_type', 'bottle').gte('start_date', from),
    ]);
    if (d.error) {
      // View not created yet: migration 0002 has not been run.
      if (/v_daily_summary|schema cache|does not exist/i.test(d.error.message)) setMissing(true);
      else void toast({ message: d.error.message, color: 'danger', duration: 4000 });
      return;
    }
    setMissing(false);
    setRows(trimLeading(fillDays((d.data ?? []) as DailyRow[], days)));
    setGrowth((g.data ?? []) as GrowthRow[]);
    setSleeps((sl.data ?? []) as { start_date: string; duration_min: number }[]);
    setPumps((pu.data ?? []) as typeof pumps);
    setBottles((bo.data ?? []) as typeof bottles);
  }, [baby, days, toast]);

  // Reload when the range changes or anything is logged.
  useEffect(() => { void load(); }, [load, data.events]);

  const oz = settings.volume_unit === 'oz';
  const fmtVolAxis = useCallback((v: number) => `${Math.round(v * 10) / 10}`, []);
  const fmtCount = useCallback((v: number) => String(Math.round(v * 10) / 10), []);
  const fmtHours = useCallback((m: number) => (m < 60 ? `${Math.round(m)}m` : `${Math.round((m / 60) * 10) / 10}h`), []);
  const fmtMin = useCallback((m: number) => `${Math.round(m)}m`, []);
  const toVol = useCallback((ml: number) => (oz ? Math.round(mlToOz(ml) * 10) / 10 : Math.round(ml)), [oz]);

  const view = useMemo(() => (rows ? dailyCharts(rows, { sleeps, bottles, pumps, birthDate: baby?.birth_date ?? null, toVol }) : null),
    [rows, toVol, sleeps, pumps, bottles, baby?.birth_date]);


  const volUnit = oz ? 'oz' : 'ml';
  const lastW = [...growth].reverse().find((g) => g.weight_g != null);
  const latestWeight = lastW ? `${formatWeight(Number(lastW.weight_g), settings)} · ${new Date(lastW.started_at).toLocaleDateString([], { month: 'short', day: 'numeric' })}` : undefined;

  // Typical (median) feed vs. the target (design doc §8a Q), and pump sessions paired with a feed.
  const plan = useMemo(() => readPlan(settings.feeding_plan), [settings.feeding_plan]);
  // Feeds across the day (design doc §8a AA): how many days to overlay, remembered per phone.
  const [profileDays, setProfileDays] = useState<number>(() => { try { return Number(localStorage.getItem('kt.profileDays')) || 3; } catch { return 3; } });
  const pickProfileDays = (n: number) => { setProfileDays(n); try { localStorage.setItem('kt.profileDays', String(n)); } catch { /* private mode */ } };
  const [profileSmooth, setProfileSmooth] = useState<boolean>(() => { try { return localStorage.getItem('kt.profileLine') !== 'straight'; } catch { return true; } });
  const pickProfileLine = (smooth: boolean) => { setProfileSmooth(smooth); try { localStorage.setItem('kt.profileLine', smooth ? 'smooth' : 'straight'); } catch { /* private mode */ } };
  const profiles = useMemo(() => dayProfiles(feeds(data.events, plan), plan, profileDays), [data.events, plan, profileDays]);
  // Total milk output (design doc §8a AC): pumped plus nursing (minutes × the credit), stacked.
  const milkOut = useMemo(() => {
    if (!rows || !view) return null;
    const pumped = rows.map((r) => Number(r.pump_ml) || 0);
    const nursed = rows.map((r) => ((Number(r.nursing_left_min) || 0) + (Number(r.nursing_right_min) || 0)) * plan.nursing_ml_per_min);
    const p = pumped.reduce((a, b) => a + b, 0), n = nursed.reduce((a, b) => a + b, 0);
    if (p + n <= 0) return null;
    return {
      series: [
        { label: 'Pumped', short: 'Pump', data: pumped.map(toVol) },
        { label: 'Nursing (estimated)', short: 'Nurse', data: nursed.map(toVol) },
      ],
      share: `Over these days: pumped ${Math.round((100 * p) / (p + n))}%, nursing ${Math.round((100 * n) / (p + n))}%.`,
    };
  }, [rows, view, plan.nursing_ml_per_min, toVol]);
  const toVolRaw = useCallback((ml: number) => (settings.volume_unit === 'oz' ? mlToOz(ml) : ml), [settings.volume_unit]);
  const feedView = useMemo(() => {
    if (!rows) return null;
    const fd = feeds(data.events, plan);
    const days = rows.map((r) => r.day);
    const avg = medianFeedByDay(fd, days, isoDay);
    const t = days.map((d) => feedTarget(plan, baby?.birth_date ?? null, new Date(`${d}T12:00`)));
    const from = new Date(`${days[0]}T00:00`);
    // Today's per-feed range and today's middle-sized feed so far, in the legend (like Total intake).
    const tk = t[t.length - 1], mk = avg[avg.length - 1];
    const todayFeed = view?.partial && tk ? ` · today ${toVol(tk.min)}–${toVol(tk.max)} ${volUnit}${mk != null ? `, median so far ${toVol(mk)} ${volUnit}` : ''}` : '';
    return {
      has: avg.some((v) => v != null),
      series: [{ label: 'Typical feed', data: avg.map((v) => (v == null ? null : toVol(v))) }],
      band: { from: t.map((x) => (x ? toVol(x.min) : null)), to: t.map((x) => (x ? toVol(x.max) : null)),
        label: (plan.anchor ? `Our plan (daily target ÷ ${feedsPerDay(plan, baby?.birth_date ?? null, new Date())} feeds)` : plan.target === 'age' ? 'Target by age (handout, then AAP)' : 'Our target') + todayFeed },
      pumps: pumpsWithFeeds(data.events, fd, from),
      intake: (() => {
        // Everything he took each day: bottles by contents plus nursing minutes × the credit.
        const b = bottleByContents(bottles, days);
        const other = rows.map((r, k) => Math.max(0, r.bottle_ml - b.breastMilk[k] - b.formula[k]));
        const nursed = rows.map((r) => (r.nursing_left_min + r.nursing_right_min) * plan.nursing_ml_per_min);
        const daily = days.map((d) => dailyTargetAt(plan, baby?.birth_date ?? null, new Date(`${d}T12:00`)));
        // Today's range and how much he's had so far, in the legend, so the gap reads at a glance.
        const k = days.length - 1, tgt = daily[k];
        const soFar = b.breastMilk[k] + b.formula[k] + other[k] + nursed[k];
        const today = view?.partial && tgt ? ` · today ${toVol(tgt.min)}–${toVol(tgt.max)} ${volUnit}, so far ${nursed[k] > 0 ? '~' : ''}${toVol(soFar)} ${volUnit}` : '';
        const series = [
          { label: 'Breast milk (bottle)', short: 'BM', data: b.breastMilk.map(toVol), hue: 'blue' as const },
          { label: 'Formula', short: 'F', data: b.formula.map(toVol), hue: 'coral' as const },
          ...(other.some((v) => v > 0) ? [{ label: 'Mixed / not labelled', short: 'Mix', data: other.map(toVol), hue: 'gray' as const }] : []),
          ...(nursed.some((v) => v > 0) ? [{ label: 'Nursing (estimated)', short: 'N', data: nursed.map(toVol), hue: 'teal' as const }] : []),
        ];
        return {
          has: series.some((x) => x.data.some((v) => v > 0)),
          series, hues: series.map((x) => x.hue),
          band: { from: daily.map((x) => (x ? toVol(x.min) : null)), to: daily.map((x) => (x ? toVol(x.max) : null)),
            label: (plan.target === 'age' ? 'Daily target by age (handout, held to 6 months)' : '8 feeds × our target') + today },
        };
      })(),
    };
  }, [rows, data.events, plan, baby?.birth_date, toVol, bottles, view?.partial, volUnit]);

  return (
    <IonPage>
      <IonHeader><IonToolbar><IonTitle>Reports</IonTitle></IonToolbar></IonHeader>
      <IonContent className="ion-padding">
        <IonRefresher slot="fixed" onIonRefresh={async (e) => { await load(); e.detail.complete(); }}>
          <IonRefresherContent />
        </IonRefresher>
        {missing ? (
          <div className="empty">
            <p><b>One-time setup needed.</b></p>
            <p>Run <code>supabase/migrations/0002_reports.sql</code> in the Supabase SQL Editor, then pull down to refresh.</p>
          </div>
        ) : !view ? <div className="centered"><IonSpinner /></div> : (
          <>
            <IonSegment className="reports-tabs" value={tab} onIonChange={(e) => pickTab(e.detail.value as Tab)}>
              <IonSegmentButton value="overview">Overview</IonSegmentButton>
              <IonSegmentButton value="bottles">Bottles</IonSegmentButton>
              <IonSegmentButton value="daily">Daily</IonSegmentButton>
            </IonSegment>
            {/* Daily is always the last 24 hours, so the range only applies to the other two. */}
            {tab !== 'daily' && (
              <IonSegment className="reports-range" value={String(days)} onIonChange={(e) => setDays(Number(e.detail.value))}>
                <IonSegmentButton value="7">7 days</IonSegmentButton>
                <IonSegmentButton value="14">14 days</IonSegmentButton>
                <IonSegmentButton value="30">30 days</IonSegmentButton>
              </IonSegment>
            )}
            {tab === 'daily' ? <DailyReport avg={view.avg} avgDays={view.avgDays} /> : tab === 'bottles' ? <BottleReport days={days} /> : <>

            {/* Grouped and collapsible (design doc §8a U); summaries use the daily averages above. */}
            <ReportSection id="feeding" title="Feeding" icon="bottle" defaultOpen
              summary={`${fmtCount(view.avg.feeds)} feeds · ${formatVolume(view.avg.bottleMl, settings)} bottle a day`}>
                {feedView?.intake.has && (
                <LineChart partialLast={view.partial} stacked title={`Total intake per day (${volUnit}, estimated)`} labels={view.labels}
                  series={feedView.intake.series} hues={feedView.intake.hues} format={fmtVolAxis} band={feedView.intake.band}
                  note={`Shaded areas stack: the top edge is everything he took. Nursing counts as ${plan.nursing_ml_per_min} ml per minute.`} />
              )}
                {feedView?.has && (
                <LineChart partialLast={view.partial} title={`Typical feed (${volUnit}, estimated)`} labels={view.labels} series={feedView.series}
                  format={fmtVolAxis} hues={['teal']} band={feedView.band}
                  note={`The middle-sized feed of each day (median), so an odd snack doesn't pull it down. A feed is the bottles and nursing less than 20 minutes apart; nursing counts as ${plan.nursing_ml_per_min} ml per minute (Settings → Feeding plan).`} />
              )}
                {/* Always shown, so the pickers stay reachable even when the chosen days have no feeds yet. */}
                <DayProfileChart title={`Feeds across the day (${volUnit}, estimated)`} days={profiles} toDisplay={toVolRaw} format={fmtVolAxis} smooth={profileSmooth}
                  controls={<>
                    <IonItem lines="none" className="profile-days">
                      <IonSelect label="Days shown" value={profileDays} interface="popover" onIonChange={(e) => pickProfileDays(Number(e.detail.value))}>
                        {[1, 2, 3, 4, 5, 6, 7].map((n) => <IonSelectOption key={n} value={n}>{n === 1 ? 'Today' : `${n} days`}</IonSelectOption>)}
                      </IonSelect>
                    </IonItem>
                    <IonItem lines="none" className="profile-days">
                      <IonSelect label="Line" value={profileSmooth ? 'smooth' : 'straight'} interface="popover" onIonChange={(e) => pickProfileLine(e.detail.value === 'smooth')}>
                        <IonSelectOption value="smooth">Smoothed</IonSelectOption>
                        <IonSelectOption value="straight">Dot to dot</IonSelectOption>
                      </IonSelect>
                    </IonItem>
                  </>}
                  note={`Each dot is a feed at the time it started, from ${plan.anchor ? 'the bedtime feed' : 'midnight'} to the same time the next day; the line is ${profileSmooth ? 'a smoothed amount through the day (a moving average about 1½ h wide)' : 'drawn straight from feed to feed'}. Today is teal; earlier days are blue, fading into the past. Tap a day in the legend to hide it.`} />
                <LineChart partialLast={view.partial} integer title="Feeds per day (nursing + bottle)" labels={view.labels} series={view.feeds} format={fmtCount} hues={['coral']}
                note="Entries less than 20 minutes apart count as one feed." />
                {view.has('longest_feed_interval_min') && (
                <LineChart partialLast={view.partial} integer minutesAxis title="Time between feeds" labels={view.labels} series={view.feedGap} format={fmtHours} hues={['teal', 'coral']}
                  note={`Start of one feed to the start of the next, by the day the feed started.${view.avg.feedIntervalMin ? ` Typical: every ${formatDuration(view.avg.feedIntervalMin * 60_000)}.` : ''}`} />
              )}
                {view.has('bottle_ml') && <LineChart partialLast={view.partial} title={`Bottle (${volUnit}) per day`} labels={view.labels} series={view.bottle.series} format={fmtVolAxis} hues={['teal', 'blue', 'coral']}
                  note={`Amount drunk.${view.bottle.hasMixed ? ' Mixed bottles count in the total only.' : ''}`} />}
                {(view.has('nursing_left_min') || view.has('nursing_right_min')) &&
                <LineChart partialLast={view.partial} integer stacked title="Nursing minutes per day" labels={view.labels} series={view.nursing} format={fmtMin} hues={['blue', 'coral']}
                  note="Shaded areas stack: the top edge is total nursing time." />}
            </ReportSection>
            <ReportSection id="sleep" title="Sleep" icon="sleep" summary={`${formatDuration(view.avg.sleepMin * 60_000)} a day`}>
                <LineChart partialLast={view.partial} integer minutesAxis stacked title="Sleep per day" labels={view.labels} series={view.sleep} format={fmtHours} hues={['blue', 'amber']}
                note="Shaded areas stack: the top edge is total sleep." />
                {view.has('sleeps') && (
                <LineChart partialLast={view.partial} integer minutesAxis title="Longest sleep stretch" labels={view.labels} series={view.longest} format={fmtHours} hues={['blue']}
                  note="The longest single sleep that started that day." />
              )}
            </ReportSection>
            <ReportSection id="diapers" title="Diapers" icon="diaper" summary={`${fmtCount(view.avg.wet)} wet · ${fmtCount(view.avg.dirty)} dirty a day`}>
                <BarChart partialLast={view.partial} integer title="Diapers per day" labels={view.labels} series={view.diapers} format={fmtCount} hues={['blue', 'amber']}
                guides={view.diaperGuides}
                note={view.diaperGuides.length ? 'Guide lines: a common first-two-weeks reference, counting the birth date as day 0 (wet ≈ days old up to 6+, dirty ≈ days old up to 3+). Ask your pediatrician what to expect for your baby.' : undefined} />
            </ReportSection>
            {view.has('pump_ml') && (
              <ReportSection id="pumping" title="Pumping" icon="pump" summary={`${formatVolume(view.avg.pumpMl, settings)} a day`}>
                    {view.has('pump_ml') && (
                  <LineChart partialLast={view.partial} title={`Milk pumped per day (${volUnit})`} labels={view.labels}
                    series={view.pumpSides} hues={['teal', 'blue', 'coral']} format={fmtVolAxis}
                    note={`Total and each breast, from the amount entered for each side of every pumping session.${feedView && feedView.pumps.total
                      ? ` Lined up with a feed (within 30 min): ${feedView.pumps.aligned} of ${feedView.pumps.total} sessions in this period.` : ''}`} />
                )}
                {milkOut && (
                  <LineChart partialLast={view.partial} stacked title={`Total milk output per day (${volUnit}, estimated)`} labels={view.labels}
                    series={milkOut.series} hues={['blue', 'teal']} format={fmtVolAxis}
                    note={`Shaded areas stack: pumped (measured) plus what he took nursing (nursing minutes × ${plan.nursing_ml_per_min} ml per minute, an estimate). ${milkOut.share}`} />
                )}
              </ReportSection>
            )}
            {view.has('tummy_min') && (
              <ReportSection id="tummy" title="Tummy time" icon="tummy_time" summary={`${fmtMin(view.avg.tummyMin)} a day`}>
                    {view.has('tummy_min') && <BarChart partialLast={view.partial} integer title="Tummy time per day" labels={view.labels} series={view.tummy} format={fmtMin} hues={['teal']} />}
              </ReportSection>
            )}
            {growth.length > 0 && (
              <ReportSection id="growth" title="Growth" icon="growth" summary={latestWeight}>
                <GrowthSection rows={growth} heading={false} />
              </ReportSection>
            )}
            </>}

            {!viewer && (
            <IonList inset>
              <IonListHeader><IonLabel>Export (last {days} days)</IonLabel></IonListHeader>
              <IonItem button detail={false} onClick={() => { window.location.hash = `#/print?days=${days}`; }}>
                <IonLabel><h3>Pediatrician summary</h3><p>One printable page. Use Print → Save as PDF.</p></IonLabel>
              </IonItem>
              {EXPORTS.map((x) => (
                <IonItem key={x.key} button detail={false} onClick={async () => {
                  const err = await runExport(x.key, baby!, settings, days, data.names);
                  void toast(err ? { message: err, color: 'danger', duration: 4000 } : { message: `${x.label} CSV saved`, duration: 1500 });
                }}>
                  <IonLabel><h3>{x.label} (CSV)</h3><p>{x.description}</p></IonLabel>
                </IonItem>
              ))}
            </IonList>
            )}
            <p className="hint">Signed in as {me?.display_name}. CSV files open in Excel or Google Sheets and use your display units.</p>
            <IonButton fill="clear" expand="block" onClick={() => void load()}>Refresh</IonButton>
          </>
        )}
      </IonContent>
    </IonPage>
  );
}

const BASELINES: { value: GuardBaseline; label: string; long: string }[] = [
  { value: '24h', label: '24-hour weight', long: 'his 24-hour weight' },
  { value: 'birth', label: 'Birth weight', long: 'his birth weight' },
  { value: '2w', label: '2-week weight', long: 'his weight at about 2 weeks' },
];

function GrowthSection({ rows, heading = true }: { rows: GrowthRow[]; heading?: boolean }) {
  const { baby, settings } = useHousehold();
  // Where the rapid-gain band starts (design doc §8a AB), per phone; default the 24-hour weight.
  const [baseline, setBaseline] = useState<GuardBaseline>(() => {
    try { const v = localStorage.getItem('kt.growthBaseline'); return v === 'birth' || v === '2w' ? v : '24h'; } catch { return '24h'; }
  });
  const pickBaseline = (v: GuardBaseline) => { setBaseline(v); try { localStorage.setItem('kt.growthBaseline', v); } catch { /* private mode */ } };
  const toLb = useCallback((kg: number) => (settings.weight_unit === 'lb_oz' ? kg * 2.20462262 : kg), [settings.weight_unit]);
  const toLen = useCallback((cm: number) => (settings.length_unit === 'in' ? cmToIn(cm) : cm), [settings.length_unit]);
  const fmtW = useCallback((v: number) => (settings.weight_unit === 'lb_oz' ? `${Math.round(v * 10) / 10} lb` : `${Math.round(v * 10) / 10} kg`), [settings.weight_unit]);
  const fmtL = useCallback((v: number) => `${Math.round(v * 10) / 10} ${settings.length_unit}`, [settings.length_unit]);

  const series = useMemo(() => {
    if (!baby?.birth_date) return null;
    const pts = (k: 'weight_g' | 'length_cm' | 'head_cm', scale: number) => rows
      .filter((r) => r[k] != null)
      .map((r) => ({ months: ageInMonths(baby.birth_date!, new Date(r.started_at)), value: Number(r[k]) * scale }))
      .filter((p) => p.months >= 0 && p.months <= 24);
    return { weight: pts('weight_g', 0.001), length: pts('length_cm', 1), head: pts('head_cm', 1) };
  }, [rows, baby]);

  // Weight vs. first (birth) weight: needs no WHO data, so it shows even without sex/birth date.
  const wc = useMemo(() => weightChange(rows), [rows]);
  const gToUnit = useCallback((g: number) => (settings.weight_unit === 'lb_oz' ? g / 453.59237 : g / 1000), [settings.weight_unit]);
  const fmtGrams = useCallback((g: number) => formatWeight(g, settings), [settings]);
  const birth = baby?.birth_date ? (() => { const [y, m, d] = baby.birth_date!.split('-').map(Number); return new Date(y, m - 1, d).getTime(); })() : null;
  // "Birth weight" if the first weight was logged within 2 days of birth, else "First weight".
  const baseLabel = wc && birth != null && wc.base.t - birth < 2 * 86_400_000 ? 'Birth weight' : 'First weight';
  const weightCard = wc && (
    <WeightChangeChart data={wc} toDisplay={gToUnit} unit={settings.weight_unit === 'lb_oz' ? 'lb' : 'kg'}
      formatWeight={fmtGrams} dayZero={birth ?? startOfDay(new Date(wc.base.t)).getTime()} baseLabel={baseLabel} />
  );

  if (rows.length === 0) return null;
  if (!baby?.birth_date || !baby.sex || !series) {
    return (
      <>
        {heading && <h2 className="section-title">Growth</h2>}
        {weightCard}
        <p className="hint">Set the baby's birth date and sex in Settings to also compare against WHO percentiles.</p>
      </>
    );
  }
  const age = ageInMonths(baby.birth_date, new Date());
  const maxMonths = chartMonths(age); // today three quarters of the way across, the rest is the weeks ahead
  const sex = baby.sex;
  const pct = (m: Measure, months: number, v: number) => {
    const p = percentile(sex, m, months, v);
    return p == null ? '' : ` (${p < 1 ? '<1st' : p > 99 ? '>99th' : ordinal(Math.round(p))} pct)`;
  };
  const last = rows[rows.length - 1];
  const lastAge = ageInMonths(baby.birth_date, new Date(last.started_at));
  // Rapid-gain guard (design doc §8a AB): the chosen reference weight's percentile ± 0.67 SD.
  const guardResult = weightGuard(sex, series.weight, baseline);
  const guard = 'missing' in guardResult ? null : guardResult;
  const base = BASELINES.find((b) => b.value === baseline)!;
  const p = (z: number) => ordinal(Math.max(1, Math.min(99, Math.round(normalCdf(z) * 100))));
  const guardNote = guard
    ? `Teal band: within ${RAPID_GAIN_Z} SD of ${base.long}'s percentile (${p(guard.z0)}), so the ${p(guard.lo)}–${p(guard.hi)}. Climbing above it counts as rapid weight gain, which studies link with later overweight; dropping below it is worth asking about too. Now ${p(guard.zNow)} (${guard.change >= 0 ? '+' : '−'}${Math.abs(guard.change).toFixed(2)} SD since then).`
    : baseline === '24h' ? 'No band: no weight logged 12–48 hours after his birth weight. Add the hospital\'s 24-hour weight (Growth, with its date and time), or pick another starting point.'
    : baseline === 'birth' ? 'No band: no weight logged in his first 2 days.'
    : 'No band: no weight logged between 10 and 21 days old.';
  const baselinePicker = (
    <IonItem lines="none" className="profile-days">
      <IonSelect label="Band from" value={baseline} interface="popover" onIonChange={(e) => pickBaseline(e.detail.value as GuardBaseline)}>
        {BASELINES.map((b) => <IonSelectOption key={b.value} value={b.value}>{b.label}</IonSelectOption>)}
      </IonSelect>
    </IonItem>
  );

  return (
    <>
      {heading && <h2 className="section-title">Growth</h2>}
      <p className="hint">
        Latest ({new Date(last.started_at).toLocaleDateString()}):{' '}
        {[
          last.weight_g != null && `${formatWeight(Number(last.weight_g), settings)}${pct('weight', lastAge, Number(last.weight_g) / 1000)}`,
          last.length_cm != null && `${formatLength(Number(last.length_cm), settings)}${pct('length', lastAge, Number(last.length_cm))}`,
          last.head_cm != null && `head ${formatLength(Number(last.head_cm), settings)}${pct('head', lastAge, Number(last.head_cm))}`,
        ].filter(Boolean).join(' · ')}
      </p>
      {weightCard}
      {series.weight.length > 0 && <GrowthChart title="Weight" sex={sex} measure="weight" points={series.weight} toDisplay={toLb} format={fmtW} maxMonths={maxMonths}
        band={guard ? { lo: guard.lo, hi: guard.hi } : undefined} note={guardNote} controls={baselinePicker} />}
      {series.length.length > 0 && <GrowthChart title="Length" sex={sex} measure="length" points={series.length} toDisplay={toLen} format={fmtL} maxMonths={maxMonths} />}
      {series.head.length > 0 && <GrowthChart title="Head circumference" sex={sex} measure="head" points={series.head} toDisplay={toLen} format={fmtL} maxMonths={maxMonths} />}
    </>
  );
}
