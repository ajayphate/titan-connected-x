# Development log

The running notes kept while this app was built and tested against a real
Titan Connected X. Kept because it records what the watch actually does -
including everything that turned out to be impossible - rather than what its
protocol appears to allow. Device identifiers are masked; the serial and
advertised name of your own watch will differ.

See [the README](../README.md) for what the app does and how to build it.


A second implementation of the Titan Connected X (Appscomm **P01B**) companion
app, in React Native. No account, no login, no server.

Installs as **`com.titanwatch.rn`**, deliberately different from the plain-Java
app's `com.titanwatch` so both can sit on the phone together. They are signed
with different keys, so a shared id would have made this uninstallable
alongside it.

## Status — tested on hardware

Built and run on an **Android 12 phone**, against the real watch.

### Full pass, 29 Nov 2026 07:00–07:09

Every control in the app driven in one sitting, each result read back from the
watch rather than taken from the button that sent it.

| Feature | Result |
|---|---|
| Scan & connect | found `TITAN_90116_XXXX`, serial `2102107000XX` |
| Battery / watch time | 54%, 07:00:56, drift +2s |
| Sync time | `ack 0x4: OK` |
| Refresh | watch time and hand positions both re-read |
| Watch face | set 3 → 5 → 3, each confirmed by read-back (`ack 0x5: OK`) |
| Hand calibration | declared hour 7, minute 2 — `ack 0xba: OK`, read-back followed |
| Pull history | 0 sport, 0 sleep, 4 heart rate; HR 74–91 bpm (avg 83) |
| Import backup | 46 records, 8,094 steps / 5.8 km / 676 kcal, chart peak 1,125 |
| Notifications — test frames | `ack 0x71: failed` → retry → `OK`; nothing on the dial, as documented |
| Notifications — forwarding | real Android notification captured and pushed: `-> watch: Regression: TestTag`, `ack 0x73` after retry |
| Remote shutter | `TitanWatch_<timestamp>.jpg`, 1.3 MB, card counted it |
| Heart-rate alarm | on then off, `ack 0x5d: OK` both ways, state read back each time |
| Brightness | set to 8, `ack 0x7: OK` |
| Disconnect / reconnect | clean both ways, all fields repopulated |

**Drift sits at a steady +2s even straight after a sync.** It does not grow, so
it is the round trip rather than the watch losing time — the reading is already
a couple of seconds old by the time it is compared.

**The watch holds no sport records, and that is correct.** The bind handshake
wiped them at about 02:30 the same morning and nothing was walked between then
and the test. Reading the live daily counters (class `0x57`) returned twenty
zero bytes — steps, calories, distance, sleep and sport time all zero — which
is what an unworn watch should say. Heart rate survived the wipe and still
reads. The 8,094 steps the app shows all come from the import.

### Earlier pass

| Feature | Result |
|---|---|
| Battery / watch time | 78%, 22:31:33, drift +6s |
| Pull history | 8,106 steps, 5.8 km, 677 kcal, HR 74–91 (avg 81), chart renders |

The totals cross-check against the independent Python implementation, which
read 8,094 steps when the watch held 46 records; it then held 47, so the
difference was new data rather than a parsing discrepancy.

## Layout

| File | Role |
|---|---|
| `src/protocol.ts` | the Appscomm protocol — frames, reassembly, record parsing, base64 |
| `src/watch.ts` | BLE via `react-native-ble-plx`, the command queue, the `0x03` marker |
| `App.tsx` | UI: cards, dark mode, face grid, step chart, live stats |

## Three things learned by testing

**The write worked; the read was dropped.** Tapping a face left the UI showing
the old value, yet the watch had genuinely changed. The command queue used a
fixed 600 ms gap between commands, which was too short while the watch was busy
applying a change, so the follow-up read's reply went missing. It now waits for
the BLE bus to fall quiet instead of guessing — which also suits bulk reads
that stream dozens of frames. Easy to misdiagnose as a failed write.

**Drift was lying.** It showed `+6s`, then `+50s` a minute later with no
re-read, because it compared a stale reading against `Date.now()`. It now
measures against the moment the reading was taken.

**Subscribe before sending.** Enabling notifications is asynchronous. A command
sent before the subscription is live gets a reply with nothing listening. The
same bug bit the Java version's face field.

## Notifications - accepted by the watch, never displayed

**This does not work, and the watch is why.** The protocol side is correct and
verified; the firmware simply has no display for it. The app says so on the
card rather than presenting a feature that does nothing.

What was eliminated, each read back over the wire rather than taken from the
watch's own settings screens:

| Hypothesis | Finding |
|---|---|
| Wrong payload format | Was genuinely wrong, and is fixed - see below |
| Notification switches off | Class `0x90` reads `f2 ff ff 7f`: call, SMS, social all ON |
| Do Not Disturb on | Class `0x15` reads `00 16 00 07 00` - switch byte 0 |
| Missing capability handshake | Class `0x9a` ProtocolSet does not reply; unimplemented |
| Not bound to a phone | Bind handshake ran; pushes still invisible (and it wiped the step history - see the protocol notes) |
| Message sitting on a list page | The firmware's page types have no notifications page at all |

**The format really was wrong, and fixing it changed nothing.** Every early
test sent a notification as a single frame. The original app never does that -
`sendSMS` / `sendSocial` / `sendEmail` each send *four*:

| # | Class | Content |
|---|---|---|
| 1 | `0x71` SMS / `0x73` social | `[0]` + title |
| 2 | same | `[1]` + body |
| 3 | same | `[2]` + `yyyyMMdd'T'HHmmss`, US-ASCII, 15 chars, length fixed at 16 |
| 4 | `0x72` | `[kind][count]` |

A single frame is a fragment of a message that is never completed, which is
exactly consistent with a clean `SUCCESS` and a blank dial. Sending the full
sequence is accepted in full - and still shows nothing. So the ack means the
command parsed, not that anything was rendered.

## Notifications - how the code works


Phone notifications are captured by a `NotificationListenerService` and pushed
to the watch:

```
0x70  PhoneNamePush   type 0 incoming call, 2 missed call
0x71  SmsPush
0x73  SocialPush      type byte selects the app icon
```

All are `[type][UTF-8 text]` with action `0x71`. Access is a system settings
toggle, not a runtime permission, so the app detects the state and opens that
screen for you.

### Two findings that cost real time

**Frames longer than 20 bytes must be chunked.** The MTU is 23, so the ATT
payload is 20. Sending a longer frame in one write makes the watch see a
truncated command and answer *"not supported"* — which looks exactly like a
missing feature. Every command before notifications happened to fit in a single
write, so this never surfaced; the decompiled app's `continueSendBytes` exists
for precisely this. Push text is also clipped to 60 characters.

**The watch rejects every second push.** With chunking fixed, the same payload
alternates `FAILED`, `SUCCESS`, `FAILED`, `SUCCESS`… perfectly. Verified to be
independent of:

- text content and length (unique text each time behaves identically)
- spacing (tested at 1s, 8s and 15s between pushes)
- connection (same within one connection and across reconnects)
- subscription handling (one subscription for all pushes behaves the same)

Raw replies are clean, single frames — `6f 01 81 02 00 71 01 8f` then
`6f 01 81 02 00 71 00 8f`. Nothing in the decompiled app explains it, so the
cause is **unknown**. Because the alternation is exact, the app retries once on
a rejected push, which always lands:

```
ack 0x71: failed
push rejected; retrying once
ack 0x71: OK
```

## Photo watch face

Pick a photo and the app converts it to the watch's own face format: a 240x240
image plus a 180x180 thumbnail, packed to 16-bit colour, with the CRC the watch
checks. The file lands in the app's external files directory as
`photo_face.bin`, ready for the PC tool `face_upload.py` on a PC.

**Send to watch** then streams it. This is the one operation in the app that
can leave the watch unusable: a face travels only over the Nordic/Apollo DFU
service, which the watch exposes solely in its bootloader, so sending one
restarts it into the same mode a firmware flash uses - and the original Titan
app that would recover a failed flash no longer works. The button asks for
confirmation in those words before anything is armed. See the protocol notes.

The transfer runs in two parts with a reboot between them. The app asks the
watch where the face goes (`0x20` get, read-only), tells it to expect one
(`0x20` set, the point of no return), drops the BLE link, and then
`FaceUpload.kt` opens its own connection to the bootloader and streams 972
packets over `1531`/`1532`.

The bulk transfer is native rather than `ble-plx` on purpose: it is some nine
thousand 20-byte ATT writes, each waiting on a callback, and a stall partway
through is the failure that strands the watch. That is not work to route
through the JS bridge.

The encoding runs in Kotlin (`PhotoFace.kt`), not JavaScript, because it is
bitmap work - 180 KB of pixels would otherwise cross the bridge for no gain.

Three decisions worth knowing:

**The preview is decoded back out of the encoded bytes**, not the source photo
scaled down. Showing the original would hide exactly what the conversion costs;
showing the round trip makes the colour loss visible before anyone commits to a
flash.

**The picker is the document picker, not a media permission.** The user grants
access to the one image they choose, so there is no manifest permission, no
runtime prompt, and the same behaviour from Android 6 to 14.

**Mode 5 is not RGB565.** It keeps 5/6/5 bits but orders them blue, green, red
from the top bit. Decoding as RGB565 swaps red and blue - and still looks like
a photograph, so it is easy to miss.

Verified on device up to the point of no return: the card renders, **Send to
watch** appears only once a face is built and only enables while connected, and
tapping it reads the slot from the watch and raises the confirmation. The log
reads:

```
Built photo face: 1,80,000 bytes, crc 0x227f
Face slot 4001 at 0x5a20000
Face send cancelled. Nothing was sent.
```

That slot and address match what `../face_upload.py inspect` reads from a PC -
two independent implementations of the same parse agreeing. **The transfer
itself has never been run**, here or from the PC, so the DFU half is tested
only as far as a watch that has not been armed allows.

Verified on device: the test image converted to 180,000 bytes, crc `0x227f`,
and the file pulled off the phone decodes in the Python tool to exactly the
right colours - `(255,0,0)`, `(0,255,0)`, `(0,0,255)`, `(255,255,0)` in the
four quadrants, with the thumbnail at the right offset and size.

The CRC differs from what `photo_face.py` produces for the same source image
(`0x31ee`). That is not a disagreement about the format - Android's
`createScaledBitmap` and Pillow's Lanczos filter simply resample differently,
so the pixels differ at every edge. Both files are valid; the checksum is
computed over whatever pixels result.

## Importing a backup

The watch's storage is not permanent - the bind handshake erases every sport
record and there is no way to write them back. After that happened here, the
app showed 0 steps for history that demonstrably existed, which is honest but
useless. **Import backup** reads a CSV export instead.

Place a `pull_data.py` export on the phone as:

```powershell
adb push backup_prebind\sport_data.csv /sdcard/Android/data/com.titanwatch.rn/files/sport_backup.csv
```

That is the app's own external files directory, so it needs no storage
permission and `adb push` can reach it. Reading from Downloads would mean
MediaStore or the document picker - not worth a dependency for a file placed
once.

Verified on device: 46 records imported, reading 8,094 steps / 5.8 km / 676
kcal, which matches what the Python tool read from the watch while it still
held those same 46 records.

Two decisions worth knowing:

**Merged by timestamp, not by index.** The watch renumbers records from zero
after a wipe, so an archived index collides with a live record that is not the
same reading. Timestamps do not collide that way. Live records win on a tie,
being the watch's current truth.

**Archived records are held separately from pulled ones**, so pulling from the
watch cannot silently discard the import. The card states how many records came
from a backup rather than blending them invisibly into the totals.

## Remote shutter

Press the camera button on the watch and the phone opens a camera screen with
a live preview, takes the photo once the camera is ready, and saves it to
`Pictures/TitanWatch` - which the gallery shows. Every further press while
the screen is open takes another.

Verified with the real watch:

```
watch button pressed
CameraActivity opened by itself
TitanWatch_20261129_112143.jpg   3264x2448   saved to the gallery
"Saved to Gallery - 1 photo - press the watch again"
```

**It replaced a capture with no preview.** The first version shot blind, which
worked but was impossible to judge from the wrist - no framing, no flash, no
sound. `CameraActivity.kt` now shows the viewfinder, plays the shutter sound,
flashes the screen, and counts photos. It also has an on-screen shutter, a
front/back switch (a selfie with the watch as remote), and a close button. It
can show over the lock screen.

**The watch is acknowledged afterwards.** The original app answers every
watch-triggered photo a second after it saves, with `6f 01 81 02 00 d1 00 8f`
on the 8003 bulk channel - a status reply naming the take-photo command with
status 0. This app never used to; it does now.

**Checking the photo.** After each save the camera screen says "Photo saved
to Gallery - tap the thumbnail to view", and the shot appears as a round
thumbnail bottom-left. Tapping it opens that exact photo in the phone's
gallery (verified: Google Photos, with Share / Edit / Bin). The thumbnail has
a white ring so a dark shot does not vanish into the viewfinder.

**From the home screen.** A watch press with the app in the background opened
the camera directly in testing (11:57:09, photo saved). Android does not
always allow that - it can silently refuse to start an activity from the
background - so if the camera has not opened within four seconds the app posts
a notification, "Watch shutter pressed - tap to open the camera", because a
tap on a notification is always allowed to open one.

The watch event arrives on `8004`, not `8002`, which is why the app subscribes
to both - see the watch.ts comment.

## Alarms & reminders

Reminders are the same command as alarms with a different type, and the
watch has its own reminder app that shows them. The card offers the six types
the original app gave this model: **Wake-up** (4, the alarm), **Medicine**
(1), **Eat** (0), **Sleep** (3), **Break time** (5) and **Custom** (7). A
custom reminder carries its own text, UTF-8 and cut at 48 bytes as the
original did, appended after the vibration byte.

Verified on the watch: a Medicine and a Custom reminder both vibrated at
their times, and the custom one **displayed its text** ("Test reminder") -
the first text sent from the phone that this watch has shown at all. Each
reminder used its own vibration byte (6); the watch's per-event vibration
list has no entry for reminders, so that byte is what makes them buzz.

### Alarms

**Works, on the watch itself.** The Alarms card lists the watch's alarms with
their repeat days and when each will next ring, switches them on and off,
deletes them, and adds new ones (hour, minute, days - none picked means once).
They go off even with the phone away. Verified: alarms added from the app went
off on the watch, which shows them with a Snooze button.

The protocol is the reminder family; a wake-up alarm is reminder type 4.

| Class | |
|---|---|
| `0x91` | how many reminders the watch holds |
| `0x92` | basic reminders - **no handler** on this watch |
| `0x95` | with a date (the original app's default for this model) |
| `0x97` | with a date and a vibration pattern - **used by the app** |
| `0x0A` | vibration pattern per event; index 1 is the alarm clock |

`0x97` set: `[op][type][yearLo][yearHi][month][day][hour][min][days][on][vib]`,
op 0 add, 1 change (old + new), 2 delete, 3 delete all. `days` is a weekday
mask, Monday first (bit 0 Mon ... bit 6 Sun, 127 every day); 0 means once, on
the date given - which is why this version carries a date at all.

**Why alarms were silent at first.** The first alarms showed on the watch with
a Snooze button but did not vibrate. The watch's alarm-clock vibration
(`0x0A` index 1) read **255 - never set**, while every other event had a real
pattern. Setting it to 6 (continuous long) made every alarm vibrate,
including one stored with no vibration byte of its own (a side-by-side test,
one minute apart: both buzzed). The app now sets it on connect if it is
unset, offers Long / Short / Off, and also stores the pattern per alarm.

**When it will ring.** Adding a repeating alarm for a time already past today
quietly schedules it a week out, which looks exactly like an alarm that does
not work - it happened in testing. The card now shows "next Sun 6 Dec 14:47"
for each alarm and "Rings today 14:47" for a new one before it is added.

**Use the phone's clock.** The laptop used for testing had never synced its
clock and ran about two minutes slow, so watch times set from it were off.
The app syncs the watch from the phone, which takes network time.

## Timer

The watch's own timer and stopwatch cannot be reached from a phone at all:
the protocol has no command for either, and they exist only as page types for
`0x2A` AppSetting - which has **no handler** on this watch, so the phone cannot
even show or hide them.

The Timer card works around that with what does work: a one-off **custom
reminder** named "Timer 5 min", set for when time is up. The watch buzzes and
shows the name. The card counts down live, has Cancel, and once a timer has
rung (plus a minute) the app deletes its reminder so finished timers do not
pile up in the watch's reminder list - verified: "Timer 1 min" buzzed and
showed at 15:09 and was removed at 15:10. Timer reminders are kept out of the
alarms list.

**Minute precision.** Reminders store hours and minutes only, so a timer rings
on the nearest whole minute, at least 30 seconds away: "1 min" started at
15:07:07 rings at 15:08. The first version demanded a full minute of margin,
which turned that into 15:09.

## App layout (fitness-style UI)

Dark by default, with four bottom tabs:

| Tab | What is on it |
|---|---|
| **Today** | Activity rings (steps, calories, active minutes against your goals) and tiles for heart rate, last night's sleep, distance, watch battery, weather and the next alarm. Then a weather hero (big temperature, condition symbol, H / L, 5-day row; Refresh fetches, Send to watch pushes) with city and °C / °F settings, an Activity card (step chart with its time span, steps / km / kcal, Refresh today, Pull history) with recent records as rows, and Up next - your next events with date blocks (all-day events say so) and a Sync to watch row |
| **Health** | Heart-rate hero (latest bpm with a zone pill - Low / Resting / Elevated / High - bar chart with its time span, today's min / avg / max / count, Read now), recent readings as rows, heart-rate settings (interval chips, alarm switch, low / high limit steppers, Save). Sleep hero (ring against 8 h, duration, a one-line verdict, deep / light / awake bar, bedtime / woke / deep-% tiles), earlier nights with compact stage bars, sleep settings (automatic sleep switch, window, pull data). Friendly empty states when there is no data yet |
| **Watch** | A hero card with a drawn watch (hands at the watch's time, green when connected), battery bar, watch time and drift, Connect, and round quick actions (Sync time, Refresh, Ring phone, Camera); then watch faces as a scrolling row of dials, photo face, alarms (on/off switches, add form opened on demand), timer presets, a music player, find my phone + remote shutter, hand calibration. Long explanations sit behind *How it works* |
| **More** | A settings screen: app card, Appearance as a segmented control, Daily goals with − / + steppers, then grouped rows with coloured icons - Watch settings (sleep window, automatic sleep and heart-rate alarm switches, heart-rate interval, brightness marked *Not supported*), Notifications (forwarding switch, test frames, details folded away), Data (pull history, import backup) and a folded Activity log |

The header shows the date and a connection pill (tap to connect or
disconnect; it shows the battery when connected). The weather forecast and the
phone's calendar load when the app opens, with or without the watch; they are
only sent to the watch while it is connected. Today keeps the last values
it saw from the watch on the phone (`dashboardCache` in SharedPreferences), so
it still shows the last-known heart rate, sleep and battery when the watch is
away; step totals are only reused on the same day. Goals and appearance are
saved too.

No new libraries: the rings are drawn from plain views (two clipped,
rotated half-circles per ring plus round caps), and the tab icons are views
too. Android drops a view's corner radius when its background changes from
transparent to a colour after first render, so the active-tab highlight is a
separate view mounted only on the active tab.

## Tested with the watch (30 Nov 2026, evening)

All through the phone app; the laptop only drove the app's screen and read
its log - nothing was sent to the watch from the laptop.

| Feature | Result |
|---|---|
| Connect, live "today" | 3,475 steps, 255 kcal, 57 active min shown live |
| Low-battery alert | at 20 % the phone showed "Watch battery low" |
| Weather / calendar on connect | `0x77`, `0x98` + 16 x `0x99` acknowledged |
| Goals on the watch | 8000 steps / 300 kcal / 30 min sent, `0x50` acknowledged x3; not re-sent on the next connect |
| Pull history → database | 28 step records + 6 heart readings saved on the phone |
| Move reminder | on → read back "60 min, 09:00-21:00", off again; `0x5e` OK both ways |
| Quiet hours | on and off, `0x15` OK both ways |
| Find my watch | watch buzzed and showed "Find: Here I am!"; the reminder was deleted a minute later |
| Night face | face 3 applied automatically; then set back to Off and face 14 restored |
| Camera self-timer + burst | watch press → "Photo in 3…2…1" → 3 photos; set back to Off / 1 |
| Google Maps directions | next turn on the watch's music screen while navigating; music back when navigation ended |

Fixed while testing: the watch's profile was re-sent on the first connect
(identical values) - it is now saved as the app's profile instead.

Watch settings were left as they were before testing (move reminder off,
quiet hours off, face 14, camera Off / 1).

## Music in the background, and background timers (30 Nov 2026, late night)

**The song name only reached the watch while the app was open.** React
Native pauses JS timers in the background, and the app polled the player
every 4 s. Now `startMusicWatch` (WatchBridgeModule) registers Android's
`OnActiveSessionsChangedListener` and a `MediaController.Callback` per player;
every metadata / play-state change emits `musicChanged`, which JS receives in
the background too. Tested: the watch's Music app follows YouTube Music song
changes with our app in the background.

**Reopening the watch's Music app showed "No Music".** The watch asks what
is playing (`0xD0` get) only once, at connect, and forgets the song when its
music app is closed. While something plays, the native side now re-sends the
song every 5 s (`repeat` → forced send). Tested: the name comes back within
seconds of reopening.

**The watch's music buttons still send nothing** - re-verified with a song
showing on the watch and every incoming frame logged. Our reply is byte-for-
byte the original's (`MBluetooth.sendSongName`: `[0 playing / 1 paused]
[title ≤90]`, action `0x80`, written to 8003 without response) and the
original needs no switch or acknowledgement (`RemoteControlManager`,
`MusicControl`); the watch simply does not emit `0xD0 0x71`. The camera
button can play / pause instead.

**Background timers.** The same pause stopped the 3-hour weather refresh,
the 30-minute calendar sync, background-sync reconnect / pull, the day/night
face and the removal of rung one-off reminders. A native `heartbeat` event
every 30 s now drives them (`jobs` ref: each remembers when it last ran; a
connection made in the background runs weather and calendar on the next
beat). In the foreground the existing timers still work as before.

Re-checked and still impossible: brightness (`uiScreenBrightness` only for
L11 / L28T; `0x07` ignored), watch stopwatch / timer (no command; `0x2A` has
no handler), humidity / wind (`0x78` "not supported").


**Earlier sections that call notifications or call alerts impossible are
wrong.** They tested the old four-frame format (`0x70`/`0x71`/`0x73` + `0x72`).
The original app's `DeviceConfig` defaults `isSupportNewSocial` to true and
only some models switch it off - not the P01B - so for this watch the
original app sent every notification with `sendNewMessage` →
**SocialExPush, class `0x76`**, one frame:

```
[type][count][title len][text len][title ≤90][text ≤240][yyyyMMdd'T'HHmmss][id][reply]
```

Types are `PUSH_TYPE_*`: 0 missed call, 1 SMS, 2 social, 3 email, 5 incoming
call, 6 call ended (title "666"), 10 WhatsApp, 12 Facebook, 14 Gmail,
15 Messenger, 16 Instagram ... `id` is -1 and `reply` 0.

Tested on the watch, through the phone app:

| | Result |
|---|---|
| Test missed call, SMS, WhatsApp | `ack 0x76: OK` for each; shown in the watch face's **Missed calls**, **Messages** and **Chat** apps |
| Real incoming call | the watch shows the call while the phone rings, cleared when it ends |
| Real WhatsApp / SMS | shown on the watch |

How the app does it: the notification listener passes ordinary
notifications as before, plus ongoing notifications in the call category
(`Notification.CATEGORY_CALL`) as a separate "call" event; their removal
ends the alert. More → Notifications → **Show in the watch's apps** (on by
default) with Messages / Calls / Other apps choices; counts per type reset
daily. The reminder-based notices are kept as a fallback and never run at
the same time.


### Notifications and missed calls → reminders (works)

The watch ignores every notification command, but it does buzz and show a
custom reminder's text. So with **More → Notifications → Show on the watch**
on, a phone notification becomes a one-off reminder at the next whole minute:
`Msg: WA John: are you coming?` or `Call: Mom missed`.

- Choose **Messages** (SMS, WhatsApp, Telegram, Signal, Messenger, Instagram,
  ...), **Missed calls** (the dialer's missed-call notification - a ringing
  call is ongoing and never forwarded), and/or **Other apps**.
- Arrives 30-90 s after the notification; 48 bytes of text.
- A burst shares one buzz: while a notice is still waiting to ring, the next
  one edits it (`changeAlarm`, matched by content) to `Msg: 3 new - ...`.
- Each notification is shown once a minute at most (apps repost updates).
- Removed from the watch a minute after it rings, like the other one-off
  reminders (`Msg:` and `Call:` prefixes).
- Tested: "Send a test" → the watch buzzed and showed
  "Msg: WA Test: Hello from Titan Watch", then the reminder was removed.

### Music from the watch → camera button (works)

The watch's music-screen buttons still send nothing - re-checked with music
playing and the app logging every incoming frame: no frame at all. Its
**camera button** does reach the phone, so **Watch → Now playing → "Use the
watch's camera button as play / pause"** makes each press toggle the phone's
music (no photos while it is on). Tested: each press paused / resumed.

### Still impossible

| Feature | Why |
|---|---|
| Music-screen buttons | send nothing (twice verified) |
| Screen brightness | stored, never applied |
| Watch stopwatch / timer control | no command exists (the app's Timer is the workaround) |
| Humidity / wind on the watch | `0x78` answered "not supported" |

## Second round with the watch (30 Nov 2026, night)

| Item | Result |
|---|---|
| Automatic heart rate | **Works.** 65 readings on 30 Nov, about every 5 minutes (56-110 bpm); 92 heart readings now stored on the phone. The earlier 7-minute test was simply too short |
| Profile sex | Confirmed in the original app (`MyProfileGenderUI`): man = 0, woman = 1 |
| Extended weather `0x78` (humidity, wind, feels like) | The watch answers **not supported**. Not sent; the app shows those details on Today instead (Open-Meteo `relative_humidity_2m`, `wind_speed_10m`, `apparent_temperature`) |
| Vibrate-on-demand | `0xFA` ShockTest exists but is a factory-test command the original app never sends - not used. Turn buzz uses a one-off reminder instead (below) |
| Sleep | Still no night recorded: the watch has not been worn overnight since automatic sleep was turned on |

### Bug found and fixed: profile written in a loop

On a reconnect the log showed "Profile sent: 0 y, 161 cm, 4072.9 kg" over and
over. Cause, caught in the log afterwards: when the app asks for the profile
(`0x30`) while the watch is still streaming heart-rate frames (`0x61`), the
watch labels its later heart-rate frames with the newest request's class -
`03 00 a1 19 9f 38 5b ...` arrived as a "profile" reply. The app had just been
changed to save the watch's profile on first connect, so it saved that, then
kept "correcting" the watch towards it.

Fixed three ways:
1. `parseProfile` / `parseGoals` accept only exact lengths and realistic values
   (`isValidProfile`: age 5-100, 100-230 cm, 20-250 kg); anything else is
   logged as "Ignored ..." and dropped.
2. Profile and goals are written **at most once per connection**.
3. Heart rate is now requested last on connect, after profile, goals, move
   reminder and quiet hours, so nothing is asked while it streams.

The bad saved profile was reset to the watch's original 20 y / 160 cm / 60 kg
(male) and written back once; the next reconnect logged no ignored replies
and no re-send.

## Google Maps turn directions

Google Maps posts an ongoing "navigation" notification that updates as you
go (title: distance such as "200 m", text: "towards Main Road",
sub-text: "15 min · 4.9 km · 7:34 pm ETA"). The notification listener now
passes that one package through (`NAV_PACKAGES`) - all other ongoing
notifications are still dropped - and the app sends
"distance · instruction · ETA" (when it fits 90 characters) to the watch's
music screen with the music now-playing frame. While directions show, the
phone's music titles are held back; when Maps removes the notification they
return. Switch: Watch tab → Turn directions. Needs notification access.

**Turn alerts** (replaced the reminder-based buzz, 30 Nov 2026): each turn
is sent at once as a SocialExPush (`0x76`, type 2, title "Maps") - the watch
buzzes and shows it in its Messages app, with the app in the background too.
Driving (average speed from Maps' "15 min · 4.9 km" above 15 km/h) gets
"In 500 m: ..." near 500 m and "Now: ..." near 120 m; walking gets one
"Now: ..." near 120 m. A turn whose first update is already closer skips the
early warning. "Navigation ended" is sent when Maps removes its notification.
The old one-off reminder came 30-90 s late. Alerts stay in the watch's
Messages list (there is no delete command). Not yet tried on a real drive or walk.

## Extras (30 Nov 2026)

Built from the history database and the watch commands already confirmed.
**Tested on the phone without the watch** where possible; anything that
writes to the watch is built from the original app's command layouts but
**not yet tried on the watch** (marked *watch untested*).

### Phone only

| Feature | Where | How |
|---|---|---|
| Trends | Health, top | Week / Month: steps per day against the goal, total, average, change vs the period before; resting heart rate (lowest reading per day) and sleep per night. `src/insights.ts` |
| Streaks & badges | Health | Current and best goal streak, goal days, best day, all-time steps; 10 badges (10K day, 7-day streak, 100K club, well rested...) |
| Walks | Health | Phone GPS (`WalkService.kt`, foreground service), route drawn from views, distance, time, pace, plus the watch's steps and heart rate for that window. Stored in `walks` / `walk_points` (database v2) |
| Home-screen widget | Android home screen | `StepsWidget.kt`: steps vs goal with a bar, last heart rate and sleep, last sync time. Long-press the home screen → Widgets → Titan Watch |
| Profile | More | Sex, age, height, weight (x10 kg), sent to the watch's `0x30` UserInfo |
| Weekly backup | More → Data | Pick a folder once (Drive, Downloads); a backup is written there on app start if the last is over 7 days old |
| Health Connect | More | Writes steps, heart rate and sleep sessions (client ids from the watch time, so no duplicates); automatic after pulls. Needs the Health Connect app on Android 13 and older |
| Appearance tweaks | - | Off switches visible in light mode |

### Watch + phone (*watch untested*)

| Feature | Command | Behaviour |
|---|---|---|
| Goals on the watch | `0x50` set `[type][value u16][1]`, steps in hundreds | App goals (steps, kcal, active min) are sent when they differ from the watch's |
| Move reminder | `0x5E`: `[days \| 0x80 on][interval][start h,m][end h,m][steps u16]` | Switch + 30-120 min; defaults 09:00-21:00, every day. The old parser read this layout wrong; fixed per `InactivityAlert.java` |
| Quiet hours | `0x15`: `[on][start h,m][end h,m]` | Switch (the watch's window is 22:00-07:00) |
| Day / night face | `0x05` | Chosen built-in face applied 7-19 h / 19-7 h, checked every 5 min while connected |
| Reminder presets | `0x97` | Water 4x a day, Medicine 9 & 21, Bedtime 22:30, Stretch 15:00 - daily |
| Calendar buzz | `0x97` one-off | `Cal: <title>` 10 min before the next 3 timed events in 12 h; removed after ringing |
| Rain alert | `0x97` one-off | Once a day when today's forecast is rain / showers / storm |
| Find my watch | `0x97` one-off | `Find: Here I am!` at the next whole minute (at least 30 s away) |
| Low-battery alert | phone notification | At 20 % or below, once a day |
| Heart-rate alerts | phone notification | Newest reading outside the watch's alarm limits (or 45-120) |
| Background sync | `SyncService.kt` foreground service | Keeps the app alive; reconnects every 15 min, pulls every 3 h. Tested: service and its notification start and stop with the switch |
| Camera self-timer / burst | `CameraActivity.kt` | 3 s / 10 s countdown and 1 / 3 / 5 photos per watch press, read from SharedPreferences |

One-off reminders the app creates (`Timer`, `Cal:`, `Rain:`, `Find:`) are kept
out of the alarm list and deleted from the watch a minute after they ring.

Not built, by request: Google Maps turn directions on the music screen
(waiting for the watch).

## History database (offline, on the phone)

The watch keeps a limited number of records and erases them on a re-bind, so
everything it hands over is saved in a SQLite database on the phone -
Android's built-in SQLite (`HistoryDb.kt`), no library, no account, nothing
uploaded. One person, one phone: no server to run, pay for or lose.

| Table | Key | Filled from |
|---|---|---|
| `steps` | watch record time | `0x54` step records (and an imported old CSV) |
| `heart` | watch record time | `0x61` heart-rate readings |
| `sleep` | record time + type | `0x56` sleep records |
| `daily` | phone date | `0x57` "today" totals, so each day has a total even without records |

Rows are keyed by the watch's record time, never its record index (the watch
renumbers from 1 after a wipe). Saving the same pull again therefore adds
nothing, and a record that grew since the last pull is updated. The app saves
1.5 s after records stop arriving and loads everything at start, merged with
whatever the watch currently holds - so charts and history work with the
watch away. Today's Activity card has a **This week** chart (daily total, or
the sum of that day's records).

**More → Data:** what is stored and since when; **Export backup** saves all
of it as one JSON file wherever you choose (Downloads, Google Drive...);
**Restore backup** merges such a file back in without removing anything.

Tested on the phone with sample data in a separate test database (54 step
records, 6 heart readings): saved, not duplicated on a second save, loaded
after a restart with nothing injected, weekly chart drawn, exported (60
records in the file), restored (0 new - all already present). Real builds
delete the test database on start; the real one started empty.

The settings (city, unit, goals, appearance) and the dashboard's last-known
values stay in SharedPreferences. The only network use is the weather lookup.

## Step counting

The Activity card's top row is **today on the watch** - `0x57`, the same
numbers the watch's Activity app shows - re-read every minute while
connected and on **Refresh steps**. Below it, **Pull history** fetches the
`0x54` records and lists the last five with their times.

Record times are the watch's wall-clock time stored as if in UTC+8 (the
firmware ignores the time zone it is given), so `recordDate()` adds 8 hours
and reads the result as local time. Verified: a walk at 16:59-17:15 IST came
back with those times; today 265 steps = history 265 steps.

## Sleep

Sleep had never been recorded because the watch's automatic sleep detection
was switched off (`0x90` bit 3). It is now on - set from the PC and again
switchable from the **Sleep** card (`setSwitch(SWITCH.autoSleep, on)`). The
watch records sleep inside its 23:00-07:00 window (`0x58`).

**Pull history** reads `0x52`; when it reports sleep records the app asks for
them with `0x56` and the card groups them into nights (`sleepNights` in
`src/protocol.ts`): `16` asleep, `0` deep / `1` light / `2-4` awake for the
stretch ending at each record, `17` awake - the original app's rules. The card
lists the last 7 nights with total, deep, light and awake minutes.

Verified so far: switch on and read back (`f2` → `fa`), card shows "Automatic
sleep: on · 0 sleep records". Real nights need the watch worn overnight.

## Calendar

The **Calendar** card sends the phone's next 16 events (every visible
calendar, repeats expanded via `CalendarContract.Instances`, up to the end of
the sixth month ahead) to the watch's Calendar app: on connect, every 30
minutes if anything changed, and on **Sync now**, which also asks for
`READ_CALENDAR`. The permission is asked separately from Bluetooth, so
refusing it never blocks connecting.

Frames (`src/protocol.ts`, `calendarFrames`): one `0x98` month view - eight
32-bit day masks, this month, last month, then six months ahead - and one
`0x99` per event, `[flag][year u16][month][day][h][m][s][placeLen][titleLen]
[place][title][reminder minutes u32]`, flagged first/middle/last (0 if only
one, 4 with an empty frame when there are none). Same layout and limits as the
original app. Verified on the watch: a PC test event, then real phone events.
All-day events keep their date (stored at UTC midnight, read back as local).

## Weather

Type your city once in the **Weather** card and pick °C or °F; both are kept
(SharedPreferences, via `WatchBridge.getPref/setPref`). The app looks the city
up with Open-Meteo's geocoder, fetches today plus four days from Open-Meteo
(free, no account or key), and sends it with `WeatherPush` (`0x77`): per day
`[unit][current][min][max][condition]`, then the place name. It sends on
connect, every 3 hours while connected, and on **Send now**.

The watch draws Yahoo Weather condition codes - the original app passed its
Yahoo forecast straight through - so Open-Meteo's WMO codes are mapped in
`src/weather.ts` (`wmoToYahoo`). Today's condition is the current one, not the
day's worst. Only the city name and its coordinates leave the phone.

A test push from the PC (5 days, "Test City") showed "Test City, 24°, sunny"
on the watch, and the app's real forecast for the user's city was then
confirmed on the watch. `0x22 WeatherSetting` - the
reason weather was once listed as unsupported - is a different command.

## Find my phone

Start "find phone" on the watch and the phone rings loudly and vibrates until
it is stopped - from the watch, the notification's **Stop**, the red banner at
the top of the app, or the card's **Stop**. It stops by itself after two
minutes.

The watch sends class `0xD2`, action `0x71`, content `0` to start and `1` to
stop - the same shape as the camera button's `0xD1`, and confirmed from the
real watch:

```
Watch is looking for the phone - ringing
Watch stopped the search
```

The original app forced the *media* volume to maximum and looped a beep. This
plays the phone's alarm sound on the **alarm** stream instead, because that
still sounds on silent or vibrate - when a lost phone is hardest to find. The
alarm volume is raised for the duration and put back afterwards (verified:
back to 6 of 7). The ringing lives in `PhoneFinder.kt`, so it keeps going and
stays stoppable from the notification whatever the JS side is doing. No reply
is sent to the watch; the original app only did that for the L38I.

## Safe area

The app runs edge-to-edge (`edgeToEdgeEnabled=true`), so content used to
scroll up underneath the status bar's clock and icons. The screen is now
wrapped in `SafeAreaProvider` / `SafeAreaView` from
`react-native-safe-area-context` - React Native's own `SafeAreaView` is
iOS-only and does nothing on Android.

## Music

**Works:** the watch shows the name of whatever is playing on the phone, and
the app's Music card controls it (⏮ ⏯ ⏭, Vol − / Vol +), in any music app.

**Does not work:** the watch's own music buttons do not control the phone.

The protocol, from the original app:

| Watch -> phone, class `0xD0` | |
|---|---|
| action `0x70`, content `0` | "what is playing?" |
| action `0x71`, content `0`-`6` | play, pause, previous, next, volume %, up, down |

| Phone -> watch, `0xD0` action `0x80` on `8003` | |
|---|---|
| `[0/1][title <= 90 bytes]` | playing (0) or paused (1), and the track |
| `[0xFF]` | nothing playing |
| `[2][percent]` | media volume |

The watch does ask "what is playing?" - seen once right after connecting - and
the track name the app sends back appears on the watch. So both directions of
the link work, and the app answers in the right shape.

But across four rounds of pressing the watch's music buttons with the app
connected, the watch sent **nothing**. The last two rounds logged every frame
the watch sends whatever its class, and finally every raw notification the
parser would otherwise discard. Not one byte arrived on a press. The phone
shows the watch bonded as LE only, with no HID or AVRCP service, so there is
no second path the buttons could be taking either. On this firmware the music
screen displays; it does not command.

Two things learned on the way, both kept:

* **Talk to the session, not the media key.** The app first sent media-button
  key events, which Android hands to whichever app played last. Here that was
  YouTube Music stuck in "Please upgrade your YouTube account" (free accounts
  cannot play in the background), so presses vanished while the phone's own
  controls worked. `MusicRemote.kt` now drives the active session's transport
  controls directly and skips sessions in an error state.
* **Log what you do not understand.** The frame handler now logs any class it
  does not handle, and `watch.ts` logs bytes the reassembler throws away. A
  button that sends an unexpected code no longer looks like a button that
  sends nothing.

Android's Bluetooth settings show the watch with a **Connect** button even
while the app is connected: that page only counts classic profile
connections (audio, calls), not an app's low-energy GATT link.

## Known behaviour, not a bug

The face display is read on connect and after the app changes it — it does not
poll. If the face is changed **on the watch itself**, the app will show a stale
value until you reconnect or tap Refresh. This was observed in practice: the
app showed 9 while the watch had been moved to 2 by something else.

## Building

```powershell
$env:JAVA_HOME = "C:\Program Files\Java\jdk-17"
cd android
.\gradlew.bat assembleRelease
```

Output: `android/app/build/outputs/apk/release/app-release.apk` (~54 MB).
First build takes about 15 minutes while Gradle downloads; later builds are
a couple of minutes.

If autolinking fails with *"Could not find project.android.packageName"*, the
dependency tree is damaged — run `npm ci` and check `npx react-native config`
reports non-empty `platforms` and `project`.

## Cost compared with the Java app

| | Java | React Native |
|---|---|---|
| APK | 24 KB | 54 MB |
| Build | ~10 s | 15 min first, ~2 min after |
| Dependencies | none | ~540 packages |
| UI | functional | considerably better |

For the features still outstanding — call/SMS notifications, music control,
camera shutter — React Native offers no advantage: each needs a native Android
module (`NotificationListenerService`, `MediaSession`, camera) written in Java
or Kotlin regardless. See the feature notes.

## Photo face send - fixed and verified from the phone (2026-11-29)

Sent from the app, end to end, with no PC involved:

```
Send to watch -> confirm
Face written - waiting for the watch to restart
Selecting the face - the watch restarts to apply it
ack 0x20: OK
Disconnected. / Scanning... / Found TITAN_90116_XXXX / Ready.
Face showing, clock re-synced after the restart.
ack 0x4: OK
```

The watch then answers "already stored" for the photo's checksum.

What it took, beyond the image format:

* **Send the watch into update mode.** Arming a face (`0x20` set) does not
  reboot the watch. The app now follows it with `0x0E` UpgradeMode addressed
  to the slot the watch nominated.
* **Find the bootloader where it actually is.** It advertises as `P01B_XXXX`
  from an address one higher in each of the last three bytes - not the
  watch's own. `FaceUpload.kt` scans for that address, the `P01B` name, or
  the DFU service.
* **Write without response.** The bootloader's control point rejects write
  requests with "Request Not Supported"; the write type now follows the
  characteristic's properties.
* **Select it.** A stored face is shown by `0x20` set with isOTA = 1. A photo
  already on the watch skips the transfer and is just selected.

**The clock.** After a full transfer the watch clock comes back about 100
seconds slow - roughly the time spent in the bootloader - and the slip lands
some while after the watch is back up, overwriting a sync done at reconnect.
Measured separately, selecting a stored face costs only 2-3 seconds. So after
a send the app checks the clock four times over about three and a half
minutes and re-syncs whenever it is more than 10 seconds out.

## Display (30 Nov 2026, late night)

More → Watch settings → **Display**, from the original app's advanced
settings:

| Setting | Command | Result on the watch |
|---|---|---|
| Screen stays on | `0x25` BrightScreenTimeEx, seconds u16 (5 / 10 / 15 / 30 / 60 / 300) | **Works** - set to 10 s, the screen turned off after ~10 s. The watch was at 300 s; restored |
| Raise to wake | switch 14 (byte 1 bit 6) | read and switchable |
| Always on | switch 24 (byte 3 bit 0) | read and switchable |
| Brightness | `0x07` | **Not supported** - re-tested at level 0 after letting the screen sleep and wake: no visible change. The original app shows brightness (levels 0-4) only for L11 / L28T; this watch reports 5. Restored to 5 |

## System (30 Nov 2026, late night)

More → **System**: the watch's own settings, each sent and read back.

| Setting | Command | Read from this watch |
|---|---|---|
| Language | `0x0B`, one byte: 0 en, 1 zh, 2 tw, 3 ko, 4 th, 5 ja, 6 es, 7 fr, 8 de, 9 it, 10 pl, 11 pt, 12 ru, 13 nl | English |
| Worn on | `0x31` UsageHabits: 0 left, 1 right | Left |
| Units | `0x0C`: 0 metric, 1 imperial | Metric |
| Snooze | `0x14`, minutes | 10 |
| Vibration per event | `0x0A` ShockMode, set `[event][pattern]`; events 1 alarm, 2 call, 3 missed call, 4 SMS, 5 social, 7 calendar, 8 sedentary, 9 low power; patterns 0 off … 8 five long | Calls: keep short (7) |
| Quiet hours | `0x15` `[on][sh][sm][eh][em]`, start / end steppers in Watch settings | - |

**Tested on the watch: all of these work** (user-checked, 30 Nov 2026).

Time format (field 1 of `0x05`) is left out: this watch shows the time with
hands only.

## More switches, replies, calls, weather extras (30 Nov 2026, late night)

| Item | Result |
|---|---|
| Low power, goal reached alert, buzz on button press, buzz on swipe, double-press to go back | switch bits 11 / 15 / 22 / 20 / 23 in More → Display. Low power turned off and read back off - the watch stores them |
| Quick reply (`0x76` reply flag, watch → `0xDD` / `0xE6`) | **Not on this watch** - sent with the reply flag exactly as the original app does (`checkIsSupportReply`), no Reply option appears. The flag is off again; the reply handler (6 preset texts sent through the notification's reply action) stays in case |
| Answer / reject a call from the watch (`0xDC`: 0 accept, else reject) | built: `TelecomManager.acceptRingingCall` / `endCall`, needs ANSWER_PHONE_CALLS (More → Answer calls from the watch). Not yet tried |
| Humidity / wind | `0x78` unsupported, so they ride after the city name in `0x77` ("<city> 62% 12km/h"). **Works** - shown on the watch's weather screen. Starts with the weekday ("Mon <city> 62% 12km/h", works); weather is re-sent after midnight so the day stays right |

## Background run - tested (1 Dec 2026, just after midnight)

App sent to the home screen, background sync on, phone Bluetooth switched
off and on to drop the watch. From the app's log (now mirrored to logcat,
tag `TitanWatch`, with times):

| Job | Result |
|---|---|
| History pull in the background | ran (`Background: pulling history`) |
| Reconnect after the watch drops | **works** - reconnected on the first try, 30 s after the drop; back-off is now 1, 2, 5, then 15 min (was a flat 15 min) |
| Weather + calendar after a background reconnect | sent and acknowledged |
| Weather re-sent after midnight (weekday) | ran at 00:01 |
| Song name in the background | works (tested earlier) |

Added: **Battery: unrestricted** (More → Background) opens Android's own
"let this app run in the background" dialog - without it Android 12 may
freeze the app. Still to try in the background: a real chat message, the
watch's find-phone, the camera button (falls back to a notification, as
Android blocks opening the camera from the background).

Note: a status line "ack 0xd" appeared in the log. This app has no 0x0D
command (RestoreFactory is never sent); the watch kept working straight
after (weather / calendar acknowledged, no reboot), so it is a misread
status frame.

## The watch was factory-reset around 00:02, 1 Dec 2026 (not by the app)

The full UI check after midnight showed watch settings back at their
defaults: screen-on 5 min (was 15 s), automatic heart rate off (was 5 min),
always on off, no alarms. The log has `ack 0xd: OK` (0x0D = RestoreFactory)
at 00:01:57, then hand calibration and time sync, then a disconnect. This app
has no code path that builds a 0x0D frame (every class it sends is a named
constant, none is 0x0D), so the reset came from the watch itself - most
likely its own settings menu. History already pulled to the phone is safe.
Right after it the watch reported 6561 sleep records (0x19A1, flash left
uninitialised); counts above 3000 are now ignored instead of pulled.

## Stray replies after a history pull - fixed; clock kept right by the app (1 Dec 2026)

Right after a history pull the watch sometimes answers the next command with
a left-over 14-byte step record (`03 00 a1 19 9f 38 5b 04 00 4c f2 0a 6b 59`)
under that command's class (seen as 0x04 time, 0x52 counts and 0x01). Read as
a time it showed 15:57 with a drift of ~110 years; read as counts it gave 6561
and 64698 sleep records. Real replies: time 7 bytes (`ea 07 0c 01 00 1e 22` =
2026-12-01 00:30:34), counts 8 bytes (`20 00 00 00 5e 00 00 00`). `parseTime`
and `parseCounts` now reject wrong lengths and impossible values.

The app now checks the watch clock after every connection and every 6 hours
and corrects it when it is more than 10 s out (tested: "Clock checked: -1s,
fine"). The laptop's daily `TitanWatchTimeSync` task is no longer needed -
it also cannot connect while the phone holds the watch (last run failed).

## App icon and watch-face previews (1 Dec 2026)

- Launcher icon: the in-app logo (three activity rings on navy), as legacy,
  round and adaptive (Android 8+) icons; generated by a script, all densities.
  App label "Titan Watch".
- Watch face picker (Watch tab) and the day / night face choices (More) show
  a preview of each of the 15 built-in faces instead of a number. The images
  are the original app's Titan hybrid face previews
  (`setting_watch_face_0x_p01tw`, `w007g_watchface_*`, the 15-face list in
  `DiffUIFromDeviceTypeUtil`), resized to 200 px in `assets/faces/`. The order
  is taken from that list; to be confirmed face by face on the watch.

**Correction (1 Dec 2026):** the watch has **8** built-in faces (counted on
the watch by long-press and swipe) plus custom faces saved on it. The picker
now offers 1-8 (`P.BUILT_IN_FACES`). The 15 from 28 Nov only meant the watch
accepts the values 1-15 without error. The preview images are still the
original app's generic Titan set, to be replaced by photos of the real faces.

**Real previews (1 Dec 2026):** photos of all 8 faces (selected 1-8 from the
app) were matched against the original app's resources: faces 1-8 are its
HD previews `setting_watch_face_01` ... `_08` (360 px, Titan logo), in the
same order. Those are now `assets/faces/face_01..08.png` (300 px); the
generic 15-image set is removed. No usable images of these faces were found
online (App Store screenshots are generic; manual sites block bots).

**Update:** the user confirmed faces 1-7; **face 8 is the custom (photo)
face**. The picker shows 15 slots again (the watch accepts 1-15): 1-7 with
the matched previews, 8 with the saved photo-face preview (kept across
restarts) or "Custom", 9-15 as empty numbered slots until their order is
known. The black / red Titan design (`face_titan_black_red.png`) is kept
unassigned until its number is known.

**Face map, tested by the user on the watch (1 Dec 2026):** 1-7 fixed Titan
designs; 8, 9, 10, 11 custom (photo) faces; 12 and 13 repeat 6 and 7; 14 the
black / red Titan design; 15 does nothing. The picker offers 1-14 with these
previews (`src/faces.ts`); custom slots show "Custom" (slot 8 shows the
saved photo-face preview when there is one).

**Face list cleaned up:** the app lists each design once, in order: Titan
faces 1-8 (8 = the watch's 14), then custom C1-C4 (the watch's 8-11). 12, 13
(repeats) and 15 (nothing) are hidden. The watch's own numbers are unchanged -
they are fixed in its firmware - the app just labels them (`FACE_ORDER`,
`faceLabel` in `src/faces.ts`). If the watch is on 12 or 13, the app shows it
as 6 or 7.

**Custom slots are a stack (user-checked):** a newly sent photo face lands in
C4 (watch 11) and the older ones move down C4 -> C3 -> C2 -> C1 (8-11), the
oldest dropping off. The app keeps a preview per slot (`customFaces` pref) and
shifts them the same way after each new upload (not when a photo that is
already stored is just re-selected). The photo sent before tracking began is
in C4.

**Photo-face fixes (1 Dec 2026, night):**
- "The watch did not offer a slot" right after connecting / during a history
  pull: the slot request waits in the send queue behind other traffic (the
  answer came ~19 s later). The app now waits up to 60 s for it, showing
  "Asking the watch for a slot…".
- Every photo face used to write its preview to the same file, so choosing a
  new photo changed the picture shown for C4. Previews are now one file per
  image (`photo_face_preview_<crc>.png`); slot tracking restarted clean
  (`customFaces2`), so slots sent before this show "Custom" until replaced.

**Previews replaced with our own photographs (5 Dec 2026):** the preview
images had been lifted from the original app's resources, which is someone
else's artwork and not publishable. Each face is now a photograph of the watch
showing it, taken one at a time from this app, cropped to the dial and saved
at 240 px (`assets/faces/*.jpg`, 128 KB in all). The eighth photo was taken
with the watch sideways and is rotated upright.
