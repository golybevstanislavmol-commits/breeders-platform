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
  const agreements=await safe(agreement,['Ref_Key','Description','ВидЦен_Key','СегментПартнеров_Key','ПроцентРучнойСкидки','ИндивидуальныйВидЦены_Key','Статус','ДатаНачалаДействия','ДатаОкончанияДействия'],filter,1500);
  const clubs=new Set(agreements.filter(a=>breeder.test(a.Description)||marked.has(a.ВидЦен_Key)).map(r=>r.Ref_Key));
  log('pricing',{prices:prices.length,marked:marked.size,markedItems:countBy(history.filter(p=>marked.has(p.ВидЦены_Key)),'Номенклатура_Key'),
    agreements:agreements.length,clubs:clubs.size,clubPriceTypes:countBy(agreements.filter(a=>clubs.has(a.Ref_Key)),'ВидЦен_Key')});
  for(const name of sets.filter(n=>/^Catalog_(Скидки|УсловияПредоставления|МаркетинговыеАкции|ВидыСкидок|ГруппыСкидок)|^Document_МаркетинговаяАкция/.test(n)).slice(0,6)){
    const o=get(name);
    log('columns '+name,{f:o.fields.filter(f=>/скид|вид|значен|процент|услов|статус|дата|действ|получат|сегмент|номенклатур/i.test(f)).slice(0,30),tables:o.tables.map(t=>t.name)});
    if(!o.fields.includes('Description'))continue;
    const rows=await safe(name,['Description','Ref_Key','IsFolder','Номенклатура_Key'],filter,1000);
    log('read '+name,{rows:rows.length,klatz:rows.filter(r=>brand.test(r.Description)).length,
      breeder:rows.filter(r=>breeder.test(r.Description)).length,direct:rows.filter(r=>ids.has(r.Номенклатура_Key)).length});
  }
  const docs=await safe(order,['Партнер_Key','Соглашение_Key','Товары','СкидкиНаценки','СкидкиРассчитаны'],filter+' and Posted eq true',250,'Date desc');
  const matches=docs.map(d=>({...d,lines:(d.Товары||[]).filter(p=>ids.has(p.Номенклатура_Key)&&!p.Отменено)})).filter(d=>d.lines.length);
  const lines=matches.flatMap(d=>d.lines);
  const club=matches.flatMap(d=>d.lines.filter(p=>clubs.has(d.Соглашение_Key)||marked.has(p.ВидЦены_Key)));
  const ruleName='Catalog_СкидкиНаценки';
  const enumVal=s=>typeof s==='string' && /^[А-Яа-яЁё]{1,60}$/.test(s)?s:null;
  const rules=await safe(ruleName,['Ref_Key','Description','IsFolder','ЗначениеСкидкиНаценки','СпособПримененияСкидки',
    'ВариантОтбораНоменклатуры','СегментНоменклатурыОграничения_Key','УсловияПредоставления','ЦеновыеГруппы',
    'ПериодДействия','КоличествоПериодовДействия','ВидЦены_Key','СпособПредоставления','Управляемая','УстановленДополнительныйОтбор','Parent_Key'],filter,500);
  const target=rules.filter(r=>brand.test(r.Description));
  const discounts=get(order).tables.find(t=>t.name==='СкидкиНаценки')?.fields||[];
  const auto=matches.filter(d=>d.lines.some(p=>Number(p.СуммаАвтоматическойСкидки)>0));
  const ruleIds=d=>(d.СкидкиНаценки||[]).flatMap(row=>Object.entries(row)
    .filter(([k,v])=>k.endsWith('_Key')&&rules.some(r=>r.Ref_Key===v)).map(([,v])=>v));
  log('breakdown',{discounts,autoDocs:auto.length,namedDocs:auto.filter(d=>ruleIds(d).some(id=>target.some(t=>t.Ref_Key===id))).length,
    only:auto.filter(d=>d.Товары.every(p=>ids.has(p.Номенклатура_Key))).length,
    actualRules:[...new Set(auto.flatMap(ruleIds))].map(id=>Number(rules.find(r=>r.Ref_Key===id)?.ЗначениеСкидкиНаценки)),
    article:auto.flatMap(d=>d.lines.filter(p=>+p.СуммаАвтоматическойСкидки>0).map(p=>items.find(i=>i.Ref_Key===p.Номенклатура_Key)?.Артикул)).filter(s=>/^\d{1,10}$/.test(s)).slice(0,5)});
  log('ruleFields',fields(ruleName));
  const segments=meta.objects.filter(o=>/^Catalog_Сегменты(Номенклатуры|Партнеров)$|^InformationRegister_(СоставСегмент|.*Действия)/.test(o.name));
  log('segments',segments.map(o=>o.name).slice(0,20));
  const bySegment=new Set();
  for(const s of segments.filter(s=>s.name.startsWith('Catalog_'))){
    const rows=await safe(s.name,['Description','Ref_Key'],filter,1000);
    const found=rows.filter(r=>breeder.test(r.Description));
    if(s.name.endsWith('Партнеров')) for(const r of found)bySegment.add(r.Ref_Key);
    log(s.name,{rows:rows.length,brand:rows.filter(r=>brand.test(r.Description)).length,club:found.length,
      target:rows.filter(r=>target.some(t=>t.СегментНоменклатурыОграничения_Key===r.Ref_Key)).length});
  }
  for(const r of target) {
    log('target',{folder:r.IsFolder,rate:Number(r.ЗначениеСкидкиНаценки),method:enumVal(r.СпособПримененияСкидки),
      mode:enumVal(r.СпособПредоставления),managed:r.Управляемая,
      selection:enumVal(r.ВариантОтбораНоменклатуры),segment:filled(r.СегментНоменклатурыОграничения_Key),
      requirements:r.УсловияПредоставления?.length,groups:r.ЦеновыеГруппы?.length,price:filled(r.ВидЦены_Key),
      duration:enumVal(r.ПериодДействия),periods:Number(r.КоличествоПериодовДействия),
      labelDates:r.Description.match(/\d{1,2}[./]\d{1,2}(?:[./]\d{2,4})?/g),labelRates:r.Description.match(/\d+\s*%/g)});
  }
  const inUse=agreements.filter(a=>matches.some(d=>d.Соглашение_Key===a.Ref_Key));
  log('agreements',{breederSegments:agreements.filter(a=>bySegment.has(a.СегментПартнеров_Key)).length,
    usedBreeder:inUse.filter(a=>bySegment.has(a.СегментПартнеров_Key)).length,
    usedBase:inUse.filter(a=>filled(a.ВидЦен_Key)).length,manual:inUse.filter(a=>a.ПроцентРучнойСкидки>0).length,
    usedTypes:countBy(inUse,'ВидЦен_Key'),individual:inUse.filter(a=>filled(a.ИндивидуальныйВидЦены_Key)).length});
  const seg='Catalog_СегментыПартнеров';
  const reg=meta.objects.filter(o=>/сегмент/i.test(o.name)&&/партнер/i.test(o.name));
  log('membership',reg.map(o=>[o.name,[...o.fields,...o.tables.flatMap(t=>t.fields)].filter(f=>/^(Партнер|Сегмент|Владелец|Участник|СпособФормирования)/.test(f)).slice(0,8)]).slice(0,15));
  log('identifiers',{partner:fields('Catalog_Партнеры').filter(f=>/сегмент|групп|категор/i.test(f)),link:columns.filter(f=>/связ/i.test(f))});
  const members=new Set();
  if(bySegment.size){
    const where=require('./audit').condition([...bySegment],'Ref_Key');
    const chosen=await safe(seg,['Ref_Key','ПартнерыПоСегменту'],where,10);
    for(const s of chosen.filter(s=>bySegment.has(s.Ref_Key))) {
      for(const row of s.ПартнерыПоСегменту||[]) if(filled(row.Партнер_Key)) members.add(row.Партнер_Key);
    }
    const selected=[...members].slice(0,100);
    const historyDocs=[];
    for(let i=0;i<selected.length;i+=10){
      const idsBatch=selected.slice(i,i+10);
      const subset=await safe(order,['Партнер_Key','Соглашение_Key','Товары','СкидкиРассчитаны','СкидкиНаценки'],
        filter+' and Posted eq true and ('+require('./audit').condition(idsBatch,'Партнер_Key')+')',50,'Date desc');
      for(const d of subset.filter(d=>members.has(d.Партнер_Key))){
        const lines=(d.Товары||[]).filter(p=>ids.has(p.Номенклатура_Key)&&!p.Отменено);
        if(lines.length)historyDocs.push({...d,lines});
      }
    }
    const used=historyDocs.flatMap(d=>d.lines);
    const typeIds=new Set(used.map(p=>p.ВидЦены_Key).filter(filled));
    const segmentsUsed=agreements.filter(a=>historyDocs.some(d=>d.Соглашение_Key===a.Ref_Key));
    const named=historyDocs.flatMap(d=>d.lines.filter(p=>p.КлючСвязи!=null&&(d.СкидкиНаценки||[]).some(x=>
      p.КлючСвязи===x.КлючСвязи&&target.some(t=>t.Ref_Key===x.СкидкаНаценка_Key))));
    log('clubStudy',{segments:chosen.length,members:members.size,checked:selected.length,docs:historyDocs.length,
      clients:countBy(historyDocs,'Партнер_Key'),calculated:historyDocs.filter(d=>d.СкидкиРассчитаны).length,
      agreements:segmentsUsed.length,priceTypes:typeIds.size,namedLines:named.length,stats:summarize(used),
      priceLabels:prices.filter(p=>typeIds.has(p.Ref_Key)).map(p=>p.Description.match(/розни[а-я]+|опт[а-я]*|ррц|мрц|дилер[а-я]*|базов[а-я]+|дистриб[а-я]*|клуб[а-я]*/ig)),
      byRule:historyDocs.flatMap(ruleIds).length});
  }
  const customerDocs=matches.filter(d=>members.has(d.Партнер_Key));
  log('segmentOrders',{members:members.size,docs:customerDocs.length,...summarize(customerDocs.flatMap(d=>d.lines))});
  const autoRuleIds=auto.flatMap(ruleIds);
  const partnerRows=await safe(seg,['Description','СпособФормирования'],filter,100);
  log('labels',partnerRows.filter(r=>breeder.test(r.Description)).map(r=>({terms:r.Description.match(/заводчик[а-я]*|питомник[а-я]*|бридер[а-я]*|breeder|kennel/ig),mode:enumVal(r.СпособФормирования)})));
  for(const r of rules.filter(r=>autoRuleIds.includes(r.Ref_Key)||target.includes(r))) {
    const related=auto.filter(d=>ruleIds(d).includes(r.Ref_Key));
    const exact=related.flatMap(d=>(d.СкидкиНаценки||[]).filter(x=>x.СкидкаНаценка_Key===r.Ref_Key&&d.lines.some(p=>p.КлючСвязи!=null&&p.КлючСвязи===x.КлючСвязи&&p.СуммаАвтоматическойСкидки>0)));
    log('link',{target:target.includes(r),linked:exact.length,managed:r.Управляемая,filter:r.УстановленДополнительныйОтбор,
      docCount:related.length,onlyRule:related.filter(d=>new Set(ruleIds(d)).size===1).length,
      breeder:breeder.test(r.Description),percent:Number(r.ЗначениеСкидкиНаценки),method:enumVal(r.СпособПредоставления),
      type:enumVal(r.ВариантОтбораНоменклатуры),parent:target.some(t=>t.Parent_Key===r.Ref_Key||r.Parent_Key===t.Ref_Key),
      labelTerms:r.Description.match(/акци[яий]|постоянн[а-я]+|персональн[а-я]+|опт[а-я]*|розничн[а-я]*|все товары|корм[а-я]*|первый заказ|заводчик[а-я]*|промо|[0-9]+%/ig)?.slice(0,6)});
  }
  const events='Catalog_МаркетинговыеМероприятия';
  if(get(events)){
    const rows=await safe(events,['Ref_Key','Description'],filter,1000);
    log('events',{read:rows.length,klatz:rows.filter(r=>brand.test(r.Description)).length});
  }
  log('orders',{checked:docs.length,matched:matches.length,agreementCount:countBy(matches,'Соглашение_Key'),
    agreementsFound:matches.filter(d=>agreements.some(a=>a.Ref_Key===d.Соглашение_Key)).length,
    discountTable:matches.filter(d=>d.СкидкиНаценки?.length).length,calculated:matches.filter(d=>d.СкидкиРассчитаны).length,
    types:countBy(lines,'ВидЦены_Key'),all:summarize(lines),club:summarize(club)});
}
module.exports={inspect,summarize};
