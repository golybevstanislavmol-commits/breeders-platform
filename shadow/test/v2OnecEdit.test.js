'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID:id}=require('node:crypto');
const {editOnec,checkEditWarehouse}=require('../v2OnecEdit.mts');
const {zero}=require('../../src/onec/identity');
const copy=structuredClone;
function sample({sameTotal=false}={}){
  const product=id(),pack=id(),warehouse=id(),warehouseOrder=id(),ref=id(),invoiceRef=id();
  const number='KM-000123',day='2027-01-03T00:00:00',choice=[product,'',pack,1].join('/');
  const line={Номенклатура_Key:product,Характеристика_Key:zero,Упаковка_Key:pack,Склад_Key:warehouse,
    ИдентификаторСтроки:id(),СтавкаНДС_Key:id(),ДатаОтгрузки:day,Сумма:20,СуммаНДС:3.33,СуммаСНДС:20,Цена:20,
    LineNumber:1,КлючСвязи:'1',Количество:1,КоличествоУпаковок:1,ВариантОбеспечения:'Отгрузить',Отменено:false};
  const doc={НомерПоДаннымКлиента:number,СуммаДокумента:20,Статус:'КОбеспечению',Партнер_Key:id(),Контрагент_Key:id(),
    Организация_Key:id(),Соглашение_Key:id(),Валюта_Key:id(),БанковскийСчет_Key:id(),Склад_Key:warehouse,
    ЦенаВключаетНДС:true,НалогообложениеНДС:'ПродажаОблагаетсяНДС',СкидкиРассчитаны:true,Комментарий:'Исходный',
    ЭтапыГрафикаОплаты:[{LineNumber:1,ДатаПлатежа:day,ПроцентПлатежа:100,СуммаПлатежа:20}],ДатаОтгрузки:day,
    Товары:[line],Posted:false,ФормаОплаты:'Безналичная'};
  const remote={...copy(doc),Ref_Key:ref,DataVersion:'old',Number:'УТ-0123',Posted:true,Согласован:true,
    DeletionMark:false,'odata.etag':'W/"one"'};
  const bill={Ref_Key:invoiceRef,Number:'СЧ-0123',DataVersion:'v1',Posted:true,DeletionMark:false,
    'odata.etag':'W/"bill"',ДокументОснование:ref,ДокументОснование_Type:'StandardODATA.Document_ЗаказКлиента',
    Организация_Key:remote.Организация_Key,Партнер_Key:remote.Партнер_Key,Контрагент_Key:remote.Контрагент_Key,
    Валюта_Key:remote.Валюта_Key,БанковскийСчет_Key:remote.БанковскийСчет_Key,ЧастичнаяОплата:false,Аннулирован:false,
    СуммаДокумента:20,ЭтапыГрафикаОплаты:copy(doc.ЭтапыГрафикаОплаты)};
  const item={id:1,unit:2000,qty:1,price:20,name:'Корм',packKey:choice};
  const order={id:123,number,status:'confirmed',details:{version:2,payment:'online'},request_hash:'hash',
    fee_cents:'0',total_cents:'2000',goods_cents:'2000',items:[item]};
  const total=sameTotal?20:40;
  const next={...copy(order),items:[{...item,qty:2,unit:total*50,price:total/2}],total_cents:total*100,goods_cents:total*100};
  const desired={...copy(doc),СуммаДокумента:total,Комментарий:'Не передавать',ДатаОтгрузки:'2099-09-09',
    Товары:[{...line,ДатаОтгрузки:'2099-09-09',Цена:total/2,Количество:2,КоличествоУпаковок:2,ИдентификаторСтроки:id(),
      Сумма:total,СуммаСНДС:total,СуммаНДС:Math.round(total*100/6)/100,ВариантОбеспечения:'СоСклада'}]};
  const link={ref,number:remote.Number,version:remote.DataVersion,invoice_ref:invoiceRef,invoice_number:bill.Number,
    invoice_version:bill.DataVersion,request_hash:order.request_hash,doc};
  const writes=[],guards=[];
  const wh={Ref_Key:warehouseOrder,Number:'ОР-1',Статус:'КОтбору',DeletionMark:false,Posted:false,DataVersion:'wh'};
  const state={wh,picking:false,hasWarehouseOrder:true};
  const inspection={
    lookup:async()=>copy(remote),
    invoice:{find:async()=>[copy(bill)]},
    stock:async d=>d.Товары.map(()=>({free:8,reserved:0,shipping:remote.Товары[0].Количество,need:0,
      paperwork:remote.Товары[0].Количество,picking:state.picking})),
    async read(kind){
      if(kind==='Document_РасходныйОрдерНаТовары_ТоварыПоРаспоряжениям')return !state.hasWarehouseOrder?[]:
        [{Ref_Key:warehouseOrder,Распоряжение:ref,Распоряжение_Type:'StandardODATA.Document_ЗаказКлиента'}];
      if(kind==='Document_РасходныйОрдерНаТовары')return [copy(wh)];
      if(kind==='AccumulationRegister_ТоварыНаСкладах/Balance')return [{Склад_Key:warehouse,Номенклатура_Key:product,
        Характеристика_Key:zero,Назначение_Key:zero,Серия_Key:zero,ВНаличииBalance:10,КОтгрузкеBalance:0}];
      if(kind==='AccumulationRegister_ТоварыКОтгрузке/Balance')return [];
      throw Error('unexpected lookup');
    }
  };
  const input={inspection,link,order,next,guard:async()=>{guards.push(writes.length)},prepare:async()=>({doc:copy(desired)}),
    async request(path,method,body,etag){
      const target=path.startsWith('Document_ЗаказКлиента(')?remote:bill;
      assert.equal(path,(target===remote?'Document_ЗаказКлиента':'Document_СчетНаОплатуКлиенту')+
        "(guid'"+target.Ref_Key+"')"+(method==='POST'?'/Post()':'?$format=json'));
      assert.equal(etag,target['odata.etag']);
      writes.push({path,method,body,etag});
      if(method==='PATCH')Object.assign(target,copy(body));
      else{assert.equal(method,'POST');assert.equal(body,undefined);target.Posted=true}
      target.DataVersion='version'+writes.length;
      target['odata.etag']='W/"'+writes.length+'"';
    }};
  return {input,state,wh,remote,bill,desired,writes,guards};
}

test('Единственная согласованная правка меняет только строки, итог и график оплаты существующих документов',async()=>{
  const {input,bill,writes,remote,guards}=sample();
  await checkEditWarehouse(input.inspection,input.link);
  await editOnec(input);
  assert.deepEqual(writes.map(x=>x.method),['PATCH','POST','PATCH','POST']);
  assert.deepEqual(guards,[0,1,2,3]);
  assert.deepEqual(Object.keys(writes[0].body).sort(),['Товары','СуммаДокумента','СкидкиРассчитаны','ЭтапыГрафикаОплаты'].sort());
  assert.deepEqual(Object.keys(writes[2].body).sort(),['СуммаДокумента','ЭтапыГрафикаОплаты'].sort());
  assert.equal(remote.Комментарий,'Исходный');
  assert.equal(remote.Товары[0].ДатаОтгрузки,input.link.doc.ДатаОтгрузки);
  assert.equal(remote.СуммаДокумента,40);
  assert.equal(remote.Товары[0].Количество,2);
  assert.equal(bill.СуммаДокумента,40);
});

test('При прежнем итоге и без складских ордеров не перепроводим счёт',async()=>{
  const {input,writes,state,bill}=sample({sameTotal:true});
  state.hasWarehouseOrder=false;
  await editOnec(input);
  assert.equal(writes.length,2);
  assert.equal(bill.DataVersion,'v1');
});

test('Нельзя менять реквизиты, отправлять прежнюю версию, выбирать один из двух счетов или писать без If-Match',async()=>{
  for(const change of [
    x=>x.input.next.details.buyerName='Изменён',
    x=>x.input.next.items[0].unit++,
    x=>x.input.next.items[0].packKey=[id(),'',id(),1].join('/'),
    x=>x.remote.DataVersion='new',
    x=>x.remote.ФормаОплаты='Наличные',
    x=>x.bill.DataVersion='v2',
    x=>x.bill.Ref_Key=id(),
    x=>x.bill.Аннулирован=true,
    x=>x.input.inspection.invoice.find=async()=>[x.bill,{...x.bill,Ref_Key:id()}],
    x=>delete x.bill['odata.etag'],
    x=>x.remote['odata.etag']='*',
    x=>x.remote['odata.etag']='"ok"\r\nOther: value',
    x=>x.desired.Товары[0].Количество++
  ]){
    const x=sample();change(x);
    await assert.rejects(editOnec(x.input),/ONEC_EDIT_(VERSION|INVALID)/,String(change));
    assert.equal(x.writes.length,0);
  }
});

test('Проведённый ордер и движения сборки блокируют правку. Неизвестный статус тоже не разрешает запись',async()=>{
  for(const [change,reason] of [
    [x=>x.wh.Posted=true,'WAREHOUSE'],
    [x=>Object.assign(x.wh,{Posted:true,Статус:'НаСборке'}),'PICKING'],
    [x=>x.state.picking=true,'PICKING'],
    [x=>delete x.wh.DataVersion,'WAREHOUSE'],
    [x=>x.input.inspection.read=async()=>{throw Error('offline')},'WAREHOUSE']
  ]){
    const x=sample();change(x);
    await assert.rejects(checkEditWarehouse(x.input.inspection,x.input.link),{message:'ONEC_EDIT_'+reason});
    await assert.rejects(editOnec(x.input),{message:'ONEC_EDIT_'+reason});
    assert.equal(x.writes.length,0);
  }
});

test('Заново проведённый ордер, другая версия складского документа и отзыв согласования прерывают запись',async()=>{
  for(const action of ['reposted','changed','revoked','afterPatch']){
    const x=sample();
    x.input.guard=async()=>{
      if(action==='reposted')x.wh.Posted=true;
      if(action==='changed')x.wh.DataVersion='wh-changed';
      if(action==='revoked')throw Error('session');
      if(action==='afterPatch'&&x.writes.length===1)x.wh.Posted=true;
    };
    await assert.rejects(editOnec(x.input),{message:'ONEC_EDIT_'+(action==='afterPatch'?'REVIEW':
      action==='revoked'?'GUARD':'WAREHOUSE')});
    assert.equal(x.writes.length,action==='afterPatch'?1:0);
  }
});

test('Неопределённый исход любой записи передаётся на сверку без повтора и без создания новых документов',async()=>{
  for(const number of [1,2,3,4]){
    const {input,writes}=sample(),send=input.request;
    input.request=async(...args)=>{
      await send(...args);
      if(writes.length===number)throw Error('timeout');
    };
    await assert.rejects(editOnec(input),{message:'ONEC_EDIT_REVIEW'});
    assert.equal(writes.length,number);
    await assert.rejects(editOnec(input),{message:'ONEC_EDIT_VERSION'});
    assert.equal(writes.length,number);
  }
});
