/**
 * Archived history, read from a CSV export rather than from the watch.
 *
 * The watch's own storage is not permanent: the bind handshake erases all
 * sport records, and there is no way to write them back to it. An export
 * taken beforehand is then the only copy, so the app reads one directly
 * instead of showing zero for history that demonstrably existed.
 *
 * The format is the one `pull_data.py` writes:
 *
 *   index,when,timestamp,steps,calories_kcal,distance_m,active_minutes
 */
import {NativeModules} from 'react-native';

import {SportRecord} from './protocol';

const {WatchBridge} = NativeModules;

/** Where the file must be placed for `importArchive` to find it. */
export async function archivePath(): Promise<string | null> {
  try {
    return await WatchBridge?.archivePath();
  } catch {
    return null;
  }
}

/**
 * Parse the CSV. Unparseable rows are skipped rather than failing the whole
 * import - a single malformed line should not cost the user the other 45
 * records, and a partial history is still better than none.
 */
export function parseArchiveCsv(text: string): SportRecord[] {
  const out: SportRecord[] = [];
  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    if (!line.trim()) continue;
    const f = line.split(',');
    if (f.length < 6) continue;
    const index = Number(f[0]);
    const timestamp = Number(f[2]);
    const steps = Number(f[3]);
    const caloriesKcal = Number(f[4]);
    const distanceM = Number(f[5]);
    const activeMinutes = f.length > 6 ? Number(f[6]) : 0;
    // Skips the header, whose first field is "index" and so is NaN.
    if (!Number.isFinite(index) || !Number.isFinite(steps)) continue;
    out.push({
      index,
      timestamp,
      steps,
      caloriesKcal: Number.isFinite(caloriesKcal) ? caloriesKcal : 0,
      distanceM: Number.isFinite(distanceM) ? distanceM : 0,
      activeMinutes: Number.isFinite(activeMinutes) ? activeMinutes : 0,
    });
  }
  return out;
}

export interface ImportResult {
  records: SportRecord[];
  path: string | null;
  found: boolean;
}

/** Read and parse the archive, if one has been placed on the phone. */
export async function importArchive(): Promise<ImportResult> {
  const path = await archivePath();
  let text: string | null = null;
  try {
    text = await WatchBridge?.readArchive();
  } catch {
    text = null;
  }
  if (!text) return {records: [], path, found: false};
  return {records: parseArchiveCsv(text), path, found: true};
}

/**
 * Merge archived records into whatever the watch holds.
 *
 * Keyed by timestamp, not by index: the watch renumbers from zero after a
 * wipe, so indices from an export collide with live records that are not the
 * same reading. Timestamps do not collide that way. Live records win on a
 * tie, being the watch's own current truth.
 */
export function mergeSport(
  archived: SportRecord[],
  live: Map<number, SportRecord>,
): SportRecord[] {
  const byTime = new Map<number, SportRecord>();
  for (const r of archived) byTime.set(r.timestamp, r);
  for (const r of live.values()) byTime.set(r.timestamp, r);
  return Array.from(byTime.values()).sort((a, b) => a.timestamp - b.timestamp);
}
