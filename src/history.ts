/**
 * The on-phone history database (SQLite, in HistoryDb.kt).
 *
 * The watch keeps only a limited number of records and loses them on a
 * re-bind, so every pull is saved here and everything saved is loaded when
 * the app starts. Offline only: nothing is sent anywhere. Rows are keyed by
 * the watch's record time, so saving the same pull again changes nothing.
 */
import {NativeModules} from 'react-native';

import {HeartRecord, SleepRecord, SportRecord, Today} from './protocol';

const {WatchBridge} = NativeModules;

export interface DailyTotal {
  /** Phone date, YYYY-MM-DD. */
  date: string;
  steps: number;
  kcal: number;
  distanceM: number;
  activeMin: number;
}

export interface Stored {
  steps: SportRecord[];
  heart: HeartRecord[];
  sleep: SleepRecord[];
  daily: DailyTotal[];
}

export const EMPTY: Stored = {steps: [], heart: [], sleep: [], daily: []};

export function available(): boolean {
  return !!WatchBridge?.dbLoad;
}

/** Everything stored. Indices are negative so they never clash with the watch's. */
export async function loadHistory(): Promise<Stored> {
  if (!available()) return EMPTY;
  const json = JSON.parse(await WatchBridge.dbLoad());
  return {
    steps: (json.steps ?? []).map((r: any, i: number): SportRecord => ({
      index: -(i + 1), timestamp: r.ts, steps: r.steps, caloriesKcal: r.kcal,
      distanceM: r.distanceM, activeMinutes: r.activeMin,
    })),
    heart: (json.heart ?? []).map((r: any, i: number): HeartRecord => ({
      index: -(i + 1), timestamp: r.ts, bpm: r.bpm,
    })),
    sleep: (json.sleep ?? []).map((r: any, i: number): SleepRecord => ({
      index: -(i + 1), timestamp: r.ts, type: r.type,
    })),
    daily: json.daily ?? [],
  };
}

/** Each save resolves with how many rows were new. */
export async function saveSteps(rows: SportRecord[]): Promise<number> {
  if (!available() || !rows.length) return 0;
  return WatchBridge.dbSaveSteps(rows.map(r => ({
    ts: r.timestamp, steps: r.steps, kcal: r.caloriesKcal,
    distanceM: r.distanceM, activeMin: r.activeMinutes,
  })));
}

export async function saveHeart(rows: HeartRecord[]): Promise<number> {
  if (!available() || !rows.length) return 0;
  return WatchBridge.dbSaveHeart(rows.map(r => ({ts: r.timestamp, bpm: r.bpm})));
}

export async function saveSleep(rows: SleepRecord[]): Promise<number> {
  if (!available() || !rows.length) return 0;
  return WatchBridge.dbSaveSleep(rows.map(r => ({ts: r.timestamp, type: r.type})));
}

export function localDate(d: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export async function saveDaily(t: Today, when: Date = new Date()): Promise<void> {
  if (!available()) return;
  await WatchBridge.dbSaveDaily({
    date: localDate(when), steps: t.steps, kcal: t.caloriesKcal,
    distanceM: t.distanceM, activeMin: t.activeMin,
  });
}

/** Opens Android's save dialog. Resolves null if the user backs out. */
export async function exportHistory(): Promise<string | null> {
  return WatchBridge.dbExport(`titan-watch-backup-${localDate()}.json`);
}

/** Opens Android's file picker. Resolves with the number of new rows, or null. */
export async function restoreHistory(): Promise<number | null> {
  return WatchBridge.dbRestore();
}

/** Merge two record lists by time; `b` wins on a tie. */
export function mergeByTime<T extends {timestamp: number}>(a: T[], b: Iterable<T>,
  key: (r: T) => string | number = r => r.timestamp): T[] {
  const m = new Map<string | number, T>();
  for (const r of a) m.set(key(r), r);
  for (const r of b) m.set(key(r), r);
  return Array.from(m.values()).sort((x, y) => x.timestamp - y.timestamp);
}
