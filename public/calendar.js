const encoder = new TextEncoder();

// The user chooses a wall-clock time in the activity's zone, even when travelling.
export function calendarLocal(instant, zone) {
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  const parts = Object.fromEntries(formatter.formatToParts(new Date(instant)).map(p => [p.type, p.value]));
  return parts.year + '-' + parts.month + '-' + parts.day + 'T' + parts.hour + ':' + parts.minute;
}

export function calendarStart(option, local, zone) {
  if (option.startsAt && option.timeMode !== 'range') return new Date(option.startsAt);
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(local)) throw new Error('Choose a date and time for your calendar.');
  const wall = Date.parse(local + ':00Z');
  if (!Number.isFinite(wall)) throw new Error('Choose a valid date and time.');
  const earliest = option.startsAt ? Date.parse(option.startsAt) : -Infinity;
  const latest = option.endsAt ? Date.parse(option.endsAt) : Infinity;
  if (typeof option.flexTime === 'boolean') {
    const lower = calendarLocal(earliest, zone).slice(11);
    const upper = calendarLocal(latest, zone).slice(11);
    if (local.slice(11) < lower || local.slice(11) > upper) throw new Error('Choose a time inside the agreed daily window.');
  }
  // Try both sides of an offset transition. A skipped local time has no match.
  for (const delta of [-86400000, 86400000]) {
    const probe = wall + delta;
    const offset = Date.parse(calendarLocal(probe, zone) + ':00Z') - probe;
    const instant = wall - offset;
    if (instant >= earliest && instant <= latest && calendarLocal(instant, zone) === local) return new Date(instant);
  }
  throw new Error('Choose a valid local time within the agreed dates and times.');
}

function escapeText(value) {
  return String(value).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g,'').replace(/\\/g,'\\\\')
    .replace(/\r\n|\r|\n/g,'\\n').replace(/[,;]/g,'\\$&');
}

function foldLine(line) {
  let result = '', length = 0;
  for (const character of line) {
    const bytes = encoder.encode(character).length;
    if (length + bytes > 75) { result += '\r\n '; length = 1; }
    result += character;
    length += bytes;
  }
  return result;
}

const utc = date => date.toISOString().replace(/[-:]/g,'').replace(/\.\d{3}Z$/,'Z');

export function calendarFile(option, start, roomUrl, revision, now = new Date()) {
  const lines = [
    'BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Almost//Activity Planner//EN','CALSCALE:GREGORIAN',
    'BEGIN:VEVENT','UID:' + option.id + '@almost','SEQUENCE:' + revision,'DTSTAMP:' + utc(now),
    'DTSTART:' + utc(start),'SUMMARY:' + escapeText(option.title),
    'LOCATION:' + escapeText(option.where || ''),
    'DESCRIPTION:' + escapeText([option.timeMode === 'range' ? 'Personal time selected within the agreed window.' : '',
      option.when, option.cost ? 'Cost per person: ' + option.cost : '', roomUrl].filter(Boolean).join('\n')),
    'URL:' + roomUrl,'END:VEVENT','END:VCALENDAR',
  ];
  return lines.map(foldLine).join('\r\n') + '\r\n';
}

export function downloadCalendar(contents) {
  const url = URL.createObjectURL(new Blob([contents], { type:'text/calendar;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url; link.download = 'almost-activity.ics';
  document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url),60000);
}
