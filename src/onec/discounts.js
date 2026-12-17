// Проверка только на чтение. В логах нет названий соглашений, клиентов, номеров и цен заказов.
const {filled}=require('./products');
const breeder=/заводчик|питомник|бридер|breeder|kennel/i;
const brand=/klatz|клат[цзс]|клац/i;
const deal=/скид|нацен|маркетингов|промокод|лояльност|акци[яий]|бонус/i;
const countBy=(rows,k)=>new Set(rows.map(r=>r[k]).filter(filled)).size;
function summarize(lines) {
  const has=(p,k)=>Number(p[k])>0;
  const manual=p=>has(p,'СуммаРучнойСкидки')||has(p,'ПроцентРучнойСкидки');
  const auto=p=>has(p,'СуммаАвтоматическойСкидки')||has(p,'ПроцентАвтоматическойСкидки');
  const rates=k=>[...new Set(lines.map(p=>Number(p[k])).filter(n=>n>0&&n<=100))].sort((a,b)=>a-b).slice(0,20);
  return {lines:lines.length,items:countBy(lines,'Номенклатура_Key'),manual:lines.filter(manual).length,
    auto:lines.filter(auto).length,both:lines.filter(p=>manual(p)&&auto(p)).length,
    manualRates:rates('ПроцентРучнойСкидки'),autoRates:rates('ПроцентАвтоматическойСкидки'),
    priced:lines.filter(p=>has(p,'Цена')&&has(p,'Количество')&&filled(p.Сумма)).length,
    reduced:lines.filter(p=>p.Цена*p.КоличествоУпаковок-Number(p.Сумма)>0.01).length};
}
async function inspect(db,meta,items,read,log) {
  const get=name=>meta.objects.find(o=>o.name===name);
  const fields=name=>get(name)?.fields||[];
  const ids=new Set(items.map(p=>p.Ref_Key));
  const price='Catalog_ВидыЦен',agreement='Catalog_СоглашенияСКлиентами',order='Document_ЗаказКлиента';
  const sets=meta.objects.map(o=>o.name).filter(n=>deal.test(n)&&/^(Catalog|Document|InformationRegister|AccumulationRegister)_[^_]+$/.test(n));
  log('sets',sets.slice(0,32));
  log('functions',meta.functions.filter(n=>!/balance|остат/i.test(n)).slice(0,20));
  const columns=get(order)?.tables.find(t=>t.name==='Товары')?.fields||[];
  log('fields',{line:columns.filter(f=>deal.test(f)||/ВидЦены|Сумма|Цена|Количество/.test(f)),
    header:fields(order).filter(f=>deal.test(f)||/Соглашен/.test(f)),agreement:fields(agreement).filter(f=>deal.test(f)||/Сегмент|ВидЦен|Статус|Дата/.test(f))});
  const safe=async(name,cols,filter,top,sort)=>{
    try {return await read(name,cols.filter(f=>fields(name).includes(f)),filter,top,sort);}
    catch(e){log('error',{name,error:/^HTTP\d+$/.test(e.message)?e.message:'failed'});return [];}
  };
  const filter='DeletionMark eq false';
  const prices=await safe(price,['Ref_Key','Description'],filter,100);
  const marked=new Set(prices.filter(p=>breeder.test(p.Description)).map(p=>p.Ref_Key));
  const {rows:[saved]}=await db.query("SELECT value FROM settings WHERE key='klatz_audit'");
  const history=JSON.parse(saved.value).InformationRegister_ЦеныНоменклатуры25.data;
  const agreements=await safe(agreement,['Ref_Key','Description','ВидЦены_Key','Статус','ДатаНачалаДействия','ДатаОкончанияДействия'],filter,1500);
  const clubs=new Set(agreements.filter(a=>breeder.test(a.Description)||marked.has(a.ВидЦены_Key)).map(r=>r.Ref_Key));
  log('pricing',{prices:prices.length,marked:marked.size,markedItems:countBy(history.filter(p=>marked.has(p.ВидЦены_Key)),'Номенклатура_Key'),
    agreements:agreements.length,clubs:clubs.size,clubPriceTypes:countBy(agreements.filter(a=>clubs.has(a.Ref_Key)),'ВидЦены_Key')});
  for(const name of sets.filter(n=>/^Catalog_(Скидки|УсловияПредоставления|МаркетинговыеАкции|ВидыСкидок|ГруппыСкидок)|^Document_МаркетинговаяАкция/.test(n)).slice(0,6)){
    const o=get(name);
    log('columns '+name,{f:o.fields.filter(f=>/скид|вид|значен|процент|услов|статус|дата|действ|получат|сегмент|номенклатур/i.test(f)).slice(0,30),tables:o.tables.map(t=>t.name)});
    if(!o.fields.includes('Description'))continue;
    const rows=await safe(name,['Description','Ref_Key','IsFolder','Номенклатура_Key'],filter,1000);
    log('read '+name,{rows:rows.length,klatz:rows.filter(r=>brand.test(r.Description)).length,
      breeder:rows.filter(r=>breeder.test(r.Description)).length,direct:rows.filter(r=>ids.has(r.Номенклатура_Key)).length});
  }
  const docs=await safe(order,['Соглашение_Key','Товары','СкидкиНаценки','СкидкиРассчитаны'],filter+' and Posted eq true',250,'Date desc');
  const matches=docs.map(d=>({...d,lines:(d.Товары||[]).filter(p=>ids.has(p.Номенклатура_Key)&&!p.Отменено)})).filter(d=>d.lines.length);
  const lines=matches.flatMap(d=>d.lines);
  const club=matches.flatMap(d=>d.lines.filter(p=>clubs.has(d.Соглашение_Key)||marked.has(p.ВидЦены_Key)));
  log('orders',{checked:docs.length,matched:matches.length,agreementCount:countBy(matches,'Соглашение_Key'),
    agreementsFound:matches.filter(d=>agreements.some(a=>a.Ref_Key===d.Соглашение_Key)).length,
    discountTable:matches.filter(d=>d.СкидкиНаценки?.length).length,calculated:matches.filter(d=>d.СкидкиРассчитаны).length,
    types:countBy(lines,'ВидЦены_Key'),all:summarize(lines),club:summarize(club)});
}
module.exports={inspect,summarize};
