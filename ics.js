/* Minimal iCalendar (.ics) reader for Google Calendar, Infomaniak, Apple, Outlook exports.
   parseICS(text, { from, to }) → { name, events: [{uid, title, date, time, notes}] }
   Dates come back as local 'YYYY-MM-DD' and 'HH:MM' ('' for all-day).
   Recurring events (RRULE) are expanded between `from` and `to` (both 'YYYY-MM-DD'). */
'use strict';

const ICS = (() => {
  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const hm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const unescape = (s) => s.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1');
  const DAYS = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };
  const MAX_PER_EVENT = 800; // safety cap for endless rules

  // "20261209" | "20261209T143000" | "20261209T143000Z" → { date: Date, allDay }
  function parseDate(value, params) {
    const m = value.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/);
    if (!m) return null;
    const [, y, mo, d, h, mi, s, z] = m;
    if (h === undefined || /VALUE=DATE(?!-)/i.test(params)) return { date: new Date(+y, mo - 1, +d), allDay: true };
    // UTC times are converted to the device's time zone; times with a TZID are kept as written
    // (right when the calendar's zone is the same as yours, which is the usual case).
    const date = z ? new Date(Date.UTC(+y, mo - 1, +d, +h, +mi, +(s || 0))) : new Date(+y, mo - 1, +d, +h, +mi, +(s || 0));
    return { date, allDay: false };
  }

  function lines(text) {
    // Unfold: a line starting with a space or tab continues the previous one.
    return text.replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split('\n');
  }

  function prop(line) {
    // NAME;PARAM=..;PARAM=..:VALUE  (value may contain ':')
    const i = line.search(/:(?=(?:[^"]*"[^"]*")*[^"]*$)/);
    if (i < 0) return null;
    const head = line.slice(0, i);
    const semi = head.indexOf(';');
    return { name: (semi < 0 ? head : head.slice(0, semi)).toUpperCase(), params: semi < 0 ? '' : head.slice(semi + 1), value: line.slice(i + 1) };
  }

  function parseRule(s) {
    const r = {};
    s.split(';').forEach((part) => { const [k, v] = part.split('='); if (k && v) r[k.toUpperCase()] = v; });
    return r;
  }

  // Generate start dates for a recurring event.
  function expand(start, rule, exdates, fromD, toD) {
    const freq = rule.FREQ;
    const interval = Math.max(1, parseInt(rule.INTERVAL || '1', 10));
    const count = rule.COUNT ? parseInt(rule.COUNT, 10) : Infinity;
    const until = rule.UNTIL ? parseDate(rule.UNTIL, '')?.date : null;
    const byDay = rule.BYDAY ? rule.BYDAY.split(',').map((d) => d.slice(-2)).filter((d) => d in DAYS).map((d) => DAYS[d]) : null;
    const out = [];
    let n = 0;
    const accept = (d) => {
      if (until && d > until) return false;
      if (n >= count) return false;
      n++;
      if (d >= fromD && d <= toD && !exdates.has(ymd(d) + (d.getHours() || d.getMinutes() ? hm(d) : ''))) out.push(new Date(d));
      return true;
    };
    const cur = new Date(start);
    for (let guard = 0; guard < 50000 && out.length < MAX_PER_EVENT; guard++) {
      if (cur > toD || (until && cur > until) || n >= count) break;
      if (freq === 'WEEKLY' && byDay) {
        // walk the 7 days of this week (week starts on the event's own day)
        const weekStart = new Date(cur);
        let stop = false;
        for (let i = 0; i < 7 && !stop; i++) {
          const d = new Date(weekStart); d.setDate(weekStart.getDate() + i);
          if (d < start || !byDay.includes(d.getDay())) continue;
          if (!accept(d)) stop = true;
        }
        if (stop) break;
        cur.setDate(cur.getDate() + 7 * interval);
        continue;
      }
      if (!accept(cur)) break;
      if (freq === 'DAILY') cur.setDate(cur.getDate() + interval);
      else if (freq === 'WEEKLY') cur.setDate(cur.getDate() + 7 * interval);
      else if (freq === 'MONTHLY') cur.setMonth(cur.getMonth() + interval);
      else if (freq === 'YEARLY') cur.setFullYear(cur.getFullYear() + interval);
      else break; // unsupported rule: keep the first occurrence only
    }
    return out;
  }

  function parseICS(text, { from, to }) {
    const [fy, fm, fd] = from.split('-').map(Number);
    const [ty, tm, td] = to.split('-').map(Number);
    const fromD = new Date(fy, fm - 1, fd);
    const toD = new Date(ty, tm - 1, td, 23, 59, 59);
    let name = '';
    const raw = [];
    let cur = null;
    let depth = 0; // ignore nested blocks such as VALARM

    for (const line of lines(text)) {
      if (/^BEGIN:VEVENT$/i.test(line)) { cur = { exdates: new Set() }; depth = 0; continue; }
      if (/^END:VEVENT$/i.test(line)) { if (cur) raw.push(cur); cur = null; continue; }
      const p = prop(line);
      if (!p) continue;
      if (!cur) { if (p.name === 'X-WR-CALNAME') name = unescape(p.value); continue; }
      if (p.name === 'BEGIN') { depth++; continue; }
      if (p.name === 'END') { depth--; continue; }
      if (depth > 0) continue;
      switch (p.name) {
        case 'UID': cur.uid = p.value; break;
        case 'SUMMARY': cur.title = unescape(p.value).trim(); break;
        case 'LOCATION': cur.location = unescape(p.value).trim(); break;
        case 'DESCRIPTION': cur.description = unescape(p.value).replace(/<[^>]+>/g, ' ').trim(); break;
        case 'DTSTART': cur.start = parseDate(p.value, p.params); break;
        case 'DTEND': cur.end = parseDate(p.value, p.params); break;
        case 'RRULE': cur.rule = parseRule(p.value); break;
        case 'RECURRENCE-ID': cur.recurrenceId = parseDate(p.value, p.params); break;
        case 'STATUS': cur.status = p.value.toUpperCase(); break;
        case 'EXDATE':
          p.value.split(',').forEach((v) => {
            const d = parseDate(v, p.params);
            if (d) cur.exdates.add(ymd(d.date) + (d.allDay ? '' : hm(d.date)));
          });
          break;
      }
    }

    // Moved/edited single occurrences of a recurring event override the generated one.
    const overrides = new Set(raw.filter((e) => e.recurrenceId).map((e) => e.uid + '|' + ymd(e.recurrenceId.date)));
    const events = [];
    for (const e of raw) {
      if (!e.start || e.status === 'CANCELLED') continue;
      const starts = e.rule && !e.recurrenceId ? expand(e.start.date, e.rule, e.exdates, fromD, toD) : [e.start.date];
      for (const s of starts) {
        if (e.rule && !e.recurrenceId && overrides.has(e.uid + '|' + ymd(s))) continue;
        // all-day events that span several days (holidays, trips): one entry per day, max 31
        let days = 1;
        if (e.start.allDay && e.end?.allDay) days = Math.min(31, Math.max(1, Math.round((e.end.date - e.start.date) / 864e5)));
        for (let i = 0; i < days; i++) {
          const d = new Date(s); d.setDate(d.getDate() + i);
          if (d < fromD || d > toD) continue;
          events.push({
            uid: e.uid || '',
            title: (e.title || '(No title)') + (days > 1 ? ` (${i + 1}/${days})` : ''),
            date: ymd(d),
            time: e.start.allDay ? '' : hm(d),
            notes: [e.location, e.description].filter(Boolean).join(' · ').replace(/\s+/g, ' ').slice(0, 300),
          });
        }
      }
    }
    return { name, events };
  }

  return { parseICS };
})();
