const {paymentNote,onReceipt}=require('../paymentMethods');

const warning='Перед выдачей проверьте оплату у менеджера. Деньги при доставке не принимайте.';
const line=d=>'Оплата: '+paymentNote(d.payment,d.paymentLabel);

// В шаблоне сумма может остаться от более ранней версии заказа.
// Разбираем только целую строку с суммой в рублях, без свободного текста.
function collectionLine(value){
 if(typeof value!=='string')return null;
 const match=/^К получению: (0|[1-9]\d*|[1-9]\d{0,2}(?:[ \u00a0\u202f]\d{3})+)(,\d{1,2})?[ \u00a0\u202f]₽$/u.exec(value);
 if(!match)return null;
 const amount=Number(match[1].replace(/\s/g,'')+(match[2]||'').replace(',','.'));
 return Number.isSafeInteger(Math.round(amount*100))?amount:null;
}

// Переписываем только блок оплаты. Одинаковая строка в свободном комментарии
// или в пожеланиях для курьера не является частью шаблона.
function paymentNotes(value,old,next,delivery){
 if(typeof value!=='string'||!value||!old?.payment)return value;
 const parts=value.split(/(\r\n?|\n)/);
 const matches=[];
 for(let i=0;i<parts.length;i+=2){
  if(/^\s*(?:Комментарий|Для\s+курьера)\s*:/iu.test(parts[i]))break;
  if(parts[i]===line(old))matches.push(i);
 }
 if(matches.length!==1)return value;
 const i=matches[0],separator=parts[i+1]||parts[i-1]||'\n';
 let count=1;
 if(delivery){
  // Старая печатная инструкция относилась ко всей сумме, включая уже внесённую часть.
  if(parts[i+2]===warning)count+=2;
  if(collectionLine(parts[i+count+1])!==null)count+=2;
 }
 const replacement=[line(next)];
 if(delivery&&(!onReceipt(next.payment)||next.payment_review))replacement.push(warning);
 parts.splice(i,count,replacement.join(separator));
 return parts.join('');
}
module.exports={paymentNotes,collectionLine};
