// Текст из УТ остаётся в снимке обмена. При правке товаров он не должен
// попасть в комментарий покупателя или замениться шаблоном сайта.
const {rub}=require('../html');
const {onReceipt}=require('../paymentMethods');
const info='ДополнительнаяИнформацияПоДоставке';
const amount=/^\s*(?:К получению|Сумма заказа|К оплате)\s*:/iu;
const lines=text=>text.split(/\r\n?|\n/);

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
 if(!job.received||!Number.isFinite(doc.СуммаДокумента)||!sameDelivery(o.details,revision.details||o.details)||
  !onReceipt(o.details.payment)||o.details.payment_review)return;
 // Сумму берём из подготовленного документа, а не из произвольного текста.
 const collect='К получению: '+rub(doc.СуммаДокумента);
 if(revision.details&&(!Object.hasOwn(revision,'comment')||(revision.comment||'')===(o.comment||''))){
  doc.Комментарий=preserve(job.doc.Комментарий,doc.Комментарий,collect,false);
 }
 if(doc[info])doc[info]=preserve(job.doc[info],doc[info],collect,true);
}
module.exports={alignNotes};
