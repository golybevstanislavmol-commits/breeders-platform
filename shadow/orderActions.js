'use strict';

const {paymentOption}=require('../src/paymentMethods');

// Only quantities survive a repeat. Keep the gift calculation identical to
// deskRepeat.matcher, which still verifies the current pack and price.
function repeatQty(line,grouped=false){
  if(!line||line.cancelled)return 0;
  if(grouped)return Number(line.pack>0?line.pack:line.qty);
  return Number(line.qty)-Number(line.offerGiftQty??line.autoGift??(line.offerGift?line.qty:0));
}
function canRepeat(lines,grouped=false){
  return Array.isArray(lines)&&lines.some(line=>{
    const n=repeatQty(line,grouped);
    return Number.isSafeInteger(n)&&n>0;
  });
}
// Customer rows have already been matched to the current storefront.
function eligible(row){
  const p=row?.p;
  return !!p&&(!p.manualPrice||p.manualPrice===true&&Number.isSafeInteger(p.id)&&!!p.sku)&&
    !row.cancelled&&Number.isSafeInteger(row.qty)&&row.qty>0&&row.qty<=999;
}

function alternatives(settings,payment,allowed=()=>true){
  return settings.payments.filter(k=>k!==payment&&allowed(k)).map(key=>({
    key,label:paymentOption(settings,key)?.[0],form:settings.onecPaymentForms?.[key]||''
  })).filter(p=>p.label);
}

const reasons={
  profile:'Заказ недоступен для изменения.',
  cancelled:'Заказ отменён или ожидает решения об отмене.',
  delivered:'Заказ выполнен.',
  closed:'Заказ закрыт.',
  warehouse:'Заказ передан на склад или в доставку. Изменения недоступны.',
  unknownWarehouse:'Состояние склада не подтверждено.',
  status:'Текущий статус заказа не допускает изменений.',
  bank:'Банковская операция уже запускалась. Сначала сверьте оплату с банком.',
  check:'Проверьте заказ, счёт и остаток к оплате в 1С.',
  lines:'Сверьте состав и сумму заказа.',
  paid:'Заказ полностью оплачен.',
  extra:'Заказ оплачен с переплатой. Сверьте расчёты.'
};

// Caller verifies ownership and the evidence for the order in its own
// transaction. No status by itself proves that the warehouse or bank is idle.
// canPay means a change of method for the verified balance, never a charge.
function decide({status,warehouse,bank,lines,grouped=false,block,reason,editReason,
    total,paid,due,provisional,historical,options}){
  const result={canRepeat:canRepeat(lines,grouped),canEdit:false,canPay:false,paid:null,due:null};
  const deny=(code,detail)=>({...result,block:code,reason:detail||reasons[code]||reasons.check});
  if(block==='profile')return deny(block,reason);
  if(['cancelled','delivered','closed'].includes(status))return deny(status);
  if(warehouse==='locked'||['warehouse','to_ship','prepared','partial','shipped'].includes(status))
    return deny('warehouse');
  if(!['new','confirmed'].includes(status))return deny('status');
  if(bank===true)return deny('bank');
  if(block)return deny(block,reason);
  if(warehouse!=='clear')return deny('unknownWarehouse');
  if(bank!==false)return deny('check');
  if(!result.canRepeat||!Number.isSafeInteger(total)||total<=0)return deny('lines');
  if(lines.length>100)editReason||='В заказе больше 100 позиций. Состав закреплён.';
  if(![paid,due].every(Number.isSafeInteger)||paid<0||total-paid!==due)return deny('check');
  if(due<=0)return deny(due<0?'extra':'paid');
  if(provisional||historical){
    if(paid!==0)return deny('check');
    return {...result,canEdit:!editReason,reason:editReason||(provisional?
      'Сначала уточните стоимость доставки.':'Для смены оплаты нужна свежая сверка.')};
  }
  return {...result,canEdit:!paid&&!editReason,canPay:options===undefined||options.length>0,paid,due,
    reason:paid?'Часть суммы уже внесена. Изменить можно только способ оплаты остатка.':editReason||''};
}

// History carries a warehouse name, never the state of an allocation or a
// dispatch queue. A verified customer permits a repeat, not a document edit.
function archive(entry){
  const valid=entry?.origin==='archive'&&!entry.duplicate;
  const order=valid&&entry.order;
  const status=entry?.statusLabel==='Отменён'?'cancelled':order?.status==='Закрыт'?'closed':
    order?.posted&&order.status==='КОбеспечению'?'confirmed':
    order?.status==='КОтгрузке'?'to_ship':null;
  return decide({status,warehouse:'unknown',lines:valid&&entry.lines,grouped:true,
    block:!valid?'profile':!entry.uid?'unlinked':null,
    reason:'Покупатель не подтверждён. Для повтора выберите клиента.'});
}
module.exports={decide,archive,canRepeat,repeatQty,eligible,alternatives};
