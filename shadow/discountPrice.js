'use strict';

// Prices stay in integer kopecks from the card to the order ledger.
// Pack identity is checked independently of the catalogue's numeric id.
function reduce(cents,percent){
  if(!Number.isSafeInteger(cents)||cents<1||!Number.isInteger(percent)||percent<1||percent>99)return cents;
  return Math.max(1,Math.round(cents*(100-percent)/100));
}
function active(store,now=Date.now()){
  const {campaigns}=require('./discountAdmin').read(store);
  return campaigns.filter(c=>c.stoppedAt==null&&c.start<=now&&now<c.end);
}
const indexes=new WeakMap();
function quote(campaigns,product,kind,channel){
  const {id,sku,pack,cents}=product;
  const plain={cents,percent:0};
  if(!campaigns?.length||!(cents>0))return plain;
  let index=indexes.get(campaigns);
  if(!index){
    index=new Map();
    for(const campaign of campaigns){
      for(const item of campaign.items){
        if(!index.has(item.id))index.set(item.id,[]);
        index.get(item.id).push({item,campaign});
      }
    }
    indexes.set(campaigns,index);
  }
  let best;
  for(const {item,campaign:c} of index.get(id)||[]){
    if(c.percent<=(best?.percent||0)||item.sku!==sku||item.pack!==(pack||'')||
       !c.roles.includes(kind)||!c.channels.includes(channel))continue;
    best=c;
  }
  if(!best)return plain;
  const discounted=reduce(cents,best.percent);
  if(discounted===plain.cents)return plain;
  const {percent,start,end,name}=best;
  return {cents:discounted,percent,start,end,name};
}
const snapshots=new WeakMap();
// In the staff catalogue each channel and role is quoted independently.
// Merge only identical outcomes, keeping the exact eligibility of each.
function staffPrice(campaigns,p){
  const offers=new Map();
  for(const kind of ['owner','breeder']){
    const before=p[kind];
    for(const channel of ['shop','desk']){
      const rate=quote(campaigns,{...p,cents:before},kind,channel);
      if(!rate.percent)continue;
      const key=JSON.stringify([before,rate]);
      if(!offers.has(key))offers.set(key,{...rate,before,shop:[],desk:[]});
      offers.get(key)[channel].push(kind);
    }
  }
  if(!offers.size)return p;
  const rates=[...offers.values()].sort((a,b)=>a.cents-b.cents||b.percent-a.percent);
  const best=rates[0],conditional=best.shop.length+best.desk.length!==4;
  return {...p,owner:best.cents,breeder:best.cents,discount:{...best,rates,conditional}};
}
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
