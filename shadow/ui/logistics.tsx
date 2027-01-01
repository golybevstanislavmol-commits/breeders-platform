import {useLayoutEffect, useReducer, useState} from 'react';
import {createPortal} from 'react-dom';
import {createRoot} from 'react-dom/client';
import {useMutation} from '@tanstack/react-query';
import {query} from './query';
import {enter} from './motion';
import {deliveryLocal} from './LogisticsMap';
import {createDraft, type Tab} from './logisticsDraft';
import {byId as $, messageOf, post, ServerError, weekdays, type Saved, type Config} from './logisticsModel';
import {CoveragePanel} from './LogisticsCoverage';
import {Summary} from './LogisticsSummary';
import {AddressCheck} from './LogisticsAddress';

type Message = {text:string; error:boolean};
function Logistics({root}:{root:HTMLElement}) {
  const [tab,showTab] = useState<Tab>('coverage');
  const [notice,setNotice] = useState<Message>();
  const [,update] = useReducer((n:number)=>n+1,0);
  const [model] = useState(()=>createDraft(root, update, showTab, (text,error=false)=>setNotice({text,error})));
  const {mutate} = useMutation({
    retry:false,
    mutationFn:async({config}:{config:Config; generation:number})=>{
      const result=await post<Saved & {ok:boolean}>('',{
        config,token:model.token,revision:model.settings.revision
      }, AbortSignal.timeout(30000));
      if (!result.ok || !result.config || result.revision==null) throw Error('Сохранение не подтверждено.');
      return result;
    },
    onSuccess:(result,job)=>model.saved(result,job.generation),
    onError:error=>{
      if (error instanceof ServerError && error.status===409)
        return model.error('Настройки изменили в другой вкладке. Скачайте черновик и сравните с актуальной версией.');
      const match=/Зона №(\d+)/.exec(error.message);
      if (match) model.issue(Number(match[1])-1);
      model.error(error instanceof ServerError || error.constructor===Error ? error.message :
        'Сохранение не подтверждено. Черновик остался на странице.');
    },
    onSettled:()=>{
      model.saving=false;
      $('controls').inert=false;
      $<HTMLButtonElement>('save').disabled=$<HTMLButtonElement>('reset').disabled=false;
    }
  },query);

  useLayoutEffect(()=>model.start(),[model]);
  useLayoutEffect(()=>{
    const controller=new AbortController();
    const {signal}=controller;
    for (const button of root.querySelectorAll('.da-switch button')) {
      const id=button.getAttribute('aria-controls')!.slice(3) as Tab;
      button.addEventListener('click',()=>showTab(id),{signal});
    }
    $('save').addEventListener('click',()=>{
      if (model.saving || !model.dirty) return;
      try {
        const config=model.read();
        if (config.enabled && !model.settings.config.enabled &&
            !confirm('Включить расчёт доставки для покупателей и сохранить все маршруты?')) return;
        model.saving=true;
        $('controls').inert=true;
        $<HTMLButtonElement>('save').disabled=$<HTMLButtonElement>('reset').disabled=true;
        setNotice({text:'Сохраняем изменения…',error:false});
        mutate({config,generation:model.generation});
      } catch (e) {model.error(messageOf(e));}
    },{signal});
    $('reset').addEventListener('click',()=>{
      if (model.saving || !confirm('Отменить все несохранённые изменения доставки?')) return;
      model.reset();
      setNotice(undefined);
    },{signal});
    $('export').addEventListener('click',()=>{
      try {
        const file = new Blob([JSON.stringify(model.read(),null,2)],{type:'application/json'});
        const link = document.createElement('a');
        link.href=URL.createObjectURL(file);
        link.download='delivery-draft.json';
        link.click();
        setTimeout(()=>URL.revokeObjectURL(link.href),5000);
      } catch(e) {model.error(messageOf(e));}
    },{signal});
    return ()=>controller.abort();
  },[root,model,mutate]);
  useLayoutEffect(()=>{
    for (const button of root.querySelectorAll('.da-switch button')) {
      const panel=document.getElementById(button.getAttribute('aria-controls')!)!;
      panel.hidden=panel.id!=='da-'+tab;
      button.setAttribute('aria-pressed',String(!panel.hidden));
      if (!panel.hidden) enter(panel);
    }
    if (tab==='coverage') model.coverage?.refresh();
  },[tab,root,model]);
  useLayoutEffect(()=>{
    $('save-bar').hidden=!notice;
    $('reset').hidden=$('save').hidden=!model.dirty;
    $('export').hidden=!model.dirty || !notice?.error;
  },[model,notice]);

  return <>
    {model.rows.map(row=><button type="button" key={row.id} className="da-route"
      aria-pressed={row.id===model.current} onClick={()=>{
        model.focus(row.id,true);
        if (matchMedia('(max-width: 900px)').matches) $('zone').scrollIntoView({block:'start'});
      }}>
      <strong>{row.name || 'Новый маршрут'}</strong>
      <span>{row.warehouse} · приоритет {row.priority}</span>
      <small className={row.active?'da-live':''}>{row.active ?
        row.days.map(d=>weekdays[d-1]).join(' · ') || 'Выберите дни':'Выключен'}</small>
    </button>)}
    {!model.rows.length && <p className="da-note">{model.emptySearch ?
      'Для этого склада пока нет маршрутов.' : 'Нет совпадений. Проверьте название и склад.'}</p>}
    {createPortal(String(model.rows.length),$('count'))}
    {createPortal(notice?.error?notice.text:'',$('error'))}
    {createPortal(notice?.error?'':notice?.text,$('save-status'))}
    {model.coverage && createPortal(<CoveragePanel coverage={model.coverage}
      warehouses={model.warehouses}/>,document.getElementById('dc-root')!)}
    <AddressCheck model={model}/>
    {tab==='summary' && <Summary model={model}/>}
  </>;
}

const root = document.getElementById('delivery-admin');
if (root) {
  window.deliveryLocal=deliveryLocal;
  createRoot($('list')).render(<Logistics root={root}/>);
}
