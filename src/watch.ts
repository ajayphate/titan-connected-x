import {BleManager, Device, Subscription} from 'react-native-ble-plx';
import {Permission, PermissionsAndroid, Platform} from 'react-native';

import {
  CHAR_RX,
  CHAR_TX,
  Frame,
  Reassembler,
  SERVICE_UUID,
  toBase64,
  fromBase64,
  rawHex,
} from './protocol';

export type Status = 'idle' | 'scanning' | 'connecting' | 'ready';

/** ATT payload for the watch's 23-byte MTU: 23 minus the 3-byte header. */
const MAX_WRITE = 20;

/** The bulk notify channel; watch-initiated events arrive here. */
const CHAR_RX_BULK = '00008004-0000-1000-8000-00805f9b34fb';

/** The bulk write channel; replies to watch-initiated events go out here. */
const CHAR_TX_BULK = '00008003-0000-1000-8000-00805f9b34fb';

export interface WatchEvents {
  onStatus(status: Status, detail?: string): void;
  onLog(message: string): void;
  onFrame(frame: Frame): void;
}

export class Watch {
  private manager = new BleManager();
  private device: Device | null = null;
  private monitor: Subscription | null = null;
  private monitor8004: Subscription | null = null;
  private bulk = new Reassembler();
  private rebuild = new Reassembler();
  private queue: Uint8Array[] = [];
  private sending = false;
  /** When the last frame arrived, used to detect a quiet bus. */
  private lastFrameAt = 0;

  constructor(private events: WatchEvents) {}

  async requestPermissions(): Promise<boolean> {
    if (Platform.OS !== 'android') return true;
    const api = Platform.Version as number;
    const wanted: Permission[] =
      api >= 31
        ? [
            PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN,
            PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT,
          ]
        : [PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION];
    // The watch's shutter button takes a photo on the phone.
    wanted.push(PermissionsAndroid.PERMISSIONS.CAMERA);
    const granted = await PermissionsAndroid.requestMultiple(wanted);
    return Object.values(granted).every(v => v === 'granted');
  }

  /** Scan for the watch and connect to the first TITAN_ device seen. */
  async connect(timeoutMs = 15000): Promise<void> {
    if (!(await this.requestPermissions())) {
      this.events.onLog('Bluetooth permission denied.');
      return;
    }
    this.events.onStatus('scanning');
    this.events.onLog('Scanning...');

    const found = await new Promise<Device | null>(resolve => {
      const timer = setTimeout(() => {
        this.manager.stopDeviceScan();
        resolve(null);
      }, timeoutMs);

      this.manager.startDeviceScan(null, null, (error, device) => {
        if (error) {
          this.events.onLog(`Scan error: ${error.message}`);
          clearTimeout(timer);
          this.manager.stopDeviceScan();
          resolve(null);
          return;
        }
        const name = device?.name ?? device?.localName ?? '';
        if (!name.startsWith('TITAN')) return;
        clearTimeout(timer);
        this.manager.stopDeviceScan();
        resolve(device!);
      });
    });

    if (!found) {
      this.events.onStatus('idle');
      this.events.onLog(
        'No watch found. Unpair it from any other phone - a connected ' +
          'peripheral stops advertising.',
      );
      return;
    }

    this.events.onLog(`Found ${found.name} (${found.id})`);
    this.events.onStatus('connecting');

    try {
      const device = await found.connect();
      await device.discoverAllServicesAndCharacteristics();
      this.device = device;

      device.onDisconnected(() => {
        this.events.onLog('Disconnected.');
        this.events.onStatus('idle');
        this.device = null;
        this.rebuild.reset();
      });

      // Subscribe BEFORE anything is sent. Enabling notifications is
      // asynchronous, and a command sent too early gets a reply that nothing
      // is listening for.
      this.monitor = device.monitorCharacteristicForService(
        SERVICE_UUID,
        CHAR_RX,
        (error, characteristic) => {
          if (error || !characteristic?.value) return;
          this.lastFrameAt = Date.now();
          const raw = fromBase64(characteristic.value);
          const frames = this.rebuild.feed(raw);
          for (const frame of frames) {
            this.events.onFrame(frame);
          }
          this.reportDiscarded('8002', raw, frames.length, this.rebuild);
        },
      );

      // Also subscribe to 8004. Command replies come back on 8002, but
      // watch-initiated events (the camera shutter) were only seen while
      // 8004 was subscribed too - listening on 8002 alone misses them.
      try {
        this.monitor8004 = device.monitorCharacteristicForService(
          SERVICE_UUID,
          CHAR_RX_BULK,
          (error, characteristic) => {
            if (error || !characteristic?.value) return;
            this.lastFrameAt = Date.now();
            const raw = fromBase64(characteristic.value);
            const frames = this.bulk.feed(raw);
            for (const frame of frames) {
              this.events.onFrame(frame);
            }
            this.reportDiscarded('8004', raw, frames.length, this.bulk);
          },
        );
      } catch (e: any) {
        this.events.onLog(`8004 not subscribable: ${e?.message ?? e}`);
      }

      this.events.onStatus('ready', found.name ?? undefined);
      this.events.onLog('Ready.');
    } catch (e: any) {
      this.events.onLog(`Connect failed: ${e?.message ?? e}`);
      this.events.onStatus('idle');
    }
  }

  async disconnect() {
    this.monitor?.remove();
    this.monitor = null;
    this.monitor8004?.remove();
    this.monitor8004 = null;
    this.bulk.reset();
    if (this.device) {
      try {
        await this.device.cancelConnection();
      } catch {}
      this.device = null;
    }
    this.rebuild.reset();
    this.events.onStatus('idle');
  }

  /**
   * Log bytes the parser threw away.
   *
   * The reassembler drops anything that does not look like a normal frame -
   * no 0x6F start, or a bad end byte. That is right for noise, but it also
   * means a watch button that speaks a different shape would vanish without
   * a trace. If a notification produced no frame and left nothing waiting
   * for more bytes, it was discarded: say so.
   */
  private reportDiscarded(
    channel: string,
    raw: Uint8Array,
    frames: number,
    parser: Reassembler,
  ) {
    if (frames === 0 && parser.pending() === 0 && raw.length > 0) {
      this.events.onLog(`raw ${channel} (not a frame): ${rawHex(raw)}`);
    }
  }

  isReady() {
    return this.device !== null;
  }

  /**
   * The connected device's address. Needed by the native face uploader, which
   * opens its own GATT connection to the bootloader rather than sharing this
   * one - the watch reboots in between, so the link here is gone by then.
   */
  deviceId(): string | null {
    return this.device?.id ?? null;
  }

  /** Queue a command. The watch expects one at a time. */
  send(frame: Uint8Array) {
    if (!this.device) {
      this.events.onLog('Not connected.');
      return;
    }
    this.queue.push(frame);
    void this.pump();
  }

  /**
   * Block until no frame has arrived for `quietMs`, or `maxMs` elapses.
   * The watch answers at its own pace, so this adapts instead of assuming.
   */
  private async waitForQuiet(quietMs = 450, maxMs = 20000) {
    const started = Date.now();
    for (;;) {
      await delay(120);
      if (Date.now() - this.lastFrameAt > quietMs) return;
      if (Date.now() - started > maxMs) return;
    }
  }

  private async pump() {
    if (this.sending) return;
    this.sending = true;
    try {
      while (this.queue.length && this.device) {
        const frame = this.queue.shift()!;
        // The MTU is 23, so a frame longer than 20 bytes must be written in
        // pieces - the watch reassembles them. Sending a long frame in one
        // write makes the watch see a truncated command and reject it as
        // unsupported, which is exactly how notification pushes failed: every
        // command up to that point happened to fit in a single write.
        for (let offset = 0; offset < frame.length; offset += MAX_WRITE) {
          const chunk = frame.slice(offset, offset + MAX_WRITE);
          await this.device.writeCharacteristicWithoutResponseForService(
            SERVICE_UUID, CHAR_TX, toBase64(chunk),
          );
          if (offset + MAX_WRITE < frame.length) await delay(30);
        }
        await delay(180);
        // The end-of-command marker. Without this the watch never replies.
        await this.device.writeCharacteristicWithoutResponseForService(
          SERVICE_UUID, CHAR_RX, toBase64(Uint8Array.from([0x03])),
        );
        // Wait for the watch to go quiet rather than guessing a fixed delay.
        // A fixed gap was sometimes too short while the watch was still busy
        // applying a change, and the next command's reply went missing. This
        // also handles bulk reads, which stream dozens of frames.
        if (this.queue.length) await this.waitForQuiet();
        else await delay(300);
      }
    } catch (e: any) {
      this.events.onLog(`Send failed: ${e?.message ?? e}`);
    } finally {
      this.sending = false;
    }
  }

  /**
   * Reply to something the watch started, on the 8003 bulk channel.
   *
   * Not queued with commands and no 0x03 marker: the original app sends these
   * as passive replies (`setActiveCommand(false)`, send type 8003), and the
   * watch is not waiting for an answer to them.
   */
  async reply(frame: Uint8Array) {
    if (!this.device) return;
    try {
      for (let offset = 0; offset < frame.length; offset += MAX_WRITE) {
        await this.device.writeCharacteristicWithoutResponseForService(
          SERVICE_UUID, CHAR_TX_BULK,
          toBase64(frame.slice(offset, offset + MAX_WRITE)),
        );
      }
    } catch (e: any) {
      this.events.onLog(`Reply failed: ${e?.message ?? e}`);
    }
  }

  destroy() {
    void this.disconnect();
    this.manager.destroy();
  }
}

function delay(ms: number) {
  return new Promise<void>(resolve => setTimeout(() => resolve(), ms));
}
