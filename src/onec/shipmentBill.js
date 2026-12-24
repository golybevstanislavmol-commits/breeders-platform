const {guid}=require('./identity');
const {fitsOrder}=require('./orderInvoice');
const {validDay}=require('../delivery/runs');
const {cents}=require('../money');

function amount(n){
 return Number.isFinite(n)&&n>=0&&Number.isSafeInteger(cents(n))&&cents(n)/100===n?n:null;
}

// Берём только отдельную служебную строку. «Сумма заказа» при оплате по
// ссылке и свободный текст после «Для курьера» не являются поручением взять деньги.
function collection(text){
 let value=null;
 for(const raw of String(text||'').split(/\r\n?|\n/)){
  const line=raw.trim();
  if(/^Для\s+курьера\s*:/iu.test(line))break;
  const label=line.match(/^К\s+(?:получению|оплате)\s*:/iu);
  if(!label)continue;
  const match=line.slice(label[0].length).trim().match(
   /^(\d{1,3}(?:[ \u00a0\u202f]\d{3})+|\d+)([.,]\d{1,2})?\s*(?:₽|руб\.?|р\.?)?$/iu);
  if(value!==null||!match)return {value:null,invalid:true};
  value=amount(Number(match[1].replace(/\s/g,'')+(match[2]||'').replace(',','.')));
  if(value===null)return {value:null,invalid:true};
 }
 return {value,invalid:false};
}

function validBill(bill,order){
 if(!bill||!fitsOrder(bill,order)||bill.Posted!==true||bill.Аннулирован||
    typeof bill.Number!=='string'||!bill.Number.trim()||typeof bill.DataVersion!=='string'||!bill.DataVersion.trim()||
    !(amount(bill.СуммаДокумента)>0))return false;
 const stages=bill.ЭтапыГрафикаОплаты;
 const stage=stages?.[0];
 return Array.isArray(stages)&&stages.length===1&&stage?.СуммаПлатежа===bill.СуммаДокумента&&
  stage.ПроцентПлатежа===100&&!stage.ЭтоЗалогЗаТару&&typeof stage.ДатаПлатежа==='string'&&
  stage.ДатаПлатежа.startsWith('20')&&validDay(stage.ДатаПлатежа.slice(0,10));
}

async function readBill(order,io){
 const {value:collect,invalid}=collection(order.ДополнительнаяИнформацияПоДоставке);
 const total=amount(order.СуммаДокумента);
 const result=(kind,bill=null)=>{
  const sum=bill?.СуммаДокумента??null;
  if(bill&&(sum!==total||collect!==null&&collect!==total))kind='mismatch';
  else if(invalid&&!kind)kind='invalid';
  return {
   invoice:bill?{ref:bill.Ref_Key,version:bill.DataVersion,number:bill.Number,posted:true,annulled:false}:null,
   warning:kind?{order:total,invoice:sum,collect,kind}:null
  };
 };
 if(!guid(order.Ref_Key)||total===null)return result('invalid');
 const rows=io.findActive?await io.findActive(order.Ref_Key):await io.find(order.Ref_Key);
 if(!Array.isArray(rows))return result('ambiguous');
 const active=rows.filter(b=>b?.DeletionMark!==true&&b?.Аннулирован!==true);
 if(!active.length)return result('missing');
 if(active.length>1)return result('ambiguous');
 // После отгрузки 1С может уменьшить заказ, оставив прежнюю сумму счёта.
 // Сохраняем проверенную связь и явно показываем расхождение менеджеру.
 return validBill(active[0],order)?result(null,active[0]):result('invalid');
}
// Получение состава и разрешение на запись — разные решения. Текст
// предупреждения с суммами остаётся доступен только администратору.
function writeBlock(shipment){
 return shipment?.warning?.kind==='mismatch'
  ?'Изменение и отмена заказа приостановлены до сверки с администратором.':'';
}
module.exports={readBill,writeBlock};
