const test=require('node:test');
const assert=require('node:assert/strict');
const {alignNotes}=require('../src/onec/incomingNotes');
const {rub}=require('../src/html');
const info='ДополнительнаяИнформацияПоДоставке';

function setup(){
 const o={details:{method:'courier',payment:'qr',date:'2026-12-24',address:'Москва',phone:'123',name:'Покупатель'},comment:'Позвонить'};
 const revision={details:{...o.details},comment:o.comment};
 const header='Курьером · Москва\nКогда: ЧТ, 24 дек';
 const doc={Комментарий:header+'\nКомментарий: Позвонить',СуммаДокумента:5060,
  [info]:header+'\nПокупатель, 123\nОплата: QR при получении\nК получению: '+rub(5060)};
 const job={received:true,doc:{Комментарий:doc.Комментарий+'\nСкладу: проверить упаковку',
  [info]:doc[info].replace(rub(5060),rub(5355))+'\nВход со двора'}};
 return {o,revision,doc,job};
}

test('При изменении состава сохраняются пометки УТ только в обмене и обновляется сумма',()=>{
 const {o,revision,doc,job}=setup();
 const snapshot=structuredClone({o,revision,job});
 const fresh=doc[info];
 alignNotes(job,o,doc,revision);
 assert.equal(doc.Комментарий,job.doc.Комментарий);
 assert.equal(doc[info],fresh+'\nВход со двора');
 assert.deepEqual({o,revision,job},snapshot);
});

test('Правка количества без реквизитов сохраняет пометки, сумма указывается один раз',()=>{
 const {o,doc,job}=setup();
 job.doc[info]='Оставить на проходной\r\nК оплате: 5355\r\nСумма заказа: 5355';
 const comment=doc.Комментарий;
 alignNotes(job,o,doc,{});
 assert.equal(doc[info],'Оставить на проходной\r\nК получению: '+rub(5060));
 assert.equal(doc.Комментарий,comment);
 job.doc[info]='Вход со двора';
 alignNotes(job,o,doc,{});
 assert.equal(doc[info],'Вход со двора\nК получению: '+rub(5060));
});

test('Правка комментария сайта сохраняет независимую пометку для курьера',()=>{
 const {o,revision,doc,job}=setup();
 revision.comment=null;
 doc.Комментарий='Заказ без комментария';
 alignNotes(job,o,doc,revision);
 assert.equal(doc.Комментарий,'Заказ без комментария');
 assert.match(doc[info],/Вход со двора/);
});

test('При изменении условий старые инструкции и контакты не переносятся',()=>{
 for(const patch of [{date:'2026-12-25'},{payment:'cash'},{address:'Краснодар'},{phone:'456'},{addr_note:'Не звонить'},{buyer:{name:'Другой'}}]){
  const {o,revision,doc,job}=setup();
  Object.assign(revision.details,patch);
  const before={...doc};
  alignNotes(job,o,doc,revision);
  assert.deepEqual(doc,before);
 }
});

test('Старые адрес и дата в заметках после импорта не подменяют новые реквизиты',()=>{
 const {o,revision,doc,job}=setup();
 job.doc.Комментарий=job.doc.Комментарий.replace('Москва','Краснодар');
 job.doc[info]=job.doc[info].replace('ЧТ, 24','СР, 23');
 const before={...doc};
 alignNotes(job,o,doc,revision);
 assert.deepEqual(doc,before);
});

test('Без импорта или с оплатой онлайн не переносим указание принять деньги',()=>{
 for(const received of [true,false]){
  const {o,revision,doc,job}=setup();
  job.received=received;
  if(received)o.details.payment=revision.details.payment='online';
  const before={...doc};
  alignNotes(job,o,doc,revision);
  assert.deepEqual(doc,before);
 }
});
