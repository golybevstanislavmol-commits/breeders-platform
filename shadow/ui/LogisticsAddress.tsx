import { Fragment, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQuery } from '@tanstack/react-query';
import { query } from './query';
import { waitForInput } from './catalogApi';
import { enter } from './motion';
import type { Point } from './LogisticsMap';
import type { Draft } from './logisticsDraft';
import { byId as $, feeLabel, messageOf, post, rub, ServerError, type Config, type Service } from './logisticsModel';

type Address = {
  label:string; exact:boolean; source:string; lon:number; lat:number;
  area:string; city:string; street:string; region:string;
};
type Quote = {
  zoneId:string; matched:boolean; belowMinimum:boolean; min:number; price:number | null;
  freeFrom:number|null; dates:string[]; warehouse:string; route:string; reason:string;
};
type Vendor = { quote?:Quote; address?:Address; suggestions:string[] };
type Comparison = {
  codes: Record<Service,number>; previous:Record<Service,number>; yandex:Vendor; dadata:Vendor
};
type Assessment = {quote:Quote; address:Address; comparison?:never} | {comparison:Comparison};
type Check = {id:number; text:string; goods:number; config:Config; compare:boolean; trial:boolean};
type Hints = {suggestions:{label:string}[]};
type Pair = [string,string];
const formatDate = (day:string) => new Date(day+'T12:00:00Z').toLocaleDateString('ru-RU',{
  day:'numeric', month:'short', weekday:'short', timeZone:'UTC'
});
const deliveryLabel = (q:Quote) => q.matched ? feeLabel(q.price) : 'По согласованию';

function Details({items}:{items:Pair[]}) {
  return <>{items.map(([name,value])=><Fragment key={name}><dt>{name}</dt><dd>{value || '—'}</dd></Fragment>)}</>;
}

function Compare({comparison,model}:{comparison:Comparison; model:Draft}) {
  const {codes,previous} = comparison;
  function response(key:Service) {
    if (!model.settings.status[key]) return 'Выключен';
    const code = codes[key];
    if (code===-1) return 'Пауза после '+(previous[key]?'HTTP '+previous[key]:'ошибки соединения')+'. Повторите через минуту.';
    if (code===0) return 'Не удалось получить ответ';
    if (code===401 || code===403) return 'Доступ отклонён (HTTP '+code+')';
    if (code===429) return 'Превышен лимит запросов (HTTP 429)';
    return code ? 'HTTP '+code : 'Запрос не выполнялся';
  }
  useLayoutEffect(()=>{
    const host=$('comparison');
    host.hidden=false;
    enter(host);
    return ()=>{host.hidden=true;};
  },[]);
  return createPortal((['yandex','dadata'] as const).map(key=>{
    const {address:a,quote:q,suggestions}=comparison[key];
    const hint = key==='yandex'?'suggestYandex':key;
    const rows:Pair[]=[
      ['Подсказки',codes[hint]===200?'Найдено вариантов — '+suggestions.length:response(hint)],
      ['Адрес',a?.label || (codes[key]===200?'Нет однозначного совпадения':response(key))]
    ];
    if (a && q) rows.push(
      ['Район',a.area],['Координаты',a.exact?a.lat+', '+a.lon:'Без точных координат'],
      ['Склад',q.warehouse],['Маршрут',q.route||q.reason],['Стоимость',deliveryLabel(q)],
      ['Ближайшие даты',q.dates.length?q.dates.map(formatDate).join(', '):'По согласованию']
    );
    return <div key={key}>
      <h3>{key==='yandex'?'Яндекс':'DaData'}</h3><dl><Details items={rows}/></dl>
      {suggestions.length>0 && <><b>Варианты адреса</b><ol>{suggestions.map((value,i)=><li key={i}>{value}</li>)}</ol></>}
    </div>;
  }),$('providers'));
}

function Result({model,check,address:a,quote:q}:{model:Draft; check:Check; address:Address; quote:Quote}) {
  const {config,goods,trial,text}=check;
  const zone=config.zones.find(z=>z.id===q.zoneId);
  const display=trial?config.zones.find(z=>z.id===model.settings.ckad.id):zone;
  const verdict=!q.matched?'Согласуйте маршрут':q.belowMinimum?'Сумма ниже минимальной':'Маршрут найден';
  const dates=q.dates.slice(0,3);
  const source=a.source==='dadata'?'DaData':a.source==='yandex'?'Яндекс':'Ручной ввод';
  const point:Point|null=[a.lon,a.lat].every(Number.isFinite)?[a.lon,a.lat]:null;
  const address: Pair[]=[
    ['Источник',source], ['Точность',a.exact?'Точные координаты':'Без точных координат'],
    ['Регион',a.region],['Район',a.area],['Город',a.city],['Улица и дом',a.street]
  ];
  if (point) address.push(['Широта, долгота',a.lat+', '+a.lon]);
  useLayoutEffect(()=>{
    const host=$('result'), edit=$('edit'), button=$('preview'), canvas=$('preview-map');
    host.hidden=false;
    $('simulation').hidden=!trial;
    $('verdict').className=q.matched&&!q.belowMinimum?'da-live':'da-warn';
    edit.hidden=!zone;
    const open=()=>{if(zone)model.open(zone.id);};
    edit.addEventListener('click',open);
    let map: {destroy():void}|undefined;
    button.hidden=!point&&!display?.polygon.length;
    function close() {
      map?.destroy();
      map=undefined;
      canvas.hidden=true;
      button.setAttribute('aria-expanded','false');
      button.textContent='Открыть карту';
    }
    function toggle() {
      if (map) return close();
      canvas.hidden=false;
      try {
        map=window.deliveryMap.preview(canvas,{polygon:display?.polygon||[],point,warehouse:display?.warehouse||q.warehouse});
        button.setAttribute('aria-expanded','true');
        button.textContent='Скрыть карту';
        enter(canvas);
      } catch {
        close();
        button.textContent='Карта недоступна · повторить';
      }
    }
    button.addEventListener('click',toggle);
    enter(host);
    return ()=>{
      close();
      host.hidden=true;
      edit.removeEventListener('click',open);
      button.removeEventListener('click',toggle);
    };
  },[check,model,a,q,zone,display,trial]);
  return <>
    {createPortal(verdict,$('verdict'))}
    {createPortal([q.reason,q.belowMinimum?'До минимального заказа не хватает '+rub(q.min-goods)+'.':''].filter(Boolean).join(' '),$('reason'))}
    {createPortal(<Details items={[
      ['Склад',q.warehouse],['Маршрут',q.route],['Доставка',deliveryLabel(q)],
      ['Минимум',!q.matched?'':q.min?rub(q.min):'Без ограничений'],['Бесплатно от',q.freeFrom==null?'':rub(q.freeFrom)]
    ]}/>,$('fees'))}
    {createPortal(dates.length?dates.map(iso=><time key={iso} dateTime={iso} title={iso}>{formatDate(iso)}</time>):
      <span className="da-note">По согласованию</span>,$('dates'))}
    {createPortal(a.label||text,$('label'))}
    {createPortal(<Details items={address}/>,$('address'))}
  </>;
}

// Only serial numbers enter query keys. Changing the text, price, or current
// zones detaches the observer and aborts any stale read before it can render.
export function AddressCheck({model}:{model:Draft}) {
  const serial=useRef(0);
  const [request,setRequest]=useState<{id:number; text:string}>();
  const [check,setCheck]=useState<Check>();
  const [index,setIndex]=useState(-1);
  const input=$<HTMLFormElement>('lookup').querySelector<HTMLInputElement>('[name=query]')!;
  const {data:hints,error:failure}=useQuery({
    queryKey:['logistics-suggest',request?.id],
    enabled:!!request,
    queryFn:async({signal})=>{
      await waitForInput(signal,350);
      return post<Hints>('/suggest',{query:request!.text,token:model.token},signal);
    }
  },query);
  const {data,error}=useQuery({
    queryKey:['logistics-check',check?.id],
    enabled:!!check,
    queryFn:({signal})=>post<Assessment>('/check',{
      query:check!.text,goods:check!.goods,config:check!.config,compare:check!.compare,token:model.token
    },signal)
  },query);
  const options=hints?.suggestions.filter(item=>!!item.label);
  const dismiss=()=>{setRequest(undefined);setIndex(-1);};
  const choose=(label:string)=>{input.value=label;input.focus();dismiss();setCheck(undefined);};
  const generation=model.generation;
  useLayoutEffect(()=>{
    setCheck(undefined);
    dismiss();
    const route=model.entries().find(item=>item.id===model.settings.ckad.id);
    $('try-ckad').hidden=!route || route.active || !route.days.length || (route.polygon?.length ?? 0)<3;
  },[generation,model]);
  useLayoutEffect(()=>{
    const controller=new AbortController();
    const {signal}=controller;
    const form=$<HTMLFormElement>('lookup');
    const goods=form.querySelector<HTMLInputElement>('[name=goods]')!;
    if (!goods.value) goods.value='0';
    form.addEventListener('submit',event=>{
      event.preventDefault();
      dismiss();
      setCheck(undefined);
      const text=input.value.trim();
      if (!text) {input.focus();return;}
      let config:Config;
      try {config=model.read();} catch(e){model.error(messageOf(e));return;}
      const trial=event.submitter?.id==='da-try-ckad';
      const compare=event.submitter?.id==='da-compare';
      if (trial) config.zones=config.zones.map(z=>z.id===model.settings.ckad.id?{...z,active:true}:z);
      setCheck({id:++serial.current,text,goods:goods.valueAsNumber,config,trial,compare});
    },{signal});
    function search() {
      const text=input.value.trim();
      if (input!==document.activeElement || !model.settings.status.suggestYandex ||
          text.length<3 || /^[\d,.\s+-]+$/.test(text)) return dismiss();
      const id=++serial.current;
      setRequest(last=>last?.text===text ? last : {id,text});
      setIndex(-1);
    }
    function edit() {
      const text=input.value.trim();
      setCheck(last=>last?.text===text ? last : undefined);
      search();
    }
    input.addEventListener('input',edit,{signal});
    input.addEventListener('change',edit,{signal});
    input.addEventListener('focus',search,{signal});
    input.addEventListener('blur',dismiss,{signal});
    goods.addEventListener('input',()=>setCheck(undefined),{signal});
    for (const example of $('check').querySelectorAll<HTMLElement>('[data-example]'))
      example.addEventListener('click',()=>choose(example.dataset.example!),{signal});
    return ()=>controller.abort();
  },[model,input]);
  useLayoutEffect(()=>{
    const list=$('suggestions');
    list.hidden=!options?.length;
    input.setAttribute('aria-expanded',String(!list.hidden));
    if (index>=0 && options?.[index]) {
      input.setAttribute('aria-activedescendant','da-suggestion-'+index);
      list.children[index]?.scrollIntoView({block:'nearest'});
    } else input.removeAttribute('aria-activedescendant');
    if (!options?.length) return;
    function onKey(event:KeyboardEvent) {
      if (!options?.length || event.isComposing) return;
      if (event.key==='Escape') return dismiss();
      if (event.key==='Enter' && options[index]) {
        event.preventDefault();
        return choose(options[index]!.label);
      }
      if (!['ArrowDown','ArrowUp'].includes(event.key)) return;
      event.preventDefault();
      setIndex(event.key==='ArrowDown'?(index+1)%options.length:index<=0?options.length-1:index-1);
    }
    input.addEventListener('keydown',onKey);
    return ()=>input.removeEventListener('keydown',onKey);
  },[hints,input,index]);
  const status=error ? error instanceof ServerError ? error.message : 'Не удалось проверить адрес. Попробуйте ещё раз.'
    : failure ? 'Подсказки недоступны. Можно ввести адрес вручную.'
    : check && !data ? check.compare?'Сравниваем Яндекс и DaData…':'Проверяем адрес…' : '';
  return <>
    {createPortal(options?.map(({label},i)=><button type="button" key={i} role="option" aria-selected={i===index}
      tabIndex={-1} id={'da-suggestion-'+i} onMouseDown={e=>e.preventDefault()} onClick={()=>choose(label)}>{label}</button>),$('suggestions'))}
    {createPortal(status,$('check-status'))}
    {check && data && (data.comparison ? <Compare model={model} comparison={data.comparison}/> :
      <Result model={model} check={check} quote={data.quote} address={data.address}/>)}
  </>;
}
