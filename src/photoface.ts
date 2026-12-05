/**
 * Photo watch faces - the phone-side half.
 *
 * Picking and encoding happen in Kotlin (`PhotoFace.kt`), because the work is
 * bitmap work: decode, centre-crop, scale to 240x240 and 180x180, pack to the
 * watch's RGB555 layout, then CRC. Doing that in JavaScript would mean moving
 * 180 KB of pixels across the bridge for no gain.
 *
 * The format matches `photo_face.py` byte for byte; the finished files differ,
 * because the two scale a photo with different resampling. Both are valid.
 *
 * Sending is here too, and it is the dangerous half. A face travels only over
 * the Nordic/Apollo DFU service, which the watch exposes solely in its
 * bootloader - the same service and grammar a firmware flash uses, with no
 * working official app left to recover a failed one. Nothing sends without an
 * explicit confirmation. See `../../FINDINGS.md`.
 */
import {NativeEventEmitter, NativeModules} from 'react-native';

const {WatchBridge} = NativeModules;

export interface PhotoFaceResult {
  /** The face blob, ready for `face_upload.py`. */
  facePath: string;
  /** A PNG decoded back out of the encoded bytes, for an honest preview. */
  previewPath: string;
  bytes: number;
  /** CRC-16/CCITT of the blob, hex, as the watch expects it. */
  crc: string;
}

/**
 * Open the picker and build a face from the chosen photo.
 *
 * Resolves to null when the user backs out, which is ordinary rather than an
 * error. Throws only if the image cannot be read or written.
 */
export async function pickPhotoFace(): Promise<PhotoFaceResult | null> {
  if (!WatchBridge?.pickPhotoFace) return null;
  return await WatchBridge.pickPhotoFace();
}

/** Whether this build has the native half at all. */
export function photoFaceAvailable(): boolean {
  return Boolean(WatchBridge?.pickPhotoFace);
}

export interface UploadProgress {
  sent: number;
  total: number;
}

/**
 * Stream a built face to the watch's bootloader.
 *
 * The caller must already have armed the transfer and disconnected, so the
 * watch has had a chance to reboot into DFU. The native side re-checks the
 * device before writing anything and stops rather than guessing.
 *
 * Resolves to null when the face is written, or a reason when it is not.
 */
export async function uploadFace(
  address: string,
  facePath: string,
  flashAddress: number,
  slot: number,
): Promise<string | null> {
  if (!WatchBridge?.uploadFace) return 'this build has no uploader';
  return await WatchBridge.uploadFace(address, facePath, flashAddress, slot);
}

/** Subscribe to transfer progress. Returns an unsubscribe function. */
export function onUploadProgress(
  handler: (progress: UploadProgress) => void,
): () => void {
  if (!WatchBridge) return () => {};
  const emitter = new NativeEventEmitter(WatchBridge);
  const sub = emitter.addListener(
    'faceUploadProgress',
    handler as (...args: readonly unknown[]) => void,
  );
  return () => sub.remove();
}
