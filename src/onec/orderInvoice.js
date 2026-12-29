// Счёт на оплату в УТ ссылается на заказ. Он не подтверждает поступление денег.
const {guid}=require('./identity');
const entity='Document_СчетНаОплатуКлиенту';
const type='StandardODATA.Document_ЗаказКлиента';
const links=['Организация_Key','Партнер_Key','Контрагент_Key','Валюта_Key','БанковскийСчет_Key'];

function gateway(request){
 const path=id=>entity+"(guid'"+id+"')";
 async function lookup(id,active){
  if(!guid(id))throw Error('invoice order');
  const filter=encodeURIComponent("ДокументОснование eq cast(guid'"+id+"', 'Document_ЗаказКлиента')"+
   (active?' and DeletionMark eq false and Аннулирован eq false':''));
  const r=await request(entity+'?$format=json&$top='+(active?2:32)+'&$filter='+filter);
  return r['odata.nextLink']||r['@odata.nextLink']||r.value?.length>=32?null:r.value;
 }
 return {
  async byId(id){
   if(!guid(id))throw Error('invoice id');
   const r=await request(entity+'?$format=json&$top=2&$select=Ref_Key,DeletionMark,Аннулирован&$filter='+encodeURIComponent("Ref_Key eq guid'"+id+"'"));
   if(!Array.isArray(r.value)||r.value.length>1||r['odata.nextLink']||r['@odata.nextLink'])throw Error('invoice lookup');
   return r.value.length?r.value[0]:null;
  },
  find:id=>lookup(id,false),
  findActive:id=>lookup(id,true),
  create:body=>request(entity+'?$format=json','POST',body),
  patch:(id,body,etag)=>request(path(id)+'?$format=json','PATCH',body,etag),
  post:id=>request(path(id)+'/Post()','POST')
 };
}

function amounts(order,check){
 const amount=order.СуммаДокумента;
 const [stage]=order.ЭтапыГрафикаОплаты;
 check(amount>0&&order.ЭтапыГрафикаОплаты.length===1&&stage.СуммаПлатежа===amount&&
  stage.ПроцентПлатежа===100&&/^20\d\d-\d\d-\d\d/.test(stage.ДатаПлатежа),
  'Проверьте график оплаты заказа перед выставлением счёта');
 return {СуммаДокумента:amount,ЭтапыГрафикаОплаты:[{LineNumber:1,ДатаПлатежа:stage.ДатаПлатежа,
  СуммаПлатежа:amount,ПроцентПлатежа:100,ЭтоЗалогЗаТару:false}]};
}

function invoiceBody(order,check){
 const date=order.Date.slice(0,10).split('-').reverse().join('.');
 const number=order.Number.replace(/^0+/,'').replace(/-0+/,'-');
 const body={
  Date:new Date(Date.now()+10800000).toISOString().slice(0,19),
  ДокументОснование:order.Ref_Key,ДокументОснование_Type:type,
  НазначениеПлатежа:'Оплата по заказу клиента №'+number+' от '+date,
  ФормаОплаты:order.ФормаОплаты||'',ЧастичнаяОплата:false,Аннулирован:false,
  ...amounts(order,check)
 };
 for(const k of [...links,'Менеджер_Key','Руководитель_Key','ГлавныйБухгалтер_Key','Договор_Key'])
  if(order[k])body[k]=order[k];
 if(guid(order.Автор))body.Автор_Key=order.Автор;
 return body;
}

function agrees(x,expected){
 if(expected.Аннулирован)return x.Аннулирован===true;
 const [a]=expected.ЭтапыГрафикаОплаты,b=x.ЭтапыГрафикаОплаты?.[0];
 return !x.Аннулирован&&x.СуммаДокумента===expected.СуммаДокумента&&
  x.ЭтапыГрафикаОплаты?.length===1&&b.СуммаПлатежа===a.СуммаПлатежа&&
  b.ДатаПлатежа?.slice(0,10)===a.ДатаПлатежа.slice(0,10)&&b.ПроцентПлатежа===100&&!b.ЭтоЗалогЗаТару;
}

function fitsOrder(x,order){
 return guid(order.Ref_Key)&&links.every(k=>guid(order[k]))&&guid(x.Ref_Key)&&x.DataVersion&&x.Number&&
  !x.DeletionMark&&!x.ЧастичнаяОплата&&x.ДокументОснование_Type===type&&x.ДокументОснование===order.Ref_Key&&
  links.every(k=>x[k]===order[k])&&(!guid(order.Менеджер_Key)||x.Менеджер_Key===order.Менеджер_Key);
}

async function find(io,order,previous,check){
 check(guid(order.Ref_Key)&&links.every(k=>guid(order[k])),'Не хватает реквизитов заказа 1С для счёта');
 const found=await io.find(order.Ref_Key);
 // Старый удалённый счёт не мешает сверке уже известного, но и не даёт
 // права создавать новый при отсутствии прежней привязки.
 const rows=previous&&Array.isArray(found)?found.filter(x=>x.Ref_Key===previous.ref||
  !(x.DeletionMark===true||x.Аннулирован===true)):found;
 check(Array.isArray(rows)&&rows.length<=1,'Не удалось однозначно определить счёт 1С по заказу');
 const x=rows[0];
 check(!previous||x?.Ref_Key===previous.ref,'Привязанный счёт 1С отсутствует или заменён');
 if(x)check(fitsOrder(x,order),
  'Счёт 1С изменён или относится к другому заказу');
 return x;
}

async function verify(io,order,previous,check){
 check(previous?.posted&&!previous.annulled,'Сначала сверьте счёт 1С');
 const x=await find(io,order,previous,check);
 check(x.Posted&&x.DataVersion===previous.version&&agrees(x,amounts(order,check)),
  'Счёт изменён в 1С. Сверьте его перед изменением заказа');
}

// Перед вызовом POST сохраняем намерение в ut_orders. При неизвестном исходе
// создания повтор только ищет документ по основанию, второй POST не выполняет.
async function sync(job,order,io,save,check,unchanged){
 const previous=job.invoice;
 const cancel=job.action==='cancel';
 const target=cancel?{Аннулирован:true}:amounts(order,check);
 let step=job.invoiceStep;
 const mark=async data=>{step=data;await save({invoiceStep:data})};
 const lookup=()=>find(io,order,previous||step?.ref&&step,check);
 let x=await lookup();
 if(!x){
  check(job.action==='create'&&!step&&!previous,'Неизвестен результат создания счёта. Проверьте 1С перед повтором');
  const body=invoiceBody(order,check);
  await unchanged();
  await mark({kind:'create'});
  await io.create(body);
  x=await lookup();
  check(x,'Не найден созданный счёт 1С');
 }
 if(previous&&!step)check(x.DataVersion===previous.version&&x.Posted&&!x.Аннулирован,
  'Счёт изменился в 1С во время обмена. Проверьте документы');
 if(!agrees(x,target)){
  check(previous&&x.Ref_Key===previous.ref&&x.DataVersion===previous.version&&x.Posted&&!x.Аннулирован&&
   (cancel||job.action==='edit'),'Сумма или график счёта не совпадают с заказом. Проверьте 1С');
  await unchanged();
  await mark({kind:'patch',ref:x.Ref_Key,version:x.DataVersion});
  await io.patch(x.Ref_Key,target);
  x=await lookup();
  check(x&&agrees(x,target),'Изменения счёта в 1С не подтверждены');
 }
 // PATCH проведённого счёта может сохранить Posted. Перепроводим именно его.
 if(!x.Posted||step?.kind==='patch'||step?.kind==='post'&&step.version===x.DataVersion){
  check(step&&(!step.ref||step.ref===x.Ref_Key),'Счёт не проведён. Сверьте его в 1С');
  await unchanged();
  await mark({kind:'post',ref:x.Ref_Key,version:x.DataVersion});
  await io.post(x.Ref_Key);
  x=await lookup();
 }
 check(x?.Posted&&agrees(x,target),'Проведение счёта 1С не подтверждено');
 return {ref:x.Ref_Key,version:x.DataVersion,number:x.Number,posted:true,annulled:cancel};
}
module.exports={gateway,verify,sync,find,fitsOrder,amounts};
