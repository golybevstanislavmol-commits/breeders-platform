import {Fragment, useLayoutEffect, useRef, useState, type FormEvent} from 'react';
import {weekdays, type Areas, type Route, type Schedule, type Segment} from './logisticsModel';
import {days, labels, routeLabel, short, type Coverage, type Row, type Warehouses} from './logisticsCoverageModel';
import {SplitDialog} from './LogisticsSplit';
import {enter} from './motion';

type Props={
  coverage:Coverage; warehouses:Warehouses; rows:Row[]; hidden:number; store:string; day:number;
  clear():void; toggle(id:string):void; updated(ids?:string[]):void; conflict(target:string):boolean;
};
const reasons={
  ring:'Единая зона по границе дороги', explicit:'По границе района', polygon:'Внутри контура',
  partial:'Часть контура', district:'Район в списке', city:'Указан город или посёлок'
};

function Warehouse({warehouses,value,edit=false}:{warehouses:Warehouses;value:string;edit?:boolean}) {
  return <select name="warehouse" id={edit?undefined:'dc-store'} defaultValue={value}
    aria-label={edit?'Склад рейса':'Склад нового маршрута'}>
    {warehouses.filter(w=>w.value).map(w=><option key={w.value} value={w.value}>{w.label}</option>)}
  </select>;
}
function Week({values}:{values:number[]}) {
  return <fieldset className="da-week">
    <legend>Дни доставки</legend>
    {weekdays.map((label,i)=><label key={label}><input type="checkbox" name="days" value={i+1}
      defaultChecked={values.includes(i+1)}/><span>{label}</span></label>)}
  </fieldset>;
}

function QuickEdit({zone,coverage,warehouses}:{zone:Route;coverage:Coverage;warehouses:Warehouses}) {
  const [error,setError]=useState('');
  function submit(e:FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form=new FormData(e.currentTarget);
    const days=form.getAll('days').map(Number), active=form.has('active');
    if (!days.length && active) return setError('Укажите дни доставки.');
    coverage.schedule(zone.id,{days,active,price:String(form.get('price')),
      warehouse:String(form.get('warehouse')),cutoff:String(form.get('cutoff'))});
    coverage.refresh();
  }
  return <details className="dc-quick" onToggle={e=>{
    const box=e.currentTarget;
    const detail=box.closest<HTMLElement>('#dc-detail');
    if (box.open && detail) detail.scrollTop=box.offsetTop;
  }}>
    <summary>Изменить рейс на карте</summary>
    <p className="da-note">Изменения затронут весь рейс. Если оставить цену пустой, доставка будет бесплатной.</p>
    <form onSubmit={submit}>
      <Warehouse warehouses={warehouses} value={zone.warehouse} edit/>
      <Week values={zone.days}/>
      <div className="dc-pair">
        <label>Приём до, МСК<input required type="time" name="cutoff" defaultValue={zone.cutoff}/></label>
        <label>Доставка, ₽<input type="number" min={0} max={9999999.99} step={0.01} name="price"
          placeholder="Бесплатно" defaultValue={Number.isFinite(zone.price)?zone.price!:''}/></label>
      </div>
      <label className="da-toggle">Рейс включён<input type="checkbox" name="active" defaultChecked={zone.active}/></label>
      {error && <p role="alert" className="da-warn">{error}</p>}
      <button type="submit" className="da-secondary">Применить к рейсу</button>
    </form>
  </details>;
}

function Assignment({coverage,warehouses,rows,hidden,store,day,updated,conflict}:Props) {
  const [target,setTarget]=useState('');
  const [error,setError]=useState('');
  const name=useRef<HTMLInputElement>(null);
  const routes=coverage.routes.filter(z=>!window.deliveryCoverageModel.isRing(z.id));
  const isNew=target==='+', zone=routes.find(z=>z.id===target);
  const unchanged=zone && rows.every(row=>zone.districts?.includes(row.id));
  const first=rows[0]!;
  const note=isNew?'Новый рейс будет выключен. Приём до 14:00 МСК, доставка бесплатная.':
    zone?routeLabel(zone)+' · до '+(zone.cutoff||'14:00')+' МСК. Добавится территория вне кольцевых зон.':
    'Выберите маршрут или создайте новый для отмеченных районов.';
  function submit(e:FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!rows.length || (!isNew && !zone) || unchanged) return;
    const ids=rows.map(row=>row.id);
    if (hidden && !confirm('Вне фильтра осталось районов — '+hidden+'. Добавить все выбранные районы ('+ids.length+')?')) return;
    let create:Schedule|undefined;
    if (isNew) {
      const text=name.current!.value.trim();
      if (!text) {
        name.current!.focus();
        return setError('Введите название рейса.');
      }
      const form=new FormData(e.currentTarget);
      const days=form.getAll('days').map(Number);
      if (!days.length) return setError('Выберите дни доставки.');
      create={name:text,warehouse:String(form.get('warehouse')),days};
    }
    if (zone && conflict(zone.id) &&
      !confirm('Есть районы с другим действующим рейсом. При равном приоритете может потребоваться согласование. Добавить в черновик?')) return;
    if (coverage.assign(target,ids,create)) {
      setTarget('');
      setError('');
      name.current!.value='';
      updated();
    }
  }
  return <form id="dc-assignment" onSubmit={submit}>
    <select id="dc-route" aria-label="Назначить на маршрут" value={target}
      onChange={e=>{setTarget(e.target.value);setError('')}}>
      <option value="">Выберите маршрут…</option>
      <option value="+">+ Новый маршрут</option>
      {routes.map(route=><option key={route.id} value={route.id}>{routeLabel(route)}</option>)}
    </select>
    <div id="dc-new" hidden={!isNew}>
      <input id="dc-name" ref={name} aria-label="Название нового маршрута" maxLength={120} placeholder="Название маршрута"/>
      <Warehouse warehouses={warehouses} value={store||first.hits[0]?.zone.warehouse||first.warehouse}/>
      <Week values={[day]}/>
    </div>
    <p className="da-note" id="dc-note" role="status">{error||note}</p>
    <button type="submit" className="btn small" id="dc-assign" disabled={unchanged||(!isNew && !zone)}>
      {isNew?'Создать черновик':unchanged?'Уже добавлено':'Добавить в маршрут'}
    </button>
  </form>;
}

function Parts({coverage,rows,hidden,updated}:Props) {
  const [selection,setSelection]=useState<Row[]>();
  const splits=coverage.splits(), first=rows[0]!;
  const label=rows.length>1?'Разделить территорию':first.baseId?'Разделить дальше':'Разделить район';
  const index=rows.length===1?splits.findIndex(s=>s.id===first.id):-1;
  const part=splits[index];
  // Only adjacent halves can be joined without changing later partitions.
  const merge=part && !splits.slice(index+1).some(s=>s.parent===part.id || s.parent===part.parent);
  function join(part:Segment) {
    if (!confirm('Вернуть «'+first.name+'» в «'+coverage.name(part.parent)+'»? Для всей территории останутся правила остатка. Рейсы, потерявшие последнюю территорию, будут выключены.')) return;
    if (coverage.editAreas({merge:part})) updated([part.parent]);
  }
  function divide(cuts:Segment[],whole:Row[],route:string) {
    const remove:NonNullable<Areas['remove']>={zoneId:route,ids:[],implicit:[]};
    const byId=new Map(rows.map(row=>[row.id,row]));
    for (const item of [...cuts,...whole]) {
      const source='parent' in item?item.parent:item.id;
      const hit=byId.get(source)?.hits.find(h=>h.zone.id===route);
      if (!hit) continue;
      remove.ids.push(item.id);
      if (hit.implicit) remove.implicit.push(item.id);
    }
    if (whole.length && route && !confirm('В контур целиком попали территории ('+whole.length+'). Убрать из выбранного рейса также их?')) return false;
    if (!coverage.editAreas({cuts,remove})) return false;
    setSelection(undefined);
    updated([...cuts,...whole].map(row=>row.id));
    return true;
  }
  return <>
    <button type="button" className="da-secondary dc-split" disabled={splits.length>=100} onClick={()=>{
      if (!hidden || confirm('Часть выбора скрыта фильтром. Открыть все выбранные районы?')) setSelection(rows);
    }}>{label}</button>
    {splits.length>=100 && <span className="da-warn">Достигнут предел в 100 разделений.</span>}
    {part && <span className="da-note">Часть района · {first.baseId && coverage.name(first.baseId)?.replace(/ · остаток$/,'')}</span>}
    {merge && <button type="button" className="da-route-link" onClick={()=>join(part)}>Объединить с остатком</button>}
    {selection && <SplitDialog rows={selection} splits={splits} apply={divide} close={()=>setSelection(undefined)}/>}
  </>;
}

export function Districts(props:Props) {
  const {coverage,rows,hidden,warehouses,toggle,clear,updated}=props;
  const first=rows[0]!, single=rows.length===1, ring=!!first.ring;
  const used=rows.filter(row=>row.hits.some(h=>h.live)).length;
  const common=first.hits.filter(h=>rows.every(row=>row.hits.some(hit=>hit.zone.id===h.zone.id)));
  const mixed=new Set(rows.map(row=>row.warehouse)).size>1;
  const detail=useRef<HTMLElement>(null);
  useLayoutEffect(()=>{detail.current!.scrollTop=0;enter(detail.current)},[rows]);
  function remove(zone:Route) {
    const ids=rows.map(row=>row.id);
    const implicit=rows.filter(row=>row.hits.some(h=>h.zone.id===zone.id && h.implicit)).map(row=>row.id);
    const name=single?'«'+first.name+'»':'выбранные территории ('+ids.length+')';
    const last=zone.active && !zone.include.length && !zone.polygon?.length &&
      (zone.districts||[]).every(id=>ids.includes(id));
    if (!confirm('Убрать '+name+' из рейса «'+zone.name+'» в черновике?'+
      (last?' Это последняя территория. Рейс будет выключен.':'')+
      (implicit.length?' В пределах исключения перестанут действовать текст и контур этого рейса.':''))) return;
    if (coverage.editAreas({remove:{zoneId:zone.id,ids,implicit}})) updated();
  }

  return <section id="dc-detail" ref={detail}>
    <div className="da-row">
      <strong id="dc-picked">{ring?'Зона доставки':'Выбрано · '+rows.length+(hidden?' · вне фильтра '+hidden:'')}</strong>
      <button type="button" className="da-route-link" id="dc-clear" onClick={clear}>Снять выбор</button>
    </div>
    <div id="dc-chosen">{rows.map(row=>{
      const title=row.region+' · '+row.name;
      return <button type="button" key={row.id} title={title} aria-label={'Убрать из выбора '+title}
        onClick={()=>toggle(row.id)}>{short(row)} ×</button>;
    })}</div>
    <div id="dc-links">
      {single && <>
        <strong>{first.name}</strong>
        <span className="da-note">{first.region}{!ring && ' · '+labels[first.status][0]}</span>
        {first.clipped && <span className="da-note">Настройки района действуют только за ЦКАД.</span>}
      </>}
      {!ring && <Parts {...props}/>}
      {mixed?<span className="da-warn">Выбраны районы разных складов. Проверьте склад рейса.</span>:
        !ring && !common.length && <span>Склад · {first.warehouse}</span>}
      {single && first.omitted.map(z=><Fragment key={z.id}>
        <span className="da-note">Исключено из «{z.name}»</span>
        <button type="button" className="da-route-link" onClick={()=>{
          if (coverage.editAreas({restore:{zoneId:z.id,id:first.id}})) updated();
        }}>Снять исключение</button>
      </Fragment>)}
      {common.map(h=>{
        const z=h.zone;
        const desc=[z.warehouse,days(z.days)||'Нет дней',h.simulated?'Пробный':!h.live?'Выключен':'',
          z.cutoff && 'до '+z.cutoff,coverage.feeLabel(z.price)].filter(Boolean);
        return <Fragment key={z.id}>
          <button type="button" className="da-route-link" onClick={()=>coverage.open(z.id)}>{z.name||'Новый маршрут'} →</button>
          <span>{single?desc.join(' · '):routeLabel(z)}</span>
          {single && <span className="da-note">{[reasons[h.reason],h.label,h.exception && 'Есть исключения'].filter(Boolean).join(' · ')}</span>}
          <QuickEdit key={JSON.stringify([z.warehouse,z.days,z.price,z.cutoff,z.active])} zone={z} coverage={coverage} warehouses={warehouses}/>
          {!ring && <button type="button" className="da-route-link dc-remove" title={z.name} onClick={()=>remove(z)}>Убрать из маршрута</button>}
        </Fragment>;
      })}
      {!single && used>0 && <span className="da-warn">С действующим рейсом · {used}. Проверьте пересечения.</span>}
    </div>
    {!ring && <Assignment key={coverage.splits().length} {...props}/>}
  </section>;
}
