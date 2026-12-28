'use strict';

const {ref,zero}=require('../../onec/identity');
const {registers}=require('../../onec/stockRegisters');
const {snapshot:combine}=require('../../onec/stockSnapshot');
const {validDay}=require('../../delivery/runs');
const {ensure,integer,supply}=require('./sku');

async function snapshot(db,packet,products){
  const names=['ТоварыНаСкладах','ТоварыКОтгрузке','ЗапасыИПотребности'];
  const raw=packet.registers;
  ensure(Array.isArray(raw) && (await supply({}, {registers:raw.length,required:names.length})).publish &&
    raw.every(rows=>Array.isArray(rows)&&rows.length),'Нужны три полных регистра.');
  ensure(Array.isArray(packet.warehouses) && packet.warehouses.length && packet.warehouses.every(ref));
  const warehouses=new Map(packet.warehouses.map(id=>[ref(id),ref(id)]));
  ensure(warehouses.size===packet.warehouses.length);
  const known=new Set(products.map(p=>p.onec_ref));
  const groups=raw.map((rows,i)=>{
    const locations=new Map();
    for(const r of rows){
      const id=ref(i===2?r?.Склад:r?.Склад_Key);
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
    ensure(rows.length<8000 && rows.length);
    return rows;
  };
  const lots=new Map();
  ensure(Array.isArray(packet.series));
  for(const s of packet.series){
    ensure(ref(s?.id) && !lots.has(ref(s.id)) && typeof s.expiry==='string' && validDay(s.expiry));
    lots.set(ref(s.id),s.expiry);
  }
  let result;
  try{
    const parts=await registers([...known],[...warehouses.keys()],read);
    result=combine(products.map(p=>({...p,store_stock:null})),warehouses,parts);
  }catch{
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
    records.push({item:x.item,variant:x.variant,warehouse:x.warehouse,available:x.available,lots:series});
  }
  ensure(records.length,'Нет остатков по известным фасовкам.');
  const seen=new Set(records.map(x=>[x.item,x.variant,x.warehouse].join('/')));
  const old=await db.query(`SELECT item,variant,warehouse FROM sku_stock WHERE warehouse=ANY($1::uuid[])`,
    [[...warehouses.keys()]]);
  ensure(old.rows.every(x=>seen.has([x.item,x.variant,x.warehouse].join('/'))),
    'Ожидается запись по каждой прежней позиции склада, включая нулевой остаток.');
  await db.query('DELETE FROM sku_stock WHERE warehouse=ANY($1::uuid[])',[[...warehouses.keys()]]);
  await db.query(`INSERT INTO sku_stock(item,variant,warehouse,version,available,lots)
    SELECT item,variant,warehouse,$2,available,lots FROM jsonb_to_recordset($1)
    AS r(item uuid,variant uuid,warehouse uuid,available integer,lots jsonb)`,[JSON.stringify(records),packet.version]);
}

// One stock record belongs to a base SKU, shared by all its packaging.
// Date is evaluated again on read, even after a skipped nightly import.
const stockSql=`CASE WHEN stock.item IS NULL THEN NULL
    WHEN stock.lots='[]'::jsonb THEN stock.available
    ELSE least(stock.available,coalesce((SELECT sum(t.units) FROM jsonb_to_recordset(stock.lots)
      AS t(units int,expiry date) WHERE t.expiry >= (now() AT TIME ZONE 'Europe/Moscow')::date),0))
    END`;
const stockJoin=`stock.item=p.onec_ref AND stock.variant=coalesce(p.onec_variant,'${zero}')`;
module.exports={snapshot,stockSql,stockJoin};
