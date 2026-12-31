function discountAdmin(reduce){
  'use strict';
  const form=document.getElementById('da-editor');
  if(!form||!window.deskFilters)return;
  const field=name=>form.elements.namedItem(name);
  const el=key=>document.getElementById('df-'+key);
  const dialog=el('picker'),input=el('product'),results=el('products');
  const list=document.getElementById('da-items'),error=document.getElementById('da-error');
  const items=field('items'),selected=new Map(JSON.parse(items.dataset.choices).map(p=>[p.id,p]));
  const currency=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:0,roundingMode:'ceil'});
  const rub=cents=>currency.format(cents/100)+' ₽';
  function node(tag,cls,text){
    const n=document.createElement(tag);
    if(cls)n.className=cls;
    if(text!=null)n.textContent=text;
    return n;
  }
  function button(label,action,cls='df-link'){
    const b=node('button',cls,label);
    b.type='button';
    b.addEventListener('click',action);
    return b;
  }
  async function request(url,opts){
    const res=await fetch(form.getAttribute('action')+url,opts);
    if(!res.ok)throw Error();
    return res.json();
  }
  function summary(){
    el('picker-count').textContent='Выбрано · '+selected.size;
    document.getElementById('da-count').textContent='Товары · '+selected.size;
  }
  function row(p,inside){
    const line=node('div','da-product');
    if(p.image){
      const img=node('img');
      Object.assign(img,{loading:'lazy',width:56,height:56,alt:'',src:p.image});
      line.append(img);
    }
    const info=node('div','da-info');
    const name=p.missing?'Фасовка недоступна':p.name?.toLowerCase().startsWith(p.brand?.toLowerCase())?p.name:[p.brand,p.name].filter(Boolean).join(' ');
    info.append(node('strong','',name),node('small','',[p.pack,'Арт. '+p.sku].filter(Boolean).join(' · ')));
    if(!p.missing){
      const price=node('div','da-price'),cents=Math.round(p.price*100),percent=field('percent').valueAsNumber;
      if(Number.isInteger(percent)&&percent>0&&percent<100){
        price.append(node('s','',rub(cents)),node('b','',rub(reduce(cents,percent))));
      }else price.textContent=rub(cents);
      info.append(price);
    }
    const toggle=button('',()=>{
      if(selected.get(p.id)?.stamp===p.stamp)selected.delete(p.id);
      else selected.set(p.id,p);
      if(inside){refresh();summary()}
      else render();
      error.hidden=true;
    },'quiet df-add');
    function refresh(){
      const picked=selected.get(p.id)?.stamp===p.stamp;
      toggle.textContent=picked?'Убрать':'+ Добавить';
      toggle.setAttribute('aria-label',toggle.textContent+' · '+p.sku+' · '+(p.pack||''));
      if(inside)toggle.setAttribute('aria-pressed',String(picked));
    }
    refresh();
    line.append(info,toggle);
    return line;
  }
  let limit=12;
  function render(){
    summary();
    const products=[...selected.values()];
    list.replaceChildren(...products.slice(0,limit).map(p=>row(p,false)));
    if(selected.size>limit)list.append(button('Показать ещё · '+(selected.size-limit),()=>{limit+=25;render()},'quiet'));
    if(selected.size>1)list.append(button('Убрать все товары',()=>{
      selected.clear();
      render();
      list.append(button('Вернуть товары · '+products.length,()=>{
        for(const p of products)selected.set(p.id,p);
        render();
      },'quiet'));
    },'quiet'));
  }
  const picker=window.deskFilters({el,node,button,request,change:search,orderWarehouse:node('select'),stores:[]});
  let timer,pending;
  function abort(){
    clearTimeout(timer);
    pending?.abort();
  }
  function search(delay=0){
    abort();
    picker.sync();
    const params=picker.params(),{signal}=pending=new AbortController();
    const load=p=>request('/products?'+p,{signal});
    const status=node('p','df-found','Ищем товары…');
    status.setAttribute('role','status');
    results.replaceChildren(status);
    const failed=()=>{if(!signal.aborted)status.textContent='Не удалось загрузить товары. Повторите поиск.'};
    timer=setTimeout(async()=>{
      try{
        const data=await load(params);
        if(signal.aborted)return;
        status.textContent=data.total?'Найдено · '+data.total:'Товары не найдены';
        const hints=node('div','df-hints');
        for(const s of data.suggestions||[]){
          if(s.filter||s.type==='fix')hints.append(button(s.label,()=>picker.choose(s),'df-hint'));
          else if(s.type==='smart')hints.append(node('span','',s.label));
        }
        if(data.total>1){
          const add=button('Выбрать все найденные',async()=>{
            add.disabled=true;
            try{
              const all=new URLSearchParams(params);
              all.set('all','1');
              const found=data.next==null?data:await load(all);
              if(signal.aborted)return;
              if(found.total!==data.total||found.items.length!==data.total){
                status.textContent='Список изменился. Повторите поиск.';
                return;
              }
              for(const p of found.items)selected.set(p.id,p);
              summary();
              search();
            }catch{failed();add.disabled=false}
          });
          status.append(add);
        }
        results.append(hints);
        const more=button('Показать ещё',async()=>{
          more.disabled=true;
          try{
            const next=new URLSearchParams(params);
            next.set('offset',more.dataset.offset);
            const page=await load(next);
            if(!signal.aborted)append(page);
          }catch{failed()}finally{more.disabled=false}
        });
        function append(page){
          more.before(...page.items.map(p=>row(p,true)));
          more.dataset.offset=page.next;
          more.hidden=page.next==null;
        }
        results.append(more);
        append(data);
        results.scrollTop=0;
      }catch{failed()}
    },typeof delay==='number'?delay:0);
  }
  function fit(){
    if(!dialog.open)return;
    const viewport=window.visualViewport;
    const h=viewport?.scale===1&&viewport.height<innerHeight?viewport.height+'px':'';
    for(const d of [dialog,el('filters')])d.style.setProperty('--picker-height',h);
  }
  window.visualViewport?.addEventListener('resize',fit);
  el('picker-done').textContent='Готово';
  el('picker-open').addEventListener('click',()=>{dialog.showModal();fit();search()});
  for(const key of ['picker-close','picker-done'])el(key).addEventListener('click',()=>dialog.close());
  dialog.addEventListener('close',()=>{abort();render()});
  input.addEventListener('input',()=>search(170));
  input.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();input.blur()}});
  field('percent').addEventListener('input',render);
  form.addEventListener('submit',e=>{
    const has=keys=>keys.some(k=>field(k).checked);
    const message=!has(['owner','breeder'])||!has(['shop','desk'])?'Укажите, кому и где доступна скидка.':
      field('end').value<=field('start').value?'Окончание должно быть позже начала.':
      !selected.size?'Выберите хотя бы один товар.':
      [...selected.values()].some(p=>p.missing)?'Уберите недоступные фасовки.':'';
    error.hidden=!message;
    error.textContent=message;
    if(message){e.preventDefault();error.focus();return}
    items.value=JSON.stringify([...selected.values()].map(p=>[p.id,p.stamp]));
  });
  render();
  form.querySelector('[value=save]').disabled=false;
}
