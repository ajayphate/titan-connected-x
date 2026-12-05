/**
 * Titan Watch - a replacement for the discontinued Titan ConnectedX app.
 *
 * Talks to the watch directly over BLE. No account, no login, no server, which
 * is precisely why it still works when the original does not.
 */
import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  ActivityIndicator,
  AppState,
  Alert,
  Image,
  NativeModules,
  PermissionsAndroid,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  useColorScheme,
} from 'react-native';

import * as P from './src/protocol';
import {Status, Watch} from './src/watch';
import {
  PhoneNotification,
  bridgeAvailable,
  isCall,
  isNotificationAccessGranted,
  isSms,
  onPhoneNotification,
  openNotificationAccessSettings,
  shouldForward,
  openCamera,
  takePhoto,
  onNavigation,
  replyToNotification,
  answerCall,
  navMetres,
  navSpeed,
  navLine,
  NavUpdate,
  noticeKind,
  shortApp,
  onCall,
} from './src/notifications';
import {importArchive, mergeSport} from './src/archive';
import {
  isFindPhoneRinging,
  onFindPhoneState,
  startFindPhone,
  stopFindPhone,
} from './src/findphone';
import {SafeAreaProvider, SafeAreaView} from 'react-native-safe-area-context';
import {
  NowPlaying,
  musicCommand,
  nowPlaying,
  onMusicChanged,
  onHeartbeat,
  togglePlayPause,
  trackLine,
} from './src/music';
import * as W from './src/weather';
import * as H from './src/history';
import * as I from './src/insights';
import * as X from './src/extras';
import {CUSTOM_FACES, FACE_ORDER, faceImage, faceLabel, sameFace} from './src/faces';
import {calendarKey, calendarPermission, upcomingEvents} from './src/calendar';
import {
  PhotoFaceResult,
  onUploadProgress,
  pickPhotoFace,
  photoFaceAvailable,
  uploadFace,
} from './src/photoface';

type Theme = ReturnType<typeof makeTheme>;

function makeTheme(dark: boolean) {
  return {
    dark,
    bg: dark ? '#07090d' : '#f3f5f9',
    card: dark ? '#12161d' : '#ffffff',
    cardAlt: dark ? '#1a1f29' : '#eef1f6',
    text: dark ? '#f2f4f7' : '#0e1116',
    dim: dark ? '#8b94a3' : '#6b7280',
    line: dark ? '#232a35' : '#e4e8ef',
    accent: '#3b82f6',
    good: '#22c55e',
    warn: '#f59e0b',
    // One colour per metric, as fitness apps do.
    steps: '#22d3a0',
    calories: '#ff6b3d',
    active: '#4cc3ff',
    heart: '#ff4d6d',
    sleep: '#8b7cff',
    weather: '#ffb020',
  };
}

/**
 * The app runs edge-to-edge (`edgeToEdgeEnabled=true`), so without this the
 * content scrolls up underneath the status bar's clock and icons, and the
 * last card can sit under the gesture bar. React Native's own SafeAreaView
 * is iOS-only; this one reads the real insets on Android too.
 */
export default function App() {
  return (
    <SafeAreaProvider>
      <AppScreen />
    </SafeAreaProvider>
  );
}

function AppScreen() {
  const system = useColorScheme();
  /** 'dark' by default - fitness apps read best on black - or 'light' / 'system'. */
  const [appearance, setAppearance] = useState<'dark' | 'light' | 'system'>('dark');
  useEffect(() => {
    void W.loadPref('appearance').then(v => {
      if (v === 'light' || v === 'system' || v === 'dark') setAppearance(v);
    });
  }, []);
  const theme = useMemo(
    () => makeTheme(appearance === 'system' ? system === 'dark' : appearance === 'dark'),
    [appearance, system]);
  const s = useMemo(() => makeStyles(theme), [theme]);

  const [status, setStatus] = useState<Status>('idle');
  /** Which bottom tab is showing. */
  const [tab, setTab] = useState<Tab>('today');
  /** Whether the add-alarm form is open on the Watch tab. */
  const [showAddAlarm, setShowAddAlarm] = useState(false);
  /** Whether the activity log is unfolded on the More tab. */
  const [showLog, setShowLog] = useState(false);
  /** Trends period on the Health tab. */
  const [trendDays, setTrendDays] = useState<'7' | '30'>('7');
  const [log, setLog] = useState<string[]>([]);
  const [watchTime, setWatchTime] = useState<Date | null>(null);
  const [watchTimeAt, setWatchTimeAt] = useState<number>(0);
  /** Latest clock reading, for code that awaits rather than renders. */
  const lastClock = useRef<{watch: number; at: number} | null>(null);
  const [battery, setBattery] = useState<number | null>(null);
  const [model, setModel] = useState<string | null>(null);
  const [serial, setSerial] = useState<string | null>(null);
  const [surface, setSurface] = useState<P.Surface | null>(null);
  const [pointer, setPointer] = useState<P.Pointer | null>(null);
  const [counts, setCounts] = useState<P.Counts | null>(null);
  const [sport, setSport] = useState<Map<number, P.SportRecord>>(new Map());
  // History recovered from a CSV export. Kept separate from `sport` so a
  // later pull from the watch cannot silently drop it.
  const [archived, setArchived] = useState<P.SportRecord[]>([]);
  /** Everything saved in the on-phone database (loaded at start). */
  const [stored, setStored] = useState<H.Stored>(H.EMPTY);
  const [dbBusy, setDbBusy] = useState<string | null>(null);
  const [heart, setHeart] = useState<Map<number, P.HeartRecord>>(new Map());
  const [pulling, setPulling] = useState(false);

  const [hourMark, setHourMark] = useState('');
  const [minuteMark, setMinuteMark] = useState('');

  const [notifAccess, setNotifAccess] = useState(false);
  const [forwarding, setForwarding] = useState(false);
  const [forwarded, setForwarded] = useState(0);
  const [shots, setShots] = useState(0);
  const [sleep, setSleep] = useState<P.SleepWindow | null>(null);
  /** Today's totals as the watch itself shows them (0x57). */
  const [today, setToday] = useState<P.Today | null>(null);
  const [todayAt, setTodayAt] = useState<number | null>(null);
  /** Sleep records pulled from the watch, keyed by index. */
  const [sleepRecords, setSleepRecords] = useState<Map<number, P.SleepRecord>>(new Map());
  /** Whether the watch's automatic sleep detection is on (switch bit 3). */
  const [autoSleepOn, setAutoSleepOn] = useState<boolean | null>(null);
  /** The switch bitmask as last read, for the display switches. */
  const [switchBytes, setSwitchBytes] = useState<Uint8Array | null>(null);
  /** Seconds the screen stays on. */
  const [screenTime, setScreenTimeState] = useState<number | null>(null);
  /** System settings as last read from the watch. */
  const [sys, setSys] = useState<{language?: number; wrist?: number; unit?: number; snooze?: number;
    shocks?: number[]}>({});
  const [shockEvent, setShockEvent] = useState(2);
  /** Whether the app may answer / end calls (for the watch's call buttons). */
  const [callPerm, setCallPerm] = useState(false);
  /** Whether Android leaves the app out of battery optimisation (re-read on return). */
  const [batteryFree, setBatteryFree] = useState(false);
  useEffect(() => {
    void X.isBatteryUnrestricted().then(setBatteryFree);
    const sub = AppState.addEventListener('change', st => {
      if (st === 'active') void X.isBatteryUnrestricted().then(setBatteryFree);
    });
    return () => sub.remove();
  }, []);
  useEffect(() => {
    void PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.ANSWER_PHONE_CALLS).then(setCallPerm);
  }, []);
  const sleepNights = useMemo(
    () => P.sleepNights(H.mergeByTime(stored.sleep, sleepRecords.values(),
      r => `${r.timestamp}:${r.type}`)), [sleepRecords, stored.sleep]);
  const [hrAlarm, setHrAlarm] = useState<P.HrAlarm | null>(null);
  /** As last read from the watch. */
  const [watchProfile, setWatchProfile] = useState<P.Profile | null>(null);
  const [watchGoals, setWatchGoals] = useState<P.WatchGoals | null>(null);
  const [moveAlert, setMoveAlert] = useState<P.Inactivity | null>(null);
  const [quiet, setQuiet] = useState<P.QuietHours | null>(null);
  /** Lets the frame handler (declared earlier) report that the profile read was answered. */
  const profileAnswered = useRef<(() => void) | null>(null);
  /** Minutes between automatic heart-rate measurements; 0 = off. */
  const [hrInterval, setHrInterval] = useState<number | null>(null);
  const [alarmLow, setAlarmLow] = useState('');
  const [alarmHigh, setAlarmHigh] = useState('');
  /** Whether the phone is currently ringing for the watch. */
  const [ringing, setRinging] = useState(false);
  useEffect(() => {
    void isFindPhoneRinging().then(setRinging);
    return onFindPhoneState(setRinging);
  }, []);

  /** Alarms on the watch, as last read. */
  const [alarms, setAlarms] = useState<P.Alarm[]>([]);
  const [alarmCount, setAlarmCount] = useState<number | null>(null);
  const [newHour, setNewHour] = useState('7');
  const [newMinute, setNewMinute] = useState('00');
  const [newDays, setNewDays] = useState(0);
  const [newType, setNewType] = useState(P.ALARM_TYPE_WAKE);
  const [timerMinutes, setTimerMinutes] = useState('5');
  /** Ticks once a second while a timer is counting down. */
  const [clockNow, setClockNow] = useState(Date.now());
  /** Timers already asked to be removed, so a removal is sent once. */
  const clearedTimers = useRef(new Set<string>());
  const [newText, setNewText] = useState('');
  /** The watch's alarm-clock vibration pattern, as last read. */
  const [alarmVibration, setAlarmVibrationState] = useState<number | null>(null);

  /** Weather: the city typed once, the unit, and the last forecast sent. */
  const [city, setCity] = useState('');
  const [fahrenheit, setFahrenheit] = useState(false);
  const [forecast, setForecast] = useState<W.Forecast | null>(null);
  const [weatherBusy, setWeatherBusy] = useState(false);
  const [weatherError, setWeatherError] = useState<string | null>(null);
  /** The place the city resolved to, so it is looked up only once. */
  const placeCache = useRef<{city: string; place: W.Place} | null>(null);
  const prefsLoaded = useRef(false);
  useEffect(() => {
    void (async () => {
      const c = await W.loadPref('weatherCity');
      const u = await W.loadPref('weatherUnit');
      if (c) setCity(c);
      if (u === 'F') setFahrenheit(true);
      prefsLoaded.current = true;
    })();
  }, []);

  /** Calendar: what was last sent, and whether the app may read it. */
  const [calAccess, setCalAccess] = useState(false);
  const [calEvents, setCalEvents] = useState<P.CalendarEvent[] | null>(null);
  const [calSentAt, setCalSentAt] = useState<number | null>(null);
  const [calBusy, setCalBusy] = useState(false);
  const lastCalendar = useRef<string | null>(null);
  useEffect(() => {
    void calendarPermission(false).then(setCalAccess);
  }, []);

  /** Screen brightness as the watch reports it. */
  const [brightness, setBrightnessLevel] = useState<number | null>(null);

  const addLog = useCallback((message: string) => {
    const t = new Date();
    const line = `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')} ${message}`;
    // Mirrored to logcat (tag ReactNativeJS), so background runs can be checked.
    NativeModules.WatchBridge?.log?.(line);
    setLog(prev => [...prev.slice(-200), line]);
  }, []);

  // The last notification frame sent, so a rejected push can be retried once.
  const pendingPush = useRef<Uint8Array | null>(null);
  const retried = useRef(false);

  const sendPush = useCallback((frame: Uint8Array) => {
    pendingPush.current = frame;
    retried.current = false;
    watchRef.current?.send(frame);
  }, []);

  const watchRef = useRef<Watch | null>(null);
  if (!watchRef.current) {
    watchRef.current = new Watch({
      onStatus: setStatus,
      onLog: addLog,
      onFrame: f => handleFrame(f),
    });
  }
  const watch = watchRef.current;

  /** What the phone is playing, as last read. */
  const [music, setMusic] = useState<NowPlaying | null>(null);
  /** What the watch was last told, so it is only re-sent on a change. */
  const lastSentMusic = useRef('');

  /**
   * Tell the watch what is playing - only when it changed, unless forced
   * (the watch asked). Replies go on the bulk channel, as the original did.
   */
  /** When true, the watch's camera button plays / pauses music instead of shooting. */
  const shutterMusic = useRef(false);

  /** Google Maps turn directions currently on the watch's music screen. */
  const [nav, setNav] = useState<(NavUpdate & {at: number}) | null>(null);
  const navShowing = useRef(false);

  const reportMusic = useCallback(async (n: NowPlaying | null, force = false) => {
    if (!n) return;
    setMusic(n);
    // Directions own the music screen while navigating.
    if (navShowing.current) return;
    const line = trackLine(n);
    const key = `${n.playing}|${line}`;
    if (!force && key === lastSentMusic.current) return;
    lastSentMusic.current = key;
    if (!watch.isReady()) return;
    await watch.reply(line || n.playing
      ? P.musicNowPlaying(n.playing, line || 'Playing')
      : P.musicStopped());
  }, [watch]);

  // Keep the app card and the watch in step with the phone's player. Android
  // reports every change, also in the background (JS timers are paused
  // there); the 4-second check is only a fallback while the app is open.
  useEffect(() => {
    const tick = () => void nowPlaying().then(n => reportMusic(n));
    tick();
    // `repeat` = the periodic re-send while playing: force it to the watch.
    const off = onMusicChanged(n => void reportMusic(n, !!n.repeat));
    const id = setInterval(tick, 4000);
    return () => {
      off();
      clearInterval(id);
    };
  }, [reportMusic]);


  /** Photo-face previews by the watch's custom face number (8-11 = C1-C4). */
  const [customPreviews, setCustomPreviews] = useState<Record<number, string>>({});
  /** A photo face just sent: its preview goes to whichever custom slot the watch then shows. */
  const pendingCustom = useRef<string | null>(null);

  const handleFrame = useCallback((f: P.Frame) => {
    if (f.action === P.ACTION_REPLY_STATUS) {
      const acked = f.content[0];
      const failed = f.content[1] === 1;
      addLog(`ack 0x${acked?.toString(16)}: ${P.statusText(f.content)}`);

      // The watch rejects every second notification push, deterministically:
      // the same payload alternates FAILED/SUCCESS regardless of spacing,
      // content or reconnecting. Nothing in the decompiled app explains it,
      // but because the alternation is exact, one retry always lands.
      const isPush = Object.values(P.PUSH).includes(acked as never);
      if (failed && isPush && pendingPush.current && !retried.current) {
        retried.current = true;
        watch.send(pendingPush.current);
        addLog('push rejected; retrying once');
      }
      return;
    }
    switch (f.cls) {
      case P.CLS.dateTime: {
        const t = P.parseTime(f.content);
        if (t) {
          lastClock.current = {watch: t.getTime(), at: Date.now()};
          setWatchTime(t);
          // Record when the reading was taken. Drift must be measured against
          // that moment, not against "now" - otherwise it simply grows as
          // time passes and looks like the watch is losing time.
          setWatchTimeAt(Date.now());
        }
        break;
      }
      case P.CLS.battery:
        setBattery(f.content[0] ?? null);
        break;
      case P.CLS.version:
        setModel(decodeAscii(f.content.slice(1)));
        break;
      case P.CLS.watchId:
        setSerial(decodeAscii(f.content));
        break;
      case P.CLS.surface: {
        const sf = P.parseSurface(f.content);
        setSurface(sf);
        const path = pendingCustom.current;
        if (path && sf && CUSTOM_FACES.includes(sf.backgroundStyle)) {
          pendingCustom.current = null;
          // The watch keeps custom faces as a stack (user-checked): the new one
          // goes into C4 (11) and the older ones move down - C4 -> C3 -> C2 ->
          // C1 - the oldest dropping off.
          setCustomPreviews(m => {
            const next: Record<number, string> = {11: path};
            if (m[11]) next[10] = m[11];
            if (m[10]) next[9] = m[10];
            if (m[9]) next[8] = m[9];
            W.savePref('customFaces2', JSON.stringify(next));
            return next;
          });
          addLog('Photo face added as C4; older ones moved down one');
        }
        break;
      }
      case P.CLS.pointer:
        setPointer(P.parsePointer(f.content));
        break;
      case P.CLS.counts: {
        const c = P.parseCounts(f.content);
        if (!c) break; // a stray reply, not counts
        setCounts(c);
        // Sleep records are only sent when there are some to send. A count in
        // the thousands is not real (a few nights are a few hundred records) -
        // seen as 6561 right after the watch was reset - so it is not pulled.
        if (c && c.sleep > 0 && c.sleep <= 3000) watch.send(P.get(P.CLS.sleep));
        else if (c && c.sleep > 3000) addLog(`Watch reports ${c.sleep} sleep records - not believable, not pulled`);
        break;
      }
      case P.CLS.camera:
        if (shutterMusic.current) {
          // The watch's own music buttons send nothing, but this one does.
          togglePlayPause();
          setTimeout(() => void nowPlaying().then(n => reportMusic(n, true)), 700);
          setTimeout(() => void watch.reply(P.takePhotoResponse()), 1000);
          addLog('Watch camera button: play / pause');
          break;
        }
        // Watch-initiated: it presses, the phone shoots. Nothing to reply.
        addLog('Watch pressed the shutter');
        takePhoto().then(result => {
          if (result.startsWith('saved:')) {
            setShots(n => n + 1);
            // Tell the watch the photo was taken, as the original app does -
            // a second after the save, on the bulk channel.
            setTimeout(() => {
              void watch.reply(P.takePhotoResponse());
              addLog('told the watch the photo was taken');
            }, 1000);
          }
          addLog(
            result.startsWith('saved:')
              ? `photo saved (${result.slice(6)})`
              : result === 'no-permission'
                ? 'camera permission not granted'
                : `camera: ${result}`,
          );
        });
        break;
      case P.CLS.callAnswer:
        if (f.content.length >= 1) {
          const accept = f.content[0] === 0;
          void answerCall(accept).then(r =>
            addLog(`Watch ${accept ? 'answered' : 'rejected'} the call: ${r}`));
        }
        break;
      case P.CLS.smsReply:
      case P.CLS.socialReply: {
        const r = P.parseReply(f.content);
        const text = P.QUICK_REPLIES[r.index - 1] ?? '';
        addLog(`Watch quick reply #${r.index} (${P.hex(f.content)})`);
        if (!text) {
          void watch.reply(P.replyStatus(f.cls, false));
          break;
        }
        void replyToNotification(r.id, r.name, text).then(res => {
          addLog(`Reply "${text}" -> ${r.name || `notice ${r.id}`}: ${res}`);
          void watch.reply(P.replyStatus(f.cls, res === 'sent'));
        });
        break;
      }
      case P.CLS.findPhone:
        // Watch-initiated, like the camera button: 0 starts, 1 stops.
        if (f.action === P.ACTION_SET && f.content.length >= 1) {
          if (f.content[0] === 0) {
            addLog('Watch is looking for the phone - ringing');
            startFindPhone();
          } else if (f.content[0] === 1) {
            addLog('Watch stopped the search');
            stopFindPhone();
          }
        }
        break;
      case P.CLS.music:
        // Watch-initiated. Action 0x70 asks what is playing; 0x71 is a
        // button: 0 play, 1 pause, 2 previous, 3 next, 4 volume %, 5/6 +/-.
        if (f.action === P.ACTION_GET) {
          addLog('Watch asked what is playing');
          void nowPlaying().then(n => reportMusic(n, true));
        } else if (f.action === P.ACTION_SET && f.content.length >= 1) {
          const code = f.content[0];
          const value = f.content.length >= 2 ? f.content[1] : 0;
          void musicCommand(code, value).then(n => {
            addLog(`Watch music: ${n?.did ?? `code ${code}`}`);
            if (!n) return;
            if (code >= 4) {
              void watch.reply(P.musicVolume(n.volume));
            }
            void reportMusic(n, true);
          });
        } else {
          addLog(`music frame: action 0x${f.action.toString(16)} ${P.hex(f.content)}`);
        }
        break;
      case P.CLS.faceSet: {
        const slot = P.parseFaceSlot(f.content);
        if (slot) {
          faceSlot.current = slot;
          addLog(
            `Face slot ${slot.slot} at 0x${slot.address.toString(16)}`,
          );
        }
        break;
      }
      case P.CLS.profile:
        if (f.action === P.ACTION_REPLY_DATA) {
          const pr = P.parseProfile(f.content);
          if (pr) setWatchProfile(pr);
          else addLog(`Ignored a profile reply that is not one: ${P.hex(f.content)}`);
          profileAnswered.current?.();
        }
        break;
      case P.CLS.goals:
        if (f.action === P.ACTION_REPLY_DATA) {
          const g = P.parseGoals(f.content);
          if (g) setWatchGoals(g);
          else addLog(`Ignored a goals reply that is not one: ${P.hex(f.content)}`);
        }
        break;
      case P.CLS.inactivity:
        if (f.action === P.ACTION_REPLY_DATA) setMoveAlert(P.parseInactivity(f.content));
        break;
      case P.CLS.quietHours:
        if (f.action === P.ACTION_REPLY_DATA) setQuiet(P.parseQuietHours(f.content));
        break;
      case P.CLS.autoSleep:
        setSleep(P.parseSleep(f.content));
        break;
      case P.CLS.today:
        if (f.action === P.ACTION_REPLY_DATA) {
          const t = P.parseToday(f.content);
          if (t) {
            setToday(t);
            setTodayAt(Date.now());
          }
        }
        break;
      case P.CLS.sleep:
        if (f.action === P.ACTION_REPLY_DATA) {
          const r = P.parseSleepRecord(f.content);
          if (r) setSleepRecords(prev => new Map(prev).set(r.index, r));
        }
        break;
      case P.CLS.switches:
        if (f.action === P.ACTION_REPLY_DATA) {
          setAutoSleepOn(P.switchOn(f.content, P.SWITCH.autoSleep));
          setSwitchBytes(f.content);
        }
        break;
      case P.CLS.screenTime:
        if (f.action === P.ACTION_REPLY_DATA) setScreenTimeState(P.parseScreenTime(f.content));
        break;
      case P.CLS.language:
        if (f.action === P.ACTION_REPLY_DATA && f.content.length) setSys(x => ({...x, language: f.content[0]}));
        break;
      case P.CLS.wrist:
        if (f.action === P.ACTION_REPLY_DATA && f.content.length) setSys(x => ({...x, wrist: f.content[0]}));
        break;
      case P.CLS.unit:
        if (f.action === P.ACTION_REPLY_DATA && f.content.length) setSys(x => ({...x, unit: f.content[0]}));
        break;
      case P.CLS.snooze:
        if (f.action === P.ACTION_REPLY_DATA && f.content.length) setSys(x => ({...x, snooze: f.content[0]}));
        break;
      case P.CLS.vibration:
        if (f.action === P.ACTION_REPLY_DATA) {
          if (f.content.length >= 10) setSys(x => ({...x, shocks: Array.from(f.content)}));
          const v = P.parseAlarmVibration(f.content);
          setAlarmVibrationState(v);
          // Found unset on this watch (255), which left alarms silent. Fix
          // it once rather than make the user discover why.
          if (v === P.VIBRATION_UNSET) {
            addLog('Alarm vibration was never set on the watch - setting it to long');
            watch.send(P.setAlarmVibration(P.VIBRATION.long));
            watch.send(P.get(P.CLS.vibration));
          }
        }
        break;
      case P.CLS.alarmCount:
        if (f.action === P.ACTION_REPLY_DATA && f.content.length >= 1) {
          setAlarmCount(f.content[0]);
          if (f.content[0] === 0) setAlarms([]);
        }
        break;
      case P.CLS.alarms:
        if (f.action === P.ACTION_REPLY_DATA) {
          const a = P.parseAlarm(f.content);
          if (a) {
            // One reply per alarm, numbered from 1; a #1 starts a fresh list.
            setAlarms(prev =>
              [...(a.index === 1 ? [] : prev.filter(x => x.index !== a.index)), a]
                .sort((x, y) => x.index - y.index));
          }
        }
        break;
      case P.CLS.calendarMonth:
      case P.CLS.calendarDay:
        if (f.action === P.ACTION_REPLY_STATUS && f.content[0] !== 0) {
          addLog(`Calendar refused (class 0x${f.cls.toString(16)}: ${P.hex(f.content)})`);
        }
        break;
      case P.CLS.weather:
        if (f.action === P.ACTION_REPLY_STATUS) {
          addLog(f.content[0] === 0 ? 'Weather applied on the watch'
            : `Weather refused (${P.hex(f.content)})`);
        }
        break;
      case P.CLS.brightness:
        if (f.action === P.ACTION_REPLY_DATA && f.content.length >= 1) {
          setBrightnessLevel(f.content[0]);
        }
        break;
      case P.CLS.hrAlarm:
        if (f.action === P.ACTION_REPLY_DATA) {
          const a = P.parseHrAlarm(f.content);
          setHrAlarm(a);
          if (a) {
            setAlarmLow(String(a.low));
            setAlarmHigh(String(a.high));
          }
        }
        break;
      case P.CLS.sport: {
        const r = P.parseSport(f.content);
        if (r) setSport(prev => new Map(prev).set(r.index, r));
        break;
      }
      case P.CLS.hrFrequency:
        if (f.action === P.ACTION_REPLY_DATA && f.content.length >= 1) {
          setHrInterval(f.content[0]);
        }
        break;
      case P.CLS.heartRate: {
        const records = P.parseHeart(f.content);
        if (records.length) {
          setSport(prev => prev); // no-op, keeps ordering clear
          setHeart(prev => {
            const next = new Map(prev);
            records.forEach(r => next.set(r.index, r));
            return next;
          });
        }
        break;
      }
      default:
        // Anything the watch says that this app does not understand yet.
        // Without this, a button that sends an unexpected code just looks
        // like a button that sends nothing.
        addLog(
          `watch sent class 0x${f.cls.toString(16)} ` +
            `action 0x${f.action.toString(16)}: ${P.hex(f.content)}`,
        );
    }
  }, [addLog]);

  useEffect(() => () => watch.destroy(), [watch]);

  const ready = status === 'ready';

  /** Re-read the alarm list after a change. */
  const readAlarms = useCallback(() => {
    watch.send(P.get(P.CLS.alarmCount));
    watch.send(P.get(P.CLS.alarms));
    watch.send(P.get(P.CLS.vibration));
  }, [watch]);

  const timers = useMemo(() => alarms.filter(P.isTimer), [alarms]);
  /** Timers plus the app's other one-off reminders (calendar, rain, find). */
  const autoReminders = useMemo(() => alarms.filter(P.isAuto), [alarms]);

  // A live countdown, only while a timer or other one-off reminder exists.
  useEffect(() => {
    if (!autoReminders.length) return;
    const id = setInterval(() => setClockNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [autoReminders.length]);

  // Remove a timer's reminder from the watch once it has rung, so finished
  // timers do not pile up in the watch's reminder list.
  useEffect(() => {
    if (!ready) return;
    for (const t of autoReminders) {
      const ring = new Date(t.year, t.month - 1, t.day, t.hour, t.minute);
      const key = `${t.text}@${ring.getTime()}`;
      if (ring.getTime() + 60000 < clockNow && !clearedTimers.current.has(key)) {
        clearedTimers.current.add(key);
        watch.send(P.deleteAlarm(t));
        addLog(`${t.text} finished - removed from the watch`);
        readAlarms();
      }
    }
  }, [addLog, clockNow, readAlarms, ready, autoReminders, watch]);

  const startTimer = useCallback((minutes: number) => {
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
      addLog('Timer must be 1 to 1440 minutes');
      return;
    }
    const ring = P.timerRingTime(minutes);
    const vib = alarmVibration != null && alarmVibration !== P.VIBRATION_UNSET
      ? alarmVibration : P.VIBRATION.long;
    const a = P.newAlarm(ring.getHours(), ring.getMinutes(), 0, vib,
      P.REMINDER_TYPE_CUSTOM, P.timerLabel(minutes));
    watch.send(P.addAlarm(a));
    addLog(`${P.timerLabel(minutes)} - rings ${pad(ring.getHours())}:` +
      `${pad(ring.getMinutes())}`);
    setClockNow(Date.now());
    readAlarms();
  }, [addLog, alarmVibration, readAlarms, watch]);

  const doAddAlarm = useCallback(() => {
    const hour = Number(newHour);
    const minute = Number(newMinute);
    if (!Number.isInteger(hour) || hour < 0 || hour > 23 ||
        !Number.isInteger(minute) || minute < 0 || minute > 59) {
      addLog('Alarm time must be hour 0-23 and minute 0-59');
      return;
    }
    const vib = alarmVibration != null && alarmVibration !== P.VIBRATION_UNSET
      ? alarmVibration : P.VIBRATION.long;
    if (newType === P.REMINDER_TYPE_CUSTOM && !newText.trim()) {
      addLog('A custom reminder needs some text');
      return;
    }
    const a = P.newAlarm(hour, minute, newDays, vib, newType, newText.trim());
    watch.send(P.addAlarm(a));
    addLog(`Adding ${P.reminderLabel(newType)} ${pad(hour)}:${pad(minute)} - ` +
      `${P.daysLabel(newDays)}, ` +
      `rings ${P.ringLabel(P.nextRing(a))}`);
    readAlarms();
  }, [addLog, alarmVibration, newDays, newHour, newMinute, newText, newType,
    readAlarms, watch]);

  const refresh = useCallback(() => {
    watch.send(P.get(P.CLS.version));
    watch.send(P.get(P.CLS.watchId));
    watch.send(P.get(P.CLS.dateTime));
    watch.send(P.get(P.CLS.battery));
    watch.send(P.get(P.CLS.surface));
    watch.send(P.get(P.CLS.pointer));
    watch.send(P.get(P.CLS.counts));
    watch.send(P.get(P.CLS.autoSleep));
    watch.send(P.get(P.CLS.hrAlarm));
    watch.send(P.get(P.CLS.brightness));
    watch.send(P.get(P.CLS.alarmCount));
    watch.send(P.get(P.CLS.alarms));
    watch.send(P.get(P.CLS.vibration));
    watch.send(P.get(P.CLS.switches));
    watch.send(P.get(P.CLS.today));
    watch.send(P.get(P.CLS.hrFrequency));
    watch.send(P.get(P.CLS.profile));
    watch.send(P.get(P.CLS.goals));
    watch.send(P.get(P.CLS.inactivity));
    watch.send(P.get(P.CLS.quietHours));
    watch.send(P.get(P.CLS.screenTime));
    watch.send(P.get(P.CLS.language));
    watch.send(P.get(P.CLS.wrist));
    watch.send(P.get(P.CLS.unit));
    watch.send(P.get(P.CLS.snooze));
    // Last: heart rate streams several frames, and a request sent while it is
    // still streaming got its later frames labelled with the new request's
    // class (a heart-rate frame once arrived as a "profile" reply).
    watch.send(P.get(P.CLS.heartRate));
  }, [watch]);

  // New heart-rate readings: re-read the records every 5 minutes.
  useEffect(() => {
    if (!ready) return;
    const id = setInterval(() => watch.send(P.get(P.CLS.heartRate)), 5 * 60000);
    return () => clearInterval(id);
  }, [ready, watch]);

  // Live step count: re-read today's totals every minute while connected.
  useEffect(() => {
    if (!ready) return;
    const id = setInterval(() => watch.send(P.get(P.CLS.today)), 60000);
    return () => clearInterval(id);
  }, [ready, watch]);

  /** Fetch the forecast for the saved city and send it to the watch. */
  const sendWeather = useCallback(async (reason: string, push = true) => {
    const name = city.trim();
    if (!name) {
      if (reason === 'manual') setWeatherError('Type your city first');
      return;
    }
    setWeatherBusy(true);
    setWeatherError(null);
    try {
      let place = placeCache.current?.city === name ? placeCache.current.place : null;
      if (!place) {
        place = await W.findPlace(name);
        if (!place) throw new Error(`No place called "${name}"`);
        placeCache.current = {city: name, place};
      }
      const f = await W.fetchForecast(place, fahrenheit);
      setForecast(f);
      if (push && watch.isReady()) {
        // The watch has no field for humidity / wind (0x78 is "not supported"),
        // so they ride along after the place name, which the watch shows.
        watch.send(P.weatherPush(
          f.days.map(d => ({...d, code: W.wmoToYahoo(d.wmo)})),
          `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date().getDay()]} ` +
            `${place.name} ${f.humidity}% ${f.windKmh}km/h`, fahrenheit));
        // WeatherPushEx (0x78, humidity / wind / feels-like) is answered
        // "not supported" by this watch (tested 30 Nov 2026), so it is not
        // sent; the app shows those details itself.
      }
      const t = f.days[0];
      addLog(`Weather (${reason}): ${place.name} ${t.current}°${fahrenheit ? 'F' : 'C'}, ` +
        `${W.wmoLabel(t.wmo)}${push && watch.isReady() ? ' - sent' : ''}`);
    } catch (e: any) {
      const msg = e?.message ?? String(e);
      setWeatherError(msg);
      addLog(`Weather failed: ${msg}`);
    } finally {
      setWeatherBusy(false);
    }
  }, [addLog, city, fahrenheit, watch]);

  // Keep the watch's weather fresh: on connect, then every 3 hours.
  const sendWeatherRef = useRef(sendWeather);
  sendWeatherRef.current = sendWeather;

  // Show the forecast as soon as the app opens, watch or no watch.
  const weatherLoaded = useRef(false);
  useEffect(() => {
    if (weatherLoaded.current || !city.trim()) return;
    weatherLoaded.current = true;
    void sendWeatherRef.current('on open', false);
  }, [city]);
  useEffect(() => {
    if (!ready) return;
    const first = setTimeout(() => {
      void sendWeatherRef.current('on connect');
    }, 4000);
    const every = setInterval(() => {
      void sendWeatherRef.current('scheduled');
    }, 3 * 3600 * 1000);
    return () => {
      clearTimeout(first);
      clearInterval(every);
    };
    // Only on (re)connect; the latest city and unit come through the ref.
  }, [ready]);

  /**
   * Send the phone's upcoming events to the watch's Calendar app. Skipped
   * when nothing changed since the last send, unless forced.
   */
  const syncCalendar = useCallback(async (reason: string, ask = false) => {
    const ok = await calendarPermission(ask);
    setCalAccess(ok);
    if (!ok) {
      if (ask) addLog('Calendar permission not granted');
      return;
    }
    setCalBusy(true);
    try {
      const events = await upcomingEvents();
      setCalEvents(events);
      const key = calendarKey(events);
      if (!watch.isReady()) return; // shown in the app; sent once connected
      if (key === lastCalendar.current && reason !== 'manual') return;
      P.calendarFrames(events).forEach(f => watch.send(f));
      lastCalendar.current = key;
      setCalSentAt(Date.now());
      addLog(`Calendar (${reason}): ${events.length} upcoming event` +
        `${events.length === 1 ? '' : 's'} sent`);
    } catch (e: any) {
      addLog(`Calendar failed: ${e?.message ?? e}`);
    } finally {
      setCalBusy(false);
    }
  }, [addLog, watch]);

  // List the phone's events as soon as the app opens, if access was given.
  useEffect(() => {
    void syncCalendar('on open');
    // Once, at start.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // On connect, then every 30 minutes - new events reach the watch on their own.
  const syncCalendarRef = useRef(syncCalendar);
  syncCalendarRef.current = syncCalendar;
  useEffect(() => {
    if (!ready) return;
    lastCalendar.current = null; // a reconnect may follow a watch restart
    const first = setTimeout(() => void syncCalendarRef.current('on connect'), 7000);
    const every = setInterval(() => void syncCalendarRef.current('scheduled'), 30 * 60 * 1000);
    return () => {
      clearTimeout(first);
      clearInterval(every);
    };
  }, [ready]);

  // Notification access is a system settings toggle, so re-check whenever the
  // app comes back to the foreground rather than only at startup.
  useEffect(() => {
    isNotificationAccessGranted().then(setNotifAccess);
    const timer = setInterval(
      () => isNotificationAccessGranted().then(setNotifAccess),
      4000,
    );
    return () => clearInterval(timer);
  }, []);

  /** Which kinds to send - mirrored from the options, which are declared later. */
  const notifyKinds = useRef({messages: true, calls: true, other: false});

  /** Unread counts per notification type, reset each day, as the watch's counters show them. */
  const noticeCounts = useRef<{day: string; counts: Record<number, number>}>({day: '', counts: {}});
  const nextCount = useCallback((type: number) => {
    const day = new Date().toDateString();
    if (noticeCounts.current.day !== day) noticeCounts.current = {day, counts: {}};
    const n = (noticeCounts.current.counts[type] ?? 0) + 1;
    noticeCounts.current.counts[type] = n;
    return n;
  }, []);
  /** Send one notification the way the original app did: parts, then the count. */
  const pushNative = useCallback((n: PhoneNotification) => {
    // SocialExPush, as the original app sends to this watch (see protocol.ts).
    let frame: Uint8Array;
    if (isCall(n)) {
      frame = P.socialExPush(P.NOTICE_TYPE.missedCall, nextCount(P.NOTICE_TYPE.missedCall),
        n.title || n.text || 'Unknown', '', new Date());
    } else if (isSms(n)) {
      frame = P.socialExPush(P.NOTICE_TYPE.sms, nextCount(P.NOTICE_TYPE.sms), n.title, n.text, new Date(),
        -1, false);
    } else {
      const type = P.noticeTypeFor(n.package);
      frame = P.socialExPush(type, nextCount(type), n.title, n.text, new Date(),
        -1, false);
    }
    watch.send(frame);
    setForwarded(c => c + 1);
    addLog(`-> watch (native): ${[n.title, n.text].filter(Boolean).join(': ').slice(0, 40)}`);
  }, [addLog, nextCount, watch]);

  useEffect(() => {
    if (!forwarding || !ready) return;
    return onPhoneNotification((n: PhoneNotification) => {
      if (!shouldForward(n)) return;
      const kind = noticeKind(n);
      const o = notifyKinds.current;
      if ((kind === 'call' && !o.calls) || (kind === 'message' && !o.messages) ||
          (kind === 'other' && !o.other)) return;
      pushNative(n);
    });
  }, [forwarding, ready, pushNative]);

  // A ringing call: the watch's own call alert (type 5), cleared with type 6.
  useEffect(() => {
    if (!forwarding || !ready) return;
    return onCall(c => {
      if (c.active) {
        watch.send(P.socialExPush(P.NOTICE_TYPE.incomingCall, 1, c.caller || 'Call', '', null));
        addLog(`Call alert on the watch: ${c.caller}`);
      } else {
        watch.send(P.socialExPush(6, 1, '666', '', null));
        addLog('Call ended - alert cleared on the watch');
      }
    });
  }, [addLog, forwarding, ready, watch]);

  useEffect(() => {
    if (ready) refresh();
  }, [ready, refresh]);

  // Prefill calibration with where the watch believes the hands are, so the
  // user adjusts from reality rather than from a guess.
  useEffect(() => {
    if (pointer && hourMark === '' && minuteMark === '') {
      const marks = P.stepsToMarks(pointer);
      setHourMark(marks.hourMark.toFixed(2));
      setMinuteMark(marks.minuteMark.toFixed(1));
    }
  }, [pointer, hourMark, minuteMark]);

  const pullData = () => {
    setSport(new Map());
    setHeart(new Map());
    setSleepRecords(new Map());
    setPulling(true);
    watch.send(P.get(P.CLS.counts));
    watch.send(P.frame(P.CLS.sport, P.ACTION_GET, [0, 0]));
    watch.send(P.get(P.CLS.heartRate));
    setTimeout(() => setPulling(false), 30000);
  };

  const [photoFace, setPhotoFace] = useState<PhotoFaceResult | null>(null);
  // Kept across restarts, with which custom slot each photo face is in.
  useEffect(() => {
    void (async () => {
      let last: PhotoFaceResult | null = null;
      try {
        const v = await W.loadPref('photoFace');
        if (v) {
          last = JSON.parse(v);
          setPhotoFace(prev => prev ?? last);
        }
      } catch {}
      try {
        // v2: previews are one file per image. Earlier builds shared one file,
        // so whatever was saved before shows the wrong picture - start clean.
        const m = await W.loadPref('customFaces2');
        if (m) setCustomPreviews(JSON.parse(m));
      } catch {}
    })();
  }, []);
  const [picking, setPicking] = useState(false);

  /** The watch's answer to the 0x20 get, held until the user confirms. */
  const faceSlot = useRef<P.FaceSlot | null>(null);
  const readFaceSlot = useCallback(() => faceSlot.current, []);
  const [sending, setSending] = useState<string | null>(null);

  useEffect(() => onUploadProgress(({sent, total}) => {
    setSending(`Sending ${Math.round((sent / total) * 100)}%`);
  }), []);

  /**
   * Send the built face to the watch.
   *
   * Two steps with a reboot between them. First the watch is asked where the
   * face goes and then told to expect one, which is what sends it into its
   * bootloader; the BLE link here dies at that moment. Then the native
   * uploader opens its own connection to the bootloader and streams the
   * image.
   *
   * The confirmation is not a formality. Past this point a failure can leave
   * the watch in its bootloader with nothing able to bring it back.
   */
  /**
   * Show a face the watch already stores, then fix the clock.
   *
   * Selecting a custom face makes the watch restart to apply it - the link
   * drops twice - and that restart costs the clock a minute or two. Syncing
   * before it is wasted, so wait it out, reconnect, and sync after.
   */
  /**
   * Keep checking the clock for a few minutes and re-sync when it is off.
   *
   * After a full face transfer the watch clock comes back about 100 seconds
   * slow - the time the watch spent in its bootloader, where the clock does
   * not run. It reappears some while *after* the watch is back up, so a
   * single sync at reconnect gets overwritten. Selecting a stored face on its
   * own costs only a few seconds; it is the transfer. Rather than guess the
   * exact moment, check a few times and correct whenever it has slipped.
   */
  const guardClock = useCallback(async (checks: number[]) => {
    for (const wait of checks) {
      await delay(wait);
      if (!watch.isReady()) return;
      lastClock.current = null;
      watch.send(P.get(P.CLS.dateTime));
      // The reply can queue behind other traffic (a history pull): wait up to 10 s.
      for (let k = 0; k < 20 && !lastClock.current; k++) await delay(500);
      const reading = lastClock.current as {watch: number; at: number} | null;
      if (!reading) {
        if (checks.length === 1) addLog('Clock check: no reply from the watch');
        continue;
      }
      const drift = Math.round((reading.watch - reading.at) / 1000);
      if (Math.abs(drift) > 10) {
        watch.send(P.setTime());
        addLog(`Clock was ${drift > 0 ? '+' : ''}${drift}s - re-synced`);
      } else if (checks.length === 1) {
        addLog(`Clock checked: ${drift > 0 ? '+' : ''}${drift}s, fine`);
      }
    }
  }, [addLog, watch]);

  const selectStoredFace = useCallback(async (crc: number) => {
    watch.send(P.selectFace(crc));
    addLog('Selecting the face - the watch restarts to apply it');
    await delay(4000);
    if (watch.isReady()) await watch.disconnect();
    await delay(15000);
    for (let i = 0; i < 4 && !watch.isReady(); i++) {
      await watch.connect();
      if (!watch.isReady()) await delay(5000);
    }
    if (!watch.isReady()) {
      addLog('Face selected. Reconnect and tap Sync time - the restart ' +
        'puts the clock out by a minute or two.');
      return false;
    }
    watch.send(P.setTime());
    watch.send(P.get(P.CLS.surface));
    addLog('Face showing, clock re-synced after the restart.');
    return true;
  }, [addLog, watch]);

  const doSendFace = useCallback(async () => {
    if (!photoFace) return;
    const address = watch.deviceId();
    if (!address) {
      addLog('Connect to the watch first.');
      return;
    }
    const crc = parseInt(photoFace.crc, 16);

    faceSlot.current = null;
    watch.send(P.getFaceSlot(crc));
    // The request waits in the send queue behind whatever is going on - the
    // calendar's 16 events after connecting, a history pull - and the answer
    // has taken ~19 s (1 Dec 2026). Wait up to 60 s, not a fixed 2.5 s.
    setSending('Asking the watch for a slot…');
    for (let k = 0; k < 120 && !readFaceSlot(); k++) await delay(500);
    // Read through a call: clearing the ref above narrows it to null, and
    // TypeScript cannot see that the frame handler refills it while we wait.
    const slot = readFaceSlot();
    if (!slot) {
      addLog('The watch did not offer a slot; nothing was armed.');
      setSending(null);
      return;
    }

    // Slot 0 means the watch already stores this exact image. No transfer,
    // no reboot - just switch to it, the way the original app does.
    if (slot.slot === 0) {
      addLog(`Face 0x${photoFace.crc} is already on the watch.`);
      setSending('Switching to this face…');
      // Already stored: nothing new is added, so the custom slots do not move.
      await selectStoredFace(crc);
      setSending(null);
      return;
    }

    setSending(null);
    const go = await new Promise<boolean>(resolve => {
      Alert.alert(
        'Send this face?',
        'The watch restarts into its update mode for about two minutes ' +
          'while the image is sent, then comes back with the new face.\n\n' +
          'This uses the same mechanism as a firmware update. In testing, ' +
          'an interrupted transfer returned to normal by itself - but keep ' +
          'the watch close and preferably on its charger.',
        [
          {text: 'Cancel', style: 'cancel', onPress: () => resolve(false)},
          {text: 'Send', style: 'destructive', onPress: () => resolve(true)},
        ],
        {cancelable: true, onDismiss: () => resolve(false)},
      );
    });
    if (!go) {
      addLog('Face send cancelled. Nothing was sent.');
      return;
    }

    // Arming alone does not reboot the watch - that was the missing step.
    // Arm, then UpgradeMode addressed to the slot, and the watch comes back
    // as a P01B_xxxx bootloader on a different address, which the native
    // side scans for.
    setSending('Restarting the watch…');
    addLog(
      `Arming face transfer, slot ${slot.slot} at 0x${slot.address.toString(16)}`,
    );
    watch.send(P.armFace(crc, slot.slot));
    await delay(2500);
    addLog('Sending the watch into update mode');
    watch.send(P.enterUpdateMode(slot.address));
    await delay(2500);
    await watch.disconnect();

    setSending('Looking for the watch in update mode…');
    const error = await uploadFace(
      address, photoFace.facePath, slot.address, slot.slot,
    );
    if (error) {
      setSending(null);
      addLog(`Face upload failed: ${error}`);
      Alert.alert(
        'The face was not written',
        `${error}\n\nGive the watch two minutes to return to normal, then ` +
          'reconnect.',
      );
      return;
    }

    addLog('Face written. Waiting for the watch to restart…');
    setSending('Face written - waiting for the watch to restart…');
    await delay(15000);

    // Back on the normal link: show the new face and fix the clock, which
    // loses a minute or two across the reboot.
    for (let i = 0; i < 4 && !watch.isReady(); i++) {
      await watch.connect();
      if (!watch.isReady()) await delay(5000);
    }
    if (!watch.isReady()) {
      setSending(null);
      addLog(
        'Face written, but the watch did not reconnect. Reconnect and press ' +
          'Send to watch again - it will just select the stored face.',
      );
      return;
    }
    setSending('Switching to the new face…');
    pendingCustom.current = photoFace.previewPath;
    await selectStoredFace(crc);
    setSending(null);
    Alert.alert('Face sent', 'The new photo is on your watch.');
    // In the background: catch the clock slipping back after the transfer.
    void guardClock([20000, 40000, 60000, 90000]);
  }, [addLog, guardClock, photoFace, readFaceSlot, selectStoredFace, watch]);

  const doPickPhotoFace = useCallback(async () => {
    setPicking(true);
    try {
      const result = await pickPhotoFace();
      if (!result) return;            // backed out of the picker
      setPhotoFace(result);
      W.savePref('photoFace', JSON.stringify(result));
      addLog(
        `Built photo face: ${result.bytes.toLocaleString()} bytes, ` +
          `crc 0x${result.crc}`,
      );
    } catch (e: any) {
      addLog(`Photo face failed: ${e?.message ?? e}`);
    } finally {
      setPicking(false);
    }
  }, [addLog]);

  const doImport = useCallback(async () => {
    const r = await importArchive();
    if (!r.found) {
      addLog(`No archive found. Place sport_backup.csv at ${r.path ?? '?'}`);
      return;
    }
    setArchived(r.records);
    addLog(`Imported ${r.records.length} archived record(s)`);
  }, [addLog]);

  const sportRows = useMemo(
    () => mergeSport([...stored.steps, ...archived], sport),
    [archived, sport, stored.steps],
  );
  const heartRows = useMemo(
    () => H.mergeByTime(stored.heart, heart.values()),
    [heart, stored.heart],
  );

  // ------------------------------------------------- on-phone database



  const reloadHistory = useCallback(async () => {
    try {
      setStored(await H.loadHistory());
    } catch (e: any) {
      addLog(`History database: ${e?.message ?? e}`);
    }
  }, [addLog]);
  useEffect(() => {
    void reloadHistory();
  }, [reloadHistory]);

  // Save whatever the watch hands over, a moment after it stops arriving
  // (records come one frame at a time). Saving twice is harmless.
  useEffect(() => {
    const rows = [...Array.from(sport.values()), ...archived];
    if (!rows.length) return;
    const id = setTimeout(() => {
      void H.saveSteps(rows).then(n => {
        if (n) addLog(`Saved ${n} new step record${n === 1 ? '' : 's'} on the phone`);
        return reloadHistory();
      }).catch(e => addLog(`Saving steps failed: ${e?.message ?? e}`));
    }, 1500);
    return () => clearTimeout(id);
  }, [sport, archived, addLog, reloadHistory]);
  useEffect(() => {
    const rows = Array.from(heart.values());
    if (!rows.length) return;
    const id = setTimeout(() => {
      void H.saveHeart(rows).then(n => {
        if (n) addLog(`Saved ${n} new heart-rate reading${n === 1 ? '' : 's'} on the phone`);
        return reloadHistory();
      }).catch(e => addLog(`Saving heart rate failed: ${e?.message ?? e}`));
    }, 1500);
    return () => clearTimeout(id);
  }, [heart, addLog, reloadHistory]);
  useEffect(() => {
    const rows = Array.from(sleepRecords.values());
    if (!rows.length) return;
    const id = setTimeout(() => {
      void H.saveSleep(rows).then(n => {
        if (n) addLog(`Saved ${n} new sleep record${n === 1 ? '' : 's'} on the phone`);
        return reloadHistory();
      }).catch(e => addLog(`Saving sleep failed: ${e?.message ?? e}`));
    }, 1500);
    return () => clearTimeout(id);
  }, [sleepRecords, addLog, reloadHistory]);
  useEffect(() => {
    if (!today || !todayAt) return;
    void H.saveDaily(today, new Date(todayAt)).then(reloadHistory)
      .catch(e => addLog(`Saving today failed: ${e?.message ?? e}`));
  }, [today, todayAt, addLog, reloadHistory]);

  /** Steps for each of the last 7 days: the watch's daily total, or the records' sum. */
  const week = useMemo(() => {
    const bySum = new Map<string, number>();
    for (const r of sportRows) {
      const d = H.localDate(P.recordDate(r.timestamp));
      bySum.set(d, (bySum.get(d) ?? 0) + r.steps);
    }
    const daily = new Map(stored.daily.map(d => [d.date, d.steps]));
    return Array.from({length: 7}, (_, i) => {
      const day = new Date();
      day.setDate(day.getDate() - (6 - i));
      const key = H.localDate(day);
      const live = i === 6 && today ? today.steps : 0;
      return {day, steps: Math.max(live, daily.get(key) ?? 0, bySum.get(key) ?? 0)};
    });
  }, [sportRows, stored.daily, today]);

  // ------------------------------------------------------- insights

  const dayTotals = useMemo(() => {
    const daily = [...stored.daily];
    if (today && todayAt) {
      daily.push({date: H.localDate(new Date(todayAt)), steps: today.steps,
        kcal: today.caloriesKcal, distanceM: today.distanceM, activeMin: today.activeMin});
    }
    return I.dailyTotals(sportRows, daily);
  }, [sportRows, stored.daily, today, todayAt]);

  const doExport = useCallback(async () => {
    setDbBusy('export');
    try {
      const name = await H.exportHistory();
      if (name) addLog(`Backup saved (${name})`);
    } catch (e: any) {
      addLog(`Backup failed: ${e?.message ?? e}`);
    } finally {
      setDbBusy(null);
    }
  }, [addLog]);

  const doRestore = useCallback(async () => {
    setDbBusy('restore');
    try {
      const n = await H.restoreHistory();
      if (n != null) {
        addLog(`Restored backup: ${n} new record${n === 1 ? '' : 's'}`);
        await reloadHistory();
      }
    } catch (e: any) {
      addLog(`Restore failed: ${e?.message ?? e}`);
    } finally {
      setDbBusy(null);
    }
  }, [addLog, reloadHistory]);

  /** Readings newest first, with their real times; pre-clock-set ones dropped. */
  const hrReadings = useMemo(() => heartRows
    .map(r => ({...r, when: P.recordDate(r.timestamp)}))
    .filter(r => r.when.getFullYear() >= 2020 && r.bpm > 0)
    .sort((a, b) => b.when.getTime() - a.when.getTime()), [heartRows]);
  const hrToday = useMemo(() => {
    const day = new Date();
    const list = hrReadings.filter(r => r.when.toDateString() === day.toDateString());
    if (!list.length) return null;
    const bpms = list.map(r => r.bpm);
    return {count: list.length, min: Math.min(...bpms), max: Math.max(...bpms),
      avg: Math.round(bpms.reduce((a, b) => a + b, 0) / bpms.length)};
  }, [hrReadings]);

  const totals = useMemo(() => {
    const steps = sportRows.reduce((n, r) => n + r.steps, 0);
    const metres = sportRows.reduce((n, r) => n + r.distanceM, 0);
    const kcal = sportRows.reduce((n, r) => n + r.caloriesKcal, 0);
    const bpms = heartRows.map(r => r.bpm).filter(Boolean);
    return {
      steps,
      km: metres / 1000,
      kcal,
      bpmMin: bpms.length ? Math.min(...bpms) : 0,
      bpmMax: bpms.length ? Math.max(...bpms) : 0,
      bpmAvg: bpms.length ? Math.round(bpms.reduce((a, b) => a + b, 0) / bpms.length) : 0,
    };
  }, [sportRows, heartRows]);

  // ---------------------------------------------------------- dashboard




  const [goals, setGoals] = useState({steps: 8000, kcal: 300, active: 30});
  useEffect(() => {
    void W.loadPref('goals').then(v => {
      if (v) {
        try {
          setGoals(g => ({...g, ...JSON.parse(v)}));
        } catch {}
      }
    });
  }, []);
  const saveGoal = useCallback((key: 'steps' | 'kcal' | 'active', value: string) => {
    const n = Math.max(1, Math.min(100000, Math.round(Number(value) || 0)));
    setGoals(g => {
      const next = {...g, [key]: n};
      W.savePref('goals', JSON.stringify(next));
      return next;
    });
  }, []);

  /**
   * The last values seen from the watch, kept on the phone so Today is not
   * empty when the watch is away or out of range.
   */
  const [cached, setCached] = useState<Cached | null>(null);
  useEffect(() => {
    // 'dashboard' held sample numbers from a UI test build - drop it.
    W.savePref('dashboard', null);
    void W.loadPref('dashboardCache').then(v => {
      if (v) {
        try {
          setCached(JSON.parse(v));
        } catch {}
      }
    });
  }, []);
  const lastNight = sleepNights.length ? sleepNights[sleepNights.length - 1] : null;
  useEffect(() => {
    if (!today && battery == null && !hrReadings.length && !lastNight) return;
    setCached(prev => {
      const sameDay = (at?: number) => at != null &&
        new Date(at).toDateString() === new Date().toDateString();
      const next: Cached = {
        ...(prev ?? {}),
        ...(today && todayAt ? {today, todayAt} : {}),
        ...(battery != null ? {battery} : {}),
        ...(hrReadings.length ? {bpm: hrReadings[0].bpm,
          bpmAt: hrReadings[0].when.getTime()} : {}),
        ...(lastNight ? {sleepMin: lastNight.totalMin,
          sleepEnd: lastNight.end.getTime()} : {}),
      };
      if (!sameDay(next.todayAt)) next.today = undefined;
      W.savePref('dashboardCache', JSON.stringify(next));
      return next;
    });
  }, [today, todayAt, battery, hrReadings, lastNight]);

  const dash = useMemo(() => {
    const t = today ?? (cached?.today && cached.todayAt &&
      new Date(cached.todayAt).toDateString() === new Date().toDateString()
      ? cached.today : null);
    const bpm = hrReadings[0]?.bpm ?? cached?.bpm ?? null;
    const bpmAt = hrReadings[0]?.when ?? (cached?.bpmAt ? new Date(cached.bpmAt) : null);
    return {
      steps: t?.steps ?? 0,
      kcal: t?.caloriesKcal ?? 0,
      distanceM: t?.distanceM ?? 0,
      activeMin: t?.activeMin ?? 0,
      at: today ? todayAt : cached?.todayAt ?? null,
      battery: battery ?? cached?.battery ?? null,
      bpm,
      bpmAt,
      sleepMin: lastNight?.totalMin ?? cached?.sleepMin ?? null,
    };
  }, [today, todayAt, cached, hrReadings, battery, lastNight]);

  /** The soonest alarm or reminder that will ring (timers excluded). */
  const nextAlarm = useMemo(() => {
    let best: {when: Date; label: string} | null = null;
    for (const a of alarms) {
      if (P.isAuto(a)) continue;
      const when = P.nextRing(a);
      if (when && (!best || when < best.when)) {
        best = {when, label: a.text || P.reminderLabel(a.type)};
      }
    }
    return best;
  }, [alarms]);

  // ============================================ watch + phone extras

  /** Saved switches and choices for the extras below. */
  const [opts, setOptsState] = useState<Opts>(DEFAULT_OPTS);
  const optsLoaded = useRef(false);
  useEffect(() => {
    void W.loadPref('options').then(v => {
      if (v) {
        try {
          setOptsState(o => {
            const next = {...o, ...JSON.parse(v)};
            // The watch's own apps work now; reminders are only the fallback.
            if (next.notifyNative && next.notifyWatch) next.notifyWatch = false;
            return next;
          });
        } catch {}
      }
      optsLoaded.current = true;
    });
  }, []);
  const setOpt = useCallback(<K extends keyof Opts>(key: K, value: Opts[K]) => {
    setOptsState(o => {
      const next = {...o, [key]: value};
      W.savePref('options', JSON.stringify(next));
      return next;
    });
    // The camera screen reads these two directly.
    if (key === 'cameraTimer') W.savePref('cameraTimer', String(value));
    if (key === 'cameraBurst') W.savePref('cameraBurst', String(value));
  }, []);

  /** Once-a-day markers (battery alert, rain alert), keyed by name. */
  const onceToday = useCallback(async (name: string): Promise<boolean> => {
    const today = H.localDate();
    if ((await W.loadPref(`once_${name}`)) === today) return false;
    W.savePref(`once_${name}`, today);
    return true;
  }, []);

  const vibration = alarmVibration != null && alarmVibration !== P.VIBRATION_UNSET
    ? alarmVibration : P.VIBRATION.long;

  /** A one-off reminder that rings at the next whole minute (at least 30 s away). */
  const buzzSoon = useCallback((text: string) => {
    const ring = P.timerRingTime(1);
    watch.send(P.addAlarm(P.newAlarm(ring.getHours(), ring.getMinutes(), 0, vibration,
      P.REMINDER_TYPE_CUSTOM, text)));
    readAlarms();
    return ring;
  }, [readAlarms, vibration, watch]);

  // ---------------------------------------------------------- profile

  const [profile, setProfileState] = useState<P.Profile | null>(null);
  useEffect(() => {
    void W.loadPref('profile').then(v => {
      let p: P.Profile | null = null;
      try {
        p = v ? JSON.parse(v) : null;
      } catch {}
      if (v && !P.isValidProfile(p)) {
        // A bad reading was once saved here; go back to what the watch held.
        p = DEFAULT_PROFILE;
        W.savePref('profile', JSON.stringify(p));
        addLog('Profile reset to 20 y, 160 cm, 60 kg (a bad reading had been saved)');
      }
      if (p) setProfileState(p);
    });
  }, []);
  // First connection: adopt what the watch already holds.
  useEffect(() => {
    if (!profile && P.isValidProfile(watchProfile)) {
      setProfileState(watchProfile);
      W.savePref('profile', JSON.stringify(watchProfile));
    }
  }, [profile, watchProfile]);
  /** Profile and goals are written at most once per connection - never in a loop. */
  const sentThisConnection = useRef({profile: false, goals: false});
  useEffect(() => {
    sentThisConnection.current = {profile: false, goals: false};
  }, [ready]);
  /** Set when the watch has answered the profile read, valid or not. */
  const [profileRead, setProfileRead] = useState(false);
  profileAnswered.current = () => setProfileRead(true);
  useEffect(() => {
    if (!ready) setProfileRead(false);
  }, [ready]);
  const saveProfile = useCallback((next: P.Profile) => {
    setProfileState(next);
    W.savePref('profile', JSON.stringify(next));
  }, []);
  // Keep the watch's copy in step with the app's.
  useEffect(() => {
    if (!ready || !P.isValidProfile(profile) || !profileRead || sentThisConnection.current.profile) return;
    const same = !!watchProfile && profile.sex === watchProfile.sex && profile.age === watchProfile.age &&
      profile.heightCm === watchProfile.heightCm && Math.abs(profile.weightKg - watchProfile.weightKg) < 0.05;
    if (same) return;
    const id = setTimeout(() => {
      sentThisConnection.current.profile = true;
      watch.send(P.setProfile(profile));
      watch.send(P.get(P.CLS.profile));
      addLog(`Profile sent: ${profile.age} y, ${profile.heightCm} cm, ${profile.weightKg} kg`);
    }, 1200);
    return () => clearTimeout(id);
  }, [addLog, profile, profileRead, ready, watch, watchProfile]);

  // ------------------------------------------------------ goals → watch

  useEffect(() => {
    if (!ready || !watchGoals || sentThisConnection.current.goals) return;
    const id = setTimeout(() => {
      sentThisConnection.current.goals = true;
      let sent = false;
      if (Math.round(goals.steps / 100) * 100 !== watchGoals.steps) {
        watch.send(P.setGoal(P.GOAL.steps, goals.steps)); sent = true;
      }
      if (goals.kcal !== watchGoals.calories) {
        watch.send(P.setGoal(P.GOAL.calories, goals.kcal)); sent = true;
      }
      if (goals.active !== watchGoals.activeMinutes) {
        watch.send(P.setGoal(P.GOAL.active, goals.active)); sent = true;
      }
      if (sent) {
        watch.send(P.get(P.CLS.goals));
        addLog(`Goals sent to the watch: ${goals.steps} steps, ${goals.kcal} kcal, ${goals.active} min`);
      }
    }, 1500);
    return () => clearTimeout(id);
  }, [addLog, goals, ready, watch, watchGoals]);

  // ------------------------------------------------------- auto face

  /** The current auto-face check, for the background heartbeat. */
  const faceApply = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!ready || (!opts.dayFace && !opts.nightFace)) return;
    const apply = () => {
      const h = new Date().getHours();
      const want = h >= 7 && h < 19 ? opts.dayFace : opts.nightFace;
      if (want && surface && surface.backgroundStyle !== want) {
        watch.send(P.setFace(want));
        watch.send(P.get(P.CLS.surface));
        addLog(`Watch face ${want} (${h >= 7 && h < 19 ? 'day' : 'night'})`);
      }
    };
    apply();
    faceApply.current = apply;
    const id = setInterval(apply, 5 * 60000);
    return () => {
      faceApply.current = null;
      clearInterval(id);
    };
  }, [addLog, opts.dayFace, opts.nightFace, ready, surface, watch]);

  // -------------------------------------------------- calendar buzz

  const calendarSent = useRef(new Set<string>());
  useEffect(() => {
    if (!ready || !opts.calendarBuzz || !calEvents) return;
    const now = Date.now();
    const soon = calEvents
      .filter(e => !e.allDay)
      .map(e => ({e, at: e.start.getTime() - 10 * 60000}))
      .filter(x => x.at > now + 60000 && x.at < now + 12 * 3600000)
      .slice(0, 3);
    let added = 0;
    for (const {e, at} of soon) {
      const when = new Date(at);
      const text = clipText(`${P.CAL_PREFIX} ${e.title || 'Event'}`, P.REMINDER_TEXT_MAX);
      const key = `${text}@${at}`;
      const onWatch = alarms.some(a => P.isAuto(a) && a.text === text &&
        a.hour === when.getHours() && a.minute === when.getMinutes());
      if (onWatch || calendarSent.current.has(key)) continue;
      calendarSent.current.add(key);
      watch.send(P.addAlarm(P.newAlarm(when.getHours(), when.getMinutes(), 0, vibration,
        P.REMINDER_TYPE_CUSTOM, text)));
      added++;
    }
    if (added) {
      addLog(`Calendar: ${added} event reminder${added === 1 ? '' : 's'} on the watch (10 min before)`);
      readAlarms();
    }
  }, [addLog, alarms, calEvents, opts.calendarBuzz, readAlarms, ready, vibration, watch]);

  // ------------------------------------------------------ rain alert

  useEffect(() => {
    if (!ready || !opts.rainAlert || !forecast) return;
    const wmo = forecast.days[0].wmo;
    const wet = (wmo >= 51 && wmo <= 67) || (wmo >= 80 && wmo <= 82) || wmo >= 95;
    if (!wet) return;
    void onceToday('rain').then(first => {
      if (!first) return;
      const ring = buzzSoon(clipText(`${P.RAIN_PREFIX} ${W.wmoLabel(wmo)} today - take an umbrella`,
        P.REMINDER_TEXT_MAX));
      addLog(`Rain alert on the watch at ${pad(ring.getHours())}:${pad(ring.getMinutes())}`);
    });
  }, [addLog, buzzSoon, forecast, onceToday, opts.rainAlert, ready]);

  // ------------------------------------------------------ find watch

  const findWatch = useCallback(() => {
    const ring = buzzSoon(`${P.FIND_PREFIX} Here I am!`);
    addLog(`Your watch will buzz at ${pad(ring.getHours())}:${pad(ring.getMinutes())}`);
  }, [addLog, buzzSoon]);

  // -------------------------------------------- phone alerts

  useEffect(() => {
    if (!opts.batteryAlert || battery == null || battery > 20) return;
    void onceToday('battery').then(first => {
      if (first) X.alert(X.ALERT.battery, 'Watch battery low', `Your watch is at ${battery}%. Charge it soon.`);
    });
  }, [battery, onceToday, opts.batteryAlert]);

  const heartAlerted = useRef(new Set<number>());
  useEffect(() => {
    if (!opts.heartAlert) return;
    const high = hrAlarm?.high ?? 120;
    const low = hrAlarm?.low ?? 45;
    const recent = Array.from(heart.values())
      .map(r => ({...r, when: P.recordDate(r.timestamp)}))
      .filter(r => Date.now() - r.when.getTime() < 3 * 3600000 && r.bpm > 0)
      .sort((a, b) => b.when.getTime() - a.when.getTime());
    const r = recent[0];
    if (!r || heartAlerted.current.has(r.timestamp)) return;
    if (r.bpm > high || r.bpm < low) {
      heartAlerted.current.add(r.timestamp);
      X.alert(r.bpm > high ? X.ALERT.heartHigh : X.ALERT.heartLow,
        r.bpm > high ? 'High heart rate' : 'Low heart rate',
        `${r.bpm} bpm at ${pad(r.when.getHours())}:${pad(r.when.getMinutes())} - ` +
        `outside your ${low}-${high} bpm limits.`);
    }
  }, [heart, hrAlarm, opts.heartAlert]);

  // ------------------------------------------------- background sync

  useEffect(() => {
    if (optsLoaded.current) X.setBackgroundSync(opts.bgSync);
  }, [opts.bgSync]);
  // Reconnect when the watch comes back into range.
  useEffect(() => {
    if (!opts.bgSync) return;
    const id = setInterval(() => {
      if (status === 'idle') void watch.connect().catch(() => {});
    }, 15 * 60000);
    return () => clearInterval(id);
  }, [opts.bgSync, status, watch]);
  // Pull new history shortly after connecting, then every 3 hours.
  const pullRef = useRef(pullData);
  pullRef.current = pullData;
  useEffect(() => {
    if (!ready || !opts.bgSync) return;
    const first = setTimeout(() => pullRef.current(), 12000);
    const every = setInterval(() => pullRef.current(), 3 * 3600000);
    return () => {
      clearTimeout(first);
      clearInterval(every);
    };
  }, [opts.bgSync, ready]);

  // ------------------------------------------------------------ widget

  useEffect(() => {
    const at = dash.at ? new Date(dash.at) : null;
    X.updateWidget({
      steps: dash.steps,
      goal: goals.steps,
      heart: dash.bpm != null ? `♥ ${dash.bpm} bpm` : '♥ —',
      sleep: dash.sleepMin != null ? `☾ ${Math.floor(dash.sleepMin / 60)}h ${pad(dash.sleepMin % 60)}m` : '☾ —',
      updated: at ? `Updated ${at.toLocaleDateString(undefined, {weekday: 'short'})} ${pad(at.getHours())}:${pad(at.getMinutes())}`
        : 'Open the app to sync',
    });
  }, [dash, goals.steps]);

  // ------------------------------------------------------- auto backup

  const [backupDir, setBackupDir] = useState<string | null>(null);
  useEffect(() => {
    void X.backupFolder().then(setBackupDir).catch(() => {});
  }, []);
  const backupChecked = useRef(false);
  useEffect(() => {
    const total = stored.steps.length + stored.heart.length + stored.sleep.length;
    if (backupChecked.current || !backupDir || !opts.autoBackup || !total) return;
    backupChecked.current = true;
    void W.loadPref('lastBackup').then(async last => {
      if (last && Date.now() - Number(last) < 7 * 86400000) return;
      try {
        const name = await X.writeBackup(`titan-watch-backup-${H.localDate()}.json`);
        if (name) {
          W.savePref('lastBackup', String(Date.now()));
          addLog(`Weekly backup saved to ${backupDir} (${name})`);
        }
      } catch (e: any) {
        addLog(`Weekly backup failed: ${e?.message ?? e}`);
      }
    });
  }, [addLog, backupDir, opts.autoBackup, stored]);

  // ---------------------------------------------------- health connect

  const [health, setHealth] = useState<{status: X.HealthState; granted: boolean} | null>(null);
  const refreshHealth = useCallback(() => {
    void X.healthStatus().then(setHealth).catch(() => setHealth({status: 'unsupported', granted: false}));
  }, []);
  useEffect(refreshHealth, [refreshHealth]);
  const [healthBusy, setHealthBusy] = useState(false);
  const syncHealth = useCallback(async (reason: string) => {
    setHealthBusy(true);
    try {
      const n = await X.writeHealth({
        steps: sportRows
          .map(r => {
            const end = P.recordDate(r.timestamp).getTime();
            return [end - Math.max(1, r.activeMinutes || 1) * 60000, end, r.steps] as [number, number, number];
          })
          .filter(([s0]) => new Date(s0).getFullYear() >= 2020),
        heart: heartRows
          .map(r => [P.recordDate(r.timestamp).getTime(), r.bpm] as [number, number])
          .filter(([t]) => new Date(t).getFullYear() >= 2020),
        sleep: sleepNights.map(n => [n.start.getTime(), n.end.getTime()] as [number, number]),
      });
      addLog(`Health Connect (${reason}): ${n} record${n === 1 ? '' : 's'} written`);
    } catch (e: any) {
      addLog(`Health Connect failed: ${e?.message ?? e}`);
    } finally {
      setHealthBusy(false);
    }
  }, [addLog, heartRows, sleepNights, sportRows]);
  const healthCount = stored.steps.length + stored.heart.length + stored.sleep.length;
  useEffect(() => {
    if (!health?.granted || !opts.healthAuto || !healthCount) return;
    const id = setTimeout(() => void syncHealth('automatic'), 5000);
    return () => clearTimeout(id);
    // Only when the amount of stored history changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [health?.granted, opts.healthAuto, healthCount]);

  // ------------------------------------- notifications as reminders

  // The native path (pushNative, declared earlier) runs off `forwarding`.
  useEffect(() => {
    setForwarding(opts.notifyNative);
  }, [opts.notifyNative]);
  useEffect(() => {
    notifyKinds.current = {messages: opts.notifyMessages, calls: opts.notifyCalls, other: opts.notifyOther};
  }, [opts.notifyCalls, opts.notifyMessages, opts.notifyOther]);

  useEffect(() => {
    shutterMusic.current = opts.shutterMusic;
  }, [opts.shutterMusic]);

  /** The reminder waiting to ring, so a burst of messages shares one buzz. */
  const pendingNotice = useRef<{alarm: P.Alarm; ringAt: number; count: number} | null>(null);
  const recentNotices = useRef(new Map<string, number>());
  const showNotice = useCallback((n: PhoneNotification) => {
    const kind = noticeKind(n);
    const body = [n.title, n.text].map(x => (x ?? '').trim()).filter(Boolean).join(': ');
    if (!body) return;
    // Apps repost the same notification as it updates; show each once a minute.
    const key = `${n.package}|${body}`;
    const seen = recentNotices.current.get(key);
    if (seen && Date.now() - seen < 60000) return;
    recentNotices.current.set(key, Date.now());
    const line = kind === 'call'
      ? `${P.CALL_PREFIX} ${n.title || n.text}${/missed/i.test(body) ? '' : ' missed'}`
      : `${P.MSG_PREFIX} ${shortApp(n)} ${body}`;
    const p = pendingNotice.current;
    if (p && p.ringAt > Date.now() + 5000) {
      // Still waiting to ring: fold this one in rather than buzz twice.
      const count = p.count + 1;
      const next = {...p.alarm, text: clipText(`${P.MSG_PREFIX} ${count} new - ${shortApp(n)} ${body}`, P.REMINDER_TEXT_MAX)};
      watch.send(P.changeAlarm(p.alarm, next));
      pendingNotice.current = {alarm: next, ringAt: p.ringAt, count};
      addLog(`Watch notice updated: ${next.text}`);
      return;
    }
    const ring = P.timerRingTime(1);
    const alarm = P.newAlarm(ring.getHours(), ring.getMinutes(), 0, vibration,
      P.REMINDER_TYPE_CUSTOM, clipText(line, P.REMINDER_TEXT_MAX));
    watch.send(P.addAlarm(alarm));
    pendingNotice.current = {alarm, ringAt: ring.getTime(), count: 1};
    addLog(`Watch notice at ${pad(ring.getHours())}:${pad(ring.getMinutes())}: ${alarm.text}`);
    readAlarms();
  }, [addLog, readAlarms, vibration, watch]);

  useEffect(() => {
    if (!opts.notifyWatch || !ready) return;
    return onPhoneNotification((n: PhoneNotification) => {
      if (!shouldForward(n)) return;
      const kind = noticeKind(n);
      if (kind === 'call' && !opts.notifyCalls) return;
      if (kind === 'message' && !opts.notifyMessages) return;
      if (kind === 'other' && !opts.notifyOther) return;
      // A ringing call is ongoing and never reaches here; what does is the
      // "missed call" notification, which is the one worth showing.
      showNotice(n);
    });
  }, [opts.notifyCalls, opts.notifyMessages, opts.notifyOther, opts.notifyWatch, ready, showNotice]);

  // ---------------------------------------------------- turn directions

  const lastNav = useRef('');
  /** The turn being alerted for, and how many of its alerts have gone. */
  const navAlerted = useRef({what: '', stage: 0});
  const navDriving = useRef(false);
  const optsRef = useRef(opts);
  optsRef.current = opts;
  useEffect(() => {
    if (!opts.navOnWatch) {
      navShowing.current = false;
      return;
    }
    return onNavigation(n => {
      if (!n.active) {
        if (optsRef.current.navBuzz && lastNav.current && watch.isReady()) {
          watch.send(P.socialExPush(P.NOTICE_TYPE.social, nextCount(P.NOTICE_TYPE.social),
            'Maps', 'Navigation ended', new Date()));
        }
        navShowing.current = false;
        lastNav.current = '';
        navAlerted.current = {what: '', stage: 0};
        setNav(null);
        addLog('Navigation ended - music shows on the watch again');
        lastSentMusic.current = '';
        return;
      }
      setNav({...n, at: Date.now()});
      if (optsRef.current.navBuzz && watch.isReady()) {
        // Instant alerts into the watch's Messages app (SocialExPush): driving
        // gets a warning near 500 m and "now" near 100 m, walking one near 100 m.
        // Maps puts the distance to the next turn in the title, e.g. "250 m".
        const speed = navSpeed(n.sub);
        if (!isNaN(speed)) navDriving.current = speed > 15;
        const steps = navDriving.current ? [500, 120] : [120];
        const metres = navMetres(n.title);
        const what = n.text.trim();
        if (what && what !== navAlerted.current.what) navAlerted.current = {what, stage: 0};
        const a = navAlerted.current;
        if (what && !isNaN(metres) && a.stage < steps.length && metres <= steps[a.stage]) {
          // Skip warnings already passed (e.g. a turn that starts 80 m away).
          while (a.stage < steps.length && metres <= steps[a.stage]) a.stage++;
          const text = a.stage === steps.length ? `Now: ${what}` : `In ${n.title.trim()}: ${what}`;
          watch.send(P.socialExPush(P.NOTICE_TYPE.social, nextCount(P.NOTICE_TYPE.social),
            'Maps', text, new Date()));
          addLog(`Turn alert (${navDriving.current ? 'driving' : 'walking'}): ${text}`);
        }
      }
      const line = clipText(navLine(n), 90);
      if (!line || line === lastNav.current) return;
      lastNav.current = line;
      navShowing.current = true;
      if (watch.isReady()) void watch.reply(P.musicNowPlaying(true, line));
    });
  }, [addLog, nextCount, opts.navOnWatch, watch]);

  // --------------------------------------------- background heartbeat

  /**
   * Periodic work, driven by the native heartbeat so it also runs in the
   * background (JS timers do not). Each job remembers when it last ran; a
   * fresh connection resets them so they run soon after connecting - also
   * when the app was in the background and the on-connect timeouts never fired.
   */
  const jobs = useRef({connectedAt: 0, weather: 0, calendar: 0, pull: 0, reconnect: 0, tries: 0, clock: 0});
  const statusRef = useRef(status);
  statusRef.current = status;
  useEffect(() => {
    if (!ready) return;
    // In the foreground the on-connect timeouts send weather and calendar;
    // in the background they never fire, so the heartbeat does it.
    const now = Date.now();
    const fg = AppState.currentState === 'active';
    jobs.current = {...jobs.current, connectedAt: now, weather: fg ? now : 0,
      calendar: fg ? now : 0, pull: 0, tries: 0, clock: 0};
  }, [ready]);
  useEffect(() => onHeartbeat(() => {
    const now = Date.now();
    const j = jobs.current;
    setClockNow(now); // lets rung one-off reminders be removed
    if (!watch.isReady()) {
      // Back off: 1, 2, 5, then every 15 minutes while the watch stays away.
      const wait = [1, 2, 5, 15][Math.min(j.tries, 3)] * 60000;
      if (optsRef.current.bgSync && statusRef.current === 'idle' && now - j.reconnect > wait) {
        j.reconnect = now;
        j.tries++;
        addLog(`Background: reconnecting (try ${j.tries})`);
        void watch.connect().catch(() => {});
      }
      return;
    }
    // Leave the first seconds after connecting to the on-connect work.
    if (now - j.connectedAt < 20000) return;
    // Also right after midnight, so the weekday on the watch stays right.
    if (now - j.weather > 3 * 3600000 || new Date(j.weather).getDate() !== new Date(now).getDate()) {
      j.weather = now;
      if (AppState.currentState !== 'active') addLog('Background: weather update');
      void sendWeatherRef.current('scheduled');
    }
    if (now - j.calendar > 30 * 60000) {
      j.calendar = now;
      if (AppState.currentState !== 'active') addLog('Background: calendar sync');
      void syncCalendarRef.current('scheduled');
    }
    // Keep the watch clock right without the laptop: checked soon after every
    // connection and every 6 hours, corrected when more than 10 s out.
    if (now - j.clock > 6 * 3600000) {
      j.clock = now;
      void guardClock([0]);
    }
    if (optsRef.current.bgSync && now - j.pull > 3 * 3600000) {
      j.pull = now;
      if (AppState.currentState !== 'active') addLog('Background: pulling history');
      pullRef.current();
    }
    faceApply.current?.();
  }), [watch]);

  // ------------------------------------------------------------- walks

  const [walks, setWalks] = useState<X.Walk[]>([]);
  const [walkNow, setWalkNow] = useState<X.WalkStatus | null>(null);
  const reloadWalks = useCallback(() => {
    void X.listWalks(10).then(setWalks).catch(() => {});
  }, []);
  useEffect(() => {
    reloadWalks();
    void X.walkStatus().then(setWalkNow).catch(() => {});
  }, [reloadWalks]);
  useEffect(() => {
    if (!walkNow?.active) return;
    const id = setInterval(() => void X.walkStatus().then(setWalkNow).catch(() => {}), 1000);
    return () => clearInterval(id);
  }, [walkNow?.active]);
  const toggleWalk = useCallback(async () => {
    try {
      if (walkNow?.active) {
        await X.stopWalk();
        addLog('Walk saved');
        setWalkNow(await X.walkStatus());
        reloadWalks();
        return;
      }
      if (!(await X.locationPermission())) {
        addLog('Walk tracking needs location permission');
        return;
      }
      await X.startWalk();
      addLog('Walk started');
      setTimeout(() => void X.walkStatus().then(setWalkNow), 500);
    } catch (e: any) {
      addLog(`Walk: ${e?.message ?? e}`);
    }
  }, [addLog, reloadWalks, walkNow?.active]);

  const drift =
    watchTime && watchTimeAt
      ? Math.round((watchTimeAt - watchTime.getTime()) / 1000)
      : null;

  return (
    <SafeAreaView style={s.root} edges={['top', 'bottom', 'left', 'right']}>
      <StatusBar barStyle={theme.dark ? 'light-content' : 'dark-content'} />
      <View style={s.header}>
        <View style={{flex: 1}}>
          <Text style={s.kicker}>
            {new Date().toLocaleDateString(undefined, {weekday: 'long', day: 'numeric', month: 'long'})}
          </Text>
          <Text style={s.title}>{TAB_TITLES[tab]}</Text>
        </View>
        <TouchableOpacity
          style={[s.pill, ready && s.pillOn]}
          disabled={status === 'scanning' || status === 'connecting'}
          onPress={() => (ready ? watch.disconnect() : watch.connect())}>
          {status === 'scanning' || status === 'connecting' ? (
            <ActivityIndicator size="small" color={theme.accent} />
          ) : (
            <View style={[s.pillDot, {backgroundColor: ready ? theme.good : theme.dim}]} />
          )}
          <Text style={s.pillText}>
            {ready ? `Watch${battery != null ? ` · ${battery}%` : ''}`
              : status === 'scanning' || status === 'connecting' ? 'Connecting' : 'Connect'}
          </Text>
        </TouchableOpacity>
      </View>
      <ScrollView key={tab} contentContainerStyle={s.scroll}>

        {ringing ? (
          <TouchableOpacity style={s.ringBanner} onPress={stopFindPhone}>
            <Text style={s.ringTitle}>Your watch is looking for this phone</Text>
            <Text style={s.ringAction}>Tap here when you have found it</Text>
          </TouchableOpacity>
        ) : null}

        {tab === 'today' ? (
          <>
          {/* --------------------------------------------------- dashboard */}
          <View style={s.hero}>
            <View style={{alignItems: 'center', justifyContent: 'center'}}>
              <RingStack
                size={232}
                stroke={15}
                track={theme.cardAlt}
                rings={[
                  {progress: dash.steps / goals.steps, color: theme.steps},
                  {progress: dash.kcal / goals.kcal, color: theme.calories},
                  {progress: dash.activeMin / goals.active, color: theme.active},
                ]}
              />
              <View style={s.ringCenter} pointerEvents="none">
                <Text style={s.ringValue}>{dash.steps.toLocaleString()}</Text>
                <Text style={s.ringUnit}>steps</Text>
              </View>
            </View>
            <View style={s.legend}>
              <Legend theme={theme} color={theme.steps} label="Steps"
                value={dash.steps.toLocaleString()} goal={goals.steps.toLocaleString()} />
              <Legend theme={theme} color={theme.calories} label="Calories"
                value={`${Math.round(dash.kcal)}`} goal={`${goals.kcal} kcal`} />
              <Legend theme={theme} color={theme.active} label="Active"
                value={`${dash.activeMin}`} goal={`${goals.active} min`} />
            </View>
            <Text style={s.heroFoot}>
              {ready && today ? 'Live from the watch'
                : dash.at ? `Last synced ${new Date(dash.at).toLocaleString(undefined,
                  {weekday: 'short', hour: '2-digit', minute: '2-digit'})}`
                  : 'Connect the watch to see today'}
            </Text>
          </View>

          <View style={s.tileGrid}>
            <Tile theme={theme} color={theme.heart} label="Heart rate"
              value={dash.bpm != null ? String(dash.bpm) : '—'} unit="bpm"
              sub={dash.bpmAt ? `at ${pad(dash.bpmAt.getHours())}:${pad(dash.bpmAt.getMinutes())}` : 'no reading yet'}
              onPress={() => setTab('health')} />
            <Tile theme={theme} color={theme.sleep} label="Sleep"
              value={dash.sleepMin != null ? `${Math.floor(dash.sleepMin / 60)}h ${pad(dash.sleepMin % 60)}m` : '—'}
              sub={dash.sleepMin != null ? 'last night' : 'wear it overnight'}
              onPress={() => setTab('health')} />
            <Tile theme={theme} color={theme.steps} label="Distance"
              value={(dash.distanceM / 1000).toFixed(2)} unit="km" sub="today" />
            <Tile theme={theme} color={theme.good} label="Watch battery"
              value={dash.battery != null ? String(dash.battery) : '—'} unit="%"
              sub={ready ? 'connected' : 'last known'} onPress={() => setTab('watch')} />
            <Tile theme={theme} color={theme.weather} label="Weather"
              value={forecast ? `${forecast.days[0].current}°` : '—'}
              sub={forecast ? `${forecast.place.name} · ${W.wmoLabel(forecast.days[0].wmo)}` : 'set your city'} />
            <Tile theme={theme} color={theme.accent} label="Next alarm"
              value={nextAlarm ? `${pad(nextAlarm.when.getHours())}:${pad(nextAlarm.when.getMinutes())}` : '—'}
              sub={nextAlarm ? nextAlarm.label : 'none set'} onPress={() => setTab('watch')} />
          </View>


          {/* ----------------------------------------------------- weather */}
          <View style={[s.hero, {alignItems: 'stretch'}]}>
            <SectionTitle theme={theme} color={theme.weather} title="Weather"
              right={forecast ? `Updated ${pad(new Date(forecast.fetchedAt).getHours())}:` +
                `${pad(new Date(forecast.fetchedAt).getMinutes())}` : undefined} />
            {forecast ? (
              <>
                <View style={{flexDirection: 'row', alignItems: 'center', marginTop: 10}}>
                  <View style={{flex: 1}}>
                    <Text style={[s.bigNumber, {fontSize: 60, color: theme.text}]}>
                      {forecast.days[0].current}°
                    </Text>
                    <Text style={[s.eventTitle, {marginTop: 0}]}>{W.wmoLabel(forecast.days[0].wmo)}</Text>
                    <Text style={s.dim} numberOfLines={1}>
                      {[forecast.place.name, forecast.place.country].filter(Boolean).join(', ')}
                      {'  ·  '}H {forecast.days[0].max}°  L {forecast.days[0].min}°
                    </Text>
                    <Text style={s.dim} numberOfLines={1}>
                      Feels {forecast.feelsLike}° · humidity {forecast.humidity}% · wind {forecast.windKmh} km/h
                    </Text>
                  </View>
                  <View style={s.weatherIcon}>
                    <Text style={{fontSize: 52, color: theme.weather}}>
                      {weatherGlyph(forecast.days[0].wmo)}
                    </Text>
                  </View>
                </View>
                <View style={s.forecastRow}>
                  {forecast.days.map((d, i) => (
                    <View key={i} style={{flex: 1, alignItems: 'center'}}>
                      <Text style={{color: i === 0 ? theme.text : theme.dim, fontSize: 12, fontWeight: '700'}}>
                        {i === 0 ? 'Today' : new Date(forecast.fetchedAt + i * 86400000)
                          .toLocaleDateString(undefined, {weekday: 'short'})}
                      </Text>
                      <Text style={{fontSize: 22, color: theme.weather, marginVertical: 6}}>
                        {weatherGlyph(d.wmo)}
                      </Text>
                      <Text style={{color: theme.text, fontWeight: '800'}}>{d.max}°</Text>
                      <Text style={{color: theme.dim, fontSize: 12, fontWeight: '600'}}>{d.min}°</Text>
                    </View>
                  ))}
                </View>
              </>
            ) : (
              <EmptyState theme={theme} color={theme.weather} glyph="☀"
                title={city.trim() ? 'No forecast yet' : 'Add your city'}
                text={city.trim() ? 'Tap Refresh to get the forecast.'
                  : 'Type your city below to see the forecast here and on your watch.'} />
            )}
            {weatherError ? (
              <Text style={{color: theme.warn, marginTop: 8, fontWeight: '600'}}>{weatherError}</Text>
            ) : null}
            <Row>
              <Button theme={theme} label={weatherBusy ? 'Loading…' : 'Refresh'}
                disabled={weatherBusy || !city.trim()}
                onPress={() => void sendWeather('refresh', false)} />
              <Button theme={theme} tone="primary" label="Send to watch"
                disabled={!ready || weatherBusy || !city.trim()}
                onPress={() => void sendWeather('manual')} />
            </Row>
          </View>

          <Group theme={theme} title="Weather settings"
            note="Open-Meteo, free and without an account. Sent to the watch on connect and every 3 hours.">
            <View style={{flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14,
              paddingVertical: 8}}>
              <RowIcon color={theme.weather} glyph="⌂" />
              <TextInput
                value={city}
                onChangeText={t => {
                  setCity(t);
                  if (prefsLoaded.current) W.savePref('weatherCity', t.trim() || null);
                }}
                onSubmitEditing={() => void sendWeather('city changed', ready)}
                returnKeyType="search"
                placeholder="Your city, e.g. Pune"
                placeholderTextColor={theme.dim}
                autoCapitalize="words"
                style={{flex: 1, color: theme.text, fontSize: 15, fontWeight: '600', paddingVertical: 8}}
              />
            </View>
            <View style={{height: StyleSheet.hairlineWidth, backgroundColor: theme.line, marginLeft: 60}} />
            <View style={{padding: 14}}>
              <Segmented theme={theme} value={fahrenheit ? 'F' : 'C'}
                options={[['C', 'Celsius °C'], ['F', 'Fahrenheit °F']]}
                onChange={u => {
                  setFahrenheit(u === 'F');
                  W.savePref('weatherUnit', u);
                }} />
            </View>
          </Group>

          {/* ---------------------------------------------------- activity */}
          <View style={[s.hero, {alignItems: 'stretch'}]}>
            <SectionTitle theme={theme} color={theme.steps} title="Activity"
              right={todayAt ? `Updated ${pad(new Date(todayAt).getHours())}:${pad(new Date(todayAt).getMinutes())}` : undefined} />
            <WeekChart theme={theme} week={week} goal={goals.steps} />
            {sportRows.length ? (
              <>
                <StepChart theme={theme} rows={sportRows} />
                <View style={s.statRow}>
                  <MiniStat theme={theme} label="STEPS" value={totals.steps.toLocaleString()} />
                  <MiniStat theme={theme} label="KM" value={totals.km.toFixed(1)} />
                  <MiniStat theme={theme} label="KCAL" value={`${Math.round(totals.kcal)}`} />
                </View>
                <Text style={[s.dim, {marginTop: 8}]}>
                  {sportRows.length} record{sportRows.length === 1 ? '' : 's'} stored on this phone
                  {archived.length ? `, ${archived.length} from an old CSV` : ''}
                  {counts ? ` · ${counts.sport} still on the watch` : ''}.
                </Text>
              </>
            ) : (
              <EmptyState theme={theme} color={theme.steps} glyph="↗"
                title="No step history yet"
                text={ready ? 'Pull history to see your activity through the day.'
                  : 'Connect the watch, then pull history.'} />
            )}
            <Row>
              <Button theme={theme} label="Refresh today" disabled={!ready}
                onPress={() => watch.send(P.get(P.CLS.today))} />
              <Button theme={theme} tone="primary" label={pulling ? 'Pulling…' : 'Pull history'}
                disabled={!ready || pulling} onPress={pullData} />
            </Row>
          </View>

          {sportRows.length ? (
            <Group theme={theme} title="Recent activity">
              {sportRows.slice(-5).reverse().map((r, i, all) => {
                const d = P.recordDate(r.timestamp);
                return (
                  <ListRow key={r.timestamp} theme={theme} color={theme.steps} glyph="↗"
                    title={`${r.steps.toLocaleString()} steps`}
                    sub={`${r.distanceM} m · ${r.caloriesKcal.toFixed(1)} kcal`}
                    value={`${d.toDateString() === new Date().toDateString() ? ''
                      : d.toLocaleDateString(undefined, {day: 'numeric', month: 'short'}) + ' '}` +
                      `${pad(d.getHours())}:${pad(d.getMinutes())}`}
                    last={i === all.length - 1} />
                );
              })}
            </Group>
          ) : null}

          {/* ---------------------------------------------------- calendar */}
          <Group theme={theme} title="Up next"
            note={`Your next ${P.CALENDAR_MAX} events go to the watch's Calendar app on connect and every 30 minutes.`}>
            {!calAccess ? (
              <ListRow theme={theme} color={theme.accent} glyph="⚙" title="Allow calendar access"
                sub="So your events can reach the watch" chevron
                onPress={() => void syncCalendar('manual', true)} />
            ) : null}
            {calEvents && calEvents.length ? calEvents.slice(0, 5).map((e, i) => (
              <View key={i}>
                <View style={{flexDirection: 'row', alignItems: 'center', gap: 12,
                  paddingHorizontal: 14, paddingVertical: 12}}>
                  <View style={s.dateBlock}>
                    <Text style={{color: theme.accent, fontSize: 11, fontWeight: '800'}}>
                      {e.start.toLocaleDateString(undefined, {weekday: 'short'}).toUpperCase()}
                    </Text>
                    <Text style={{color: theme.text, fontSize: 20, fontWeight: '800', marginTop: -2}}>
                      {e.start.getDate()}
                    </Text>
                  </View>
                  <View style={{flex: 1}}>
                    <Text style={{color: theme.text, fontSize: 15, fontWeight: '700'}} numberOfLines={1}>
                      {e.title || '(no title)'}
                    </Text>
                    <Text style={{color: theme.dim, fontSize: 12, marginTop: 2}} numberOfLines={1}>
                      {e.start.toLocaleDateString(undefined, {month: 'short', day: 'numeric'})}
                      {' · '}{e.allDay ? 'All day' : `${pad(e.start.getHours())}:${pad(e.start.getMinutes())}`}
                      {e.location ? ` · ${e.location}` : ''}
                    </Text>
                  </View>
                </View>
                <View style={{height: StyleSheet.hairlineWidth, backgroundColor: theme.line, marginLeft: 70}} />
              </View>
            )) : calAccess ? (
              <View style={{paddingHorizontal: 14, paddingVertical: 16}}>
                <Text style={s.dim}>{calEvents ? 'Nothing coming up.' : 'Sync to see your events.'}</Text>
              </View>
            ) : null}
            <ListRow theme={theme} color={theme.accent} glyph="↻"
              title={calBusy ? 'Syncing…' : 'Sync to watch'}
              sub={calSentAt ? `Last sent ${pad(new Date(calSentAt).getHours())}:${pad(new Date(calSentAt).getMinutes())}`
                : calEvents && calEvents.length > 5 ? `+ ${calEvents.length - 5} more events` : 'Not sent yet'}
              chevron disabled={!ready || calBusy}
              onPress={() => void syncCalendar('manual', true)} last />
          </Group>
          </>
        ) : null}

        {tab === 'health' ? (
          <>
          {/* ------------------------------------------------------ trends */}
          <View style={[s.hero, {alignItems: 'stretch'}]}>
            <SectionTitle theme={theme} color={theme.steps} title="Trends" />
            <View style={{marginTop: 12}}>
              <Segmented theme={theme} value={trendDays}
                options={[['7', 'Week'], ['30', 'Month']]} onChange={setTrendDays} />
            </View>
            {(() => {
              const n = Number(trendDays);
              const sum = I.summary(dayTotals, n);
              const hr = I.restingHeart(heartRows, n);
              const sl = I.sleepByNight(sleepNights, n);
              const hrVals = hr.filter(h => h.bpm != null).map(h => h.bpm as number);
              const slVals = sl.filter(x => x.min > 0).map(x => x.min);
              return (
                <>
                  <View style={{flexDirection: 'row', alignItems: 'flex-end', marginTop: 16}}>
                    <View style={{flex: 1}}>
                      <Text style={s.tileLabel}>STEPS · {n === 7 ? 'LAST 7 DAYS' : 'LAST 30 DAYS'}</Text>
                      <Text style={[s.bigNumber, {fontSize: 34, color: theme.text}]}>
                        {sum.total.toLocaleString()}
                      </Text>
                      <Text style={s.dim}>avg {sum.avg.toLocaleString()} on {sum.activeDays} active day{sum.activeDays === 1 ? '' : 's'}</Text>
                    </View>
                    {sum.change != null ? (
                      <View style={[s.changePill, {backgroundColor: (sum.change >= 0 ? theme.good : theme.heart) + '22'}]}>
                        <Text style={{color: sum.change >= 0 ? theme.good : theme.heart, fontWeight: '800'}}>
                          {sum.change >= 0 ? '▲' : '▼'} {Math.abs(sum.change)}%
                        </Text>
                      </View>
                    ) : null}
                  </View>
                  <Bars theme={theme} color={theme.steps} goal={goals.steps}
                    values={sum.days.map(d => d.steps)} labels={sum.days.map(d => d.day)} />
                  {sum.change != null ? (
                    <Text style={s.dim}>
                      {sum.change >= 0 ? `${sum.change}% more` : `${Math.abs(sum.change)}% fewer`} steps than the
                      {n === 7 ? ' week' : ' 30 days'} before.
                    </Text>
                  ) : null}

                  <View style={s.trendSplit}>
                    <View style={{flex: 1}}>
                      <Text style={s.tileLabel}>RESTING HEART</Text>
                      <Text style={[s.heroStatValue, {color: theme.heart}]}>
                        {hrVals.length ? `${Math.round(hrVals.reduce((a, b) => a + b, 0) / hrVals.length)} bpm` : '—'}
                      </Text>
                      <Bars theme={theme} color={theme.heart} small
                        values={hr.map(h => h.bpm ?? 0)} labels={hr.map(h => h.day)} />
                    </View>
                    <View style={{width: 14}} />
                    <View style={{flex: 1}}>
                      <Text style={s.tileLabel}>SLEEP</Text>
                      <Text style={[s.heroStatValue, {color: theme.sleep}]}>
                        {slVals.length ? (() => {
                          const m = Math.round(slVals.reduce((a, b) => a + b, 0) / slVals.length);
                          return `${Math.floor(m / 60)}h ${pad(m % 60)}m`;
                        })() : '—'}
                      </Text>
                      <Bars theme={theme} color={theme.sleep} small
                        values={sl.map(x => x.min)} labels={sl.map(x => x.day)} />
                    </View>
                  </View>
                </>
              );
            })()}
          </View>

          {/* ---------------------------------------------- streaks & badges */}
          {(() => {
            const st = I.streaks(dayTotals, goals.steps);
            const list = I.badges(dayTotals, st, sleepNights, goals.steps);
            return (
              <View style={[s.hero, {alignItems: 'stretch'}]}>
                <SectionTitle theme={theme} color={theme.calories} title="Streaks & badges"
                  right={`${list.filter(b => b.earned).length} of ${list.length}`} />
                <View style={s.statRow}>
                  <MiniStat theme={theme} label="STREAK" value={`${st.current}d`} />
                  <MiniStat theme={theme} label="BEST" value={`${st.best}d`} />
                  <MiniStat theme={theme} label="GOAL DAYS" value={`${st.goalDays}`} />
                </View>
                <Text style={[s.dim, {marginTop: 8}]}>
                  {st.bestDay ? `Best day: ${st.bestDay.steps.toLocaleString()} steps on ` +
                    `${st.bestDay.day.toLocaleDateString(undefined, {day: 'numeric', month: 'short'})}. ` : ''}
                  {st.totalSteps ? `${st.totalSteps.toLocaleString()} steps recorded in all.` : 'Badges unlock as your history grows.'}
                </Text>
                <View style={s.badgeGrid}>
                  {list.map(b => (
                    <View key={b.id} style={[s.badge, !b.earned && {opacity: 0.4}]}>
                      <View style={[s.badgeIcon, {backgroundColor: b.earned ? theme.calories + '2e' : theme.cardAlt}]}>
                        <Text style={{fontSize: 20, color: b.earned ? theme.calories : theme.dim}}>
                          {(b.earned ? '★' : '☆') + '\uFE0E'}
                        </Text>
                      </View>
                      <Text style={s.badgeTitle} numberOfLines={1}>{b.title}</Text>
                      <Text style={s.badgeDetail} numberOfLines={2}>{b.detail}</Text>
                    </View>
                  ))}
                </View>
              </View>
            );
          })()}

          {/* --------------------------------------------------------- walks */}
          <View style={[s.hero, {alignItems: 'stretch'}]}>
            <SectionTitle theme={theme} color={theme.active} title="Walks"
              right={walks.length ? `${walks.length} recorded` : undefined} />
            {walkNow?.active ? (
              (() => {
                const secs = Math.max(0, Math.round((Date.now() - walkNow.startedAt) / 1000));
                const km = walkNow.distanceM / 1000;
                return (
                  <>
                    <View style={[s.statRow, {marginTop: 12}]}>
                      <MiniStat theme={theme} label="KM" value={km.toFixed(2)} />
                      <MiniStat theme={theme} label="TIME" value={`${Math.floor(secs / 60)}:${pad(secs % 60)}`} />
                      <MiniStat theme={theme} label="PACE" value={paceLabel(secs, walkNow.distanceM)} />
                    </View>
                    <Text style={[s.dim, {marginTop: 8}]}>
                      Recording with the phone's GPS - keep going, the screen can be off.
                      {walkNow.error ? ` (${walkNow.error})` : ''}
                    </Text>
                  </>
                );
              })()
            ) : walks.length === 0 ? (
              <Text style={[s.dim, {marginTop: 8}]}>
                Record a walk with the phone's GPS. The route, distance and pace are kept, with your
                watch's steps and heart rate for that time.
              </Text>
            ) : null}
            <Row>
              <Button theme={theme} tone="primary"
                label={walkNow?.active ? 'Stop and save' : 'Start a walk'}
                onPress={() => void toggleWalk()} />
            </Row>
          </View>

          {walks.length ? (
            <Group theme={theme} title="Recent walks">
              {walks.slice(0, 5).map((w, i, all) => {
                const secs = Math.max(1, Math.round((w.end - w.start) / 1000));
                const steps = sportRows
                  .filter(r => {
                    const t = P.recordDate(r.timestamp).getTime();
                    return t >= w.start && t <= w.end + 30 * 60000;
                  })
                  .reduce((n, r) => n + r.steps, 0);
                const bpms = heartRows
                  .map(r => ({t: P.recordDate(r.timestamp).getTime(), bpm: r.bpm}))
                  .filter(r => r.t >= w.start && r.t <= w.end && r.bpm > 0)
                  .map(r => r.bpm);
                return (
                  <View key={w.id}>
                    <View style={{flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14}}>
                      <RouteView theme={theme} points={w.points} />
                      <View style={{flex: 1}}>
                        <Text style={{color: theme.text, fontSize: 16, fontWeight: '700'}}>
                          {(w.distanceM / 1000).toFixed(2)} km · {Math.floor(secs / 60)} min
                        </Text>
                        <Text style={{color: theme.dim, fontSize: 12, marginTop: 2}}>
                          {new Date(w.start).toLocaleDateString(undefined, {weekday: 'short', day: 'numeric', month: 'short'})}{' '}
                          {pad(new Date(w.start).getHours())}:{pad(new Date(w.start).getMinutes())} · pace {paceLabel(secs, w.distanceM)}
                        </Text>
                        <Text style={{color: theme.dim, fontSize: 12, marginTop: 2}}>
                          {steps ? `${steps.toLocaleString()} steps` : 'steps after the next pull'}
                          {bpms.length ? ` · avg ${Math.round(bpms.reduce((a, b) => a + b, 0) / bpms.length)} bpm` : ''}
                        </Text>
                      </View>
                      <TouchableOpacity style={s.iconButton}
                        onPress={() => void X.deleteWalk(w.id).then(reloadWalks)}>
                        <Text style={{color: theme.dim, fontSize: 16, fontWeight: '700'}}>✕</Text>
                      </TouchableOpacity>
                    </View>
                    {i < all.length - 1 ? (
                      <View style={{height: StyleSheet.hairlineWidth, backgroundColor: theme.line, marginLeft: 14}} />
                    ) : null}
                  </View>
                );
              })}
            </Group>
          ) : null}

          {/* ----------------------------------------------- heart rate hero */}
          <View style={[s.hero, {alignItems: 'stretch'}]}>
            <SectionTitle theme={theme} color={theme.heart} title="Heart rate"
              right={hrReadings.length ? `${hrReadings[0].when.toLocaleDateString(undefined,
                {day: 'numeric', month: 'short'})} ${pad(hrReadings[0].when.getHours())}:` +
                `${pad(hrReadings[0].when.getMinutes())}` : undefined} />
            {hrReadings.length ? (
              <>
                <View style={{flexDirection: 'row', alignItems: 'center', marginTop: 10}}>
                  <View style={{flexDirection: 'row', alignItems: 'baseline', gap: 6, flex: 1}}>
                    <Text style={[s.bigNumber, {fontSize: 56, color: theme.heart}]}>
                      {hrReadings[0].bpm}
                    </Text>
                    <Text style={s.bigUnit}>bpm</Text>
                  </View>
                  <ZonePill theme={theme} bpm={hrReadings[0].bpm} />
                </View>
                <HeartChart theme={theme} readings={hrReadings.slice(0, 24).reverse()} />
                <View style={s.statRow}>
                  <MiniStat theme={theme} label="MIN" value={hrToday ? `${hrToday.min}` : '—'} />
                  <MiniStat theme={theme} label="AVG" value={hrToday ? `${hrToday.avg}` : '—'} />
                  <MiniStat theme={theme} label="MAX" value={hrToday ? `${hrToday.max}` : '—'} />
                  <MiniStat theme={theme} label="READINGS" value={hrToday ? `${hrToday.count}` : '0'} />
                </View>
                <Text style={[s.dim, {marginTop: 8}]}>Today's range, in bpm.</Text>
              </>
            ) : (
              <EmptyState theme={theme} color={theme.heart} glyph="♥"
                title="No readings yet"
                text={ready ? 'Turn on automatic measuring below, or measure on the watch.'
                  : 'Connect the watch to read its heart-rate history.'} />
            )}
            <View style={{flexDirection: 'row', marginTop: 12}}>
              <Button theme={theme} label="Read now" disabled={!ready}
                onPress={() => watch.send(P.get(P.CLS.heartRate))} />
            </View>
          </View>

          {hrReadings.length > 1 ? (
            <Group theme={theme} title="Recent readings">
              {hrReadings.slice(0, 6).map((r, i) => (
                <ListRow key={r.timestamp} theme={theme} color={theme.heart} glyph="♥"
                  title={`${r.bpm} bpm`}
                  sub={r.when.toDateString() === new Date().toDateString() ? 'Today'
                    : r.when.toLocaleDateString(undefined, {weekday: 'short', day: 'numeric', month: 'short'})}
                  value={`${pad(r.when.getHours())}:${pad(r.when.getMinutes())}`}
                  right={<ZonePill theme={theme} bpm={r.bpm} small />}
                  last={i === Math.min(5, hrReadings.length - 1)} />
              ))}
            </Group>
          ) : null}

          <Group theme={theme} title="Heart-rate settings">
            <View style={{padding: 14}}>
              <Text style={{color: theme.text, fontSize: 15, fontWeight: '600'}}>Measure automatically</Text>
              <Text style={{color: theme.dim, fontSize: 12, marginTop: 2}}>
                {hrInterval == null ? 'Connect to read' : hrInterval ? `Every ${hrInterval} minutes` : 'Off'}
              </Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false}
                contentContainerStyle={{gap: 8, paddingTop: 12}}>
                {[0, 5, 10, 15, 30, 45, 60].map(m => {
                  const on = hrInterval === m;
                  return (
                    <TouchableOpacity key={m} disabled={!ready}
                      style={[s.alarmChip, on && s.alarmChipOn, !ready && s.disabled]}
                      onPress={() => {
                        watch.send(P.setHrFrequency(m));
                        watch.send(P.get(P.CLS.hrFrequency));
                        addLog(m ? `Heart rate every ${m} min` : 'Automatic heart rate off');
                      }}>
                      <Text style={[s.alarmChipText, on && {color: '#fff'}]}>{m ? `${m} min` : 'Off'}</Text>
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>
            </View>
            <View style={{height: StyleSheet.hairlineWidth, backgroundColor: theme.line, marginLeft: 14}} />
            <ListRow theme={theme} color={theme.heart} glyph="!" title="Heart-rate alarm"
              sub="The watch buzzes outside the limits"
              right={<Toggle theme={theme} on={!!hrAlarm?.enabled} disabled={!ready || !hrAlarm}
                onChange={() => {
                  if (!hrAlarm) return;
                  watch.send(P.setHrAlarm({...hrAlarm, enabled: !hrAlarm.enabled}));
                  watch.send(P.get(P.CLS.hrAlarm));
                }} />} />
            <Stepper theme={theme} color={theme.active} glyph="↓" label="Low limit"
              value={alarmLow ? `${alarmLow} bpm` : '—'}
              onMinus={() => setAlarmLow(v => String(Math.max(30, (Number(v) || 50) - 5)))}
              onPlus={() => setAlarmLow(v => String(Math.min(150, (Number(v) || 50) + 5)))} />
            <Stepper theme={theme} color={theme.calories} glyph="↑" label="High limit"
              value={alarmHigh ? `${alarmHigh} bpm` : '—'}
              onMinus={() => setAlarmHigh(v => String(Math.max(80, (Number(v) || 180) - 5)))}
              onPlus={() => setAlarmHigh(v => String(Math.min(220, (Number(v) || 180) + 5)))} last />
            <View style={{padding: 14, paddingTop: 4}}>
              <Button theme={theme} tone="primary" label="Save limits"
                disabled={!ready || !hrAlarm}
                onPress={() => {
                  const low = Number(alarmLow);
                  const high = Number(alarmHigh);
                  if (!Number.isInteger(low) || !Number.isInteger(high) ||
                      low < 30 || high > 220 || low >= high) {
                    addLog('Limits must be whole bpm, 30-220, low below high');
                    return;
                  }
                  watch.send(P.setHrAlarm({low, high, enabled: hrAlarm?.enabled ?? true}));
                  watch.send(P.get(P.CLS.hrAlarm));
                  addLog(`Heart-rate limits ${low}-${high} bpm`);
                }} />
            </View>
          </Group>

          {/* ---------------------------------------------------- sleep hero */}
          <View style={[s.hero, {alignItems: 'stretch'}]}>
            <SectionTitle theme={theme} color={theme.sleep} title="Sleep"
              right={lastNight ? lastNight.start.toLocaleDateString(undefined,
                {weekday: 'short', day: 'numeric', month: 'short'}) : undefined} />
            {lastNight ? (
              <>
                <View style={{flexDirection: 'row', alignItems: 'center', gap: 18, marginTop: 14}}>
                  <View style={{alignItems: 'center', justifyContent: 'center'}}>
                    <Ring size={112} stroke={12} track={theme.cardAlt} color={theme.sleep}
                      progress={lastNight.totalMin / SLEEP_GOAL_MIN} />
                    <View style={s.ringCenter} pointerEvents="none">
                      <Text style={{color: theme.text, fontSize: 20, fontWeight: '800'}}>
                        {Math.round(lastNight.totalMin / SLEEP_GOAL_MIN * 100)}%
                      </Text>
                      <Text style={{color: theme.dim, fontSize: 11, fontWeight: '600'}}>of 8h</Text>
                    </View>
                  </View>
                  <View style={{flex: 1}}>
                    <View style={{flexDirection: 'row', alignItems: 'baseline', gap: 3}}>
                      <Text style={[s.bigNumber, {color: theme.sleep}]}>{Math.floor(lastNight.totalMin / 60)}</Text>
                      <Text style={s.bigUnit}>h</Text>
                      <Text style={[s.bigNumber, {color: theme.sleep}]}>{pad(lastNight.totalMin % 60)}</Text>
                      <Text style={s.bigUnit}>m</Text>
                    </View>
                    <Text style={s.dim}>
                      {sleepQuality(lastNight)}
                    </Text>
                  </View>
                </View>
                <StageBar theme={theme} deep={lastNight.deepMin} light={lastNight.lightMin}
                  awake={lastNight.awakeMin} />
                <View style={s.statRow}>
                  <MiniStat theme={theme} label="BEDTIME"
                    value={`${pad(lastNight.start.getHours())}:${pad(lastNight.start.getMinutes())}`} />
                  <MiniStat theme={theme} label="WOKE"
                    value={`${pad(lastNight.end.getHours())}:${pad(lastNight.end.getMinutes())}`} />
                  <MiniStat theme={theme} label="DEEP"
                    value={`${Math.round(lastNight.deepMin / Math.max(1, lastNight.totalMin) * 100)}%`} />
                </View>
              </>
            ) : (
              <EmptyState theme={theme} color={theme.sleep} glyph="☾"
                title="No nights recorded yet"
                text={autoSleepOn === false ? 'Turn on automatic sleep below, then wear the watch overnight.'
                  : 'Wear the watch overnight, then pull history in the morning.'} />
            )}
          </View>

          {sleepNights.length > 1 ? (
            <Group theme={theme} title="Earlier nights">
              {sleepNights.slice(-8, -1).reverse().map((n, i, all) => (
                <View key={i}>
                  <View style={{flexDirection: 'row', alignItems: 'center', gap: 12,
                    paddingHorizontal: 14, paddingVertical: 12}}>
                    <View style={{width: 64}}>
                      <Text style={{color: theme.text, fontWeight: '700'}}>
                        {n.start.toLocaleDateString(undefined, {weekday: 'short'})}
                      </Text>
                      <Text style={{color: theme.dim, fontSize: 12}}>
                        {n.start.toLocaleDateString(undefined, {day: 'numeric', month: 'short'})}
                      </Text>
                    </View>
                    <View style={{flex: 1}}>
                      <StageBar theme={theme} deep={n.deepMin} light={n.lightMin}
                        awake={n.awakeMin} compact />
                    </View>
                    <Text style={{color: theme.text, fontWeight: '700', minWidth: 58, textAlign: 'right'}}>
                      {Math.floor(n.totalMin / 60)}h {pad(n.totalMin % 60)}m
                    </Text>
                  </View>
                  {i < all.length - 1 ? (
                    <View style={{height: StyleSheet.hairlineWidth, backgroundColor: theme.line, marginLeft: 14}} />
                  ) : null}
                </View>
              ))}
            </Group>
          ) : null}

          <Group theme={theme} title="Sleep settings">
            <ListRow theme={theme} color={theme.sleep} glyph="◑" title="Automatic sleep"
              sub={autoSleepOn == null ? 'Connect to read' : autoSleepOn ? 'The watch tracks sleep by itself' : 'Off - no sleep is recorded'}
              right={<Toggle theme={theme} on={!!autoSleepOn} disabled={!ready || autoSleepOn == null}
                onChange={() => {
                  watch.send(P.setSwitch(P.SWITCH.autoSleep, !autoSleepOn));
                  watch.send(P.get(P.CLS.switches));
                  addLog(`Automatic sleep ${autoSleepOn ? 'off' : 'on'}`);
                }} />} />
            <ListRow theme={theme} color={theme.sleep} glyph="☾" title="Sleep window"
              sub="Sleep is only detected inside it"
              value={sleep ? `${pad(sleep.startHour)}:${pad(sleep.startMinute)} – ` +
                `${pad(sleep.endHour)}:${pad(sleep.endMinute)}` : '—'} />
            <ListRow theme={theme} color={theme.sleep} glyph="↻" title="Pull sleep data"
              sub={counts ? (counts.sleep > 3000 ? `Watch count looks wrong (${counts.sleep}) - wear it overnight`
                : `${counts.sleep} record${counts.sleep === 1 ? '' : 's'} on the watch`) : 'Steps, sleep and heart rate'}
              chevron disabled={!ready || pulling} value={pulling ? 'Pulling…' : undefined}
              onPress={pullData} last />
          </Group>
          </>
        ) : null}

        {tab === 'watch' ? (
          <>
          {/* ------------------------------------------------- watch hero */}
          <View style={s.hero}>
            <View style={{flexDirection: 'row', alignItems: 'center', gap: 18, alignSelf: 'stretch'}}>
              <WatchGlyph theme={theme} time={watchTime ?? new Date()} on={ready} />
              <View style={{flex: 1}}>
                <Text style={s.tileLabel}>TITAN CONNECTED X</Text>
                <Text style={[s.eventTitle, {fontSize: 22}]}>
                  {ready ? 'Connected'
                    : status === 'scanning' ? 'Searching…'
                      : status === 'connecting' ? 'Connecting…' : 'Not connected'}
                </Text>
                <Text style={s.dim}>{serial ? `Serial ${serial}` : model ? `Appscomm ${model}` : 'Appscomm P01B'}</Text>
                <BatteryBar theme={theme} level={battery ?? cached?.battery ?? null} live={ready} />
              </View>
            </View>
            <View style={s.heroStats}>
              <View style={{flex: 1}}>
                <Text style={s.tileLabel}>WATCH TIME</Text>
                <Text style={s.heroStatValue}>{watchTime ? formatTime(watchTime) : '—'}</Text>
              </View>
              <View style={{flex: 1}}>
                <Text style={s.tileLabel}>DRIFT</Text>
                <Text style={[s.heroStatValue,
                  drift != null && Math.abs(drift) > 120 && {color: theme.warn}]}>
                  {drift == null ? '—' : `${drift > 0 ? '+' : ''}${drift}s`}
                </Text>
              </View>
            </View>
            {status === 'scanning' || status === 'connecting' ? (
              <ActivityIndicator color={theme.accent} style={{marginTop: 14}} />
            ) : (
              <View style={{alignSelf: 'stretch', flexDirection: 'row', marginTop: 4}}>
                <Button
                  theme={theme}
                  label={ready ? 'Disconnect' : 'Connect watch'}
                  tone={ready ? 'plain' : 'primary'}
                  onPress={() => (ready ? watch.disconnect() : watch.connect())}
                />
              </View>
            )}
            <View style={s.actionRow}>
              <RoundAction theme={theme} color={theme.accent} glyph="⟳" label="Sync time"
                disabled={!ready}
                onPress={() => {
                  watch.send(P.setTime());
                  watch.send(P.get(P.CLS.dateTime));
                  addLog('Sent phone time to watch');
                }} />
              <RoundAction theme={theme} color={theme.steps} glyph="↻" label="Refresh"
                disabled={!ready} onPress={refresh} />
              <RoundAction theme={theme} color={theme.active} glyph="◉" label="Find watch"
                disabled={!ready} onPress={findWatch} />
              <RoundAction theme={theme} color={theme.heart} glyph="♪" label={ringing ? 'Stop ring' : 'Ring phone'}
                active={ringing}
                onPress={() => {
                  if (ringing) {
                    stopFindPhone();
                  } else {
                    addLog('Testing find my phone');
                    startFindPhone();
                  }
                }} />
              <RoundAction theme={theme} color={theme.weather} glyph="◎" label="Camera"
                onPress={() => {
                  openCamera().then(ok => addLog(ok ? 'Camera open' : 'Could not open the camera'));
                }} />
            </View>
          </View>

          {/* ------------------------------------------------- watch faces */}
          <Card theme={theme}>
            <SectionTitle theme={theme} color={theme.accent} title="Watch face"
              right={surface ? `Face ${faceLabel(surface.backgroundStyle)}` : undefined} />
            <ScrollView horizontal showsHorizontalScrollIndicator={false}
              contentContainerStyle={{gap: 10, paddingVertical: 12}}>
              {FACE_ORDER.map(({value: n, label}) => {
                const active = surface ? sameFace(surface.backgroundStyle) === n : false;
                return (
                  <TouchableOpacity
                    key={n}
                    disabled={!ready}
                    style={[s.faceDial, active && s.faceDialOn, !ready && s.disabled]}
                    onPress={() => {
                      watch.send(P.setFace(n));
                      watch.send(P.get(P.CLS.surface));
                    }}>
                    {customPreviews[n] ? (
                      <Image source={{uri: `file://${customPreviews[n]}`}} style={s.faceDialImage} />
                    ) : CUSTOM_FACES.includes(n) ? (
                      <View style={[s.faceDialImage, s.faceEmpty]}><Text style={[s.faceEmptyText, {fontSize: 13}]}>Custom</Text></View>
                    ) : faceImage(n) ? <Image source={faceImage(n)} style={s.faceDialImage} />
                      : <View style={[s.faceDialImage, s.faceEmpty]}><Text style={s.faceEmptyText}>{n}</Text></View>}
                    <Text style={[s.faceDialNum, active && {color: theme.accent}]}>{label}</Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
            <Text style={s.dim}>{ready ? 'Tap a face to switch.' : 'Connect to switch faces.'}</Text>
          </Card>

          {/* ------------------------------------------------ photo faces */}
          <Card theme={theme}>
            <SectionTitle theme={theme} color="#f472b6" title="Photo watch face" />
            <View style={[s.faceProof, {marginTop: 14}]}>
              {photoFace ? (
                <Image
                  source={{uri: `file://${photoFace.previewPath}?v=${photoFace.crc}`}}
                  style={s.facePreview}
                />
              ) : (
                <View style={[s.facePreview, {alignItems: 'center', justifyContent: 'center',
                  backgroundColor: theme.cardAlt, borderWidth: 0}]}>
                  <Text style={{color: theme.dim, fontSize: 28}}>+</Text>
                </View>
              )}
              <View style={{flex: 1}}>
                <Text style={s.eventTitle}>
                  {photoFace ? 'Ready to send' : 'Your photo on the dial'}
                </Text>
                <Text style={s.dim}>
                  {photoFace ? `${Math.round(photoFace.bytes / 1024)} KB · preview shows the watch's real colours`
                    : 'Pick any photo from the gallery.'}
                </Text>
                <Text style={[s.notSupported, {marginTop: 6}]}>Sending restarts the watch (~2 min)</Text>
              </View>
            </View>
            {sending ? <Text style={[s.dim, {marginTop: 8}]}>{sending}</Text> : null}
            <Row>
              <Button
                theme={theme}
                tone={photoFace ? 'plain' : 'primary'}
                label={picking ? 'Choose photo…' : photoFace ? 'Choose another' : 'Choose photo'}
                disabled={picking || sending !== null || !photoFaceAvailable()}
                onPress={doPickPhotoFace}
              />
              {photoFace ? (
                <Button
                  theme={theme}
                  tone="primary"
                  label={sending ? 'Sending…' : 'Send to watch'}
                  disabled={!ready || sending !== null}
                  onPress={doSendFace}
                />
              ) : null}
            </Row>
            <Details theme={theme}>
              The photo is converted to the watch's own face format - 240×240
              plus a 180×180 thumbnail, 16-bit colour, with the checksum the
              watch checks. The watch takes a new face in its update mode, so
              sending restarts it for about two minutes; keep it close, ideally
              on its charger. A photo already on the watch is just selected,
              with no restart.
            </Details>
          </Card>

          {/* ------------------------------------------------------ alarms */}
          <Card theme={theme}>
            <SectionTitle theme={theme} color={theme.weather} title="Alarms & reminders"
              right={alarmCount == null ? undefined : `${alarmCount} on watch`} />

            {alarms.filter(a => !P.isAuto(a)).length === 0 ? (
              <Text style={[s.dim, {marginTop: 10}]}>
                {ready ? 'No alarms yet.' : 'Connect to see the alarms on the watch.'}
              </Text>
            ) : null}
            {alarms.filter(a => !P.isAuto(a)).map(a => (
              <View key={a.index} style={s.listRow}>
                <View style={{flex: 1}}>
                  <Text style={[s.listTime, !a.on && {color: theme.dim}]}>
                    {pad(a.hour)}:{pad(a.minute)}
                  </Text>
                  <Text style={s.listLabel} numberOfLines={1}>
                    {a.text || P.reminderLabel(a.type)}
                    <Text style={s.dim}>
                      {'  ·  '}{P.daysLabel(a.days)}
                      {a.on && P.nextRing(a) ? ` · ${P.ringLabel(P.nextRing(a))}` : ''}
                    </Text>
                  </Text>
                </View>
                <Toggle theme={theme} on={a.on} disabled={!ready}
                  onChange={() => {
                    watch.send(P.changeAlarm(a, {...a, on: !a.on}));
                    readAlarms();
                  }} />
                <TouchableOpacity
                  style={s.iconButton}
                  disabled={!ready}
                  onPress={() => {
                    watch.send(P.deleteAlarm(a));
                    addLog(`Deleting alarm ${pad(a.hour)}:${pad(a.minute)}`);
                    readAlarms();
                  }}>
                  <Text style={{color: theme.dim, fontSize: 16, fontWeight: '700'}}>✕</Text>
                </TouchableOpacity>
              </View>
            ))}

            <Text style={[s.tileLabel, {marginTop: 16}]}>VIBRATION</Text>
            <View style={s.dayRow}>
              {([['Long', P.VIBRATION.long], ['Short', P.VIBRATION.short],
                 ['Off', P.VIBRATION.off]] as const).map(([label, value]) => {
                const picked = alarmVibration === value;
                return (
                  <TouchableOpacity
                    key={label}
                    disabled={!ready}
                    style={[s.dayChip, picked && s.alarmChipOn]}
                    onPress={() => {
                      watch.send(P.setAlarmVibration(value));
                      watch.send(P.get(P.CLS.vibration));
                      addLog(`Alarm vibration: ${label.toLowerCase()}`);
                    }}>
                    <Text style={[s.alarmChipText, picked && {color: '#fff'}]}>
                      {label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            <Text style={[s.tileLabel, {marginTop: 16}]}>QUICK ADD</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false}
              contentContainerStyle={{gap: 8, paddingTop: 8}}>
              {PRESETS.map(pr => (
                <TouchableOpacity key={pr.label} disabled={!ready}
                  style={[s.alarmChip, !ready && s.disabled]}
                  onPress={() => {
                    for (const [h, m] of pr.times) {
                      watch.send(P.addAlarm(P.newAlarm(h, m, 0x7f, vibration, pr.type, pr.text)));
                    }
                    addLog(`Added ${pr.label}: ${pr.times.map(([h, m]) => `${pad(h)}:${pad(m)}`).join(', ')}, every day`);
                    readAlarms();
                  }}>
                  <Text style={s.alarmChipText}>{pr.label}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>

            {!showAddAlarm ? (
              <Row>
                <Button theme={theme} tone="primary" label="+  Add alarm or reminder"
                  onPress={() => setShowAddAlarm(true)} />
              </Row>
            ) : (
              <View style={s.formBox}>
                <Text style={s.tileLabel}>NEW</Text>
                <View style={s.typeRow}>
                  {P.REMINDER_TYPES.map(r => {
                    const picked = newType === r.type;
                    return (
                      <TouchableOpacity
                        key={r.type}
                        style={[s.alarmChip, picked && s.alarmChipOn]}
                        onPress={() => setNewType(r.type)}>
                        <Text style={[s.alarmChipText, picked && {color: '#fff'}]}>
                          {r.label}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
                {newType === P.REMINDER_TYPE_CUSTOM ? (
                  <TextInput
                    value={newText}
                    onChangeText={t => setNewText(t.slice(0, P.REMINDER_TEXT_MAX))}
                    placeholder="Text shown on the watch"
                    placeholderTextColor={theme.dim}
                    style={s.reminderInput}
                  />
                ) : null}
                <Row>
                  <Field theme={theme} label="Hour (0-23)" value={newHour} onChange={setNewHour} />
                  <Field theme={theme} label="Minute" value={newMinute} onChange={setNewMinute} />
                </Row>
                <View style={s.dayRow}>
                  {P.DAY_NAMES.map((name, i) => {
                    const picked = (newDays & (1 << i)) !== 0;
                    return (
                      <TouchableOpacity
                        key={name}
                        style={[s.dayChip, picked && s.alarmChipOn]}
                        onPress={() => setNewDays(d => d ^ (1 << i))}>
                        <Text style={[s.alarmChipText, picked && {color: '#fff'}]}>
                          {name.slice(0, 2)}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
                <Text style={s.dim}>
                  {newDays === 0
                    ? 'No days picked: goes off once.'
                    : `Repeats: ${P.daysLabel(newDays)}`}
                  {(() => {
                    const h = Number(newHour);
                    const m = Number(newMinute);
                    if (!Number.isInteger(h) || h < 0 || h > 23 ||
                        !Number.isInteger(m) || m < 0 || m > 59) return '';
                    return ` Rings ${P.ringLabel(P.nextRing(P.newAlarm(h, m, newDays)))}.`;
                  })()}
                </Text>
                <Row>
                  <Button theme={theme} label="Cancel" onPress={() => setShowAddAlarm(false)} />
                  <Button theme={theme} tone="primary"
                    label={newType === P.ALARM_TYPE_WAKE ? 'Add alarm' : 'Add reminder'}
                    disabled={!ready}
                    onPress={() => {
                      doAddAlarm();
                      setShowAddAlarm(false);
                    }} />
                </Row>
              </View>
            )}
          </Card>

          {/* ------------------------------------------------------- timer */}
          <Card theme={theme}>
            <SectionTitle theme={theme} color={theme.active} title="Timer" />
            {timers.map(t => {
              const ring = new Date(t.year, t.month - 1, t.day, t.hour, t.minute);
              const done = ring.getTime() <= clockNow;
              return (
                <View key={`${t.index}-${t.text}`} style={s.listRow}>
                  <View style={{flex: 1}}>
                    <Text style={[s.bigNumber, {fontSize: 38, color: done ? theme.warn : theme.active}]}>
                      {done ? 'Ringing' : P.countdown(ring, clockNow)}
                    </Text>
                    <Text style={s.dim}>
                      {t.text} · rings {pad(t.hour)}:{pad(t.minute)}
                    </Text>
                  </View>
                  <TouchableOpacity
                    style={s.alarmChip}
                    disabled={!ready}
                    onPress={() => {
                      watch.send(P.deleteAlarm(t));
                      addLog(`${t.text} cancelled`);
                      readAlarms();
                    }}>
                    <Text style={s.alarmChipText}>{done ? 'Clear' : 'Cancel'}</Text>
                  </TouchableOpacity>
                </View>
              );
            })}
            <View style={[s.actionRow, {marginTop: 14}]}>
              {[1, 5, 10, 15, 30].map(m => (
                <TouchableOpacity
                  key={m}
                  disabled={!ready}
                  style={[s.timerPreset, !ready && s.disabled]}
                  onPress={() => startTimer(m)}>
                  <Text style={s.timerPresetValue}>{m}</Text>
                  <Text style={s.timerPresetUnit}>min</Text>
                </TouchableOpacity>
              ))}
            </View>
            <Row>
              <Field theme={theme} label="Other (minutes)" value={timerMinutes}
                onChange={setTimerMinutes} />
              <Button theme={theme} tone="primary" label="Start" disabled={!ready}
                onPress={() => startTimer(Number(timerMinutes))} />
            </Row>
            <Details theme={theme}>
              The watch's own timer cannot be started from a phone, so this sets
              a one-off reminder for when time is up: the watch buzzes and shows
              "Timer". It rings on the nearest whole minute.
            </Details>
          </Card>

          {/* ---------------------------------------------- turn directions */}
          <Card theme={theme}>
            <SectionTitle theme={theme} color={theme.good} title="Turn directions"
              right={nav ? 'Navigating' : undefined} />
            {nav ? (
              <View style={{flexDirection: 'row', alignItems: 'center', gap: 14, marginTop: 14}}>
                <View style={[s.albumArt, {backgroundColor: theme.good + '26'}]}>
                  <Text style={{color: theme.good, fontSize: 26}}>{'➤\uFE0E'}</Text>
                </View>
                <View style={{flex: 1}}>
                  <Text style={s.eventTitle} numberOfLines={2}>{nav.title || 'Navigating'}</Text>
                  <Text style={s.dim} numberOfLines={2}>{[nav.text, nav.sub].filter(Boolean).join(' · ')}</Text>
                </View>
              </View>
            ) : (
              <Text style={s.dim}>
                Start navigation in Google Maps and the next turn shows on the watch's
                music screen, updating as you go. Needs notification access
                {notifAccess ? ' (granted).' : ' - grant it in More → Notifications.'}
              </Text>
            )}
            <View style={{flexDirection: 'row', alignItems: 'center', marginTop: 12}}>
              <Text style={[s.dim, {flex: 1, marginTop: 0}]}>Show directions on the watch</Text>
              <Toggle theme={theme} on={opts.navOnWatch} onChange={() => setOpt('navOnWatch', !opts.navOnWatch)} />
            </View>
            <View style={{flexDirection: 'row', alignItems: 'center', marginTop: 12}}>
              <Text style={[s.dim, {flex: 1, marginTop: 0}]}>
                Turn alerts - the watch buzzes and shows the turn at once (driving: about
                500 m and 100 m before; walking: about 100 m), plus one when navigation ends
              </Text>
              <Toggle theme={theme} on={opts.navBuzz} disabled={!opts.navOnWatch}
                onChange={() => setOpt('navBuzz', !opts.navBuzz)} />
            </View>
            <Details theme={theme}>
              This watch has no navigation screen, so the live next turn borrows the music
              screen, which shows any text the phone sends; music titles return when
              navigation ends. Turn alerts arrive in the watch's Messages app, titled Maps.
              Driving or walking is guessed from Maps' time and distance left.
            </Details>
          </Card>

          {/* ------------------------------------------------------- music */}
          <Card theme={theme}>
            <SectionTitle theme={theme} color={theme.sleep} title="Now playing" />
            <View style={{flexDirection: 'row', alignItems: 'center', gap: 14, marginTop: 14}}>
              <View style={s.albumArt}>
                <Text style={{color: theme.sleep, fontSize: 26}}>♪</Text>
              </View>
              <View style={{flex: 1}}>
                <Text style={s.eventTitle} numberOfLines={2}>
                  {music?.title
                    ? trackLine(music)
                    : music?.playing
                      ? 'Playing (no track name)'
                      : 'Nothing playing'}
                </Text>
                <Text style={s.dim}>
                  {music
                    ? `${music.playing ? 'Playing' : 'Paused'}` +
                      `${music.app ? ` in ${music.app}` : ''} · volume ${music.volume}%`
                    : 'Any music app on this phone'}
                </Text>
              </View>
            </View>
            <View style={s.playerRow}>
              <PlayerButton theme={theme} glyph="−" small onPress={() =>
                void musicCommand(6).then(n => {
                  if (n && watch.isReady()) void watch.reply(P.musicVolume(n.volume));
                  void reportMusic(n);
                })} />
              <PlayerButton theme={theme} glyph="⏮" onPress={() =>
                void musicCommand(2).then(n => reportMusic(n, true))} />
              <PlayerButton theme={theme} glyph={music?.playing ? '⏸' : '▶'} primary
                onPress={() => {
                  togglePlayPause();
                  setTimeout(() => void nowPlaying().then(n => reportMusic(n, true)), 700);
                }} />
              <PlayerButton theme={theme} glyph="⏭" onPress={() =>
                void musicCommand(3).then(n => reportMusic(n, true))} />
              <PlayerButton theme={theme} glyph="+" small onPress={() =>
                void musicCommand(5).then(n => {
                  if (n && watch.isReady()) void watch.reply(P.musicVolume(n.volume));
                  void reportMusic(n);
                })} />
            </View>
            <View style={{flexDirection: 'row', alignItems: 'center', marginTop: 12}}>
              <Text style={[s.dim, {flex: 1, marginTop: 0}]}>
                Use the watch's camera button as play / pause (no photos while on)
              </Text>
              <Toggle theme={theme} on={opts.shutterMusic} onChange={() => setOpt('shutterMusic', !opts.shutterMusic)} />
            </View>
            <Details theme={theme}>
              The watch shows the name of whatever is playing. Its own music
              buttons do not control the phone - tested with every message the
              watch sends logged down to raw bytes: they send nothing.
            </Details>
          </Card>

          {/* ------------------------------------------------- phone tools */}
          <Card theme={theme}>
            <SectionTitle theme={theme} color={theme.heart} title="Find my phone" />
            <Text style={s.dim}>
              {ringing ? 'Ringing now - tap Stop when you have found it.'
                : 'Start "find phone" on the watch and this phone rings, even on silent.'}
            </Text>
            <Row>
              <Button theme={theme} label="Test ring" disabled={ringing}
                onPress={() => {
                  addLog('Testing find my phone');
                  startFindPhone();
                }} />
              <Button theme={theme} tone={ringing ? 'primary' : 'plain'} label="Stop"
                disabled={!ringing} onPress={stopFindPhone} />
            </Row>
            <View style={s.divider} />
            <SectionTitle theme={theme} color={theme.weather} title="Remote shutter"
              right={shots ? `${shots} photo${shots === 1 ? '' : 's'}` : undefined} />
            <Text style={s.dim}>
              Press the camera button on the watch to take a photo. Keep this app
              on screen; photos go to Pictures/TitanWatch.
            </Text>
            <View style={{flexDirection: 'row', gap: 14, marginTop: 10}}>
              <View style={{flex: 1}}>
                <Text style={s.tileLabel}>SELF-TIMER</Text>
                <View style={[s.typeRow, {marginTop: 6}]}>
                  {[0, 3, 10].map(t => (
                    <TouchableOpacity key={t} style={[s.alarmChip, opts.cameraTimer === t && s.alarmChipOn]}
                      onPress={() => setOpt('cameraTimer', t)}>
                      <Text style={[s.alarmChipText, opts.cameraTimer === t && {color: '#fff'}]}>{t ? `${t}s` : 'Off'}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </View>
              <View style={{flex: 1}}>
                <Text style={s.tileLabel}>PHOTOS PER PRESS</Text>
                <View style={[s.typeRow, {marginTop: 6}]}>
                  {[1, 3, 5].map(n => (
                    <TouchableOpacity key={n} style={[s.alarmChip, opts.cameraBurst === n && s.alarmChipOn]}
                      onPress={() => setOpt('cameraBurst', n)}>
                      <Text style={[s.alarmChipText, opts.cameraBurst === n && {color: '#fff'}]}>{n}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </View>
            </View>
            <Row>
              <Button theme={theme} label="Open camera"
                onPress={() => {
                  openCamera().then(ok => addLog(ok ? 'Camera open' : 'Could not open the camera'));
                }} />
              <Button theme={theme} label="Test shutter"
                onPress={() => {
                  addLog('Testing shutter...');
                  takePhoto().then(r => {
                    if (r.startsWith('saved:')) setShots(n => n + 1);
                    addLog(r.startsWith('saved:') ? `photo saved (${r.slice(6)})` : r);
                  });
                }} />
            </Row>
          </Card>

          {/* ------------------------------------------------- calibration */}
          <Card theme={theme}>
            <SectionTitle theme={theme} color={theme.dim} title="Hand calibration"
              right={pointer ? `${(pointer.hourCurrent / 30).toFixed(1)} h · ${(pointer.minCurrent / 6).toFixed(0)} m` : undefined} />
            <Text style={s.dim}>Enter where the hands actually point, not the time.</Text>
            <Row>
              <Field theme={theme} label="Hour hand" value={hourMark} onChange={setHourMark} />
              <Field theme={theme} label="Minute hand" value={minuteMark} onChange={setMinuteMark} />
            </Row>
            <Row>
              <Button
                theme={theme}
                label="Calibrate"
                tone="primary"
                disabled={!ready}
                onPress={() => {
                  const h = parseFloat(hourMark) || 0;
                  const m = parseFloat(minuteMark) || 0;
                  watch.send(P.calibrate(h, m));
                  watch.send(P.get(P.CLS.pointer));
                  addLog(`Declared hands at hour ${h}, minute ${m}`);
                }}
              />
            </Row>
            <Details theme={theme}>
              The two hands are independent - a miscalibrated watch drifts
              differently on each. "Watch believes" is where the watch thinks the
              hands are now; the fields start from it.
            </Details>
          </Card>
          </>
        ) : null}

        {tab === 'more' ? (
          <>
          {/* ---------------------------------------------------- app card */}
          <View style={[s.hero, {flexDirection: 'row', gap: 16, alignItems: 'center'}]}>
            <View style={s.appIcon}>
              <RingStack size={44} stroke={5} track="#ffffff22" rings={[
                {progress: 0.78, color: theme.steps},
                {progress: 0.55, color: theme.calories},
                {progress: 0.9, color: theme.active},
              ]} />
            </View>
            <View style={{flex: 1}}>
              <Text style={[s.eventTitle, {fontSize: 20, marginTop: 0}]}>Titan Watch</Text>
              <Text style={s.dim}>Version {APP_VERSION} · no account needed</Text>
              <Text style={[s.dim, {marginTop: 2}]}>
                {ready ? `Connected to ${serial ? `watch ${serial.slice(-4)}` : 'your watch'}`
                  : 'Your data stays on this phone'}
              </Text>
            </View>
          </View>

          {/* -------------------------------------------------- appearance */}
          <Group theme={theme} title="Appearance">
            <View style={{padding: 14}}>
              <Segmented theme={theme} value={appearance}
                options={[['dark', 'Dark'], ['light', 'Light'], ['system', 'Match phone']]}
                onChange={a => {
                  setAppearance(a);
                  W.savePref('appearance', a);
                }} />
            </View>
          </Group>

          {/* ------------------------------------------------------- goals */}
          <Group theme={theme} title="Daily goals" note="The rings on Today fill toward these.">
            <Stepper theme={theme} color={theme.steps} glyph="↗" label="Steps"
              value={goals.steps.toLocaleString()}
              onMinus={() => saveGoal('steps', String(goals.steps - 500))}
              onPlus={() => saveGoal('steps', String(goals.steps + 500))} />
            <Stepper theme={theme} color={theme.calories} glyph="✦" label="Calories"
              value={`${goals.kcal} kcal`}
              onMinus={() => saveGoal('kcal', String(goals.kcal - 25))}
              onPlus={() => saveGoal('kcal', String(goals.kcal + 25))} />
            <Stepper theme={theme} color={theme.active} glyph="◔" label="Active time"
              value={`${goals.active} min`} last
              onMinus={() => saveGoal('active', String(goals.active - 5))}
              onPlus={() => saveGoal('active', String(goals.active + 5))} />
          </Group>

          {/* ------------------------------------------------------ profile */}
          <Group theme={theme} title="Profile"
            note="Sent to the watch, which uses it for calories and distance.">
            <View style={{padding: 14, paddingBottom: 4}}>
              <Segmented theme={theme} value={String(profile?.sex ?? 0) as '0' | '1'}
                options={[['0', 'Male'], ['1', 'Female']]}
                onChange={v => saveProfile({...(profile ?? DEFAULT_PROFILE), sex: v === '1' ? 1 : 0})} />
            </View>
            <Stepper theme={theme} color={theme.accent} glyph="◷" label="Age"
              value={`${(profile ?? DEFAULT_PROFILE).age} y`}
              onMinus={() => { const p = profile ?? DEFAULT_PROFILE; saveProfile({...p, age: Math.max(5, p.age - 1)}); }}
              onPlus={() => { const p = profile ?? DEFAULT_PROFILE; saveProfile({...p, age: Math.min(100, p.age + 1)}); }} />
            <Stepper theme={theme} color={theme.accent} glyph="↕" label="Height"
              value={`${(profile ?? DEFAULT_PROFILE).heightCm} cm`}
              onMinus={() => { const p = profile ?? DEFAULT_PROFILE; saveProfile({...p, heightCm: Math.max(100, p.heightCm - 1)}); }}
              onPlus={() => { const p = profile ?? DEFAULT_PROFILE; saveProfile({...p, heightCm: Math.min(230, p.heightCm + 1)}); }} />
            <Stepper theme={theme} color={theme.accent} glyph="⚖" label="Weight"
              value={`${(profile ?? DEFAULT_PROFILE).weightKg.toFixed(1)} kg`} last
              onMinus={() => { const p = profile ?? DEFAULT_PROFILE; saveProfile({...p, weightKg: Math.max(20, Math.round((p.weightKg - 0.5) * 10) / 10)}); }}
              onPlus={() => { const p = profile ?? DEFAULT_PROFILE; saveProfile({...p, weightKg: Math.min(250, Math.round((p.weightKg + 0.5) * 10) / 10)}); }} />
          </Group>

          {/* ---------------------------------------------- watch settings */}
          <Group theme={theme} title="Watch settings">
            <ListRow theme={theme} color={theme.sleep} glyph="☾" title="Sleep window"
              sub="When the watch looks for sleep"
              value={sleep ? `${pad(sleep.startHour)}:${pad(sleep.startMinute)} – ` +
                `${pad(sleep.endHour)}:${pad(sleep.endMinute)}` : '—'} />
            <ListRow theme={theme} color={theme.sleep} glyph="◑" title="Automatic sleep"
              sub="Sleep tracking on the watch"
              right={<Toggle theme={theme} on={!!autoSleepOn} disabled={!ready || autoSleepOn == null}
                onChange={() => {
                  watch.send(P.setSwitch(P.SWITCH.autoSleep, !autoSleepOn));
                  watch.send(P.get(P.CLS.switches));
                  addLog(`Automatic sleep ${autoSleepOn ? 'off' : 'on'}`);
                }} />} />
            <ListRow theme={theme} color={theme.heart} glyph="♥" title="Heart-rate alarm"
              sub={hrAlarm ? `Buzz below ${hrAlarm.low} or above ${hrAlarm.high} bpm` : 'Connect to read'}
              right={<Toggle theme={theme} on={!!hrAlarm?.enabled} disabled={!ready || !hrAlarm}
                onChange={() => {
                  if (!hrAlarm) return;
                  watch.send(P.setHrAlarm({...hrAlarm, enabled: !hrAlarm.enabled}));
                  watch.send(P.get(P.CLS.hrAlarm));
                }} />} />
            <ListRow theme={theme} color={theme.heart} glyph="◷" title="Heart-rate interval"
              sub="Change it on the Health tab" onPress={() => setTab('health')}
              value={hrInterval == null ? '—' : hrInterval ? `${hrInterval} min` : 'Off'} />
            <ListRow theme={theme} color={theme.active} glyph="↗" title="Move reminder"
              sub={moveAlert
                ? `Buzz after ${moveAlert.intervalMinutes} min sitting, ` +
                  `${pad(moveAlert.startHour)}:${pad(moveAlert.startMinute)}–${pad(moveAlert.endHour)}:${pad(moveAlert.endMinute)}`
                : 'Connect to read'}
              right={<Toggle theme={theme} on={!!moveAlert?.enabled} disabled={!ready || !moveAlert}
                onChange={() => {
                  if (!moveAlert) return;
                  const sameTimes = moveAlert.startHour === moveAlert.endHour && moveAlert.startMinute === moveAlert.endMinute;
                  const next: P.Inactivity = {
                    ...moveAlert,
                    enabled: !moveAlert.enabled,
                    days: moveAlert.days || 0x7f,
                    intervalMinutes: moveAlert.intervalMinutes >= 30 ? moveAlert.intervalMinutes : 60,
                    startHour: sameTimes ? 9 : moveAlert.startHour,
                    startMinute: sameTimes ? 0 : moveAlert.startMinute,
                    endHour: sameTimes ? 21 : moveAlert.endHour,
                    endMinute: sameTimes ? 0 : moveAlert.endMinute,
                    steps: moveAlert.steps || 50,
                  };
                  watch.send(P.setInactivity(next));
                  watch.send(P.get(P.CLS.inactivity));
                  addLog(`Move reminder ${next.enabled ? 'on' : 'off'}`);
                }} />} />
            {moveAlert?.enabled ? (
              <ScrollView horizontal showsHorizontalScrollIndicator={false}
                contentContainerStyle={{gap: 8, paddingHorizontal: 14, paddingBottom: 12}}>
                {[30, 45, 60, 90, 120].map(m => {
                  const on = moveAlert.intervalMinutes === m;
                  return (
                    <TouchableOpacity key={m} disabled={!ready}
                      style={[s.alarmChip, on && s.alarmChipOn]}
                      onPress={() => {
                        watch.send(P.setInactivity({...moveAlert, intervalMinutes: m}));
                        watch.send(P.get(P.CLS.inactivity));
                      }}>
                      <Text style={[s.alarmChipText, on && {color: '#fff'}]}>{m} min</Text>
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>
            ) : null}
            <ListRow theme={theme} color={theme.sleep} glyph="☾" title="Quiet hours"
              sub={quiet ? `No buzzing ${pad(quiet.startHour)}:${pad(quiet.startMinute)}–${pad(quiet.endHour)}:${pad(quiet.endMinute)}` : 'Connect to read'}
              right={<Toggle theme={theme} on={!!quiet?.enabled} disabled={!ready || !quiet}
                onChange={() => {
                  if (!quiet) return;
                  watch.send(P.setQuietHours({...quiet, enabled: !quiet.enabled}));
                  watch.send(P.get(P.CLS.quietHours));
                  addLog(`Quiet hours ${quiet.enabled ? 'off' : 'on'}`);
                }} />} />
            {quiet ? (
              <>
                <Stepper theme={theme} color={theme.sleep} glyph="☾" label="Quiet from"
                  value={`${pad(quiet.startHour)}:00`}
                  onMinus={() => { watch.send(P.setQuietHours({...quiet, startHour: (quiet.startHour + 23) % 24, startMinute: 0})); watch.send(P.get(P.CLS.quietHours)); }}
                  onPlus={() => { watch.send(P.setQuietHours({...quiet, startHour: (quiet.startHour + 1) % 24, startMinute: 0})); watch.send(P.get(P.CLS.quietHours)); }} />
                <Stepper theme={theme} color={theme.sleep} glyph="☀" label="Quiet until"
                  value={`${pad(quiet.endHour)}:00`}
                  onMinus={() => { watch.send(P.setQuietHours({...quiet, endHour: (quiet.endHour + 23) % 24, endMinute: 0})); watch.send(P.get(P.CLS.quietHours)); }}
                  onPlus={() => { watch.send(P.setQuietHours({...quiet, endHour: (quiet.endHour + 1) % 24, endMinute: 0})); watch.send(P.get(P.CLS.quietHours)); }} />
              </>
            ) : null}
            {(['dayFace', 'nightFace'] as const).map(key => (
              <View key={key}>
                <View style={{paddingHorizontal: 14, paddingTop: 12}}>
                  <Text style={{color: theme.text, fontSize: 15, fontWeight: '600'}}>
                    {key === 'dayFace' ? 'Day face (7:00–19:00)' : 'Night face (19:00–7:00)'}
                  </Text>
                  <Text style={{color: theme.dim, fontSize: 12, marginTop: 2}}>
                    {opts[key] ? `Face ${faceLabel(opts[key])}, switched automatically` : 'Off - the face stays as you set it'}
                  </Text>
                </View>
                <ScrollView horizontal showsHorizontalScrollIndicator={false}
                  contentContainerStyle={{gap: 8, paddingHorizontal: 14, paddingVertical: 10}}>
                  {[0, ...FACE_ORDER.map(f => f.value)].map(n => {
                    const on = sameFace(opts[key]) === n;
                    return (
                      n ? (
                        <TouchableOpacity key={n} style={[s.facePick, on && s.faceDialOn]}
                          onPress={() => setOpt(key, n)}>
                          {customPreviews[n] ? (
                            <Image source={{uri: `file://${customPreviews[n]}`}} style={s.faceChipImage} />
                          ) : faceImage(n) ? <Image source={faceImage(n)} style={s.faceChipImage} />
                            : <View style={[s.faceChipImage, s.faceEmpty]}><Text style={[s.faceEmptyText, {fontSize: 12}]}>{faceLabel(n)}</Text></View>}
                          <Text style={[s.faceDialNum, {marginTop: 2}, on && {color: theme.accent}]}>{faceLabel(n)}</Text>
                        </TouchableOpacity>
                      ) : (
                        <TouchableOpacity key={n} style={[s.alarmChip, {alignSelf: 'center'}, on && s.alarmChipOn]}
                          onPress={() => setOpt(key, n)}>
                          <Text style={[s.alarmChipText, on && {color: '#fff'}]}>Off</Text>
                        </TouchableOpacity>
                      )
                    );
                  })}
                </ScrollView>
              </View>
            ))}
          </Group>

          {/* ------------------------------------------------------ display */}
          <Group theme={theme} title="Display"
            note="Screen time takes effect the next time the screen wakes. Shorter saves battery.">
            <ListRow theme={theme} color={theme.weather} glyph="☀" title="Brightness"
              sub={`Stored ${brightness ?? '—'}; the screen ignores every level (tested 0-16)`}
              right={<Badge theme={theme} label="Not supported" />} />
            <View style={{height: StyleSheet.hairlineWidth, backgroundColor: theme.line, marginLeft: 14}} />
            <View style={{padding: 14, paddingBottom: 6}}>
              <Text style={{color: theme.text, fontSize: 15, fontWeight: '600'}}>Screen stays on</Text>
              <Text style={{color: theme.dim, fontSize: 12, marginTop: 2}}>
                {screenTime == null ? 'Connect to read' : screenTime >= 60 ? `${screenTime / 60} min` : `${screenTime} s`}
              </Text>
              <View style={[s.typeRow, {marginTop: 10}]}>
                {[5, 10, 15, 30, 60, 300].map(sec => {
                  const on = screenTime === sec;
                  return (
                    <TouchableOpacity key={sec} disabled={!ready}
                      style={[s.alarmChip, on && s.alarmChipOn, !ready && s.disabled]}
                      onPress={() => {
                        watch.send(P.setScreenTime(sec));
                        watch.send(P.get(P.CLS.screenTime));
                        addLog(`Screen stays on ${sec} s`);
                      }}>
                      <Text style={[s.alarmChipText, on && {color: '#fff'}]}>{sec >= 60 ? `${sec / 60} min` : `${sec} s`}</Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>
            <View style={{height: StyleSheet.hairlineWidth, backgroundColor: theme.line, marginLeft: 14}} />
            {([['raiseWake', 'Raise to wake', 'Lift your wrist to turn the screen on', '↥'],
               ['alwaysOn', 'Always on', 'Keep the screen lit - uses more battery', '☀'],
               ['lowPower', 'Low power mode', 'Saves battery - the watch turns some features off', '▭'],
               ['goalAchieved', 'Goal reached alert', 'Buzz when you reach your step goal', '★'],
               ['clickVibration', 'Buzz on button press', 'A short tap when you press the button', '•'],
               ['slidingVibration', 'Buzz on swipe', 'A short tap when you swipe the screen', '↔'],
               ['doubleClickBack', 'Double-press to go back', 'Press the button twice to go back', '↶'],
            ] as const).map(([key, title, sub, glyph], i, all) => {
              const on = switchBytes ? P.switchOn(switchBytes, P.SWITCH[key]) : false;
              return (
                <ListRow key={key} theme={theme} color={theme.weather} glyph={glyph}
                  title={title} sub={switchBytes ? sub : 'Connect to read'} last={i === all.length - 1}
                  right={<Toggle theme={theme} on={on} disabled={!ready || !switchBytes}
                    onChange={() => {
                      watch.send(P.setSwitch(P.SWITCH[key], !on));
                      watch.send(P.get(P.CLS.switches));
                      addLog(`${title} ${on ? 'off' : 'on'}`);
                    }} />} />
              );
            })}
          </Group>

          {/* ------------------------------------------------------- system */}
          <Group theme={theme} title="System"
            note="The watch's own settings. Each choice is sent straight to the watch and read back.">
            <View style={{padding: 14, paddingBottom: 6}}>
              <Text style={s.sysLabel}>Language</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false}
                contentContainerStyle={{gap: 8, paddingTop: 8}}>
                {P.LANGUAGES.map(l => {
                  const on = sys.language === l.code;
                  return (
                    <TouchableOpacity key={l.code} disabled={!ready}
                      style={[s.alarmChip, on && s.alarmChipOn, !ready && s.disabled]}
                      onPress={() => {
                        watch.send(P.setLanguage(l.code));
                        watch.send(P.get(P.CLS.language));
                        addLog(`Watch language: ${l.label}`);
                      }}>
                      <Text style={[s.alarmChipText, on && {color: '#fff'}]}>{l.label}</Text>
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>
            </View>
            {([
              ['Worn on', sys.wrist, [[0, 'Left wrist'], [1, 'Right wrist']],
                (v: number) => [P.setWrist(v === 1), P.get(P.CLS.wrist)]],
              ['Units', sys.unit, [[0, 'Metric (km, kg)'], [1, 'Imperial (mi, lb)']],
                (v: number) => [P.setUnit(v === 0), P.get(P.CLS.unit)]],
              ['Snooze', sys.snooze, [[5, '5 min'], [10, '10 min'], [15, '15 min']],
                (v: number) => [P.setSnooze(v), P.get(P.CLS.snooze)]],
            ] as [string, number | undefined, [number, string][], (v: number) => Uint8Array[]][]).map(([label, cur, choices, make]) => (
              <View key={label} style={{paddingHorizontal: 14, paddingVertical: 8}}>
                <Text style={s.sysLabel}>
                  {label}
                </Text>
                <View style={[s.typeRow, {marginTop: 8}]}>
                  {choices.map(([v, text]) => {
                    const on = cur === v;
                    return (
                      <TouchableOpacity key={v} disabled={!ready}
                        style={[s.alarmChip, on && s.alarmChipOn, !ready && s.disabled]}
                        onPress={() => {
                          make(v).forEach(fr => watch.send(fr));
                          addLog(`${label}: ${text}`);
                        }}>
                        <Text style={[s.alarmChipText, on && {color: '#fff'}]}>{text}</Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>
            ))}
            <View style={{height: StyleSheet.hairlineWidth, backgroundColor: theme.line, marginLeft: 14}} />
            <View style={{padding: 14}}>
              <Text style={s.sysLabel}>Vibration</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false}
                contentContainerStyle={{gap: 8, paddingTop: 8}}>
                {P.SHOCK_EVENTS.map(e => {
                  const on = shockEvent === e.index;
                  return (
                    <TouchableOpacity key={e.index} style={[s.alarmChip, on && s.alarmChipOn]}
                      onPress={() => setShockEvent(e.index)}>
                      <Text style={[s.alarmChipText, on && {color: '#fff'}]}>{e.label}</Text>
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>
              <Text style={[s.dim, {marginTop: 10}]}>
                Pattern for {P.SHOCK_EVENTS.find(e => e.index === shockEvent)?.label.toLowerCase()}
                {sys.shocks ? ` (now: ${P.SHOCK_PATTERNS.find(p => p.value === sys.shocks![shockEvent])?.label ?? sys.shocks[shockEvent]})` : ''}
              </Text>
              <View style={[s.typeRow, {marginTop: 8}]}>
                {P.SHOCK_PATTERNS.map(p => {
                  const on = sys.shocks?.[shockEvent] === p.value;
                  return (
                    <TouchableOpacity key={p.value} disabled={!ready}
                      style={[s.alarmChip, on && s.alarmChipOn, !ready && s.disabled]}
                      onPress={() => {
                        watch.send(P.setShock(shockEvent, p.value));
                        watch.send(P.get(P.CLS.vibration));
                        addLog(`Vibration for ${P.SHOCK_EVENTS.find(e => e.index === shockEvent)?.label}: ${p.label}`);
                      }}>
                      <Text style={[s.alarmChipText, on && {color: '#fff'}]}>{p.label}</Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>
          </Group>

          {/* ------------------------------------------------- smart alerts */}
          <Group theme={theme} title="Smart alerts">
            <ListRow theme={theme} color={theme.accent} glyph="▦" title="Calendar buzz"
              sub="The watch buzzes 10 min before your next events"
              right={<Toggle theme={theme} on={opts.calendarBuzz} onChange={() => setOpt('calendarBuzz', !opts.calendarBuzz)} />} />
            <ListRow theme={theme} color={theme.weather} glyph="☂" title="Rain alert"
              sub="A buzz in the morning when rain is forecast"
              right={<Toggle theme={theme} on={opts.rainAlert} onChange={() => setOpt('rainAlert', !opts.rainAlert)} />} />
            <ListRow theme={theme} color={theme.good} glyph="▮" title="Low watch battery"
              sub="Phone notification at 20% or below"
              right={<Toggle theme={theme} on={opts.batteryAlert} onChange={() => setOpt('batteryAlert', !opts.batteryAlert)} />} />
            <ListRow theme={theme} color={theme.heart} glyph="♥" title="Heart-rate alerts"
              sub={`Phone notification outside ${hrAlarm?.low ?? 45}–${hrAlarm?.high ?? 120} bpm`}
              right={<Toggle theme={theme} on={opts.heartAlert} onChange={() => setOpt('heartAlert', !opts.heartAlert)} />} last />
          </Group>

          {/* ---------------------------------------------- background sync */}
          <Group theme={theme} title="Background"
            note="Keeps a small notification while on. When the watch drops, the app reconnects after 1, 2 and 5 minutes, then every 15 minutes; it pulls new history every 3 hours.">
            <ListRow theme={theme} color={theme.steps} glyph="↻" title="Sync in the background"
              sub={opts.bgSync ? 'On - history is saved even with the app closed' : 'Off - syncs only while the app is open'}
              right={<Toggle theme={theme} on={opts.bgSync} onChange={() => setOpt('bgSync', !opts.bgSync)} />} />
            <ListRow theme={theme} color={theme.steps} glyph="▮" title="Battery: unrestricted"
              sub={batteryFree ? 'Allowed - Android will not freeze the app' : 'Android may pause the app in the background - tap to allow'}
              chevron={!batteryFree}
              onPress={() => {
                if (batteryFree) return;
                X.requestBatteryUnrestricted();
              }} last />
          </Group>

          {/* ---------------------------------------------- health connect */}
          <Group theme={theme} title="Health Connect"
            note="Copies steps, heart rate and sleep to Android Health Connect, where Google Fit and other apps can see them. Nothing is read back.">
            {!health || health.status === 'unsupported' ? (
              <ListRow theme={theme} color={theme.heart} glyph="♥" title="Health Connect"
                sub="Not available on this phone" last />
            ) : health.status !== 'available' ? (
              <ListRow theme={theme} color={theme.heart} glyph="♥"
                title="Install or update Health Connect"
                sub="Free from Google Play - then come back here" chevron
                onPress={() => X.installHealthConnect()} last />
            ) : !health.granted ? (
              <ListRow theme={theme} color={theme.heart} glyph="♥" title="Allow access"
                sub="Let this app write steps, heart rate and sleep" chevron
                onPress={() => void X.requestHealth().then(refreshHealth).catch(e => addLog(`Health Connect: ${e?.message ?? e}`))} last />
            ) : (
              <>
                <ListRow theme={theme} color={theme.heart} glyph="⇪" title="Copy now"
                  sub="Write all stored history to Health Connect" chevron
                  value={healthBusy ? 'Copying…' : undefined} disabled={healthBusy}
                  onPress={() => void syncHealth('manual')} />
                <ListRow theme={theme} color={theme.heart} glyph="↻" title="Copy automatically"
                  sub="After every pull from the watch"
                  right={<Toggle theme={theme} on={opts.healthAuto} onChange={() => setOpt('healthAuto', !opts.healthAuto)} />} last />
              </>
            )}
          </Group>

          {/* ----------------------------------------------- notifications */}
          <Group theme={theme} title="Notifications">
            <ListRow theme={theme} color={theme.accent} glyph="✉" title="Show in the watch's apps"
              sub={!notifAccess ? 'Needs notification access'
                : opts.notifyNative ? `On - Messages, Chat and Missed calls on the watch, calls ring${forwarded ? ` · ${forwarded} sent` : ''}` : 'Off'}
              right={<Toggle theme={theme} on={opts.notifyNative} disabled={!notifAccess}
                onChange={() => {
                  if (!opts.notifyNative) setOpt('notifyWatch', false);
                  setOpt('notifyNative', !opts.notifyNative);
                }} />} />
            {opts.notifyNative || opts.notifyWatch ? (
              <View style={[s.typeRow, {paddingHorizontal: 14, paddingBottom: 12, marginTop: 0}]}>
                {([['notifyMessages', 'Messages'], ['notifyCalls', 'Calls'], ['notifyOther', 'Other apps']] as const).map(([k, label]) => (
                  <TouchableOpacity key={k} style={[s.alarmChip, opts[k] && s.alarmChipOn]}
                    onPress={() => setOpt(k, !opts[k])}>
                    <Text style={[s.alarmChipText, opts[k] && {color: '#fff'}]}>{label}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            ) : null}
            <ListRow theme={theme} color={theme.calories} glyph="⏰" title="As reminders instead"
              sub={opts.notifyWatch ? 'On - a buzz with the text, 30-90 s later' : 'Fallback; off while the above is on'}
              right={<Toggle theme={theme} on={opts.notifyWatch} disabled={!notifAccess}
                onChange={() => {
                  if (!opts.notifyWatch) setOpt('notifyNative', false);
                  setOpt('notifyWatch', !opts.notifyWatch);
                }} />} />
            {bridgeAvailable && !notifAccess ? (
              <ListRow theme={theme} color={theme.accent} glyph="⚙" title="Grant notification access"
                sub="A switch in Android settings" chevron
                onPress={openNotificationAccessSettings} />
            ) : null}
            <ListRow theme={theme} color={theme.accent} glyph="➤" title="Send test frames"
              sub="A test SMS, WhatsApp and missed call, sent the original app's way" chevron
              disabled={!ready}
              onPress={() => {
                pushNative({package: 'com.google.android.apps.messaging', title: 'Titan Test', text: 'SMS test from the app'});
                setTimeout(() => pushNative({package: 'com.whatsapp', title: 'Titan Test', text: 'WhatsApp test from the app'}), 2500);
                setTimeout(() => pushNative({package: 'com.google.android.dialer', title: 'Titan Test', text: 'Missed call'}), 5000);
                addLog('Sent test SMS, WhatsApp and missed call (full original sequence)');
              }} />
            <ListRow theme={theme} color={theme.accent} glyph="✆" title="Answer calls from the watch"
              sub={callPerm ? 'Allowed - accept / reject on the watch controls the phone' : 'Allow the phone to answer and end calls'}
              chevron={!callPerm}
              onPress={() => {
                void PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.ANSWER_PHONE_CALLS)
                  .then(r => {
                    setCallPerm(r === PermissionsAndroid.RESULTS.GRANTED);
                    addLog(`Call permission: ${r}`);
                  });
              }} last />
            <View style={{paddingHorizontal: 16, paddingBottom: 14}}>
              <Details theme={theme}>
                For this watch the original Titan app sends notifications with
                SocialExPush (0x76): who, what and when in one frame, plus a count.
                They land in the watch's own Messages, Chat and Missed calls apps,
                and a ringing call shows the watch's call alert until it ends. The
                older four-frame format is acknowledged but never shown, which is
                why notifications once looked impossible.
              </Details>
            </View>
          </Group>

          {/* -------------------------------------------------------- data */}
          <Group theme={theme} title="Data"
            note="Your history is kept in a database on this phone only - nothing is uploaded. A backup is a file you save wherever you like, such as Google Drive.">
            <ListRow theme={theme} color={theme.steps} glyph="▤" title="Stored on this phone"
              sub={stored.steps.length + stored.heart.length + stored.sleep.length + stored.daily.length
                ? `${stored.steps.length} step · ${stored.heart.length} heart · ` +
                  `${sleepNights.length} night${sleepNights.length === 1 ? '' : 's'} · ${stored.daily.length} day${stored.daily.length === 1 ? '' : 's'}`
                : 'Nothing yet - it fills as you pull from the watch'}
              value={stored.steps.length || stored.heart.length || stored.daily.length
                ? `since ${(() => {
                  const times = [
                    ...stored.steps.map(r => P.recordDate(r.timestamp).getTime()),
                    ...stored.heart.map(r => P.recordDate(r.timestamp).getTime()),
                  ].filter(t => new Date(t).getFullYear() >= 2020);
                  const first = stored.daily.length ? new Date(stored.daily[0].date).getTime() : Infinity;
                  const t = Math.min(first, ...times);
                  return Number.isFinite(t) ? new Date(t).toLocaleDateString(undefined, {day: 'numeric', month: 'short'}) : '—';
                })()}` : undefined} />
            <ListRow theme={theme} color={theme.accent} glyph="⇪" title="Export backup"
              sub="Save all history to a file" chevron
              value={dbBusy === 'export' ? 'Saving…' : undefined}
              disabled={dbBusy !== null} onPress={() => void doExport()} />
            <ListRow theme={theme} color={theme.accent} glyph="⇩" title="Restore backup"
              sub="Merge a backup file back in" chevron
              value={dbBusy === 'restore' ? 'Restoring…' : undefined}
              disabled={dbBusy !== null} onPress={() => void doRestore()} />
            <ListRow theme={theme} color={theme.accent} glyph="▣" title="Weekly backup"
              sub={backupDir ? `Automatic, to ${backupDir}` : 'Choose a folder (Drive, Downloads...)'}
              chevron={!backupDir}
              right={backupDir ? <Toggle theme={theme} on={opts.autoBackup}
                onChange={() => setOpt('autoBackup', !opts.autoBackup)} /> : undefined}
              onPress={() => void X.pickBackupFolder().then(name => {
                if (name) {
                  setBackupDir(name);
                  addLog(`Weekly backups go to ${name}`);
                }
              }).catch(e => addLog(`Backup folder: ${e?.message ?? e}`))} />
            <ListRow theme={theme} color={theme.steps} glyph="↻" title="Pull history"
              sub="Steps, sleep and heart rate from the watch" chevron
              disabled={!ready || pulling}
              value={pulling ? 'Pulling…' : undefined}
              onPress={pullData} />
            <ListRow theme={theme} color={theme.steps} glyph="⇩" title="Import old CSV"
              sub="Step history saved by the PC tools" chevron
              onPress={doImport} last />
          </Group>

          {/* --------------------------------------------------------- log */}
          <Group theme={theme} title="Activity log">
            <ListRow theme={theme} color={theme.dim} glyph="≡"
              title={showLog ? 'Hide log' : 'Show log'}
              sub={log.length ? log[log.length - 1] : 'Nothing yet'}
              value={`${log.length}`} chevron
              onPress={() => setShowLog(v => !v)} last={!showLog} />
            {showLog ? (
              <View style={s.logBox}>
                {log.slice(-40).map((line, i) => (
                  <Text key={i} style={s.logLine}>{line}</Text>
                ))}
              </View>
            ) : null}
          </Group>

          <Text style={[s.dim, {textAlign: 'center', marginTop: 4, marginBottom: 8}]}>
            Talks to the watch directly over Bluetooth - no server, no login.
          </Text>
          </>
        ) : null}

      </ScrollView>
      <TabBar theme={theme} tab={tab} onChange={setTab} />
    </SafeAreaView>
  );
}

// ------------------------------------------------------------- components

type Tab = 'today' | 'health' | 'watch' | 'more';
const TAB_TITLES: Record<Tab, string> = {
  today: 'Today', health: 'Health', watch: 'Watch', more: 'More',
};

interface Cached {
  today?: P.Today;
  todayAt?: number;
  battery?: number;
  bpm?: number;
  bpmAt?: number;
  sleepMin?: number;
  sleepEnd?: number;
}

/**
 * A progress ring from plain views - two clipped half-circles, each a
 * circle whose top and right borders are coloured and which is rotated to
 * show just the filled part. No SVG library needed.
 */
function Ring({size, stroke, progress, color, track}: {
  size: number; stroke: number; progress: number; color: string; track: string;
}) {
  const p = Math.max(0, Math.min(1, Number.isFinite(progress) ? progress : 0));
  // Top + right borders colour the arc from -45 deg to 135 deg; +45 turns
  // that into the right half (0-180), and each half is then turned back by
  // how much of it is still unfilled.
  const right = 45 + Math.min(p, 0.5) * 360 - 180;
  const left = 45 + Math.max(p - 0.5, 0) * 360;
  const r = size / 2 - stroke / 2;
  const end = p * 2 * Math.PI;
  const circle = {
    position: 'absolute' as const,
    width: size,
    height: size,
    borderRadius: size / 2,
    borderWidth: stroke,
  };
  const arc = {...circle, borderColor: 'transparent',
    borderTopColor: color, borderRightColor: color};
  return (
    <View style={{width: size, height: size}}>
      <View style={[circle, {borderColor: track}]} />
      {p > 0 ? (
        <>
          <View style={{position: 'absolute', left: size / 2, width: size / 2,
            height: size, overflow: 'hidden'}}>
            <View style={[arc, {left: -size / 2, transform: [{rotate: `${right}deg`}]}]} />
          </View>
          {p > 0.5 ? (
            <View style={{position: 'absolute', left: 0, width: size / 2,
              height: size, overflow: 'hidden'}}>
              <View style={[arc, {left: 0, transform: [{rotate: `${left}deg`}]}]} />
            </View>
          ) : null}
          {/* Round caps where the ring starts (twelve o'clock) and ends. */}
          <View style={{position: 'absolute', left: size / 2 - stroke / 2, top: 0,
            width: stroke, height: stroke, borderRadius: stroke / 2,
            backgroundColor: color}} />
          <View style={{position: 'absolute',
            left: size / 2 + r * Math.sin(end) - stroke / 2,
            top: size / 2 - r * Math.cos(end) - stroke / 2,
            width: stroke, height: stroke, borderRadius: stroke / 2,
            backgroundColor: color}} />
        </>
      ) : null}
    </View>
  );
}

/** Concentric rings, outermost first. */
function RingStack({size, stroke, track, rings}: {
  size: number; stroke: number; track: string;
  rings: {progress: number; color: string}[];
}) {
  const gap = 5;
  return (
    <View style={{width: size, height: size}}>
      {rings.map((r, i) => {
        const d = size - i * 2 * (stroke + gap);
        const o = i * (stroke + gap);
        return (
          <View key={i} style={{position: 'absolute', left: o, top: o}}>
            <Ring size={d} stroke={stroke} progress={r.progress} color={r.color} track={track} />
          </View>
        );
      })}
    </View>
  );
}

function Legend({theme, color, label, value, goal}: {
  theme: Theme; color: string; label: string; value: string; goal: string;
}) {
  return (
    <View style={{flex: 1}}>
      <View style={{flexDirection: 'row', alignItems: 'center', gap: 6}}>
        <View style={{width: 8, height: 8, borderRadius: 4, backgroundColor: color}} />
        <Text style={{color: theme.dim, fontSize: 12, fontWeight: '600'}}>{label}</Text>
      </View>
      <Text style={{color: theme.text, fontSize: 20, fontWeight: '700', marginTop: 4}}>
        {value}
      </Text>
      <Text style={{color: theme.dim, fontSize: 12}}>of {goal}</Text>
    </View>
  );
}

function Tile({theme, color, label, value, unit, sub, onPress}: {
  theme: Theme; color: string; label: string; value: string; unit?: string;
  sub?: string; onPress?: () => void;
}) {
  return (
    <TouchableOpacity
      activeOpacity={onPress ? 0.7 : 1}
      onPress={onPress}
      style={{
        width: '48.5%',
        backgroundColor: theme.card,
        borderRadius: 22,
        padding: 16,
        borderWidth: theme.dark ? 0 : StyleSheet.hairlineWidth,
        borderColor: theme.line,
      }}>
      <View style={{flexDirection: 'row', alignItems: 'center', gap: 8}}>
        <View style={{width: 26, height: 26, borderRadius: 13,
          backgroundColor: color + '26', alignItems: 'center', justifyContent: 'center'}}>
          <View style={{width: 10, height: 10, borderRadius: 5, backgroundColor: color}} />
        </View>
        <Text style={{color: theme.dim, fontSize: 13, fontWeight: '600'}}>{label}</Text>
      </View>
      <View style={{flexDirection: 'row', alignItems: 'baseline', gap: 4, marginTop: 12}}>
        <Text style={{color: theme.text, fontSize: 28, fontWeight: '700'}}>{value}</Text>
        {unit ? <Text style={{color: theme.dim, fontSize: 14, fontWeight: '600'}}>{unit}</Text> : null}
      </View>
      {sub ? (
        <Text style={{color: theme.dim, fontSize: 12, marginTop: 2}} numberOfLines={1}>{sub}</Text>
      ) : null}
    </TouchableOpacity>
  );
}

function SectionTitle({theme, color, title, right}: {
  theme: Theme; color: string; title: string; right?: string;
}) {
  return (
    <View style={{flexDirection: 'row', alignItems: 'center', gap: 8}}>
      <View style={{width: 10, height: 10, borderRadius: 5, backgroundColor: color}} />
      <Text style={{color: theme.text, fontSize: 18, fontWeight: '700', flex: 1}}>{title}</Text>
      {right ? (
        <Text style={{color: theme.dim, fontSize: 13, fontWeight: '600'}}>{right}</Text>
      ) : null}
    </View>
  );
}

const APP_VERSION = '1.0';

/** A titled group of list rows, like a phone's settings screen. */
function Group({theme, title, note, children}: {
  theme: Theme; title: string; note?: string; children: React.ReactNode;
}) {
  return (
    <View style={{marginBottom: 18}}>
      <Text style={{color: theme.dim, fontSize: 12, fontWeight: '700', letterSpacing: 0.6,
        marginLeft: 6, marginBottom: 8}}>{title.toUpperCase()}</Text>
      <View style={{backgroundColor: theme.card, borderRadius: 22, overflow: 'hidden',
        borderWidth: theme.dark ? 0 : StyleSheet.hairlineWidth, borderColor: theme.line}}>
        {children}
      </View>
      {note ? (
        <Text style={{color: theme.dim, fontSize: 12, marginLeft: 6, marginTop: 6}}>{note}</Text>
      ) : null}
    </View>
  );
}

/** Symbols that Android's font draws noticeably smaller than the rest. */
const SMALL_GLYPHS = '⏰↗◔◑◷↻⇩⇪▤▦▣▮↕↓↑';

function RowIcon({color, glyph}: {color: string; glyph: string}) {
  const big = SMALL_GLYPHS.includes(glyph);
  return (
    <View style={{width: 34, height: 34, borderRadius: 10, alignItems: 'center',
      justifyContent: 'center', backgroundColor: color + '26'}}>
      <Text style={{color, fontSize: big ? 24 : 17, lineHeight: big ? 28 : 22,
        fontWeight: '700'}}>{glyph + '︎'}</Text>
    </View>
  );
}

/** One settings row: icon, title and subtitle, then a value, control or chevron. */
function ListRow({theme, color, glyph, title, sub, value, right, chevron, onPress, disabled, last}: {
  theme: Theme; color: string; glyph: string; title: string; sub?: string; value?: string;
  right?: React.ReactNode; chevron?: boolean; onPress?: () => void; disabled?: boolean;
  last?: boolean;
}) {
  const body = (
    <View style={{flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14,
      paddingVertical: 12, opacity: disabled ? 0.45 : 1}}>
      <RowIcon color={color} glyph={glyph} />
      <View style={{flex: 1, paddingBottom: last ? 0 : 0}}>
        <Text style={{color: theme.text, fontSize: 15, fontWeight: '600'}}>{title}</Text>
        {sub ? (
          <Text style={{color: theme.dim, fontSize: 12, marginTop: 2}} numberOfLines={1}>{sub}</Text>
        ) : null}
      </View>
      {value ? (
        <Text style={{color: theme.dim, fontSize: 14, fontWeight: '600'}}>{value}</Text>
      ) : null}
      {right}
      {chevron ? <Text style={{color: theme.dim, fontSize: 22, marginTop: -2}}>›</Text> : null}
    </View>
  );
  return (
    <View>
      {onPress ? (
        <TouchableOpacity disabled={disabled} onPress={onPress}>{body}</TouchableOpacity>
      ) : body}
      {last ? null : (
        <View style={{height: StyleSheet.hairlineWidth, backgroundColor: theme.line,
          marginLeft: 60}} />
      )}
    </View>
  );
}

function Badge({theme, label}: {theme: Theme; label: string}) {
  return (
    <View style={{paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999,
      backgroundColor: theme.warn + '22'}}>
      <Text style={{color: theme.warn, fontSize: 11, fontWeight: '700'}}>{label}</Text>
    </View>
  );
}

/** Pill-shaped segmented control. */
function Segmented<T extends string>({theme, value, options, onChange}: {
  theme: Theme; value: T; options: [T, string][]; onChange: (v: T) => void;
}) {
  return (
    <View style={{flexDirection: 'row', padding: 4, borderRadius: 999,
      backgroundColor: theme.cardAlt}}>
      {options.map(([v, label]) => {
        const on = v === value;
        return (
          <TouchableOpacity key={v} style={{flex: 1, height: 38, alignItems: 'center',
            justifyContent: 'center'}} onPress={() => onChange(v)}>
            {on ? (
              <View style={{position: 'absolute', left: 0, right: 0, top: 0, bottom: 0,
                borderRadius: 999, backgroundColor: theme.accent}} />
            ) : null}
            <Text style={{color: on ? '#fff' : theme.text, fontWeight: '700', fontSize: 14}}>
              {label}
            </Text>
          </TouchableOpacity>
        );
      })}
    </View>
  );
}

/** A goal row with − and + buttons. */
function Stepper({theme, color, glyph, label, value, onMinus, onPlus, last}: {
  theme: Theme; color: string; glyph: string; label: string; value: string;
  onMinus: () => void; onPlus: () => void; last?: boolean;
}) {
  const btn = (text: string, onPress: () => void) => (
    <TouchableOpacity onPress={onPress} style={{width: 36, height: 36, borderRadius: 18,
      alignItems: 'center', justifyContent: 'center', backgroundColor: theme.cardAlt}}>
      <Text style={{color: theme.text, fontSize: 20, fontWeight: '700', marginTop: -2}}>{text}</Text>
    </TouchableOpacity>
  );
  return (
    <ListRow theme={theme} color={color} glyph={glyph} title={label} last={last}
      right={
        <View style={{flexDirection: 'row', alignItems: 'center', gap: 10}}>
          {btn('−', onMinus)}
          <Text style={{color: theme.text, fontSize: 15, fontWeight: '700', minWidth: 74,
            textAlign: 'center'}}>{value}</Text>
          {btn('+', onPlus)}
        </View>
      } />
  );
}

/** A round watch drawn from views, hands at `time`, glowing when connected. */
function WatchGlyph({theme, time, on}: {theme: Theme; time: Date; on: boolean}) {
  const D = 96;
  const hour = ((time.getHours() % 12) + time.getMinutes() / 60) * 30;
  const minute = (time.getMinutes() + time.getSeconds() / 60) * 6;
  const hand = (deg: number, len: number, w: number, color: string) => (
    <View style={{position: 'absolute', left: -3, top: -3, width: D, height: D,
      transform: [{rotate: `${deg}deg`}]}}>
      <View style={{position: 'absolute', left: D / 2 - w / 2, top: D / 2 - len,
        width: w, height: len + 4, borderRadius: w / 2, backgroundColor: color}} />
    </View>
  );
  const strap = (top: boolean) => (
    <View style={{width: 46, height: 18, backgroundColor: theme.cardAlt,
      borderTopLeftRadius: top ? 10 : 0, borderTopRightRadius: top ? 10 : 0,
      borderBottomLeftRadius: top ? 0 : 10, borderBottomRightRadius: top ? 0 : 10}} />
  );
  return (
    <View style={{alignItems: 'center'}}>
      {strap(true)}
      <View style={{width: D + 12, height: D + 12, borderRadius: (D + 12) / 2,
        alignItems: 'center', justifyContent: 'center',
        backgroundColor: on ? theme.good + '33' : theme.cardAlt}}>
        <View style={{width: D, height: D, borderRadius: D / 2, backgroundColor: '#05070a',
          borderWidth: 3, borderColor: on ? theme.good : theme.line}}>
          {Array.from({length: 12}, (_, i) => (
            <View key={i} style={{position: 'absolute', left: 0, top: 0, width: D - 6,
              height: D - 6, transform: [{rotate: `${i * 30}deg`}]}}>
              <View style={{position: 'absolute', left: (D - 6) / 2 - 1, top: 4,
                width: 2, height: i % 3 === 0 ? 8 : 4, backgroundColor: '#6b7280'}} />
            </View>
          ))}
          {hand(hour, 24, 4, '#e5e7eb')}
          {hand(minute, 36, 3, '#e5e7eb')}
          <View style={{position: 'absolute', left: D / 2 - 8, top: D / 2 - 8, width: 10,
            height: 10, borderRadius: 5, backgroundColor: on ? theme.good : theme.accent}} />
        </View>
      </View>
      {strap(false)}
    </View>
  );
}

function BatteryBar({theme, level, live}: {theme: Theme; level: number | null; live: boolean}) {
  const pct = level == null ? 0 : Math.max(0, Math.min(100, level));
  const color = pct <= 20 ? theme.heart : pct <= 40 ? theme.warn : theme.good;
  return (
    <View style={{marginTop: 10}}>
      <View style={{flexDirection: 'row', alignItems: 'center', gap: 8}}>
        <View style={{flex: 1, height: 8, borderRadius: 4, backgroundColor: theme.cardAlt,
          overflow: 'hidden'}}>
          {level != null ? (
            <View style={{width: `${pct}%`, height: 8, borderRadius: 4, backgroundColor: color}} />
          ) : null}
        </View>
        <Text style={{color: theme.text, fontWeight: '700', fontSize: 14}}>
          {level == null ? '—' : `${level}%`}
        </Text>
      </View>
      <Text style={{color: theme.dim, fontSize: 12, marginTop: 3}}>
        {level == null ? 'Battery unknown' : live ? 'Battery' : 'Battery, last known'}
      </Text>
    </View>
  );
}

/** A round icon button with a label under it, for quick actions. */
function RoundAction({theme, color, glyph, label, onPress, disabled, active}: {
  theme: Theme; color: string; glyph: string; label: string;
  onPress: () => void; disabled?: boolean; active?: boolean;
}) {
  return (
    <TouchableOpacity style={{alignItems: 'center', flex: 1, opacity: disabled ? 0.4 : 1}}
      disabled={disabled} onPress={onPress}>
      <View style={{width: 54, height: 54, borderRadius: 27, alignItems: 'center',
        justifyContent: 'center', backgroundColor: active ? color : color + '24'}}>
        <Text style={{fontSize: 22, color: active ? '#fff' : color, fontWeight: '700'}}>
          {glyph + '︎'}
        </Text>
      </View>
      <Text style={{color: theme.dim, fontSize: 12, fontWeight: '600', marginTop: 6}}
        numberOfLines={1}>{label}</Text>
    </TouchableOpacity>
  );
}

/** An on/off switch drawn from views. */
function Toggle({theme, on, onChange, disabled}: {
  theme: Theme; on: boolean; onChange: () => void; disabled?: boolean;
}) {
  return (
    <TouchableOpacity disabled={disabled} onPress={onChange}
      style={{width: 50, height: 30, borderRadius: 15, padding: 3,
        // In light mode cardAlt is almost white, which hid the white knob.
        backgroundColor: on ? theme.good : theme.dark ? theme.cardAlt : '#cbd2dd',
        opacity: disabled ? 0.5 : 1,
        alignItems: on ? 'flex-end' : 'flex-start'}}>
      <View style={{width: 24, height: 24, borderRadius: 12, backgroundColor: '#fff'}} />
    </TouchableOpacity>
  );
}

/** The long explanation, folded away behind "How it works". */
function Details({theme, children}: {theme: Theme; children: React.ReactNode}) {
  const [open, setOpen] = useState(false);
  return (
    <View style={{marginTop: 10}}>
      <TouchableOpacity onPress={() => setOpen(o => !o)}>
        <Text style={{color: theme.accent, fontWeight: '600', fontSize: 13}}>
          {open ? 'Hide details' : 'How it works'}
        </Text>
      </TouchableOpacity>
      {open ? (
        <Text style={{color: theme.dim, fontSize: 13, lineHeight: 19, marginTop: 6}}>
          {children}
        </Text>
      ) : null}
    </View>
  );
}

function PlayerButton({theme, glyph, onPress, primary, small}: {
  theme: Theme; glyph: string; onPress: () => void; primary?: boolean; small?: boolean;
}) {
  const d = primary ? 64 : small ? 40 : 50;
  return (
    <TouchableOpacity onPress={onPress}
      style={{width: d, height: d, borderRadius: d / 2, alignItems: 'center',
        justifyContent: 'center', backgroundColor: primary ? theme.sleep : theme.cardAlt}}>
      <Text style={{color: primary ? '#fff' : theme.text, fontSize: primary ? 24 : small ? 20 : 18,
        fontWeight: '700'}}>{glyph + '︎'}</Text>
    </TouchableOpacity>
  );
}

/** Recent readings as a row of bars, scaled between their own min and max. */
function MiniBars({values, color, track}: {values: number[]; color: string; track: string}) {
  if (values.length < 2) return null;
  const lo = Math.min(...values) - 5;
  const hi = Math.max(...values);
  return (
    <View style={{flexDirection: 'row', alignItems: 'flex-end', gap: 3, height: 56,
      marginTop: 10, padding: 6, borderRadius: 12, backgroundColor: track}}>
      {values.map((v, i) => (
        <View key={i} style={{flex: 1, borderRadius: 3, backgroundColor: color,
          opacity: i === values.length - 1 ? 1 : 0.55,
          height: Math.max(4, ((v - lo) / Math.max(1, hi - lo)) * 44)}} />
      ))}
    </View>
  );
}

/** Sleep ring target: eight hours. */
const SLEEP_GOAL_MIN = 480;

function hrZone(bpm: number): {label: string; color: string} {
  if (bpm < 50) return {label: 'Low', color: '#4cc3ff'};
  if (bpm <= 100) return {label: 'Resting', color: '#22c55e'};
  if (bpm <= 140) return {label: 'Elevated', color: '#f59e0b'};
  return {label: 'High', color: '#ff4d6d'};
}

function ZonePill({bpm, small}: {theme?: Theme; bpm: number; small?: boolean}) {
  const z = hrZone(bpm);
  return (
    <View style={{flexDirection: 'row', alignItems: 'center', gap: 6,
      paddingHorizontal: small ? 8 : 12, paddingVertical: small ? 3 : 6, borderRadius: 999,
      backgroundColor: z.color + '22'}}>
      <View style={{width: 7, height: 7, borderRadius: 4, backgroundColor: z.color}} />
      <Text style={{color: z.color, fontSize: small ? 11 : 13, fontWeight: '700'}}>{z.label}</Text>
    </View>
  );
}

/** Readings as bars, oldest to newest, with the time span underneath. */
function HeartChart({theme, readings}: {
  theme: Theme; readings: {bpm: number; when: Date}[];
}) {
  if (readings.length < 2) return null;
  const values = readings.map(r => r.bpm);
  const lo = Math.min(...values) - 5;
  const hi = Math.max(...values);
  const t = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return (
    <View style={{marginTop: 14}}>
      <View style={{flexDirection: 'row', alignItems: 'flex-end', gap: 4, height: 84}}>
        {readings.map((r, i) => (
          <View key={i} style={{flex: 1, borderRadius: 4,
            backgroundColor: i === readings.length - 1 ? theme.heart : theme.heart + '73',
            height: Math.max(6, ((r.bpm - lo) / Math.max(1, hi - lo)) * 84)}} />
        ))}
      </View>
      <View style={{flexDirection: 'row', justifyContent: 'space-between', marginTop: 6}}>
        <Text style={{color: theme.dim, fontSize: 11}}>{t(readings[0].when)}</Text>
        <Text style={{color: theme.dim, fontSize: 11}}>{t(readings[readings.length - 1].when)}</Text>
      </View>
    </View>
  );
}

function MiniStat({theme, label, value}: {theme: Theme; label: string; value: string}) {
  return (
    <View style={{flex: 1, alignItems: 'center'}}>
      <Text style={{color: theme.dim, fontSize: 11, fontWeight: '700', letterSpacing: 0.5}}>{label}</Text>
      <Text style={{color: theme.text, fontSize: 18, fontWeight: '800', marginTop: 2}}>{value}</Text>
    </View>
  );
}

function EmptyState({theme, color, glyph, title, text}: {
  theme: Theme; color: string; glyph: string; title: string; text: string;
}) {
  return (
    <View style={{alignItems: 'center', paddingVertical: 18}}>
      <View style={{width: 64, height: 64, borderRadius: 32, alignItems: 'center',
        justifyContent: 'center', backgroundColor: color + '22'}}>
        <Text style={{color, fontSize: 28}}>{glyph + '︎'}</Text>
      </View>
      <Text style={{color: theme.text, fontSize: 17, fontWeight: '700', marginTop: 12}}>{title}</Text>
      <Text style={{color: theme.dim, fontSize: 13, marginTop: 4, textAlign: 'center',
        lineHeight: 18, paddingHorizontal: 12}}>{text}</Text>
    </View>
  );
}

/** A one-line verdict on a night, from its length and deep share. */
function sleepQuality(n: P.SleepNight): string {
  const deep = n.deepMin / Math.max(1, n.totalMin);
  if (n.totalMin < 360) return 'Short night';
  if (deep >= 0.2 && n.awakeMin <= 30) return 'Restful night';
  if (n.awakeMin > 45) return 'Restless night';
  return 'Good night';
}

/** A row of bars over days, with first / last day labels. */
function Bars({theme, color, values, labels, goal, small}: {
  theme: Theme; color: string; values: number[]; labels: Date[]; goal?: number; small?: boolean;
}) {
  const h = small ? 48 : 96;
  const peak = Math.max(goal ?? 0, ...values, 1);
  const gap = values.length > 10 ? 2 : small ? 3 : 6;
  const fmt = (d: Date) => values.length > 10
    ? d.toLocaleDateString(undefined, {day: 'numeric', month: 'short'})
    : d.toLocaleDateString(undefined, {weekday: 'short'});
  return (
    <View style={{marginTop: small ? 8 : 14, marginBottom: 6}}>
      <View style={{flexDirection: 'row', alignItems: 'flex-end', height: h, gap}}>
        {values.map((v, i) => (
          <View key={i} style={{flex: 1, borderRadius: values.length > 10 ? 2 : 5,
            height: Math.max(3, (v / peak) * h),
            backgroundColor: v === 0 ? theme.cardAlt
              : goal != null && v >= goal ? color : color + (goal != null ? '73' : 'cc')}} />
        ))}
      </View>
      {labels.length ? (
        <View style={{flexDirection: 'row', justifyContent: 'space-between', marginTop: 4}}>
          <Text style={{color: theme.dim, fontSize: 10}}>{fmt(labels[0])}</Text>
          <Text style={{color: theme.dim, fontSize: 10}}>{fmt(labels[labels.length - 1])}</Text>
        </View>
      ) : null}
    </View>
  );
}

/** Seven days of steps; a bar turns solid once it reaches the goal. */
function WeekChart({theme, week, goal}: {
  theme: Theme; week: {day: Date; steps: number}[]; goal: number;
}) {
  const peak = Math.max(goal, ...week.map(d => d.steps), 1);
  const total = week.reduce((n, d) => n + d.steps, 0);
  const days = week.filter(d => d.steps > 0).length;
  return (
    <View style={{marginTop: 14}}>
      <View style={{flexDirection: 'row', justifyContent: 'space-between'}}>
        <Text style={{color: theme.dim, fontSize: 12, fontWeight: '700', letterSpacing: 0.5}}>THIS WEEK</Text>
        <Text style={{color: theme.dim, fontSize: 12}}>
          {days ? `avg ${Math.round(total / days).toLocaleString()} / day` : 'no data yet'}
        </Text>
      </View>
      <View style={{flexDirection: 'row', alignItems: 'flex-end', height: 96, gap: 8, marginTop: 10}}>
        {week.map((d, i) => {
          const hit = d.steps >= goal;
          return (
            <View key={i} style={{flex: 1, alignItems: 'center', justifyContent: 'flex-end', height: 96}}>
              <View style={{width: '100%', borderRadius: 6,
                height: Math.max(4, (d.steps / peak) * 96),
                backgroundColor: d.steps === 0 ? theme.cardAlt : hit ? theme.steps : theme.steps + '66'}} />
            </View>
          );
        })}
      </View>
      <View style={{flexDirection: 'row', gap: 8, marginTop: 6}}>
        {week.map((d, i) => (
          <Text key={i} style={{flex: 1, textAlign: 'center', fontSize: 11,
            fontWeight: i === 6 ? '800' : '600', color: i === 6 ? theme.text : theme.dim}}>
            {d.day.toLocaleDateString(undefined, {weekday: 'narrow'})}
          </Text>
        ))}
      </View>
    </View>
  );
}

/** Switches and choices for the watch + phone extras, saved as one JSON pref. */
interface Opts {
  bgSync: boolean;
  calendarBuzz: boolean;
  rainAlert: boolean;
  batteryAlert: boolean;
  heartAlert: boolean;
  /** Built-in face number by day / night; 0 = leave it alone. */
  dayFace: number;
  nightFace: number;
  /** Camera self-timer seconds and photos per shutter press. */
  cameraTimer: number;
  cameraBurst: number;
  autoBackup: boolean;
  healthAuto: boolean;
  /** Phone notifications on the watch, as reminders that buzz and show the text. */
  notifyWatch: boolean;
  notifyMessages: boolean;
  notifyCalls: boolean;
  notifyOther: boolean;
  /** Watch camera button = music play / pause. */
  shutterMusic: boolean;
  /** Notifications into the watch's own Messages / Chat / Missed calls apps (SocialExPush). */
  notifyNative: boolean;
  /** Show Google Maps turn directions on the watch's music screen. */
  navOnWatch: boolean;
  /** Buzz (with the instruction) when a turn is near - for walking. */
  navBuzz: boolean;
}

const DEFAULT_OPTS: Opts = {
  bgSync: false, calendarBuzz: false, rainAlert: false, batteryAlert: true, heartAlert: true,
  dayFace: 0, nightFace: 0, cameraTimer: 0, cameraBurst: 1, autoBackup: true, healthAuto: true,
  navOnWatch: true,
  navBuzz: true,
  notifyWatch: false, notifyMessages: true, notifyCalls: true, notifyOther: false,
  shutterMusic: false,
  notifyNative: true,
};

/** What the watch held when first read: 20 y, 160 cm, 60 kg. */
const DEFAULT_PROFILE: P.Profile = {sex: 0, age: 20, heightCm: 160, weightKg: 60};

/** Cut text to fit `max` UTF-8 bytes. */
function clipText(text: string, max: number): string {
  let t = text;
  while (P.utf8Length(t) > max) t = t.slice(0, -1);
  return t;
}

/** Minutes per km as m:ss. */
function paceLabel(secs: number, metres: number): string {
  if (metres < 50) return '—';
  const per = secs / (metres / 1000);
  return `${Math.floor(per / 60)}:${pad(Math.round(per % 60))}/km`;
}

/** A walk's route drawn from views: each GPS step is a short rotated bar. */
function RouteView({theme, points}: {theme: Theme; points: [number, number, number][]}) {
  const size = 64;
  const pts = points.length > 160
    ? points.filter((_, i) => i % Math.ceil(points.length / 160) === 0)
    : points;
  if (pts.length < 2) {
    return (
      <View style={{width: size, height: size, borderRadius: 14, backgroundColor: theme.cardAlt,
        alignItems: 'center', justifyContent: 'center'}}>
        <Text style={{color: theme.dim, fontSize: 10}}>no route</Text>
      </View>
    );
  }
  const lats = pts.map(p => p[1]);
  const lons = pts.map(p => p[2]);
  const midLat = (Math.min(...lats) + Math.max(...lats)) / 2;
  const k = Math.cos((midLat * Math.PI) / 180);
  const xs = lons.map(l => l * k);
  const span = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...lats) - Math.min(...lats), 1e-6);
  const pad0 = 8;
  const scale = (size - pad0 * 2) / span;
  const minX = Math.min(...xs);
  const maxLat = Math.max(...lats);
  const xy = pts.map((p, i) => ({x: pad0 + (xs[i] - minX) * scale, y: pad0 + (maxLat - p[1]) * scale}));
  return (
    <View style={{width: size, height: size, borderRadius: 14, backgroundColor: theme.cardAlt, overflow: 'hidden'}}>
      {xy.slice(1).map((b, i) => {
        const a = xy[i];
        const len = Math.hypot(b.x - a.x, b.y - a.y);
        const ang = Math.atan2(b.y - a.y, b.x - a.x);
        return (
          <View key={i} style={{position: 'absolute', left: (a.x + b.x) / 2 - len / 2,
            top: (a.y + b.y) / 2 - 1.5, width: Math.max(len, 1), height: 3, borderRadius: 1.5,
            backgroundColor: theme.active, transform: [{rotate: `${ang}rad`}]}} />
        );
      })}
      <View style={{position: 'absolute', left: xy[0].x - 3, top: xy[0].y - 3, width: 6, height: 6,
        borderRadius: 3, backgroundColor: theme.good}} />
      <View style={{position: 'absolute', left: xy[xy.length - 1].x - 3, top: xy[xy.length - 1].y - 3,
        width: 6, height: 6, borderRadius: 3, backgroundColor: theme.heart}} />
    </View>
  );
}

/** One-tap reminder sets for the watch, repeating every day. */
const PRESETS: {label: string; type: number; text: string; times: [number, number][]}[] = [
  {label: 'Water 4x a day', type: P.REMINDER_TYPE_CUSTOM, text: 'Drink water', times: [[10, 0], [13, 0], [16, 0], [19, 0]]},
  {label: 'Medicine 9 & 21', type: 1, text: '', times: [[9, 0], [21, 0]]},
  {label: 'Bedtime 22:30', type: 3, text: '', times: [[22, 30]]},
  {label: 'Stretch break 15:00', type: 5, text: '', times: [[15, 0]]},
];

/** A symbol for a WMO weather code. */
function weatherGlyph(wmo: number): string {
  const g = wmo <= 1 ? '☀' : wmo <= 3 ? '☁' : wmo === 45 || wmo === 48 ? '≋'
    : (wmo >= 71 && wmo <= 77) || wmo === 85 || wmo === 86 ? '❄'
      : wmo >= 95 ? '⚡' : '☂';
  return g + '\uFE0E';
}

/** One night's deep / light / awake split as a single stacked bar. */
function StageBar({theme, deep, light, awake, compact}: {
  theme: Theme; deep: number; light: number; awake: number; compact?: boolean;
}) {
  const total = Math.max(1, deep + light + awake);
  const parts = [
    {label: 'Deep', min: deep, color: '#5b4bdb'},
    {label: 'Light', min: light, color: theme.sleep},
    {label: 'Awake', min: awake, color: theme.weather},
  ];
  return (
    <View style={{marginTop: compact ? 0 : 12}}>
      <View style={{flexDirection: 'row', height: compact ? 8 : 12, borderRadius: 6, overflow: 'hidden',
        backgroundColor: theme.cardAlt}}>
        {parts.map(p => p.min > 0 ? (
          <View key={p.label} style={{flex: p.min / total, backgroundColor: p.color}} />
        ) : null)}
      </View>
      {compact ? null : <View style={{flexDirection: 'row', gap: 14, marginTop: 6}}>
        {parts.map(p => (
          <View key={p.label} style={{flexDirection: 'row', alignItems: 'center', gap: 5}}>
            <View style={{width: 8, height: 8, borderRadius: 4, backgroundColor: p.color}} />
            <Text style={{color: theme.dim, fontSize: 12}}>
              {p.label} {Math.floor(p.min / 60) ? `${Math.floor(p.min / 60)}h ` : ''}{p.min % 60}m
            </Text>
          </View>
        ))}
      </View>}
    </View>
  );
}

/** Tab icons drawn from views, so they look the same on every phone. */
function TabIcon({tab, color}: {tab: Tab; color: string}) {
  if (tab === 'today') {
    return (
      <View style={{width: 22, height: 22, borderRadius: 11, borderWidth: 2.5,
        borderColor: color, alignItems: 'center', justifyContent: 'center'}}>
        <View style={{width: 9, height: 9, borderRadius: 4.5, borderWidth: 2.5,
          borderColor: color}} />
      </View>
    );
  }
  if (tab === 'health') {
    // Text presentation selector keeps Android from drawing an emoji.
    return <Text style={{fontSize: 21, lineHeight: 24, color}}>{'♥︎'}</Text>;
  }
  if (tab === 'watch') {
    return (
      <View style={{alignItems: 'center'}}>
        <View style={{width: 8, height: 4, backgroundColor: color, borderTopLeftRadius: 2,
          borderTopRightRadius: 2}} />
        <View style={{width: 16, height: 16, borderRadius: 5, borderWidth: 2.5,
          borderColor: color}} />
        <View style={{width: 8, height: 4, backgroundColor: color, borderBottomLeftRadius: 2,
          borderBottomRightRadius: 2}} />
      </View>
    );
  }
  return (
    <View style={{gap: 3.5, paddingVertical: 3}}>
      {[0, 1, 2].map(i => (
        <View key={i} style={{width: 18, height: 2.5, borderRadius: 2, backgroundColor: color}} />
      ))}
    </View>
  );
}

function TabBar({theme, tab, onChange}: {
  theme: Theme; tab: Tab; onChange: (t: Tab) => void;
}) {
  return (
    <View style={{
      flexDirection: 'row',
      backgroundColor: theme.card,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.line,
      paddingTop: 8,
      paddingBottom: 8,
    }}>
      {(Object.keys(TAB_TITLES) as Tab[]).map(t => {
        const on = t === tab;
        return (
          <TouchableOpacity key={t} style={{flex: 1, alignItems: 'center'}}
            onPress={() => onChange(t)}>
            <View style={{
              width: 56, height: 32,
              alignItems: 'center', justifyContent: 'center',
            }}>
              {/* Mounted only when active: Android drops the corner radius
                  when a view's background turns from transparent to a colour. */}
              {on ? (
                <View style={{position: 'absolute', left: 0, top: 0, width: 56, height: 32,
                  borderRadius: 16, backgroundColor: theme.accent + '2a'}} />
              ) : null}
              <TabIcon tab={t} color={on ? theme.accent : theme.dim} />
            </View>
            <Text style={{fontSize: 12, marginTop: 2, fontWeight: on ? '700' : '500',
              color: on ? theme.accent : theme.dim}}>
              {TAB_TITLES[t]}
            </Text>
          </TouchableOpacity>
        );
      })}
    </View>
  );
}

function delay(ms: number): Promise<void> {
  return new Promise<void>(resolve => {
    setTimeout(() => resolve(), ms);
  });
}

function Card({theme, children}: {theme: Theme; children: React.ReactNode}) {
  return (
    <View
      style={{
        backgroundColor: theme.card,
        borderRadius: 22,
        padding: 18,
        marginBottom: 12,
        borderWidth: theme.dark ? 0 : StyleSheet.hairlineWidth,
        borderColor: theme.line,
      }}>
      {children}
    </View>
  );
}

function Row({children}: {children: React.ReactNode}) {
  return (
    <View style={{flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 10}}>
      {children}
    </View>
  );
}

function Stat({
  theme, label, value, tone = 'normal',
}: {theme: Theme; label: string; value: string; tone?: 'normal' | 'warn'}) {
  return (
    <View style={{flex: 1}}>
      <Text style={{color: theme.dim, fontSize: 12}}>{label}</Text>
      <Text
        style={{
          color: tone === 'warn' ? theme.warn : theme.text,
          fontSize: 20,
          fontWeight: '600',
        }}>
        {value}
      </Text>
    </View>
  );
}

function Button({
  theme, label, onPress, tone = 'plain', disabled,
}: {
  theme: Theme; label: string; onPress: () => void;
  tone?: 'plain' | 'primary'; disabled?: boolean;
}) {
  return (
    <TouchableOpacity
      onPress={onPress}
      disabled={disabled}
      style={{
        flex: 1,
        paddingVertical: 13,
        borderRadius: 999,
        alignItems: 'center',
        opacity: disabled ? 0.4 : 1,
        backgroundColor: tone === 'primary' ? theme.accent : theme.cardAlt,
      }}>
      <Text
        style={{
          color: tone === 'primary' ? '#fff' : theme.text,
          fontWeight: '600',
        }}>
        {label}
      </Text>
    </TouchableOpacity>
  );
}

function Field({
  theme, label, value, onChange,
}: {theme: Theme; label: string; value: string; onChange: (v: string) => void}) {
  return (
    <View style={{flex: 1}}>
      <Text style={{color: theme.dim, fontSize: 12}}>{label}</Text>
      <TextInput
        value={value}
        onChangeText={onChange}
        keyboardType="decimal-pad"
        placeholder="0"
        placeholderTextColor={theme.dim}
        style={{
          color: theme.text,
          fontSize: 18,
          borderBottomWidth: StyleSheet.hairlineWidth,
          borderBottomColor: theme.line,
          paddingVertical: 6,
        }}
      />
    </View>
  );
}

/** A plain bar chart; no charting dependency for something this simple. */
function StepChart({theme, rows}: {theme: Theme; rows: P.SportRecord[]}) {
  if (!rows.length) return null;
  const recent = rows.slice(-40);
  const peak = Math.max(...recent.map(r => r.steps), 1);
  const t = (r: P.SportRecord) => {
    const d = P.recordDate(r.timestamp);
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };
  return (
    <View style={{marginTop: 14}}>
      <Text style={{color: theme.dim, fontSize: 12, marginBottom: 8}}>
        Peak {peak.toLocaleString()} steps in one interval
      </Text>
      <View style={{flexDirection: 'row', alignItems: 'flex-end', height: 90, gap: 3}}>
        {recent.map(r => (
          <View
            key={r.timestamp}
            style={{
              flex: 1,
              height: Math.max(2, (r.steps / peak) * 90),
              backgroundColor: theme.steps,
              opacity: 0.35 + 0.65 * (r.steps / peak),
              borderRadius: 4,
            }}
          />
        ))}
      </View>
      <View style={{flexDirection: 'row', justifyContent: 'space-between', marginTop: 6}}>
        <Text style={{color: theme.dim, fontSize: 11}}>{t(recent[0])}</Text>
        <Text style={{color: theme.dim, fontSize: 11}}>{t(recent[recent.length - 1])}</Text>
      </View>
    </View>
  );
}

// ------------------------------------------------------------------ utils

function decodeAscii(bytes: Uint8Array): string {
  return Array.from(bytes)
    .filter(b => b >= 32 && b < 127)
    .map(b => String.fromCharCode(b))
    .join('');
}

function formatTime(d: Date) {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function makeStyles(theme: Theme) {
  return StyleSheet.create({
    root: {flex: 1, backgroundColor: theme.bg},
    scroll: {paddingHorizontal: 16, paddingTop: 4, paddingBottom: 24},
    header: {
      flexDirection: 'row', alignItems: 'center',
      paddingHorizontal: 20, paddingTop: 12, paddingBottom: 12,
    },
    kicker: {color: theme.dim, fontSize: 13, fontWeight: '600', letterSpacing: 0.3},
    title: {color: theme.text, fontSize: 32, fontWeight: '800', marginTop: 2},
    pill: {
      flexDirection: 'row', alignItems: 'center', gap: 8,
      paddingHorizontal: 14, paddingVertical: 9, borderRadius: 999,
      backgroundColor: theme.card,
      borderWidth: StyleSheet.hairlineWidth, borderColor: theme.line,
    },
    pillOn: {borderColor: theme.good},
    pillDot: {width: 8, height: 8, borderRadius: 4},
    pillText: {color: theme.text, fontWeight: '700', fontSize: 14},
    hero: {
      backgroundColor: theme.card, borderRadius: 26, padding: 20,
      marginBottom: 12, alignItems: 'center',
      borderWidth: theme.dark ? 0 : StyleSheet.hairlineWidth, borderColor: theme.line,
    },
    ringCenter: {position: 'absolute', alignItems: 'center'},
    ringValue: {color: theme.text, fontSize: 28, fontWeight: '800'},
    ringUnit: {color: theme.dim, fontSize: 13, fontWeight: '600'},
    legend: {flexDirection: 'row', gap: 10, marginTop: 20, alignSelf: 'stretch'},
    heroFoot: {color: theme.dim, fontSize: 12, marginTop: 14},
    tileGrid: {
      flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between',
      rowGap: 12, marginBottom: 12,
    },
    tileLabel: {color: theme.dim, fontSize: 12, fontWeight: '700', letterSpacing: 0.4},
    eventRow: {
      flexDirection: 'row', gap: 12, backgroundColor: theme.card,
      borderRadius: 22, padding: 16, marginBottom: 12,
      borderWidth: theme.dark ? 0 : StyleSheet.hairlineWidth, borderColor: theme.line,
    },
    eventBar: {width: 4, borderRadius: 2},
    eventTitle: {color: theme.text, fontSize: 17, fontWeight: '700', marginTop: 2},
    cardTitle: {color: theme.text, fontSize: 18, fontWeight: '700'},
    bigNumber: {fontSize: 44, fontWeight: '800'},
    heroStats: {
      flexDirection: 'row', alignSelf: 'stretch', marginTop: 16, padding: 12,
      borderRadius: 16, backgroundColor: theme.cardAlt,
    },
    heroStatValue: {color: theme.text, fontSize: 18, fontWeight: '700', marginTop: 2},
    actionRow: {flexDirection: 'row', alignSelf: 'stretch', marginTop: 18, gap: 6},
    faceDial: {alignItems: 'center', padding: 3, borderRadius: 16, borderWidth: 2, borderColor: 'transparent'},
    faceDialOn: {borderColor: theme.accent, backgroundColor: theme.accent + '14'},
    faceDialImage: {width: 76, height: 76, borderRadius: 38},
    faceDialNum: {color: theme.dim, fontWeight: '700', fontSize: 13, marginTop: 4},
    facePick: {alignItems: 'center', padding: 3, borderRadius: 12, borderWidth: 2, borderColor: 'transparent'},
    faceChipImage: {width: 44, height: 44, borderRadius: 22},
    faceEmpty: {alignItems: 'center', justifyContent: 'center', backgroundColor: theme.cardAlt,
      borderWidth: 1, borderColor: theme.line, borderStyle: 'dashed'},
    faceEmptyText: {color: theme.dim, fontSize: 20, fontWeight: '700'},
    listRow: {
      flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 12, paddingTop: 12,
      borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.line,
    },
    listTime: {color: theme.text, fontSize: 30, fontWeight: '700'},
    listLabel: {color: theme.text, fontSize: 14, fontWeight: '600'},
    iconButton: {
      width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center',
      backgroundColor: theme.cardAlt,
    },
    formBox: {
      marginTop: 14, padding: 14, borderRadius: 18, backgroundColor: theme.bg,
      borderWidth: StyleSheet.hairlineWidth, borderColor: theme.line,
    },
    timerPreset: {
      flex: 1, aspectRatio: 1, borderRadius: 999, alignItems: 'center', justifyContent: 'center',
      borderWidth: 2, borderColor: theme.active + '66',
    },
    timerPresetValue: {color: theme.text, fontSize: 18, fontWeight: '800'},
    timerPresetUnit: {color: theme.dim, fontSize: 11, fontWeight: '600'},
    albumArt: {
      width: 56, height: 56, borderRadius: 14, alignItems: 'center', justifyContent: 'center',
      backgroundColor: theme.sleep + '26',
    },
    playerRow: {
      flexDirection: 'row', alignItems: 'center', justifyContent: 'space-evenly', marginTop: 16,
    },
    divider: {height: StyleSheet.hairlineWidth, backgroundColor: theme.line, marginVertical: 16},
    weatherIcon: {
      width: 92, height: 92, borderRadius: 46, alignItems: 'center', justifyContent: 'center',
      backgroundColor: theme.weather + '1f',
    },
    forecastRow: {
      flexDirection: 'row', marginTop: 16, paddingVertical: 12, borderRadius: 16,
      backgroundColor: theme.cardAlt,
    },
    dateBlock: {
      width: 46, height: 46, borderRadius: 12, alignItems: 'center', justifyContent: 'center',
      backgroundColor: theme.accent + '1f',
    },
    sysLabel: {color: theme.text, fontSize: 15, fontWeight: '600'},
    changePill: {paddingHorizontal: 10, paddingVertical: 6, borderRadius: 999, marginBottom: 6},
    trendSplit: {flexDirection: 'row', marginTop: 14, padding: 12, borderRadius: 16,
      backgroundColor: theme.cardAlt},
    badgeGrid: {flexDirection: 'row', flexWrap: 'wrap', marginTop: 14, rowGap: 14},
    badge: {width: '20%', alignItems: 'center', paddingHorizontal: 2},
    badgeIcon: {width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center'},
    badgeTitle: {color: theme.text, fontSize: 11, fontWeight: '700', marginTop: 6, textAlign: 'center'},
    badgeDetail: {color: theme.dim, fontSize: 9, marginTop: 1, textAlign: 'center'},
    statRow: {
      flexDirection: 'row', marginTop: 16, paddingVertical: 12, borderRadius: 16,
      backgroundColor: theme.cardAlt,
    },
    appIcon: {
      width: 64, height: 64, borderRadius: 18, alignItems: 'center', justifyContent: 'center',
      backgroundColor: '#0b1220',
    },
    logBox: {
      marginHorizontal: 14, marginBottom: 14, padding: 12, borderRadius: 14,
      backgroundColor: theme.bg,
    },
    bigUnit: {color: theme.dim, fontSize: 16, fontWeight: '700'},
    musicTrack: {
      color: theme.text,
      fontSize: 17,
      fontWeight: '600',
      marginTop: 10,
    },
    alarmRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      marginTop: 12,
      paddingTop: 10,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.line,
    },
    alarmTime: {color: theme.text, fontSize: 24, fontWeight: '700'},
    alarmKind: {color: theme.dim, fontSize: 14, fontWeight: '600'},
    alarmText: {color: theme.text, fontSize: 14, marginTop: 2},
    typeRow: {flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 8},
    reminderInput: {
      color: theme.text,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.line,
      fontSize: 16,
      paddingVertical: 8,
      marginTop: 8,
    },
    alarmChip: {
      paddingHorizontal: 14,
      paddingVertical: 9,
      borderRadius: 999,
      backgroundColor: theme.cardAlt,
    },
    alarmChipOn: {backgroundColor: theme.accent, borderColor: theme.accent},
    alarmChipText: {color: theme.text, fontWeight: '600'},
    dayRow: {flexDirection: 'row', gap: 6, marginTop: 10, marginBottom: 6},
    dayChip: {
      flex: 1,
      paddingVertical: 9,
      borderRadius: 999,
      alignItems: 'center',
      backgroundColor: theme.cardAlt,
    },
    ringBanner: {
      backgroundColor: '#e5383b',
      borderRadius: 22,
      padding: 16,
      marginBottom: 12,
    },
    ringTitle: {color: '#fff', fontSize: 17, fontWeight: '700'},
    ringAction: {color: '#fff', fontSize: 14, marginTop: 4, opacity: 0.9},
    faceProof: {
      flexDirection: 'row',
      gap: 12,
      alignItems: 'center',
      marginTop: 12,
    },
    facePreview: {
      width: 96,
      height: 96,
      borderRadius: 48,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.line,
    },
    notSupported: {
      color: theme.warn,
      fontSize: 13,
      fontWeight: '600',
      marginTop: 4,
    },
    dim: {color: theme.dim, fontSize: 13, marginTop: 4, lineHeight: 18},
    disabled: {opacity: 0.4},
    faceGrid: {flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12},
    faceChip: {
      width: 46, height: 46, borderRadius: 23,
      alignItems: 'center', justifyContent: 'center',
      backgroundColor: theme.cardAlt,
    },
    faceChipActive: {backgroundColor: theme.accent, borderColor: theme.accent},
    faceText: {color: theme.text, fontWeight: '600'},
    faceTextActive: {color: '#fff'},
    logLine: {color: theme.dim, fontSize: 11, fontFamily: 'monospace', marginTop: 2},
  });
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}
