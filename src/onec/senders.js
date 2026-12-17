// Тип документа из OData не используется как произвольный путь запроса.
const transfers = ['Document_ЗаказНаПеремещение','Document_ПеремещениеТоваров'];
const purchases = ['Document_ЗаказПоставщику','Document_ПриобретениеТоваровУслуг','Document_ПоступлениеТоваровУслуг'];
const guid = /[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}/i;
const ref = value => String(value).match(guid)?.[0].toLowerCase().replace(/^0{8}-0000-0000-0000-0{12}$/,'');
const kind = row => String(row.Заказ_Type || '').split('.').pop();
async function senders(rows,meta,read,condition,log) {
  const sources = rows.filter(r=>Number(r.ПоступитBalance)!==0);
  const fields = name => meta.objects.find(o=>o.name===name)?.fields || [];
  async function lookup(name,ids,columns) {
    const keys = [...new Set(ids.filter(Boolean))], map = new Map();
    for(let i=0;i<keys.length;i+=10) {
      const group = keys.slice(i,i+10);
      try {
        const data = await read(name,['Ref_Key',...columns],condition(group,'Ref_Key'),10);
        for (const r of data) if(group.includes(ref(r.Ref_Key))) map.set(ref(r.Ref_Key),r);
      } catch(e) { log('lookup',{name,error:/^HTTP\d+$/.test(e.message)?e.message:'failed'}); }
    }
    return map;
  }
  for(const name of new Set(sources.map(kind))) {
    const subset=sources.filter(r=>kind(r)===name);
    const transfer=transfers.includes(name);
    const label=transfer?'Перемещение':purchases.includes(name)?'Закупка':'';
    const choices=transfer ? [['СкладОтправитель_Key','Catalog_Склады'],['СкладИсточник_Key','Catalog_Склады']] :
      [['Контрагент_Key','Catalog_Контрагенты'],['Партнер_Key','Catalog_Партнеры']];
    const available=choices.filter(([col])=>fields(name).includes(col));
    const ids=subset.map(r=>ref(r.Заказ));
    const docs=label && available.length ? await lookup(name,ids,available.map(([col])=>col)) : new Map();
    const resolved=new Set();
    for(const [col,catalog] of available) {
      const links=subset.map(r=>ref(docs.get(ref(r.Заказ))?.[col]));
      const names=await lookup(catalog,links,['Description']);
      subset.forEach((r,i)=>{
        const title=names.get(links[i])?.Description?.trim();
        if (!r.sender && title) {
          r.sender=(transfer?'Со склада · ':'Поставщик · ')+title;
          r.senderKey=catalog+links[i];
          resolved.add(r.senderKey);
        }
      });
    }
    log('sources',{type:/^Document_[а-яА-ЯёЁ0-9_]+$/.test(name)?name:'other',rows:subset.length,
      refs:new Set(ids.filter(Boolean)).size,docs:docs.size,fields:available.map(([col])=>col),
      linked:subset.filter(r=>r.sender).length,distinct:resolved.size,
      alternatives:fields(name).filter(f=>/Склад|Поставщик|Контрагент|Партнер/.test(f)).slice(0,12)});
    for(const r of subset) if(!r.sender) r.sender=label ? label+' · отправитель не определён' : 'Отправитель не определён';
  }
}
module.exports={senders};
