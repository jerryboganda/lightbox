// Lightbox days run on Pakistan time (UTC+5, no daylight saving). Every "today", day key and week boundary comes
// from here. Pure, so server code and islands share it.
export const DAY = 86_400_000;
export const TIME_ZONE = 'Asia/Karachi';
export const TZ_OFFSET_MS = 5 * 3_600_000;
const TZ_SUFFIX = '+05:00';

/** The wall clock as a Date whose UTC fields read as Pakistan time. */
const wall = (t: number) => new Date(t + TZ_OFFSET_MS);

/** Midnight that starts the day containing `t`. */
export const dayStart = (t = Date.now()) => Math.floor((t + TZ_OFFSET_MS) / DAY) * DAY - TZ_OFFSET_MS;
/** The calendar day containing `t`, as YYYY-MM-DD. */
export const dayKey = (t = Date.now()) => wall(t).toISOString().slice(0, 10);
/** Midnight that starts the day named by a YYYY-MM-DD key. */
export const fromDayKey = (key: string) => Date.parse(`${key}T00:00:00${TZ_SUFFIX}`);
/** Midnight that starts the Monday of the week containing `t`. */
export const weekStart = (t = Date.now()) => {
  const d = dayStart(t);
  return d - ((wall(d).getUTCDay() + 6) % 7) * DAY;
};
/** Whole days from today to a YYYY-MM-DD date (negative once it has passed); null without a date. */
export const daysUntil = (date: string | null, t = Date.now()) =>
  date ? Math.round((fromDayKey(date) - dayStart(t)) / DAY) : null;
/** Minutes after midnight. */
export const minuteOfDay = (t = Date.now()) => Math.floor(((t + TZ_OFFSET_MS) % DAY) / 60_000);
/** The hour of the day, 0 to 23. */
export const hourOfDay = (t = Date.now()) => wall(t).getUTCHours();
/** HH:MM. */
export const clockTime = (t: number) => wall(t).toISOString().slice(11, 16);
/** SQL expression for the day key of a column that holds epoch milliseconds. */
export const sqlDayKey = (column: string) => `strftime('%Y-%m-%d', (${column} + ${TZ_OFFSET_MS}) / 1000, 'unixepoch')`;

// A student's own clock, used only where their wall time matters to them (when the daily reminder arrives). Days,
// weeks, streaks and goals stay on Pakistan time for the whole class.
/** A real IANA zone name, such as Europe/London. */
export const validZone = (tz: unknown): tz is string => {
  if (typeof tz !== 'string' || !tz || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};
const clocks = new Map<string, Intl.DateTimeFormat>();
/** Minutes after midnight on the clock of zone `tz` (Pakistan time without one). */
export const minuteOfDayIn = (tz: string | null | undefined, t = Date.now()) => {
  if (!tz || tz === TIME_ZONE || !validZone(tz)) return minuteOfDay(t);
  let f = clocks.get(tz);
  if (!f)
    clocks.set(
      tz,
      (f = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })),
    );
  const p = Object.fromEntries(f.formatToParts(t).map((x) => [x.type, x.value]));
  return Number(p.hour) * 60 + Number(p.minute);
};
