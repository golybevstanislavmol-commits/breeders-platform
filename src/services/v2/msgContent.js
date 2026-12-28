'use strict';
const {rub}=require('../../html');
const {compare}=require('./orderDifference');
const money=n=>rub(Number(n)/100);
// Never point a simulator message at a live order with the same number.
function url(id,env=process.env){
 const domain=env.RAILWAY_PUBLIC_DOMAIN;
 const publicTest=env.LL_MODE==='preview'&&require('../../config').iamEnabled(env)&&
   /^[a-z0-9-]+\.up\.railway\.app$/.test(domain)&&env.LL_PREVIEW_PUBLIC_HOST===domain&&
   env.PUBLIC_URL==='https://'+domain;
 return (publicTest?env.PUBLIC_URL:'')+'/p/'+id;
}
const stamp=d=>new Date(d).toLocaleString('ru-RU',{dateStyle:'short',timeStyle:'short',timeZone:'Europe/Moscow'})+' МСК';
const day=new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'long',timeZone:'UTC'});
function date(value){
 const at=Date.parse(value);
 return Number.isFinite(at)?day.format(at):'';
}
// Order notifications are plain text. Keep user-supplied line breaks, markup
// and embedded links out of the fields next to a payment instruction.
const field=value=>String(value??'').replace(/<[^<>]*>/g,'').replace(/[<>\u202a-\u202e\u2066-\u2069]/g,'')
 .replace(/\b(?:https?:\/\/|www\.)\S+/gi,'').replace(/\s+/g,' ').trim();
function changes(info){
 const delta=compare(info.before,info.after);
 return {
   items:!!delta.lines?.length,
   fee:!!delta.fee,
   deliveryDate:info.after?.method==='delivery'&&info.before?.method==='delivery'&&(!!delta.day||info.intervalChanged===true),
   before:delta.total?.before
 };
}
const mode=d=>d.method==='delivery'?'Доставка':'Самовывоз';
function content(o,kind,channel,{info,s,bank,point,change}){
 const d=o.details,p='Заказ № '+o.id,total=rub(o.total),link=url(o.id);
 const dateLine=[mode(d),date(d.date||(d.method==='pickup'?d.desiredDate:null))||'по согласованию',field(d.interval)].filter(Boolean).join(' ');
 const paid=bank?bank.state==='paid'||bank.state==='overpaid':Number(s?.paid)>=Math.round(o.total*100);
 const due=bank?.canPay?'К оплате '+money(bank.due)+'. '+link:
   paid?'Оплачено.':!bank?'При получении '+money(Math.max(0,Math.round(o.total*100)-Number(s?.paid||0)))+'.':
   bank.review?'Проверяем оплату. Не оплачивайте повторно.':'';
 switch(kind){
 case 'accepted':{
   const main=p+' подтверждён. '+dateLine+'. Итого '+total+'.'+
     (d.payment!=='online'?'':paid?' Оплачено.':bank?.review?' '+due:' Ссылку на оплату пришлём отдельно.');
   if(channel!=='email')return main;
   return [main,...o.items.map(i=>[field(i.name),field(i.pack),i.qty+' × '+money(i.unit),money(i.gross),
     i.gift?'В подарок '+i.gift+' шт.':''].filter(Boolean).join(' · ')),
     'Товары '+money(d.gross),'Скидка '+money(d.discount),'Списано баллов '+o.points_used,
     'Доставка '+(d.feeCents?money(d.feeCents):'бесплатно'),'Итого '+total,field(d.address),field(d.paymentLabel)].join('\n');
 }
 case 'changed':{
   const fee=change?.fee&&(d.redeliveryCents!=null?'Повторный выезд '+money(d.redeliveryCents)+'.':'Стоимость доставки '+money(d.feeCents)+'.');
   const amount=change?.before!=null?'Было '+money(change.before)+'.':'';
   const extra=bank?.review?due:bank?.overpaid?'Переплата '+money(bank.overpaid)+'. Свяжитесь с менеджером.':
     bank?.canPay&&bank.paid?'Внесено '+money(bank.paid)+'. Доплатить '+money(bank.due)+'. '+link:due;
   return [p+' изменён.',change?.items&&'Изменился состав заказа.',dateLine+'.',
     change?.deliveryDate&&!d.interval&&'Время уточняется.',fee,amount,'Итого '+total+'.',extra].filter(Boolean).join(' ');
 }
 case 'cancelled':return p+' отменён.';
 case 'payment_ready':case 'payment_reminder':return p+(bank.paid?' · доплата.':' можно оплатить.')+' К оплате '+money(bank.due)+'. Ссылка действует до '+stamp(bank.expires)+'. '+link;
 case 'received':return p+' оплачен. Получили '+money(info.paid)+'. Спасибо за покупку!';
 case 'refund':return p+' · возврат '+money(info.amount)+'.';
 case 'shipped':return p+' у курьера. '+dateLine+'. '+due;
 case 'delivery_failed':return p+' не удалось вручить. Менеджер свяжется с вами, чтобы согласовать получение.';
 case 'pickup_paused':return p+'. Выдача приостановлена. Пока не приезжайте. Менеджер согласует с вами новую дату.';
 case 'pickup_reminder':case 'ready':return p+(kind==='ready'?' можно забирать. ':' ждёт вас. ')+field(d.address)+' '+field(point?.hours)+'. '+due+
   (bank?.canPay?' Можно оплатить на месте.':'');
 }
}
function short(o,kind,point){
 const p='ЛигаЛап. Заказ №'+o.id;
 if(kind==='pickup_paused')return p+'. Выдача приостановлена. Пока не приезжайте.';
 if(kind==='withdraw_recipient')return p+'. Получение изменилось. Ехать не нужно.';
 if(kind==='delivery_failed')return p+' не удалось вручить.';
 const delivery=date(o.details.date);
 if(kind==='changed'){
   const title=p+'. Доставка '+(delivery||'по согласованию');
   const interval=field(o.details.interval)||'время уточняется';
   return title+(interval&&title.length+interval.length<=68?' '+interval:'')+'.';
 }
 if(kind==='shipped')return p+' у курьера.'+(delivery?' Доставка '+delivery+'.':'');
 const ready=p+' готов. ';
 const addr=field(o.details.address||o.address);
 const hours=field(point?.hours),city=field(point?.city);
 const variants=[addr+' '+hours,addr,city+' '+field(point?.address),city+' '+hours,city];
 return variants.map(v=>v.trim()).filter(Boolean).map(v=>ready+v).find(t=>t.length<=70)||p+' можно забирать.';
}
module.exports={content,changes,short,url};
