const test=require('node:test');
const assert=require('node:assert/strict');
const {review,verify}=require('../checks/archivePlan.mts');
const {archiveFacts}=require('../archiveFacts.mts');
const row={ref:'1',signature:'v1',city:'',street:'',receive:null,payment:null,single:true,method:'ДоКлиента',carrier:''};
const owners=new Set(['1']);
const parsed={...row,...archiveFacts({СпособДоставки:'ДоКлиента',АдресДоставки:'Тула, ул. Лесная, д. 3',Комментарий:'Оплата по ссылке'})};
test('План и проверка охватывают только пустые поля, не меняют уже известное и не допускают повторного заполнения',()=>{
  const original={...row,payment:'QR'};
  const plan=review([original],[parsed],owners);
  const after={...original,city:'Тула',street:'ул. Лесная, д. 3',receive:'courier'};
  assert.equal(plan.summary.changed,1);
  assert.equal(plan.summary.after.allThree,1);
  assert.equal(plan.patches[0].payment,null);
  assert.equal(review([original],[parsed],owners).digest,plan.digest);
  verify([after],plan.expected);
  assert.throws(()=>verify([{...after,payment:'По ссылке'}],plan.expected));
  assert.throws(()=>verify([{...after,signature:'v2'}],plan.expected));
  const again=review([after],[parsed],owners);
  assert.equal(again.summary.changed,0);
  assert.notEqual(again.digest,plan.digest);
  assert.doesNotMatch(JSON.stringify(plan.summary),/Тула|Лесная/);
});
test('Проверка закрывает спорные адреса и исключает подмену владельца, состава пачки или платёжной инструкции',()=>{
  for(const r of [{...row,single:false},{...row,receive:'pickup'},{...row,method:'other'}]){
    assert.equal(review([r],[parsed],owners).patches[0].city,'');
  }
  assert.equal(review([row],[parsed],new Set()).patches[0].street,'');
  const existing={...row,city:'Тула',street:'ул. Новая, 7'};
  assert.equal(review([existing],[{...parsed,details:{method:'pickup'}}],owners).patches.length,0);
  assert.throws(()=>review([row,row],[parsed,parsed],owners));
  assert.throws(()=>review([row],[{...parsed,signature:'changed'}],owners));
  assert.throws(()=>review([row],[{...parsed,details:{paymentLabel:'номер карты'}}],owners));
});
