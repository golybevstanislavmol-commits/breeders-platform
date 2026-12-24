// Текст из УТ остаётся в снимке обмена. При правке товаров он не должен
// попасть в комментарий покупателя или замениться шаблоном сайта.
const {rub}=require('../html');
const {onReceipt}=require('../paymentMethods');
const info='ДополнительнаяИнформацияПоДоставке';
const amount=/^\s*(?:К получению|Сумма заказа|К оплате)\s*:/iu;
const lines=text=>text.split(/\r\n?|\n/);

function managerNotes(o){
 return o.created_by&&typeof o.details?.onecNotes?.order==='string'?o.details.onecNotes:null;
}

// Снимок УТ может быть новее формы. Не меняем исходный заказ и его хеш.
function fromDocument(o,doc){
 const notes=managerNotes(o);
 if(!notes||!doc)return o.details;
 const current={...notes};
 if(typeof doc.Комментарий==='string')current.order=doc.Комментарий;
 if(o.details.method==='courier'&&typeof doc[info]==='string')current.delivery=doc[info];
 return {...o.details,onecNotes:current};
}

function applyNotes(o,doc){
 const notes=managerNotes(o);
 if(!notes)return false;
 doc.Комментарий=notes.order;
 if(doc.ТребуетсяДоставка&&typeof notes.delivery==='string')doc[info]=notes.delivery;
 return true;
}

function sameDelivery(a,b){
 return ['method','point','address','date','slot','addr_note','name','phone','for_other','payment','payment_review']
  .every(k=>(a[k]||'')===(b[k]||''))&&
  ['name','phone'].every(k=>a.buyer?.[k]===b.buyer?.[k])&&
  (a.contact||'call')===(b.contact||'call');
}

function preserve(old,fresh,collect,delivery){
 if(!old||!fresh)return fresh;
 const previous=lines(old),next=lines(fresh);
 // Адрес или дату могли исправить в реквизитах УТ, оставив в тексте
 // прежние инструкции. В таком случае используем актуальные данные формы.
 for(const field of ['Курьером · ','Самовывоз · ','Когда: ']){
  const before=previous.find(line=>line.startsWith(field));
  if(before&&before!==next.find(line=>line.startsWith(field)))return fresh;
 }
 const result=[];
 let written=false;
 for(const line of previous){
  if(!amount.test(line))result.push(line);
  else if(!written){
   result.push(collect);
   written=true;
  }
 }
 if(!written){
  if(!delivery)return old;
  result.push(collect);
 }
 return result.join(old.includes('\r\n')?'\r\n':'\n');
}

function alignNotes(job,o,doc,revision){
 // Менеджер передаёт оба текста целиком, в том числе пустые строки.
 // Если меняли только количество, сохраняем последние тексты из УТ.
 const details=revision.details||fromDocument(o,job.doc);
 if(applyNotes({created_by:o.created_by,details},doc))return;
 if(!job.received||!Number.isFinite(doc.СуммаДокумента)||!sameDelivery(o.details,revision.details||o.details)||
  !onReceipt(o.details.payment)||o.details.payment_review)return;
 // Сумму берём из подготовленного документа, а не из произвольного текста.
 const collect='К получению: '+rub(doc.СуммаДокумента);
 if(revision.details&&(!Object.hasOwn(revision,'comment')||(revision.comment||'')===(o.comment||''))){
  doc.Комментарий=preserve(job.doc.Комментарий,doc.Комментарий,collect,false);
 }
 if(doc[info])doc[info]=preserve(job.doc[info],doc[info],collect,true);
}
module.exports={alignNotes,applyNotes,fromDocument};
