'use strict';

const {checkPack,ref,variant,zero}=require('../../onec/identity');
const {validDay}=require('../../delivery/runs');
const {ensure,timestamp}=require('./sku');

const priceKey='InformationRegister_ЦеныНоменклатуры25_RecordType';
const stockKeys=['ТоварыНаСкладах','ТоварыКОтгрузке','ЗапасыИПотребности']
  .map(name=>'AccumulationRegister_'+name+'/Balance');

// Only a local, complete OData export is accepted. Never dereference a
// continuation URL, a service root or any nested URL in the administrator input.
function complete(data){
  return data && typeof data==='object' && !Array.isArray(data) &&
    !['nextLink','@odata.nextLink','odata.nextLink','__next'].some(key=>data[key]!=null&&data[key]!=='');
}
function page(pages,name){
  const p=pages[name];
  ensure(complete(p)&&Array.isArray(p.value)&&p.value.every(r=>r&&typeof r==='object'&&!Array.isArray(r)),
    'Неполная таблица УТ · '+name);
  const counts=['@odata.count','odata.count'].filter(k=>Object.hasOwn(p,k));
  ensure(counts.length&&counts.every(k=>['number','string'].includes(typeof p[k])&&String(p[k])===String(p.value.length)),
    'Проверьте контрольное количество строк · '+name);
  return p.value;
}
function directory(pages,name){
  const entries=new Map();
  for(const row of page(pages,'Catalog_'+name)){
    const key=ref(row.Ref_Key);
    ensure(key&&!entries.has(key)&&row.DeletionMark===false&&row.IsFolder!==true,
      'Проверьте GUID, дубли и пометки удаления · '+name);
    entries.set(key,row);
  }
  return entries;
}
const labels=entries=>new Map([...entries].map(([key,row])=>[key,
  typeof row.Description==='string'?row.Description.trim().slice(0,140):'']));
const positive=v=>['number','string'].includes(typeof v)&&/^\d+(?:\.\d+)?$/.test(String(v))&&Number(v)>0;

function unpack(packet,products,cfg){
  const pages=packet.pages;
  ensure(complete(pages),'Нужны таблицы УТ без продолжения.');
  const types=directory(pages,'ВидыЦен');
  ensure(types.has(cfg.owner)&&types.has(cfg.breeder),'Не подтверждены оба настроенных вида цен.');
  const items=directory(pages,'Номенклатура');
  const packs=directory(pages,'УпаковкиЕдиницыИзмерения');
  const linked=products.map(p=>{
    const n=items.get(p.onec_ref),pack=packs.get(p.onec_pack);
    const baseUnit=ref(n?.ЕдиницаИзмерения_Key);
    ensure(n?.ТипНоменклатуры==='Товар'&&baseUnit&&
      typeof n.ИспользованиеХарактеристик==='string'&&n.ИспользованиеХарактеристик.trim()&&
      (n.ИспользованиеХарактеристик==='НеИспользовать'?variant(p.onec_variant)===zero:ref(p.onec_variant)),
      'Нет подтверждённой номенклатуры, характеристики или базовой единицы.');
    ensure(pack&&positive(pack.Числитель)&&positive(pack.Знаменатель)&&checkPack(p,pack),'Проверьте фасовку, владельца и коэффициент упаковки в УТ.');
    return {...p,baseUnit};
  });
  const locations=directory(pages,'Склады');
  const series=Array.from(directory(pages,'СерииНоменклатуры'),([id,s])=>{
    const expiry=typeof s.ГоденДо==='string'&&s.ГоденДо.slice(0,10);
    ensure(expiry>'0001-01-01'&&(validDay(s.ГоденДо)||Number.isFinite(timestamp(s.ГоденДо))),
      'Проверьте срок годности серии.');
    return {id,expiry};
  });
  return {products:linked,rows:page(pages,priceKey),warehouses:[...locations.keys()],series,
    names:{prices:labels(types),warehouses:labels(locations)},
    registers:stockKeys.map(name=>page(pages,name)),version:packet.version};
}
module.exports={complete,unpack};
