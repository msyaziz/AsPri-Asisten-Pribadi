/**
 * Service Kalender Gabungan & Ekspansi Virtual Recurrence (F7).
 * Menggabungkan event, task, dan notes dalam satu tampilan urut waktu tanpa menulis ke DB.
 */

import { DateTime } from 'luxon';
import { pool } from '../db/pool.js';
import { CONSTANTS } from '../config/constants.js';
import { formatWib } from '../utils/time.js';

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

function makeDedupeKey(title, startsAtIso) {
  const secIso = DateTime.fromISO(String(startsAtIso))
    .setZone(TZ)
    .toFormat("yyyy-MM-dd'T'HH:mm");
  return `${String(title || '').trim().toLowerCase()}@@${secIso}`;
}

/**
 * Fungsi murni pembangkit kemunculan virtual untuk event berulang dalam rentang [fromDate, toDate].
 * Tidak pernah menulis ke database. Mendukung daily, weekly:DAY, monthly:DD (clamped ke akhir bulan).
 *
 * @param {Array<object>} events
 * @param {string} fromDate Format YYYY-MM-DD
 * @param {string} toDate Format YYYY-MM-DD
 * @returns {Array<object>}
 */
export function expandVirtualRecurrences(events, fromDate, toDate) {
  const rangeStart = DateTime.fromISO(fromDate, { zone: TZ }).startOf('day');
  const rangeEnd = DateTime.fromISO(toDate, { zone: TZ }).endOf('day');
  if (!rangeStart.isValid || !rangeEnd.isValid || rangeEnd < rangeStart) {
    return [];
  }

  // Kumpulkan pasangan (title, starts_at) yang sudah ada sebagai baris nyata untuk deduplikasi
  const realKeys = new Set();
  for (const ev of events) {
    if (ev.starts_at) {
      const iso = formatWib(ev.starts_at, "yyyy-MM-dd'T'HH:mm:ssZZ");
      realKeys.add(makeDedupeKey(ev.title, iso));
    }
  }

  const virtualItems = [];

  for (const ev of events) {
    if (!ev.recurrence || !ev.starts_at) continue;

    const baseStart = DateTime.fromJSDate(
      ev.starts_at instanceof Date ? ev.starts_at : new Date(ev.starts_at)
    ).setZone(TZ);
    if (!baseStart.isValid) continue;

    const durationMs = ev.ends_at
      ? Math.max(
          0,
          DateTime.fromJSDate(ev.ends_at instanceof Date ? ev.ends_at : new Date(ev.ends_at)).toMillis() -
            baseStart.toMillis()
        )
      : null;

    const [typeRaw, paramRaw] = String(ev.recurrence).trim().split(':');
    const ruleType = typeRaw?.toLowerCase();
    const param = paramRaw?.toUpperCase();

    const candidates = [];

    if (ruleType === 'daily') {
      let curDay = rangeStart > baseStart.startOf('day') ? rangeStart : baseStart.startOf('day');
      while (curDay <= rangeEnd) {
        const occ = curDay.set({
          hour: baseStart.hour,
          minute: baseStart.minute,
          second: baseStart.second,
          millisecond: 0,
        });
        if (occ >= baseStart && occ >= rangeStart && occ <= rangeEnd) {
          candidates.push(occ);
        }
        curDay = curDay.plus({ days: 1 });
      }
    } else if (ruleType === 'weekly') {
      const targetWeekday = DAY_MAP[param];
      if (!targetWeekday) continue;
      let curDay = rangeStart > baseStart.startOf('day') ? rangeStart : baseStart.startOf('day');
      while (curDay <= rangeEnd) {
        if (curDay.weekday === targetWeekday) {
          const occ = curDay.set({
            hour: baseStart.hour,
            minute: baseStart.minute,
            second: baseStart.second,
            millisecond: 0,
          });
          if (occ >= baseStart && occ >= rangeStart && occ <= rangeEnd) {
            candidates.push(occ);
          }
        }
        curDay = curDay.plus({ days: 1 });
      }
    } else if (ruleType === 'monthly') {
      const targetDom = parseInt(param, 10);
      if (Number.isNaN(targetDom) || targetDom < 1 || targetDom > 31) continue;

      let curMonth = (rangeStart > baseStart ? rangeStart : baseStart).startOf('month');
      const endMonth = rangeEnd.startOf('month');
      while (curMonth <= endMonth) {
        const clampedDay = Math.min(targetDom, curMonth.daysInMonth);
        const occ = curMonth.set({
          day: clampedDay,
          hour: baseStart.hour,
          minute: baseStart.minute,
          second: baseStart.second,
          millisecond: 0,
        });
        if (occ >= baseStart && occ >= rangeStart && occ <= rangeEnd) {
          candidates.push(occ);
        }
        curMonth = curMonth.plus({ months: 1 });
      }
    }

    for (const occ of candidates) {
      const occIso = occ.toFormat("yyyy-MM-dd'T'HH:mm:ssZZ");
      const key = makeDedupeKey(ev.title, occIso);
      if (realKeys.has(key)) continue;

      realKeys.add(key);
      const item = {
        kind: ev.kind,
        id: Number(ev.id),
        title: ev.title,
        starts_at: occIso,
        status: ev.status,
        recurring: true,
        virtual: true,
      };
      if (durationMs !== null) {
        item.ends_at = occ.plus({ milliseconds: durationMs }).toFormat("yyyy-MM-dd'T'HH:mm:ssZZ");
      }
      virtualItems.push(item);
    }
  }

  return virtualItems;
}

/**
 * Mengambil seluruh item kalender (events, tasks, notes, dan virtual recurrences) dalam rentang [from, to].
 * Maksimal 500 item; menandai `truncated: true` bila terpotong.
 *
 * @param {string} from Format YYYY-MM-DD
 * @param {string} to Format YYYY-MM-DD
 * @param {import('pg').PoolClient} [client]
 */
export async function getCalendar(from, to, client = pool) {
  const rangeStart = DateTime.fromISO(from, { zone: TZ }).startOf('day');
  const rangeEnd = DateTime.fromISO(to, { zone: TZ }).endOf('day');
  const startIso = rangeStart.toISO();
  const endIso = rangeEnd.toISO();

  const eventsSql = `
    SELECT id, kind, title, starts_at, ends_at, status, recurrence
    FROM events
    WHERE deleted_at IS NULL
      AND (
        (starts_at >= $1 AND starts_at <= $2)
        OR (recurrence IS NOT NULL AND starts_at <= $2 AND status = 'open')
      )
    ORDER BY starts_at ASC, id ASC
  `;

  const notesSql = `
    SELECT id, content, note_date
    FROM notes
    WHERE deleted_at IS NULL
      AND note_date BETWEEN $1::date AND $2::date
    ORDER BY note_date ASC, id ASC
  `;

  const [evRes, noteRes] = await Promise.all([
    client.query(eventsSql, [startIso, endIso]),
    client.query(notesSql, [from, to]),
  ]);

  const realEventsInRange = [];
  for (const ev of evRes.rows) {
    const dt = DateTime.fromJSDate(
      ev.starts_at instanceof Date ? ev.starts_at : new Date(ev.starts_at)
    ).setZone(TZ);
    if (dt >= rangeStart && dt <= rangeEnd) {
      const item = {
        kind: ev.kind,
        id: Number(ev.id),
        title: ev.title,
        starts_at: dt.toFormat("yyyy-MM-dd'T'HH:mm:ssZZ"),
        status: ev.status,
        recurring: Boolean(ev.recurrence),
        virtual: false,
      };
      if (ev.ends_at) {
        item.ends_at = formatWib(ev.ends_at, "yyyy-MM-dd'T'HH:mm:ssZZ");
      }
      realEventsInRange.push(item);
    }
  }

  const virtualEvents = expandVirtualRecurrences(evRes.rows, from, to);

  const noteItems = noteRes.rows.map((n) => {
    const dateStr =
      n.note_date instanceof Date
        ? DateTime.fromJSDate(n.note_date).setZone(TZ).toFormat('yyyy-MM-dd')
        : String(n.note_date).slice(0, 10);
    return {
      kind: 'note',
      id: Number(n.id),
      title: n.content.length > 100 ? n.content.slice(0, 97) + '...' : n.content,
      date: dateStr,
      _sortAt: `${dateStr}T00:00:00+07:00`,
    };
  });

  const combined = [...realEventsInRange, ...virtualEvents, ...noteItems];
  combined.sort((a, b) => {
    const ta = new Date(a.starts_at || a._sortAt).getTime();
    const tb = new Date(b.starts_at || b._sortAt).getTime();
    return ta - tb;
  });

  const truncated = combined.length > 500;
  const items = combined.slice(0, 500).map((item) => {
    if (item._sortAt !== undefined) {
      const { _sortAt, ...clean } = item;
      return clean;
    }
    return item;
  });

  return {
    items,
    truncated,
  };
}
