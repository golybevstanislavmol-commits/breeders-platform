const {read,condition}=require('./audit');
const {ref,variant}=require('./identity');

const item='Номенклатура_Key',store='Склад_Key';
const registersToRead=[
  ['ТоварыНаСкладах',store,'ВНаличииBalance','КОтгрузкеBalance'],
  ['ТоварыКОтгрузке',store,'КОтгрузкеBalance','ВРезервеBalance'],
  ['ЗапасыИПотребности','Склад','ВНаличииBalance','РезервироватьНаСкладеBalance',
    'ЗаблокированоВНаличииBalance','ПоступитBalance']
];

function check(value){
  if(!value)throw Error('Некорректный ответ регистра остатков 1С');
}
function references(values){
  const ids=new Set(values.map(ref));
  check(!ids.has(null));
  return ids;
}
function warehouseRef(value){
  // У поля составного типа может вернуться как GUID, так и типизированная ссылка.
  if(typeof value!=='string')return null;
  const ids=value.match(/(?<![\da-f])[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}(?![\da-f])/ig);
  return ids?.length===1?ref(ids[0]):null;
}

async function load([name,field,...metrics],ids,warehouses,query){
  const path='AccumulationRegister_'+name+'/Balance';
  const composite=field==='Склад';
  const dimensions=['Характеристика_Key','Назначение_Key'];
  if(!composite)dimensions.push('Серия_Key');
  const required=[item,field,...dimensions,...metrics];
  const fields=name==='ТоварыКОтгрузке'?[...required,'ДокументОтгрузки']:required;

  function normalize(row){
    check(row && required.every(f=>Object.hasOwn(row,f)&&row[f]!==undefined));
    const r={...row,[item]:ref(row[item]),[store]:composite?warehouseRef(row[field]):ref(row[field])};
    check(r[item]&&r[store]);
    for(const k of dimensions){
      r[k]=variant(r[k]);
      check(r[k]);
    }
    for(const k of metrics){
      const value=r[k];
      check(typeof value==='number'||typeof value==='string'&&/^[+-]?\d+(?:\.\d+)?$/.test(value.trim()));
      r[k]=Number(value);
      check(Math.abs(r[k])<=Number.MAX_SAFE_INTEGER);
    }
    return r;
  }

  // При неполном ответе перечитываем весь этот регистр. Нельзя смешивать
  // остатки уже прочитанных складов с ответами по номенклатуре.
  async function byItem(){
    const keys=[...ids],result=[];
    for(let i=0;i<keys.length;i+=24){
      const batch=keys.slice(i,i+24);
      const rows=await query(path,fields,condition(batch),4000,'',0,true);
      check(Array.isArray(rows)&&rows.length<4000);
      for(const row of rows){
        const r=normalize(row);
        check(batch.includes(r[item]));
        if(warehouses.has(r[store]))result.push(r);
      }
    }
    return result;
  }

  const result=[];
  for(const id of warehouses){
    const filter=composite?"Склад eq cast(guid'"+id+"', 'Catalog_Склады')":condition([id],store);
    let rows;
    try{
      rows=await query(path,fields,filter,8000,'',0,true);
    }catch(e){
      // read с complete=true сообщает о nextLink ошибкой format.
      if(['size','format'].includes(e.message)||composite&&['HTTP400','HTTP501'].includes(e.message))return byItem();
      throw e;
    }
    check(Array.isArray(rows));
    if(rows.length>=8000||composite&&!rows.length)return byItem();
    for(const row of rows){
      const r=normalize(row);
      if(r[store]!==id)return byItem();
      if(ids.has(r[item]))result.push(r);
    }
  }
  return result;
}

async function registers(ids,warehouses,query=read){
  const keys=references(ids),stores=references(warehouses);
  if(!keys.size||!stores.size)return [[],[],[]];
  // Не освобождаем блокировку снимка, пока идут запросы других регистров.
  const responses=await Promise.allSettled(registersToRead.map(spec=>load(spec,keys,stores,query)));
  const error=responses.find(r=>r.status==='rejected');
  if(error)throw error.reason;
  return responses.map(r=>r.value);
}

module.exports={registers};
