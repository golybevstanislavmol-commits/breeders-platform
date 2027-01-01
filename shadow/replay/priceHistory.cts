'use strict';
import type {Read} from './types.cts';
import type {Order} from './archiveReview.cts';

const {guid}: import('./fieldReads.cts').FieldReads=require('./fieldReads.cts');
const filter=(ids: (string | null)[])=>ids.map(id=>"Ref_Key eq guid'"+id+"'").join(' or ');
const money=(x: unknown)=>['number','string'].includes(typeof x)&&/^\d{1,12}(?:\.\d{1,2}0*)?$/.test(String(x))?Math.round(Number(x)*100):null;
// An ID in an order is evidence of a price type. Only a configured V2
// mapping could tell which group may use it, never the label or amount.
async function inspectPrices(get: Read,orders: Order[]){
  const ids=orders.map(x=>guid(x.ref));
  if(!ids.length||ids.length>3||ids.includes(null)||ids.length!==new Set(ids).size)throw Error('price_id');
  const docs=await get('Document_ЗаказКлиента','Ref_Key,Number,Posted,DeletionMark,СуммаДокумента,Товары',filter(ids),ids.length);
  const seen=new Set<string | null>(),types=new Set<string>();
  const lines=orders.map(({ref,totalCents,number})=>{
    const matches=docs.filter(d=>guid(d.Ref_Key)===guid(ref));
    const doc=matches[0];
    if(matches.length!==1||!doc||!number||doc.Number!==number||doc.Posted!==true||doc.DeletionMark!==false||
        money(doc.СуммаДокумента)!==totalCents||doc['Товары@odata.nextLink']||doc['Товары@odata.nextLinkUrl']||
        !Array.isArray(doc.Товары)||!doc.Товары.length||doc.Товары.length>2000)return null;
    const active=(doc.Товары as Record<string,unknown>[]).filter(t=>t.Отменено===false);
    if(!active.length||active.reduce((n,t)=>n+(money(t.Сумма)??NaN),0)!==totalCents)return null;
    return active.map(t=>{
      if(!((money(t.Цена)??0)>0)||!guid(t.Номенклатура_Key)||!guid(t.Упаковка_Key))return null;
      const type=guid(t.ВидЦены_Key);
      if(type)types.add(type);
      return type;
    });
  });
  if(types.size>32)throw Error('price_count');
  if(types.size){
    const rows=await get('Catalog_ВидыЦен','Ref_Key,DeletionMark,IsFolder',filter([...types]),types.size);
    for(const x of rows){
      const id=guid(x.Ref_Key);
      if(!id||!types.has(id)||seen.has(id))throw Error('price_link');
      if(x.DeletionMark===false&&x.IsFolder===false)seen.add(id);
    }
  }
  return lines.map(list=>({lines:list?.length||0,confirmed:list?.filter(x=>seen.has(x)).length||0,
    types:new Set(list?.filter(x=>seen.has(x))).size}));
}
module.exports={inspectPrices};
