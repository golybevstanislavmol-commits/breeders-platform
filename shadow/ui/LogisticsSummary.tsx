import { useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { blankRoute, type Draft } from './logisticsDraft';
import { byId as $, feeLabel, weekdays, type Route } from './logisticsModel';
import { enter } from './motion';

function review(z:Route) {
  const noZone = !z.districts?.length && !z.include.length && (z.polygon?.length ?? 0) < 3;
  const issues:string[] = [];
  if (!z.name) issues.push('Без названия');
  if (!z.days.length) issues.push('Нет дней');
  if (noZone) issues.push('Нет зоны');
  if (!z.active) issues.push('Выключен');
  if (Number.isNaN(z.price)) issues.push('Проверьте цену');
  if (z.omitDistricts?.length) issues.push('Исключено на карте · '+z.omitDistricts.length);
  if (z.pending || !z.polygon || (z.polygon.length && z.polygon.length < 3)) issues.push('Проверьте контур');
  return { ...z, issues, noZone };
}

type Row = ReturnType<typeof review>;
const metrics: [string, (row:Row)=>boolean][] = [
  ['Дни заданы', row => !!row.days.length], ['Без дней', row => !row.days.length],
  ['Без зоны', row => row.noZone], ['Выключено', row => !row.active],
  ['С тарифом', row => row.price != null && row.price > 0], ['Бесплатно', row => row.price == null || row.price === 0]
];

function comparePlan(model: Draft, rows: Row[]) {
  const key = (text:string) => text.trim().toLowerCase().replaceAll('ё', 'е').replace(/\s+/g, ' ').replace(/\s*\/\s*/g, '/');
  let total = 0, matched = 0, complete = 0;
  const plan = model.settings.regionalPlan.map(({ id, name, day, cities }) => {
    const row = rows.find(r => r.id === id);
    const included = new Set(row?.include.map(key));
    const excluded = new Set(row?.exclude.map(key));
    const issues: string[] = [];
    if (!row) issues.push('Рейс отсутствует');
    else {
      if (!row.active) issues.push('Рейс выключен');
      if (row.warehouse !== 'Москва') issues.push('Другой склад · ' + row.warehouse);
      if (!row.days.includes(day)) issues.push(row.days.length ? 'Другой день · ' + row.days.map(d => weekdays[d - 1]).join(', ') : 'Не заданы дни');
    }
    const scheduled = !issues.length;
    let ok = scheduled;
    const stops = cities.map(city => {
      const cityKey = key(city.rule), district = key(city.districtRule || ''), alias = key(city.aliasRule || '');
      const blocked = (rule:string) => excluded.has(rule) || excluded.has(rule.split('/').pop()!);
      const omitted = row?.omitDistricts;
      const limited = omitted?.length && (!model.coverage ||
        [city.rule,city.districtRule].some(rule => rule && model.coverage?.matches(rule,omitted)));
      const skipped = limited || blocked(cityKey) || (district && blocked(district)) || (alias && blocked(alias));
      const cityOK = (included.has(cityKey) || (alias && included.has(alias))) && !skipped;
      const districtOK = !district || included.has(district);
      total++;
      if (scheduled && cityOK && districtOK) matched++;
      else ok = false;
      let note = '';
      if (row) {
        if (limited) note = 'проверьте исключения на карте';
        else if (skipped) note = 'исключение';
        else if (!cityOK) note = 'нет правила города';
        else if (!districtOK) note = 'нет правила района';
      }
      return <span key={city.rule} className={note ? 'da-warn' : ''}>{city.name}{note && ' · '+note}</span>;
    });
    if (ok) complete++;
    const restore = () => model.add({
      ...blankRoute({name, warehouse:'Москва', days:[day]}),
      include:cities.flatMap(c=>[c.rule,c.districtRule,c.aliasRule].filter((s):s is string=>!!s))
    },id);
    return <div key={id} className="da-plan-row">
      <div className="da-plan-day">
        <b>{weekdays[day-1]} · №{id.split('-').pop()}</b>
        <span className={ok ? 'da-live' : 'da-warn'}>{issues.join(' · ') || (ok?'Совпадает':'Сверьте правила')}</span>
      </div>
      <div className="da-stops">{stops}</div>
      {row ? <button type="button" className="da-route-link" aria-label={'Открыть маршрут '+(row.name || id)}
        onClick={()=>model.open(id)}>Открыть →</button> :
        <button type="button" className="da-route-link" onClick={restore}>Вернуть рейс</button>}
    </div>;
  });
  return {plan, text:'Совпало направлений — '+complete+' из '+plan.length+', остановок — '+matched+' из '+total};
}

export function Summary({model}:{model:Draft}) {
  const rows = model.entries().map(review);
  const [selected,setSelected] = useState('');
  const summary = comparePlan(model,rows);
  const cards = model.warehouses.map(({label,value})=>{
    const group = rows.filter(row=>!value || row.warehouse===value);
    const options = [[label,()=>true] as [string,(r:Row)=>boolean],...metrics];
    return options.map(([title,accept],i)=>({
      id:label+'/'+i, title, name:i ? label+' · '+title : label, list:group.filter(accept)
    }));
  });
  const picked = cards.flat().find(option=>option.id===selected);
  const selection = picked?.list ?? rows.filter(row=>row.issues.length);
  const active = model.settings.config.enabled;
  useLayoutEffect(()=>{
    const issues = $('issues');
    const clear = () => setSelected('');
    issues.addEventListener('click',clear);
    return ()=>issues.removeEventListener('click',clear);
  },[]);
  useLayoutEffect(()=>{
    $('issues').hidden=!selected;
    const list = $('selection-list');
    list.scrollTop=0;
    enter(list);
  },[selected]);
  return <>
    {createPortal('Расчёт в магазине '+(active?'включён':'выключен'),$('store-status'))}
    {createPortal((model.dirty ? 'Показан черновик. ' : '') +
      (model.enabled !== active ? 'После сохранения расчёт будет ' + (model.enabled ? 'включён. ' : 'выключен. ') : '') +
      'Считаем все маршруты, включая выключенные. Если цена не указана или равна 0 ₽, доставка бесплатная. Нажмите на показатель, чтобы открыть список.',
      $('summary-note'))}
    {createPortal(cards.map(card=><div className="da-warehouse" key={card[0]!.id}>
      {card.map(option=><button type="button" key={option.id} aria-pressed={option.id===selected}
        disabled={!option.list.length} onClick={()=>setSelected(option.id)}>{option.title}<strong>{option.list.length}</strong></button>)}
    </div>),$('warehouses'))}
    {createPortal((picked?.name ?? 'Требуют внимания')+' · '+selection.length,$('selection'))}
    {createPortal(selection.length ? selection.map(row=>
      <div key={row.id} className="da-review">
        <button type="button" className="da-route-link" onClick={()=>model.open(row.id)}>{row.name || 'Новый маршрут'}</button>
        <span>{[row.warehouse,row.days.map(d=>weekdays[d-1]).join(', '),feeLabel(row.price)].filter(Boolean).join(' · ')}</span>
        {row.issues.length>0 && <b className="da-warn">{row.issues.join(' · ')}</b>}
      </div>) : <p className="da-note">Нет маршрутов по выбранному условию.</p>,$('selection-list'))}
    {createPortal(summary.text,$('matched'))}
    {createPortal(summary.plan,$('plan'))}
  </>;
}
