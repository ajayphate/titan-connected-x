/**
 * The phone's calendar, read for the watch's Calendar app.
 *
 * Android does the reading (CalendarContract.Instances, so repeating events
 * are expanded); this side asks for the permission and turns the rows into
 * the protocol's CalendarEvent.
 */
import {NativeModules, PermissionsAndroid} from 'react-native';
import {CALENDAR_MAX, CalendarEvent} from './protocol';

const {WatchBridge} = NativeModules;

export async function calendarPermission(ask: boolean): Promise<boolean> {
  const perm = PermissionsAndroid.PERMISSIONS.READ_CALENDAR;
  if (await PermissionsAndroid.check(perm)) return true;
  if (!ask) return false;
  return (await PermissionsAndroid.request(perm)) === 'granted';
}

/** Upcoming events, from now to the end of the sixth month ahead. */
export async function upcomingEvents(now: Date = new Date()): Promise<CalendarEvent[]> {
  const end = new Date(now.getFullYear(), now.getMonth() + 7, 1).getTime();
  const rows: {title: string; location: string; begin: number; allDay: boolean;
    reminder: number}[] =
    await WatchBridge.calendarEvents(now.getTime(), end, CALENDAR_MAX);
  return rows.map(r => {
    let start = new Date(r.begin);
    // All-day events are stored at UTC midnight; keep their calendar date.
    if (r.allDay) {
      start = new Date(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate());
    }
    return {title: r.title, location: r.location, start, reminder: r.reminder,
      allDay: r.allDay};
  });
}

/** A stable key for a set of events, to skip sending an unchanged calendar. */
export function calendarKey(events: CalendarEvent[]): string {
  return events.map(e => `${e.start.getTime()}|${e.title}|${e.location}|${e.reminder}`)
    .join('\n');
}
