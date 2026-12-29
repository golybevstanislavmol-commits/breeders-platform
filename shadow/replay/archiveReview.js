'use strict';
// group is a private in-memory array. Never copy it into the report.
function prepare(a,reader){
  const pending=[];
  if(!reader||!a?.refs?.size)return pending;
  const review=a.review={batches:0,done:0,failed:0,at:null,prices:[],movements:[]};
  const byId=new Map(a.sample.map(x=>[x.id,x]));
  function add(key,ids,limit){
    if(!reader[key])return;
    const selected=[...new Set(ids)].filter(id=>a.refs.has(id)&&byId.get(id)?.totalCents>0);
    for(let i=0;i<selected.length;i+=limit){
      const group=selected.slice(i,i+limit).map(id=>{
        const {totalCents,number}=byId.get(id);
        return {ref:a.refs.get(id),totalCents,number};
      });
      pending.push({key,group,review});
    }
  }
  const idsFor=key=>a.hints[key]?.ids||[];
  const positions=a.positions;
  add('prices',idsFor('SKU-01'),3);
  add('movements',[...positions.idsadjustment,...positions.idspartial,...positions.idsextra,
    ...idsFor('PAY-04'),...idsFor('PAY-06'),...idsFor('RET-03'),...idsFor('RET-07')],12);
  review.batches=pending.length;
  return pending;
}
async function run({key,group,review},reader,clock){
  try{
    const rows=await reader[key](group);
    if(rows.length!==group.length)throw Error('length');
    for(const [i,r] of rows.entries())review[key].push({...r,number:group[i].number});
    review.done++;
  }catch(error){
    review.failed++;
    throw error;
  }finally{review.at=new Date(clock()).toISOString()}
}
function stats(a){
  if(!a?.positions)return null;
  const {partial,extra,adjustment}=a.positions;
  const v=a.review;
  if(!v)return {partial,extra,adjustment};
  const {batches,done,failed,at,prices,movements:m}=v;
  const reasons={},types={};
  for(const x of m)if(x.reason)for(const name of x.types)types[name]=(types[name]||0)+1;
  for(const x of m)if(x.reason)reasons[x.reason]=(reasons[x.reason]||0)+1;
  return {partial,extra,adjustment,batches,done,failed,at,
    prices:prices.map(x=>[x.lines,x.confirmed,x.types]),read:m.length,reasons,types,
    checked:m.filter(x=>!x.reason).length,split:m.filter(x=>x.multiple).length,
    part:m.filter(x=>x.state==='partial').length,over:m.filter(x=>x.state==='extra').length,
    returns:m.filter(x=>x.returnDocument).length,corrections:m.filter(x=>x.adjustment).length};
}
function receipts(a){
  if(!a?.review)return [];
  const out=[];
  const {prices,movements}=a.review;
  for(const x of prices)if(x.confirmed)out.push([x.number,'price',x.confirmed,x.lines,x.types]);
  for(const key of ['returnDocument','adjustment','multiple','partial','extra']){
    const rows=movements.filter(x=>x[key]||x.state===key);
    for(const x of rows.slice(0,2))out.push([x.number,key,x.totalCents,x.paidCents,x.dueCents,
        x.operations.slice(0,4).map(o=>[o.kind,o.amountCents])]);
  }
  return out;
}
module.exports={prepare,run,stats,receipts};
