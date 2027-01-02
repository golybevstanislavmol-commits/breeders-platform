'use strict';
import type { Row, Store, Snapshot, HistoryIndex } from './serverTypes.cts';
const {html,phoneMask,time,accountScreen,reactScreen}=require('./view.cts').helpers;
const {repeatRef}=require('./deskRepeat.cts');
const {summary,feed,amountOf}=require('./cabinets.cts');
const roles=require('./roles.mts');
const {profilePages,profileTitle}=require('./profilePages.mts');
const history=require('./customerHistory.cts');
const {paymentText,listKey}=require('./staffView.cts');
const desk=require('./v2Checkout.cts');
const {productUrl,thumbProps}=require('./catalogView.mts');

const labels: Record<string, string>={clarify:'Нужно уточнение',pending:'На рассмотрении',approved:'Одобрена',rejected:'Отклонена'};
const dateLabel=(value: string)=>{
  const d=Date.parse(value);
  if(!Number.isFinite(d))return '—';
  const offset=Math.floor((Date.now()+10800000)/86400000)-Math.floor((d+10800000)/86400000);
  if(offset!==0&&offset!==1)return time(value);
  return (offset?'Вчера':'Сегодня')+', '+time(value).slice(-5);
};
function staffOrders(profile: Row,recent: Row[],nonce: string){
  const orders=recent.map((r: Row)=>{
    const e=r.entry,kind=e.row?.order?.details?.kind;
    // An unlinked document still needs an explicit choice on the card.
    const linked=e.origin==='site'?desk.buyerOf(e.row):r.subject&&(e.origin==='archive'||e.uid||e.contact);
    const key=linked&&repeatRef(e);
    const sub=[r.number?'№ '+r.number:'Без номера',paymentText(r),roles.shopper(kind)&&roles.title(kind),
      r.manager&&'Менеджер · '+r.manager].filter(Boolean).join(' · ');
    return {title:r.name||r.kennel||'Покупатель не указан',sub,
      url:r.path,amount:amountOf(r),at:time(r.date),date:dateLabel(r.date),status:r.status,
      repeat:key?{href:require('./orderCard.cts').repeatUrl(key,e.origin==='archive'?r.subject:null),number:r.number||e.ref}:null};
  });
  const feed=reactScreen('homeOrders',{staff:true,personal:roles.manager(profile.role),
    token:profile.token,listKey:profile.hasArchive?listKey(profile.token):'',orders});
  return html`${feed}${phoneMask(nonce)}${profile.role==='admin'&&require('./actingView.cts').shortcut(profile.token)}`;
}
function ownOrders(profile: Row,snapshot: Snapshot,partial: boolean){
  const recent=history.purchases(profile,{drafts:true}).slice(0,3);
  const catalog=recent.length?new Map(snapshot?.products?.map((p: Row)=>[p.id,p])):null;
  function photos(order: Row){
    const products=order.items.slice(0,2).map((item: Row)=>history.productFor(order,item,catalog)).filter(Boolean);
    const packs=new Map<number, Row>(products.map((p: Row)=>[p.id,p]));
    return Array.from(packs.values(),p=>({
      href:productUrl(profile.role,p.id),title:[p.name,p.pack].filter(Boolean).join(' · '),...thumbProps(p)
    }));
  }
  return reactScreen('homeOrders',{staff:false,readOnly:!!profile.readOnly,partial:!!partial,
    orders:recent.map((o: Row)=>({title:history.title(o),url:history.path(o),photos:photos(o),
      sub:[o.method||o.receiving,paymentText(o)].filter(Boolean).join(' · '),at:time(o.date),date:dateLabel(o.date),status:history.status(o),
      amount:amountOf(o),repeat:history.repeatLink(profile,o,snapshot)}))});
}
function home({profile,store,index,snapshot,applicationBox,phoneNonce,partial,trials,orderViewer}: { profile: Row; store: Store; index: HistoryIndex; snapshot: Snapshot; applicationBox: Row; phoneNonce: string; partial: boolean; trials: Row[]; orderViewer: Row }){
  const {role,personal:data,defaultsSaved}=profile,staff=roles.staff(role),owner=role==='owner',admin=role==='admin';
  const saved=(staff||role==='applicant')&&applicationBox?.get();
  let shortcut: Row | undefined,main,primary;
  if(staff){
    delete profile.defaultsSaved;
    const rows=feed(store,index,trials,role);
    const team=role==='lead'||admin?summary(store,index,trials,role,rows):null;
    const mismatch=admin&&team.issues.find((i: Row)=>i.invoice&&!i.cancelled);
    primary=['/manager/v2-orders','plus','Создать заказ'];
    const recent=admin?rows:rows.filter((r: Row)=>r.owner===orderViewer?.key);
    main=staffOrders(profile,recent.slice(0,3),phoneNonce);
    shortcut=[
      mismatch&&[mismatch.path+'#invoice','git-compare-arrows','Сверить заказ № '+mismatch.number,'Сумма счёта отличается от заказа'],
      (admin||role==='lead'&&profile.allowDiscounts!==false)&&['/admin/discounts','shopping-bag','Скидки на товары','Размер, сроки и история изменений'],
      admin&&profile.breedReviews!=null&&['/admin/breeds','paw-print','Новые породы · '+profile.breedReviews,'Проверить предложения клиентов'],
      admin&&profile.accessReviews!=null&&['/access/reviews','shield-check','Помощь со входом · '+profile.accessReviews,'Проверить обращения клиентов'],
      profile.reviewAccess===true&&['/applications','file-text','Новые клиенты · '+(profile.applicationCount??0),'Проверить анкеты и назначить менеджера'],
      profile.taskCount!=null&&['/tasks','clipboard-list','Задачи · '+profile.taskCount,'Первый контакт с клиентами'],
      profile.reviewAccess==null&&['/applications','clipboard-list','Заявки в клуб',labels[saved?.status]||'Проверить анкеты'],
      admin&&profile.hasEmployees&&['/admin/staff','users','Сотрудники','Менеджеры, права доступа и привязка к 1С'],
      admin&&profile.hasLogistics&&['/admin/delivery','map-pin','Логистика','Зоны, тарифы, рейсы и самовывоз'],
      admin&&['/admin/catalog-filters','sliders-horizontal','Фильтры и характеристики','Порядок, видимость и выделение в каталоге'],
      roles.manager(role)&&['/profile','settings','Настройки заказов','Склад и менеджер 1С по умолчанию'],
      team&&['/team','users','Заказы отдела','Всего заказов · '+team.total],
      profile.hasArchive&&roles.allowed(role,'/history/report',false)&&['/history/report','list-ordered','Продажи по менеджерам','По данным в заказах'],
      admin&&profile.hasArchive&&['/history/review','users','Связать с клиентами','Проверить совпадения в заказах'],
      admin&&['/cjm','git-compare-arrows','Сверка с 1С','Заказы и интеграции'],
      admin&&profile.trialAccess!==false&&['/roles','shield-check','Тестовые кабинеты','Доступ к проверочным ролям']
    ];
  }else if(roles.shopper(role)){
    main=ownOrders(profile,snapshot,partial);
    primary=['/catalog','shopping-bag','Открыть каталог'];
    const next=data.entries.find((e: Row)=>!e.done);
    shortcut=[
      !owner&&profile.hasSites&&['/app/site','house','Сайты питомников','Сайты, животные, помёты и заявки'],
      [profilePages.details,'paw-print',profileTitle(owner,data.name),
        [data.name,(owner||!data.name?.includes(';'))&&data.breed,data.city].filter(Boolean).join(' · ')||(owner?'Добавить питомца':'Добавить питомник')],
      owner?['/profile#records','calendar-days','Календарь ухода',next?next.day.split('-').reverse().join('.')+' · '+next.title:'Добавить событие']:
        ['/profile#records','users','Приглашённые семьи','Сохранено приглашений · '+data.entries.length],
      [profilePages.addresses,'map-pin','Мои адреса','Адреса доставки'],
      [profilePages.notifications,'settings','Уведомления','Email для заказов']
    ];
  }else{
    const sessionOnly=applicationBox?.sessionOnly;
    primary=['/application','file-text',saved?.status==='clarify'?'Уточнить анкету':saved?'Моя заявка':'Заполнить анкету'];
    const next=saved&&!sessionOnly&&({
      pending:'Заявку проверит главный менеджер. После одобрения вы сможете открыть каталог.',
      clarify:'Откройте анкету, внесите уточнения и отправьте её повторно.',
      rejected:'Откройте заявку, чтобы узнать причину решения.',
      approved:'Заявка одобрена. Войдите в кабинет покупателя по своему телефону.'
    } as Record<string,string>)[saved.status];
    main=reactScreen('applicantHome',{
      saved:!!saved,status:sessionOnly&&saved?'Черновик анкеты':labels[saved?.status]||'Заявка ещё не подана',
      summary:saved&&[roles.title(saved.kind),saved.city].filter(Boolean).join(' · '),next
    });
    shortcut=[];
  }
  if(profile.canSetPassword)shortcut.push(['/password','shield-check','Пароль для входа','Задать или изменить пароль']);
  return accountScreen({role,primary,shortcuts:shortcut.filter(Boolean),token:profile.token,main,
    passwordSaved:!!profile.passwordSaved,partial:!!partial,defaultsSaved:!!defaultsSaved,contact:profile.contact});
}
module.exports={home};
