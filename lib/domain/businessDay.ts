// Business-day boundary in the venue's timezone (Settings → Venue → timezone,
// default Asia/Bangkok). The POS has no separate day-close; a still-open shift
// extends the live window (see liveWindowStartMs in store.ts).

/** Offset (ms) of `tz` from UTC at instant `at`: local wall time − UTC. */
function tzOffsetMs(tz: string, at: number): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(at));
  const get = (t: string) => Number(parts.find(p => p.type === t)?.value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return asUtc - Math.floor(at / 1000) * 1000;
}

/** UTC ms of local midnight (start of today) in `tz`. Falls back to the
 *  device's own midnight if the timezone is invalid. */
export function businessDayStartMs(tz: string, now: number = Date.now()): number {
  try {
    const offset = tzOffsetMs(tz, now);
    const local = new Date(now + offset);               // wall clock, expressed in UTC fields
    const localMidnight = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
    return localMidnight - tzOffsetMs(tz, localMidnight - offset);
  } catch {
    const d = new Date(now);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }
}
