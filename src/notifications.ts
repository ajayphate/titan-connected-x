import {NativeEventEmitter, NativeModules} from 'react-native';

const {WatchBridge} = NativeModules;

export interface PhoneNotification {
  package: string;
  title: string;
  text: string;
  /** Set (1-250) when the phone can answer it; sent to the watch as the notice id. */
  replyId?: number;
}

/** Sends a quick reply through the notification's own reply action. */
export async function replyToNotification(id: number, name: string, text: string): Promise<string> {
  if (!WatchBridge?.replyToNotification) return 'not available';
  return WatchBridge.replyToNotification(id, name, text);
}

/** Answers (true) or rejects (false) the ringing call. */
export async function answerCall(accept: boolean): Promise<string> {
  if (!WatchBridge?.answerCall) return 'not available';
  return WatchBridge.answerCall(accept);
}

/**
 * Notification access is granted on a system settings screen, not through a
 * runtime-permission dialog, so there is nothing to "request" - we can only
 * check the state and send the user there.
 */
export async function isNotificationAccessGranted(): Promise<boolean> {
  if (!WatchBridge) return false;
  try {
    return await WatchBridge.isNotificationAccessGranted();
  } catch {
    return false;
  }
}

export function openNotificationAccessSettings() {
  WatchBridge?.openNotificationAccessSettings?.();
}

export function onPhoneNotification(
  handler: (n: PhoneNotification) => void,
): () => void {
  if (!WatchBridge) return () => {};
  const emitter = new NativeEventEmitter(WatchBridge);
  // NativeEventEmitter types its payload as Object; the native side always
  // sends the three fields above.
  const sub = emitter.addListener(
    'watchNotification',
    handler as (...args: unknown[]) => void,
  );
  return () => sub.remove();
}

export const bridgeAvailable = Boolean(WatchBridge);

/**
 * Apps whose notifications are never worth a buzz on the wrist: the system
 * itself, our own app, and launcher noise.
 */
const IGNORED = new Set([
  'android',
  'com.android.systemui',
  'com.titanwatch.rn',
  'com.google.android.gms',
]);

export function shouldForward(n: PhoneNotification): boolean {
  if (IGNORED.has(n.package)) return false;
  return Boolean(n.title || n.text);
}

export interface NavUpdate {
  active: boolean;
  /** Usually the distance or the manoeuvre, e.g. "200 m" or "Turn left". */
  title: string;
  /** Usually the road, e.g. "onto MG Road". */
  text: string;
  /** Often the arrival time. */
  sub: string;
}

/** Google Maps navigation: called on every update, and once with active=false at the end. */
export function onNavigation(handler: (n: NavUpdate) => void): () => void {
  if (!WatchBridge) return () => {};
  const emitter = new NativeEventEmitter(WatchBridge);
  const sub = emitter.addListener('watchNavigation', handler as (...args: unknown[]) => void);
  return () => sub.remove();
}

/** A phone call starting to ring (active) or ending. */
export function onCall(handler: (c: {active: boolean; caller: string}) => void): () => void {
  if (!WatchBridge) return () => {};
  const emitter = new NativeEventEmitter(WatchBridge);
  const sub = emitter.addListener('watchCall', handler as (...args: unknown[]) => void);
  return () => sub.remove();
}

/**
 * One line for the watch's music screen: "200 m · Turn left onto MG Road",
 * plus Maps' time left and ETA ("15 min · 4.9 km · 7:34 pm ETA") when the
 * whole line still fits the watch's 90 characters.
 */
/** Metres in a Maps distance such as "200 m", "1.2 km" or "1,2 km"; NaN if none. */
export function navMetres(s: string): number {
  const m = /([\d.,]+)\s*(km|m)\b/i.exec(s);
  if (!m) return NaN;
  return parseFloat(m[1].replace(',', '.')) * (m[2].toLowerCase() === 'km' ? 1000 : 1);
}

/**
 * Average speed in km/h from Maps' sub-text, e.g. "15 min · 4.9 km · 7:34 pm ETA"
 * or "1 hr 5 min · 52 km". NaN when it cannot be read.
 */
export function navSpeed(sub: string): number {
  const h = /(\d+)\s*(?:hr|h|hour)/i.exec(sub);
  const mi = /(\d+)\s*min/i.exec(sub);
  const minutes = (h ? parseInt(h[1], 10) * 60 : 0) + (mi ? parseInt(mi[1], 10) : 0);
  const parts = sub.split('·').map(x => x.trim());
  const dist = parts.map(navMetres).find(v => !isNaN(v));
  if (!minutes || dist == null) return NaN;
  return dist / 1000 / (minutes / 60);
}

export function navLine(n: NavUpdate): string {
  const turn = [n.title, n.text].map(s => s.trim()).filter(Boolean).join(' · ');
  const withEta = n.sub.trim() ? `${turn} · ${n.sub.trim()}` : turn;
  return withEta.length <= 90 ? withEta : turn;
}

/** Messaging apps: their notifications count as "messages". */
const MESSAGING = new Set([
  'com.whatsapp', 'com.whatsapp.w4b', 'org.telegram.messenger', 'org.thoughtcrime.securesms',
  'com.facebook.orca', 'com.instagram.android', 'com.snapchat.android', 'jp.naver.line.android',
  'com.viber.voip', 'com.skype.raider', 'com.microsoft.teams', 'com.Slack',
]);

const SHORT_NAMES: Record<string, string> = {
  'com.whatsapp': 'WA', 'com.whatsapp.w4b': 'WA', 'org.telegram.messenger': 'TG',
  'org.thoughtcrime.securesms': 'Signal', 'com.facebook.orca': 'FB', 'com.instagram.android': 'IG',
  'com.google.android.gm': 'Mail', 'com.snapchat.android': 'Snap', 'com.Slack': 'Slack',
  'com.microsoft.teams': 'Teams', 'com.linkedin.android': 'LinkedIn', 'com.twitter.android': 'X',
};

export type NoticeKind = 'call' | 'message' | 'other';

export function noticeKind(n: PhoneNotification): NoticeKind {
  if (isCall(n)) return 'call';
  if (isSms(n) || MESSAGING.has(n.package)) return 'message';
  return 'other';
}

/** A short app label for the watch: "WA", "SMS", "Mail", or the app's last name part. */
export function shortApp(n: PhoneNotification): string {
  if (isSms(n)) return 'SMS';
  const known = SHORT_NAMES[n.package];
  if (known) return known;
  const last = n.package.split('.').pop() ?? n.package;
  return last.charAt(0).toUpperCase() + last.slice(1, 10);
}

/** Telephony packages, so incoming calls use the call alert, not the app one. */
export function isCall(n: PhoneNotification): boolean {
  return (
    n.package === 'com.android.dialer' ||
    n.package === 'com.google.android.dialer' ||
    n.package.endsWith('.incallui')
  );
}

export function isSms(n: PhoneNotification): boolean {
  return (
    n.package === 'com.android.messaging' ||
    n.package === 'com.google.android.apps.messaging' ||
    n.package === 'com.samsung.android.messaging'
  );
}

/** Open the camera screen without taking a photo, to frame the shot first. */
export async function openCamera(): Promise<boolean> {
  if (!WatchBridge?.openCamera) return false;
  try {
    return await WatchBridge.openCamera();
  } catch {
    return false;
  }
}

/**
 * Fire the phone's shutter. Opens the camera screen if it is not already
 * open, and takes the photo once the camera is ready. Resolves to "saved:<name>", "no-permission", or
 * "error:<reason>" - never rejects, so a camera failure cannot take down the
 * BLE handler that called it.
 */
export async function takePhoto(): Promise<string> {
  if (!WatchBridge?.takePhoto) return 'error:bridge unavailable';
  try {
    return await WatchBridge.takePhoto();
  } catch (e: any) {
    return `error:${e?.message ?? e}`;
  }
}
