'use strict';
const {html,frame,time,phoneMask,reactScreen}=require('./view').helpers;
const {roles,active}=require('./staffRecords');
const {normalize}=require('../src/onec/managerLinks');
const credential=u=>u.staff_login||u.phone;
const enabledRoles=Object.fromEntries(Object.entries(roles).filter(([role])=>active(role)));
function employee(u){
  return {id:u.id,name:u.name,role:u.role,roleTitle:roles[u.role],credential:credential(u),
    enabled:active(u.role),hasPassword:!!u.has_password,label:u.label,ref:u.manager_ref,version:u.version};
}
function list({rows,filter,q,issues=[]}){
  const options={all:'Все сотрудники',...roles,unbound:'Без привязки 1С'};
  const key=Object.hasOwn(options,filter)?filter:'all';
  const words=normalize(q).split(' '),digits=q.replace(/\D/g,'');
  const found=rows.filter(u=>key==='all'||u.role===key||key==='unbound'&&active(u.role)&&!u.manager_ref)
    .filter(u=>words.every(w=>normalize([u.name,credential(u),u.label||u.manager_ref].join(' ')).includes(w))||
      digits.length>=3&&u.phone?.includes(digits.replace(/^8(?=\d{10}$)/,'7')));
  return {screen:'list',q,filter:key,options,rows:found.map(employee),
    issues:issues.map(({employee,note})=>({employee,note,name:rows.find(r=>r.id===employee)?.name}))};
}
function details({u,token,values,rows,q,results,totals,events,canSet,warehouse,warehouses}){
  const form={token,roles:enabledRoles,values:values||{
    name:u?.name||'',role:u?.role||'manager',credential:u?credential(u):''}};
  if(!u)return {...form,screen:'new'};
  const byRef=new Map(rows.filter(row=>row.manager_ref).map(row=>[row.manager_ref,row]));
  return {...form,screen:'card',user:employee(u),q,totals,canSet,warehouse,warehouses,
    events:events.map(({action,created_at,author})=>({action,at:time(created_at),author})),
    recipients:rows.filter(r=>active(r.role)&&r.id!==u.id&&r.has_password)
      .map(r=>({id:r.id,name:r.name,credential:credential(r)})),
    results:results?.slice(0,21).map(({ref,label})=>{
      const other=byRef.get(ref);
      return {ref,label,related:other&&{id:other.id,name:other.name}};
    })};
}
function page(ctx){
  const data=ctx.creating||ctx.u?details(ctx):list(ctx);
  const body=reactScreen('staffAdmin',{data,error:ctx.error,notice:ctx.notice});
  return frame('Сотрудники',html`${body}${phoneMask(ctx.phoneNonce)}`,ctx.token,true,'admin',undefined,'account');
}
module.exports={page};
