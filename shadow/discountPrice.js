'use strict';

const {reduce,quote,staffPrice}=require('./discountRules.mts');
// The accepted line is the only authority on edits. An expired campaign
// need not be active, and a new campaign must not replace its identity.
function agreed(line){
  if(!line||line.manual||line.manualPrice||!Number.isSafeInteger(line.unit)||line.unit<=0)return;
  const percent=line.discountPercent||0;
  // Older imported prices without any source retain the legacy editor's
  // behaviour. Never infer a campaign from a difference in two amounts.
  if(!percent&&line.priceSource!=='catalog'&&line.manual!==false)return;
  const before=percent?Math.round(line.base_price*100):line.unit;
  if(percent&&(!Number.isInteger(percent)||percent<1||percent>99||
    !Number.isSafeInteger(before)||before<=line.unit||reduce(before,percent)!==line.unit))return;
  return {before,cents:line.unit,percent,...(percent&&line.campaignId&&{campaignId:line.campaignId})};
}
function record(line,rate){
  if(line.cash==null)line.sum=line.unit*line.qty;
  line.priceSource=line.manual?'manual':rate?.percent?'campaign':'catalog';
  if(line.priceSource==='campaign'){
    line.base_price=rate.before/100;
    line.discountPercent=rate.percent;
    if(rate.campaignId)line.campaignId=rate.campaignId;
  }
}
function active(store,now=Date.now()){
  const {campaigns}=require('./discountAdmin').read(store);
  return campaigns.filter(c=>c.stoppedAt==null&&c.start<=now&&now<c.end);
}
const snapshots=new WeakMap();
function project(snapshot,campaigns,role){
  if(!campaigns?.length||!require('./catalog').ready(snapshot))return snapshot;
  const staff=require('./roles').staff(role),scope=staff?'staff':role;
  const relevant=staff?campaigns:campaigns.filter(c=>c.roles.includes(role)&&c.channels.includes('shop'));
  if(!relevant.length)return snapshot;
  const stamp=JSON.stringify(relevant.map(c=>[c.id,c.start,c.end,c.name,c.percent,c.flag,c.roles,c.channels,c.items]));
  let cache=snapshots.get(snapshot);
  if(!cache)snapshots.set(snapshot,cache=new Map());
  if(cache.get(scope)?.stamp===stamp)return cache.get(scope).value;
  const ids=new Set(relevant.flatMap(c=>c.items.map(item=>item.id)));
  const products=snapshot.products.map(p=>{
    if(!ids.has(p.id))return p;
    if(staff)return staffPrice(relevant,p);
    const before=p[role],rate=quote(relevant,{...p,cents:before},role,'shop',true);
    if(!rate.percent)return p;
    return {...p,[role]:rate.cents,discount:{...rate,before}};
  });
  const value=require('./catalog').withPrices(snapshot,products);
  cache.set(scope,{stamp,value});
  return value;
}
module.exports={reduce,quote,active,project,agreed,record};
