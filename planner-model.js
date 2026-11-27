export class PlannerError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function field(value, label, maximum, required = false) {
  if (value == null && !required) return '';
  if (typeof value !== 'string') throw new PlannerError(400, `Enter a valid ${label}.`);
  const text = value.trim();
  if (required && !text) throw new PlannerError(400, `Enter a ${label}.`);
  if (text.length > maximum) throw new PlannerError(400, `Keep the ${label} within ${maximum} characters.`);
  return text;
}

function schedule(input, outdoor) {
  const mode=input.timeMode;
  if(mode!==undefined && mode!=='fixed' && mode!=='range') throw new PlannerError(400,'Choose a fixed time or a flexible range.');
  function instant(value) {
    const millis=typeof value==='string' ? Date.parse(value) : NaN;
    if(!Number.isFinite(millis) || new Date(millis).toISOString()!==value) throw new PlannerError(400,'Choose a valid activity date and time.');
    return value;
  }
  if(mode===undefined) return {when:field(input.when,'time',120),startsAt:outdoor?instant(input.startsAt):''};
  const startsAt=instant(input.startsAt);
  const endsAt=mode==='range'?instant(input.endsAt):'';
  if(endsAt && endsAt<=startsAt) throw new PlannerError(400,'The latest time must be after the earliest time.');
  const timeZone=field(input.timeZone,'time zone',80,true);
  let formatter;
  try {formatter=new Intl.DateTimeFormat('en-US',{dateStyle:'medium',timeStyle:'short',timeZone});}
  catch {throw new PlannerError(400,'Choose a valid time zone.');}
  const start=new Date(startsAt);
  if(input.flexDate!==undefined || input.flexTime!==undefined) {
    const {flexDate,flexTime}=input;
    if(typeof flexDate!=='boolean' || typeof flexTime!=='boolean' || (flexDate||flexTime)!==(mode==='range'))
      throw new PlannerError(400,'Choose how the date and time can vary.');
    const end=new Date(endsAt || startsAt);
    const date=new Intl.DateTimeFormat('en-US',{timeZone,dateStyle:'medium'});
    const clock=new Intl.DateTimeFormat('en-GB',{timeZone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
    const first=clock.format(start), last=clock.format(end);
    if(flexDate === (date.format(start)===date.format(end)) || (flexTime ? last<=first : last!==first))
      throw new PlannerError(400,'Check the date range and daily times.');
    const dates=flexDate?date.formatRange(start,end):date.format(start);
    const hours=flexTime?first+'–'+last:first;
    const when=(flexDate?'Any date from ':'')+dates+' · '+hours+' ('+timeZone+')';
    return {timeMode:mode,startsAt,endsAt,timeZone,flexDate,flexTime,when};
  }
  const label=endsAt?'Flexible · '+formatter.formatRange(start,new Date(endsAt)):formatter.format(start);
  return {timeMode:mode,startsAt,endsAt,timeZone,when:label+' ('+timeZone+')'};
}

function invalidate(room) {
  room.revision++;
  room.agreements = [];
}

export function createRoom(id, key, input) {
  const title = field(input.title, 'room title', 100, true);
  const name = field(input.name, 'name', 48, true);
  const room = { id, title, revision: 1, options: [], agreements: [], members: [{ key, name, reviews: {} }] };
  if (input.firstOption === true) mutateRoom(room, key, 'options', input);
  return room;
}

export function joinRoom(room, key, input) {
  if (room.members.some(member => member.key === key)) return;
  if (room.members.length >= 40) throw new PlannerError(409, 'This room already has 40 participants.');
  const name = field(input.name, 'name', 48, true);
  room.members.push({ key, name, reviews: {} });
  invalidate(room);
}

export function requireMember(room, key) {
  const member = room.members.find(participant => participant.key === key);
  if (!member) throw new PlannerError(401, 'Join this room to view the plan.');
  return member;
}

// Compare only like-for-like quantities; free-form times and currencies remain usable.
function costValue(text) {
  if (/^free$/i.test(text.trim())) return { value: 0, unit: '' };
  const match = /^\s*(?:up to\s+)?(\p{Sc}|[a-z]{3})?\s*(\d+(?:\.\d{1,2})?)\s*(\p{Sc}|[a-z]{3})?\s*(?:per person|each|\/\s*person)?\s*$/iu.exec(text);
  return match ? { value: Number(match[2]), unit: (match[1] || match[3] || '').toUpperCase() } : null;
}

function clockValue(text) {
  const match = /^\s*(.*?)(?:\s+at\s+|\s+|^)(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*$/i.exec(text);
  if (!match || (!match[4] && !match[3])) return null;
  const minutes = Number(match[3] || 0);
  let hours = Number(match[2]);
  if (minutes > 59 || hours > (match[4] ? 12 : 23) || (match[4] && !hours)) return null;
  if (match[4]) hours = hours % 12 + (match[4].toLowerCase() === 'pm' ? 12 : 0);
  return { value: hours * 60 + minutes, unit: match[1].toLowerCase().trim() };
}

function distance(review, option) {
  const isCost = review.flexArea === 'cost';
  if ((!isCost && review.flexArea !== 'time') || !review.preferred) return null;
  const parse = isCost ? costValue : clockValue;
  const preferred = parse(review.preferred);
  if (preferred && !isCost && option.timeMode) {
    const clock = new Intl.DateTimeFormat('en-GB', {
      timeZone: option.timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    });
    const start = new Date(option.startsAt), end = new Date(option.endsAt || option.startsAt);
    const first = clockValue(clock.format(start)).value;
    const last = clockValue(clock.format(end)).value;
    const weekday = new Intl.DateTimeFormat('en-US', { timeZone: option.timeZone, weekday:'long' });
    if (preferred.unit && (weekday.format(start).toLowerCase() !== preferred.unit ||
        weekday.format(start) !== weekday.format(end) || end-start >= 86400000)) return null;
    const time = preferred.value;
    let difference = Math.max(first-time, time-last, 0);
    if(typeof option.flexTime==='boolean') return {unit:'timeminutes',value:difference};
    if (end-start >= 86400000) difference = 0;
    else if (last < first) difference = time >= first || time <= last ? 0 : Math.min(first-time,time-last);
    return {unit:'timeminutes',value:difference};
  }
  const proposed = parse(isCost ? option.cost : option.when);
  if (!preferred || !proposed || (preferred.unit && proposed.unit && preferred.unit !== proposed.unit)) return null;
  const unit = isCost ? (preferred.unit || proposed.unit) : 'minutes';
  return { unit: review.flexArea + unit, value: Math.abs(preferred.value - proposed.value) };
}

function selectOption(room) {
  if (room.members.length < 2) return null;
  let best = null;
  for (const option of room.options) {
    const reviews = room.members.map(member => member.reviews[option.id]);
    if (reviews.some(review => !review || review.choice === 'firm' || review.adjustment === 'declined')) continue;
    const flexible = reviews.filter(review => review.choice === 'flex');
    const distances = flexible.map(review => distance(review, option));
    const unit = distances[0]?.unit;
    const comparable = unit && distances.every(item => item?.unit === unit);
    const candidate = {
      optionId: option.id,
      ready: flexible.every(review => review.adjustment === 'accepted'),
      count: flexible.length,
      unit: comparable ? unit : null,
      total: comparable ? distances.reduce((sum, item) => sum + item.value, 0) : 0,
    };
    if (!best || candidate.count < best.count ||
        (candidate.count === best.count && candidate.unit && candidate.unit === best.unit && candidate.total < best.total)) {
      best = candidate;
    }
  }
  return best;
}

export function snapshot(room, key) {
  const member = requireMember(room, key);
  const selected = selectOption(room);
  return {
    id: room.id, title: room.title, revision: room.revision, memberCount: room.members.length,
    members: room.members.map(({ name }) => ({ name })),
    options: room.options,
    myReviews: member.reviews,
    reminders: member.alerts?.verified ? 'on' : member.alerts ? 'pending' : 'off',
    noMatch: fullyReviewedWithoutMatch(room, selected),
    suggestion: selected ? {
      optionId: selected.optionId,
      ready: selected.ready,
      agreements: room.agreements.length,
      myAgreement: room.agreements.includes(key),
      confirmed: selected.ready && room.agreements.length === room.members.length,
    } : null,
  };
}

function fullyReviewedWithoutMatch(room, selected) {
  return !selected && room.members.length >= 2 && room.options.length > 0 &&
    room.options.every(option => room.members.every(member => member.reviews[option.id]));
}

export function reminderRecipients(room) {
  if (!fullyReviewedWithoutMatch(room, selectOption(room))) return [];
  return room.members.filter(member => member.alerts?.verified &&
    room.options.some(option => {
      const review = member.reviews[option.id];
      return review.choice === 'firm' || review.adjustment === 'declined';
    }));
}

export function mutateRoom(room, key, action, input) {
  const member = requireMember(room, key);
  if (action === 'leave') {
    room.members = room.members.filter(entry => entry !== member);
    invalidate(room);
    return;
  }
  if (action === 'options') {
    if (room.options.length >= 50) throw new PlannerError(409, 'This room already has 50 options.');
    const outdoor = input.outdoor === true;
    const city = outdoor ? field(input.city, 'forecast city', 160, true) : '';
    const cityQuery = outdoor ? field(input.cityQuery, 'forecast lookup', 160) : '';
    room.options.push({
      id: crypto.randomUUID(), title: field(input.title, 'option title', 100, true),
      ...schedule(input,outdoor), where: field(input.where, 'place', 240),
      cost: field(input.cost, 'cost', 80), outdoor, city, ...(cityQuery ? {cityQuery} : {}),
    });
    return;
  }
  const option = room.options.find(item => item.id === input.optionId);
  if (!option) throw new PlannerError(404, 'That option is unavailable.');
  const previousSelection = selectOption(room);
  const previous = member.reviews[option.id];
  if (action === 'agree') {
    if (typeof input.agree !== 'boolean') throw new PlannerError(400, 'Choose whether to agree.');
    if (input.revision !== room.revision || previousSelection?.optionId !== option.id || !previousSelection.ready) {
      throw new PlannerError(409, 'The plan changed. Review the current suggestion before agreeing.');
    }
    room.agreements = room.agreements.filter(vote => vote !== key);
    if (input.agree) room.agreements.push(key);
    return;
  }
  if (action === 'adjust') {
    if (typeof input.allow !== 'boolean') throw new PlannerError(400, 'Choose whether to accept the adjustment.');
    if (previousSelection?.optionId !== option.id || previous?.choice !== 'flex') {
      throw new PlannerError(409, 'This adjustment is no longer awaiting your decision.');
    }
    const adjustment = input.allow ? 'accepted' : 'declined';
    if (previous.adjustment !== adjustment) {
      previous.adjustment = adjustment;
      invalidate(room);
    }
    return;
  }
  if (action !== 'review') throw new PlannerError(404, 'Unknown action.');
  const choice = input.choice;
  if (!['works', 'flex', 'firm'].includes(choice)) throw new PlannerError(400, 'Choose how this option fits.');
  const note = field(input.note, 'private note', 400);
  const flexArea = choice === 'flex' ? field(input.flexArea, 'preference type', 10) : '';
  if (flexArea && !['time', 'place', 'cost', 'activity'].includes(flexArea)) {
    throw new PlannerError(400, 'Choose a valid preference type.');
  }
  const preferred = choice === 'flex' ? field(input.preferred, 'preferred detail', 120) : '';
  const sameChoice = previous?.choice === choice && previous.flexArea === flexArea && previous.preferred === preferred;
  member.reviews[option.id] = {
    choice, note, flexArea, preferred, adjustment: sameChoice ? previous.adjustment : 'pending',
  };
  const nextSelection = selectOption(room);
  if (previousSelection?.optionId !== nextSelection?.optionId ||
      (!sameChoice && nextSelection?.optionId === option.id)) invalidate(room);
}
