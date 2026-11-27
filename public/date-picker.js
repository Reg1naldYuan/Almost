const months = new Intl.DateTimeFormat('en-US', {month:'long', year:'numeric'});
const fullDate = new Intl.DateTimeFormat('en-US', {dateStyle:'full'});
const pad = n => String(n).padStart(2,'0');
const isoDay = date => [String(date.getFullYear()).padStart(4,'0'),pad(date.getMonth()+1),pad(date.getDate())].join('-');

export function dateField(name, label, value, optional=false) {
  return '<div class="picker-group" '+(optional?'data-extra="Date" hidden':'')+'><div class="date-entry">'+
    '<label class="field"><span>'+label+'</span><input name="'+name+'" type="text" placeholder="YYYY-MM-DD" maxlength="10" autocomplete="off" pattern="[0-9]{4}-[0-9]{2}-[0-9]{2}" value="'+value+'" '+(optional?'disabled':'required')+'></label>'+
    '<button type="button" class="calendar-toggle" aria-label="Choose '+label.toLowerCase()+'" aria-expanded="false"><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v5m10-5v5M3 11h18"/></svg></button></div>'+
    '<div class="calendar" hidden></div></div>';
}
function renderCalendar(group, month) {
  const calendar=group.querySelector('.calendar');
  const selected=group.querySelector('input').value;
  const today=isoDay(new Date());
  const first=new Date(month.getFullYear(),month.getMonth(),1,12);
  const count=new Date(first.getFullYear(),first.getMonth()+1,0).getDate();
  calendar.dataset.month=isoDay(first);
  let cells='<span></span>'.repeat(first.getDay());
  for(let n=1;n<=count;n++){
    const day=new Date(first.getFullYear(),first.getMonth(),n,12), key=isoDay(day);
    cells+='<button type="button" data-date="'+key+'" aria-label="'+fullDate.format(day)+'" aria-pressed="'+(selected===key)+'"'+(key===today?' aria-current="date"':'')+'>'+n+'</button>';
  }
  calendar.innerHTML='<div class="calendar-nav"><button type="button" data-month-step="-1" aria-label="Previous month">‹</button><strong aria-live="polite">'+months.format(first)+'</strong><button type="button" data-month-step="1" aria-label="Next month">›</button></div><div class="calendar-grid">'+
    ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map(day=>'<small>'+day+'</small>').join('')+cells+'</div>';
}

function closeCalendar(group) {
  group.querySelector('.calendar').hidden=true;
  group.querySelector('.calendar-toggle').setAttribute('aria-expanded','false');
}

document.addEventListener('click',event=>{
  const group=event.target.closest('.picker-group');
  for(const open of document.querySelectorAll('.calendar:not([hidden])')) {
    if(open.parentElement!==group)closeCalendar(open.parentElement);
  }
  if(!group)return;
  const toggle=group.querySelector('.calendar-toggle'), calendar=group.querySelector('.calendar');
  const input=group.querySelector('input');
  if(event.target.closest('.calendar-toggle')){
    if(!calendar.hidden){closeCalendar(group);return}
    const selected=new Date(input.value+'T12:00');
    renderCalendar(group,Number.isFinite(selected.getTime())?selected:new Date());
    calendar.hidden=false;toggle.setAttribute('aria-expanded','true');
    (calendar.querySelector('[aria-pressed=true], [aria-current=date]') || calendar.querySelector('[data-date]')).focus();
  }else if(event.target.closest('[data-month-step]')){
    const step=event.target.closest('[data-month-step]').dataset.monthStep;
    const month=new Date(calendar.dataset.month+'T12:00');
    month.setMonth(month.getMonth()+Number(step));
    renderCalendar(group,month);
    calendar.querySelector('[data-month-step="'+step+'"]').focus();
  }else if(event.target.closest('[data-date]')){
    input.value=event.target.closest('[data-date]').dataset.date;
    input.dispatchEvent(new Event('input',{bubbles:true}));
    closeCalendar(group);toggle.focus();
  }
});
document.addEventListener('keydown',event=>{
  if(event.key!=='Escape')return;
  const calendar=event.target.closest('.picker-group')?.querySelector('.calendar:not([hidden])');
  if(calendar){event.preventDefault();closeCalendar(calendar.parentElement);calendar.parentElement.querySelector('.calendar-toggle').focus()}
});
