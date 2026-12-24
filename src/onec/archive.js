// Отдельный архив 1С. Не создаёт учётные записи, операции с баллами или заказы витрины.
const { read,condition }=require('./audit');
const { identify,numbers,phoneMatches }=require('./retail');
const { patterns,labels }=require('./commentStats');
const { text,filled }=require('./products');
const schema=require("./removal").schema+`
CREATE TABLE IF NOT EXISTS archive_contacts (
 id SERIAL PRIMARY KEY, phone TEXT NOT NULL UNIQUE,
 suspect BOOLEAN NOT NULL DEFAULT false, disposition TEXT NOT NULL DEFAULT 'pending',
 display_name TEXT NOT NULL DEFAULT '', kennel TEXT NOT NULL DEFAULT '',
 revision INT NOT NULL DEFAULT 0, reviewed_by INTEGER, reviewed_at timestamptz
);
ALTER TABLE archive_contacts
 ADD COLUMN IF NOT EXISTS city TEXT,
 ADD COLUMN IF NOT EXISTS address TEXT,
 ADD COLUMN IF NOT EXISTS breeds TEXT,
 ADD COLUMN IF NOT EXISTS email TEXT;
CREATE TABLE IF NOT EXISTS archive_groups (
 id SERIAL PRIMARY KEY, phones TEXT[] NOT NULL UNIQUE, roles JSONB NOT NULL DEFAULT '{}',
 revision INT NOT NULL DEFAULT 0, reviewed_by INTEGER, reviewed_at timestamptz
);
CREATE TABLE IF NOT EXISTS archive_orders (
 id SERIAL PRIMARY KEY, ref UUID UNIQUE NOT NULL, num TEXT NOT NULL, ordered TIMESTAMP NOT NULL,
 posted BOOLEAN NOT NULL, status TEXT NOT NULL, total NUMERIC NOT NULL, currency TEXT NOT NULL,
 phones TEXT[] NOT NULL, group_id INT REFERENCES archive_groups(id), data JSONB NOT NULL,
 imported_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 CHECK ((cardinality(phones)>1)=(group_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS archive_orders_phones ON archive_orders USING gin(phones);
CREATE INDEX IF NOT EXISTS archive_orders_groups ON archive_orders(group_id);
CREATE INDEX IF NOT EXISTS archive_orders_date ON archive_orders(ordered DESC);
CREATE TABLE IF NOT EXISTS archive_contact_addresses (
 contact_id INTEGER NOT NULL REFERENCES archive_contacts(id) ON DELETE CASCADE,
 source_order_id INTEGER PRIMARY KEY REFERENCES archive_orders(id) ON DELETE CASCADE,
 source_hash TEXT NOT NULL, city TEXT NOT NULL CHECK (length(city) BETWEEN 1 AND 80),
 street TEXT NOT NULL CHECK (length(street) BETWEEN 1 AND 200),
 flat TEXT NOT NULL DEFAULT '', entrance TEXT NOT NULL DEFAULT '', floor TEXT NOT NULL DEFAULT '',
 UNIQUE(contact_id,city,street,flat)
);
`;
const cols=['Ref_Key','Date','Number','Партнер_Key','Контрагент_Key','Posted','DeletionMark','Статус','Склад_Key',
  'СуммаДокумента','Валюта_Key','НомерПоДаннымКлиента','Комментарий','АдресДоставки','ДополнительнаяИнформацияПоДоставке','ДополнительнаяИнформация','Товары'];
function project(r){
  const note=text(r.Комментарий),address=text(r.АдресДоставки),delivery=text(r.ДополнительнаяИнформацияПоДоставке),extra=text(r.ДополнительнаяИнформация);
  const fields=[note,address,delivery,extra];
  const phones=[...new Set(fields.flatMap(v=>[...numbers(v)]))].map(n=>'+7'+n).sort();
  const service=new Set();
  for(const s of fields)for(const m of phoneMatches(s)){
    if(labels.service.test(s.slice(Math.max(0,m.index-55),m.index)))service.add('+7'+m[0].replace(/\D/g,'').slice(-10));
  }
  const name=note.match(patterns.patronymic)?.[0]||note.match(patterns.probableName)?.[0]||'';
  const kennel=note.match(/(?:питомник[ау]?|kennel|cattery)\s*[:=-]?\s*[«"“„]([^»"”\n]{2,70})[»"”]/iu)?.[1]||'';
  const lines=r.Товары.map(l=>({ref:l.Номенклатура_Key,packRef:l.Упаковка_Key,variantRef:l.Характеристика_Key,qty:l.Количество,pack:l.КоличествоУпаковок,
    price:l.Цена,amount:l.Сумма,vatTotal:l.СуммаСНДС,manual:l.СуммаРучнойСкидки,auto:l.СуммаАвтоматическойСкидки,
    cancelled:l.Отменено===true,supplyMode:text(l.ВариантОбеспечения),store:l.Склад_Key}));
  return {ref:r.Ref_Key,num:text(r.Number),ordered:r.Date,posted:r.Posted,status:text(r.Статус),total:r.СуммаДокумента,
    currency:text(r.Валюта_Key),phones,data:{note,address,delivery,extra,name,kennel,service:[...service],store:r.Склад_Key,lines}};
}
async function request(...args){
  for(let i=0;;i++){
    try {return await read(...args);}
    catch(e){
      if(i>=2||!(/^(HTTP5|HTTP429)/.test(e.message)||['TimeoutError','TypeError'].includes(e.name)))throw e;
      await new Promise(resolve=>setTimeout(resolve,1500*(i+1)));
    }
  }
}
async function dictionary(name,refs,fields,log){
  const keys=[...new Set(refs.filter(filled))],result=new Map();
  for(let i=0;i<keys.length;i+=12){
    const batch=keys.slice(i,i+12);
    const rows=await request(name,['Ref_Key',...fields],condition(batch,'Ref_Key'),12);
    for(const r of rows)if(batch.includes(r.Ref_Key))result.set(r.Ref_Key,r);
  }
  log('lookup',{name,requested:keys.length,found:result.size});
  return result;
}
async function fetchOrders(log){
  const name='Document_ЗаказКлиента';
  const {who,clauses,found}=await identify(()=>[],request,condition,()=>{});
  if(found.some(s=>s.size!==1))throw Error('identity');
  const customer='DeletionMark eq false and ('+clauses.join(' or ')+')';
  const [last]=await request(name,['Date'],customer,1,'Date desc');
  const until=String(last?.Date).slice(0,19);
  if(!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/.test(until))throw Error('date');
  const filter=customer+" and Date le datetime'"+until+"'";
  const docs=new Map();
  let top=120;
  for(;;){
    let batch;
    try{batch=await request(name,cols,filter,top,'Date,Ref_Key',docs.size);}
    catch(e){if(e.message==='size'&&top>1){top=Math.floor(top/2);continue;}throw e;}
    if(!batch.length)break;
    for(const r of batch){
      if(!r.Ref_Key||docs.has(r.Ref_Key)||r.DeletionMark!==false||!who.some((k,i)=>found[i].has(r[k]))||
        !Array.isArray(r.Товары)||r.СуммаДокумента==null||typeof r.Posted!=='boolean')throw Error('invalid-page');
      docs.set(r.Ref_Key,{...project(r),site:/^KM-\d+$/.test(r.НомерПоДаннымКлиента)});
    }
    if(docs.size%1200<batch.length)log('progress',{count:docs.size});
  }
  // Перед записью сверяем весь список документов в независимом проходе.
  const remaining=new Set(docs.keys());
  for(let skip=0;;){
    const rows=await request(name,['Ref_Key','Date','Posted','СуммаДокумента'],filter,2000,'Ref_Key desc',skip);
    if(!rows.length)break;
    for(const r of rows){
      const d=docs.get(r.Ref_Key);
      if(!remaining.delete(r.Ref_Key)||d.ordered!==r.Date||d.posted!==r.Posted||+d.total!==+r.СуммаДокумента)throw Error('changed');
    }
    skip+=rows.length;
  }
  if(remaining.size||docs.size<5001)throw Error('incomplete');
  // Контакты из комментария заказа сайта не должны создавать вторую историю по телефону.
  return [...docs.values()].filter(d=>!d.site);
}
async function enrich(orders,log){
  const lines=orders.flatMap(d=>d.data.lines);
  const products=await dictionary('Catalog_Номенклатура',lines.map(l=>l.ref),['Description','Артикул','Code'],log);
  const stores=await dictionary('Catalog_Склады',[...orders.map(d=>d.data.store),...lines.map(l=>l.store)],['Description'],log);
  const currencies=await dictionary('Catalog_Валюты',orders.map(d=>d.currency),['Description'],log)
    .catch(()=>new Map());
  const store=id=>stores.get(id)?.Description||(filled(id)?id:'');
  for(const d of orders){
    d.data.warehouse=store(d.data.store);
    d.currency=currencies.get(d.currency)?.Description||d.currency;
    for(const line of d.data.lines){
      const p=products.get(line.ref);
      line.name=text(p?.Description);line.sku=text(p?.Артикул);line.code=text(p?.Code);
      line.warehouse=store(line.store);
    }
  }
  return {lines:lines.length,unknown:lines.filter(l=>!l.name).length,currencies:new Set(orders.map(d=>d.currency)).size};
}
async function save(client,orders,daily=false){
  orders=await require("./removal").prepare(client,orders);
  if(daily){
    if(!orders.length)throw Error('empty');
    await client.query("UPDATE archive_orders SET posted=false WHERE posted AND NOT(ref=ANY($1::uuid[]))",[orders.map(o=>o.ref)]);
  }
  const contacts=new Map();
  for(const d of orders)for(const n of d.phones)contacts.set(n,!!contacts.get(n)||d.data.service.includes(n));

  await client.query(`INSERT INTO archive_contacts(phone,suspect)
    SELECT * FROM unnest($1::text[],$2::boolean[]) ON CONFLICT(phone) DO UPDATE SET suspect=excluded.suspect`,
    [[...contacts.keys()],[...contacts.values()]]);
  for(let i=0;i<orders.length;i+=150){
    const batch=JSON.stringify(orders.slice(i,i+150));
    await client.query(`INSERT INTO archive_groups(phones)
      SELECT DISTINCT phones FROM jsonb_to_recordset($1::jsonb) d(phones text[])
      WHERE cardinality(phones)>1 ON CONFLICT DO NOTHING`,[batch]);
    await client.query(`INSERT INTO archive_orders(ref,num,ordered,posted,status,total,currency,phones,group_id,data)
      SELECT d.ref,d.num,d.ordered,d.posted,d.status,d.total,d.currency,d.phones,g.id,d.data
      FROM jsonb_to_recordset($1::jsonb) d(ref uuid,num text,ordered timestamp,posted boolean,status text,total numeric,currency text,phones text[],data jsonb)
      LEFT JOIN archive_groups g USING(phones)
      ON CONFLICT(ref) DO ${daily?`UPDATE SET num=excluded.num,ordered=excluded.ordered,
      posted=excluded.posted,status=excluded.status,total=excluded.total,currency=excluded.currency,
      phones=excluded.phones,group_id=excluded.group_id,data=excluded.data,imported_at=now()
      WHERE (archive_orders.num,archive_orders.ordered,archive_orders.posted,archive_orders.status,archive_orders.total,archive_orders.currency,archive_orders.phones,archive_orders.data)
      IS DISTINCT FROM (excluded.num,excluded.ordered,excluded.posted,excluded.status,excluded.total,excluded.currency,excluded.phones,excluded.data)`:'NOTHING'}`,[batch]);
  }
  const {rows:[result]}=await client.query(`SELECT count(*)::int AS orders,
    count(*) FILTER(WHERE posted)::int AS posted, count(*) FILTER(WHERE cardinality(phones)=0)::int AS missing,
    count(*) FILTER(WHERE cardinality(phones)=1)::int AS single,count(group_id)::int AS multiple,
    count(distinct group_id)::int AS groups,(SELECT count(*)::int FROM archive_contacts) AS contacts,
    (SELECT count(*)::int FROM archive_contacts WHERE suspect) AS suspect,
    coalesce(sum(jsonb_array_length(data->'lines')),0)::int AS lines FROM archive_orders`);
  if(daily){
    const checked=await client.query('SELECT count(*) FROM archive_orders WHERE ref=ANY($1::uuid[])',[orders.map(d=>d.ref)]);
    if(+checked.rows[0].count!==orders.length)throw Error('verify');
    return result;
  }
  if(result.orders!==orders.length||result.contacts!==contacts.size||result.lines!==orders.reduce((s,d)=>s+d.data.lines.length,0))throw Error('verify');
  return result;
}
async function startup(pool){
  const run=process.env.ONEC_RETAIL_IMPORT;
  if(!/^v[0-9]{1,3}$/.test(run||''))return;
  const key='archive_import_'+run;
  const log=(event,counts)=>console.log('archive-import',run,event,JSON.stringify(counts));
  const claim=await pool.query("INSERT INTO settings(key,value) VALUES ($1,'running') ON CONFLICT DO NOTHING",[key]);
  if(!claim.rowCount)return;
  let stage='fetch';
  try{
    log('start',{});
    const docs=await fetchOrders(log);
    stage='catalog';
    log('verified',{orders:docs.length});
    const coverage=await enrich(docs,log);
    stage='write';
    const client=await pool.connect();
    try{
      await client.query('BEGIN');
      const counts=await save(client,docs);
      await client.query("UPDATE settings SET value='complete',updated_at=now() WHERE key=$1",[key]);
      await client.query('COMMIT');
      log('saved',{...coverage,...counts});
    }catch(e){await client.query('ROLLBACK');throw e;}
    finally{client.release();}
  }catch(e){
    log('failed',{stage,reason:/^(HTTP\d{3}|identity|date|format|size|invalid-page|changed|incomplete|verify|no-contacts)$/.test(e.message)?e.message:'failed'});
    await pool.query("UPDATE settings SET value='failed',updated_at=now() WHERE key=$1",[key]);
  }
}
module.exports={fetchOrders,enrich,dictionary,schema,project,save,startup};
