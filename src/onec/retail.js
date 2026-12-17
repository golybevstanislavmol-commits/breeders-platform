// Проверка возможности восстановить историю. Не сохраняем строки заказов и контакты.
const {filled,text}=require('./products');
const segment='Catalog_СегментыПартнеров', child=segment+'_ПартнерыПоСегменту';
const order='Document_ЗаказКлиента';
const retail=/розничн[а-яё]*\s+(?:клиент|покупател)|(?:клиент|покупател)[а-яё]*\s+розничн/i;
const hasPhone=value=>/(?:^|\D)(?:\+?7|8)?[\s(.-]*9\d{2}[\s).-]*\d{3}[\s.-]*\d{2}[\s.-]*\d{2}(?!\d)/.test(text(value));
function overlap(rows){
  const freq=new Map(), notes={same:0,conflict:0,oneField:0,multiple:0,missing:0,breeder:0,club:0,markedWithOne:0};
  const numbers=s=>new Set([...text(s).matchAll(/(?<!\d)(?:(?:\+?7|8)[\s(.-]*)?9\d{2}[\s).-]*\d{3}[\s.-]*\d{2}[\s.-]*\d{2}(?!\d)/g)]
    .map(m=>m[0].replace(/\D/g,'').slice(-10)));
  for(const r of rows){
    const c=numbers(r.Комментарий),d=numbers([r.АдресДоставки,r.ДополнительнаяИнформацияПоДоставке].join('\n'));
    const union=new Set([...c,...d]);
    const note=[r.Комментарий,r.ДополнительнаяИнформацияПоДоставке,r.ДополнительнаяИнформация].join(' ');
    const marker=/заводчик|питомник|бридер|breeder|kennel/i.test(note);
    if(marker)notes.breeder++;
    if(/лига\s*лап|ligalap|клуб\s+завод/i.test(note))notes.club++;
    if(!union.size)notes.missing++;
    else if(union.size>1){
      if(c.size===1&&d.size===1)notes.conflict++;
      else notes.multiple++;
    }else{
      if(marker)notes.markedWithOne++;
      if(c.size&&d.size)notes.same++;
      else notes.oneField++;
      const [n]=union;
      freq.set(n,(freq.get(n)||0)+1);
    }
  }
  return {...notes,distinct:freq.size,most:Math.max(0,...freq.values())};
}
function stats(rows){
  const count=fn=>rows.filter(fn).length;
  const unique=f=>new Set(rows.map(r=>r[f]).filter(filled)).size;
  const phone=rows.map(r=>Object.entries(r).filter(([f])=>/телефон/i.test(f)).some(([,v])=>hasPhone(v)));
  return {orders:rows.length,partners:unique('Партнер_Key'),counterparties:unique('Контрагент_Key'),
    agreements:unique('Соглашение_Key'),cards:unique('КартаЛояльности_Key'),withCard:count(r=>filled(r.КартаЛояльности_Key)),
    external:count(r=>filled(r.НомерПоДаннымКлиента)),uniqueExternal:unique('НомерПоДаннымКлиента'),
    contact:count(r=>filled(r.КонтактноеЛицо_Key)),recipient:count(r=>Object.keys(r).some(f=>/получател/i.test(f)&&filled(r[f]))),
    phone:phone.filter(Boolean).length,comments:count(r=>filled(r.Комментарий)),commentPhone:count(r=>hasPhone(r.Комментарий)),
    deliveryPhone:count(r=>hasPhone(r.АдресДоставки)||hasPhone(r.ДополнительнаяИнформацияПоДоставке)),
    extra:count(r=>r.ДополнительныеРеквизиты?.length>0)};
}
async function inspect(meta,read,condition,log){
  const fields=n=>meta.objects.find(o=>o.name===n)?.fields||[];
  const query=async(name,cols,filter,top,orderBy='',skip=0)=>{
    try{return await read(name,cols.filter(f=>fields(name).includes(f)),filter,top,orderBy,skip);}
    catch(e){log('unavailable',{name,reason:/^HTTP\d+$/.test(e.message)?e.message:'failed'});return null;}
  };
  const segs=await query(segment,['Ref_Key','Description','СпособФормирования','IsFolder','ПартнерыПоСегменту'],'DeletionMark eq false',100);
  const target=segs?.filter(r=>/заводчик/i.test(r.Description))||[];
  log('segments',{found:target.length,childFields:fields(child),fields:fields(segment).filter(k=>/Партнер|Группа|Формирован|Использ/.test(k))});
  for(const s of target){
    const direct=await query(child,['Ref_Key','Партнер_Key','LineNumber'],condition([s.Ref_Key],'Ref_Key'),1000);
    log('breeders',{manual:s.СпособФормирования==='ФормироватьВручную',folder:s.IsFolder,
      embedded:s.ПартнерыПоСегменту?.length,rows:direct?.length,partners:direct&&new Set(direct.filter(r=>r.Ref_Key===s.Ref_Key).map(r=>r.Партнер_Key).filter(filled)).size});
  }
  const who=['Партнер_Key','Контрагент_Key'];
  const candidates=fields(order).filter(f=>/телефон|получател|контактноеЛицо|карталоял|комментарий|адресдоставки|даннымклиента|дополнительн|адрес.*почт|идентификатор|внешн|интернет/i.test(f));
  log('orderFields',candidates);
  const filter='DeletionMark eq false and Posted eq true';
  const recent=await query(order,['Ref_Key',...who],filter,500,'Date desc');
  if(!recent?.length)return;
  const found=[new Set(),new Set()];
  for(const [j,name] of ['Catalog_Партнеры','Catalog_Контрагенты'].entries()){
    const keys=[...new Set(recent.map(r=>r[who[j]]).filter(filled))];
    const byName=await query(name,['Ref_Key','Description'],"DeletionMark eq false and (Description eq 'Розничный клиент' or Description eq 'Розничный покупатель')",100);
    for(const r of byName||[])if(retail.test(r.Description))found[j].add(r.Ref_Key);
    for(let i=0;i<Math.min(keys.length,150);i+=12){
      const rows=await query(name,['Ref_Key','Description'],condition(keys.slice(i,i+12),'Ref_Key'),12);
      if(!rows)break;
      for(const r of rows)if(retail.test(r.Description))found[j].add(r.Ref_Key);
    }
    log(name,{unique:keys.length,found:found[j].size,recent:recent.filter(r=>found[j].has(r[who[j]])).length});
  }
  const clauses=found.map((set,j)=>set.size?condition([...set].slice(0,8),who[j]):'').filter(Boolean);
  if(!clauses.length)return;
  const cols=['Ref_Key',...who,'Соглашение_Key','КартаЛояльности_Key','НомерПоДаннымКлиента','КонтактноеЛицо_Key',
    'ДополнительнаяИнформация','Комментарий','АдресДоставки','ДополнительнаяИнформацияПоДоставке','ДополнительныеРеквизиты',
    ...candidates.filter(f=>/телефон|получател/i.test(f)&&!/_Type$/.test(f))];
  const orders=await query(order,[...new Set(cols)],filter+' and ('+clauses.join(' or ')+')',500,'Date desc');
  if(orders?.every(r=>who.some((k,i)=>found[i].has(r[k]))))log('retail',{...stats(orders),...overlap(orders)});
}
module.exports={inspect,stats,overlap};
