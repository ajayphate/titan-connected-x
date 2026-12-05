/**
 * Phone-side extras: home-screen widget, phone alerts, background sync,
 * walk tracking, automatic backup and Health Connect. Thin wrappers over
 * WatchBridgeModule so App.tsx stays readable.
 */
import {NativeModules, PermissionsAndroid} from 'react-native';

const {WatchBridge} = NativeModules;

// ------------------------------------------------------------- widget

export function updateWidget(w: {steps: number; goal: number; heart: string; sleep: string; updated: string}) {
  WatchBridge?.updateWidget?.(w);
}

// ------------------------------------------------------------- alerts

export const ALERT = {battery: 7301, heartHigh: 7302, heartLow: 7303, backup: 7304} as const;

export function alert(id: number, title: string, text: string) {
  WatchBridge?.notifyAlert?.(id, title, text);
}

// ---------------------------------------------------- background sync

export async function isBatteryUnrestricted(): Promise<boolean> {
  try {
    return !!(await WatchBridge?.isBatteryUnrestricted?.());
  } catch {
    return false;
  }
}

export function requestBatteryUnrestricted() {
  WatchBridge?.requestBatteryUnrestricted?.();
}

export function setBackgroundSync(on: boolean) {
  WatchBridge?.setBackgroundSync?.(on);
}

// -------------------------------------------------------------- walks

export interface Walk {
  id: number;
  start: number;
  end: number;
  distanceM: number;
  /** [time ms, lat, lon] */
  points: [number, number, number][];
}

export interface WalkStatus {
  active: boolean;
  distanceM: number;
  startedAt: number;
  error: string | null;
}

export async function locationPermission(): Promise<boolean> {
  const fine = PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION;
  if (await PermissionsAndroid.check(fine)) return true;
  return (await PermissionsAndroid.request(fine)) === 'granted';
}

export async function startWalk(): Promise<void> {
  await WatchBridge.walkStart();
}

export async function stopWalk(): Promise<void> {
  await WatchBridge.walkStop();
}

export async function walkStatus(): Promise<WalkStatus> {
  return WatchBridge.walkStatus();
}

export async function listWalks(limit = 10): Promise<Walk[]> {
  if (!WatchBridge?.walkList) return [];
  return JSON.parse(await WatchBridge.walkList(limit));
}

export async function deleteWalk(id: number): Promise<void> {
  await WatchBridge.walkDelete(id);
}

// -------------------------------------------------------- auto backup

export async function pickBackupFolder(): Promise<string | null> {
  return WatchBridge.pickBackupFolder();
}

export async function backupFolder(): Promise<string | null> {
  return WatchBridge?.backupFolder ? WatchBridge.backupFolder() : null;
}

export async function writeBackup(fileName: string): Promise<string | null> {
  return WatchBridge.writeBackup(fileName);
}

// ----------------------------------------------------- health connect

export type HealthState = 'available' | 'needs_install' | 'needs_update' | 'unsupported';

export async function healthStatus(): Promise<{status: HealthState; granted: boolean}> {
  if (!WatchBridge?.healthStatus) return {status: 'unsupported', granted: false};
  return WatchBridge.healthStatus();
}

export function installHealthConnect() {
  WatchBridge?.healthInstall?.();
}

export async function requestHealth(): Promise<boolean> {
  return WatchBridge.healthRequest();
}

/** Times are real epoch milliseconds. Resolves with records written. */
export async function writeHealth(data: {
  steps: [number, number, number][];
  heart: [number, number][];
  sleep: [number, number][];
}): Promise<number> {
  return WatchBridge.healthWrite(JSON.stringify(data));
}
