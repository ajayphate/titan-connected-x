/**
 * Music remote: the watch's buttons control whatever is playing on the
 * phone, and the phone tells the watch the track and volume.
 *
 * Playback is driven in Kotlin (`MusicRemote.kt`) with media-button key
 * events, which every player honours. This is the bridge to it.
 */
import {NativeEventEmitter, NativeModules} from 'react-native';

const {WatchBridge} = NativeModules;

export interface NowPlaying {
  playing: boolean;
  title: string | null;
  artist: string | null;
  app: string | null;
  /** Phone media volume, 0-100. */
  volume: number;
  /** What the last command did, when this came back from one. */
  did?: string;
}

/** 0 play, 1 pause, 2 previous, 3 next, 4 volume %, 5 up, 6 down. */
export async function musicCommand(code: number, value = 0): Promise<NowPlaying | null> {
  try {
    return await WatchBridge?.musicCommand?.(code, value);
  } catch {
    return null;
  }
}

/**
 * Called whenever the phone's song or play state changes - including while
 * this app is in the background. Returns an unsubscribe function.
 */
export function onMusicChanged(handler: (n: NowPlaying & {repeat?: boolean}) => void): () => void {
  if (!WatchBridge?.startMusicWatch) return () => {};
  WatchBridge.startMusicWatch();
  const emitter = new NativeEventEmitter(WatchBridge);
  const sub = emitter.addListener('musicChanged', handler as (...args: unknown[]) => void);
  return () => sub.remove();
}

/** A native tick every 30 s - also in the background, unlike JS timers. */
export function onHeartbeat(handler: () => void): () => void {
  if (!WatchBridge) return () => {};
  const emitter = new NativeEventEmitter(WatchBridge);
  const sub = emitter.addListener('heartbeat', () => handler());
  return () => sub.remove();
}

export async function nowPlaying(): Promise<NowPlaying | null> {
  try {
    return await WatchBridge?.musicNowPlaying?.();
  } catch {
    return null;
  }
}

export function togglePlayPause(): void {
  WatchBridge?.musicTogglePlayPause?.();
}

/** The line the watch shows: "Title - Artist", or just the title. */
export function trackLine(n: NowPlaying): string {
  if (!n.title) return '';
  return n.artist ? `${n.title} - ${n.artist}` : n.title;
}
