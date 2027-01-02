'use strict';
import type { Row, Snapshot } from './serverTypes.cts';
import type { Markup } from './uiAssets.mts';
type Field = [label: string, value: unknown];
type Slot = string | Markup | false | null;
type Products = { snapshot?: Snapshot | undefined; entry?: Row; kind?: string | undefined; publicPage?: boolean };
type Card = {
  buyerPayment?: {revision:string;waiting:boolean;nonce?:string|undefined}; paymentOnly?: boolean;
  title?: string; kind?: string; staff?: boolean; admin?: boolean; prior?: Slot;
  snapshot?: Snapshot; items?: Row[]; actions?: Slot; badges?: Slot | Slot[]; notices?: Slot;
  edit?: Row | false; token?: string; customer?: Field[]; delivery?: Field[]; deliveryNote?: Slot;
  processing?: Field[]; instructions?: Row | false; extra?: Slot; price?: Field[];
  goods?: number | null; fee?: number | null; settlement?: Slot; payment?: Slot;
  below?: Slot; amount?: string; meta?: Slot; unavailable?: boolean;
};
// The list projection is the source for the header, delivery and settlement.
// All amounts below are integer kopecks. Extra fields are supplied by the
// authorised handler, never fetched by the renderer or inferred from the URL.
const {html,rub,time,reactScreen}=require('./view.cts').helpers;
const {base}: import('./v2Checkout.cts').Module=require('./v2Checkout.cts');
const {productUrl,thumbProps,paymentThumb}: typeof import('./catalogView.mts')=require('./catalogView.mts');
const present=(v: unknown)=>v!=null&&v!==''&&v!==false;
const slot=(value: unknown)=>present(value)?html`${value}`:null;
const details=(entries: Field[])=>entries.filter(([,value])=>present(value)).map(([label,value])=>[label,String(value)]);
function pairs(entries: Field[]){
  const fields=details(entries);
  return fields.length?reactScreen('orderPairs',{fields}):'';
}
function productRows(lines: Row[],staff=false,{snapshot,entry,kind=entry?.row?.order?.details?.kind,publicPage=false}: Products={}){
  const match=require('./catalog.cts').ready(snapshot)&&require('./deskRepeat.cts').matcher(snapshot);
  let firstPhoto=true;
  return lines.map((l: Row,i: number)=>{
    const raw=entry?.lines?.[i]||l;
    const product=!staff&&!entry&&!publicPage?l.product:match&&match.product(raw,entry?.origin==='archive',staff);
    const link=!publicPage&&productUrl(kind,product?.id);
    const name=[l.brand&&!String(l.name).startsWith(l.brand)&&l.brand,l.name||l.sku||'Товар'].filter(Boolean).join(' · ');
    const qty=l.qty==null?'—':l.qty;
    const sum=Object.hasOwn(l,'sum')?l.sum:l.cash??(l.unit!=null&&l.qty!=null?l.unit*l.qty:null);
    const thumb=publicPage?paymentThumb(product||{},firstPhoto):thumbProps(product||{},!!product?.original);
    if(thumb.src)firstPhoto=false;
    return {link:link||null,thumb,title:name,
      sub:[l.sku&&'Арт. '+l.sku,l.pack,l.cancelled&&'Отменено'].filter(Boolean).join(' · '),
      details:[l.supply>0&&'Под обеспечение · '+l.supply+' шт.',
        staff&&l.seriesChoice?.length>0&&'Выбрано по сериям · '+l.seriesChoice.reduce((s: number,p: {packs: number})=>s+p.packs,0)+' шт.',
        staff&&l.seriesText,staff&&(l.manual||l.manualPrice)&&'Цена назначена менеджером'].filter(Boolean),
      stock:slot(l.stockText),quantity:l.unit!=null?qty+' × '+rub(l.unit):qty+' шт.',
      sum:l.unpriced?'Цену назначит менеджер':rub(sum)};
  });
}
function products(lines: Row[],staff: boolean,options: Products){
  return reactScreen('orderProducts',{products:productRows(lines,staff,options)});
}
function repeatUrl(key: string,subject?: string){
  return base+'/new?repeat='+key+(subject?'&subject='+subject:'');
}
const day=(value: string)=>/^\d{4}-\d\d-\d\d$/.test(value)?value.split('-').reverse().join('.'):value;
function paymentFields(p: Row,staff: boolean) {
  const summary: import('./staffOrder.mts').PaymentSummary | undefined = p.paymentSummary;
  const fields: Field[] = [['Способ оплаты',p.payLabel||p.payMethod||'Не указан'],
    ['Статус оплаты',p.paymentView?null:p.pay==='Оплачен'?'Оплачено':p.pay||'Нет данных']];
  if (summary && (!p.paymentView||summary.paid>0&&summary.due!==0)) {
    const {paid,due,checkedAt,previous} = summary;
    if (previous) fields.push([staff?'Последние данные 1С':'Последние данные',
      (checkedAt?time(checkedAt)+' МСК. ':'')+(staff?'До сверки не запрашивайте оплату повторно.':'До сверки не оплачивайте повторно.')]);
    fields.push(['Уже оплачено',rub(paid)],due<0?['Переплата',rub(-due)]:['Остаток',rub(due)]);
  }
  return details(fields);
}
function render(p: Row,{buyerPayment,paymentOnly,title,kind,staff=false,admin=false,prior,snapshot,items=[],actions,badges,notices,edit,token,customer=[],delivery=[],
    deliveryNote,processing=[],instructions,extra,price=[],goods,fee,settlement,payment,below,amount,meta,unavailable=false}: Card={}){
  const source=p.entry?.row?.order;
  const notes=unavailable?{}:source?require('./actingCustomer.cts').customerNotes(source,staff):p;
  const fields: Field[]=[['Комментарий к заказу',notes.orderNote],['Для курьера',notes.addr_note],['Пожелания по времени',notes.wish]];
  const seen=new Set<string>();
  function unique(value: unknown){
    const s=typeof value==='string'&&value.trim();
    if(!s||seen.has(s))return '';
    seen.add(s);
    return s;
  }
  delivery=delivery.concat(fields.map<Field>(([label,value])=>[label,unique(value)]));
  if(staff&&!unavailable&&instructions)processing=[...processing,['Комментарий для 1С',unique(instructions.order)],
    ['Для доставки',unique(instructions.delivery)]];
  const pickup=p.method==='Самовывоз',hasDelivery=!!(p.method||p.due||p.shipDate||p.address||delivery.some(([,v])=>present(v)));
  const destination=pickup?'Пункт выдачи':'Адрес';
  const handling=staff&&details([['Склад',p.warehouse],[p.ownerOnly?'Ответственный за клиента':'Менеджер 1С',p.manager],...processing]);
  const buyer=staff&&details([['Покупатель',p.name],['Питомник',p.kennel&&p.kennel!==p.name?p.kennel:null],['Телефон',p.phone],...customer]);
  const deliveryFields=details([[destination,p.address],[p.requested?'Желаемая дата · на согласовании':'Дата получения',day(p.due)],
    ['Отгрузка',!p.due&&day(p.shipDate)],...delivery]);
  const total=p.pendingPrice?(p.total?'Товары с ценой':'Итого'):p.provisional?'Итого без доставки':'Итого';
  const shipping=p.provisional?'Не согласована. Уточнит менеджер':fee==null?null:fee?rub(fee):'Бесплатно';
  const change=require('./orderChangeView.cts');
  const reading=admin&&p.paymentView&&p.entry&&require('./paymentDisplay.mts').bankReading(p.entry);
  const bankInfo=reading&&typeof reading.orderStatus==='number'?
    details([['Статус банка',reading.orderStatus],['Код ответа',reading.actionCode],
      ['Прежняя сводка',p.entry.origin==='site'&&p.entry.row?.related?.payment?.state==='paid'&&reading.state!=='paid'?'Отмечено как оплачено':null]]):[];
  const section={buyerPayment,paymentFields:paymentFields(p,staff),paymentView:p.paymentView,bankInfo,
    settlement:slot(settlement),payment:slot(payment)};
  if(paymentOnly)return reactScreen('orderPayment',section);
  return reactScreen('orderCard',{
    staff,title:title||'Заказ № '+p.number,created:p.date&&time(p.date),cancelled:p.tone==='cancelled',status:p.status,
    meta:slot(meta),badges:slot(badges),notices:slot(notices),actions:slot(actions),
    controls:edit?change.controls(edit,token,admin):null,
    products:productRows(items,staff,{snapshot,entry:p.entry,kind}),
    buyer:buyer||[],hasDelivery,unavailable,method:p.method,deliveryFields,deliveryNote,extra:slot(extra),
    handling:handling||[],price:details([['Товары',goods==null||p.pendingPrice?null:rub(goods)],[pickup?'Самовывоз':'Доставка',shipping],...price]),
    total:total+' · '+(p.pendingPrice&&!p.total?'Цена уточняется':amount??rub(p.total)),
    ...section,below:slot(below),
    timeline:staff?change.changes(edit,admin&&prior):null
  });
}
function purchase(order: Row,{actions,title,kind,offer}: { actions: Slot; title: string; kind: string; offer?:import('./v2Bank.cts').Offer }){
  return render({...order,paymentSummary:offer?undefined:order.paymentSummary,method:order.method||order.receiving,status:order.statusLabel,
    payLabel:order.payLabel||order.payMethod||order.payment},{
    title,kind,below:actions,items:order.items,fee:order.fee,payment:offer?require('./v2Receipts.cts').paymentPanel(offer,false):null,
    goods:order.fee!=null&&order.total!=null?order.total-order.fee:null});
}
module.exports={render,purchase,products,productRows,pairs,repeatUrl};
