'use strict';

// planRows is the same pack/lot calculator used by deskData.validate.
// This controller never reserves stock. The order is checked on save.
window.deskLots=function({cart,dialog,form,node,button,stockSeries,totals,sizePicker,stores,updateStock}){
  const priceEdit=form.hasAttribute?.('data-price-edit')===true;
  const el=name=>dialog.querySelector('#df-lot-'+name);
  const stock=new Map(),rendered=new WeakMap();
  const count=rows=>rows.reduce((n,row)=>n+row.packs,0);
  const refresh=()=>{invalidate();totals()};
  let context,warehouse,loading,timer,notice;

  // A 409 contains the rejected lot allocation. Leave the cart editable and
  // direct the manager back to the affected row, with a fresh stock snapshot.
  function reject(data){
    notice=data;
    invalidate();
    const banner=form.querySelector('#df-series-notice');
    banner.hidden=false;
    banner.querySelector('div').textContent=data.message;
    banner.querySelector('small').textContent='Проверьте серии на выбранном складе.';
    banner.querySelector('#df-lot-replace').onclick=()=>open(data.productId);
    const retry=banner.querySelector('#df-lot-refresh');
    retry.hidden=false;
    retry.onclick=refresh;
  }

  function invalidate(){
    clearTimeout(timer);
    loading?.abort();
    loading=null;
    stock.clear();
  }

  function load(store,date){
    const key=store+'/'+date;
    if(context!==key){
      invalidate();
      context=key;
      warehouse=stores.find(([id])=>id===store)?.[1]||store;
    }
    if(!store||loading)return;
    const products=[...cart.values()].map(l=>l.p).filter(p=>p&&!stock.has(p.id));
    if(!products.length)return;
    loading=new AbortController();
    const {signal}=loading;
    timer=setTimeout(async()=>{
      for(let i=0;i<products.length;i+=25){
        const batch=products.slice(i,i+25);
        let data;
        try{data=await stockSeries(batch.map(p=>p.id).join(','),store,date,signal)}
        catch{/* An unavailable snapshot is not a confirmed zero. */}
        if(signal.aborted||!form.isConnected)return;
        for(const p of batch){
          const item=data?.items?.find(row=>row.id===p.id&&(row.sku||'')===(p.sku||''));
          stock.set(p.id,item||{unknown:true,stockUnknown:true});
          if(item)updateStock?.(item);
        }
      }
      loading=null;
      totals();
    },120);
  }

  function warning({line,item,manual,options,limit}){
    if(!item)return warehouse?'Проверяем остатки…':'Выберите склад заказа.';
    if(item.stockUnknown)return priceEdit&&!manual?'Цену можно сохранить. Перед сборкой проверьте остатки.':'Нет свежих данных по складу. Обновите остатки.';
    if(!manual)return '';
    if(item.stale||item.unknown||item.disabled||item.stockOnly)
      return 'Не удалось проверить выбранные серии. Обновите остатки или вернитесь к автоподбору.';
    if(count(manual)>line.qty)return 'Выбрано больше упаковок, чем в заказе. Измените распределение.';
    if(count(manual)>limit||manual.some(s=>s.packs>(options.find(o=>o.key===s.key)?.packs||0)))
      return 'Остатки изменились. Проверьте выбранные серии на эту дату.';
    return '';
  }

  function apply(line,choice){
    line.seriesChoice=choice;
    if(notice?.productId===line.p.id)notice=null;
    totals();
  }
  function display(box,entry){
    const {line,item,manual,choice}=entry;
    const issue=warning(entry);
    const due=manual?line.qty-count(choice):entry.shortage;
    const state=JSON.stringify([context,line.qty,manual,choice,due,issue,item?.stockOnly,item?.unknown,item?.stale,item?.noneAvailable]);
    if(rendered.get(box)===state)return issue;
    rendered.set(box,state);
    box.replaceChildren();
    if(item&&!item.stockUnknown&&(!item.stockOnly||manual)){
      const head=node('div','df-row');
      head.append(node('b','',manual?'Серии · Вручную':'Серии · Автоматически'));
      if(!item.unknown&&!item.stale&&!item.disabled&&!item.stockOnly&&!item.noneAvailable){
        const edit=button('Изменить',()=>open(line.p.id),'df-link df-lot-edit');
        edit.setAttribute('aria-controls',dialog.id);
        edit.setAttribute('aria-haspopup','dialog');
        edit.disabled=!Number.isInteger(line.qty)||line.qty<1;
        head.append(edit);
      }
      box.append(head);
      for(const lot of choice)box.append(node('div','',lot.label+' · '+lot.packs+' шт.'));
      if(item.noneAvailable)box.append(node('small','','На выбранную дату нет доступных серий.'));
    }
    if(!issue&&due>0){
      box.append(node('b','df-lot-supply','Под обеспечение · '+due+' шт.'));
      if(manual){
        const remainder=node('input');
        remainder.type='hidden';
        remainder.name='remainder_'+line.p.id;
        remainder.value=String(due);
        box.append(remainder);
      }
    }
    if(issue)box.append(node('small','df-warning',issue));
    else if(item.stale||item.unknown)
      box.append(node('small','df-warning','Серии временно недоступны. Используем общий остаток склада.'));
    if(issue&&manual)box.append(button('Вернуться к автоподбору',()=>apply(line,null)));
    if(item&&(issue||item.stale||item.unknown))box.append(button('Обновить остатки',refresh));
    return issue;
  }

  function sync(store,date){
    load(store,date);
    const entries=planRows(cart,stock);
    let error='';
    const banner=form.querySelector('#df-series-notice');
    const rejected=entries.get(notice?.productId);
    if(!rejected)notice=null;
    banner.hidden=!notice;
    if(notice){
      const ready=rejected.item&&!rejected.item.unknown&&!rejected.item.stale&&!rejected.item.stockOnly;
      banner.querySelector('b').textContent='Проверьте выбранные серии';
      banner.querySelector('#df-lot-replace').disabled=!ready;
    }
    for(const [id,line] of cart){
      if(!line.p)continue;
      const box=document.getElementById('df-lot-'+id);
      if(!box)continue;
      const entry=entries.get(id);
      if(box.dataset){
        box.dataset.sku=line.p.sku||'';
        box.dataset.manual=(line.p.manualPrice||line.customPrice!=null)?'1':'0';
        box.dataset.supply=String(entry?.manual?Math.max(0,line.qty-count(entry.choice)):entry?.shortage||0);
        box.dataset.checked=entry?.item?.stockUnknown?'unknown':stock.has(id)?'1':'0';
      }
      box.hidden=!entry||!!(entry.item?.stockOnly&&!entry.manual&&!entry.shortage&&!entry.item.unknown&&!entry.item.stale);
      const warning=!box.hidden&&display(box,entry);
      if(entry?.item?.stockUnknown){
        if(!priceEdit||entry.manual)error='Обновите остатки в разделе «Товары».';
      }else if(warning)error='Проверьте выбранные серии в разделе «Товары».';
      if(warehouse&&!stock.has(id))error='Проверяем остатки…';
    }
    return error;
  }

  function open(id){
    const entry=planRows(cart,stock).get(id);
    if(!entry?.item)return;
    const {line,manual,choice,options,limit}=entry;
    const openedContext=context,qty=line.qty;
    const auto=manual?planRows(cart,stock,line).get(id):entry;
    el('product').textContent=[line.p.name,line.p.pack,line.p.sku].filter(Boolean).join(' · ');
    el('context').textContent=warehouse+' · Необходимо '+qty+' шт.';
    el('limit').hidden=count(options)<=limit;
    el('limit').textContent='Общий остаток по всем сериям · '+limit+' шт.';
    const table=el('rows');
    table.replaceChildren();
    let isManual=!!manual;
    const inputs=options.map(lot=>{
      const row=node('div','df-lot-row'),title=node('div');
      title.append(node('b','',lot.label),node('small','','Доступно · '+lot.packs+' шт.'));
      const input=node('input');
      Object.assign(input,{type:'number',min:0,max:qty,inputMode:'numeric',placeholder:'0'});
      input.setAttribute('aria-label','Количество · '+lot.label);
      input.value=choice.find(c=>c.key===lot.key)?.packs??'';
      input.addEventListener('input',update);
      const all=button('Всё',()=>{
        for(const f of inputs)f.input.value=f.input===input?qty:'';
        mode(true);
      },'df-lot-all');
      all.disabled=!lot.packs;
      all.setAttribute('aria-label','Всё количество · '+lot.label);
      const preview=node('strong','',(auto?.choice.find(c=>c.key===lot.key)?.packs||0)+' шт.');
      row.append(title,input,preview,all);
      table.append(row);
      return {input,lot,preview};
    });

    function update(){
      // Apply no more than the known lot and warehouse balance. The
      // customer quantity stays unchanged and excess packs go to supply.
      let remaining=Math.min(limit,qty),total=0,invalid=false;
      const allocation=[];
      for(const {input,lot} of inputs){
        const requested=input.valueAsNumber||0;
        const bad=!input.validity.valid||requested>0&&!lot.packs;
        input.setAttribute('aria-invalid',String(bad));
        total+=requested;
        invalid||=bad;
        const packs=Math.min(remaining,lot.packs,requested);
        if(packs>0){
          allocation.push({key:lot.key,label:lot.label,packs});
          remaining-=packs;
        }
      }
      const picked=count(isManual?allocation:auto?.choice||[]);
      const sum=el('count');
      const blocked=isManual&&(invalid||total>qty||!picked||allocation.length>100);
      sum.textContent=blocked?(allocation.length>100?'Можно выбрать до 100 серий.':
        'Выберите доступные серии в пределах '+qty+' шт.'):
        'Из серий · '+picked+' шт.'+(picked<qty?'\nПод обеспечение · '+(qty-picked)+' шт.':'');
      sum.classList.toggle('df-lot-error',blocked);
      el('apply').disabled=blocked;
      return isManual?allocation:null;
    }
    function mode(value){
      isManual=value;
      el('auto').setAttribute('aria-pressed',String(!value));
      el('manual').setAttribute('aria-pressed',String(value));
      el('reset').disabled=!value;
      el('hint').textContent=value?'Укажите количество по сериям. Недостающее количество пойдёт под обеспечение.':
        'Сначала серии с ближайшим сроком годности.';
      for(const {input,preview} of inputs){
        input.hidden=!value;
        preview.hidden=value;
      }
      update();
    }
    el('manual').disabled=!options.length;
    el('auto').onclick=()=>mode(false);
    el('manual').onclick=()=>mode(true);
    el('reset').onclick=()=>{
      for(const {input} of inputs)input.value='';
      update();
    };
    el('apply').onclick=()=>{
      if(openedContext!==context||cart.get(id)!==line||line.qty!==qty||entry.item!==stock.get(id)){
        el('count').textContent='Данные заказа изменились. Откройте подбор серий заново.';
        el('apply').disabled=true;
        return;
      }
      const assignment=update();
      if(el('apply').disabled)return;
      dialog.close();
      apply(line,assignment);
      document.querySelector('#df-lot-'+id+' .df-lot-edit')?.focus({preventScroll:true});
    };
    mode(isManual);
    dialog.showModal();
    sizePicker();
    dialog.querySelector('.df-filter-body').scrollTop=0;
  }
  el('close').onclick=()=>dialog.close();
  return {sync,invalidate,reject};
};
