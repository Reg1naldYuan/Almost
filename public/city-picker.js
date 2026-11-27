const countries = new Intl.DisplayNames(['en'], {type:'region'});
const normalize = value => value.toLowerCase().normalize('NFD').replace(/\p{M}/gu,'').replace(/[.,]/g,' ').trim();
let cityIndex;

async function loadCities() {
  cityIndex ??= fetch('/cities.json').then(async response=>{
    if(!response.ok)throw new Error('City suggestions could not load.');
    const {cities}=await response.json();
    return cities.map(([name,region,country,state])=>{
      const countryName=countries.of(country);
      const label=[name,region,countryName].filter(Boolean).join(', ');
      return {label, name:normalize(name), words:normalize([label,country,state,country==='US'?'USA':''].join(' ')).split(/\s+/),
        query:[name,state,country].filter(Boolean).join(',')};
    });
  }).catch(error=>{cityIndex=null;throw error});
  return cityIndex;
}

export function activateCityPicker(input) {
  const panel=input.closest('.forecast-fields');
  const list=panel.querySelector('[role=listbox]');
  const status=panel.querySelector('[role=status]');
  let matches=[], active=-1, revision=0;
  function close() {
    revision++;
    list.hidden=true;
    status.textContent='';
    input.setAttribute('aria-expanded','false');
    input.removeAttribute('aria-activedescendant');
  }
  function choose(index) {
    const city=matches[index];
    if(!city)return;
    input.value=city.label;
    input.dataset.forecastQuery=city.query;
    close();
    input.focus();
  }
  async function search() {
    close();
    const query=normalize(input.value), parts=query.split(/\s+/);
    if(query.length<2)return;
    const request=revision;
    status.textContent='Searching cities…';
    try {
      const cities=await loadCities();
      if(request!==revision || !input.isConnected || input.disabled)return;
      const hits=cities.filter(city=>city.words[0].startsWith(parts[0]) &&
        parts.every(part=>city.words.some(word=>word.startsWith(part))));
      matches=[...hits.filter(city=>city.name===query), ...hits.filter(city=>city.name!==query)].slice(0,8);
      active=-1;
      list.replaceChildren(...matches.map((match,index)=>{
        const item=document.createElement('div');
        item.id='forecast-city-option-'+index;
        item.setAttribute('role','option');
        item.setAttribute('aria-selected','false');
        item.dataset.index=index;
        item.textContent=match.label;
        return item;
      }));
      list.hidden=!matches.length;
      input.setAttribute('aria-expanded',String(matches.length>0));
      status.textContent=matches.length?'':'No matching cities. You can still enter a city manually.';
    }catch {
      if(request===revision)status.textContent='City suggestions are unavailable. You can still enter a city manually.';
    }
  }
  input.addEventListener('input',()=>{
    delete input.dataset.forecastQuery;
    search();
  });
  input.addEventListener('focus',()=>{if(!input.dataset.forecastQuery)search()});
  input.addEventListener('blur',close);
  list.addEventListener('pointerdown',event=>event.preventDefault());
  list.addEventListener('click',event=>{
    const item=event.target.closest('[data-index]');
    if(item)choose(Number(item.dataset.index));
  });
  input.addEventListener('keydown',event=>{
    if(list.hidden)return;
    if(event.key==='Escape') {event.preventDefault();close();return}
    if(event.key==='Enter' && active>=0) {event.preventDefault();choose(active);return}
    if(event.key!=='ArrowDown' && event.key!=='ArrowUp')return;
    event.preventDefault();
    active=active<0?(event.key==='ArrowDown'?0:matches.length-1):
      (active+matches.length+(event.key==='ArrowDown'?1:-1))%matches.length;
    [...list.children].forEach((item,index)=>item.setAttribute('aria-selected',String(index===active)));
    const option=list.children[active];
    input.setAttribute('aria-activedescendant',option.id);
    option.scrollIntoView({block:'nearest'});
  });
}
