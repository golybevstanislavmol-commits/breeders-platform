'use strict';

// One integer unit price for the card, cart, desk and order ledger.
// Pack identity is checked independently of the catalogue's numeric id.
function whole(cents){return Math.ceil(cents/100)*100}
function reduce(cents,percent){
  if(!Number.isSafeInteger(cents)||cents<1||!Number.isInteger(percent)||percent<1||percent>99)return cents;
  return Math.ceil(Math.ceil(cents/100)*(100-percent)/100)*100;
}
function active(store,now=Date.now()){
  const {campaigns}=require('./discountAdmin').read(store);
  return campaigns.filter(c=>c.stoppedAt==null&&c.start<=now&&now<c.end);
}
const indexes=new WeakMap();
function quote(campaigns,product,kind,channel){
  const {id,sku,pack,cents}=product;
  const plain={cents:whole(cents),percent:0};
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
function project(snapshot,campaigns,role){
  if(!campaigns?.length||!require('./catalog').ready(snapshot))return snapshot;
  const relevant=campaigns.filter(c=>c.roles.includes(role)&&c.channels.includes('shop'));
  if(!relevant.length)return snapshot;
  const stamp=JSON.stringify(relevant.map(c=>[c.id,c.start,c.end,c.name,c.percent,c.items]));
  let cache=snapshots.get(snapshot);
  if(!cache)snapshots.set(snapshot,cache=new Map());
  if(cache.get(role)?.stamp===stamp)return cache.get(role).value;
  const products=snapshot.products.map(p=>{
    const before=p[role],rate=quote(relevant,{...p,cents:before},role,'shop');
    if(!rate.percent)return p;
    return {...p,[role]:rate.cents,discount:{...rate,before}};
  });
  const value=require('./catalog').withPrices(snapshot,products);
  cache.set(role,{stamp,value});
  return value;
}
module.exports={whole,reduce,quote,active,project};
