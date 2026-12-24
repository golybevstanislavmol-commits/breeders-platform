(() => {
  const form=document.querySelector('.dq-form');
  if(!form)return;
  const get=selector=>form.querySelector(selector);
  const fields=form.elements;
  const panel=get('.dq-panel');
  const dialog=document.createElement('dialog');
  if(!dialog.showModal)return;
  const opener=get('.dq-open'),apply=get('.dq-apply'),fallback=get('.dq-fallback');
  dialog.className='dq-dialog';
  dialog.setAttribute('aria-labelledby','dq-title');
  dialog.append(panel);
  fallback.replaceWith(dialog);
  opener.hidden=false;
  const path=form.getAttribute('action');
  const ranges=[['from','to'],['start','end'],['min','max']];
  const params=()=>{
    const p=new URLSearchParams();
    for(const [k,v] of new FormData(form)){
      if(!v || k==='view'&&v==='open'|| k==='sort'&&v===fields.sort.dataset.default)continue;
      p.append(k,v);
    }
    return p;
  };
  function valid(){
    for(const [start,end] of ranges){
      const a=fields.namedItem(start),b=fields.namedItem(end);
      b.setCustomValidity(a.valueAsNumber>b.valueAsNumber?'Верхняя граница меньше нижней.':'');
    }
    return form.checkValidity();
  }
  function submit(e){
    e?.preventDefault();
    if(!valid()){form.reportValidity();return}
    const p=params().toString();
    location.assign(path+(p?'?'+p:''));
  }
  form.addEventListener('submit',submit);
  fields.sort.onchange=()=>submit();

  let request,timer;
  const stop=()=>{clearTimeout(timer);request?.abort()};
  const label=n=>n+' заказ'+(n%100>=11&&n%100<=14?'ов':n%10===1?'':n%10>=2&&n%10<=4?'а':'ов');
  function count(){
    stop();
    for(const section of panel.querySelectorAll('details')){
      const counter=section.querySelector('summary b');
      if(counter)counter.textContent=section.querySelectorAll(':checked').length||'';
    }
    const ok=valid();
    apply.textContent=ok?'Показать заказы':'Проверьте диапазон';
    if(!ok)return;
    const controller=request=new AbortController();
    timer=setTimeout(async()=>{
      try{
        const r=await fetch(path+'/filter-counts?'+params(),{signal:controller.signal,cache:'no-store'});
        if(!r.ok||r.redirected)return;
        const data=await r.json();
        if(controller.signal.aborted||!Number.isInteger(data.total))return;
        apply.textContent='Показать '+label(data.total);
        for(const input of panel.querySelectorAll('.dq-choice input')){
          const badge=input.parentNode.querySelector('small');
          if(badge)badge.textContent=data.facets[input.name]?.[input.value]||0;
        }
      }catch{ /* Без подсказки кнопка по-прежнему открывает выдачу. */ }
    },220);
  }
  function clearSearch(){
    for(const input of panel.querySelectorAll('.dq-lookup')){
      input.value='';
      for(const row of input.parentNode.querySelectorAll('.dq-choice'))row.hidden=false;
    }
  }
  const closed=[get('[value="delivered"][name="stage"]'),get('[value="cancelled"][name="stage"]')];
  panel.addEventListener('input',e=>{
    const field=e.target;
    if(field.matches('.dq-lookup')){
      const q=field.value.trim().toLowerCase();
      for(const row of field.parentNode.querySelectorAll('.dq-choice'))
        row.hidden=!row.querySelector('span').textContent.toLowerCase().includes(q);
      return;
    }
    if(field.name==='day'){fields.from.value='';fields.to.value=''}
    if(field.name==='from'||field.name==='to')fields.day.value='';
    if(closed.includes(field)&&field.checked&&fields.view.value==='open')fields.view.value='all';
    if(field.name==='view'&&field.value==='open')for(const el of closed)el.checked=false;
    count();
  });
  panel.addEventListener('keydown',e=>{
    if(e.key==='Enter'&&e.target.matches('.dq-lookup'))e.preventDefault();
  });
  opener.onclick=()=>{
    dialog.showModal();
    get('.dq-scroll').scrollTop=0;
    count();
  };
  get('.dq-close').onclick=()=>dialog.close();
  dialog.onclick=e=>{if(e.target===dialog)dialog.close()};
  dialog.onclose=()=>{
    stop();
    const text=fields.q.value;
    form.reset();
    fields.q.value=text;
    clearSearch();
    valid();
  };
  get('.dq-reset').onclick=()=>{
    for(const el of panel.querySelectorAll('input')){
      if(el.type==='checkbox')el.checked=false;
      else if(el.type==='radio')el.checked=!el.value;
      else el.value='';
    }
    fields.view.value='open';
    clearSearch();
    count();
  };
})();
