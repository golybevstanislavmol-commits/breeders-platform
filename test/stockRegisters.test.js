const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID:id}=require('node:crypto');
const {zero}=require('../src/onec/identity');
const {registers}=require('../src/onec/stockRegisters');

const a=id(),other=id(),msk=id(),spb=id(),lot=id(),feature=id();
const keys=Array.from({length:25},()=>id());
const paths=['ТоварыНаСкладах','ТоварыКОтгрузке','ЗапасыИПотребности']
  .map(n=>'AccumulationRegister_'+n+'/Balance');

function sample(path,item,warehouse){
  const row={Номенклатура_Key:item,Характеристика_Key:feature.toUpperCase(),Назначение_Key:zero};
  if(path===paths[2])return {...row,Склад:"StandardODATA.Catalog_Склады(guid'"+warehouse+"')",
    ВНаличииBalance:'5.00',РезервироватьНаСкладеBalance:1,ЗаблокированоВНаличииBalance:'0',ПоступитBalance:'0.5'};
  return {...row,Склад_Key:warehouse,Серия_Key:lot.toUpperCase(),КОтгрузкеBalance:'2',
    ...(path===paths[0]?{ВНаличииBalance:'7'}:{ВРезервеBalance:1,ДокументОтгрузки:a})};
}

test('Снимок регистров читает каждый склад один раз, отбирает товары и приводит GUID и числа',async()=>{
  const calls=[];
  const [stock,dispatch,supply]=await registers([a,a.toUpperCase()],[msk,spb,spb.toUpperCase()],
    async(path,fields,filter,top,order,skip,complete)=>{
      assert.ok(paths.includes(path));
      const wh=filter.includes(msk)?msk:spb;
      assert.equal(filter,path===paths[2]?"Склад eq cast(guid'"+wh+"', 'Catalog_Склады')":"Склад_Key eq guid'"+wh+"'");
      assert.ok(top>0&&complete&&order===''&&skip===0);
      const row=sample(path,a.toUpperCase(),wh.toUpperCase());
      assert.deepEqual(fields.toSorted(),Object.keys(row).sort());
      calls.push(path);
      return [row,sample(path,other,wh)];
    });
  assert.equal(calls.length,6);
  for(const rows of [stock,dispatch,supply]){
    assert.deepEqual(rows.map(r=>r.Склад_Key),[msk,spb]);
    assert.ok(rows.every(r=>r.Номенклатура_Key===a&&r.Характеристика_Key===feature&&r.Назначение_Key===zero));
  }
  assert.equal(stock[0].Серия_Key,lot);
  assert.equal(stock[0].ВНаличииBalance,7);
  assert.equal(dispatch[1].КОтгрузкеBalance,2);
  assert.equal(dispatch[1].ВРезервеBalance,1);
  assert.equal(supply[0].ПоступитBalance,0.5);
});

test('Пустой или неподдержанный cast перечитывает только третий регистр по 24 товара на все склады',async()=>{
  for(const problem of ['HTTP400','HTTP501','empty','ignored']){
    const calls=[],batches=[];
    const [stock,dispatch,supply]=await registers(keys,[msk,spb],async(path,fields,filter,top,order,skip,complete)=>{
      calls.push(path);
      assert.equal(complete,true);
      if(path!==paths[2])return [];
      if(filter.startsWith('Склад')){
        if(filter.includes(msk))return [sample(path,keys[0],msk)];
        if(problem==='empty')return [];
        if(problem==='ignored')return [sample(path,keys[0],msk)];
        throw Error(problem);
      }
      const batch=keys.filter(k=>filter.includes(k));
      batches.push(batch.length);
      return batch.flatMap(k=>[msk,spb,other].map(w=>({...sample(path,k,w),Склад:w})));
    });
    assert.equal(calls.length,8);
    assert.deepEqual(batches,[24,1]);
    assert.deepEqual([stock,dispatch],[[],[]]);
    assert.equal(supply.length,50);
    assert.ok(!supply.some(r=>r.Склад_Key===other));
  }
});

test('Лимит, размер или nextLink вызывают повтор только для затронутого регистра',async()=>{
  for(const [index,problem] of ['top','size','format'].entries()){
    const repeats=[];
    const result=await registers([a],[msk],async(path,fields,filter,top,order,skip,complete)=>{
      assert.equal(complete,true);
      if(filter.includes(a))repeats.push(path);
      else if(path===paths[index]){
        if(problem==='top')return Array(top);
        throw Error(problem);
      }
      return [{...sample(path,a,msk),Характеристика_Key:null,...(path===paths[2]?{}:{Серия_Key:zero})}];
    });
    assert.deepEqual(repeats,[paths[index]]);
    assert.ok(result.every(rows=>rows.length===1&&rows[0].Характеристика_Key===zero));
    assert.equal(result[0][0].Серия_Key,zero);
  }
});

test('Ошибка сети, неполный повтор или посторонняя номенклатура не дают опубликовать часть снимка',async()=>{
  for(const fault of ['timeout','HTTP401','HTTP500','fetch failed']){
    const error=Error(fault);
    await assert.rejects(registers([a],[msk],async(path,fields,filter)=>{
      if(path===paths[2]&&!filter.includes(a))throw error;
      return [];
    }),e=>e===error);
  }
  for(const fault of ['size','format','top','other']){
    await assert.rejects(registers([a],[msk],async(path,fields,filter,top)=>{
      if(path!==paths[2]||!filter.includes(a))return [];
      if(fault==='top')return Array(top);
      if(fault==='other')return [sample(path,other,msk)];
      throw Error(fault);
    }));
  }
});

test('Снимок отклоняет неполные поля и неверные ключи, пустой список не запускает чтение',async()=>{
  let calls=0;
  const query=async()=>{calls++;return []};
  assert.deepEqual(await registers([],[msk],query),[[],[],[]]);
  assert.deepEqual(await registers([a],[],query),[[],[],[]]);
  await assert.rejects(registers([zero],[msk],query));
  await assert.rejects(registers([a],['bad'],query));
  assert.equal(calls,0);
  for(const path of paths){
    const row=sample(path,a,msk);
    // Без документа учитываем отгрузку, но никому не возвращаем её при правке.
    const invalid=Object.keys(row).filter(k=>k!=='ДокументОтгрузки').map(k=>{
      const copy={...row};delete copy[k];return copy;
    });
    const metric=Object.keys(row).find(k=>k.endsWith('Balance'));
    for(const v of [null,false,'','   ','NaN',Infinity,'12х'])invalid.push({...row,[metric]:v});
    invalid.push({...row,Назначение_Key:'bad'});
    if(path===paths[2])invalid.push({...row,Склад:'bad'});
    for(const bad of invalid){
      await assert.rejects(registers([a],[msk],async p=>[p===path?bad:sample(p,a,msk)]));
    }
  }
});
