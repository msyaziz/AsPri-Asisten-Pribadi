import { DateTime } from 'luxon';
import { CONSTANTS } from '../config/constants.js';

const TZ = CONSTANTS.TIMEZONE;

const DAY_MAP = {
  MON: 1,
  TUE: 2,
  WED: 3,
  THU: 4,
  FRI: 5,
  SAT: 6,
  SUN: 7,
};

export function parseRecurrence(rule, currentStart) {
  if (!rule) return null;

  const dt = DateTime.fromJSDate(
    currentStart instanceof Date ? currentStart : new Date(currentStart)
  ).setZone(TZ);

  const [type, param] = rule.split(':');

  let next;

  if (type === 'daily') {
    next = dt.plus({ days: 1 });
  } else if (type === 'weekly') {
    const targetDay = DAY_MAP[param?.toUpperCase()];
    if (!targetDay) return null;

    next = dt.plus({ weeks: 1 }).set({ weekday: targetDay });
  } else if (type === 'monthly') {
    const dayOfMonth = parseInt(param, 10);
    if (isNaN(dayOfMonth) || dayOfMonth < 1 || dayOfMonth > 31) return null;
    next = dt.plus({ months: 1 }).set({ day: dayOfMonth });
  } else {
    return null;
  }

  return {
    start: next.toISO(),
    end: null,
  };
}

export function expandOccurrences(rule, baseStart, horizonDays = 30) {
  const results = [];
  const limit = DateTime.now().setZone(TZ).plus({ days: horizonDays });
  let current = baseStart;
  let next;

  while ((next = parseRecurrence(rule, current)) !== null) {
    const nextDt = DateTime.fromISO(next.start).setZone(TZ);
    if (nextDt > limit) break;
    results.push(next.start);
    current = next.start;

    if (results.length >= 365) break;
  }

  return results;
}

export default { parseRecurrence, expandOccurrences };
