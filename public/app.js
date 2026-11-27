import { dateField } from './date-picker.js';
import { calendarLocal, calendarStart, calendarFile, downloadCalendar } from './calendar.js';
import { activateCityPicker } from './city-picker.js';
import { connectAgentTools } from './deepspace-agent.js';
connectAgentTools({basePath:'/_deepspace/agent', getToken:async()=>null}).catch(()=>{});

const glyphs = {
  'arrow-right':'<path d="M4 12h15m-6-6 6 6-6 6"/>',
  'arrow-left':'<path d="M20 12H5m6 6-6-6 6-6"/>', corner:'<path d="M19 4v8a3 3 0 0 1-3 3H5m5-5-5 5 5 5"/>',
  mountain:'<path d="m2 18 6-11 5 8m-4 3 7-13 7 13H2Zm5-8 2 1 1-2"/>',
  compass:'<circle cx="12" cy="12" r="9"/><path d="m16 8-2.5 5.5L8 16l2.5-5.5L16 8Z"/>',
  flag:'<path d="M5 21V4m0 1c4-4 9 4 14 0v9c-5 4-10-4-14 0"/>',
  sliders:'<path d="M3 7h7m4 0h7M3 17h11m4 0h3"/><circle cx="12" cy="7" r="2.5"/><circle cx="16" cy="17" r="2.5"/>',
  handshake:'<path d="m2 11 3-6 4 1 4-1 6 2 3 5-3 2m-14-2 2 2m0 0 6 5 2-1m-8-4 2-3 4 3 2-2m-2-7-4 4 2 2 3-2 6 6-2 2-3-2m3 2-2 2-3-2M2 11l3 2 3-6m11 0-2 2"/>',
  users:'<circle cx="9" cy="8" r="3"/><path d="M3 20v-2a6 6 0 0 1 12 0v2m0-15a3 3 0 0 1 0 6m3 3a5 5 0 0 1 3 5"/>',
  link:'<path d="m10 13 4-4m-5 7-2 2a4 4 0 0 1-6-6l5-5a4 4 0 0 1 6 0m0 10a4 4 0 0 0 6 0l4-4a4 4 0 0 0-6-6l-2 2" transform="translate(1 0) scale(.93)"/>',
  plus:'<path d="M12 5v14M5 12h14"/>',clock:'<circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/>',pin:'<path d="M19 10c0 5-7 11-7 11S5 15 5 10a7 7 0 1 1 14 0Z"/><circle cx="12" cy="10" r="2.5"/>',
  cost:'<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 10h18m-13 5h3"/>',lock:'<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 4v3"/>',check:'<path d="m4 12 5 5L20 6"/>',x:'<path d="m6 6 12 12M18 6 6 18"/>',copy:'<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h3"/>'
};
const icon = (name) => `<i data-icon="${name}" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${glyphs[name] || ''}</svg></i>`;
document.querySelectorAll('i[data-icon]').forEach(el => {el.outerHTML = icon(el.dataset.icon)});
const $ = (selector) => document.querySelector(selector);
const escapeHTML = (value) => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const elHome = $('#home'), elRoom = $('#room'), modal = $('#modal'), modalContent = $('#dialog-content');
const roomIdFromUrl = () => new URL(location.href).searchParams.get('room');
const validId = (id) => typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
const roomURL = (id) => `${location.origin}/?room=${encodeURIComponent(id)}`;
const apiURL = (id, verb='') => `/api/rooms/${encodeURIComponent(id)}${verb ? '/'+verb : ''}`;
const labels = {works:'Works for me',flex:'Flexible preference',firm:'Firm limit'};
const areas = {time:['Time','when'],cost:['Cost','cost'],place:['Place','where'],activity:['Activity','title']};
let state = null, requestSequence = 0, socket = null, retryTimer = null, pollTimer = null, retryDelay = 1200, noticeTimer;
let socketOnline = false, busy = false, currentRoomId = roomIdFromUrl();

async function api(path, data) {
  const response = await fetch(path, {method:data===undefined ? 'GET' : 'POST',credentials:'same-origin',cache:'no-store',...(data===undefined ? {} : {headers:{'Content-Type':'application/json'},body:JSON.stringify(data)})});
  let result;
  try { result = await response.json() } catch { throw new Error('The planner could not be reached. Please try again.') }
  if (!response.ok) { const error = new Error(result.error || 'Something went wrong. Please try again.'); error.status = response.status; throw error }
  return result;
}
function loadRecent() { try {const items=JSON.parse(localStorage.getItem('ba.rooms.v1') || '[]');return Array.isArray(items)?items.filter(item=>validId(item?.id) && typeof item.title==='string').slice(0,8):[]} catch {return []} }
function saveRecent(items) {try{localStorage.setItem('ba.rooms.v1',JSON.stringify(items.slice(0,8)))}catch{}}
function drawRecent() {
  const rooms=loadRecent(); $('#recent').hidden=!rooms.length;
  $('#recent-list').innerHTML=rooms.map(r=>`<a class="recent-link" href="${escapeHTML(roomURL(r.id))}">${escapeHTML(r.title)} ${icon('arrow-right')}</a>`).join('');
}
function toast(message) {const notice=$('#notice');notice.textContent=message;notice.hidden=false;clearTimeout(noticeTimer);noticeTimer=setTimeout(()=>{notice.hidden=true},5000)}
function currentInvite() {return roomURL(state?.id || currentRoomId)}
const btn = (action,label,kind='',id='',glyph='') => `<button type="button" class="btn ${kind}" data-action="${action}"${id ? ` data-id="${escapeHTML(id)}"` : ''}>${glyph ? icon(glyph) : ''}${escapeHTML(label)}</button>`;
const textBtn = (action,label) => `<button type="button" class="text-btn" data-action="${action}">${escapeHTML(label)}</button>`;
function showDialog(title, intro, body) {
  modalContent.innerHTML=`<div class="dialog-head"><h2 id="dialog-heading" class="dialog-title">${escapeHTML(title)}</h2><button type="button" class="icon-btn" aria-label="Close dialog" data-action="close">${icon('x')}</button></div>${intro?`<p class="dialog-intro">${escapeHTML(intro)}</p>`:''}${body}`;
  if(!modal.open) modal.showModal(); document.body.classList.add('no-scroll');
  requestAnimationFrame(()=>modal.querySelector('input:not([type=radio]), [type=radio]:checked, [type=radio], .share-box button, button')?.focus());
}
function closeDialog() { if(modal.open) modal.close() }
modal.addEventListener('close',()=>{document.body.classList.remove('no-scroll');modalContent.replaceChildren()});
modal.addEventListener('cancel',event=>{if(busy)event.preventDefault()});
modal.addEventListener('click',event=>{
  if(busy || event.target!==modal)return;
  const rect=modal.getBoundingClientRect(); if(event.clientX<rect.left || event.clientX>rect.right || event.clientY<rect.top || event.clientY>rect.bottom) closeDialog();
});
const field = (name,title,{placeholder='',value='',max=120,required=false}={}) => `<label class="field"><span>${escapeHTML(title)}</span><input type="text" name="${name}" maxlength="${max}" value="${escapeHTML(value)}" placeholder="${escapeHTML(placeholder)}" ${required?'required':''} autocomplete="off"></label>`;
const form = (type,fields,submit,id='') => `<form class="form-grid" data-form="${type}" data-id="${escapeHTML(id)}">${fields}<p class="feedback" role="alert" hidden></p><div class="form-actions">${textBtn('close','Cancel')}<button class="btn btn-primary" type="submit">${escapeHTML(submit)} ${icon('arrow-right')}</button></div></form>`;
function scheduleFields(hint='') {
  const zone=Intl.DateTimeFormat().resolvedOptions().timeZone;
  const initial=/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}$/.test(hint) ? hint.replace(' ','T') : '';
  function timeField(name,label,value,optional=false) {
    return '<label class="field" '+(optional?'data-extra="Time" hidden':'')+'><span>'+label+'</span><input name="'+name+'" type="text" placeholder="HH:MM" list="clock-times" maxlength="5" pattern="([01][0-9]|2[0-3]):[0-5][0-9]" value="'+value+'" '+(optional?'disabled':'required')+'></label>';
  }
  const times=Array.from({length:48},(_,i)=>'<option value="'+String(Math.floor(i/2)).padStart(2,'0')+':'+(i%2?'30':'00')+'"></option>').join('');
  return '<fieldset class="schedule"><legend>When</legend>'+
    (hint?'<small class="schedule-hint">From your draft: '+escapeHTML(hint)+'</small>':'')+
    '<div class="schedule-line"><b>Date</b><label><input type="checkbox" name="flexDate"> Flexible dates</label></div>'+
    '<div class="schedule-pair">'+dateField('startDate','Date',initial.slice(0,10))+dateField('endDate','Last date','',true)+'</div>'+
    '<div class="schedule-line"><b>Time</b><label><input type="checkbox" name="flexTime"> Flexible times</label></div>'+
    '<div class="schedule-pair">'+timeField('startTime','Time (24-hour)',initial.slice(11))+timeField('endTime','Latest time','',true)+'</div>'+
    '<datalist id="clock-times">'+times+'</datalist><small class="schedule-hint">Time zone: '+escapeHTML(zone)+'</small></fieldset>';
}
function updateSchedule(formEl) {
  const fields=formEl.elements;
  for(const dimension of ['Date','Time']){
    const flexible=fields['flex'+dimension].checked;
    const extra=formEl.querySelector('[data-extra="'+dimension+'"]');
    extra.hidden=!flexible;
    const end=fields['end'+dimension];
    end.disabled=!flexible;end.required=flexible;
    fields['start'+dimension].closest('label').querySelector('span').textContent=dimension==='Date'?(flexible?'First date':'Date'):(flexible?'Earliest time':'Time (24-hour)');
    const start=fields['start'+dimension].value;
    end.setCustomValidity(flexible && start && end.value && end.value<=start ? (dimension==='Date'?'Choose a last date after the first date.':'Choose a latest time after the earliest time.'):'');
  }
}
function localInstant(value) {
  const date=new Date(value);
  const local=new Date(date.getTime()-date.getTimezoneOffset()*60000);
  if(!Number.isFinite(date.getTime()) || local.toISOString().slice(0,16)!==value)
    throw new Error('Choose a valid date and time in the displayed time zone.');
  return date.toISOString();
}
function activityFields(draft={}) {
  return field('title','Activity',{value:draft.title,placeholder:'e.g. Picnic by the lake',max:100,required:true})+
    scheduleFields(draft.when)+
    field('where','Meeting place',{value:draft.where,placeholder:'e.g. North entrance, Century Park',max:240})+
    field('cost','Cost per person',{value:draft.cost,placeholder:'e.g. ¥50',max:80})+
    '<label class="outdoor-choice"><input type="checkbox" name="outdoor" '+(draft.outdoor?'checked':'')+'> Outdoor activity</label>'+
    '<div class="form-grid forecast-fields"><label class="field"><span>Forecast city</span>'+
    '<input name="city" type="text" value="'+escapeHTML(draft.city)+'" placeholder="Start typing a city" maxlength="160" autocomplete="off" role="combobox" aria-autocomplete="list" aria-controls="forecast-city-options" aria-expanded="false"></label>'+
    '<div id="forecast-city-options" role="listbox" aria-label="Matching cities" hidden></div><p class="field-hint" role="status"></p>'+
    '<a class="city-source" href="https://www.geonames.org/" target="_blank" rel="noopener noreferrer">City data from GeoNames</a></div>';
}
modal.addEventListener('input',event=>{
  if(['flexDate','flexTime','startDate','endDate','startTime','endTime'].includes(event.target.name))updateSchedule(event.target.form);
});
function toggleOutdoor() {
  const toggle=modal.querySelector('[name=outdoor]');
  if(!toggle)return;
  const fields=modal.querySelector('.forecast-fields');
  fields.hidden=!toggle.checked;
  fields.querySelectorAll('input').forEach(input=>{input.disabled=!toggle.checked;input.required=toggle.checked});
}
function createDialog(draft={}) {
  showDialog('Create activity',draft.title?'Review your AI draft and fill in anything missing.':'Your friends can review this idea as soon as they join.',
    form('create',activityFields(draft)+field('name','Your name',{required:true,max:48}),'Create activity'));
  toggleOutdoor();
  activateCityPicker(modal.querySelector('[name=city]'));
}
function joinDialog() {
  showDialog('Join an activity','Paste the invite link your friend shared with you.',form('join',field('invite','Invite link or room ID',{placeholder:'Paste an invite link',max:1500,required:true}),'Continue'));
}
function joinRoomDialog() {
  showDialog('Join this activity','Your friends will see your name. Your responses to options stay private.',form('join-room',field('name','Your name',{placeholder:'What your friends call you',max:48,required:true}),'Join activity'));
}
function optionDialog(draft={}, baseOption) {
  showDialog('Add an alternative','Suggest another activity, place, or time.',form('option',activityFields(draft),'Add alternative'));
  toggleOutdoor();
  activateCityPicker(modal.querySelector('[name=city]'));
  if(baseOption?.startsAt){
    const formEl=modal.querySelector('form');
    const zone=Intl.DateTimeFormat().resolvedOptions().timeZone;
    if(baseOption.timeMode==='range' && (baseOption.timeZone!==zone || baseOption.flexTime===undefined))return;
    const start=calendarLocal(baseOption.startsAt,zone);
    const end=baseOption.endsAt && calendarLocal(baseOption.endsAt,zone);
    formEl.elements.startDate.value=start.slice(0,10);
    formEl.elements.startTime.value=start.slice(11);
    if(end){
      formEl.elements.flexDate.checked=baseOption.flexDate;
      formEl.elements.flexTime.checked=baseOption.flexTime;
      formEl.elements.endDate.value=end.slice(0,10);
      formEl.elements.endTime.value=end.slice(11);
    }
    updateSchedule(formEl);
  }
}

function alternativesDialog(){
  if(!state?.noMatch)return;
  const option=state.options.at(-1);
  const inputs=field('term','What would you like to find?',{required:true,value:option.title,placeholder:'e.g. Indoor soccer fields'})+
    field('area','City or neighborhood',{required:true,max:160,value:option.city || option.where,placeholder:'e.g. Pittsburgh, PA'})+
    field('budget','Budget keywords (optional)',{max:60,placeholder:'e.g. Free admission'});
  showDialog('Find alternatives','Only the search terms you enter here are sent to the place search service.',
    form('places',inputs,'Search places')+'<div class="place-results" aria-live="polite"></div>');
}
function mapsLink(text) {
  return 'https://www.google.com/maps/search/?api=1&query='+encodeURIComponent(text);
}
async function searchPlaces(formEl,data) {
  const box=modal.querySelector('.place-results');
  const term=[data.term,data.budget].filter(Boolean).join(' ');
  box.textContent='Searching places…';
  let places;
  try { ({places}=await api(apiURL(currentRoomId,'alternatives'),{term,area:data.area})); }
  catch(error){
    box.innerHTML='<a class="text-btn" target="_blank" rel="noopener noreferrer" href="'+escapeHTML(mapsLink(term+' near '+data.area))+'">Open this search in Google Maps ↗</a>';
    throw error;
  }
  if(!places.length){box.textContent='No places found. Try another activity or a wider area.';return}
  box.innerHTML=places.map((p,i)=>'<article><h3>'+escapeHTML(p.title)+'</h3><p>'+escapeHTML(p.address || data.area)+'</p>'+
    (p.price?'<p>Listed price: '+escapeHTML(p.price)+'</p>':'')+
    '<div class="row-actions"><button type="button" class="btn btn-small" data-pick="'+i+'">Use this place</button>'+
    '<a class="text-btn" target="_blank" rel="noopener noreferrer" href="'+escapeHTML(mapsLink(p.title+' '+(p.address || data.area)))+'">View map ↗</a></div></article>').join('');
  box.onclick=event=>{
    const pick=event.target.closest('[data-pick]');
    if(!pick)return;
    if(!state?.noMatch){closeDialog();toast('The group has new options to review.');return}
    const place=places[Number(pick.dataset.pick)];
    optionDialog({title:place.title,where:place.address || data.area},state.options.at(-1));
  };
}
function calendarDialog(optionId){
  const option=state.options.find(item=>item.id===optionId);
  if(!state.suggestion?.confirmed || state.suggestion.optionId!==optionId || !option)return;
  const choose=option.timeMode==='range' || !option.startsAt;
  const zone=option.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const initial=option.startsAt?calendarLocal(option.startsAt,zone):'';
  const fields='<p class="room-copy">'+escapeHTML([option.title,option.when,option.where].filter(Boolean).join(' · '))+'</p>'+
    (choose?dateField('personalDate','Calendar date',initial.slice(0,10))+
      field('personalTime','Start time ('+zone+', 24-hour)',{required:true,value:initial.slice(11),max:5,placeholder:'HH:MM'}):'')+
    '<p class="field-hint">The calendar file includes the activity invitation link.</p>';
  showDialog('Add to calendar',choose?'Choose a start for your own calendar. The group’s agreement stays the same.':'Import the file into Apple Calendar, Google Calendar, or Outlook.',
    form('calendar',fields,'Download .ics',optionId));
  modal.querySelector('form').dataset.revision=String(state.revision);
}
async function exportAgreedOption(formEl,data){
  const fresh=await api(apiURL(currentRoomId));
  adopt(fresh);
  if(!fresh.suggestion?.confirmed || fresh.suggestion.optionId!==formEl.dataset.id || fresh.revision!==Number(formEl.dataset.revision)){
    throw new Error('The agreement changed. Close this window and review the current activity.');
  }
  const option=fresh.options.find(o=>o.id===formEl.dataset.id);
  const zone=option.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const start=calendarStart(option,data.personalDate+'T'+data.personalTime,zone);
  downloadCalendar(calendarFile(option,start,currentInvite(),fresh.revision));
  closeDialog();
}

$('#idea-form').addEventListener('submit',async event=>{
  event.preventDefault();
  const box=event.currentTarget, submit=box.querySelector('button');
  if(submit.disabled)return;
  submit.disabled=true;submit.textContent='Drafting…';feedback(box,'');
  try {
    const draft=await api('/api/activity-draft',{text:$('#idea').value});
    if(!modal.open && !currentRoomId)createDialog(draft);
  } catch(error){feedback(box,error.message+' You can still create the activity manually.')}
  finally{submit.disabled=false;submit.textContent='Draft with AI →'}
});

function remindersDialog() {
  let fields='', button='Send verification code', mode='subscribe';
  if(state.reminders==='on'){
    mode='off';button='Turn off reminders';
  }else if(state.reminders==='pending'){
    mode='confirm';button='Verify email';
    fields='<label class="field"><span>Six-digit code</span><input name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}" required></label>'+textBtn('reset-reminders','Use a different email or request a new code');
  }else{
    fields='<label class="field"><span>Your email</span><input type="email" name="email" autocomplete="email" maxlength="254" required></label>';
  }
  const info=mode==='confirm'?'Check your inbox. The code expires in ten minutes.':'Get a private reminder if everyone has replied and your activity needs an alternative. Your limits and notes stay in Almost.';
  showDialog('Email reminders',info,form('reminders','<input type="hidden" name="mode" value="'+mode+'">'+fields,button));
}
function inviteDialog() {
  showDialog('Invite friends','Anyone with this link can join the room and see the group’s options.',`<label class="field" for="invite-url"><span>Invite link</span></label><div class="share-box"><input readonly class="invite-input" id="invite-url" value="${escapeHTML(currentInvite())}">${btn('copy','Copy','btn-primary','','copy')}</div>`);
}
function peopleDialog() {
  showDialog('In this room','Everyone listed here has a say in the final plan.',`<div class="group-names">${state.members.map(person=>`<span class="chip">${escapeHTML(person.name)}</span>`).join('')}</div><div class="row-actions">${btn('invite','Invite friends','btn-small','','link')}${textBtn('leave','Leave room')}</div>`);
}
function leaveDialog() {
  const last=state.memberCount===1;
  const message=last?'You’re the last participant. Leaving will close this room and remove its options and your private responses.':'Leaving will remove your private responses and reopen agreement for the remaining group. You can join again with the invite link.';
  showDialog('Leave this room?',message,form('leave','','Leave room'));
}
function detailList(option) {
  const items=[['when','clock','When'],['where','pin','Where'],['cost','cost','Cost per person']].filter(([key])=>option[key]);
  return items.length?`<div class="details">${items.map(([key,glyph,label])=>`<span class="detail" aria-label="${label}: ${escapeHTML(option[key])}">${icon(glyph)}${escapeHTML(option[key])}</span>`).join('')}</div>`:'';
}
function reviewDialog(id) {
  const option=state?.options.find(o=>o.id===id);if(!option)return;
  const review=state.myReviews?.[id] || {}, area=review.flexArea || 'time';
  const choices=[['works','As proposed'],['flex','I could adjust'],['firm','This won’t work']].map(([key,explanation])=>`<label class="choice"><input type="radio" name="choice" value="${key}" ${review.choice===key?'checked':''} required><strong>${labels[key]}</strong><small>${explanation}</small></label>`).join('');
  const flexible=`<div class="form-grid" id="flex-fields" ${review.choice==='flex'?'':'hidden'}><label class="field"><span>Where could you adjust?</span><select name="flexArea">${Object.entries(areas).map(([k,[title]])=>`<option value="${k}" ${k===area?'selected':''}>${title}</option>`).join('')}</select></label>${field('preferred','What would you prefer?',{placeholder:'e.g. A 7 pm start',value:review.preferred || ''})}</div>`;
  showDialog('Your private response',option.title,form('review',`<fieldset class="choices"><legend>How does this option fit?</legend>${choices}</fieldset>${flexible}<label class="field"><span>Private note <small class="field-hint">(optional)</small></span><textarea name="note" maxlength="400" placeholder="A detail for your own reference">${escapeHTML(review.note)}</textarea></label><p class="lock-copy">${icon('lock')} Only you can see your response and note.</p>`,'Save response',id));
  toggleFlexFields();
}
function toggleFlexFields(){const wrapper=$('#flex-fields');if(!wrapper)return;const enabled=modal.querySelector('[name=choice]:checked')?.value==='flex';wrapper.hidden=!enabled;wrapper.querySelectorAll('input,select').forEach(el=>{el.disabled=!enabled;el.required=enabled});const input=wrapper.querySelector('[name=preferred]');const k=wrapper.querySelector('[name=flexArea]').value;input.placeholder={time:'e.g. A 7 pm start',cost:'e.g. Around $15',place:'e.g. Somewhere downtown',activity:'e.g. A shorter walk'}[k]}
modal.addEventListener('change',e=>{if(e.target.name==='outdoor')toggleOutdoor();if(['choice','flexArea'].includes(e.target.name)) toggleFlexFields()});

function adjustmentText(review,option) {
  const [name,key]=areas[review.flexArea]||areas.activity;
  if(!review.preferred)return `Would ${option.title} work for you this time?`;
  return option[key] ? `Would ${option[key]} work this time instead of your preferred ${review.preferred}?` : `You prefer ${review.preferred} for ${name.toLowerCase()}. Could you be flexible on that for ${option.title}?`;
}
function suggestionCard() {
  const s=state.suggestion, option=s && state.options.find(o=>o.id===s.optionId);
  if(!s || !option){let copy='Once everyone has reviewed an option, the group’s closest fit appears here.';
    if(state.noMatch)copy='Everyone has replied. Add an alternative time, place, or activity to find a fit.';
    else if(!state.options.length)copy='Add an option so everyone has something to consider.';
    else if(state.memberCount<2)copy='Invite a friend to review the options with you.';
    else if(state.options.every(o=>state.myReviews?.[o.id]))copy='Your responses are saved. If no option fits after everyone responds, add another idea.';
    return `<section class="panel suggestion" data-state="waiting"><h2>Common ground</h2><p class="room-copy">${escapeHTML(copy)}</p>${state.noMatch?'<div class="row-actions">'+btn('find-places','Find alternatives','btn-primary btn-small')+'</div>':''}</section>`}
  const review=state.myReviews?.[option.id]; let actions='', copy='';
  if(s.confirmed){copy='Everyone agreed to this option.';actions=btn('calendar','Add to calendar','btn-primary btn-small',option.id)+btn('withdraw','Withdraw my agreement','btn-small',option.id)}
  else if(!s.ready && review?.choice==='flex' && review.adjustment==='pending'){
    copy=adjustmentText(review,option);actions=btn('allow','I can adjust','btn-primary btn-small',option.id)+btn('decline','Keep my preference','btn-small',option.id);
  }else if(!s.ready){copy='The group is considering this option. You can keep reviewing ideas while you wait.'}
  else if(s.myAgreement){copy='You’ve agreed to this option. The plan is final when everyone agrees.';actions=btn('withdraw','Withdraw my agreement','btn-small',option.id)}
  else{copy='This option fits the group’s responses. Take a look and decide if you agree.';actions=btn('agree','Agree to this plan','btn-primary btn-small',option.id,'check')}
  return `<section class="panel suggestion ${s.confirmed?'agreed':''}" data-state="${s.confirmed?'agreed':s.ready?'ready':'suggested'}"><div class="eyebrow">${icon(s.confirmed?'check':'compass')}${s.confirmed?'Plan agreed':'Suggested plan'}</div><h2>${escapeHTML(option.title)}</h2>${detailList(option)}<p class="room-copy">${escapeHTML(copy)}</p>${actions?`<div class="row-actions">${actions}</div>`:''}${s.ready?`<p class="status-row"><span>${icon('users')}${s.agreements} of ${state.memberCount} agreed</span></p>`:''}</section>`;
}
const weatherMemory=new Map();
function forecastBadge(option){
  return '<div class="weather-chip" data-forecast="'+escapeHTML(option.id)+'"><span>Outdoor · '+escapeHTML(option.city)+(option.timeMode==='range'?' · Forecast for earliest time':'')+'</span><span class="forecast-value" role="status"></span></div>';
}
function forecastLabel(value){
  if(value.status==='outside')return 'Forecast available within five days of the activity, before it starts.';
  const symbols={'01':'☀','02':'🌤','03':'☁','04':'☁','09':'🌧','10':'🌦','11':'⛈','13':'❄','50':'🌫'};
  const time=new Date(value.at).toLocaleString('en-US',{month:'short',day:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'});
  return (symbols[value.icon.slice(0,2)] || '🌡')+' '+value.description+', '+value.temp+' °C · '+time;
}
function paintForecasts(){
  for(const badge of elRoom.querySelectorAll('[data-forecast]')){
    const id=badge.dataset.forecast;
    const label=badge.querySelector('.forecast-value');
    let entry=weatherMemory.get(id);
    if(!entry || entry.expires<Date.now()){
      const option=state?.options.find(o=>o.id===id);
      if(!option)continue;
      const time=Date.parse(option.startsAt);
      entry={text:'Checking forecast…',expires:Date.now()+3600000};weatherMemory.set(id,entry);
      if(time<Date.now() || time>Date.now()+5*86400000)entry.text=forecastLabel({status:'outside'});
      else api(apiURL(currentRoomId,'weather'),{optionId:id}).then(value=>{entry.text=forecastLabel(value)})
        .catch(error=>{entry.text=error.message;entry.retry=true;entry.expires=Date.now()+300000}).finally(paintForecasts);
    }
    label.textContent=entry.text;
    if(entry.retry)label.insertAdjacentHTML('beforeend',btn('retry-weather','Retry forecast','btn-small',id));
  }
}
function optionCard(option) {
  const review=state.myReviews?.[option.id];
  const response=review ? (review.choice==='flex' && review.adjustment==='accepted' ? 'Flexible · adjustment accepted' : review.choice==='flex' && review.adjustment==='declined' ? 'Flexible · preference kept' : labels[review.choice]) : 'No response yet';
  return `<article class="option-card"><h3>${escapeHTML(option.title)}</h3>${detailList(option)}${option.outdoor?forecastBadge(option):''}<div class="option-actions"><span class="choice-label">${icon('lock')}${escapeHTML(response)}</span><button type="button" class="btn btn-small" data-action="review" data-id="${escapeHTML(option.id)}" aria-label="${review?'Edit response to':'Review'} ${escapeHTML(option.title)}">${review?'Edit response':'Review option'}</button></div></article>`;
}
function renderRoom() {
  if(!state)return;
  const focused=document.activeElement, previous=elRoom.contains(focused)?{action:focused.dataset.action,id:focused.dataset.id}:null;
  elRoom.innerHTML=`<a class="back" href="/">${icon('arrow-left')} All activities</a><div class="room-top"><div><h1>${escapeHTML(state.title)}</h1><div class="room-meta"><span>${icon('users')}${state.memberCount} ${state.memberCount===1?'participant':'participants'}</span><span><b class="connection-dot" id="sync-dot"></b><span id="sync-status"></span></span></div></div>${btn('invite','Invite friends','btn-primary','','link')}</div><div class="room-layout"><div class="stack"><section class="panel"><div class="panel-header"><h2>Activity options</h2>${btn('option','Add alternative','btn-small','','plus')}</div><p class="room-copy">Review each option privately so the group can find a fit.</p>${state.options.length?`<div class="option-list">${state.options.map(optionCard).join('')}</div>`:'<div class="empty"><h3>No options yet</h3><p class="room-copy">Add the first activity, time, or place you’d like to consider.</p></div>'}</section></div><div class="stack sidebar">${suggestionCard()}<section class="panel reminder-panel"><h2>Email reminders</h2><p class="room-copy">Get a private heads-up when another option would help.</p>${btn('reminders',state.reminders==='on'?'Manage reminders':state.reminders==='pending'?'Verify email':'Set up reminders','btn-small')}</section><section class="panel people-panel"><h2>In this room</h2><div class="group-names" style="margin-top:12px">${state.members.map(person=>`<span class="chip">${escapeHTML(person.name)}</span>`).join('')}</div></section></div></div>`;
  const people=elRoom.querySelector('.room-meta>span');
  const memberButton=document.createElement('button');memberButton.type='button';memberButton.className='member-link';memberButton.dataset.action='people';memberButton.innerHTML=people.innerHTML;people.replaceWith(memberButton);
  updateConnection();paintForecasts();
  if(previous?.action && !modal.open){[...elRoom.querySelectorAll('[data-action]')].find(el=>el.dataset.action===previous.action && el.dataset.id===previous.id)?.focus({preventScroll:true})}
}
function updateConnection(){const label=$('#sync-status');if(label){label.textContent=socketOnline?'Live updates':'Checking for updates';$('#sync-dot').classList.toggle('online',socketOnline)}}
function adopt(snapshot,force=false) {
  if(!snapshot || snapshot.id!==currentRoomId)return;
  if(!force && state && JSON.stringify(state)===JSON.stringify(snapshot))return;
  const remember=(!state || state.title!==snapshot.title);state=snapshot;
  if(remember){saveRecent([{id:state.id,title:state.title},...loadRecent().filter(x=>x.id!==state.id)]);document.title=`${state.title} — Almost`}
  renderRoom();
}
async function refresh() {
  if(!currentRoomId || busy)return;
  const seq=++requestSequence;
  try {const snapshot=await api(apiURL(currentRoomId));if(seq===requestSequence && !busy){adopt(snapshot); if(!socket && !retryTimer)connect()}}
  catch(error){if(seq!==requestSequence || busy)return;if(error.status===401 || error.status===403){disconnect();state=null;showJoinGate()}else if(!state){showRoomProblem(error.message)} }
}
function disconnect() {
  clearTimeout(retryTimer);clearInterval(pollTimer);retryTimer=null;pollTimer=null;
  if(socket){const old=socket;socket=null;old.onclose=null;old.close()}socketOnline=false;updateConnection();
}
function connect() {
  if(!state || socket)return;
  if(!pollTimer)pollTimer=setInterval(()=>{if(!document.hidden){refresh();paintForecasts()}},15000);
  const url=new URL(apiURL(currentRoomId,'live'),location.origin);url.protocol=location.protocol==='https:'?'wss:':'ws:';
  let ws;try{ws=new WebSocket(url)}catch{updateConnection();return}socket=ws;
  ws.onopen=()=>{if(socket!==ws)return;socketOnline=true;retryDelay=1200;updateConnection();refresh()};
  ws.onmessage=()=>{if(socket===ws)refresh()};ws.onerror=()=>ws.close();
  ws.onclose=()=>{if(socket!==ws)return;socket=null;socketOnline=false;updateConnection();retryTimer=setTimeout(()=>{retryTimer=null;connect()},retryDelay);retryDelay=Math.min(retryDelay*2,20000)};
}
function showJoinGate(){setRoomSurface();elRoom.innerHTML=`<div class="room-wait"><div class="eyebrow">Group invitation</div><h1>You’re invited.</h1><p class="room-copy">Join this room to compare ideas and privately share what works for you.</p>${btn('join-room','Join this activity','btn-primary')}</div>`;if(!modal.open)joinRoomDialog()}
function showRoomProblem(message){setRoomSurface();elRoom.innerHTML=`<div class="room-wait"><h1>Couldn’t open this plan</h1><p class="room-copy" role="alert">${escapeHTML(message)}</p><div class="row-actions">${btn('retry','Try again','btn-primary')}<a href="/" class="text-btn">Back home</a></div></div>`}
function setRoomSurface(){elHome.hidden=true;elRoom.hidden=false;$('.nav-how').hidden=true}
async function openRoom(){setRoomSurface();if(!validId(currentRoomId)){showRoomProblem('Check that you have the full invite link from your friend.');return}elRoom.innerHTML='<p class="room-copy" role="status">Opening your plan…</p>';await refresh()}
function startRoom(snapshot){disconnect();currentRoomId=snapshot.id;history.pushState({},'',roomURL(snapshot.id));setRoomSurface();adopt(snapshot,true);connect();window.scrollTo(0,0)}
function parseInvite(raw){const text=raw.trim();if(validId(text))return text.toLowerCase();try{const url=new URL(text,location.origin);const id=url.searchParams.get('room');if(url.origin===location.origin && validId(id))return id.toLowerCase()}catch{}throw new Error('Use a complete Almost invite link or room ID.')}
function feedback(formEl,message){const el=formEl.querySelector('.feedback');el.textContent=message;el.hidden=!message}
document.addEventListener('invalid',event=>{
  const input=event.target, formEl=input.form;
  if(!formEl?.querySelector('.feedback'))return;
  event.preventDefault();
  if(input!==formEl.querySelector(':invalid'))return;
  let message='Please check this field.';
  if(input.validity.customError)message=input.validationMessage;
  else if(input.validity.valueMissing)message='Please complete this field.';
  else if(input.type==='email')message='Enter a valid email address.';
  else if(input.name?.endsWith('Date'))message='Enter a date as YYYY-MM-DD.';
  else if(input.name?.endsWith('Time'))message='Enter a time as HH:MM using the 24-hour clock.';
  feedback(formEl,message);input.focus();
},true);
document.addEventListener('submit',async event=>{
  const formEl=event.target.closest('form[data-form]');if(!formEl)return;event.preventDefault();if(busy)return;
  feedback(formEl,'');const type=formEl.dataset.form,data=Object.fromEntries(new FormData(formEl));for(const k of Object.keys(data))data[k]=data[k].trim();
  if(type==='join'){try{const id=parseInvite(data.invite);location.assign(roomURL(id))}catch(error){feedback(formEl,error.message)}return}
  const requiredField=[...formEl.elements].find(el=>el.required && el.type!=='radio' && !el.disabled && !String(el.value).trim());
  if(requiredField){feedback(formEl,'Please fill in the required fields.');requiredField.focus();return}
  busy=true;requestSequence++;const submit=formEl.querySelector('[type=submit]');submit.disabled=true;formEl.setAttribute('aria-busy','true');
  try {
    let path;
    if(type==='places'){await searchPlaces(formEl,data);return}
    if(type==='calendar'){await exportAgreedOption(formEl,data);return}
    if(type==='create' || type==='option'){
      data.outdoor=data.outdoor==='on';
      if(data.outdoor && formEl.elements.city.dataset.forecastQuery)data.cityQuery=formEl.elements.city.dataset.forecastQuery;
      data.flexDate=data.flexDate==='on';data.flexTime=data.flexTime==='on';
      data.timeMode=data.flexDate || data.flexTime?'range':'fixed';
      data.startsAt=localInstant(data.startDate+'T'+data.startTime);
      if(data.timeMode==='range')data.endsAt=localInstant((data.flexDate?data.endDate:data.startDate)+'T'+(data.flexTime?data.endTime:data.startTime));
      data.timeZone=Intl.DateTimeFormat().resolvedOptions().timeZone;
      for(const fieldName of ['startDate','endDate','startTime','endTime'])delete data[fieldName];
    }
    if(type==='create'){path='/api/rooms';data.firstOption=true}
    if(type==='reminders')path=apiURL(currentRoomId,'reminders');
    if(type==='join-room')path=apiURL(currentRoomId,'join');
    if(type==='option')path=apiURL(currentRoomId,'options');
    if(type==='leave')path=apiURL(currentRoomId,'leave');
    if(type==='review'){path=apiURL(currentRoomId,'review');data.optionId=formEl.dataset.id}
    const snapshot=await api(path,data);if(type!=='reminders' || snapshot.reminders!=='pending')closeDialog();
    if(type==='leave'){disconnect();saveRecent(loadRecent().filter(item=>item.id!==currentRoomId));state=null;location.assign('/');return}
    if(type==='create' || type==='join-room'){startRoom(snapshot);toast(type==='create'?'Activity created.':'You joined the activity.')}
    else if(type==='reminders'){adopt(snapshot);if(snapshot.reminders==='pending')queueMicrotask(remindersDialog);else toast('Reminder settings saved.')}
    else{adopt(snapshot);toast(type==='review'?'Private response saved.':'Option added.')}
  }catch(error){feedback(formEl,error.message)}finally{busy=false;submit.disabled=false;formEl.removeAttribute('aria-busy');if(state)refresh()}
});
async function changeSuggestion(button,action){
  if(busy || !state)return;busy=true;button.disabled=true;requestSequence++;
  try{const id=button.dataset.id;const adjust=action==='allow'||action==='decline';const data=adjust?{optionId:id,allow:action==='allow'}:{optionId:id,revision:state.revision,agree:action==='agree'};
    const snapshot=await api(apiURL(currentRoomId,adjust?'adjust':'agree'),data);adopt(snapshot);toast({allow:'Adjustment accepted for this option.',decline:'Your preference is saved.',agree:'Agreement recorded.',withdraw:'Your agreement was withdrawn.'}[action]);
  }catch(error){toast(error.message)}finally{button.disabled=false;busy=false;refresh()}
}
document.addEventListener('click',async event=>{
  const button=event.target.closest('[data-action]');if(!button || button.disabled || busy)return;
  const action=button.dataset.action;
  if(action==='create')createDialog();else if(action==='join')joinDialog();else if(action==='join-room')joinRoomDialog();else if(action==='close')closeDialog();
  else if(action==='option')optionDialog();else if(action==='review')reviewDialog(button.dataset.id);else if(action==='invite')inviteDialog();
  else if(action==='reminders')remindersDialog();
  else if(action==='find-places')alternativesDialog();
  else if(action==='calendar')calendarDialog(button.dataset.id);
  else if(action==='retry-weather'){weatherMemory.delete(button.dataset.id);paintForecasts()}
  else if(action==='reset-reminders'){
    button.disabled=true;
    try{adopt(await api(apiURL(currentRoomId,'reminders'),{mode:'off'}));remindersDialog()}
    catch(error){toast(error.message)}finally{button.disabled=false}
  }
  else if(action==='people')peopleDialog();else if(action==='leave')leaveDialog();
  else if(action==='copy'){const input=$('#invite-url');try{await navigator.clipboard.writeText(input.value);button.textContent='Copied';toast('Invite link copied.')}catch{input.select();toast('Select and copy the invite link.')}}
  else if(action==='retry')openRoom();else if(['agree','withdraw','allow','decline'].includes(action))changeSuggestion(button,action);
});
window.addEventListener('popstate',()=>location.reload());window.addEventListener('pagehide',disconnect);
window.addEventListener('pageshow',e=>{if(e.persisted && state){connect();refresh()}});
document.addEventListener('visibilitychange',()=>{if(!document.hidden && state)refresh()});
if(currentRoomId)openRoom();else drawRecent();
