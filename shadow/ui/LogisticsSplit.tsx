import {useLayoutEffect, useRef, useState} from 'react';
import type {Point} from './LogisticsMap';
import {messageOf, type Segment} from './logisticsModel';
import {bounds, type Preview, type Row} from './logisticsCoverageModel';
import {enter} from './motion';

const normal=(text:string)=>text.trim().toLowerCase().replaceAll('ё','е');
const initial='Поставьте на карте минимум три точки.';
type Props={
  rows:Row[]; splits:Segment[]; close():void;
  apply(cuts:Segment[],whole:Row[],route:string):boolean;
};

// The colored polygons are only a preview. The draft carries just the drawn boundary.
export function SplitDialog({rows,splits,apply,close}:Props) {
  const dialog=useRef<HTMLDialogElement>(null);
  const host=useRef<HTMLDivElement>(null);
  const name=useRef<HTMLInputElement>(null);
  const [info,setInfo]=useState(initial);
  const [preview,setPreview]=useState<Preview & {shape:Point[]}>();
  const [route,setRoute]=useState('');
  const multi=rows.length>1, first=rows[0]!;
  const label=multi?'Участок '+(splits.length+1):first.name.replace(/ · остаток$/, '').slice(0,100)+
    ' · часть '+(splits.filter(s=>s.parent===first.id).length+1);
  const selected=preview?[...preview.whole,...preview.partial.map(p=>p.row)]:rows;
  const routes=new Map(selected.flatMap(row=>row.hits.map(({zone})=>[zone.id,zone.name] as const)));
  const target=routes.has(route)?route:'';
  useLayoutEffect(()=>{
    const entry=dialog.current!;
    const available=10000-splits.reduce((n,item)=>n+item.polygon.length,0);
    entry.showModal();
    enter(entry);
    const map=window.deliveryMap.mount(host.current!,{
      district:{box:bounds(rows),polygons:rows.flatMap(r=>r.polygons)},polygon:[],
      onChange(shape) {
        setPreview(undefined);
        map.preview([]);
        const problem=window.deliveryMap.geometryError(shape);
        if (problem) return setInfo(shape.length?problem:initial);
        try {
          const {whole,partial}=window.deliveryParts.preview(rows,shape);
          if (!partial.length) return setInfo(whole.length?
            'Оставьте часть территории за контуром. Целые районы можно убрать прямо с карты.':
            'Внутри контура нет площади выбранной территории.');
          if (partial.length+splits.length>100 || partial.length*shape.length>available)
            return setInfo('Уменьшите число точек или районов. В настройках доступно ещё разделений — '+
              (100-splits.length)+', точек — '+available+'.');
          setPreview({whole,partial,shape});
          map.preview([...whole,...partial].flatMap(p=>p.polygons));
          setInfo(multi?'Новых частей · '+partial.length+'   Целиком внутри · '+whole.length:
            'Часть выделена. Остаток сохранит прежние рейсы.');
        } catch (error) {setInfo(messageOf(error));}
      }
    });
    return ()=>{map.destroy();entry.close();};
  },[rows,splits,multi]);

  function submit() {
    if (!preview) return;
    const pending=host.current?.querySelector<HTMLElement>('[data-dm-pending]');
    if (pending) {
      pending.focus();
      return setInfo('Примените введённые координаты или верните текущий контур.');
    }
    const input=name.current!, text=input.value.trim();
    const names=new Set([...rows,...splits].map(r=>normal(r.name)));
    const {whole,partial,shape}=preview;
    const cuts=partial.map(({row},i)=>({
      id:'part-'+crypto.randomUUID(),parent:row.id,polygon:shape,
      name:partial.length===1?text:(text.slice(0,65)+' · '+(i+1)+' · '+row.name).slice(0,120).trim()
    }));
    if (!text || cuts.some(c=>names.has(normal(c.name)))) {
      input.setCustomValidity('Задайте новой части отдельное название.');
      input.reportValidity();
      return;
    }
    if (apply(cuts,whole,target)) dialog.current?.close();
  }

  return <dialog ref={dialog} id="dc-split-dialog" aria-labelledby="dc-split-title" onClose={close}>
    <div className="dc-split-body">
      <div className="da-row">
        <h2 id="dc-split-title">{multi?'Разделить территорию':'Разделить район'}</h2>
        <button type="button" className="da-secondary" id="dc-split-cancel" onClick={()=>dialog.current?.close()}>Отмена</button>
      </div>
      <p id="dc-split-origin">{multi?'Выбрано территорий · '+rows.length:
        first.region+' · '+first.name+(first.clipped?' · за ЦКАД':'')}</p>
      <p className="da-note">Можно выходить за границы выбранных районов. Соседние территории останутся без изменений.</p>
      <div id="dc-split-map" ref={host} data-map=""/>
      <div className="dc-split-fields">
        <label>Название новой части<input id="dc-split-name" ref={name} defaultValue={label} maxLength={120}
          required placeholder="Например, северная часть" onInput={e=>e.currentTarget.setCustomValidity('')}/></label>
        <label>Рейсы новой части<select id="dc-split-route" value={target} onChange={e=>setRoute(e.target.value)} disabled={!routes.size}>
          <option value="">Оставить прежние правила</option>
          {[...routes].map(([id,title])=><option key={id} value={id}>Убрать из «{title}»</option>)}
        </select></label>
      </div>
      <div className="da-row">
        <p id="dc-split-info" role="status" className={preview?'da-live':'da-note'}>{info}</p>
        <button type="button" id="dc-split-apply" className="btn" disabled={!preview} onClick={submit}>Разделить в черновике</button>
      </div>
    </div>
  </dialog>;
}
