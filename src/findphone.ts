/**
 * Find my phone: the watch asks, the phone rings.
 *
 * The ringing lives in Kotlin (`PhoneFinder.kt`) because it has to keep going
 * - and be stoppable from a notification - whatever the JS side is doing.
 * This file is the thin bridge to it.
 */
import {NativeEventEmitter, NativeModules} from 'react-native';

const {WatchBridge} = NativeModules;

export function startFindPhone(): void {
  WatchBridge?.startFindPhone?.();
}

export function stopFindPhone(): void {
  WatchBridge?.stopFindPhone?.();
}

export async function isFindPhoneRinging(): Promise<boolean> {
  try {
    return Boolean(await WatchBridge?.isFindPhoneRinging?.());
  } catch {
    return false;
  }
}

/**
 * Ringing started or stopped - including from the notification's Stop
 * button, which the JS side has no other way to hear about.
 */
export function onFindPhoneState(handler: (ringing: boolean) => void): () => void {
  if (!WatchBridge) return () => {};
  const emitter = new NativeEventEmitter(WatchBridge);
  const sub = emitter.addListener('findPhoneState', ((e: {ringing: boolean}) =>
    handler(Boolean(e?.ringing))) as (...args: readonly unknown[]) => void);
  return () => sub.remove();
}
