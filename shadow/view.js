'use strict';

// Only markup constructed here may bypass escaping, never fields from the mirror.
class Markup { constructor(content) { this.content = content; } }
const escaped = {'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'};
function render(value) {
  if (value == null || value === false) return '';
  if (value instanceof Markup) return value.content;
  if (Array.isArray(value)) return value.map(render).join('');
  return String(value).replace(/[&<>"']/g, c => escaped[c]);
}
function html(parts, ...values) {
  return new Markup(parts.reduce((s, text, i) => s + render(values[i-1]) + text, ''));
}
const statusNames = {new:'Новый', confirmed:'Подтверждён', warehouse:'Передан на склад',
  to_ship:'К отгрузке', prepared:'Подготовлен', partial:'Частично отгружен',
  shipped:'Отгружен', delivered:'Доставлен', cancelled:'Отменён'};
const sourceNames = {ready:'Данные получены', waiting:'Ожидание данных', error:'Ошибка чтения', syncing:'Обновление'};
const methods = {pickup:'Самовывоз', courier:'Курьер', delivery:'Доставка'};
const payments = {qr_cash:'QR или наличные', online:'Онлайн', card:'Карта', cash:'Наличные', qr:'QR', invoice:'Счёт'};
const label = (names, key) => Object.hasOwn(names, key) ? names[key] : key || '—';
const items = v => Array.isArray(v) ? v.filter(x => x && typeof x === 'object') : [];
const missing = v => v === '' || v == null;
const number = v => !missing(v) && Number.isFinite(Number(v));
const cents = v => number(v) ? Math.round(Number(v)*100) : null;
const money = new Intl.NumberFormat('ru-RU', {maximumFractionDigits:2});
const rub = v => number(v) ? money.format(v/100)+' ₽' : '—';
const v2 = o => Number(o.details?.version)===2;
const {amounts}=require('./amount');
const netCents=o=>amounts(o)?.total??null;
const clock = new Intl.DateTimeFormat('ru-RU', {dateStyle:'short',timeStyle:'short',timeZone:'Europe/Moscow'});
const time = v => {
  if(!v&&v!==0)return '—';
  const at=new Date(v);
  return Number.isFinite(at.getTime())?clock.format(at):'—';
};
const orderPath = id => /^[0-9]+$/.test(String(id)) ? '/orders/'+id : null;
const buyerOf = ({order,related}) => {
  const d = order.details || {}, saved = related?.buyer || {};
  if(saved.stopped||saved.unavailable)return {name:saved.name||'Контакт недоступен'};
  const who = d.buyer || (d.for_other || d.recipientOther ? {} : d);
  return {name:who.name || who.recipientName || saved.name, phone:d.buyer_phone || who.phone || who.recipientPhone || saved.phone, email:saved.email};
};

const roles=require('./roles');
const paths=require('./icons');
const screens=require('./dist/server.cjs');
const reactScreen=(name,props)=>new Markup(screens[name]({...props,paths}));
const screen=name=>props=>reactScreen(name,props);
const filterAdmin=screen('filterAdmin');
const discountAdmin=screen('discountAdmin');
const staffTasks=screen('staffTasks');
const customerHistory=screen('customerHistory');
const staffHeaders=screen('staffHeaders');
const staffOrderRow=screen('staffOrderRow');
const productThumb=screen('productThumb');
const staffList=screen('staffList');
const historyControls=screen('historyControls');
const catalogSearch=screen('catalogSearch');
const catalogSuggestions=screen('catalogSuggestions');
const accountScreen=screen('account');
function header(role,active,counts,tools){
  const outside=!!counts?.tools&&!tools;
  const href=!role?'/':roles.shopper(role)&&!counts?.home?'/catalog':undefined;
  const bar=new Markup(screens.header({href,outside,tools:html`${tools||counts?.tools}`,nav:nav(role,active,counts)}));
  return outside?html`${bar}${counts.scripts}`:bar;
}
const links={
  account:['/account','circle-user-round','Кабинет'],catalog:['/catalog','layout-grid','Каталог'],
  favorites:['/favorites','heart','Избранное'],cart:['/cart','shopping-basket','Корзина'],purchases:['/purchases','package','Заказы'],
  create:['/manager/v2-orders','circle-plus','Создать'],orders:['/','package','Заказы'],
  clients:['/clients','users','Клиенты'],tasks:['/tasks','clipboard-list','Задачи'],profile:['/profile','settings','Настройки'],team:['/team','users','Отдел'],
  club:['/club','house','О клубе'],apply:['/application','file-text','Заявка']
};
function nav(role,active,counts={}){
  if(!roles.valid(role))return html``;
  const tabs=roles.shopper(role)?['catalog','favorites','account','purchases','cart','profile']:
    roles.staff(role)?['catalog','create','orders','clients','account',
      ...(active==='account'?[]:['tasks']),...(counts?.home?[]:[role==='admin'?'team':'profile'])]:
      counts?.home||active==='club'?['club','account']:['club','apply','account'];
  return new Markup(screens.navigation({tabs,links,active,counts:counts||{},paths}));
}
function activeTab(title){
  if(title.startsWith('Каталог'))return 'catalog';
  if(title.startsWith('Корзина')||title.startsWith('Оформление'))return 'cart';
  return ({'Клиенты':'clients','Мои заказы':'purchases','Заказы':'orders','Заказы отдела':'orders','Карточка заказа':'orders',
    'Вступление в клуб':'apply','Моя заявка':'apply','Клуб ЛигаЛап':'club','Создать заказ':'create'})[title]||'account';
}
// Versioned by the HTTP asset pipeline. Keep the optional font behaviour
// and load the stylesheet before painting the history controls.
const purchaseStyles=html`<link rel="preload" as="font" type="font/woff2" href="/brand/cyrillic.woff2" crossorigin>
<link rel="preload" as="font" type="font/woff2" href="/brand/latin.woff2" crossorigin>
<link rel="stylesheet" href="/purchases.css">`;
const favicon=html`<link rel="icon" href="/favicon.ico?v=2" type="image/x-icon">`;
const sharedStyles=html`<link rel="stylesheet" href="/style.css">`;
function frame(title, content, token, canCreate=false, role, counts, active=activeTab(title), head, embeddedHeader=false) {
  return screens.layout({
    title, active, content:html`${content}`,
    head:html`${favicon}${head}${title==='Мои заказы'?purchaseStyles:sharedStyles}`,
    header:html`${!embeddedHeader&&header(role,currentSection(title,active,role),counts)}
      ${token&&!role&&html`<nav class="wrap actions"><a href="/">Заказы</a><a href="/catalog">Каталог</a><a href="/cjm">Сверка CJM</a></nav>`}`,
    footer:html`${active!=='catalog'&&active!=='legal'&&!content?.content?.includes('href="/privacy"')&&require('./privacy').footer()}`
  });
}

const phoneMask = nonce => nonce && html`<script src="/deskPhone.js" nonce="${nonce}" defer></script>`;

const accessScreen=screen('access');
const applicationPicker=(name,value)=>new Markup(screens.applicationPicker(name,value||''));
function login({error=false,training,catalogKind,review,resume,phoneNonce,working=false,identifier,intake=false,smsAccess=false}={}) {
  const retry=error&&identifier&&typeof identifier==='string'&&identifier.length<=80?identifier:undefined;
  const local=!working&&review&&review!=='admin';
  const staff=working&&(roles.manager(review)||catalogKind==='manager'||resume==='/admin/discounts');
  const screen=accessScreen({
    view:'login',error:!!error,training,retry,catalogKind,resume,intake,smsAccess,staff,
    role:review,roleTitle:roles.title(review),fixedLogin:local?roles.loginName(review):undefined
  });
  return frame('Вход',html`${screen}${!local&&phoneMask(phoneNonce)}`);
}
function chooser(working=false){
  const about={admin:'Доступы, архив и сверка с 1С',lead:'Сводка отдела и заказы менеджеров',
    manager:'Создание заказа и работа с клиентами',applicant:'Заявка на вступление в клуб',
    breeder:'Питомник и покупки для него',owner:'Питомец, календарь ухода и покупки'};
  return frame('Кабинеты',reactScreen('roleChooser',{
    working,roles:roles.names.map(role=>({role,title:roles.title(role),description:about[role]}))
  }));
}

function orderStage(order){
  const stage=['new','confirmed','shipped'].includes(order.status)&&order.warehouse_status;
  return label(statusNames,stage&&Object.hasOwn(statusNames,stage)?stage:order.status);
}
function documentState(row){
  if(!row.ut||row.failed||row.pending||row.removed)return '';
  const doc=row.ut;
  if(doc.deleted)return 'Документ 1С помечен на удаление.';
  if(doc.totalCents!==0||!(netCents(row.order)>0))return '';
  const lines=items(doc.items);
  const reason=!lines.length?'В документе нет товарных строк.':
    lines.every(i=>i.cancelled)?'Все товарные строки отменены.':
    lines.every(i=>i.cancelled||i.amountCents===0)?'Действующие строки имеют нулевую сумму.':
    'Сумма действующих строк требует сверки.';
  return 'Сумма документа 1С равна нулю. '+reason+(doc.posted?'':' Документ не проведён.');
}
function badgeProps(row) {
  if(row.removed)return {tone:'danger',text:'Отсутствует на сайте'};
  if(row.pending)return {tone:'syncing',text:'Ожидается сверка'};
  if(row.failed)return {tone:'danger',text:row.ut?'Данные 1С устарели':'Ошибка чтения 1С'};
  if(require('./replay/evidence').invoiceReason(row)==='amount')return {tone:'warn',text:'Сверить счёт'};
  if(row.different)return {tone:'warn',text:'Расхождение'};
  if(!row.ut)return {text:'Нет сверки'};
  return {tone:'ready',text:'Сумма совпадает'};
}
const auditBadge=row=>reactScreen('auditBadge',badgeProps(row));
function source(name,state){
  const tone={ready:'ready',error:'danger',syncing:'syncing',waiting:''};
  return {tone:Object.hasOwn(tone,state)?tone[state]:'',text:name+' · '+label(sourceNames,state)};
}
function orderRow(row,manager,diagnostics){
  if(row.origin==='archive')return require('./historyView').rowProps(row);
  const client=manager&&require('./v2Checkout').buyerOf(row)||buyerOf(row);
  const basic={path:orderPath(row.id),name:client.name||'Без имени',phone:client.phone,number:row.id,date:time(row.order.created_at)};
  if(manager)return {...basic,buyer:true,create:require('./v2Checkout').pathFor(row)};
  return {...basic,status:orderStage(row.order),detail:row.draft?'Есть черновик изменений':label(methods,row.order.details?.method),
    amount:rub(netCents(row.order)),badge:diagnostics?badgeProps(row):undefined,changed:time(row.changedAt),revision:row.revision};
}
function list({status,rows,total,page=1,pageSize=30,q='',token,manager=false,trials,role,phoneNonce,unified,archiveWaiting}) {
  const empty = q ? 'По этому запросу заказы не найдены.' :
    status.source==='waiting' ? 'Заказы появятся после подключения базы данных.' :
    status.source==='error' ? 'Не удалось прочитать заказы. Проверьте подключение к базе данных.' :
    status.source==='syncing' ? 'Загружаем заказы.' : 'В этой выборке пока нет заказов.';
  const pages = Math.ceil(total/pageSize);
  const title=manager?'Создать заказ':'Заказы';
  const diagnostics=role==='admin'||!role&&status.training===true;
  const content=reactScreen('orderRegister',{
    title,manager,training:status.training===true,sync:status.syncedAt?'Последняя синхронизация · '+time(status.syncedAt):'Данные ещё не загружены',
    create:!manager&&roles.staff(role),sources:!manager&&(!role||role==='admin')?[source('Заказы',status.source),source('1С',status.onec)]:undefined,
    stale:status.source==='error'&&!!status.syncedAt,failed:diagnostics?status.failed:0,
    trials:trials?.map(r=>({href:'/manager/v2-orders/'+r.id,label:r.buyer+' · '+(r.draft?'Заявка без цен':rub(cents(r.total)))+' · '+time(r.created)})),
    stats:!manager&&diagnostics?{count:unified?.total??status.count,changes:status.changes,different:status.different}:undefined,
    history:unified&&require('./historyView').controlsProps(unified,role),waiting:!!archiveWaiting,
    rows:rows.map(row=>orderRow(row,manager&&status.training===false,diagnostics)),page,pages,token,phoneNonce,q,total,empty
  });
  return frame(title,content,token,!manager&&status.training===false,role);
}

function fields(pairs) {
  return pairs.filter(([,value])=>!missing(value)).map(([name,value])=>[name,String(value)]);
}
function settlement(row) {
  const r = row.related || {}, u = r.ut_payment;
  const attempts = items(r.payments);
  if (!attempts.length && r.payment) attempts.push(r.payment);
  return reactScreen('orderSettlement',{
    totals:fields([['Зачтено в 1С',number(u?.paid)?rub(u.paid):null],['Остаток в 1С',number(u?.due)?rub(u.due):null]]),
    payments:attempts.map(p=>fields([['Платёж',p.bank_number],['Состояние',p.bank_state||p.state],
      ['Сумма',rub(p.amount_kopecks)],['Возвращено',number(p.refunded_kopecks)?rub(p.refunded_kopecks):null],
      ['Дата оплаты',p.paid_at&&time(p.paid_at)]])),
    points:items(r.points).map(p=>({amount:p.amount,note:time(p.created_at)+' · '+(p.comment||p.reason||'')}))
  });
}
function comparison(row,source=false) {
  const {order:o,related:r} = row;
  const ut=row.pending?null:row.ut;
  const {invoiceReason,reasons}=require('./replay/evidence');
  const problem=!row.pending&&invoiceReason(row);
  const net = netCents(o);
  const total=amounts(o);
  return {title:source?'Сверка исходного заказа с 1С':'Сверка с 1С',
    fields:fields([['Заказ в УТ',ut?.number||r?.ut?.number],[source?'Исходная сумма заказа':'Итого с учётом баллов и доставки',rub(net)],
      ['Документ 1С',rub(ut?.totalCents)],['Разница (1С − сайт)',!row.failed&&net!=null&&number(ut?.totalCents)?rub(ut.totalCents-net):null],
      ['Статус в УТ',ut?.status],['Отгрузка',ut?.shippingDate?.slice(0,10)],['Версия 1С',ut?.version]]),
    alerts:[problem&&reasons[problem]+'. До сверки с бухгалтерией не запрашивайте оплату.',
      row.failed&&(ut?'Обновить документ 1С не удалось. Суммы и статусы приведены по последней сохранённой копии.':
        'Не удалось прочитать документ 1С. Сверка пока недоступна.')].filter(Boolean),
    messages:[total?.provisional&&'Стоимость доставки пока неизвестна. Итог предварительный.',
      !v2(o)&&!row.failed&&total?.fee>0&&total.goods===ut?.totalCents&&'Сумма документа совпадает с суммой товаров. На сайте доставка учтена отдельно.',
      row.pending&&'Заказ обновился. Ждём повторного чтения документа 1С.',
      !row.pending&&!row.failed&&!ut&&(r?.ut?.ref?'Документ 1С ещё не прочитан.':'У заказа пока нет связи с документом 1С.'),
      ut&&(ut.deleted?'Документ помечен на удаление':ut.posted?'Документ проведён':'Документ не проведён')].filter(Boolean),
    lines:items(ut?.items).map(i=>({line:i.line,sum:rub(i.amountCents),cancelled:!!i.cancelled,packs:i.packs,quantity:i.quantity,
      product:i.product,warehouse:i.warehouse,series:i.series})),
    invoices:items(ut?.invoices).map(i=>({number:i.number,total:rub(i.totalCents),
      status:i.annulled||i.deleted?'Аннулирован':i.posted?'Проведён':'Не проведён'}))
  };
}
function experiment(row,token,error) {
  const path=orderPath(row.id),value=row.draft||row.order;
  const options=['new','confirmed','shipped','delivered','cancelled'].map(key=>[key,statusNames[key]]);
  if(!options.some(([s])=>s===value.status))options.unshift(['','Выберите статус']);
  return {error,token,options,status:value.status,total:value.total,note:row.draft?.note,revision:row.revision,
    action:!row.removed&&path?path+'/draft':undefined,
    saved:row.draft&&fields([['Статус',label(statusNames,value.status)],['Сумма',rub(cents(value.total))],['Заметка',value.note]]),
    label:v2(row.order)?'Итог в рублях после списания баллов':'Сумма товаров в рублях до списания баллов'};
}
function log(row,history) {
  const changes=items(row.events).sort((a,b)=>Date.parse(b.created)-Date.parse(a.created));
  const versions=items(history).sort((a,b)=>b.revision-a.revision);
  return reactScreen('priorChanges',{
    changes:changes.map(e=>({at:time(e.created),actor:e.actor_name||(e.source==='onec'?'1С':'Сайт'),note:e.note,
      status:e.status&&(e.from_status&&e.from_status!==e.status?label(statusNames,e.from_status)+' → ':'')+label(statusNames,e.status),
      fields:items(e.changes).map(c=>[c.label,(missing(c.from)?'—':c.from)+' → '+(missing(c.to)?'—':c.to)])})),
    versions:versions.map(h=>({title:'Версия '+h.revision+' · '+time(h.changedAt)+' · '+(h.removed?'Отсутствует на сайте':label(statusNames,h.order.status)),
      fields:fields([['После баллов',rub(netCents(h.order))],['Баллы',h.order.points_used],['Покупатель',buyerOf(h).name],
        ['Телефон',buyerOf(h).phone],['Адрес',h.order.address],['Статус склада',h.order.warehouse_status],
        ['Документ 1С',h.ut?.number],['Сумма 1С',rub(h.ut?.totalCents)],['Статус 1С',h.ut?.status]]),
      items:items(h.order.items).map(i=>(i.name||i.sku||'')+' · '+i.qty+' × '+rub(cents(i.price)))}))
  });
}
function invoicePanel(row,history,diagnostic){
  const d=require('./replay/discrepancy').discrepancy(row,history,diagnostic);
  if(!d)return '';
  const explain={
    changed:'Раньше суммы совпадали. Версия заказа изменилась, версия счёта осталась прежней.',
    edit:'В журнале есть изменение суммы товаров из 1С ровно на величину разницы.',
    cancelled:'Разница совпадает с суммой отменённых строк заказа.',
    partial:'В счёте отмечена частичная оплата. Проверьте график платежей.',
    unresolved:'По доступным версиям нельзя установить, какой документ изменили первым.'
  };
  const x=d.detail;
  return {amount:rub(Math.abs(d.delta)),greater:d.delta>0,explanation:explain[d.reason],
    fields:fields([['Сайт с учётом доставки и баллов',rub(d.site)],['Заказ '+(d.number||'1С'),rub(d.order)],
      ['Счёт '+(d.invoice||'1С'),rub(d.bill)],['Активные строки',rub(d.active)],
      ['Оплачено по расчётам 1С',rub(d.paid)],['Остаток по расчётам 1С',rub(d.due)]]),
    notice:d.notice?.[2]!=null?rub(d.notice[2]):undefined,warning:d.notice?.[2]!==d.order,untraced:!!d.changed&&!d.traced,
    differences:d.traced?d.changed.items.map(([a,b,from,to,sku])=>(sku?'Артикул '+sku:'Строка товара')+' · '+
      (a===b?a+' шт.':a+' → '+b+' шт.')+' · '+rub(from)+' → '+rub(to)+' · изменение на '+rub(to-from)):[],
    sales:x?.sales?.state==='verified'?['По строкам этого заказа в найденных реализациях · '+rub(x.sales.totalCents),
      ...x.sales.documents.map(s=>'Реализация № '+s.number+' от '+s.date.slice(0,10)+' · '+rub(s.amountCents))]:undefined,
    changes:[d.changed&&time(d.changed.at)+' · Товары '+rub(d.changed.goods[0])+' → '+rub(d.changed.goods[1]),
      ...d.cancelled.map(([line,qty,value])=>'Отменено · строка '+line+' · '+qty+' уп. · '+rub(value))].filter(Boolean),
    schedule:x?.state==='verified'?fields([['График заказа',rub(x.orderScheduleCents)],['График счёта',rub(x.invoiceScheduleCents)],
      ['Сумма скидок',rub(x.discountCents)],['НДС',rub(x.vatCents)],['Частичная оплата в счёте',x.partial?'Да':'Нет']]):undefined
  };
}
function detail({row,original=row,snapshot,edit,history=[],diagnostic,token,error,role,uid,staffEntry}) {
  const info=staffEntry||require('./staffOrder').project({row,origin:'site',lines:items(row.order.items),number:String(row.id),ref:String(row.id),total:netCents(row.order)});
  const admin=role==='admin'||!role,restricted=!admin;
  const o = row.order;
  const create=row.training===false&&require('./v2Checkout').pathFor(row);
  const hidden=row.related?.buyer?.stopped||row.related?.buyer?.unavailable;
  const card=require('./orderCard'),d=o.details||{},a=amounts(o),buyer=buyerOf(row);
  const repeat=edit?.canRepeat??require('./orderActions').canRepeat(o.items);
  const actions=create&&reactScreen('orderLinks',{create,profile:uid&&'/history/u'+uid,
    preview:role==='admin'&&{token,query:'№ '+row.id},repeat:repeat&&card.repeatUrl(row.id)});
  const notices=reactScreen('orderNotices',{removed:!!row.removed,warning:admin&&documentState(row)});
  const meta=reactScreen('orderMeta',{training:row.training===true,version:!restricted&&row.revision!=null?
    'Версия '+(edit?.local?edit.version:row.revision)+' · '+time(edit?.history?.[0]?.at||row.changedAt):undefined});
  const other=d.recipientOther||d.for_other,seeDetails=!hidden&&(!restricted||edit?.modifiedContent);
  const body=card.render({...info,phone:buyer.phone||info.phone,address:o.address||d.address||info.address,
    manager:info.manager||d.managerName,date:info.date||o.created_at},{
    staff:true,admin,snapshot,items:require('./actingCustomer').purchase(o).items,actions,edit,token,notices,meta,
    badges:admin&&auditBadge(row),prior:admin&&!hidden&&(row.events?.length||history.length)?log(row,history):'',
    unavailable:hidden,customer:[['Почта',!restricted&&buyer.email]],
    delivery:[['Получатель',seeDetails&&other&&(d.recipientName||d.name)],
      ['Контакт получателя',seeDetails&&other&&(d.recipientPhone||d.phone)],['Интервал',d.interval||d.slot]],
    instructions:seeDetails&&d.onecNotes,
    processing:[['Статус склада',o.warehouse_status&&label(statusNames,o.warehouse_status)],
      ['Маршрут',!hidden&&(d.route||d.delivery?.route)],['Заметка менеджера',!hidden&&!restricted&&o.manager_note]],
    goods:a?.goods,fee:a?.fee,price:[['Списано баллов',Number(o.points_used)?o.points_used:null],
      ['В том числе повторный выезд',number(d.redeliveryCents)?rub(d.redeliveryCents):null]],
    settlement:!restricted&&settlement(row),below:!restricted&&reactScreen('orderReview',{
      bill:invoicePanel(original,history,diagnostic),open:!!(original.different||original.failed||original.pending),
      review:comparison(original,edit?.local),draft:row.training===true&&!edit&&experiment(row,token,error)
    })
  });
  return frame('Карточка заказа',body,token,row.training===false,role);
}
const trials={
  'SKU-01':'Цена применяется в заданной группе. Если цены нет, итог заказа определит менеджер.',
  'PAY-04':'Если после оплаты итог вырос на копейку, к доплате остаётся одна копейка. При уменьшении она учитывается как переплата.',
  'PAY-05':'После сверки неоплаченной попытки доступно одно продление. Повторное использование и поздняя оплата не открывают новую попытку.',
  'PAY-06':'Повтор одного идентификатора не удваивает платёж. Две операции на равную сумму с разными идентификаторами учтены раздельно.',
  'MSG-01':'Отправка на условную почту разрешена только после подтверждения адреса и выбора цели.',
  'MSG-02':'При ошибке Telegram повторяется только этот канал. При неизвестном результате повторная отправка не запущена.',
  'MSG-04':'Получатель может получить СМС о готовности. Ссылка на оплату ему недоступна и при ручной отправке.',
  'RET-03':'Для физической передачи нужна приёмка. Подтверждённая недостача не требует передачи товара. Сверх купленного принять нельзя.',
  'RET-05':'Проверены полное совпадение и недобор одной единицы. При недоборе засчитывается только подтверждённое количество.',
  'RET-07':'Два идентификатора одной операции соответствуют одной выплате. Противоречивые привязки отклонены.',
  'RET-08':'Спор и неполная выплата не дают закрыть обращение. После разрешения спора и полной выплаты закрытие доступно.'
};
function archiveTask(a,id,t){
  const v=a?.review,x=t.trial;
  const movements=(v?.movements||[]).filter(m=>id==='PAY-04'?m.state==='partial'||m.multiple:
    id==='PAY-06'?m.state==='extra'||m.multiple:id.startsWith('RET-')&&(m.returnDocument||m.adjustment));
  return {notes:[
    ...(id==='SKU-01'?v?.prices||[]:[]).map(p=>p.number+' · строк с действующим видом цены в справочнике 1С · '+p.confirmed+' из '+p.lines+
      '. Привязка к группе V2 требует отдельного подтверждения.'),
    ...movements.slice(0,3).map(m=>m.number+' · '+(m.returnDocument?'Возврат в движениях 1С. Приёмка и выплата проверяются отдельно.':
      m.adjustment?'Корректировка в движениях 1С. Причина требует проверки.':
      'Сумма '+rub(m.totalCents)+', зачтено '+rub(m.paidCents)+', '+(m.dueCents<0?'переплата':'остаток')+' '+rub(Math.abs(m.dueCents))+
      '. Платёжных документов · '+m.operations.length+'. Это не подтверждает отдельные списания банка.'))
  ],trial:x&&{number:x.number,conditions:trials[id],description:'Заказ на '+rub(x.totalCents)+'.'+
    (id==='SKU-01'?' Цена единицы в архиве · '+rub(x.priceCents)+'.':'')+
    (id.startsWith('RET-')?' Строка · '+x.qty+' шт. на '+rub(x.amountCents)+'.':'')}};
}
function historyPanel(h){
  if(!h)return;
  const a=h.archive,info=require('./replay/archiveReview').stats(a);
  return {paragraphs:[
    'Предыдущих версий · '+h.versions+'. Событий сайта · '+h.events+'. Попыток оплаты · '+h.attempts+'.',
    a?.available?'Архив 1С на '+time(a.at)+' · заказов '+a.scanned+', с расчётами '+a.settlements+'. Для проверки отобрано '+a.sample.length+'.':
      a?.failed?'Ошибка чтения архива 1С.':'В этом источнике нет доступного архива 1С.',
    info&&'Частичная оплата в архиве · '+info.partial+'. Переплата · '+info.extra+'. Требуют разбора корректировок или сторно · '+info.adjustment+'.',
    info?.batches>0&&'Проверка документов 1С · '+info.done+' из '+info.batches+' групп. Движения проверены по '+info.read+' заказам, остатки подтверждены по '+info.checked+'.'
  ].filter(Boolean),warnings:[
    (h.errors>0||h.priorInvalid>0)&&'Ошибок проверки · '+h.errors+'. Не разобрано версий · '+h.priorInvalid+'.',
    info?.batches>0&&info.failed>0&&'Не завершено групп · '+info.failed+'.'
  ].filter(Boolean),disputes:h.disputes.map(d=>({href:orderPath(d.id),text:'Заказ № '+d.id,
    note:rub(d.order)+', счёт · '+rub(d.bill)+'. Разница · '+rub(d.delta)+'.'}))};
}
function historyTask(h,id){
  const t=h?.tasks[id];
  if(!t)return;
  const labels=require('./replay/history').historyLabels,a=h.archive;
  const example=x=>({href:orderPath(x.id),text:'№ '+x.id,note:'версия '+x.revision+' · '+labels[x.code]});
  const archive=archiveTask(a,id,t);
  return {summary:'Заказов с фактами · '+t.facts+'. Из них с расхождениями · '+t.conflicts+'. Подсказок · '+t.cues+'.',
    examples:t.examples.map(example),candidates:t.candidates.map(example),
    notes:[a?.matched?.[id]>0&&'Подтверждено в архиве 1С · '+a.matched[id]+' · '+a.numbers[id].join(', '),
      a?.hints?.[id]?.count>0&&'Подсказки архива · '+a.hints[id].count+' · '+a.hints[id].numbers.join(', '),
      ...archive.notes].filter(Boolean),trial:archive.trial,
    prior:'Проверки прошлых версий · '+t.priorRuns+'. На архивных заказах · '+t.archiveRuns+'.'};
}
function stockComparison(data,changes=[]){
  const label=require('../src/warehouseLabel');
  const {productUrl}=require('./catalogView');
  const grouped=Map.groupBy(changes,change=>change.id);
  return {summary:'Копия каталога · '+time(data.catalogAt)+'. Снимок остатков на витрине · '+(data.latest?time(data.latest):'нет данных')+'.',
    missing:data.missing>0||data.partial>0,count:changes.length,
    groups:Array.from(grouped.values(),rows=>{
      const [p]=rows;
      return {product:p.sku?'Арт. '+p.sku+' '+(p.pack||''):'Фасовка № '+p.id,href:p.sku?productUrl('breeder',p.id):undefined,
        changes:rows.map(v=>label(v.warehouse)+' · '+v.before+' → '+v.after+' шт.')};
    })};
}
function integrationPanel(r,links){
  if(!r.integrations)return '';
  const {aggregate,labels}=require('./replay/integrations');
  const m=aggregate(r.integrations,r.research?.archive);
  const {C03,C08,S10,E03,E11}=m.scenarios||{};
  const desc={
    C14:[['directory','Всего профилей сайта'],['subscriptions','Чатов в профилях сайта'],['bindings','Привязок Mini App на сайте'],['permitted','Из них с действующим правом входа'],['profiles','Профилей в выборке заказов'],['chats','Привязан чат'],['linked','Есть привязка Mini App'],['eligible','Действующее разрешение на вход'],['sent','Заказы с записью отправки']],
    E01:[['linked','Связаны с 1С'],['posted','Проведены'],['billed','Один действующий счёт без расхождений по документу'],['invoiceIssues','Проверить счёт'],['amountIssues','Расходится итог сайта и 1С'],['cancelledIssues','Расхождения после отмены'],['feeGap','Разница равна доставке'],['unread','Ожидают чтения']],
    E02:[['attempts','Операций в истории'],['confirmed','Заказов с подтверждением оплаты'],['pendingReview','Операций на проверке']],
    E04:[['blocked','Повторная оплата заблокирована при проверке'],['switched','Способ изменён'],['afterClosure','Подтверждение пришло после срока или отзыва'],['unresolved','Нет окончательного ответа']],
    E05:[['edits','С изменением состава или суммы в журнале'],['candidate','Можно передать на сверку перед правкой'],['blocked','Правка приостановлена']],
    E06:[['read','Прочитано записей доставки'],['printed','С указанием суммы'],['different','Требуют сверки суммы'],['cancelledInstruction','Указана сумма к сбору после отмены'],['settled','Указание после полного зачёта'],['changedBalance','Сумма отличается от остатка'],['nonCash','Сбор при безналичной предоплате'],['aboveTotal','Сбор больше суммы заказа'],['matchesBill','Спорная сумма совпала со счётом'],['matchesSite','Спорная сумма совпала с сайтом'],['malformed','Неоднозначная строка'],['unverified','Нет подтверждённого остатка'],['legacyAlert','Предупреждения на сайте']],
    E07:[['paid','С банковским подтверждением'],['credited','С подтверждённым зачётом в 1С'],['refunded','С возвратом по операции банка'],['received','Подтверждена приёмка'],['payout','Подтверждена выплата по единице'],['movements','Архивных заказов с проверкой движений'],['returns','Из них с документом возврата']],
    E08:[['selected','В выборке'],['assigned','Точка указана'],['confirmed','Подтверждены адрес и привязка'],['missing','Без назначенной точки'],['stale','Нужна новая версия документа']],
    E12:[['sampled','Фасовок в заказах'],['fresh','Есть данные последнего обновления'],['partial','Из них только по части складов'],['missing','Нет данных ни по одному складу'],['invalidCopy','Неполные данные в копии каталога']]
  };
  const diffs=r.integrations.diffs||[];
  const financial=v=>({links:links([v.id]),comparison:'Сайт '+rub(v.site)+' · Заказ 1С '+rub(v.total)+' · Счёт '+rub(v.bill)+
    (Object.hasOwn(v,'printed')?' · Указание курьеру '+rub(v.printed):'')});
  return {errors:m.errors,current:diffs.filter(v=>!v.cancelled).map(financial),cancelled:diffs.filter(v=>v.cancelled).map(financial),
    scenarios:[
      C03&&`C03 · Подтверждённых дополнительных телефонов · ${C03.extra}. Проверенных групп с дополнительным номером · ${C03.reviewed}. Группа сама по себе не даёт права на просмотр.`,
      C08&&`C08 · Заявок на наборы · ${C08.requests}. Связаны с заказом · ${C08.linked}. Без документа выдача неизвестна.`,
      S10&&`S10 · Акций · ${S10.offers}. Включены · ${S10.enabled}. С отдельным подарком · ${S10.gifts}. Неизвестный тип · ${S10.unknown}.`,
      E03&&`E03 · Частичных зачётов с остатком · ${E03.partial}. С признаками, исключающими смену оплаты · ${E03.held}. Для разрешения смены требуется проверка каждого поступления.`,
      E11&&`E11 · Адресов в книгах · ${E11.addresses}. С городом, улицей и цифрами в адресе · ${E11.populated}. Существование дома не проверялось.`
    ].filter(Boolean),
    checks:Object.entries(labels).map(([id,[title,info]])=>{
      const data=m.cards[id],row=r.integrations.cards[id],s=data.direct;
      return {id,title,info,review:data.review,
        progress:data.checked?(id==='E12'?'Проверено фасовок':'Проверено заказов')+' · '+data.checked:
          data.readError?'Проверка не завершена':'Нет данных для проверки',
        metrics:desc[id].map(([key,name])=>name+' · '+(data[key]||0)),
        stock:id==='E12'?stockComparison(data,r.integrations.changes):undefined,
        direct:s&&`Сверка с копией каталога. Регистры 1С · ${s.registers}. Товаров в выборке · ${s.products}. Сверено пар товара и склада · ${s.pairs}. Совпадений · ${s.matched}. Отличий · ${s.different}. Недостаточно данных · ${s.unknown}. Время снимков может различаться.`,
        reading:['E06','E08','E12'].includes(id)&&(data.at?'Прямое чтение 1С · '+time(data.at):data.readError?'Прямое чтение не удалось':'Прямое чтение ожидается при наличии связей с 1С'),
        alerts:links(row.alerts),examples:links([...new Set(row.ids)].filter(n=>!row.alerts.includes(n)))};
    })};
}
function reportProps(r,status){
  const tasks=require('./replay/tasks'),{reasons}=require('./replay/evidence');
  const links=(ids=[])=>ids.filter(orderPath).map(id=>({href:orderPath(id),text:'№ '+id}));
  const all=Object.entries(r.tasks);
  return {stamp:time(r.stamp),read:r.read,scanned:r.scanned,stale:!status.readOnly||!status.matched||r.stamp!==status.syncedAt,
    integrations:integrationPanel(r,links),examples:all.filter(([,v])=>v.observed>0).length,issues:all.filter(([,v])=>v.conflicts>0).length,
    errors:r.errors,invalid:r.invalid,invalidRows:links(r.invalidRows),history:historyPanel(r.research),
    blocked:r.issues.blocked>0?{count:r.issues.blocked,rechecked:r.issues.rechecked,
      reasons:Object.entries(r.issues.reasons).map(([name,n])=>reasons[name]+' · '+n)}:undefined,
    tasks:all.map(([id,t])=>{
      const [name,meaning]=tasks[id],ex=r.examples[id];
      return {id,name,meaning,observed:t.observed,runs:t.runs,alert:!!(t.conflicts||t.errors),
        result:t.errors?'Ошибка':t.conflicts||(!t.observed?'—':'0'),history:historyTask(r.research,id),
        issues:links(ex.issues),seen:links(ex.seen),note:id==='CUT-02'?(r.matched?'Число заказов и сумма совпадают.':'Не удалось подтвердить итоги среза.'):
          id==='CUT-04'?(r.recovered?'Восстановлено ключей без повторов · '+r.keys:'Восстановление не подтверждено.'):undefined};
    })};
}
function cjm({report,status,token,role,stock,snapshot}){
  const title='Сверка CJM · 27 задач';
  const refused=/^HTTP[45]\d{2}$/.test(stock?.last)?stock.last.slice(4):null;
  const sources=role==='admin'&&(stock||snapshot)&&{
    stock:stock?.at?time(stock.at)+' МСК':'нет снимка',
    warning:refused?'Чтение регистров 1С отклонено (HTTP '+refused+')':!stock?.fresh?'Обновление не подтверждено':undefined,
    price:snapshot?.pricesAt?time(snapshot.pricesAt)+' МСК':'дата обновления в 1С не подтверждена',
    xml:(snapshot?.xmlAt?time(snapshot.xmlAt)+' МСК':'дата неизвестна')+
      (snapshot?.xmlSource==='seed'?' · встроенная копия':snapshot?.xmlSource==='cache'?' · сохранённая копия':'')};
  return frame(title,reactScreen('checks',{title,training:status.training===true,sources,report:report&&reportProps(report,status)}),
    token,status.training===false,role);
}
function currentSection(title,active,role){
  if(title.startsWith('Задачи'))return 'tasks';
  if(title.startsWith('Настройки')||title==='Мой питомец'||title==='Мой питомник')return roles.shopper(role)?'account':'profile';
  if(title==='Заказы отдела'&&role==='admin')return 'team';
  return active;
}
// Cross the template boundary only for the escaped, shared checkout partial.
const customerSections=(settings,points,values)=>new Markup(String(
  require('../src/deskForm').customerSections(settings,points,values)));
const helpers={html,reactScreen,filterAdmin,discountAdmin,staffTasks,customerHistory,staffHeaders,staffOrderRow,productThumb,staffList,historyControls,catalogSearch,catalogSuggestions,accountScreen,accessScreen,applicationPicker,favicon,phoneMask,customerSections,frame,rub,time,orderStage,statusNames,header,nav,auditBadge,buyerOf};
function catalog(options){
  const {token,canCreate,role,catalogNonce}=options;
  const storefront=require('./storefront');
  const content=storefront.render(options);
  const embedded=storefront.hasShopHeader(options);
  return frame(storefront.pageTitle(options),html`<div id="ll-catalog">${content}</div>`,token,canCreate,role,undefined,options.favoritesPage?'favorites':'catalog',
    catalogNonce&&html`<script nonce="${catalogNonce}">document.documentElement.classList.add('dc-init');
      setTimeout(()=>document.documentElement.classList.remove('dc-init'),4000)</script>
      ${require('./uiAssets').entry('/uiRuntime.js',catalogNonce)}
      <script defer src="/catalogClient.js" nonce="${catalogNonce}"></script>`,embedded);
}
function logisticsFrame(title,body,token){
  return frame(title,new Markup(body),token,true,'admin',undefined,'account');
}
module.exports = {logisticsFrame,login,list,detail,cjm,catalog,helpers,html,frame,chooser};
