/**
 * Previews for the watch's face numbers (backgroundStyle), as tested on this
 * watch on 1 Dec 2026:
 *   1-7   fixed designs
 *   8-11  custom (photo) faces
 *   12,13 repeat faces 6 and 7
 *   14    the black / red design
 *   15    does nothing - not offered
 *
 * The images are our own photographs of each face on the watch, selected one
 * at a time from this app - not artwork taken from anyone else's app.
 */
/* eslint-disable @typescript-eslint/no-var-requires */
const FIXED = [
  require('../assets/faces/face_01.jpg'),
  require('../assets/faces/face_02.jpg'),
  require('../assets/faces/face_03.jpg'),
  require('../assets/faces/face_04.jpg'),
  require('../assets/faces/face_05.jpg'),
  require('../assets/faces/face_06.jpg'),
  require('../assets/faces/face_07.jpg'),
];
const BLACK_RED = require('../assets/faces/face_titan_black_red.jpg');

/** Face numbers that hold custom (photo) faces. */
export const CUSTOM_FACES = [8, 9, 10, 11];

/**
 * The faces as the app lists them: each design once, fixed designs first
 * (numbered 1-8 in the app), then the custom slots (C1-C4). `value` is the
 * watch's own number, which is what gets sent. 12 and 13 (repeats of 6 and 7)
 * and 15 (nothing) are left out.
 */
export const FACE_ORDER: {value: number; label: string}[] = [
  {value: 1, label: '1'}, {value: 2, label: '2'}, {value: 3, label: '3'},
  {value: 4, label: '4'}, {value: 5, label: '5'}, {value: 6, label: '6'},
  {value: 7, label: '7'}, {value: 14, label: '8'},
  {value: 8, label: 'C1'}, {value: 9, label: 'C2'}, {value: 10, label: 'C3'}, {value: 11, label: 'C4'},
];

/** The watch number of the design a repeat shows (12 -> 6, 13 -> 7). */
export function sameFace(value: number): number {
  return value === 12 ? 6 : value === 13 ? 7 : value;
}

/** The app's label for a watch face number. */
export function faceLabel(value: number): string {
  return FACE_ORDER.find(f => f.value === sameFace(value))?.label ?? String(value);
}

/** The preview for face n, or undefined (custom faces have none built in). */
export function faceImage(n: number) {
  if (n >= 1 && n <= 7) return FIXED[n - 1];
  if (n === 12) return FIXED[5];
  if (n === 13) return FIXED[6];
  if (n === 14) return BLACK_RED;
  return undefined;
}
