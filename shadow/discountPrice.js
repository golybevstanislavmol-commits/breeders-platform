'use strict';

const {reduce,quote,staffPrice}=require('./discountRules.mts');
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
  const stamp=JSON.stringify(relevant.map(c=>[c.id,c.start,c.end,c.name,c.percent,c.roles,c.channels,c.items]));
  let cache=snapshots.get(snapshot);
  if(!cache)snapshots.set(snapshot,cache=new Map());
  if(cache.get(scope)?.stamp===stamp)return cache.get(scope).value;
  const ids=new Set(relevant.flatMap(c=>c.items.map(item=>item.id)));
  const products=snapshot.products.map(p=>{
    if(!ids.has(p.id))return p;
    if(staff)return staffPrice(relevant,p);
    const before=p[role],rate=quote(relevant,{...p,cents:before},role,'shop');
    if(!rate.percent)return p;
    return {...p,[role]:rate.cents,discount:{...rate,before}};
  });
  const value=require('./catalog').withPrices(snapshot,products);
  cache.set(scope,{stamp,value});
  return value;
}
module.exports={reduce,quote,active,project};
