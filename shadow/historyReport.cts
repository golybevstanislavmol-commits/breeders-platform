'use strict';
import type { HistoryEntry, HistoryIndex } from './serverTypes.cts';
const {ref}=require('../src/onec/identity');

// Calendar ranges are inclusive, just like the dates in the shared order list.
function period(query: string | URLSearchParams){
  const params=new URLSearchParams(query);
  for(const key of params.keys()){
    if(!['from','to','unassigned'].includes(key)||params.getAll(key).length!==1)return null;
  }
  const {unassigned,...dates}=Object.fromEntries(params);
  if(unassigned!==undefined&&!/^[1-9]\d{0,5}$/.test(unassigned))return null;
  if(!!dates.from!==!!dates.to||!require('./staffList.cts').read({filters:JSON.stringify(dates)},'orders'))return null;
  return {...dates,page:Number(unassigned||0)};
}
function presets(now=Date.now()){
  const today=require('./staffList.cts').dateKey(new Date(now));
  const monday=(new Date(today).getUTCDay()+6)%7;
  const first=today.slice(0,8)+'01';
  const shift=(day: string,offset: number)=>new Date(Date.parse(day)+offset*86400000).toISOString().slice(0,10);
  const last=shift(first,-1);
  return [
    {name:'Всё время'},
    {name:'Эта неделя',from:shift(today,-monday),to:today},
    {name:'Прошлая неделя',from:shift(today,-monday-7),to:shift(today,-monday-1)},
    {name:'Этот месяц',from:first,to:today},
    {name:'Прошлый месяц',from:last.slice(0,8)+'01',to:last}
  ];
}

// Count every visible order once. Only eligible sales contribute to turnover.
// The private reconciliation probe also verifies document totals by origin.
// Never combine distinct 1C users just because their displayed names match.
function summary(index: HistoryIndex,{from,to}: {from?:string; to?:string}={},unassigned?: HistoryEntry[]){
  const {dateKey}=require('./staffList.cts');
  const groups=new Map<string,{name:string;orders:number;documents:number;site:number;archive:number;total:number}>();
  const result={orders:0,withManager:0,archive:0,assigned:0,missing:0,archiveSales:0,siteSales:0,archiveTotal:0,total:0};
  for(const e of index.visible){
    if(from){
      const day=dateKey(e.date);
      if(day<from||day>to!)continue;
    }
    result.orders++;
    const archive=e.origin==='archive';
    const manager=ref(e.managerRef)||ref(archive?e.order?.managerRef:e.row?.order?.onec_manager_ref);
    const name=archive&&!manager?'':e.manager?.trim()||'';
    const staff=e.row?.order?.onec_manager_id;
    const key=!name?'unknown':manager||(staff!=null?'staff:'+staff:'name:'+name);
    if(!groups.has(key))groups.set(key,{name,orders:0,documents:0,site:0,archive:0,total:0});
    const row=groups.get(key)!;
    row.name||=name;
    row.orders++;
    if(name)result.withManager++;
    else unassigned?.push(e);
    if(archive){
      result.archive++;
      row.documents++;
      if(manager&&name)result.assigned++;
      else result.missing++;
    }
    if(!e.sale)continue;
    if(archive){row.archive++;result.archiveSales++;result.archiveTotal+=e.total}
    else{row.site++;result.siteSales++}
    result.total+=e.total;
    row.total+=e.total;
  }
  const rows=[...groups.values()];
  for(const row of rows)row.name||='Не указан';
  rows.sort((a,b)=>b.total-a.total||b.orders-a.orders||a.name.localeCompare(b.name,'ru'));
  return {...result,sales:result.siteSales+result.archiveSales,rows};
}
module.exports={summary,period,presets};
