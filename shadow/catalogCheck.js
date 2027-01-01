'use strict';
// Read an already published catalogue only. No sessions, products, XML
// strings, prices or rendered fragments leave this process.
const {setImmediate:yieldTurn}=require('node:timers/promises');
const {orderable,ready}=require('./catalog');
const search=require('./catalogSearch');
const {handle}=require('./storefront.mts');

async function check(source){
  if(!ready(source))return {ok:false,stage:'snapshot'};
  const snapshot=orderable(source);
  const manual=snapshot.products.filter(p=>p.manualPrice);
  const {xml,groups,total}=search.search(snapshot,'owner',{});
  const result={ok:true,xml,cards:total,manual:manual.length,manualWithMetadata:0,
    manualFilter:null,continuation:null};
  if(xml&&manual.length){
    // Prefer the most selective literal XML parameter or brand. Comparing
    // distinct cards also exercises the selected pack within variant groups.
    const byKey=new Map(groups.map(g=>[g.key,new Map(g.values.map(x=>[x.label,x]))]));
    let sample;
    for(const p of manual){
      const {brand,categories}=search.productNavigation(snapshot,p);
      const pairs=search.detailFeatures(snapshot,p);
      if(pairs.length||brand||categories.length)result.manualWithMetadata++;
      function consider(key,label){
        const option=byKey.get(key)?.get(label);
        if(option?.count&&(!sample||sample.option.count>option.count))sample={id:p.id,key,option};
      }
      for(const [label,value] of pairs)consider(search.detailKey(snapshot,label),value);
      if(brand)consider([...brand.params.keys()][0],brand.label);
      if(categories.length)consider([...categories[0].params.keys()][0],categories[0].label);
    }
    if(sample){
      const {id,key,option}=sample;
      result.manualFilter=true;
      for(const role of ['breeder','owner']){
        await yieldTurn();
        const selected=search.search(snapshot,role,{[key]:option.value},null,null,{withFacets:false});
        const found=selected.list.some(p=>p.id===id||p.variants?.some(v=>v.id===id));
        if(!selected.f[key]?.includes(option.value)||selected.total!==option.count||!found)
          result.ok=result.manualFilter=false;
      }
    }
  }
  const page=mode=>handle({snapshot,mode,query:new URLSearchParams({page:2}),profile:{role:'owner'},
    role:'owner',token:'local',send:(code,body)=>code===200?body:''});
  await yieldTurn();
  const more=page('more');
  if(more.includes('class="dc-grid" data-page="2"')){
    await yieldTurn();
    const full=page('list');
    const cards=more.slice(more.indexOf('>')+1,-6);
    result.fullBytes=Buffer.byteLength(full);
    result.moreBytes=Buffer.byteLength(more);
    result.continuation=full.includes(cards)&&!more.includes('dc-sheet')&&!more.includes('dc-search')&&
      result.moreBytes<result.fullBytes;
    if(!result.continuation)result.ok=false;
  }
  return result;
}
module.exports={check};
