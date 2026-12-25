const { cents, totalFor } = require('../money');
const { normPhone, EMAIL_RE } = require('../input');
const { mobile } = require('../phones');
const { guid } = require('../onec/identity');
const { read, condition } = require('../onec/audit');
const { fingerprint } = require('../onec/exchange');
const { rub } = require('../html');

class PaymentError extends Error {}
function check(ok, message='Обновите карточку заказа и проверьте оплату.') {
  if (!ok) throw new PaymentError(message);
}

function contacts(o) {
  const d=o.details||{};
  const buyer=normPhone(d.for_other ? d.buyer?.phone : d.phone);
  const recipient=d.for_other && normPhone(d.phone);
  const list=[];
  if (mobile(buyer)) list.push({key:'buyer',label:'Покупатель',phone:buyer});
  if (mobile(recipient) && recipient!==buyer) list.push({key:'recipient',label:'Получатель',phone:recipient});
  return list;
}
function amount(o) {
  return cents(o.total)-o.points_used*100+cents(o.details?.delivery_price||0);
}
function eligible(o) {
  return (o.status==='confirmed' || o.details?.sberLink===true && ['new','shipped'].includes(o.status)) && o.details?.payment==='online' && !o.details.payment_review &&
    !o.cancel_request_id && o.exchange==='synced' && !o.pending_edit &&
    (o.details.method==='pickup' || o.details.method==='courier' && o.details.delivery_price!=null) &&
    Number.isSafeInteger(amount(o)) && amount(o)>0 && totalFor(o.items)===o.total;
}
function matches(o,link) {
  return eligible(o) && link.order_id===o.id && link.edit_revision===o.edit_revision &&
    Number(link.amount_kopecks)===amount(o);
}
function origin(env) {
  try {
    const u=new URL(env.PUBLIC_URL);
    if (u.protocol==='https:'&&!u.username&&!u.password) return u.origin;
  } catch {}
  return '';
}
const publicLink=(env,link)=>origin(env)+'/pay#'+(link.public_code||link.code);
const message=(env,link)=>link.managed
  ? 'Заказ №'+link.order_id+' · '+(Number(link.credit_kopecks)>0?'Доплатить ':'Оплатить ')+
    rub(Number(link.amount_kopecks)/100)+' · '+publicLink(env,link)
  : 'Заказ №'+link.order_id+' на '+rub(Number(link.amount_kopecks)/100)+' · Оплатить '+publicLink(env,link);

async function seller(id,query=read) {
  check(guid(id),'Не определена организация заказа.');
  const rows=await query('Catalog_Организации',['Ref_Key','ИНН'],
    condition([id],'Ref_Key')+' and DeletionMark eq false',2);
  check(rows.length===1 && rows[0].Ref_Key===id && /^\d{10}$/.test(rows[0].ИНН),'Не удалось проверить ИНН организации в 1С.');
  return rows[0].ИНН;
}

// Суммы уже включают распределённую скидку клуба. При частичном наличии
// в проведённом заказе могут быть две строки одной и той же фасовки.
function basket(o,job,env,inn) {
  const doc=job?.doc, total=amount(o);
  check(job?.hash===fingerprint(o) && job.posted && !job.closed && job.action==='poll' &&
    doc?.ЦенаВключаетНДС && doc.Товары?.length>0 && cents(doc.СуммаДокумента)===total &&
    !o.details.delivery_price,'Сначала сверьте состав, доставку и сумму с 1С.');
  const email=env.SBER_PROD_COMPANY_EMAIL?.trim();
  check(EMAIL_RE.test(email||'') && /^\d{10}$/.test(inn) && origin(env),'Проверьте реквизиты продавца.');
  const rates=JSON.parse(env.ONEC_VAT_RATES||'{}');
  // Подарки остаются в УТ. Сверяем их со снимком заказа, включая разделение по наличию.
  const gifts=new Map();
  for (const item of o.items) if (item.price===0 && item.base_price>0) {
    gifts.set(item.name,(gifts.get(item.name)||0)+item.qty);
  }
  const items=[];
  for (const [i,t] of doc.Товары.entries()) {
    const qty=t.КоличествоУпаковок, price=cents(t.Цена), sum=cents(t.СуммаСНДС);
    const label=job.names?.[i], name=label?.trim();
    check(!t.Отменено && name && Number.isSafeInteger(qty) && qty>0,'Проверьте товар и количество в 1С.');
    if (t.Цена===0 && t.СуммаСНДС===0 && t.Сумма===0 && t.СуммаНДС===0) {
      check(gifts.get(label)>=qty,'Проверьте подарки в 1С.');
      gifts.set(label,gifts.get(label)-qty);
      continue;
    }
    const rate=rates[t.СтавкаНДС_Key];
    const taxType=new Map([[10,4],[20,7],[22,13]]).get(rate);
    check(taxType!=null,'Проверьте ставку НДС для чека предоплаты.');
    check(Number.isSafeInteger(price) && price>0 && qty*price===sum,'Проверьте товар и цену в 1С.');
    items.push({positionId:String(items.length+1),itemCode:String(i+1),name:Array.from(name).slice(0,128).join(''),
      quantity:{value:qty,measure:'0'},itemPrice:price,itemAmount:sum,
      paymentObject:'10',paymentMethod:'full_prepayment',tax:{taxType}});
  }
  check([...gifts.values()].every(n=>n===0),'Проверьте подарки в 1С.');
  check(items.reduce((s,i)=>s+i.itemAmount,0)===total,'Сумма товаров в чеке отличается от суммы заказа.');
  return {ffdVersion:'1.2',receiptType:'sell',total,payments:[{type:1,sum:total}],cartItems:{items},
    company:{email,inn,sno:'osn',paymentAddress:origin(env)}};
}

module.exports={PaymentError,check,contacts,amount,eligible,matches,origin,publicLink,message,seller,basket};
