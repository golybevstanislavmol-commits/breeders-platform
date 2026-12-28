const {paymentNote,onReceipt}=require('../paymentMethods');
const {rub}=require('../html');

const warning='Перед выдачей проверьте оплату у менеджера. Деньги при доставке не принимайте.';
const line=d=>'Оплата: '+paymentNote(d.payment,d.paymentLabel);

// Переписываем только блок оплаты. Одинаковая строка в свободном комментарии
// или в пожеланиях для курьера не является частью шаблона.
function paymentNotes(value,old,next,delivery,total){
 if(typeof value!=='string'||!value||!old?.payment)return value;
 const parts=value.split(/(\r\n?|\n)/);
 const matches=[];
 for(let i=0;i<parts.length;i+=2){
  if(/^(?:Комментарий|Для курьера):/.test(parts[i]))break;
  if(parts[i]===line(old))matches.push(i);
 }
 if(matches.length!==1)return value;
 const i=matches[0],separator=parts[i+1]||parts[i-1]||'\n';
 let count=1;
 if(delivery){
  // Старая печатная инструкция относилась ко всей сумме, включая уже внесённую часть.
  if(parts[i+2]===warning)count+=2;
  if(Number.isFinite(total)&&parts[i+count+1]==='К получению: '+rub(total))count+=2;
 }
 const replacement=[line(next)];
 if(delivery&&(!onReceipt(next.payment)||next.payment_review))replacement.push(warning);
 parts.splice(i,count,replacement.join(separator));
 return parts.join('');
}
module.exports={paymentNotes};
