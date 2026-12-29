'use strict';

const {ref,zero,stockKey}=require('../../onec/identity');
const {free}=require('../../onec/seriesStock');
const {registers}=require('../../onec/stockRegisters');
const {snapshot:combine}=require('../../onec/stockSnapshot');
const {validDay}=require('../../delivery/runs');
const {ensure,integer,supply}=require('./sku');

// The composite dimension in ЗапасыИПотребности can be a typed 1C link.
// Never accept a link to a different directory just because it includes a GUID.
function store(value){
  const typed=typeof value==='string'&&value.match(/^(?:StandardODATA\.)?Catalog_Склады\(guid'([0-9a-f-]+)'\)$/iu);
  return ref(typed?typed[1]:value);
}
const dimension=r=>stockKey(r)+'/'+r.Склад_Key;
function verify(parts,products,warehouses,sparse){
  const expected=new Set();
  for(const p of products)for(const wh of warehouses.keys())expected.add([p.onec_ref,p.onec_variant||zero,wh].join('/'));
  const lots=new Map(),picked=new Set(),absent=new Set();
  for(const [i,part] of parts.entries()){
    const seen=new Set();
    for(const row of part){
      const key=dimension(row);
      ensure(expected.has(key)&&row.Назначение_Key===zero,'Неизвестная характеристика или обособленный запас.');
      seen.add(key);
      const valid=v=>Number.isSafeInteger(v)&&v>=0;
      if(i===2){
        ensure(!absent.has(key)||(!picked.has(key)&&row.РезервироватьНаСкладеBalance===0),
          'В регистре отгрузки нет строки по сборке или резерву.');
        ensure(valid(row.ВНаличииBalance)&&valid(row.РезервироватьНаСкладеBalance),
          'Проверьте запасы и резервы.');
        continue;
      }
      const lotKey=key+'/'+row.Серия_Key,out=row.КОтгрузкеBalance;
      ensure(valid(out),'Проверьте количество к отгрузке.');
      if(i===0){
        ensure(valid(row.ВНаличииBalance)&&!lots.has(lotKey),'Проверьте физический остаток и повтор серии.');
        if(out)picked.add(key);
        lots.set(lotKey,{have:row.ВНаличииBalance,out,assigned:0,reserved:0,own:0});
      }else{
        const lot=lots.get(lotKey);
        ensure(lot&&valid(row.ВРезервеBalance),'Неизвестная серия отгрузки или неверный резерв.');
        lot.assigned+=out;
        lot.reserved+=row.ВРезервеBalance;
      }
    }
    // УТ omits zero dispatch rows. Only a counted page can omit a dimension.
    // No picking or reservations are then allowed for it, and the third
    // register must still match physical stock in combine().
    if(i===1&&sparse){
      for(const key of expected)if(!seen.has(key))absent.add(key);
      continue;
    }
    ensure(seen.size===expected.size,'Нужны строки по всем складам и характеристикам в каждом регистре, включая явные нули.');
  }
  return lots;
}

async function calculate(packet,products,sparse,requiredWarehouses){
  const names=['ТоварыНаСкладах','ТоварыКОтгрузке','ЗапасыИПотребности'];
  const raw=packet.registers;
  ensure(Array.isArray(raw) && (await supply({}, {registers:raw.length,required:names.length})).publish &&
    raw.every(rows=>Array.isArray(rows)&&rows.length),'Нужны три полных регистра.');
  ensure(Array.isArray(packet.warehouses) && packet.warehouses.length && packet.warehouses.every(ref));
  const warehouses=new Map(packet.warehouses.map(id=>[ref(id),ref(id)]));
  ensure(warehouses.size===packet.warehouses.length);
  ensure(requiredWarehouses.every(id=>warehouses.has(id)),
    'В снимке отсутствует склад города или действующего пункта выдачи.');
  const known=new Set(products.map(p=>p.onec_ref));
  const groups=raw.map((rows,i)=>{
    const locations=new Map();
    for(const r of rows){
      const id=i===2?store(r?.Склад):ref(r?.Склад_Key);
      ensure(warehouses.has(id) && known.has(ref(r.Номенклатура_Key)));
      if(!locations.has(id)) locations.set(id,[]);
      locations.get(id).push(r);
    }
    return locations;
  });
  // The 1C register reader normalizes types, dimensions and GUIDs. It only
  // receives records from the submitted fixture. No remote reader is used.
  const read=async(path,fields,filter)=>{
    const index=names.findIndex(n=>path==='AccumulationRegister_'+n+'/Balance');
    const id=filter.match(/[a-f0-9-]{36}/i)?.[0];
    ensure(index>=0 && warehouses.has(id));
    const rows=groups[index].get(id)||[];
    ensure(rows.length<8000 && (rows.length||sparse&&index===1));
    return rows;
  };
  const lots=new Map();
  ensure(Array.isArray(packet.series));
  for(const s of packet.series){
    ensure(ref(s?.id) && !lots.has(ref(s.id)) && typeof s.expiry==='string' && validDay(s.expiry) && s.expiry>'0001-01-01');
    lots.set(ref(s.id),s.expiry);
  }
  let result,physical;
  try{
    const parts=await registers([...known],[...warehouses.keys()],read);
    physical=verify(parts,products,warehouses,sparse);
    result=combine(products.map(p=>({...p,store_stock:null})),warehouses,parts);
  }catch(e){
    if(e.skuStatus)throw e;
    ensure(false,'Неполный снимок запасов или ошибка чтения регистра.');
  }
  const records=[];
  for(const x of result.stock){
    if(!x.observed) continue;
    ensure(x.tracked!=null && (integer(x.available)||x.available===0),'Проверьте расхождение регистров.');
    const series=[];
    for(const [id,units] of Object.entries(x.lots)) {
      ensure(lots.has(id) && (integer(units)||units===0),'Не хватает сведений о сериях.');
      series.push({id,units,expiry:lots.get(id)});
    }
    // For a non-serialized balance stockSql reads available directly. Also
    // cap it by picking assignments without counting the same shipment twice.
    const lot=physical.get([x.item,x.variant,x.warehouse,zero].join('/'));
    const available=x.tracked?x.available:Math.min(x.available,free(lot));
    ensure(available>=0,'Назначений больше, чем остатка на складе.');
    records.push({item:x.item,variant:x.variant,warehouse:x.warehouse,available,lots:series});
  }
  ensure(records.length,'Нет остатков по известным фасовкам.');
  return records;
}
async function records(db,packet,products,cfg,sparse=false){
  await db.query('SELECT id FROM ship_rules WHERE id FOR SHARE');
  const points=(await db.query('SELECT DISTINCT warehouse FROM ship_points WHERE enabled AND warehouse IS NOT NULL')).rows;
  const records=await calculate(packet,products,sparse,[...Object.values(cfg.cities),...points.map(p=>p.warehouse)]);
  const seen=new Set(records.map(x=>[x.item,x.variant,x.warehouse].join('/')));
  const old=await db.query(`SELECT item,variant,warehouse FROM sku_stock WHERE warehouse=ANY($1::uuid[])`,
    [packet.warehouses.map(ref)]);
  ensure(old.rows.every(x=>seen.has([x.item,x.variant,x.warehouse].join('/'))),
    'Ожидается запись по каждой прежней позиции склада, включая нулевой остаток.');
  return records;
}
async function write(db,records,version){
  // One version covers all configured warehouses. A removed location must
  // never come back with a stale balance when its mapping is restored.
  await db.query('DELETE FROM sku_stock');
  await db.query(`INSERT INTO sku_stock(item,variant,warehouse,version,available,lots)
    SELECT item,variant,warehouse,$2,available,lots FROM jsonb_to_recordset($1)
    AS r(item uuid,variant uuid,warehouse uuid,available integer,lots jsonb)`,[JSON.stringify(records),version]);
}

// One stock record belongs to a base SKU, shared by all its packaging.
// Date is evaluated again on read, even after a skipped nightly import.
const stockSql=`CASE WHEN stock.item IS NULL THEN NULL
    WHEN stock.lots='[]'::jsonb THEN stock.available
    ELSE least(stock.available,coalesce((SELECT sum(t.units) FROM jsonb_to_recordset(stock.lots)
      AS t(units int,expiry date) WHERE t.expiry >= (now() AT TIME ZONE 'Europe/Moscow')::date),0))
    END`;
const stockJoin='stock.product_id=p.id';
// The preview uses the exact same warehouse and packaging dimensions as
// sku_inventory. Its quantities must reflect expired lots before publication.
function sample(products,stocks,today,limit=50){
  const byKey=new Map();
  for(const p of products){
    const key=[p.onec_ref,p.onec_variant||zero].join('/');
    if(!byKey.has(key))byKey.set(key,[]);
    byKey.get(key).push(p);
  }
  const rows=[];
  for(const s of stocks){
    const valid=s.lots.filter(l=>l.expiry>=today).reduce((n,l)=>n+l.units,0);
    const units=s.lots.length?Math.min(s.available,valid):s.available;
    for(const p of byKey.get([s.item,s.variant].join('/'))){
      if(rows.length===limit)return rows;
      rows.push({warehouse:s.warehouse,product:p,qty:Math.floor(units/p.onec_units)});
    }
  }
  return rows;
}
module.exports={calculate,records,write,stockSql,stockJoin,sample};
