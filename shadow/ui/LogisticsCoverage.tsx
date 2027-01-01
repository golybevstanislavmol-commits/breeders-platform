import {memo, useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {useQuery} from '@tanstack/react-query';
import {query} from './query';
import {enter} from './motion';
import {deliveryLocal, type Feature} from './LogisticsMap';
import {messageOf, weekdays} from './logisticsModel';
import {Districts} from './LogisticsDistricts';
import {bounds, days, describe, evaluate, labels, loadDistricts, searchKey, short,
  type Coverage, type Districts as Directory, type Filter, type Row, type Warehouses} from './logisticsCoverageModel';

type Props={coverage:Coverage; warehouses:Warehouses};
const filters=Object.keys(labels) as Filter[];
const localRegions=new Set(['','ЦФО','Москва','Московская область']);
const {isRing,inScope}=window.deliveryCoverageModel;
const overview=(rows:Feature[])=>rows.length>50?rows.filter(r=>r.box[3]<71):rows;
const available=(row:Row|undefined):row is Row=>!!row;

export function CoveragePanel({coverage,warehouses}:Props) {
  const {data,error,refetch,isFetching}=useQuery({
    queryKey:['delivery','districts',2],queryFn:({signal})=>loadDistricts(coverage.plan,signal),
    staleTime:Infinity,structuralSharing:false
  },query);
  const [loaded,setLoaded]=useState<Directory>();
  useLayoutEffect(()=>{
    if (!data) return;
    deliveryLocal.index(data.rows);
    coverage.ready(data.catalog);
    setLoaded(data);
  },[data,coverage]);
  if (!loaded) return <p id="dc-info" role="status">{error && !isFetching?<>Не удалось загрузить районы.{' '}
    <button className="da-route-link" type="button" onClick={()=>void refetch()}>Повторить</button></>:
    'Загружаем границы районов…'}</p>;
  return <Board directory={loaded} coverage={coverage} warehouses={warehouses}/>;
}

type Scene={
  rows:Row[]; picked:Set<string>; lines:ReturnType<typeof evaluate>['lines'];
  focus:Feature[]; fit():void; toggle(id:string):void;
};
function MapLayer({rows,picked,lines,focus,fit,toggle}:Scene) {
  const host=useRef<HTMLDivElement>(null);
  const view=useRef<ReturnType<typeof deliveryLocal.viewport>>(null);
  const [hover,setHover]=useState('');
  const index=useMemo(()=>new Map(rows.map(row=>[row.id,row])),[rows]);
  const choose=useEffectEvent(toggle);
  const style=useEffectEvent((id:string)=>{
    const row=index.get(id)!, active=picked.has(id);
    return {fillColor:row.color,fillOpacity:active ? 0.71 : 0.43,strokeColor:active?'#003b84':row.stroke,
      strokeWidth:active?3.5:row.ring?2:1.15};
  });
  useLayoutEffect(()=>{
    const map=deliveryLocal.viewport(host.current!,{
      label:'Карта районов доставки',choose,style,hover:id=>setHover(id||'')
    });
    view.current=map;
    return ()=>{map.destroy();view.current=null};
  },[]);
  useLayoutEffect(()=>{view.current?.coverage(rows,lines)},[rows,lines]);
  useLayoutEffect(()=>{view.current?.refresh()},[picked]);
  useLayoutEffect(()=>{
    if (!focus.length) return;
    const [west,south,east,north]=bounds(focus);
    view.current?.fit([[west,south],[east,north]]);
  },[focus]);
  const highlighted=index.get(hover);
  return <div className="dc-map">
    <div id="dc-map" ref={host} aria-label="Карта районов доставки"/>
    <button id="dc-fit" className="da-secondary" type="button" onClick={fit}>Показать все</button>
    <div id="dc-hover" hidden={!highlighted}>{highlighted && describe(highlighted)}</div>
  </div>;
}

const Result=memo(function Result({row,region,active,toggle}:{
  row:Row; region:string; active:boolean; toggle(id:string,focus?:boolean):void
}) {
  return <button type="button" className="dc-result" aria-pressed={active} data-id={row.id}
    aria-label={row.region+' · '+describe(row)} onClick={()=>toggle(row.id,!active)}>
    <i className={'dc-dot dc-'+row.status}/>
    <span><strong>{short(row)}</strong>
      <small>{[region===row.region?'':row.region,row.clipped && 'За ЦКАД',labels[row.status][0]].filter(Boolean).join(' · ')}</small>
    </span>
    <b>{days(row.days)||'—'}</b>
  </button>;
});

function Board({directory,coverage,warehouses}:Props & {directory:Directory}) {
  const {catalog,regions}=directory;
  const {routes,resetCount}=coverage;
  const [warehouse,setWarehouse]=useState('');
  const [region,setRegion]=useState('');
  const [day,setDay]=useState(0);
  const [filter,setFilter]=useState<Filter>('all');
  const [trial,setTrial]=useState(false);
  const [picked,setPicked]=useState(()=>new Set<string>());
  const [focus,setFocus]=useState<Feature[]>(()=>overview(directory.rows));
  const [term,setTerm]=useState('');
  const search=useRef<HTMLInputElement>(null);
  const timer=useRef<number>(undefined);
  const recenter=useRef<string[]|null>(null);
  const list=useRef<HTMLDivElement>(null);
  const ckad=routes.find(z=>z.id==='mk-ckad');
  const canTry=!!ckad && !ckad.active && !!ckad.days.length && (ckad.polygon?.length??0)>=3;
  const simulated=canTry && trial;
  useEffect(()=>()=>window.clearTimeout(timer.current),[]);
  useLayoutEffect(()=>{setPicked(new Set());setTrial(false)},[resetCount]);
  useLayoutEffect(()=>{if (!canTry) setTrial(false)},[canTry]);

  const computed=useMemo(()=>{
    try {
      return {...window.deliveryCoverageModel.build(catalog,routes,simulated,coverage.splits()),error:''};
    } catch(error) {
      return {rows:[],rings:[],unknown:[],error:'Проверьте границы в разделе «Зоны и маршруты». '+messageOf(error)};
    }
  },[catalog,routes,coverage,simulated]);
  const {all,rings,byId,lines}=useMemo(()=>evaluate(computed,catalog,coverage,warehouse,day),
    [computed,catalog,coverage,warehouse,day]);
  const {subset,counts,visible,nearby,shown}=useMemo(()=>{
    const subset=all.filter(row=>inScope(row,region,warehouse) && (!term || row.search.includes(term)));
    const counts:Partial<Record<Filter,number>>={all:subset.length};
    for (const row of subset) counts[row.status]=(counts[row.status]||0)+1;
    const matches=(row:Row)=>filter==='all' || filter===row.status;
    const visible=subset.filter(matches);
    const nearby=rings.filter(row=>localRegions.has(region) && row.hits.length);
    const shown=[...visible,...nearby.filter(row=>(!term || row.search.includes(term)) && matches(row))];
    return {subset,counts,visible,nearby,shown};
  },[all,rings,region,warehouse,term,filter]);
  const selected=useMemo(()=>[...picked].map(id=>byId.get(id)).filter(available),[picked,byId]);
  const hidden=selected.length-shown.filter(row=>picked.has(row.id)).length;
  const bulk=visible.length>0 && visible.every(row=>picked.has(row.id));

  useLayoutEffect(()=>{
    if (!computed.error && selected.length!==picked.size) setPicked(new Set(selected.map(r=>r.id)));
  },[selected,picked,computed.error]);
  useLayoutEffect(()=>{
    if (!recenter.current) return;
    const target=recenter.current.map(id=>byId.get(id)).filter(available);
    const fallback=shown.length?shown:subset.length?subset:directory.rows;
    setFocus(target.length?target:overview(fallback));
    recenter.current=null;
  });
  useLayoutEffect(()=>{enter(list.current)},[visible]);

  function clearSearch() {
    window.clearTimeout(timer.current);
    search.current!.value='';
    setTerm('');
  }
  function find(text:string) {
    window.clearTimeout(timer.current);
    timer.current=window.setTimeout(()=>{recenter.current=[];setTerm(searchKey(text))},170);
  }
  function changeRegion(value:string) {
    setRegion(value);
    if (!computed.rows.some(row=>inScope(row,value,warehouse))) setWarehouse('');
    clearSearch();
    recenter.current=[];
  }
  function changeWarehouse(value:string) {
    setWarehouse(value);
    if (!computed.rows.some(row=>inScope(row,region,value))) setRegion('');
    recenter.current=[];
  }
  const toggle=useCallback((id:string,focus=false)=>{
    if (!byId.has(id)) return;
    setPicked(prev=>{
      const next=isRing(id) || [...prev].some(isRing)?new Set<string>():new Set(prev);
      if (prev.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    if (focus) setFocus([byId.get(id)!]);
  },[byId]);
  const results=useMemo(()=>visible.map(row=><Result key={row.id} row={row} region={region}
    active={picked.has(row.id)} toggle={toggle}/>),[visible,region,picked,toggle]);
  function conflict(target:string) {
    // A warehouse filter can hide an active route from a different warehouse.
    return computed.rows.some(row=>picked.has(row.id) && row.hits.some(h=>h.live && h.zone.id!==target));
  }
  function chooseRing(id:string) {
    setWarehouse('');
    setRegion('');
    clearSearch();
    setFilter('all');
    setPicked(new Set([id]));
    recenter.current=[id];
  }
  function selectAll() {
    const next=[...picked].some(isRing)?new Set<string>():new Set(picked);
    for (const row of visible) {
      if (bulk) next.delete(row.id);
      else next.add(row.id);
    }
    setPicked(next);
  }
  function updated(ids?:string[]) {
    if (ids?.length) {
      setPicked(new Set(ids));
      clearSearch();
      recenter.current=ids;
    }
    setFilter('all');
    coverage.refresh();
  }
  return <>
    <div className="dc-top">
      <select id="dc-region" aria-label="Округ или регион" value={region} onChange={e=>changeRegion(e.target.value)}>
        <option value="">Все регионы</option>
        {regions.map(r=><option value={r.value} key={r.value}>{r.label}</option>)}
      </select>
      <select id="dc-warehouse" aria-label="Склад покрытия" value={warehouse} onChange={e=>changeWarehouse(e.target.value)}>
        {warehouses.map(w=><option value={w.value} key={w.value}>{w.label}</option>)}
      </select>
      <div id="dc-day" role="group" aria-label="День рейса">
        {['Вся неделя',...weekdays].map((label,n)=><button key={n} type="button" data-day={n} aria-pressed={n===day}
          onClick={()=>{setDay(n);if (!n && filter==='other') setFilter('all')}}>{label}</button>)}
      </div>
      <label id="dc-try" className="da-toggle" hidden={!canTry}>
        <input type="checkbox" id="dc-trial" checked={simulated} onChange={e=>setTrial(e.target.checked)}/>Примерить ЦКАД
      </label>
    </div>
    <div id="dc-filters" role="group" aria-label="Покрытие районов">
      {filters.map(key=><button type="button" key={key} className="dc-filter" hidden={key==='other' && !day}
        aria-pressed={filter===key} onClick={()=>{recenter.current=[];setFilter(key)}}>
        {key!=='all' && <i className={'dc-dot dc-'+key}/>}
        <span>{labels[key][0]}</span><b>{counts[key]||0}</b>
      </button>)}
    </div>
    <div id="dc-rings" aria-label="Зоны Москвы и Подмосковья">
      {nearby.map(row=><button type="button" className="dc-ring" key={row.id} data-ring={row.id}
        aria-pressed={picked.has(row.id)} onClick={()=>chooseRing(row.id)}>
        <i className="dc-dot"/><strong>{row.name}</strong>
        <span>{row.status==='full'?days(row.days):labels[row.status][0]}</span>
      </button>)}
    </div>
    <p id="dc-info" role="status">{computed.error}</p>
    <div id="dc-board" hidden={!!computed.error}>
      <MapLayer rows={shown} picked={picked} lines={lines} focus={focus} toggle={toggle}
        fit={()=>setFocus([...(shown.length?shown:directory.rows)])}/>
      <aside className="dc-dock">
        <div className="dc-search">
          <input type="search" autoComplete="off" id="dc-search" aria-label="Найти район или город"
            placeholder="Район или город" ref={search} onChange={e=>find(e.target.value)}/>
          <div className="da-row">
            <b id="dc-found" aria-live="polite">Районы · {visible.length}</b>
            <button type="button" className="da-route-link" id="dc-bulk" disabled={!visible.length} onClick={selectAll}>
              {bulk?'Снять видимые':'Выбрать все'}
            </button>
          </div>
        </div>
        <div id="dc-list" aria-label="Районы" ref={list}>
          {results}
          {!visible.length && <p className="da-note">Ничего не найдено. Измените фильтры.</p>}
        </div>
        {selected.length>0 && <Districts coverage={coverage} warehouses={warehouses} rows={selected}
          hidden={hidden} store={warehouse} day={day} conflict={conflict} clear={()=>setPicked(new Set())} toggle={toggle} updated={updated}/>}
      </aside>
    </div>
    <details id="dc-unmatched" hidden={!computed.unknown.length}>
      <summary>Правила вне карты · {computed.unknown.length}</summary>
      <div>{computed.unknown.map(({zone,rule},i)=><button type="button" className="da-route-link" key={i}
        onClick={()=>coverage.open(zone.id)}>{rule} · {zone.name}</button>)}</div>
    </details>
    {createPortal(<>{simulated && 'Пробный вид с ЦКАД · '}Регулярные рейсы · {day?weekdays[day-1]:'вся неделя'} · {warehouse||'все склады'}. В списке только районы вне кольцевых зон.</>,
      document.getElementById('dc-caption')!)}
  </>;
}
