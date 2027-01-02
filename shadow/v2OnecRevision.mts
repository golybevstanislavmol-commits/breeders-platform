import {createRequire} from 'node:module';
import {isDeepStrictEqual} from 'node:util';
import type {Db,Order,OrderLine} from './v2Types.cts';

const require=createRequire(import.meta.url);
const {ref,variant,zero,lineKey}:{
  ref(v:unknown):string|null; variant(v:unknown):string|null; zero:string;
  lineKey(r:Row):string;
}=require('../src/onec/identity');

type Row=Record<string,unknown>;
type Product={
  id:number; sku:string|null; pack:string|null; brand:string; name:string; category:string|null;
  onec_ref:string; onec_variant:string|null; onec_pack:string; onec_units:number; onec_issue:string|null;
};
type Group={
  item:string; factor:number; vat:string; qty:number; sum:number; supply:number; lots:Map<string,number>;
};
type Revision={items:OrderLine[];goods:number;total:number};
const positive=(n:unknown):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>0;
function money(n:unknown){
  if(typeof n!=='number'||n<0||n>=1e12)return NaN;
  const cents=Math.round(n*100);
  return cents/100===n?cents:NaN;
}
function identity(item:unknown,pack:unknown,kind:unknown){
  return ref(item)&&ref(pack)&&variant(kind)&&
    lineKey({Номенклатура_Key:item,Упаковка_Key:pack,Характеристика_Key:kind});
}

// As in incomingItems, one V2 package may be split in UT by availability
// and lot. Resolve packages by their actual 1C references, never SKU/name.
function groupRows(doc:Row){
  const warehouse=ref(doc.Склад_Key),groups=new Map<string,Group>(),ids=new Set<string>();
  if(!warehouse||!Array.isArray(doc.Товары))return null;
  for(const t of doc.Товары as Row[]){
    const id=ref(t?.ИдентификаторСтроки),item=ref(t?.Номенклатура_Key);
    if(!id||ids.has(id)||!item||typeof t.Отменено!=='boolean'||ref(t.Склад_Key)!==warehouse)return null;
    ids.add(id);
    const key=identity(item,t.Упаковка_Key,t.Характеристика_Key);
    if(!key)return null;
    // UT can retain cancelled rows with the original amount and lot.
    if(t.Отменено)continue;
    const qty=t.КоличествоУпаковок,units=t.Количество,vat=ref(t.СтавкаНДС_Key);
    const mode=t.ВариантОбеспечения,lot=variant(t.Серия_Key);
    if(!positive(qty)||qty>999||!positive(units)||units%qty||units/qty>1000000||!vat||
      (mode!=='КОбеспечению'&&mode!=='Отгрузить'&&mode!=='СоСклада')||
      !lot||(lot===zero?(t.СтатусУказанияСерий??0)!==0:mode!=='Отгрузить'||t.СтатусУказанияСерий!==14)||
      (t.ТипНоменклатуры!=null&&t.ТипНоменклатуры!=='Товар'))return null;
    const price=money(t.Цена),sum=money(t.Сумма),tax=money(t.СуммаНДС);
    const manual=money(t.СуммаРучнойСкидки??0),automatic=money(t.СуммаАвтоматическойСкидки??0);
    if(!positive(price*qty)||!positive(sum)||sum!==money(t.СуммаСНДС)||!(tax<=sum)||
      price*qty-manual-automatic!==sum)return null;
    const g=groups.get(key)??{item,vat,factor:units/qty,qty:0,sum:0,supply:0,lots:new Map<string,number>()};
    if(g.vat!==vat||g.factor*qty!==units||g.qty+qty>999)return null;
    g.qty+=qty;
    g.sum+=sum;
    if(mode==='КОбеспечению')g.supply+=qty;
    if(lot!==zero)g.lots.set(lot,(g.lots.get(lot)??0)+qty);
    groups.set(key,g);
  }
  return groups.size?groups:null;
}

function service(p:Product){
  return [p.name,p.category].some(text=>text&&/(?:^|[^а-яёa-z])(?:доставка|услуга|услуги|delivery|service)(?:$|[^а-яёa-z])/iu.test(text));
}

// The caller validates the header, invoice, VAT rates and stock movements.
// Use the checked-out identity for existing packs even if no longer on sale.
// Only additions require an unambiguous local catalogue lookup.
export async function revisionItems(db:Db,order:Pick<Order,'items'|'fee_cents'>,previous:Row,remote:Row):Promise<Revision|null>{
  if(order.fee_cents!==0&&order.fee_cents!=='0'||!ref(previous.Валюта_Key)||
     ref(previous.Валюта_Key)!==ref(remote.Валюта_Key)||ref(previous.Склад_Key)!==ref(remote.Склад_Key)||
     remote.ЦенаВключаетНДС!==true||remote.СкидкиРассчитаны!==true)return null;
  for(const key of ['Партнер_Key','Контрагент_Key','Грузополучатель_Key','ТочкаДоставки_Key','АдресДоставки'])
    if(Object.hasOwn(previous,key)&&previous[key]!==remote[key])return null;
  const before=groupRows(previous),after=groupRows(remote);
  if(!before||!after||before.size!==order.items.length)return null;
  const saved=new Map<string,OrderLine>(),ids=new Set<number>();
  for(const old of order.items){
    if(!positive(old.id)||ids.has(old.id)||typeof old.packKey!=='string')return null;
    const [item,kind,pack,factor,...rest]=old.packKey.split('/');
    const key=identity(item,pack,kind),group=key&&before.get(key);
    if(!key||!group||rest.length||saved.has(key)||group.factor!==Number(factor)||
      group.qty!==old.qty||group.sum!==old.qty*old.unit)return null;
    saved.set(key,old);
    ids.add(old.id);
  }
  const additions=new Map<string,Product>();
  const refs=new Set<string>();
  for(const [key,g] of after)if(!saved.has(key))refs.add(g.item);
  if(refs.size){
    const {rows}=await db.query<Product>(`SELECT id,sku,brand,name,pack,category,
        onec_ref,onec_pack,onec_variant,onec_units,onec_issue
      FROM public.products WHERE onec_ref=ANY($1::uuid[]) ORDER BY id`,[[...refs]]);
    for(const p of rows){
      const key=identity(p.onec_ref,p.onec_pack,p.onec_variant);
      if(!key||!after.has(key)||saved.has(key))continue;
      if(additions.has(key)||!positive(p.id)||ids.has(p.id)||p.onec_issue!=null||
        p.onec_units!==after.get(key)!.factor||!p.name?.trim()||service(p))return null;
      ids.add(p.id);
      additions.set(key,p);
    }
  }
  const items:OrderLine[]=[];
  let goods=0;
  for(const [key,g] of after){
    const old=saved.get(key),p=additions.get(key),prior=before.get(key);
    // A ledger line has one integer price in kopecks. Never round the
    // order to fit a discount that cannot be represented by that price.
    const qty=g.qty,unit=g.sum/qty;
    if(!positive(unit)||prior&&g.factor!==prior.factor)return null;
    let item:OrderLine;
    if(old&&old.unit===unit){
      item={...old,qty};
      if(item.cash!=null)item.cash=g.sum;
    }else{
      if(!old&&!p)return null;
      const source=old??p!;
      item={id:source.id,brand:source.brand,name:source.name,sku:source.sku??'',pack:source.pack??'',
        packKey:old?.packKey??[p!.onec_ref,p!.onec_variant,p!.onec_pack,p!.onec_units].join('/'),
        unit,qty,price:unit/100,base:unit,manual:false};
    }
    if(old?.seriesChoice&&prior&&prior.qty===qty&&prior.supply===g.supply&&isDeepStrictEqual(prior.lots,g.lots))
      item.seriesChoice=old.seriesChoice;
    else delete item.seriesChoice;
    if(g.supply||item.seriesChoice)item.supply=g.supply;
    else delete item.supply;
    Object.assign(item,{sum:g.sum});
    items.push(item);
    goods+=g.sum;
  }
  const total=money(remote.СуммаДокумента);
  if(!positive(total)||goods!==total)return null;
  return {items:items.sort((a,b)=>a.id-b.id),goods,total};
}
