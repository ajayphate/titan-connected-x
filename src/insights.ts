/**
 * Trends, streaks and badges, worked out from the on-phone history.
 *
 * Pure functions of the stored records, so they need no watch and are the
 * same every time they are computed.
 */
import {localDate} from './history';
import {HeartRecord, SleepNight, SportRecord, recordDate} from './protocol';

export interface DayTotal {
  date: string;
  day: Date;
  steps: number;
  kcal: number;
  distanceM: number;
}

/** Steps per phone date: the watch's own daily total or the records' sum, whichever is larger. */
export function dailyTotals(records: SportRecord[],
  daily: {date: string; steps: number; kcal: number; distanceM: number}[]): Map<string, DayTotal> {
  const out = new Map<string, DayTotal>();
  for (const r of records) {
    const d = recordDate(r.timestamp);
    if (d.getFullYear() < 2020) continue; // made before the watch clock was set
    const key = localDate(d);
    const t = out.get(key) ?? {date: key, day: startOfDay(d), steps: 0, kcal: 0, distanceM: 0};
    t.steps += r.steps;
    t.kcal += r.caloriesKcal;
    t.distanceM += r.distanceM;
    out.set(key, t);
  }
  for (const d of daily) {
    const t = out.get(d.date);
    if (!t || d.steps > t.steps) {
      out.set(d.date, {date: d.date, day: parseDate(d.date), steps: d.steps,
        kcal: d.kcal, distanceM: d.distanceM});
    }
  }
  return out;
}

export function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function parseDate(s: string): Date {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}

/** The last `n` days ending today, oldest first, zero where there is no data. */
export function lastDays(totals: Map<string, DayTotal>, n: number, today = new Date()): DayTotal[] {
  return Array.from({length: n}, (_, i) => {
    const day = startOfDay(today);
    day.setDate(day.getDate() - (n - 1 - i));
    const key = localDate(day);
    return totals.get(key) ?? {date: key, day, steps: 0, kcal: 0, distanceM: 0};
  });
}

export interface PeriodSummary {
  days: DayTotal[];
  total: number;
  /** Average over days that have any steps. */
  avg: number;
  activeDays: number;
  /** Change against the same length of time just before, in %, or null. */
  change: number | null;
}

export function summary(totals: Map<string, DayTotal>, n: number, today = new Date()): PeriodSummary {
  const days = lastDays(totals, n, today);
  const before = new Date(today);
  before.setDate(before.getDate() - n);
  const prev = lastDays(totals, n, before);
  const sum = (a: DayTotal[]) => a.reduce((s, d) => s + d.steps, 0);
  const total = sum(days);
  const prevTotal = sum(prev);
  const activeDays = days.filter(d => d.steps > 0).length;
  return {
    days,
    total,
    avg: activeDays ? Math.round(total / activeDays) : 0,
    activeDays,
    change: prevTotal > 0 ? Math.round(((total - prevTotal) / prevTotal) * 100) : null,
  };
}

export interface Streaks {
  /** Days in a row, up to today (or yesterday if today is not done yet). */
  current: number;
  best: number;
  bestDay: DayTotal | null;
  totalSteps: number;
  goalDays: number;
}

export function streaks(totals: Map<string, DayTotal>, goal: number, today = new Date()): Streaks {
  const all = Array.from(totals.values()).sort((a, b) => a.day.getTime() - b.day.getTime());
  let best = 0;
  let run = 0;
  let prev: Date | null = null;
  for (const d of all) {
    const hit = d.steps >= goal;
    const next = prev ? new Date(prev.getFullYear(), prev.getMonth(), prev.getDate() + 1) : null;
    const consecutive = next != null && next.getTime() === d.day.getTime();
    run = hit ? (consecutive ? run + 1 : 1) : 0;
    best = Math.max(best, run);
    prev = d.day;
  }
  // The current streak counts back from today; today not reaching the goal
  // yet does not break it.
  let current = 0;
  const cursor = startOfDay(today);
  const todayKey = localDate(cursor);
  if ((totals.get(todayKey)?.steps ?? 0) < goal) cursor.setDate(cursor.getDate() - 1);
  for (;;) {
    const t = totals.get(localDate(cursor));
    if (!t || t.steps < goal) break;
    current++;
    cursor.setDate(cursor.getDate() - 1);
  }
  const bestDay = all.reduce<DayTotal | null>((m, d) => (!m || d.steps > m.steps ? d : m), null);
  return {
    current,
    best,
    bestDay: bestDay && bestDay.steps > 0 ? bestDay : null,
    totalSteps: all.reduce((s, d) => s + d.steps, 0),
    goalDays: all.filter(d => d.steps >= goal).length,
  };
}

/** Lowest reading per day - a fair stand-in for resting heart rate. */
export function restingHeart(readings: HeartRecord[], n: number, today = new Date()): {day: Date; bpm: number | null}[] {
  const byDay = new Map<string, number>();
  for (const r of readings) {
    const d = recordDate(r.timestamp);
    if (d.getFullYear() < 2020 || r.bpm <= 0) continue;
    const key = localDate(d);
    byDay.set(key, Math.min(byDay.get(key) ?? 999, r.bpm));
  }
  return Array.from({length: n}, (_, i) => {
    const day = startOfDay(today);
    day.setDate(day.getDate() - (n - 1 - i));
    return {day, bpm: byDay.get(localDate(day)) ?? null};
  });
}

/** Sleep per night, keyed by the date the night ended. */
export function sleepByNight(nights: SleepNight[], n: number, today = new Date()): {day: Date; min: number}[] {
  const byDay = new Map<string, number>();
  for (const night of nights) {
    const key = localDate(night.end);
    byDay.set(key, (byDay.get(key) ?? 0) + night.totalMin);
  }
  return Array.from({length: n}, (_, i) => {
    const day = startOfDay(today);
    day.setDate(day.getDate() - (n - 1 - i));
    return {day, min: byDay.get(localDate(day)) ?? 0};
  });
}

export interface Badge {
  id: string;
  title: string;
  detail: string;
  earned: boolean;
}

export function badges(totals: Map<string, DayTotal>, s: Streaks, nights: SleepNight[], goal: number): Badge[] {
  const maxDay = s.bestDay?.steps ?? 0;
  const goodNight = nights.some(n => n.totalMin >= 420);
  return [
    {id: 'first', title: 'First steps', detail: 'Any day with steps', earned: totals.size > 0 && maxDay > 0},
    {id: 'goal', title: 'Goal reached', detail: `${goal.toLocaleString()} steps in a day`, earned: s.goalDays > 0},
    {id: '10k', title: '10K day', detail: '10,000 steps in a day', earned: maxDay >= 10000},
    {id: '20k', title: '20K day', detail: '20,000 steps in a day', earned: maxDay >= 20000},
    {id: 'streak3', title: 'On a roll', detail: '3 goal days in a row', earned: s.best >= 3},
    {id: 'streak7', title: 'Full week', detail: '7 goal days in a row', earned: s.best >= 7},
    {id: 'streak30', title: 'Habit', detail: '30 goal days in a row', earned: s.best >= 30},
    {id: '100k', title: '100K club', detail: '100,000 steps in total', earned: s.totalSteps >= 100000},
    {id: '1m', title: 'Millionaire', detail: '1,000,000 steps in total', earned: s.totalSteps >= 1000000},
    {id: 'sleep', title: 'Well rested', detail: 'A night of 7 hours or more', earned: goodNight},
  ];
}
