import { IonButton, IonItem, IonLabel, IonList, IonListHeader, IonNote, IonSelect, IonSelectOption, useIonToast } from '@ionic/react';
import { useEffect, useState } from 'react';
import { dayOfLife, feedEveryMin, feedsPerDay, NIGHTS_MAX_MIN, planAim, planSlots, readPlan, targetAt, TWO_NIGHTS_FROM_DAY, twoNights, type FeedingPlan } from '../lib/feeding';
import { formatDuration, formatTime, formatVolume } from '../lib/format';
import { useHousehold } from '../lib/household';
import { supabase } from '../lib/supabase';
import { mlToOz, ozToMl } from '../lib/units';
import NumberField from './NumberField';

/** Settings → Feeding plan (shared by both phones; design doc §8a Q). */
/** Choices for the stomach half-times (minutes); 36 and 72 are the preterm ultrasound study's means (design doc §8a AE). */
/** Night gap choices, 3 to 10 hours in half hours (design doc §8a AF). */
const NIGHT_CHOICES = Array.from({ length: 15 }, (_, k) => 180 + 30 * k);
const HALF_TIMES = [20, 25, 30, 36, 45, 50, 60, 72, 90, 105, 120];

export default function FeedingPlanSettings() {
  const { baby, settings, reload } = useHousehold();
  const [toast] = useIonToast();
  const plan = readPlan(settings.feeding_plan);
  const editable = 'feeding_plan' in settings; // column exists: migration 0011 has run
  const oz = settings.volume_unit === 'oz';
  const toUnit = (ml: number) => (oz ? Math.round(mlToOz(ml) * 10) / 10 : Math.round(ml));
  const fromUnit = (v: number) => (oz ? ozToMl(v) : v);
  const custom = plan.target === 'age' ? null : plan.target;
  const [min, setMin] = useState<number | null>(custom ? toUnit(custom.min_ml) : null);
  const [max, setMax] = useState<number | null>(custom ? toUnit(custom.max_ml) : null);
  const [mode, setMode] = useState<'age' | 'custom'>(custom ? 'custom' : 'age');
  useEffect(() => {
    setMode(custom ? 'custom' : 'age');
    if (custom) { setMin(toUnit(custom.min_ml)); setMax(toUnit(custom.max_ml)); }
  }, [custom?.min_ml, custom?.max_ml, oz]); // eslint-disable-line react-hooks/exhaustive-deps

  async function save(next: Partial<FeedingPlan>) {
    if (!supabase) return;
    const { error } = await supabase.from('household_settings').update({ feeding_plan: { ...plan, ...next } }).eq('id', true);
    if (error) void toast({ message: error.message, color: 'danger', duration: 3000 });
    else { await reload(); void toast({ message: 'Saved', duration: 1000 }); }
  }

  const now = new Date();
  const today = targetAt(plan, baby?.birth_date ?? null, now);
  const day = baby?.birth_date ? Math.floor(dayOfLife(baby.birth_date, now)) : null;
  const every = feedEveryMin(plan, baby?.birth_date ?? null, now);
  const range = (t: { min: number; max: number }) => `${formatVolume(t.min, settings)}–${formatVolume(t.max, settings)}`;
  const anchor = plan.anchor;
  const slots = planSlots(plan, baby?.birth_date ?? null, now);
  const aim = planAim(plan, baby?.birth_date ?? null, now);
  const hhmm = (m: number) => formatTime(new Date(2026, 0, 1, Math.floor(m / 60), m % 60));
  const h = (m: number) => (m % 60 ? `${Math.floor(m / 60)}½` : `${m / 60}`);
  const hours = (m: number) => `${h(m)} hours`;
  const span = (lo: number, hi: number) => `${h(lo)}–${h(hi)} hours`;
  // A second night gap is offered from day 21 (the consultant, 2026-11-07).
  const canTwo = !!anchor && (!baby?.birth_date || dayOfLife(baby.birth_date, now) >= TWO_NIGHTS_FROM_DAY);
  const two = twoNights(plan, baby?.birth_date ?? null, now);

  return (
    <IonList inset>
      <IonListHeader><IonLabel>Feeding plan (shared by both phones)</IonLabel></IonListHeader>
      <IonItem>
        <IonSelect label="Target per feed" value={mode} interface="action-sheet" disabled={!editable}
          onIonChange={(e) => {
            setMode(e.detail.value);
            if (e.detail.value === 'age') { if (custom) void save({ target: 'age' }); }
            else if (!custom) { const t = today ?? { min: 75, max: 90 }; setMin(toUnit(t.min)); setMax(toUnit(t.max)); }
          }}>
          <IonSelectOption value="age">By age (lactation handout, then AAP)</IonSelectOption>
          <IonSelectOption value="custom">Our own numbers</IonSelectOption>
        </IonSelect>
      </IonItem>
      {mode === 'custom' && (
        <>
          <NumberField label="From" value={min} onChange={setMin} unit={oz ? 'oz' : 'ml'} />
          <NumberField label="To" value={max} onChange={setMax} unit={oz ? 'oz' : 'ml'} />
          <IonButton expand="block" fill="outline" className="ion-margin-horizontal" disabled={!editable || !min || !max || max < min}
            onClick={() => void save({ target: { min_ml: Math.round(fromUnit(min!)), max_ml: Math.round(fromUnit(max!)) } })}>Save target</IonButton>
        </>
      )}
      <IonItem>
        <IonSelect label="Count nursing as" value={plan.nursing_ml_per_min} interface="action-sheet" disabled={!editable}
          onIonChange={(e) => void save({ nursing_ml_per_min: Number(e.detail.value) })}>
          {[0, 1, 1.5, 2, 2.1, 2.5, 3, 4, 5, 6].map((r) => <IonSelectOption key={r} value={r}>{r === 2.1 ? '2.1 ml per minute (weighed: 1 oz in 14 min)' : r ? `${r} ml per minute` : 'Nothing (bottles only)'}</IonSelectOption>)}
        </IonSelect>
      </IonItem>
      <IonItem>
        <IonSelect label="Stomach half-time, breast milk" value={plan.bm_half_min} interface="action-sheet" disabled={!editable}
          onIonChange={(e) => void save({ bm_half_min: Number(e.detail.value) })}>
          {HALF_TIMES.map((m) => <IonSelectOption key={m} value={m}>{m} min{m === 36 ? ' (study default)' : ''}</IonSelectOption>)}
        </IonSelect>
      </IonItem>
      <IonItem>
        <IonSelect label="Stomach half-time, formula" value={plan.formula_half_min} interface="action-sheet" disabled={!editable}
          onIonChange={(e) => void save({ formula_half_min: Number(e.detail.value) })}>
          {HALF_TIMES.map((m) => <IonSelectOption key={m} value={m}>{m} min{m === 72 ? ' (study default)' : ''}</IonSelectOption>)}
        </IonSelect>
      </IonItem>
      <IonItem>
        <IonSelect label="Schedule" value={anchor ? 'anchored' : 'flexible'} interface="action-sheet" disabled={!editable}
          onIonChange={(e) => void save({ anchor: e.detail.value === 'anchored'
            ? { bedtime_min: 23 * 60, night_min: 240, tz: Intl.DateTimeFormat().resolvedOptions().timeZone, night2_min: null, day_gap_min: 150, day_gap_max: 180 } : null })}>
          <IonSelectOption value="flexible">Flexible (each feed sets the next)</IonSelectOption>
          <IonSelectOption value="anchored">Anchored to a bedtime feed</IonSelectOption>
        </IonSelect>
      </IonItem>
      {anchor && (
        <>
          <IonItem>
            <IonSelect label="Bedtime feed" value={anchor.bedtime_min} interface="action-sheet" disabled={!editable}
              onIonChange={(e) => void save({ anchor: { ...anchor, bedtime_min: Number(e.detail.value), tz: Intl.DateTimeFormat().resolvedOptions().timeZone } })}>
              {[1260, 1290, 1320, 1350, 1380, 1410, 0, 30, 60].map((m) => <IonSelectOption key={m} value={m}>{hhmm(m)}</IonSelectOption>)}
            </IonSelect>
          </IonItem>
          <IonItem>
            <IonSelect label={canTwo ? 'Night gap 1' : 'Then sleep'} value={anchor.night_min} interface="action-sheet" disabled={!editable}
              onIonChange={(e) => { const n1 = Number(e.detail.value); void save({ anchor: { ...anchor, night_min: n1, night2_min: anchor.night2_min && n1 + anchor.night2_min <= NIGHTS_MAX_MIN ? anchor.night2_min : null } }); }}>
              {NIGHT_CHOICES.map((m) => <IonSelectOption key={m} value={m}>{hours(m)}</IonSelectOption>)}
            </IonSelect>
          </IonItem>
          {canTwo && (
            <IonItem>
              <IonSelect label="Night gap 2" value={anchor.night2_min ?? 0} interface="action-sheet" disabled={!editable}
                onIonChange={(e) => void save({ anchor: { ...anchor, night2_min: Number(e.detail.value) || null } })}>
                <IonSelectOption value={0}>Off (one night gap)</IonSelectOption>
                {NIGHT_CHOICES.filter((m) => anchor.night_min + m <= NIGHTS_MAX_MIN).map((m) => <IonSelectOption key={m} value={m}>{hours(m)}</IonSelectOption>)}
              </IonSelect>
            </IonItem>
          )}
          {two ? (
            <IonItem>
              <IonSelect label="Daytime gaps" value={`${anchor.day_gap_min}-${anchor.day_gap_max}`} interface="action-sheet" disabled={!editable}
                onIonChange={(e) => { const [lo, hi] = String(e.detail.value).split('-').map(Number); void save({ anchor: { ...anchor, day_gap_min: lo, day_gap_max: hi } }); }}>
                {[[120, 150], [150, 180], [180, 210]].map(([lo, hi]) => <IonSelectOption key={lo} value={`${lo}-${hi}`}>{span(lo, hi)}</IonSelectOption>)}
              </IonSelect>
            </IonItem>
          ) : (
            <IonItem>
              <IonSelect label="Feeds a day, at least" value={plan.min_feeds} interface="action-sheet" disabled={!editable}
                onIonChange={(e) => void save({ min_feeds: Number(e.detail.value) })}>
                {[7, 8, 9, 10].map((n) => <IonSelectOption key={n} value={n}>{n}{n === 8 ? ' (newborn guidance)' : ''}</IonSelectOption>)}
              </IonSelect>
            </IonItem>
          )}
        </>
      )}
      {!anchor && <IonItem>
        <IonSelect label="Feed every" value={plan.every_min} interface="action-sheet" disabled={!editable}
          onIonChange={(e) => void save({ every_min: e.detail.value === 'age' ? 'age' : Number(e.detail.value) })}>
          <IonSelectOption value="age">By age (daily amount ÷ per feed)</IonSelectOption>
          {[120, 150, 180, 210, 240].map((m) => <IonSelectOption key={m} value={m}>{m % 60 ? `${Math.floor(m / 60)}½ hours` : `${m / 60} hours`}</IonSelectOption>)}
        </IonSelect>
      </IonItem>}
      <IonItem lines="none">
        <IonNote className="hint">
          {anchor ? <>
            Plan: {slots.map((d) => formatTime(d)).join(', ')} ({feedsPerDay(plan, baby?.birth_date ?? null, now)} feeds){aim ? `, about ${range(aim)} each (the daily target ÷ the feeds)` : ''}.
            {' '}{two
              ? <>A feed from an hour before {hhmm(anchor.bedtime_min)} is the bedtime feed and buys night gap 1; the next feed buys night gap 2; the rest of the day splits into equal gaps as close to {span(anchor.day_gap_min, anchor.day_gap_max)} as fit before the bedtime feed. The number of feeds follows from the gaps.</>
              : <>A feed from an hour before {hhmm(anchor.bedtime_min)} is the bedtime feed and buys the {hours(anchor.night_min)}; the rest of the day splits into equal gaps that end on the bedtime feed (a gap is split only if it would run over 15% long).</>} A late or early feed re-divides the time left, so bedtime stays put; a smaller feed brings the next one sooner, a bigger one doesn't push it later. Each feed aims for the same planned amount (less after a shorter gap), so intake stays even; only if the last 24 hours are below the daily range is a little added (up to 1¼ of a feed, never above the top of the per-feed range for his age). It's never lowered when he's ahead.{' '}
          </> : today ? <>Now: {range(today)} per feed, every {formatDuration(every * 60_000)}{day != null ? ` (day ${day})` : ''}. </> : 'Set the birth date to use the by-age target. '}
          {!anchor && plan.every_min === 'age' && 'By age, the gap is the handout\'s daily amount spread over feeds of the per-feed size, so it lengthens as he grows (3 h in the first two weeks, about 3½ h from week 4, up to 4 h as feeds grow), kept within 2–4 h. '}
          The stomach half-times only drive the "Milk in his stomach" chart on Reports → Daily: how long half of a feed takes to leave his stomach.{' '}
          A feed is the bottles and nursing less than 20 minutes apart; its estimated amount is the bottles plus nursing minutes × the rate above.
          {!anchor && <>A feed at the middle of the target sets the next one a whole interval later; less brings it closer in proportion, more pushes it later, up to what the top of the target allows.</>}
          {!editable && ' To change these, run supabase/migrations/0011_feeding_plan.sql (see docs/SUPABASE_TODO.md).'}
        </IonNote>
      </IonItem>
    </IonList>
  );
}
