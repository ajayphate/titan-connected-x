/**
 * Appscomm BLE protocol for the Titan Connected X (Appscomm P01B).
 *
 *     6F [class] [action] [contentLen uint16 LE] [content...] 8F
 *
 * No checksum, no authentication. Commands go to characteristic 8001 and
 * replies arrive as notifications on 8002.
 *
 * The detail that makes or breaks it: after writing a command to 8001 you must
 * write a single 0x03 byte to 8002. Without that end-of-command marker the
 * watch accepts the write and never answers.
 */

export const SERVICE_UUID = '00006006-0000-1000-8000-00805f9b34fb';
export const CHAR_TX = '00008001-0000-1000-8000-00805f9b34fb';
export const CHAR_RX = '00008002-0000-1000-8000-00805f9b34fb';

export const FLAG_START = 0x6f;
export const FLAG_END = 0x8f;

export const ACTION_GET = 0x70;
export const ACTION_SET = 0x71;
export const ACTION_REPLY_DATA = 0x80;
export const ACTION_REPLY_STATUS = 0x81;

export const CLS = {
  watchId: 0x02,
  version: 0x03,
  dateTime: 0x04,
  surface: 0x05,
  battery: 0x08,
  counts: 0x52,
  sport: 0x54,
  heartRate: 0x61,
  machineTiming: 0xba,
  pointer: 0xef,
  brightness: 0x07,
  unit: 0x0c,
  /** Language: one byte (see LANGUAGES). */
  language: 0x0b,
  /** UsageHabits: which wrist - 0 left, 1 right. */
  wrist: 0x31,
  /** Snooze minutes. */
  snooze: 0x14,
  /** Watch -> phone: answer (0) or reject the ringing call. */
  callAnswer: 0xdc,
  /** Watch -> phone: a quick reply picked for an SMS / a chat message. */
  smsReply: 0xdd,
  socialReply: 0xe6,
  autoSleep: 0x58,
  hrFrequency: 0x5c,
  hrAlarm: 0x5d,
  inactivity: 0x5e,
  /** Do Not Disturb hours. */
  quietHours: 0x15,
  goals: 0x50,
  /** UserInfo: sex, age, height, weight. */
  profile: 0x30,
  music: 0xd0,
  camera: 0xd1,
  /** How many reminders/alarms the watch holds. */
  alarmCount: 0x91,
  /**
   * RemindSettingExDateShock - reminders/alarms with their own vibration.
   * The watch also answers 0x95 (same layout without the vibration byte);
   * the plain 0x92 has no handler.
   */
  alarms: 0x97,
  /** ShockMode: one vibration pattern per kind of event; 1 = alarm clock. */
  vibration: 0x0a,
  /** Watch-initiated: 0 = make the phone ring, 1 = stop. */
  findPhone: 0xd2,
  /** CustomizeWatchFaceSet - the custom (photo) face slot and flash address. */
  faceSet: 0x20,
  /** WeatherPush: up to 5 days of [unit][current][min][max][condition] + place. */
  weather: 0x77,
  /** SocialExPush: the notification format this watch actually uses. */
  socialEx: 0x76,
  /** BrightScreenTimeEx: how long the screen stays on, in seconds. */
  screenTime: 0x25,
  /** WeatherPushEx: humidity, wind, feels-like (untested by the original app). */
  weatherEx: 0x78,
  /** CalendarMonthView: which days have events, 8 months of day bitmasks. */
  calendarMonth: 0x98,
  /** CalendarDayView: one event per frame; the get returns a CRC of them all. */
  calendarDay: 0x99,
  /** DeviceDisplayData: today's totals as the watch shows them. */
  today: 0x57,
  /** GetSleepData: one record per frame, [index u16][time u32][type]. */
  sleep: 0x56,
  /** SwitchSetting: feature bitmask; set one with [1, type, on]. */
  switches: 0x90,
} as const;

/** 0xFF means "leave this field unchanged" in the surface settings. */
export const UNCHANGED = 0xff;

// --------------------------------------------------------------- base64

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** react-native-ble-plx exchanges characteristic values as base64 strings. */
export function toBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += B64[a >> 2];
    out += B64[((a & 3) << 4) | (b >> 4)];
    out += i + 1 < bytes.length ? B64[((b & 15) << 2) | (c >> 6)] : '=';
    out += i + 2 < bytes.length ? B64[c & 63] : '=';
  }
  return out;
}

export function fromBase64(value: string): Uint8Array {
  const clean = value.replace(/[^A-Za-z0-9+/]/g, '');
  const out: number[] = [];
  for (let i = 0; i < clean.length; i += 4) {
    const n =
      (B64.indexOf(clean[i]) << 18) |
      (B64.indexOf(clean[i + 1]) << 12) |
      ((clean[i + 2] ? B64.indexOf(clean[i + 2]) : 0) << 6) |
      (clean[i + 3] ? B64.indexOf(clean[i + 3]) : 0);
    out.push((n >> 16) & 0xff);
    if (clean[i + 2]) out.push((n >> 8) & 0xff);
    if (clean[i + 3]) out.push(n & 0xff);
  }
  return Uint8Array.from(out);
}

// ---------------------------------------------------------------- frames

export function frame(cls: number, action: number, content: number[] = []): Uint8Array {
  const out = new Uint8Array(content.length + 6);
  out[0] = FLAG_START;
  out[1] = cls;
  out[2] = action;
  out[3] = content.length & 0xff;
  out[4] = (content.length >> 8) & 0xff;
  out.set(content, 5);
  out[out.length - 1] = FLAG_END;
  return out;
}

/** A plain getter: contentLen 1, content {0}. */
export function get(cls: number): Uint8Array {
  return frame(cls, ACTION_GET, [0]);
}

export interface Frame {
  cls: number;
  action: number;
  content: Uint8Array;
}

/**
 * Rebuilds whole frames from BLE notifications.
 *
 * The MTU is 23, so anything longer than ~20 bytes arrives in pieces. Bytes are
 * buffered and a frame is only emitted once its declared length has arrived.
 */
export class Reassembler {
  private buffer: number[] = [];

  feed(chunk: Uint8Array): Frame[] {
    this.buffer.push(...Array.from(chunk));
    const frames: Frame[] = [];

    for (;;) {
      const start = this.buffer.indexOf(FLAG_START);
      if (start < 0) {
        this.buffer = [];
        break;
      }
      if (start > 0) this.buffer.splice(0, start);
      if (this.buffer.length < 5) break;

      const len = this.buffer[3] | (this.buffer[4] << 8);
      const total = len + 6;
      if (total > 4096) {
        this.buffer.shift();
        continue;
      }
      if (this.buffer.length < total) break;

      const whole = this.buffer.splice(0, total);
      if (whole[total - 1] !== FLAG_END) continue;
      frames.push({
        cls: whole[1],
        action: whole[2],
        content: Uint8Array.from(whole.slice(5, total - 1)),
      });
    }
    return frames;
  }

  /** Bytes held back waiting for the rest of a frame. */
  pending(): number {
    return this.buffer.length;
  }

  reset() {
    this.buffer = [];
  }
}

/** Hex dump for logging, spaced like the rest of the project's output. */
export function rawHex(bytes: Uint8Array): string {
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join(' ');
}

// ------------------------------------------------------------------ time

export function setTime(when: Date = new Date()): Uint8Array {
  // getTimezoneOffset is minutes *behind* UTC, so the sign is inverted.
  const offsetMinutes = -when.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? 1 : 0;
  const abs = Math.abs(offsetMinutes);
  const year = when.getFullYear();

  return frame(CLS.dateTime, ACTION_SET, [
    year & 0xff,
    (year >> 8) & 0xff,
    when.getMonth() + 1,
    when.getDate(),
    when.getHours(),
    when.getMinutes(),
    when.getSeconds(),
    0,
    0,
    sign,
    Math.floor(abs / 60),
    abs % 60,
  ]);
}

export function parseTime(c: Uint8Array): Date | null {
  // A real reply is 7 bytes. Right after a history pull the watch sometimes
  // answers with a left-over 14-byte step record instead; that is not a time.
  if (c.length < 7 || c.length > 12) return null;
  const year = c[0] | (c[1] << 8);
  if (year < 2020 || year > 2100 || c[2] < 1 || c[2] > 12 || c[3] < 1 || c[3] > 31 ||
      c[4] > 23 || c[5] > 59 || c[6] > 59) return null;
  const d = new Date(year, c[2] - 1, c[3], c[4], c[5], c[6]);
  return isNaN(d.getTime()) ? null : d;
}

// --------------------------------------------------------------- display

/**
 * Face numbers offered: 1-14 (see src/faces.ts for what each one is on this
 * watch). The watch accepts 15 too, but it does nothing.
 */
export const BUILT_IN_FACES = 14;

export const SURFACE_FIELDS = [
  'dateFormat',
  'timeFormat',
  'batteryShow',
  'lunarFormat',
  'screenFormat',
  'backgroundStyle',
  'sportDataShow',
  'usernameFormat',
] as const;

export type Surface = Record<(typeof SURFACE_FIELDS)[number], number>;

export function parseSurface(c: Uint8Array): Surface | null {
  if (c.length < 8) return null;
  const out = {} as Surface;
  SURFACE_FIELDS.forEach((name, i) => {
    out[name] = c[i];
  });
  return out;
}

/** Only backgroundStyle is written; every other field is left untouched. */
export function setFace(style: number): Uint8Array {
  return frame(CLS.surface, ACTION_SET, [
    UNCHANGED, UNCHANGED, UNCHANGED, UNCHANGED, UNCHANGED,
    style,
    UNCHANGED, UNCHANGED,
  ]);
}

// ----------------------------------------------------------------- hands

export const STEPS_PER_REV = 360;

export interface Pointer {
  minCurrent: number;
  hourCurrent: number;
  minOffset: number;
  hourOffset: number;
}

export function parsePointer(c: Uint8Array): Pointer | null {
  if (c.length < 8) return null;
  return {
    minCurrent: c[0] | (c[1] << 8),
    hourCurrent: c[2] | (c[3] << 8),
    minOffset: c[4] | (c[5] << 8),
    hourOffset: c[6] | (c[7] << 8),
  };
}

/** Steps -> dial position. 30 steps per hour marker, 6 per minute marker. */
export function stepsToMarks(p: Pointer) {
  return {
    hourMark: p.hourCurrent / 30,
    minuteMark: p.minCurrent / 6,
  };
}

/**
 * Declare where the hands physically point, plus the true time, and let the
 * watch compute the correction.
 *
 * The two hands are independent on purpose: a watch that has lost calibration
 * drifts by different amounts on each, so the hour hand is often NOT where a
 * clock would put it for that minute. Nudging cannot fix this - the step
 * counter moves with the hand - which is why the real position is declared.
 */
export function calibrate(
  hourMark: number,
  minuteMark: number,
  now: Date = new Date(),
): Uint8Array {
  const hourAngle = Math.round((hourMark % 12) * 30) % 360;
  const minuteAngle = Math.round(minuteMark * 6) % 360;
  return frame(CLS.machineTiming, ACTION_SET, [
    hourAngle & 0xff,
    (hourAngle >> 8) & 0xff,
    minuteAngle & 0xff,
    (minuteAngle >> 8) & 0xff,
    now.getHours(),
    now.getMinutes(),
    now.getSeconds(),
  ]);
}

// ------------------------------------------------------------------ data

/**
 * Record timestamps are the watch's wall-clock time encoded as if it were in
 * China (UTC+8) - the firmware ignores the time zone it is given, hence the
 * original app's "eightTZ" helpers. Verified: a walk that ended at 17:05 IST
 * came back as 09:05:56 UTC. So: add 8 hours and read the UTC fields as local
 * wall time.
 */
const WATCH_TZ_SECONDS = 8 * 3600;

export function recordDate(timestamp: number): Date {
  const u = new Date((timestamp + WATCH_TZ_SECONDS) * 1000);
  return new Date(u.getUTCFullYear(), u.getUTCMonth(), u.getUTCDate(),
    u.getUTCHours(), u.getUTCMinutes(), u.getUTCSeconds());
}

export interface SportRecord {
  index: number;
  timestamp: number;
  steps: number;
  caloriesKcal: number;
  distanceM: number;
  activeMinutes: number;
}

export interface HeartRecord {
  index: number;
  timestamp: number;
  bpm: number;
}

function u16(b: Uint8Array, o: number) {
  return b[o] | (b[o + 1] << 8);
}

function u32(b: Uint8Array, o: number) {
  return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
}

/** 22-byte sport record, one per frame, all little-endian. */
export function parseSport(c: Uint8Array): SportRecord | null {
  if (c.length < 18) return null;
  return {
    index: u16(c, 0),
    timestamp: u32(c, 2),
    steps: u32(c, 6),
    // Calories arrive in thousandths of a kcal.
    caloriesKcal: u32(c, 10) / 1000,
    distanceM: u32(c, 14),
    activeMinutes: c.length >= 22 ? u32(c, 18) : 0,
  };
}

/** Seven bytes per heart-rate record; several are packed into one frame. */
export function parseHeart(c: Uint8Array): HeartRecord[] {
  const out: HeartRecord[] = [];
  for (let o = 0; o + 7 <= c.length; o += 7) {
    out.push({index: u16(c, o), timestamp: u32(c, o + 2), bpm: c[o + 6]});
  }
  return out;
}

export interface Counts {
  sport: number;
  sleep: number;
  heartRate: number;
}

export function parseCounts(c: Uint8Array): Counts | null {
  // A real reply is 8 bytes (this watch: `20 00 00 00 5e 00 00 00`). A left-over
  // 14-byte step record arrives here too after a pull - it read as 6561 sleep records.
  if (c.length < 6 || c.length > 8) return null;
  return {sport: u16(c, 0), sleep: u16(c, 2), heartRate: u16(c, 4)};
}

export function statusText(content: Uint8Array): string {
  if (content.length < 2) return 'unknown';
  return content[1] === 0 ? 'OK' : content[1] === 2 ? 'not supported' : 'failed';
}

// -------------------------------------------------------------- settings
//
// Field layouts confirmed against the values this watch actually returns,
// noted beside each one.

/** `17 00 07 00 00` on this watch = 23:00 to 07:00. */
export interface SleepWindow {
  startHour: number;
  startMinute: number;
  endHour: number;
  endMinute: number;
  flag: number;
}

export function parseSleep(c: Uint8Array): SleepWindow | null {
  if (c.length < 5) return null;
  return {
    startHour: c[0], startMinute: c[1],
    endHour: c[2], endMinute: c[3], flag: c[4],
  };
}

export function setSleep(w: SleepWindow): Uint8Array {
  return frame(CLS.autoSleep, ACTION_SET, [
    w.startHour, w.startMinute, w.endHour, w.endMinute, w.flag,
  ]);
}

/** `b4 32 00` on this watch = high 180, low 50, alarm disabled. */
export interface HrAlarm {
  high: number;
  low: number;
  enabled: boolean;
}

export function parseHrAlarm(c: Uint8Array): HrAlarm | null {
  if (c.length < 3) return null;
  return {high: c[0], low: c[1], enabled: c[2] === 1};
}

export function setHrAlarm(a: HrAlarm): Uint8Array {
  return frame(CLS.hrAlarm, ACTION_SET, [a.high, a.low, a.enabled ? 1 : 0]);
}

/** Minutes between automatic heart-rate measurements; 0 is off. */
export function setHrFrequency(minutes: number): Uint8Array {
  return frame(CLS.hrFrequency, ACTION_SET, [minutes & 0xff]);
}

/**
 * Inactivity ("move") reminder, 0x5E. `00 0f 00 00 00 00 00 00` on this watch
 * = off, 15 minutes. Layout per the original app's InactivityAlert:
 * [days mask | 0x80 when on][interval min][start h][start m][end h][end m]
 * [steps u16] - it buzzes when fewer than `steps` were walked in `interval`.
 */
export interface Inactivity {
  enabled: boolean;
  /** bit0 Monday .. bit6 Sunday. */
  days: number;
  intervalMinutes: number;
  startHour: number;
  startMinute: number;
  endHour: number;
  endMinute: number;
  steps: number;
}

export function parseInactivity(c: Uint8Array): Inactivity | null {
  if (c.length < 8) return null;
  return {
    enabled: (c[0] & 0x80) !== 0,
    days: c[0] & 0x7f,
    intervalMinutes: c[1],
    startHour: c[2], startMinute: c[3],
    endHour: c[4], endMinute: c[5],
    steps: c[6] | (c[7] << 8),
  };
}

export function setInactivity(a: Inactivity): Uint8Array {
  return frame(CLS.inactivity, ACTION_SET, [
    (a.days & 0x7f) | (a.enabled ? 0x80 : 0), a.intervalMinutes & 0xff,
    a.startHour, a.startMinute, a.endHour, a.endMinute,
    a.steps & 0xff, (a.steps >> 8) & 0xff,
  ]);
}

/** Do Not Disturb, 0x15: [on][start h][start m][end h][end m]; `00 16 00 07 00` = off, 22:00-07:00. */
export interface QuietHours {
  enabled: boolean;
  startHour: number;
  startMinute: number;
  endHour: number;
  endMinute: number;
}

export function parseQuietHours(c: Uint8Array): QuietHours | null {
  if (c.length < 5) return null;
  return {enabled: c[0] === 1, startHour: c[1], startMinute: c[2], endHour: c[3], endMinute: c[4]};
}

export function setQuietHours(q: QuietHours): Uint8Array {
  return frame(CLS.quietHours, ACTION_SET,
    [q.enabled ? 1 : 0, q.startHour, q.startMinute, q.endHour, q.endMinute]);
}

/**
 * Goals, 0x50. The get returns 3 bytes per goal - [value u16][on] - in the
 * order steps (hundreds), calories, distance (km), sleep (h), active (min):
 * `46 00 01 5e 01 01 05 00 01 08 00 01 3c 00 01` = 7,000 steps, 350 kcal,
 * 5 km, 8 h, 60 min. A set changes one goal: [type][value u16][on].
 */
export const GOAL = {steps: 0, calories: 1, distance: 2, sleep: 3, active: 4} as const;

export interface WatchGoals {
  steps: number;
  calories: number;
  distanceKm: number;
  sleepHours: number;
  activeMinutes: number;
}

export function parseGoals(c: Uint8Array): WatchGoals | null {
  if (c.length !== 15) return null;
  const v = (i: number) => c[i * 3] | (c[i * 3 + 1] << 8);
  const g = {steps: v(0) * 100, calories: v(1), distanceKm: v(2), sleepHours: v(3), activeMinutes: v(4)};
  // The same mislabelled-frame guard as the profile.
  const sane = g.steps >= 100 && g.steps <= 100000 && g.calories <= 10000 &&
    g.activeMinutes <= 1440 && g.sleepHours <= 24;
  return sane ? g : null;
}

export function setGoal(type: number, value: number): Uint8Array {
  const v = type === GOAL.steps ? Math.round(value / 100) : Math.round(value);
  return frame(CLS.goals, ACTION_SET, [type, v & 0xff, (v >> 8) & 0xff, 1]);
}

/**
 * User profile, 0x30: [sex][age][height cm][weight kg x10, u16].
 * `00 14 a0 58 02` = sex 0, 20 years, 160 cm, 60.0 kg. Sex: 0 male, 1 female
 * (confirmed in the original app's MyProfileGenderUI: man = 0, woman = 1).
 */
export interface Profile {
  sex: 0 | 1;
  age: number;
  heightCm: number;
  weightKg: number;
}

/**
 * Realistic values only. A heart-rate record (`03 00 a1 19 9f ...`) once
 * arrived labelled as a profile reply and read as 0 years / 161 cm / 4072.9 kg;
 * anything outside these ranges is not a profile.
 */
export function isValidProfile(p: Profile | null | undefined): p is Profile {
  return !!p && (p.sex === 0 || p.sex === 1) && p.age >= 5 && p.age <= 100 &&
    p.heightCm >= 100 && p.heightCm <= 230 && p.weightKg >= 20 && p.weightKg <= 250;
}

export function parseProfile(c: Uint8Array): Profile | null {
  if (c.length !== 5 || c[0] > 1) return null;
  const p: Profile = {sex: c[0] === 1 ? 1 : 0, age: c[1], heightCm: c[2], weightKg: (c[3] | (c[4] << 8)) / 10};
  return isValidProfile(p) ? p : null;
}

export function setProfile(pr: Profile): Uint8Array {
  const w = Math.round(pr.weightKg * 10);
  return frame(CLS.profile, ACTION_SET, [pr.sex, pr.age & 0xff, pr.heightCm & 0xff, w & 0xff, (w >> 8) & 0xff]);
}

/**
 * Screen brightness: stored, never applied.
 *
 * The watch accepts and keeps every value tested (0-16) and acknowledges each
 * one, but its screen does not change at any of them. The original app agrees:
 * `uiScreenBrightness` is false by default and only the L11 and L28T switch it
 * on - this P01B never offered it. Kept so the app can read the stored value
 * and restore the factory 5.
 */
/** Single byte each; this watch read brightness 5 and unit 0 (metric). */
export function setBrightness(level: number): Uint8Array {
  return frame(CLS.brightness, ACTION_SET, [level & 0xff]);
}

/**
 * Screen-on time, BrightScreenTimeEx (0x25): seconds as u16. This watch read
 * `2c 01` = 300 s. The original app offers 5, 10, 15, 30, 60 and 300.
 */
export function parseScreenTime(c: Uint8Array): number | null {
  return c.length >= 2 ? c[0] | (c[1] << 8) : null;
}

export function setScreenTime(seconds: number): Uint8Array {
  const v = Math.max(1, Math.min(3600, Math.round(seconds)));
  return frame(CLS.screenTime, ACTION_SET, [v & 0xff, v >> 8]);
}

export function setUnit(metric: boolean): Uint8Array {
  return frame(CLS.unit, ACTION_SET, [metric ? 0 : 1]);
}

// ----------------------------------------------------- pushing to the watch
//
// All of these are [type byte][UTF-8 text] with action 0x71. The class says
// what kind of alert it is.

export const PUSH = {
  phone: 0x70,   // PhoneNamePush - type 0 incoming call, 2/3 missed call
  sms: 0x71,     // SmsPush
  msgCount: 0x72,
  social: 0x73,  // SocialPush - app notifications
} as const;

/** UTF-8 encode without TextEncoder, which Hermes does not always provide. */
function utf8(text: string): number[] {
  const out: number[] = [];
  for (const char of text) {
    let code = char.codePointAt(0)!;
    if (code < 0x80) out.push(code);
    else if (code < 0x800) {
      out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      out.push(
        0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f),
      );
    }
  }
  return out;
}

/**
 * The watch has a small screen and a 23-byte MTU, so long text is both
 * pointless and slow. Truncate on a character boundary, not mid-codepoint.
 */
function clip(text: string, max = 60): string {
  return text.length <= max ? text : text.slice(0, max - 1) + '…';
}

export function pushFrame(cls: number, type: number, text: string): Uint8Array {
  return frame(cls, ACTION_SET, [type, ...utf8(clip(text))]);
}

export function pushIncomingCall(caller: string): Uint8Array {
  return pushFrame(PUSH.phone, 0, caller);
}

export function pushMissedCall(caller: string): Uint8Array {
  return pushFrame(PUSH.phone, 2, caller);
}

export function pushSms(text: string): Uint8Array {
  return pushFrame(PUSH.sms, 0, text);
}

/**
 * App notifications. The type byte selects the icon the watch shows; the
 * mapping is not documented, so unknown apps fall back to a generic value.
 */
export const SOCIAL_TYPES: Record<string, number> = {
  'com.whatsapp': 1,
  'com.facebook.katana': 2,
  'com.facebook.orca': 3,
  'com.twitter.android': 4,
  'com.linkedin.android': 5,
  'com.instagram.android': 6,
  'com.google.android.gm': 7,
  'com.skype.raider': 8,
};

export function pushSocial(packageName: string, text: string): Uint8Array {
  return pushFrame(PUSH.social, SOCIAL_TYPES[packageName] ?? 0, text);
}

// ------------------------------------- notifications, the original way
//
// The original app never sends a notification as one frame. MBluetooth's
// sendSMS / sendSocial / sendMissCall send the parts one per frame - who, what,
// when (yyyyMMdd'T'HHmmss) - and then MsgCountPush (0x72) [type][count], which
// is what lights the counters on faces with call / message / social icons.

/** Notification types, as BluetoothCommandConstant.PUSH_TYPE_*. */
export const NOTICE_TYPE = {
  missedCall: 0, sms: 1, social: 2, email: 3, calendar: 4, incomingCall: 5,
  wechat: 7, viber: 8, snapchat: 9, whatsapp: 10, qq: 11, facebook: 12,
  hangouts: 13, gmail: 14, messenger: 15, instagram: 16, twitter: 17,
  linkedin: 18, uber: 19, line: 20, skype: 21,
} as const;

const APP_NOTICE_TYPE: Record<string, number> = {
  'com.whatsapp': NOTICE_TYPE.whatsapp, 'com.whatsapp.w4b': NOTICE_TYPE.whatsapp,
  'com.facebook.katana': NOTICE_TYPE.facebook, 'com.facebook.orca': NOTICE_TYPE.messenger,
  'com.instagram.android': NOTICE_TYPE.instagram, 'com.twitter.android': NOTICE_TYPE.twitter,
  'com.linkedin.android': NOTICE_TYPE.linkedin, 'com.google.android.gm': NOTICE_TYPE.gmail,
  'com.skype.raider': NOTICE_TYPE.skype, 'com.snapchat.android': NOTICE_TYPE.snapchat,
  'com.viber.voip': NOTICE_TYPE.viber, 'jp.naver.line.android': NOTICE_TYPE.line,
  'com.tencent.mm': NOTICE_TYPE.wechat, 'com.ubercab': NOTICE_TYPE.uber,
};

export function noticeTypeFor(packageName: string): number {
  return APP_NOTICE_TYPE[packageName] ?? NOTICE_TYPE.social;
}

function stamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}T${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** [type][text], text cut to `max` UTF-8 bytes on a character boundary. */
function part(cls: number, type: number, text: string, max = 90): Uint8Array {
  let t = text;
  while (utf8(t).length > max) t = t.slice(0, -1);
  return frame(cls, ACTION_SET, [type, ...utf8(t)]);
}

export function msgCount(type: number, count: number): Uint8Array {
  return frame(PUSH.msgCount, ACTION_SET, [type & 0xff, Math.max(0, Math.min(255, count))]);
}

export function smsFrames(sender: string, text: string, count: number, when = new Date()): Uint8Array[] {
  return [part(PUSH.sms, 0, sender || 'SMS'), part(PUSH.sms, 1, text || ' '),
    part(PUSH.sms, 2, stamp(when)), msgCount(NOTICE_TYPE.sms, count)];
}

export function socialFrames(packageName: string, title: string, text: string, count: number,
  when = new Date()): Uint8Array[] {
  return [part(PUSH.social, 0, title || ' '), part(PUSH.social, 1, text || ' '),
    part(PUSH.social, 2, stamp(when)), msgCount(noticeTypeFor(packageName), count)];
}

/**
 * SocialExPush (0x76) - how the original app really sends notifications to a
 * P01B. Its DeviceConfig defaults isSupportNewSocial to true and only some
 * models turn it off (P01B is not one), so missed calls, SMS, app messages and
 * even incoming calls all go through sendNewMessage:
 *   [type][count][title len][text len][title][text][yyyyMMdd'T'HHmmss][id][reply]
 * title <= 90 bytes, text <= 240, the date only when there is one; id -1 and
 * reply 0 unless the watch can answer. Types are NOTICE_TYPE (5 = incoming
 * call, 6 = call ended, sent with the title "666").
 */
export function socialExPush(type: number, count: number, title: string, text: string,
  when: Date | null, id = -1, canReply = false): Uint8Array {
  const cut = (t: string, max: number) => {
    let x = t;
    while (utf8(x).length > max) x = x.slice(0, -1);
    return utf8(x);
  };
  const ti = cut(title || ' ', 90);
  const tx = text ? cut(text, 240) : [];
  const date = when ? utf8(stamp(when)) : [];
  return frame(CLS.socialEx, ACTION_SET, [
    type & 0xff, Math.max(0, Math.min(255, count)), ti.length, tx.length,
    ...ti, ...tx, ...date, id & 0xff, canReply ? 1 : 0,
  ]);
}

export function missedCallFrames(caller: string, count: number, when = new Date()): Uint8Array[] {
  return [part(PUSH.phone, 2, caller || 'Unknown'), part(PUSH.phone, 3, stamp(when)),
    msgCount(NOTICE_TYPE.missedCall, count)];
}

export function hex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map(b => b.toString(16).padStart(2, '0'))
    .join(' ');
}

// ------------------------------------------------------- custom faces

export interface FaceSlot {
  /** Which slot the watch will store the next face in. */
  slot: number;
  /** Where in flash it expects the image. */
  address: number;
}

/**
 * Ask the watch where a face would go.
 *
 * Read-only: it reports a slot and an address and changes nothing. It is
 * `armFace` that commits.
 */
export function getFaceSlot(crc: number): Uint8Array {
  return frame(CLS.faceSet, ACTION_GET, [crc & 0xff, (crc >> 8) & 0xff]);
}

/**
 * Decode the reply.
 *
 * Both fields are little-endian. The slot has a quirk worth preserving: the
 * original app computes `content[0] & 4095` on a *signed* Java byte, so 0xa1
 * becomes 4001 rather than 161. It is truncated back to one byte before it is
 * sent, so this never changes the wire format - but it does decide the
 * `slot === 0` test, and slot 0 is the case where the app reports success and
 * uploads nothing.
 */
export function parseFaceSlot(c: Uint8Array): FaceSlot | null {
  if (c.length < 5) return null;
  const signed = c[0] > 127 ? c[0] - 256 : c[0];
  const slot = signed & 0x0fff;
  const address =
    c[1] | (c[2] << 8) | (c[3] << 16) | (c[4] << 24);
  return {slot, address: address >>> 0};
}

/**
 * Arm a face transfer. **This is the point of no return** - on this firmware
 * it is what reboots the watch into its bootloader.
 *
 * The 23-byte body is a background style, the image CRC, and ten coordinate
 * pairs for complications. 0xffff in a pair means "not placed", which is what
 * a plain photo face wants.
 */
export function armFace(crc: number, slot: number): Uint8Array {
  const body: number[] = [];
  body.push(slot === 0 ? 1 : 0);              // isOTA
  body.push(crc & 0xff, (crc >> 8) & 0xff);   // image checksum
  for (let i = 0; i < 5; i++) body.push(0xff, 0xff);  // hr, step, kcal, km, date
  body.push(0);                                // watchFaceStyle
  body.push(0xff, 0xff);                       // weather
  body.push(0xff);                             // pointStyle
  for (let i = 0; i < 3; i++) body.push(0xff, 0xff);  // battery, sport, tz
  if (body.length !== 23) {
    throw new Error(`armFace body is ${body.length} bytes, expected 23`);
  }
  return frame(CLS.faceSet, ACTION_SET, body);
}

/**
 * UpgradeMode, addressed: reboot into the bootloader, targeting `address`.
 *
 * Class 0x0E, content `01` + the four-byte target address, little-endian -
 * the form the original firmware-update path uses (its "sector count" is just
 * the first bytes of the image, whose first four are the address). For a face
 * the address is the one the watch nominates in its 0x20 reply. This is what
 * actually sends the watch to `P01B_xxxx`; arming alone does not.
 */
export function enterUpdateMode(address: number): Uint8Array {
  return frame(0x0e, ACTION_SET, [
    0x01,
    address & 0xff,
    (address >>> 8) & 0xff,
    (address >>> 16) & 0xff,
    (address >>> 24) & 0xff,
  ]);
}

/**
 * Show a face the watch already stores.
 *
 * The same 0x20 set as arming, but with isOTA = 1. In the original app this is
 * what follows a 0x20 get that answers slot 0 ("I already have that image"):
 * no transfer, just a switch. armFace(crc, 0) builds exactly that.
 */
export function selectFace(crc: number): Uint8Array {
  return armFace(crc, 0);
}

/**
 * Acknowledge a shutter press from the watch.
 *
 * The original app sends this a second after a watch-triggered photo is
 * saved: a status reply (class 0x01, action 0x81) naming the take-photo
 * command 0xD1 with status 0. It goes out on the 8003 bulk channel, not the
 * command channel, and with no 0x03 end marker - it is a reply, not a command.
 */
/** The watch's preset quick replies (English), numbered from 1. */
export const QUICK_REPLIES = [
  "Sorry, I'm busy, I'll call you back", "I'm arriving in a few minutes",
  "That's all good with me!", 'Please call me back in a few minutes',
  "Sorry, I can't take your call right now", 'Please send me an email',
];

/**
 * A quick reply from the watch (0xDD SMS / 0xE6 social), as the original's
 * RemoteControlSend reads it: [0-7 text, 0xFF-padded][8 language][9 reply
 * number from 1][10-11 ?][12.. SMS: sender name | social: notice id u16 LE].
 */
export function parseReply(c: Uint8Array): {index: number; id: number; name: string} {
  const index = c.length > 9 ? c[9] : 0;
  const id = c.length > 13 ? c[12] | (c[13] << 8) : c.length > 12 ? c[12] : 0;
  let name = '';
  if (c.length > 12) {
    try {
      name = decodeURIComponent(Array.from(c.slice(12))
        .map(b => '%' + b.toString(16).padStart(2, '0')).join(''));
    } catch {
      name = '';
    }
  }
  return {index, id, name: name.replace(/\u0000/g, '').trim()};
}

/** Tells the watch whether its reply went: [command][0 ok / 1 failed]. */
export function replyStatus(cls: number, ok: boolean): Uint8Array {
  return frame(0x01, ACTION_REPLY_STATUS, [cls & 0xff, ok ? 0 : 1]);
}

export function takePhotoResponse(): Uint8Array {
  return frame(0x01, ACTION_REPLY_STATUS, [CLS.camera, 0x00]);
}

// ------------------------------------------------------------- music

/**
 * Tell the watch what is playing: `[state][title]`, state 0 playing and
 * 1 paused, title UTF-8 and cut at 90 bytes - the original app's format.
 * Sent as a reply on the 8003 bulk channel (`Watch.reply`), not a command.
 */
export function musicNowPlaying(playing: boolean, title: string): Uint8Array {
  const bytes = utf8(title).slice(0, 90);
  return frame(CLS.music, ACTION_REPLY_DATA, [playing ? 0 : 1, ...bytes]);
}

/** Nothing is playing. */
export function musicStopped(): Uint8Array {
  return frame(CLS.music, ACTION_REPLY_DATA, [0xff]);
}

/** Phone media volume, 0-100. */
export function musicVolume(percent: number): Uint8Array {
  return frame(CLS.music, ACTION_REPLY_DATA, [
    2,
    Math.max(0, Math.min(100, Math.round(percent))),
  ]);
}

// ------------------------------------------------------------- alarms

/**
 * An alarm as the watch stores it (RemindSettingExDate, class 0x95 - the
 * original app's default for this model; the plain 0x92 has no handler here).
 *
 * `days` is a weekday bitmask, Monday first: bit 0 Mon ... bit 6 Sun, 127
 * every day. 0 means once, on the date given - which is why this version of
 * the command carries a date at all.
 */
export interface Alarm {
  /** 1-based position the watch reported it at. */
  index: number;
  /** 4 = wake-up alarm; other values are the watch's reminder types. */
  type: number;
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  days: number;
  on: boolean;
  /** This alarm's own vibration pattern; 255 = not set. */
  vibration: number;
  /** Text for a custom reminder (type 7); shown on the watch. */
  text: string;
}

export const ALARM_TYPE_WAKE = 4;
export const REMINDER_TYPE_CUSTOM = 7;

/**
 * The reminder types the original app offered for this model (P01B), in its
 * order. Others exist in the protocol (drink 2, meeting 6, bills 8,
 * personal 9) but were never offered here.
 */
export const REMINDER_TYPES: ReadonlyArray<{type: number; label: string}> = [
  {type: 4, label: 'Wake-up'},
  {type: 1, label: 'Medicine'},
  {type: 0, label: 'Eat'},
  {type: 3, label: 'Sleep'},
  {type: 5, label: 'Break time'},
  {type: 7, label: 'Custom'},
];

export function reminderLabel(type: number): string {
  return REMINDER_TYPES.find(r => r.type === type)?.label ?? `Type ${type}`;
}

/** Custom text limit, as the original app truncated it. */
export const REMINDER_TEXT_MAX = 48;

/**
 * Vibration patterns (BluetoothCommandConstant.SHOCK_MODE_*). Only the ones
 * offered in the app; 6 is what was tested and felt on the watch.
 */
export const VIBRATION = {off: 0, long: 6, short: 7} as const;
export const VIBRATION_UNSET = 0xff;

/** Index of the alarm clock in the ShockMode list. */
const SHOCK_EVENT_ALARM = 1;

/** The alarm-clock pattern from a ShockMode reply, or null. */
export function parseAlarmVibration(c: Uint8Array): number | null {
  return c.length > SHOCK_EVENT_ALARM ? c[SHOCK_EVENT_ALARM] : null;
}

/**
 * Set how the watch vibrates for alarms.
 *
 * On this watch it came from the factory as 255 - never set - while every
 * other event had a pattern, so alarms showed with a Snooze button and made
 * no sound or buzz. Setting it made every alarm vibrate, including ones
 * stored without a vibration byte of their own.
 */
/** ShockMode event slots (the 10-byte get, in order). */
export const SHOCK_EVENTS: {index: number; label: string}[] = [
  {index: 2, label: 'Calls'}, {index: 3, label: 'Missed calls'}, {index: 4, label: 'SMS'},
  {index: 5, label: 'Chat apps'}, {index: 1, label: 'Alarm'}, {index: 7, label: 'Calendar'},
  {index: 8, label: 'Move reminder'}, {index: 9, label: 'Low battery'},
];

/** SHOCK_MODE_* patterns the original app offers. */
export const SHOCK_PATTERNS: {value: number; label: string}[] = [
  {value: 0, label: 'Off'}, {value: 2, label: '1 short'}, {value: 1, label: '1 long'},
  {value: 4, label: '2 short'}, {value: 3, label: '2 long'}, {value: 5, label: 'Long + short'},
  {value: 8, label: '5 long'}, {value: 7, label: 'Keep short'}, {value: 6, label: 'Keep long'},
];

/** ShockMode set changes one event: [event][pattern]. */
export function setShock(event: number, pattern: number): Uint8Array {
  return frame(CLS.vibration, ACTION_SET, [event & 0xff, pattern & 0xff]);
}

/** Language codes, as the original app's ParseUtil.getLanguage. */
export const LANGUAGES: {code: number; label: string}[] = [
  {code: 0, label: 'English'}, {code: 6, label: 'Español'}, {code: 7, label: 'Français'},
  {code: 8, label: 'Deutsch'}, {code: 9, label: 'Italiano'}, {code: 10, label: 'Polski'},
  {code: 11, label: 'Português'}, {code: 12, label: 'Русский'}, {code: 13, label: 'Nederlands'},
  {code: 1, label: '简体中文'}, {code: 2, label: '繁體中文'}, {code: 3, label: '한국어'},
  {code: 4, label: 'ไทย'}, {code: 5, label: '日本語'},
];

export function setLanguage(code: number): Uint8Array {
  return frame(CLS.language, ACTION_SET, [code & 0xff]);
}

export function setWrist(right: boolean): Uint8Array {
  return frame(CLS.wrist, ACTION_SET, [right ? 1 : 0]);
}

export function setSnooze(minutes: number): Uint8Array {
  return frame(CLS.snooze, ACTION_SET, [Math.max(1, Math.min(60, Math.round(minutes)))]);
}

/** Time format is field 1 of the surface settings; everything else is left as it is. */
export function setTimeFormat(value: number): Uint8Array {
  return frame(CLS.surface, ACTION_SET, [
    UNCHANGED, value & 0xff, UNCHANGED, UNCHANGED, UNCHANGED, UNCHANGED, UNCHANGED, UNCHANGED,
  ]);
}

export function setAlarmVibration(pattern: number): Uint8Array {
  return frame(CLS.vibration, ACTION_SET, [SHOCK_EVENT_ALARM, pattern & 0xff]);
}
export const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/**
 * One alarm reply: [index][type][yearLo][yearHi][month][day][hour][min]
 * [days][on][vibration].
 */
export function parseAlarm(c: Uint8Array): Alarm | null {
  if (c.length < 10) return null;
  return {
    index: c[0],
    type: c[1],
    year: c[2] | (c[3] << 8),
    month: c[4],
    day: c[5],
    hour: c[6],
    minute: c[7],
    days: c[8],
    on: c[9] !== 0,
    vibration: c.length >= 11 ? c[10] : VIBRATION_UNSET,
    text: c.length > 11 ? utf8Decode(c.slice(11)) : '',
  };
}

function utf8Decode(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b < 0x80) {
      out += String.fromCharCode(b);
    } else if (b >= 0xc0 && b < 0xe0 && i + 1 < bytes.length) {
      out += String.fromCharCode(((b & 0x1f) << 6) | (bytes[++i] & 0x3f));
    } else if (b >= 0xe0 && b < 0xf0 && i + 2 < bytes.length) {
      out += String.fromCharCode(
        ((b & 0x0f) << 12) | ((bytes[++i] & 0x3f) << 6) | (bytes[++i] & 0x3f));
    } else {
      out += '?';
    }
  }
  return out;
}

/** UTF-8 bytes of a reminder's text, cut to the limit. */
function textBytes(a: Alarm): number[] {
  return a.type === REMINDER_TYPE_CUSTOM && a.text
    ? utf8(a.text).slice(0, REMINDER_TEXT_MAX)
    : [];
}

function alarmBody(a: Alarm): number[] {
  return [
    a.type, a.year & 0xff, (a.year >> 8) & 0xff, a.month, a.day,
    a.hour, a.minute, a.days & 0x7f, a.on ? 1 : 0, a.vibration & 0xff,
  ];
}

/** Add: [0] + the alarm. */
export function addAlarm(a: Alarm): Uint8Array {
  return frame(CLS.alarms, ACTION_SET, [0, ...alarmBody(a), ...textBytes(a)]);
}

/** Change: [1] + the alarm as it is + the alarm as it should be. */
export function changeAlarm(was: Alarm, next: Alarm): Uint8Array {
  return frame(CLS.alarms, ACTION_SET,
    [1, ...alarmBody(was), ...alarmBody(next), ...textBytes(next)]);
}

/** Delete one: [2] + the alarm, matched by its contents. */
export function deleteAlarm(a: Alarm): Uint8Array {
  return frame(CLS.alarms, ACTION_SET, [2, ...alarmBody(a)]);
}

/** "Once", "Every day", "Weekdays", "Weekends", or the days by name. */
export function daysLabel(days: number): string {
  const d = days & 0x7f;
  if (d === 0) return 'Once';
  if (d === 0x7f) return 'Every day';
  if (d === 0x1f) return 'Weekdays';
  if (d === 0x60) return 'Weekends';
  return DAY_NAMES.filter((_, i) => d & (1 << i)).join(' ');
}

/**
 * A new alarm for hour:minute. A one-off goes on today's date if that time
 * is still ahead, otherwise tomorrow's - the watch fires a one-off only on
 * the date it is given.
 */
export function newAlarm(
  hour: number,
  minute: number,
  days: number,
  vibration: number = VIBRATION.long,
  type: number = ALARM_TYPE_WAKE,
  text: string = '',
): Alarm {
  const now = new Date();
  const when = new Date(now);
  when.setHours(hour, minute, 0, 0);
  if (days === 0 && when.getTime() <= now.getTime()) {
    when.setDate(when.getDate() + 1);
  }
  return {
    index: 0,
    type,
    year: when.getFullYear(),
    month: when.getMonth() + 1,
    day: when.getDate(),
    hour,
    minute,
    days,
    on: true,
    vibration,
    text: type === REMINDER_TYPE_CUSTOM ? text : '',
  };
}

/**
 * When the alarm will next ring, or null if it never will (a one-off whose
 * moment has passed, or one that is switched off).
 *
 * Shown in the app because the obvious mistake is easy to make: adding a
 * repeating alarm for a time already gone today quietly schedules it a week
 * out, and from the outside that looks like an alarm that did not work.
 */
export function nextRing(a: Alarm, now: Date = new Date()): Date | null {
  if (!a.on) return null;
  if ((a.days & 0x7f) === 0) {
    const when = new Date(a.year, a.month - 1, a.day, a.hour, a.minute);
    return when.getTime() > now.getTime() ? when : null;
  }
  for (let ahead = 0; ahead <= 7; ahead++) {
    const when = new Date(now);
    when.setDate(now.getDate() + ahead);
    when.setHours(a.hour, a.minute, 0, 0);
    const mondayFirst = (when.getDay() + 6) % 7;   // JS: 0 = Sunday
    if ((a.days & (1 << mondayFirst)) && when.getTime() > now.getTime()) {
      return when;
    }
  }
  return null;
}

/** "today 14:45", "tomorrow 07:00", or "Sun 6 Dec 14:36". */
export function ringLabel(when: Date | null, now: Date = new Date()): string {
  if (!when) return 'will not ring';
  const hm = `${String(when.getHours()).padStart(2, '0')}:` +
    `${String(when.getMinutes()).padStart(2, '0')}`;
  const day = new Date(now);
  if (when.toDateString() === day.toDateString()) return `today ${hm}`;
  day.setDate(day.getDate() + 1);
  if (when.toDateString() === day.toDateString()) return `tomorrow ${hm}`;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
    'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${DAY_NAMES[(when.getDay() + 6) % 7]} ${when.getDate()} ` +
    `${months[when.getMonth()]} ${hm}`;
}

// -------------------------------------------------------------- timer

/**
 * A phone-started timer, built on a one-off custom reminder.
 *
 * The watch's own timer and stopwatch have no command at all - and the page
 * list that would show or hide them has no handler - so a countdown started
 * from the phone is a reminder named "Timer ..." set for when it ends. The
 * watch buzzes and shows the name; the app removes it once it has rung.
 */
export const TIMER_PREFIX = 'Timer';

/** One-off reminders the app creates and later removes by itself. */
export const CAL_PREFIX = 'Cal:';
export const RAIN_PREFIX = 'Rain:';
export const FIND_PREFIX = 'Find:';
export const NAV_PREFIX = 'Nav:';
/** Phone notifications and missed calls, shown as reminders. */
export const MSG_PREFIX = 'Msg:';
export const CALL_PREFIX = 'Call:';
const AUTO_PREFIXES = [TIMER_PREFIX, CAL_PREFIX, RAIN_PREFIX, FIND_PREFIX, NAV_PREFIX,
  MSG_PREFIX, CALL_PREFIX];

export function isAuto(a: Alarm): boolean {
  return a.type === REMINDER_TYPE_CUSTOM && (a.days & 0x7f) === 0 &&
    AUTO_PREFIXES.some(p => a.text.startsWith(p));
}

/** UTF-8 byte length - reminder text is limited in bytes, not characters. */
export function utf8Length(text: string): number {
  return utf8(text).length;
}

export function isTimer(a: Alarm): boolean {
  return a.type === REMINDER_TYPE_CUSTOM && (a.days & 0x7f) === 0 &&
    a.text.startsWith(TIMER_PREFIX);
}

/**
 * When a timer of `minutes` should ring. Reminders hold only hours and
 * minutes, so this is the nearest whole minute - but at least 30 seconds
 * away, so it cannot land on a minute that has already begun.
 *
 * (A first version insisted on a full minute of margin, which turned a
 * "1 min" timer started at 15:07:07 into one ringing at 15:09.)
 */
export function timerRingTime(minutes: number, now: number = Date.now()): Date {
  const target = now + minutes * 60000;
  let rounded = Math.round(target / 60000) * 60000;
  if (rounded < now + 30000) rounded = Math.ceil((now + 30000) / 60000) * 60000;
  return new Date(rounded);
}

export function timerLabel(minutes: number): string {
  return `${TIMER_PREFIX} ${minutes} min`;
}

/** mm:ss (or h:mm:ss) until `when`. */
export function countdown(when: Date, now: number = Date.now()): string {
  const left = Math.max(0, Math.round((when.getTime() - now) / 1000));
  const h = Math.floor(left / 3600);
  const m = Math.floor((left % 3600) / 60);
  const sec = String(left % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

// -------------------------------------------------------------- weather

export interface WeatherDay {
  current: number;
  min: number;
  max: number;
  /** Yahoo Weather condition code (32 sunny, 26 cloudy, 12 rain, ...). */
  code: number;
}

/**
 * WeatherPush (0x77): per day [unit][current][min][max][condition], then the
 * place name. unit 0 = Celsius, 1 = Fahrenheit; temperatures are signed bytes.
 */
export function weatherPush(days: WeatherDay[], place: string, fahrenheit: boolean): Uint8Array {
  const temp = (t: number) => Math.max(-128, Math.min(127, Math.round(t))) & 0xff;
  const content: number[] = [];
  for (const d of days.slice(0, 5)) {
    content.push(fahrenheit ? 1 : 0, temp(d.current), temp(d.min), temp(d.max), d.code & 0xff);
  }
  // Cut on a character boundary so the name never ends in half a UTF-8 char.
  let name = place;
  while (utf8(name).length > 90) name = name.slice(0, -1);
  content.push(...utf8(name));
  return frame(CLS.weather, ACTION_SET, content);
}

/**
 * WeatherPushEx (0x78): today's extra details as type-length-value entries,
 * per the original app's sendWeatherEx (which it never actually calls).
 * This watch answers it "not supported" (tested 30 Nov 2026); kept for reference.
 * 3 condition, 4 current, 5 humidity %, 6 wind speed, 8 low, 10 feels like
 * (1 byte each), 7 wind direction x100 (2 bytes), 2 place name.
 */
export function weatherPushEx(w: {code: number; current: number; humidity: number;
  windKmh: number; windDeg: number; low: number; feelsLike: number; place: string}): Uint8Array {
  const b = (n: number) => Math.max(-128, Math.min(255, Math.round(n))) & 0xff;
  const dir = Math.round(w.windDeg * 100) & 0xffff;
  let name = w.place;
  while (utf8(name).length > 60) name = name.slice(0, -1);
  const place = utf8(name);
  return frame(CLS.weatherEx, ACTION_SET, [
    3, 1, b(w.code), 4, 1, b(w.current), 5, 1, b(w.humidity), 6, 1, b(w.windKmh),
    8, 1, b(w.low), 10, 1, b(w.feelsLike), 7, 2, dir & 0xff, dir >> 8,
    ...(place.length ? [2, place.length, ...place] : []),
  ]);
}

// ------------------------------------------------------------- calendar

export interface CalendarEvent {
  title: string;
  location: string;
  /** Local start time. */
  start: Date;
  /** Minutes before the start to remind, or -1 for none. */
  reminder: number;
  /** All-day event (shown without a time; sent at midnight). */
  allDay?: boolean;
}

/** How the watch knows where a batch of events starts and ends. */
export const CAL_FLAG = {only: 0, first: 1, middle: 2, last: 3, none: 4} as const;

/** At most this many events, as the original app sent. */
export const CALENDAR_MAX = 16;

const le32 = (n: number) => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff];

function clipUtf8(text: string, max: number): number[] {
  let t = text;
  while (utf8(t).length > max) t = t.slice(0, -1);
  return utf8(t);
}

/**
 * CalendarMonthView (0x98): eight 32-bit day masks (bit d-1 = day d) - this
 * month, last month, then the next six months.
 */
export function calendarMonthView(events: CalendarEvent[], now: Date = new Date()): Uint8Array {
  const masks = new Array(8).fill(0); // [0] this month, [1..6] ahead, [7] last
  for (const e of events) {
    const diff = (e.start.getFullYear() - now.getFullYear()) * 12 +
      e.start.getMonth() - now.getMonth();
    const bit = 2 ** (e.start.getDate() - 1);
    if (diff >= 0 && diff <= 6) masks[diff] += (Math.floor(masks[diff] / bit) % 2) ? 0 : bit;
    else if (diff === -1) masks[7] += (Math.floor(masks[7] / bit) % 2) ? 0 : bit;
  }
  const order = [masks[0], masks[7], ...masks.slice(1, 7)];
  return frame(CLS.calendarMonth, ACTION_SET, order.flatMap(le32));
}

/**
 * CalendarDayView (0x99), one event:
 * [flag][year u16][month][day][hour][min][sec][placeLen][titleLen][place]
 * [title][reminder minutes u32, only if there is one].
 */
export function calendarDayView(e: CalendarEvent | null, flag: number): Uint8Array {
  if (!e) return frame(CLS.calendarDay, ACTION_SET, [CAL_FLAG.none, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const place = clipUtf8(e.location, 90);
  const title = clipUtf8(e.title || '(no title)', 128);
  const d = e.start;
  return frame(CLS.calendarDay, ACTION_SET, [
    flag, d.getFullYear() & 0xff, d.getFullYear() >> 8, d.getMonth() + 1, d.getDate(),
    d.getHours(), d.getMinutes(), d.getSeconds(), place.length, title.length,
    ...place, ...title, ...(e.reminder >= 0 ? le32(e.reminder) : []),
  ]);
}

/** Everything to send for a set of events: the month view, then each event. */
export function calendarFrames(events: CalendarEvent[], now: Date = new Date()): Uint8Array[] {
  const list = events.slice(0, CALENDAR_MAX);
  const frames = [calendarMonthView(list, now)];
  if (!list.length) frames.push(calendarDayView(null, CAL_FLAG.none));
  list.forEach((e, i) => frames.push(calendarDayView(e,
    list.length === 1 ? CAL_FLAG.only
      : i === 0 ? CAL_FLAG.first
        : i === list.length - 1 ? CAL_FLAG.last : CAL_FLAG.middle)));
  return frames;
}

// ---------------------------------------------------------------- sleep

/**
 * One sleep record. The type says what the stretch *ending* at this time was:
 * 0 deep, 1 light, 2-4 awake; 16 marks falling asleep, 17 (or 18) waking up.
 * Parsed as the original app's ModeConvertUtil does.
 */
export interface SleepRecord {
  index: number;
  timestamp: number;
  type: number;
}

export const SLEEP_BEGIN = 16;
export const SLEEP_END = 17;

export function parseSleepRecord(c: Uint8Array): SleepRecord | null {
  if (c.length < 7) return null;
  let type = c[6];
  if (type === 18) type = SLEEP_END;
  if (type === 2 || type === 3 || type === 4) type = 3;
  return {index: u16(c, 0), timestamp: u32(c, 2), type};
}

export interface SleepNight {
  start: Date;
  end: Date;
  deepMin: number;
  lightMin: number;
  awakeMin: number;
  totalMin: number;
}

/** A sleep record's time - same encoding as every other record. */
export function sleepTime(timestamp: number): Date {
  return recordDate(timestamp);
}

/** Shorter stretches than this are not shown as a night. */
export const MIN_NIGHT_MIN = 15;

/** Group records into nights: begin, stages, end. Gaps are bridged like the original app. */
export function sleepNights(records: SleepRecord[]): SleepNight[] {
  const sorted = [...records].sort((a, b) => a.timestamp - b.timestamp);
  const nights: SleepNight[] = [];
  let cur: SleepNight | null = null;
  let last = 0;
  let lastType = -1;
  const close = (t: number) => {
    if (!cur) return;
    cur.end = sleepTime(t);
    cur.totalMin = cur.deepMin + cur.lightMin + cur.awakeMin;
    // A stray stage record after waking can open a "night" of a few minutes.
    if (cur.totalMin >= MIN_NIGHT_MIN) nights.push(cur);
    cur = null;
  };
  for (const r of sorted) {
    if (r.type === SLEEP_BEGIN) {
      close(last);
      cur = {start: sleepTime(r.timestamp), end: sleepTime(r.timestamp),
        deepMin: 0, lightMin: 0, awakeMin: 0, totalMin: 0};
    } else if (r.type === SLEEP_END) {
      // The stretch before waking counts as whatever stage came last.
      if (cur && last && lastType >= 0 && lastType !== SLEEP_BEGIN) {
        const mins = Math.max(0, Math.round((r.timestamp - last) / 60));
        const night = cur as SleepNight;
        if (lastType === 0) night.deepMin += mins;
        else if (lastType === 1) night.lightMin += mins;
        else night.awakeMin += mins;
      }
      close(r.timestamp);
    } else {
      if (!cur) {
        cur = {start: sleepTime(last || r.timestamp), end: sleepTime(r.timestamp),
          deepMin: 0, lightMin: 0, awakeMin: 0, totalMin: 0};
      }
      const mins = last ? Math.max(0, Math.round((r.timestamp - last) / 60)) : 0;
      const night = cur as SleepNight;
      if (r.type === 0) night.deepMin += mins;
      else if (r.type === 1) night.lightMin += mins;
      else night.awakeMin += mins;
    }
    last = r.timestamp;
    lastType = r.type;
  }
  close(last);
  return nights;
}

/** SwitchSetting bits in the first byte. */
export const SWITCH = {
  sleep: 2, autoSleep: 3, lowPower: 11, raiseWake: 14, goalAchieved: 15,
  slidingVibration: 20, clickVibration: 22, doubleClickBack: 23, alwaysOn: 24,
} as const;

export function setSwitch(type: number, on: boolean): Uint8Array {
  return frame(CLS.switches, ACTION_SET, [1, type, on ? 1 : 0]);
}

export function switchOn(content: Uint8Array, type: number): boolean {
  return content.length > 0 && (content[Math.floor(type / 8)] & (1 << (type % 8))) !== 0;
}

// ---------------------------------------------------------------- today

/**
 * DeviceDisplayData (0x57): u32 steps, calories (thousandths of a kcal),
 * distance (m), sleep (min), active time (min). Verified: 205 steps on the
 * watch read `cd 00 00 00 88 3c 00 00 93 00 00 00 00 00 00 00 03 00 00 00`.
 */
export interface Today {
  steps: number;
  caloriesKcal: number;
  distanceM: number;
  sleepMin: number;
  activeMin: number;
}

export function parseToday(c: Uint8Array): Today | null {
  if (c.length < 12) return null;
  const at = (o: number) => (o + 4 <= c.length ? u32(c, o) : 0);
  return {
    steps: at(0), caloriesKcal: at(4) / 1000, distanceM: at(8),
    sleepMin: at(12), activeMin: at(16),
  };
}
