const test=require('node:test');
const assert=require('node:assert/strict');
const {alignNotes,applyNotes,fromDocument}=require('../src/onec/incomingNotes');
const {rub}=require('../src/html');
const info='ДополнительнаяИнформацияПоДоставке';

function setup(){
 const o={details:{method:'courier',payment:'qr',date:'2026-12-24',address:'Москва',phone:'123',name:'Покупатель'},comment:'Позвонить'};
 const revision={details:{...o.details},comment:o.comment};
 const header='Курьером · Москва\nКогда: ЧТ, 24 дек';
 const doc={Комментарий:header+'\nКомментарий: Позвонить',СуммаДокумента:5060,
  [info]:header+'\nПокупатель, 123\nОплата: QR при получении'};
 const job={received:true,doc:{СуммаДокумента:5355,Комментарий:doc.Комментарий+'\nСкладу: проверить упаковку',
  [info]:doc[info]+'\nК получению: '+rub(5355)+'\nВход со двора'}};
 return {o,revision,doc,job};
}

test('При изменении состава сохраняются пометки УТ, прежняя шаблонная сумма убирается из доставки',()=>{
 const {o,revision,doc,job}=setup();
 const snapshot=structuredClone({o,revision,job});
 const fresh=doc[info];
 alignNotes(job,o,doc,revision);
 assert.equal(doc.Комментарий,job.doc.Комментарий);
 assert.equal(doc[info],fresh+'\nВход со двора');
 assert.deepEqual({o,revision,job},snapshot);
});

test('Правка количества без реквизитов сохраняет пометки без дописывания суммы',()=>{
 const {o,doc,job}=setup();
 job.doc[info]='Оставить на проходной\r\nК оплате: 5355\r\nСумма заказа: 5355';
 const comment=doc.Комментарий;
 alignNotes(job,o,doc,{});
 assert.equal(doc[info],job.doc[info]);
 assert.equal(doc.Комментарий,comment);
 job.doc[info]='Вход со двора';
 alignNotes(job,o,doc,{});
 assert.equal(doc[info],'Вход со двора');
});

test('Автоматическая правка не затрагивает ручные суммы в приписке и комментарии заказа',()=>{
 const {o,revision,doc,job}=setup();
 const note='\nДля курьера: позвонить\nК получению: 50 ₽';
 job.doc.Комментарий+='\nК оплате: 100 ₽';
 job.doc[info]=(job.doc[info]+note).replaceAll('\n','\r\n');
 const expected=(doc[info]+'\nВход со двора'+note).replaceAll('\n','\r\n');
 alignNotes(job,o,doc,revision);
 assert.equal(doc[info],expected);
 assert.equal(doc.Комментарий,job.doc.Комментарий);
 const other=setup();
 other.job.doc[info]=other.doc[info]+'\nК получению: 90 ₽';
 alignNotes(other.job,other.o,other.doc,other.revision);
 assert.equal(other.doc[info],other.job.doc[info]);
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

test('Оба текста сотрудника передаются целиком, без дописывания контактов, суммы или номера заказа',()=>{
 for(const notes of [{order:'',delivery:''},{order:'Складу\nЗаказ сайта № KM-000022',delivery:'У ворот'},
  {order:'',delivery:'К получению: 50 ₽'},{order:'Складу',delivery:''}]){
  const {o,revision,doc,job}=setup();
  o.created_by=4;
  doc.ТребуетсяДоставка=true;
  revision.details.onecNotes=notes;
  alignNotes(job,o,doc,revision);
  assert.equal(doc.Комментарий,notes.order);
  assert.equal(doc[info],notes.delivery);
 }
});

test('Правка количества и повторное открытие формы сохраняют исправленные в УТ тексты, включая пустые',()=>{
 const {o,doc,job}=setup();
 o.created_by=4;
 o.details.onecNotes={order:'Старое',delivery:'Старое'};
 doc.ТребуетсяДоставка=true;
 job.doc.Комментарий='';
 job.doc[info]='Исправлено в УТ\r\nДля курьера';
 const before=structuredClone({o,job});
 const details=fromDocument(o,job.doc);
 assert.deepEqual(details.onecNotes,{order:'',delivery:job.doc[info]});
 alignNotes(job,o,doc,{});
 assert.equal(doc.Комментарий,'');
 assert.equal(doc[info],job.doc[info]);
 assert.deepEqual({o,job},before);
});

test('В заказах витрины и старых заказах редактор текстов не влияет на шаблоны, самовывоз без инструкций',()=>{
 const {o,doc,job}=setup();
 const before={...doc};
 o.details.onecNotes={order:'',delivery:'Не переносить'};
 assert.equal(fromDocument(o,job.doc),o.details);
 assert.equal(applyNotes(o,doc),false);
 o.created_by=4;
 delete o.details.onecNotes;
 assert.equal(fromDocument(o,job.doc),o.details);
 assert.equal(applyNotes(o,doc),false);
 assert.deepEqual(doc,before);
 o.details.method='pickup';
 o.details.onecNotes={order:'На выдачу'};
 const pickup={ТребуетсяДоставка:false};
 applyNotes(o,pickup);
 assert.deepEqual(pickup,{ТребуетсяДоставка:false,Комментарий:'На выдачу'});
 assert.deepEqual(fromDocument(o,job.doc).onecNotes,{order:job.doc.Комментарий});
});

test('Указание взять больше нового итога убирается, даже если старое значение в документе уже исправили',()=>{
 const {o,revision,doc,job}=setup();
 const manual='\nДля курьера: не звонить\nК получению: 36 222 ₽';
 job.doc.СуммаДокумента=doc.СуммаДокумента=32701;
 job.doc[info]=doc[info]+'\nК получению: 36 222 ₽'+manual;
 const expected=doc[info]+manual;
 alignNotes(job,o,doc,revision);
 assert.equal(doc[info],expected);
});
