# Titan Watch

An open-source companion app for the **Titan Connected X** hybrid smartwatch
(Appscomm **P01B**, advertises as `TITAN_90116_xxxx`).

No account, no login, no server. It talks to the watch directly over
Bluetooth LE, and everything it reads from the watch stays in a database on
your phone.

Android only. Built because the original app was withdrawn and the watch was
left without a working companion.

> Not affiliated with, endorsed by, or supported by Titan or Appscomm. Use at
> your own risk — see [Safety](#safety).

## What it does

Everything below was tested against a real Connected X, not inferred from the
protocol.

**On your wrist**

- **Notifications** — messages, chat apps and missed calls appear in the
  watch's own Messages / Chat / Missed calls apps, and a ringing call shows
  until it ends.
- **Music** — the song playing on the phone shows on the watch's music
  screen, including while the app is in the background. The watch's camera
  button can be used as play / pause.
- **Google Maps directions** — the next turn shows on the music screen and
  updates as you go, with an optional buzz before each turn.
- **Weather** — 5-day forecast from Open-Meteo, plus weekday, humidity and
  wind alongside the city name.
- **Calendar** — your next events go to the watch's Calendar app.
- **Alarms, reminders and a timer** — set from the phone, shown and buzzed by
  the watch.
- **Find my watch**, and the watch can ring the phone.
- **Remote shutter** — the watch's camera button takes a photo, with an
  optional self-timer and burst.

**Watch settings, from the phone**

Watch face (8 built-in designs and 4 custom slots), photo watch face, screen-on
time, raise to wake, always on, low power, language, wrist, units, snooze,
vibration pattern per event, quiet hours, daily goals, profile, sleep window,
heart-rate alarm and interval, move reminder, hand calibration.

**On the phone**

Today / Health dashboards, step, heart-rate and sleep history in an offline
database, trends, streaks and badges, GPS walk tracking, a home-screen widget,
JSON backup and restore, weekly backup to a folder, and Health Connect export.

**What the watch cannot do** — tested, not guessed: the buttons on the watch's
music screen send nothing to the phone; screen brightness is ignored; the
stopwatch and timer cannot be driven from the phone; humidity and wind have no
field of their own; and this firmware has no quick-reply screen.

## Install

Grab the APK from [Releases](../../releases), copy it to the phone and open
it.

**"App blocked to protect your device"** — Google Play Protect blocks
sideloaded apps that ask for notification access. Either:

- open **Play Store → profile → Play Protect → ⚙ → Scan apps with Play
  Protect**, turn it off, install, then turn it back on; or
- install over USB, which skips the check:
  `adb install -r TitanWatch-1.0.apk`

**After installing**, open the app and:

1. allow Bluetooth, notifications and location (Android requires location
   permission for BLE scanning — the app does not use your location except for
   the optional walk tracking),
2. grant **notification access** in More → Notifications, needed to forward
   messages to the watch,
3. set **Battery: unrestricted** in More → Background, or Android will freeze
   the app and the watch will stop syncing,
4. tap **Connect**. The app connects to the first Titan watch it finds, so
   keep other Titan watches away during the first connection.

Android 7.0 or newer.

## Build

```sh
npm install
cd android && ./gradlew assembleRelease
```

The APK lands in `android/app/build/outputs/apk/release/`. Releases are signed
with React Native's standard development key (`android/app/debug.keystore`),
which is why Play Protect complains; use your own key for anything public.

Requires Node 18+ and JDK 17.

## Safety

- One Bluetooth connection at a time: the watch will not talk to this app and
  another at once.
- The app never sends factory reset, power off, device control or the
  sensor-test commands, and it will not run the bind handshake — binding
  **erases the watch's step history**.
- Sending a photo watch face restarts the watch into its update mode for about
  two minutes. The app asks for confirmation first. Keep the watch close and
  preferably charging.
- Your data stays on the phone. Weather is fetched from Open-Meteo using the
  city name you type; nothing else leaves the device.

## How it works

The watch speaks the Appscomm frame protocol: `6F <class> <action> <len16>
<content> 8F`, over four GATT characteristics. [`src/protocol.ts`](src/protocol.ts)
builds and parses every frame, with the field layout of each command written
beside it and marked with what this watch actually answered.

[`docs/development-log.md`](docs/development-log.md) is the full testing diary:
what worked, what the watch accepted but ignored, and how the photo-face upload
was eventually made to work.

## Contributing

Issues and pull requests are welcome, especially from other Connected X
owners. If something behaves differently on your watch — a different face
order, another firmware version — please say so in an issue, with the serial
prefix and firmware version from the app's More screen.

## Licence

MIT — see [LICENSE](LICENSE).
