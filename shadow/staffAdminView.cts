'use strict';
import type { Row } from './serverTypes.cts';
const {html,frame,time,phoneMask,reactScreen}=require('./view.cts').helpers;
const {roles,active}=require('./staffRecords.cts');
const {normalize}=require('../src/onec/managerLinks');
const credential=(u: Row)=>u.staff_login||u.phone;
const enabledRoles=Object.fromEntries(Object.entries(roles).filter(([role])=>active(role)));
function employee(u: Row){
  return {id:u.id,name:u.name,role:u.role,roleTitle:roles[u.role],credential:credential(u),
    enabled:active(u.role),hasPassword:!!u.has_password,label:u.label,ref:u.manager_ref,version:u.version};
}
type StaffPage = {
  token: string; phoneNonce: string; q: string; creating: boolean; values?: Row | null;
  error?: string; notice?: Row | null; warehouses: Row[];
} & (
  {u?: undefined; creating: true} |
  {u?: undefined; creating: false; rows: Row[]; filter: string | null; issues?: Row[]} |
  {u: Row; rows: Row[]; results?: {ref: string; label: string}[]; totals: Row;
    events: { action: string; created_at: Date; author: string | null }[]; canSet: boolean; warehouse?: string}
);
function list({rows,filter,q,issues=[]}: { rows: Row[]; filter: string | null; q: string; issues?: Row[] }){
  const options={all:'Все сотрудники',...roles,unbound:'Без привязки 1С'};
  const key=Object.hasOwn(options,filter!)?filter:'all';
  const words=normalize(q).split(' '),digits=q.replace(/\D/g,'');
  const found=rows.filter((u: Row)=>key==='all'||u.role===key||key==='unbound'&&active(u.role)&&!u.manager_ref)
    .filter((u: Row)=>words.every((w: string)=>normalize([u.name,credential(u),u.label||u.manager_ref].join(' ')).includes(w))||
      digits.length>=3&&u.phone?.includes(digits.replace(/^8(?=\d{10}$)/,'7')));
  return {screen:'list',q,filter:key,options,rows:found.map(employee),
    issues:issues.map(({employee,note})=>({employee,note,name:rows.find((r: Row)=>r.id===employee)?.name}))};
}
function details({u,token,values,rows,q,results,totals,events,canSet,warehouse,warehouses}: { u?: Row | undefined; token: string; values?: Row | null; rows?: Row[]; q: string; results?: {ref:string; label:string}[]; totals?: Row; events?: Row[]; canSet?: boolean; warehouse?: string; warehouses: Row[] }){
  const form={token,roles:enabledRoles,values:values||{
    name:u?.name||'',role:u?.role||'manager',credential:u?credential(u):''}};
  if(!u)return {...form,screen:'new'};
  const byRef=new Map(rows!.filter((row: Row)=>row.manager_ref).map((row: Row)=>[row.manager_ref,row]));
  return {...form,screen:'card',user:employee(u),q,totals,canSet,warehouse,warehouses,
    events:events!.map(({action,created_at,author})=>({action,at:time(created_at),author})),
    recipients:rows!.filter((r: Row)=>active(r.role)&&r.id!==u.id&&r.has_password)
      .map((r: Row)=>({id:r.id,name:r.name,credential:credential(r)})),
    results:results?.slice(0,21).map(({ref,label}: { ref: string; label: string })=>{
      const other=byRef.get(ref);
      return {ref,label,related:other&&{id:other.id,name:other.name}};
    })};
}
function page(ctx: StaffPage){
  const data=ctx.creating||ctx.u?details(ctx):list(ctx);
  const body=reactScreen('staffAdmin',{data,error:ctx.error,notice:ctx.notice});
  return frame('Сотрудники',html`${body}${phoneMask(ctx.phoneNonce)}`,ctx.token,true,'admin',undefined,'account');
}
module.exports={page};
