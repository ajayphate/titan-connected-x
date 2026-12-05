/**
 * Weather for the watch, from Open-Meteo - free, no account, no API key.
 *
 * The watch takes a 5-day forecast with WeatherPush (0x77): per day
 * [unit][current][min][max][condition], then the place name. Verified on the
 * watch: it shows the place, the temperature and the condition.
 *
 * The condition is a Yahoo Weather code - the original app fed its Yahoo
 * forecast straight through - so Open-Meteo's WMO codes are mapped onto
 * Yahoo's. Only the city name leaves the phone, to look up its coordinates,
 * then the coordinates, to fetch the forecast.
 */
import {NativeModules} from 'react-native';

const {WatchBridge} = NativeModules;

export interface Place {
  name: string;
  region: string;
  country: string;
  latitude: number;
  longitude: number;
}

export interface Day {
  /** Temperature now (day 0); the original app repeated it for every day. */
  current: number;
  min: number;
  max: number;
  /** WMO weather code, as Open-Meteo reports it. */
  wmo: number;
}

export interface Forecast {
  place: Place;
  fahrenheit: boolean;
  days: Day[];
  fetchedAt: number;
  /** Right now: relative humidity %, wind km/h and direction (deg), "feels like". */
  humidity: number;
  windKmh: number;
  windDeg: number;
  feelsLike: number;
}

/** Find a city. Null if there is no match. */
export async function findPlace(city: string): Promise<Place | null> {
  const url = 'https://geocoding-api.open-meteo.com/v1/search?count=1' +
    `&language=en&format=json&name=${encodeURIComponent(city.trim())}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`city lookup failed (${res.status})`);
  const json = await res.json();
  const r = json?.results?.[0];
  if (!r) return null;
  return {
    name: r.name,
    region: r.admin1 ?? '',
    country: r.country ?? '',
    latitude: r.latitude,
    longitude: r.longitude,
  };
}

/** Today plus four days. */
export async function fetchForecast(place: Place, fahrenheit: boolean): Promise<Forecast> {
  const url = 'https://api.open-meteo.com/v1/forecast' +
    `?latitude=${place.latitude}&longitude=${place.longitude}` +
    '&current=temperature_2m,weather_code,relative_humidity_2m,wind_speed_10m,' +
    'wind_direction_10m,apparent_temperature' +
    '&daily=weather_code,temperature_2m_max,temperature_2m_min' +
    '&timezone=auto&forecast_days=5' +
    (fahrenheit ? '&temperature_unit=fahrenheit' : '');
  const res = await fetch(url);
  if (!res.ok) throw new Error(`forecast failed (${res.status})`);
  const json = await res.json();
  const now = Math.round(json.current.temperature_2m);
  const days: Day[] = json.daily.time.map((_: string, i: number) => ({
    current: now,
    min: Math.round(json.daily.temperature_2m_min[i]),
    max: Math.round(json.daily.temperature_2m_max[i]),
    // Today's condition is the current one, not the day's worst.
    wmo: i === 0 ? json.current.weather_code : json.daily.weather_code[i],
  }));
  return {
    place, fahrenheit, days, fetchedAt: Date.now(),
    humidity: Math.round(json.current.relative_humidity_2m ?? 0),
    windKmh: Math.round(json.current.wind_speed_10m ?? 0),
    windDeg: Math.round(json.current.wind_direction_10m ?? 0),
    feelsLike: Math.round(json.current.apparent_temperature ?? now),
  };
}

/** WMO weather code -> Yahoo Weather condition code, which the watch draws. */
export function wmoToYahoo(wmo: number): number {
  if (wmo === 0) return 32;                 // sunny
  if (wmo === 1) return 34;                 // fair
  if (wmo === 2) return 30;                 // partly cloudy
  if (wmo === 3) return 26;                 // cloudy
  if (wmo === 45 || wmo === 48) return 20;  // foggy
  if (wmo >= 51 && wmo <= 55) return 9;     // drizzle
  if (wmo === 56 || wmo === 57) return 8;   // freezing drizzle
  if (wmo === 61 || wmo === 63) return 11;  // showers
  if (wmo === 65) return 12;                // heavy rain
  if (wmo === 66 || wmo === 67) return 10;  // freezing rain
  if (wmo >= 71 && wmo <= 77) return 16;    // snow
  if (wmo >= 80 && wmo <= 82) return 40;    // scattered showers
  if (wmo === 85 || wmo === 86) return 46;  // snow showers
  if (wmo === 95) return 4;                 // thunderstorms
  if (wmo === 96 || wmo === 99) return 3;   // severe thunderstorms
  return 26;
}

export function wmoLabel(wmo: number): string {
  if (wmo === 0) return 'Clear';
  if (wmo === 1) return 'Mainly clear';
  if (wmo === 2) return 'Partly cloudy';
  if (wmo === 3) return 'Cloudy';
  if (wmo === 45 || wmo === 48) return 'Fog';
  if (wmo >= 51 && wmo <= 57) return 'Drizzle';
  if (wmo >= 61 && wmo <= 67) return 'Rain';
  if (wmo >= 71 && wmo <= 77) return 'Snow';
  if (wmo >= 80 && wmo <= 82) return 'Showers';
  if (wmo === 85 || wmo === 86) return 'Snow showers';
  if (wmo >= 95) return 'Thunderstorm';
  return 'Cloudy';
}

// ------------------------------------------------------------ settings

export async function loadPref(key: string): Promise<string | null> {
  try {
    return (await WatchBridge?.getPref?.(key)) ?? null;
  } catch {
    return null;
  }
}

export function savePref(key: string, value: string | null): void {
  WatchBridge?.setPref?.(key, value);
}
