const { activeStatusSql } = require('./services/archiveStatus');
const { randomUUID } = require('node:crypto');
const locks = require('./orderEditLocks');
const audit = require('./orderAudit');
const CO = require('./checkout');
const { checkoutRevision, checkoutConfig } = require('./services/checkoutConfig');
const { totalFor } = require('./money');
const { rub } = require('./html');
const deskPrice = require('../public/deskPrice');
const deskRedemption = require('../public/deskRedemption');
const offers = require('./productOffers');
const offerStamp = require('../public/deskOffers');
const { balance, loyalty, earningRate, award } = require('./points');
const { change, transitions, nextStatuses } = require('./orderFlow');
const cancelPayment = require('./cancelPayment');
const { orderStatus, orderStatusSql } = require('./orderStatus');
const { isLead, isStaff, teamView, currentStaff, eligible, alternateBuyer } = require('./department');
const C = require('./catalog');
const { loadCatalog, invalidateCatalog } = require('./services/storefront');
const { searchCatalog, suggestions } = require('./services/productSearch');
const { getSetting } = require('./feed');
const { stores } = require('./cities');
const images = require('./catalogImages');
const { ref: itemRef } = require('./onec/identity');
const lineStatus = require('./onec/lineStatus');
const { archived } = require('./orderProducts');
const utPayment = require('./utPaymentView');
const onlineEdit = require('./onec/onlineEdit');
const labels = require('./services/clientLabels');

class DeskError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
const check = (ok, message, status) => { if (!ok) throw new DeskError(message, status); };

// Тексты для УТ не смешиваем с заметками в личном кабинете покупателя.
// Отсутствие полей у старой формы отличается от намеренно пустого текста.
function applyNotes(details,body,id,previous) {
  if (body.onec_comment==null && body.onec_delivery==null) {
    if (previous) details.onecNotes=previous;
    return;
  }
  const field=value=>{
    check(typeof value==='string' && !/[\0\ud800-\udfff]/u.test(value),'Проверьте комментарии для 1С.',400);
    let text=value.replace(/\r\n?/g,'\n');
    if (id && text.includes('{номер}')) text=text.replaceAll('{номер}',require('./onec/simulator').number(id));
    check(text.length<=2000,'Комментарий для 1С не должен превышать 2 000 символов.',400);
    return text;
  };
  details.onecNotes={order:field(body.onec_comment)};
  if (details.method==='courier') details.onecNotes.delivery=field(body.onec_delivery);
}
const text = (value, max = 100) => typeof value === 'string' ? value.replaceAll('\0','').trim().slice(0, max) : '';
const scope = user => user.is_admin ? null : user.id;
// Смена вида очереди сужает выборку. Прямые ссылки и запись всегда сверяются с ролью.
const currentLead = `EXISTS(SELECT FROM users viewer WHERE viewer.id=$1 AND viewer.role='lead_manager' AND NOT viewer.is_admin AND NOT viewer.desk_guest)`;
const allowed = (user,subject,manager) => isStaff(user)
  ? `(${currentStaff} AND ${eligible(subject,manager)})`
  : `($1::int IS NULL OR ${manager}=$1)`;
const {phoneSearch:phonePart}=require('./input');
const latest = `WITH latest AS (
  SELECT DISTINCT ON(subject) subject,manager,result FROM analytics_actions ORDER BY subject,id DESC
)`;
const contactOK = `(c.disposition='customer' OR (c.disposition='pending' AND NOT c.suspect))`;

// A manager order for an archive contact follows the same assignment as the original contact.
async function clients(db, user, q, subject = null, claim = false, exactPhone = false) {
  if (!subject && q.length < 2) return [];
  const digits=phonePart(q);
  const extra = !subject && /^7?\d{10}$/.test(digits) ? ' OR b.subject='+alternateBuyer('$4') : '';
  // Свободный архив доступен только в подборе, без адресов и истории.
  // Для записи повторяем проверку под блокировкой, уже по ключу и телефону.
  const archiveSearch = claim || (q.match(/\p{L}/gu)||[]).length>=2 || digits?.length>=4;
  const freeArchive = archiveSearch ? `(
    b.cid IS NOT NULL AND b.phone ~ '^[+]7[0-9]{10}$'
    AND NOT EXISTS (SELECT FROM users u WHERE u.desk_contact_id=b.cid)
    AND NOT EXISTS (SELECT FROM users u WHERE u.phone IN (b.phone,substr(b.phone,2)))
    AND NOT EXISTS (SELECT FROM verified_phones v WHERE v.phone=b.phone)
  )` : 'false';
  const freeAccount = `(b.uid IS NOT NULL AND NOT b.guest
    AND NOT EXISTS (SELECT FROM orders o WHERE o.user_id=b.uid)
    AND NOT EXISTS (SELECT FROM verified_phones v WHERE v.phone=b.phone AND v.uid<>b.uid)
    AND NOT EXISTS (SELECT FROM archive_contacts c LEFT JOIN latest owner ON owner.subject='c'||c.id
      WHERE c.phone=b.phone AND (${contactOK} IS NOT TRUE OR owner.result='stop'
        OR (owner.manager IS NOT NULL AND (${eligible("'c'||c.id",'owner.manager')}) IS NOT TRUE)))
  )`;
  const first = isStaff(user) && (!subject || claim) ? `(
    l.manager IS NULL AND l.result IS DISTINCT FROM 'stop' AND ${currentStaff}
    AND (${freeAccount} OR ${freeArchive})
  )` : 'false';
  return (await db.query(`${latest}, ${labels.buyers}
  SELECT b.subject,b.name,b.phone,b.kennel,b.site_titles,
    CASE WHEN b.cid IS NULL OR NOT b."firstOrder" THEN b.city END AS city,
    b.guest,b.stopped,b."teamOrder",b."firstOrder" FROM (
    SELECT b.*,l.result='stop' stopped,${isStaff(user)?'l.manager IS DISTINCT FROM $1::int':'false'} AS "teamOrder",
      ${first} AS "firstOrder",l.manager
    FROM buyers b LEFT JOIN latest l ON l.subject=b.subject
    WHERE CASE WHEN $2::text IS NOT NULL THEN b.subject=$2
      WHEN $5::boolean THEN b.phone=$3 ELSE
      ${labels.matchesText('$3')}
      OR strpos(b.phone,$4)>0 END${extra}
  ) b
  WHERE b."firstOrder" OR ${allowed(user,'b.subject','b.manager')}
  ORDER BY (right(b.phone,10)=right($4,10)) DESC,nullif(b.name,'') NULLS LAST,b.subject LIMIT 20`,
  [scope(user),subject,labels.searchKey(q),digits,exactPhone])).rows.map(labels.display);
}
// Проверка и финальная запись учитывают и гостевые номера без плюса,
// и подтверждённые дополнительные телефоны. Совпадение само по себе
// не даёт доступа к карточке и не меняет ответственного.
async function phoneUsed(db,phone,cid=null) {
  const {rowCount}=await db.query(`SELECT FROM users WHERE phone IN ($1,$2)
    UNION ALL SELECT FROM verified_phones WHERE phone=$1
    UNION ALL SELECT FROM archive_contacts WHERE phone=$1 AND id IS DISTINCT FROM $3 LIMIT 1`,
    [phone,phone.slice(1),cid]);
  return rowCount>0;
}
async function buyerPhone(db,user,raw,search=false) {
  const digits=typeof raw==='string' && raw.length<=(search?100:30) && phonePart(raw);
  const phone=digits && require('./input').normPhone(digits);
  check(phone && /^\+7\d{10}$/.test(phone),'Проверьте номер телефона.');
  if (!await phoneUsed(db,phone)) return {conflict:false,items:[]};
  const matches=await clients(db,user,phone,null,false,true);
  const items=[];
  for (const c of matches) {
    // Поиск, как и раньше, возвращает пометку «Не связываться» без телефона.
    // В блоке быстрого выбора при создании дубликата такие карточки не предлагаем.
    if (c.stopped && !search) continue;
    if (c.subject.startsWith('c') && !await contactAccount(db,c.subject)
        && await phoneUsed(db,phone,+c.subject.slice(1))) continue;
    items.push(c.phone===phone ? c : {...c,alternatePhone:true});
  }
  return {conflict:true,items};
}
async function client(db,user,subject) {
  check(typeof subject === 'string' && /^[uc]\d{1,10}$/.test(subject),'Выберите клиента');
  const [buyer] = await clients(db,user,'',subject);
  check(buyer,'Клиент недоступен. Проверьте назначение менеджера.',404);
  return buyer;
}
const saleable = `active AND price>0`;
// Справочник и счётчики берём из того же каталога, что и витрина.
function pickerGroups(settings,facets,filters) {
  return C.filterConfig(settings).filter(c=>c.enabled).map(({key,view,limit,hideEmpty,...options})=>{
    const def=C.FILTERS[key], counts=facets[key];
    const keys=new Set([...counts.keys(),...filters[key]]);
    const values=C.orderValues(key,keys,counts,options).map(value=>({
      value,label:def.name?.(value)||value,count:counts.get(value)||0
    }));
    return {key,label:def.label,view,limit,hideEmpty,values};
  });
}

async function products(db,query,refresh=true) {
  const q=text(query.q), browse=query.browse==='1', withFacets=query.facets==='1';
  if(!browse&&q.length<2)return {items:[],suggestions:[],total:0,next:null};
  const {all,stops}=await loadCatalog();
  // Поддерживаем подсказки в уже открытых формах при обновлении сайта.
  const selected=['brand','category','taste','age'].includes(query.filter)&&text(query.value,250);
  const result=q||selected ? await searchCatalog(all,C.parseFilters(selected?{[query.filter]:selected}:{q})) : null;
  const offset=typeof query.offset==='string'&&/^\d{1,8}$/.test(query.offset)?Number(query.offset):0;
  const store=query.available;
  let list=result?.list || all;
  if(store){
    check(stores.includes(store),'Выберите склад заказа.');
    const stock=await db.query(`SELECT id FROM products WHERE ${saleable}
      AND jsonb_typeof(store_stock->$1::text)='number' AND store_stock->$1::text > '0'::jsonb`,[store]);
    const available=new Set(stock.rows.map(p=>p.id));
    list=list.filter(p=>available.has(p.id));
  }
  if(browse){
    // Применяем ручные ограничения к найденным фасовкам. Например, запрос
    // «корм до 1000 ₽» не должен расширять выбранный бюджет до 500 ₽.
    const f=C.parseFilters({...query,q});
    check(Object.hasOwn(C.SORTS,f.sort),'Проверьте сортировку.');
    f.q='';
    if(f.sort==='relevance')f.rank=new Map(list.map((p,i)=>[p.id,list.length-i]));
    const filtered=C.filterProducts(list,f,{withFacets});
    list=filtered.list;
    if(withFacets){
      const settings=await getSetting('shop_filters',db);
      return {total:list.length,groups:pickerGroups(settings,filtered.facets,f),stops};
    }
  }
  const page = list.slice(offset, offset + 25);
  const ids = page.map(p => p.id);
  // Складские данные и цена — из базы на момент подбора. Не отправляем
  // менеджеру карточки целиком и не включаем соседние фасовки без совпадения.
  let items = ids.length ? (await db.query(`SELECT id,brand,name,sku,pack,image,price,stock,store_stock
    FROM products WHERE ${saleable} AND id=ANY($1::int[]) ORDER BY array_position($1::int[], id)`,[ids])).rows : [];
  // Между поиском и чтением цен мог завершиться обмен. Один раз заново
  // применяем фильтры, чтобы изменение цены или снятие товара не исказило страницу.
  if (refresh && (items.length !== page.length || items.some((p,i) =>
    p.price !== page[i].price || p.sku !== page[i].sku || p.pack !== page[i].pack || (store && !(p.store_stock?.[store]>0))))) {
    invalidateCatalog();
    return products(db, query, false);
  }
  if(store)items=items.filter(p=>p.store_stock?.[store]>0);
  for (const p of items) p.image = images.url(p.image, 160);
  const total = list.length;
  return { items, total, next:offset + ids.length < total ? offset + ids.length : null,
    suggestions:offset || selected || !result ? [] : suggestions(all, q, result) };
}

const subjectSQL = `coalesce('c'||u.desk_contact_id,'u'||u.id)`;
const assignable = `(NOT u.is_admin AND u.role='breeder' AND (u.desk_contact_id IS NULL OR ${contactOK}))`;
const orderJoins = `FROM orders o JOIN users u ON u.id=o.user_id
  LEFT JOIN archive_contacts c ON c.id=u.desk_contact_id
  LEFT JOIN latest l ON l.subject=${subjectSQL}
  LEFT JOIN users owner ON owner.id=l.manager
  LEFT JOIN users chosen ON chosen.id=o.onec_manager_id
  LEFT JOIN ut_orders ut ON ut.order_id=o.id
  ${locks.join}`;
// Личная очередь не меняет ни доступ отдела, ни фильтр ответственного за клиента.
const mine = '(l.manager=$1 OR o.created_by=$1 OR o.onec_manager_id=$1)';
const orderSource = (user,queue=false) => `${orderJoins}${queue?`
  LEFT JOIN order_payment_checks pc ON pc.order_id=o.id
  LEFT JOIN ut_payment_snapshots ps ON ps.ref=${utPayment.shopRef}`:''}
  WHERE o.details->>'version' IS DISTINCT FROM '2' AND ($1::int IS NULL OR (${allowed(user,subjectSQL,'l.manager')} AND ${assignable}))`;

// Как и в карточке заказа, проверяем доступ отдела независимо от личного фильтра очереди.
async function orderChats(db, id) {
  const { rows } = await db.query(`SELECT DISTINCT m.tg_chat_id
    FROM orders o JOIN users u ON u.id=o.user_id
    LEFT JOIN archive_contacts c ON c.id=u.desk_contact_id
    LEFT JOIN LATERAL (SELECT manager FROM analytics_actions WHERE subject=${subjectSQL} ORDER BY id DESC LIMIT 1) l ON true
    CROSS JOIN users m
    WHERE o.id=$1 AND o.details->>'version' IS DISTINCT FROM '2' AND ${assignable} AND ${eligible(subjectSQL,'l.manager')}
      AND m.tg_chat_id>0 AND m.role IN ('manager','lead_manager') AND NOT m.is_admin AND NOT m.desk_guest`, [id]);
  return rows.map(r => String(r.tg_chat_id));
}
const syncFields = `ut.state AS exchange,ut.job->>'warehouse' AS warehouse_state,
  (ut.job->>'action' IN ('poll','payment') AND ut.job->'map'->>'retail'='true'
    AND ut.job->>'posted'='true' AND ut.job->>'closed' IS DISTINCT FROM 'true') AS payment_editable,
  ut.job->>'dispatch'='true' AS dispatch,
  ut.job->'shipment' AS remote_shipment,
  (ut.job->>'dispatch'='true' AND ut.job->>'seriesStatus'='14') AS series_enabled,
  ut.job->>'seriesWarning' AS series_warning,
  ut.job->>'ref' AS remote_ref,ut.job->>'version' AS remote_version,ut.job->>'remote' AS remote_status,
  (ut.job->'map'->>'retail'='true' AND ut.job->>'posted'='true' AND ut.job->>'remote'='КОбеспечению'
    AND ut.job->>'action'='poll') AS retail_edit,
  (ut.job->>'action'='edit' AND ut.job->>'editAttempted'='false'
    AND ut.job->>'orderCheckpoint' IS NULL AND ut.job->>'invoiceStep' IS NULL
    AND ut.job->>'editActor' IS NOT NULL AND ut.job->'map'->>'retail'='true') AS unsent_edit,
  (ut.job->>'action' IN ('prepareEdit','edit')) AS pending_edit`;
const lineFields = `ut.job->'lineStatuses' AS line_statuses,
  CASE WHEN ut.state='synced' AND ut.job->>'action'='poll' AND ut.job->>'seriesStatus'='14'
    AND NOT (ut.job->'lineStatuses' ? 'seriesIncluded') AND ut.job->>'warehouse'='clear'
    THEN ut.job->'doc'->'Товары' END AS assigned_lines,
  CASE WHEN NOT (ut.job ? 'lineStatuses') AND ut.job->>'posted'='true' AND ut.job->>'ref' IS NOT NULL
    THEN jsonb_build_object('lines',coalesce(ut.job->'prior'->'Товары',ut.job->'doc'->'Товары'),
      'balances',ut.job->'balances','closed',ut.job->'closed') END AS legacy_lines`;
// Для уже открытой вкладки важна смена предупреждения, а не время очередной сверки.
const amountVersion = "hashtext(ut.job->'shipment'->>'warning')::text AS amount_version";
const fields = `o.*,${locks.fields},u.name,CASE WHEN u.desk_guest THEN '+'||u.phone ELSE u.phone END phone,
  u.desk_guest,u.kennel,owner.name AS owner,chosen.name AS onec_manager_name,l.manager AS owner_id,l.result='stop' AS stopped,${subjectSQL} subject,
  ${assignable} AS assignable,${syncFields},ut.job->>'number' AS remote_number,${amountVersion}`;
const stage = orderStatusSql('o');
const needsSeries = `o.series_alert IS NOT NULL AND o.status IN ('new','confirmed')
  AND (ut.state IS NULL OR ut.state='synced')`;
const sentBy = "o.series_alert->>'actor'=$1::int::text";

// Сотрудник, отправивший правку чужого заказа, также должен увидеть отказ.
// Список ограничен областью доступа, не зависит от фильтра и страницы очереди.
async function seriesAlerts(db,user) {
  return (await db.query(`${latest} SELECT o.id,o.series_alert->>'sku' AS sku,
    o.series_alert->>'at' AS at ${orderSource(user)}
    AND ${needsSeries} AND ($1::int IS NULL OR ${mine} OR ${sentBy})
    ORDER BY o.series_alert->>'at' DESC,o.id DESC LIMIT 5`,[scope(user)])).rows;
}
const myDraft = param => `EXISTS(SELECT FROM order_edit_drafts d WHERE d.order_id=o.id AND d.editor_id=${param}) AS my_draft`;
const linkedArchive = `(SELECT a.id FROM archive_orders a WHERE a.ref=${utPayment.shopRef}
  AND NOT (a.data ? 'redacted')) AS archive_id`;
const paymentFields = `${onlineEdit.fields},${cancelPayment.bankFields}`;
const orderFilters=require('./deskOrderFilters');
const pageSize = 25;
// Питомники связываются с покупателем по ключу, как в справочнике клиентов.
// Поиск по нескольким питомникам не должен размножать строки до подсчёта итогов.
const profileKennel=`CASE WHEN u.desk_guest AND ${contactOK}
  THEN coalesce(nullif(trim(c.kennel),''),u.kennel) ELSE u.kennel END`;
const hasSites="(u.desk_contact_id IS NULL AND NOT u.is_admin AND u.role='breeder')";
function orderPhonePattern(q) {
  const digits=phonePart(q);
  if (!digits || digits.length<3 || digits.length>15) return null;
  // В шаблон попадают только цифры. В начале российского номера 8 и +7 равнозначны.
  if (/^[78]/.test(digits) && digits.length<=11)
    return digits+'|^[78]?'+digits.slice(1)+'[0-9]{'+(11-digits.length)+'}$';
  return digits;
}
const phoneMatches=field=>`regexp_replace(${field},'[^0-9]','','g') ~ $3`;
async function list(db,user,query,{preview=false,compact=false}={}) {
  const q=text(query.q,160),key=labels.searchKey(q),subject=text(query.subject,12);
  const lead=isLead(user),team=teamView(user,query);
  const personal=isStaff(user)&&!team?` AND (${mine} OR (${needsSeries} AND ${sentBy}))`:'';
  const number="trim(leading '№ ' from $2)";
  const where=`${orderSource(user,true)}${personal}
    AND ($2='' OR o.id::text=${number} OR ${labels.fold("ut.job->>'number'")}=${labels.fold(number)}
      OR (${number} ~ '^[0-9]+$' AND right(ut.job->>'number',length(${number}))=${number})
      OR (left($2,1)<>'№' AND (
        ${labels.matchesValue('u.name','$5')} OR ${labels.matchesValue(profileKennel,'$5')}
        OR (${hasSites} AND u.id IN (SELECT k.user_id FROM kennel_sites k WHERE ${labels.matchesValue('k.title','$5')}))
        OR ($3::text IS NOT NULL AND (${phoneMatches('u.phone')} OR ${phoneMatches("o.details->>'phone'")}
          OR ${phoneMatches("o.details->'buyer'->>'phone'")})))))
    AND ($4='' OR ${subjectSQL}=$4)`;
  const args=[scope(user),q,orderPhonePattern(q),subject,key];
  const {ids,...data}=await orderFilters.select(db,{user,query,where,latest,args,needsSeries,assignable,pageSize,preview,compact});
  if(preview)return {total:data.counts[data.view],amount:data.totalAmount,facets:data.facets};
  const kennelFields=q&&!q.startsWith('№')&&!compact ? `
    ${profileKennel} AS profile_kennel, CASE WHEN ${hasSites} THEN
      ARRAY(SELECT k.title FROM kennel_sites k WHERE k.user_id=u.id ORDER BY k.id) END AS site_titles,` : '';
  // Сводный статус учитывает также поступления из 1С. Для подписи «Сбер»
  // нужны именно подтверждённые банком списания, включая доплаты.
  const rows=ids.length?(await db.query(`${latest} SELECT ${fields},${kennelFields}${myDraft('$3')},${paymentFields},
    (SELECT sum(b.amount_kopecks)::text FROM order_payment_links b
      WHERE b.order_id=o.id AND b.ut_ref=${utPayment.shopRef} AND b.managed
        AND b.bank_id IS NOT NULL AND b.bank_state='paid' AND b.refunded_kopecks=0) AS sber_paid
    ${orderSource(user)}${personal}
    AND o.id=ANY($2::int[]) ORDER BY array_position($2::int[],o.id)`,[scope(user),ids,user.id])).rows:[];
  const managers=compact?[]:(await db.query(`SELECT id,name FROM users WHERE role IN ('manager','lead_manager')
    AND NOT is_admin AND NOT desk_guest ORDER BY name,id`)).rows;
  const results=kennelFields ? rows.map(({profile_kennel,site_titles,...row})=>{
    const {kennelNames}=labels.display({kennel:profile_kennel,site_titles});
    return {...row,matchedKennels:kennelNames.filter(name=>labels.searchKey(name).includes(key))};
  }) : rows;
  return {...data,rows:results,q,subject,lead,team,managers,viewerId:user.id};
}
async function order(db,user,id,lock=false) {
  check(/^[1-9]\d{0,9}$/.test(id) && +id<=2147483647,'Заказ не найден',404);
  const {rows:[o]} = await db.query(`${latest} SELECT ${fields},(${mine} OR (${needsSeries} AND ${sentBy})) AS in_my_queue,${lock?'':lineFields+','+paymentFields+','}ut.error AS exchange_error,ut.job->'pendingSupply' AS pending_supply,ut.job->'invoice' AS remote_invoice,editing.editor_id,${myDraft('$3')},${linkedArchive},
    CASE WHEN o.details ? 'onecNotes' AND ut.job->>'ref' IS NOT NULL THEN
      jsonb_build_object('Комментарий',coalesce(nullif(ut.job->'prior','null'::jsonb),ut.job->'doc')->>'Комментарий',
      'ДополнительнаяИнформацияПоДоставке',coalesce(nullif(ut.job->'prior','null'::jsonb),ut.job->'doc')->>'ДополнительнаяИнформацияПоДоставке')
    END AS remote_notes ${orderSource(user)}
    AND o.id=$2 ${lock?'FOR UPDATE OF o':''}`,[scope(user),id,user.id]);
  check(o,'Заказ не найден',404);
  if (o.details?.onecNotes) o.displayNotes=o.remote_notes
    ? require('./onec/incomingNotes').fromDocument(o,o.remote_notes).onecNotes : o.details.onecNotes;
  if(!lock&&o.exchange==='error'){
    const refused=await require('./onec/queue').refusedEdit(db,o,user);
    if(refused)o.retry_edit={changes:audit.diff(o,{...o,...refused.revision}),total:refused.revision.total};
  }
  return o;
}
async function editLocks(db,user,ids,alerts=false,stages=false,number=false) {
  check(typeof ids==='string' && ids.length<=285,'Проверьте номера заказов.');
  const keys=ids.split(',');
  check(keys.length<=26 && keys.every(id=>/^[1-9]\d{0,9}$/.test(id) && +id<=2147483647),'Проверьте номера заказов.');
  const notice=alerts?`,${user.is_admin?amountVersion:'NULL::text AS amount_version'},CASE WHEN ${needsSeries} THEN o.series_alert->>'at' END AS series_at,
    CASE WHEN ${needsSeries} THEN o.series_alert->>'message' END AS series_message`:'';
  const progress=stages?`,${stage} AS order_status,o.delivery_status,
    ut.job->'shipment'->>'uncertain'='true' AS stage_uncertain`:'';
  const document=number?`,nullif(trim(ut.job->>'number'),'') AS remote_number,
    ${user.is_admin?'ut.state':"nullif(ut.state,'error')"} AS exchange`:'';
  return (await db.query(`${latest} SELECT o.id,${locks.fields}${notice}${progress}${document} ${orderSource(user)}
    AND o.id=ANY($2::int[])`,[scope(user),keys])).rows;
}
// Сведения для разговора с клиентом. Старые заказы с заменённым артикулом не связываем с новой карточкой.
async function orderAvailability(db, o, series=require('./deskSeries')) {
  const ids = o.items.map(i => i.product_id).filter(Number.isInteger);
  if (!ids.length) return new Map();
  const { rows } = await db.query(
    'SELECT id,sku,active,price,stock,store_stock,stock_snapshot_at,onec_ref,onec_pack,onec_variant FROM products WHERE id=ANY($1::int[])', [ids]);
  const legacy=o.legacy_lines;
  const states=o.line_statuses || (legacy?.lines && lineStatus.snapshot(
    legacy.closed ? legacy.lines.map(t=>({...t,Отменено:true})) : legacy.lines,legacy.balances,true));
  // До обновления снимка берём серии только из сверенного документа
  // с теми же вариантами обеспечения и количеством упаковок.
  const prior=Array.isArray(o.assigned_lines)&&lineStatus.snapshot(o.assigned_lines);
  const result=new Map(rows.map(p => {
    const {onec_ref,onec_pack,onec_variant,...stock}=p;
    if(states){
      const previous=prior?lineStatus.forProduct(prior,p):null;
      stock.statuses=lineStatus.forProduct(states,p)?.map(r=>{
        const old=previous?.find(t=>t.mode===r.mode&&t.packs===r.packs);
        return old?.series&&!states.seriesIncluded?{...r,series:old.series}:{...r};
      });
    }
    return [p.id,stock];
  }));
  await series.assigned([...result.values()].flatMap(p=>p.statuses||[]),db);
  return result;
}

async function history(db,id) {
  return (await db.query(`SELECT e.*,coalesce(e.actor_name,a.name) AS name FROM order_events e LEFT JOIN users a ON a.id=e.actor
    WHERE order_id=$1 ORDER BY e.id DESC`,[id])).rows;
}
// Один и тот же доступ к документам для профиля, списка и прямых ссылок.
// $2 — конкретная карточка клиента или NULL для поиска по всему доступному архиву.
const archiveContacts = user => `owned AS (
    SELECT c.phone,nullif(c.display_name,'') AS name,c.kennel,
      (l.result='stop' OR ul.result='stop') AS stopped
    FROM archive_contacts c LEFT JOIN latest l ON l.subject='c'||c.id
    LEFT JOIN verified_phones v ON v.phone=c.phone AND c.disposition='customer'
    LEFT JOIN users u ON u.id=v.uid AND u.desk_contact_id IS NULL AND NOT u.is_admin AND u.role='breeder'
    LEFT JOIN latest ul ON ul.subject='u'||u.id
    WHERE ${contactOK} AND (
      (($2::text IS NULL OR 'c'||c.id=$2) AND ${allowed(user,"'c'||c.id",'l.manager')})
      ${isLead(user) ? `OR ($2 IS NULL AND ${currentLead})` : ''}
      OR (u.id IS NOT NULL AND ($2 IS NULL OR 'u'||u.id=$2)
        AND ((l.manager IS NULL ${isStaff(user) ? 'AND ul.manager IS NOT NULL' : ''}) OR ${allowed(user,"'c'||c.id",'l.manager')})
        AND ${allowed(user,"'u'||u.id",'ul.manager')}))
  )`;
// Упоминание номера получателя или курьера не даёт прав на заказ.
const primaryPhone = `CASE WHEN a.group_id IS NULL THEN a.phones[1] ELSE
  (SELECT min(n) FROM unnest(a.phones) n WHERE g.roles->>n='primary' HAVING count(*)=1) END`;
const repeatable = `a.posted AND a.total>0 AND ${activeStatusSql('a.status')}
  AND EXISTS(SELECT FROM jsonb_array_elements(a.data->'lines') l
    WHERE l->>'cancelled' IS DISTINCT FROM 'true' AND (l->>'qty')::numeric>0)`;
// Связанный с сайтом документ учитывается по владельцу заказа сайта, без дубля в истории.
const visibleArchive = user => `${latest}, ${archiveContacts(user)}, visible AS (
    SELECT a.id,a.ref,a.num,a.ordered,a.total,a.currency,a.data->'lines' items,a.status,a.posted,
      (${repeatable}) can_repeat
    FROM archive_orders a LEFT JOIN archive_groups g ON g.id=a.group_id
    JOIN owned ON owned.phone=${primaryPhone}
    WHERE NOT (a.data ? 'redacted') AND a.phones && ARRAY(SELECT phone FROM owned)
      AND NOT EXISTS(SELECT FROM ut_orders ut WHERE lower(ut.job->>'ref')=a.ref::text)
  )`;

// Архив открывается на чтение отдельно от операций над заказом. Документ,
// выгруженный сайтом, принадлежит клиенту сайта даже при другом номере в 1С.
// Это условие применяется только в двух GET-обработчиках архива. Проверки
// рабочей очереди, назначения, редактирования и повторов остаются прежними.
const archiveSiteSource = user => `${orderJoins} WHERE o.details->>'version' IS DISTINCT FROM '2' AND ${assignable} AND ${isLead(user) ? currentLead : allowed(user,subjectSQL,'l.manager')}`;
const archiveReader = user => `${latest}, ${archiveContacts(user)}, site AS (
    SELECT o.id, u.name, u.kennel, l.result='stop' stopped
    ${archiveSiteSource(user)} AND ut.job->>'ref' IS NOT NULL AND ($2 IS NULL OR ${subjectSQL}=$2)
  ), documents AS (
    SELECT a.id,a.ref,a.num,a.ordered,to_char(a.ordered,'DD.MM.YYYY HH24:MI') stamp,
      a.posted,a.status,a.total,a.currency,a.phones,a.data,g.roles,
      coalesce(s.name,b.name,nullif(a.data->>'name','')) AS name,
      coalesce(s.kennel,b.kennel) AS kennel,coalesce(s.stopped,b.stopped,false) AS stopped
    FROM archive_orders a LEFT JOIN archive_groups g ON g.id=a.group_id
    LEFT JOIN ut_orders ut ON lower(ut.job->>'ref')=a.ref::text
    LEFT JOIN site s ON s.id=ut.order_id
    LEFT JOIN owned b ON ut.order_id IS NULL AND b.phone=${primaryPhone}
    WHERE NOT (a.data ? 'redacted') AND (s.id IS NOT NULL OR b.phone IS NOT NULL
      ${isLead(user) ? `OR ($2 IS NULL AND ${currentLead})` : ''})
  )`;

async function archiveIndex(db,user,query) {
  const shop=query.source==='shop';
  const q=text(query.q), page=Math.max(1,Math.min(100000,parseInt(query.page,10)||1));
  const digits=q.length>=4 ? phonePart(q) : null;
  const offset=(page-1)*pageSize, term=q.replace(/^№\s*/,'')||q;
  const {rows}=shop ? await db.query(`${latest}
    SELECT o.id,o.id AS num,to_char(o.created_at AT TIME ZONE 'Europe/Moscow','DD.MM.YYYY HH24:MI') stamp,
      ${stage} AS status,o.total,o.details,o.points_used,u.name,u.kennel,l.result='stop' stopped,
      ARRAY[CASE WHEN u.desk_guest THEN '+'||u.phone ELSE u.phone END] phones,
      ut.job->>'number' remote_number,${utPayment.shopField}
    ${archiveSiteSource(user)}
      AND ($2='' OR o.id::text=$2 OR strpos(lower(ut.job->>'number'),lower($2))>0
        OR strpos(lower(concat_ws(' ',u.name,u.kennel,o.address,o.details->>'name',o.details->'buyer'->>'name')),lower($2))>0
        OR strpos(u.phone,$3)>0 OR strpos(regexp_replace(o.details->>'phone','[^0-9]','','g'),$3)>0
        OR strpos(regexp_replace(o.details->'buyer'->>'phone','[^0-9]','','g'),$3)>0)
    ORDER BY o.created_at DESC,o.id DESC LIMIT ${pageSize+1} OFFSET $4`,[user.id,term,digits,offset])
    : await db.query(`${archiveReader(user)}
    SELECT id,num,stamp,status,posted,total,currency,phones,name,kennel,stopped,
      data->>'warehouse' warehouse,${utPayment.snapshotField('documents.ref')} FROM documents
    WHERE $3='' OR strpos(lower(num),lower($3))>0
      OR strpos(lower(concat_ws(' ',name,kennel,data->>'name',data->>'kennel',data->>'address')),lower($3))>0
      OR strpos(array_to_string(phones,' '),$4)>0
    ORDER BY ordered DESC,id DESC LIMIT ${pageSize+1} OFFSET $5`,
    [user.id,null,term,digits,offset]);
  return {q,page,shop,more:rows.length>pageSize,rows:rows.slice(0,pageSize)};
}

async function archiveDetail(db,user,id,subject=null) {
  if (/^s[1-9]\d{0,9}$/.test(id) && +id.slice(1)<=2147483647 && subject===null) {
    const {rows:[o]}=await db.query(`${latest} SELECT ${fields},${lineFields},${linkedArchive},${paymentFields}
      ${archiveSiteSource(user)} AND o.id=$2`,[user.id,id.slice(1)]);
    check(o,'Заказ не найден',404);
    return {...o,readOnly:true};
  }
  check(/^[1-9]\d{0,9}$/.test(id) && +id<=2147483647,'Заказ не найден',404);
  if (subject!==null) check(typeof subject==='string' && /^[uc]\d{1,10}$/.test(subject),'Заказ не найден',404);
  const {rows:[o]}=await db.query(`${archiveReader(user)}
    SELECT *,${utPayment.snapshotField('documents.ref')} FROM documents WHERE id=$3`,[scope(user),subject,id]);
  check(o,'Заказ не найден',404);
  return {...o,items:o.data.lines||[]};
}
async function archive(db,user,buyer,id=null,page=1,{q='',owner=''}={}) {
  const phone=orderPhonePattern(q), key=labels.searchKey(q);
  const isClient=!q || !q.startsWith('№') &&
    ([buyer.name,buyer.kennel,...(buyer.kennelNames||[])].some(s=>s&&labels.searchKey(s).includes(key))
      || (phone && new RegExp(phone).test(phonePart(buyer.phone)||'')));
  return (await db.query(`${visibleArchive(user)}
    SELECT id,num,to_char(ordered,'DD.MM.YYYY') AS day,items,status,posted,can_repeat,count(*) OVER()::int AS matches
      ${id===null?',total,currency,'+utPayment.snapshotField('visible.ref'):''} FROM visible
    WHERE ($3::int IS NULL OR (id=$3 AND can_repeat))
      AND ($5='' OR strpos(lower(num),lower($5))>0)
      AND ($6='' OR $6=coalesce((SELECT manager::text FROM latest WHERE subject=$2),'free'))
    ORDER BY ordered DESC,id DESC LIMIT 11 OFFSET $4`,[scope(user),buyer.subject,id,(page-1)*10,
      isClient?'':q.replace(/^[№ ]+/,'')||q,owner])).rows;
}

// Archive timestamps are Moscow wall time. Paginate after combining both sources.
async function customerHistory(db,user,buyer,page=1) {
  return (await db.query(`${visibleArchive(user)}, purchases AS (
    SELECT o.id, o.created_at AT TIME ZONE 'Europe/Moscow' AS ordered,
      o.created_by IS NOT NULL AS by_staff, ${stage} AS status, o.items, o.total, 'RUB' AS currency,
      o.points_used, o.details->>'method' AS method, o.details->>'delivery_price' AS fee,
      ut.job->>'number' AS num, false AS archived, true AS can_repeat, NULL::boolean AS posted,${utPayment.shopRef} AS payment_ref
    ${orderSource(user)} AND ${subjectSQL}=$2
    UNION ALL
    SELECT id,ordered,false,status,items,total,currency,0,NULL,NULL,num,true,can_repeat,posted,ref FROM visible
  )
    SELECT *,to_char(ordered,'DD.MM.YYYY HH24:MI') AS stamp,${utPayment.snapshotField('purchases.payment_ref')} FROM purchases
    ORDER BY ordered DESC,archived,id DESC LIMIT 11 OFFSET $3`,
    [scope(user),buyer.subject,(page-1)*10])).rows;
}

async function origin(db,user,ref,subject) {
  check(typeof ref==='string' && /^a?[1-9]\d{0,9}$/.test(ref) && +ref.replace(/^a/,'')<=2147483647,'Заказ не найден',404);
  if (ref.startsWith('a')) {
    const buyer=await client(db,user,subject);
    const [a]=await archive(db,user,buyer,ref.slice(1));
    check(a,'Заказ не найден',404);
    return {buyer,label:'1С № '+a.num,items:a.items.filter(l=>!l.cancelled && l.qty>0),details:{}};
  }
  const o=await order(db,user,ref);
  check(!subject||subject===o.subject,'Заказ другого клиента',409);
  const buyer=await client(db,user,o.subject);
  const {method,payment,point,pickup_location,addr,for_other,orderWarehouse}=o.details||{};
  const cleanAddr=addr&&!for_other ? Object.fromEntries(CO.ADDR_FIELDS.map(([key])=>[key,addr[key]])) : null;
  // В повтор попадает только заказанное количество. Дополнительный подарок
  // рассчитает действующая акция, даже если раньше он совпадал с товаром.
  const items=o.items.flatMap(i=>{
    if (i.offerPrice==null && !i.offerGift) return [i];
    const qty=i.qty-(i.offerGiftQty || (i.offerGift?i.qty:0));
    return qty>0 ? [{...i,qty,price:i.offerPrice??i.price}] : [];
  });
  return {buyer,label:'№ '+o.id,items,details:{method,payment,point,pickup_location,addr:cleanAddr,orderWarehouse}};
}

async function repeatOrder(db,user,ref,subject,base) {
  const {buyer,label,items,details}=await origin(db,user,ref,subject);
  const legacy=ref.startsWith('a');
  const ids=legacy?[]:items.map(l=>l.product_id).filter(Number.isInteger);
  const refs=legacy?items.map(l=>itemRef(l.ref)).filter(Boolean):[];
  const {rows}=await db.query(`SELECT id,brand,name,sku,pack,image,price,stock,store_stock,active,
      onec_ref,onec_pack,onec_variant,onec_units
    FROM products WHERE (id=ANY($1::int[]) AND ${saleable}) OR onec_ref=ANY($2::uuid[])`,[ids,refs]);
  const lines=[],seen=new Map();
  for (const l of items) {
    const match=legacy ? archived(l,rows) : rows.find(p=>p.id===l.product_id);
    const qty=legacy && l.pack>0 ? Number(l.pack) : Number(l.qty);
    const p=match && (legacy||!l.sku||text(l.sku)===text(match.sku)) && Number.isSafeInteger(qty) && qty>0 ? match : null;
    if (p && seen.has(p.id)) {
      const row=seen.get(p.id);
      row.qty+=qty;
      if (row.price!==l.price) row.price=null;
      continue;
    }
    const row={p,qty,price:legacy?null:l.price,name:l.name||l.sku||'Неизвестный товар'};
    lines.push(row);
    if (p) seen.set(p.id,row);
  }
  const href=legacy?base+'?view=all&subject='+buyer.subject:base+'/'+ref;
  return {client:buyer,repeat:{id:ref,label,href,lines,details}};
}


async function staffLock(db,req) {
  // Same lock as changing roles and reassigning customers.
  await db.query('SELECT pg_advisory_xact_lock(915341)');
  const {rowCount} = await db.query(`SELECT FROM users WHERE id=$1 AND access_epoch=$4 AND
    (($2 AND is_admin) OR (NOT $2 AND NOT is_admin AND role IN ('manager','lead_manager')
      AND role=$5 AND NOT desk_guest AND staff_epoch=$3)) FOR SHARE`,
    [req.user.id,req.user.is_admin,req.session.staffEpoch??-1,req.session.accessEpoch,req.user.role]);
  check(rowCount,'Права доступа изменились. Войдите заново.',403);
}

async function selectedBuyer(db,actor,b) {
  if (b.first_phone) {
    check(isStaff(actor) && !b.repeat_id && typeof b.subject==='string' && /^[uc][1-9]\d{0,9}$/.test(b.subject),'Выберите покупателя заново',409);
    // При оформлении повторяем проверку под блокировкой назначения.
    const [buyer]=await clients(db,actor,'',b.subject,true);
    check(buyer?.firstOrder && buyer.phone===b.first_phone,
      'У покупателя изменились данные или появился ответственный. Выберите покупателя заново.',409);
    return buyer;
  }
  return b.subject==='new' ? null : client(db,actor,b.subject);
}

// Архивная карточка и кабинет с тем же телефоном могут принадлежать разным людям.
async function contactAccount(db,subject) {
  return (await db.query('SELECT id,name FROM users WHERE desk_guest AND desk_contact_id=$1',[+subject.slice(1)])).rows[0];
}
function kennelValue(raw) {
  const value=typeof raw==='string' && labels.kennels(raw).join('; ');
  check(value && raw.length<=150 && value.length<=150 && !/\p{Cc}/u.test(raw),
    'Укажите названия питомников через точку с запятой, всего до 150 символов.');
  return value;
}
// Только ручной ввод из успешно сохраняемого заказа.
async function saveKennels(db,req,uid,stopped=false) {
  const {kennel_names:raw,subject}=req.body;
  if(raw==null || (typeof raw==='string'&&!raw.trim()))return false;
  check(!stopped,'Карточка клиента недоступна для изменения.',403);
  const value=kennelValue(raw);
  const conflict='Название питомника уже заполнено. Обновите форму заказа.';
  if(subject.startsWith('c')){
    const contact=await client(db,req.user,subject);
    check(!contact.stopped && !contact.kennelNames.length,conflict,409);
  }
  const {rowCount}=await db.query(`UPDATE users SET kennel=$2
    WHERE id=$1 AND NOT is_admin AND role='breeder' AND coalesce(trim(kennel),'')=''
      AND ($3='new' OR coalesce('c'||desk_contact_id,'u'||id)=$3)`,[uid,value,subject]);
  check(rowCount,conflict,409);
  return true;
}
async function pointsInfo(db,actor,b) {
  const buyer=await selectedBuyer(db,actor,b);
  const id=buyer?.subject.startsWith('u') ? +buyer.subject.slice(1)
    : buyer && (await contactAccount(db,buyer.subject))?.id;
  // До первого заказа у архивной карточки ещё нет гостевого профиля.
  const fields=!id && buyer && (await db.query('SELECT city,address,breeds,email FROM archive_contacts WHERE id=$1',
    [+buyer.subject.slice(1)])).rows[0];
  const info=await loyaltyTerms(db,id,{...fields,id:null,name:buyer?.name || 'Покупатель',kennel:buyer?.kennel});
  if (Object.hasOwn(b,'warehouse')) {
    check(b.warehouse==='' || stores.includes(b.warehouse),'Выберите склад заказа.');
    const rules=await offers.active(db,{channel:'desk',userId:id||null,warehouse:b.warehouse});
    info.offers=rules.map(offers.publicRule);
  }
  return info;
}
async function loyaltyTerms(db,id,profile) {
  const {tier,stats}=await loyalty(db,id || profile);
  const first=stats.orders===0;
  return {balance:id ? await balance(db,id) : 0, maxPct:tier.max_redeem_pct,
    earnPct:earningRate(tier,first),tier:tier.name,first};
}
async function resolveBuyer(db,actor,b,normPhone,managerId) {
  const contact=await selectedBuyer(db,actor,b);
  const assign=(subject,note)=>db.query(`INSERT INTO analytics_actions(subject,manager,result,note,actor,owner_change)
    VALUES($1,$2,'owner',$3,$4,true)`,[subject,managerId,note,actor.id]);
  if (b.first_phone) await assign(b.subject,b.subject.startsWith('c')
    ? 'Назначен при оформлении заказа по архивной карточке' : 'Назначен при оформлении первого заказа');
  if (contact?.subject.startsWith('u')) return {...contact,id:+contact.subject.slice(1),
    name:contact.name?.trim() || text(b.name,120)};
  const fresh = !contact;
  const name = contact?.name || text(b.name,120), phone = normPhone(contact?.phone || b.phone);
  check(name && phone && /^\+7\d{10}$/.test(phone),'Укажите имя и телефон покупателя с кодом +7');
  const cid = contact ? +contact.subject.slice(1) : null;
  let profile;
  if (cid) {
    profile=(await db.query(`SELECT city,address,breeds,email,kennel FROM archive_contacts c
      WHERE c.id=$1 AND c.phone=$2 AND ${contactOK} FOR SHARE`,[cid,phone])).rows[0];
    check(profile,'Данные контакта изменились. Выберите его заново.',409);
    const guest=await contactAccount(db,contact.subject);
    if (guest) return {id:guest.id,name:contact.name||guest.name||name,phone};
  }
  // Login numbers include '+'. A guest is deliberately separate, even after later self-registration.
  const digits = phone.slice(1);
  if (await phoneUsed(db,phone,cid)) throw Object.assign(
    new DeskError('Номер уже есть в базе. Выберите клиента или уточните назначение у администратора.',409),
    {phoneConflict:true});
  const {rows:[guest]} = await db.query(`INSERT INTO users
    (phone,name,kennel,password_hash,referral_code,source,desk_guest,desk_contact_id,city,address,breeds,email)
    VALUES($1,$2,$3,'!',$4,'manager',true,$5,$6,$7,$8,$9) RETURNING id`,
    [digits,name,profile?.kennel||null,randomUUID(),cid,profile?.city,profile?.address,profile?.breeds,profile?.email]);
  if (fresh) await assign('u'+guest.id,'Создан при оформлении заказа');
  return {id:guest.id,name,phone};
}
// Сначала сверяем исходную цену. Только затем применяем явную правку сотрудника.
function priced(item,line) {
  if (!Object.hasOwn(line,'customPrice')) return item;
  const price=deskPrice(line.customPrice);
  check(price!==null,'Укажите цену от 0 ₽ с точностью до копейки.');
  const base=item.base_price??item.price;
  if (price===base) delete item.base_price;
  else item.base_price=base;
  item.price=price;
  return item;
}
async function cart(db,json,original=[]) {
  let lines;
  try { lines=JSON.parse(json); } catch { throw new DeskError('Проверьте состав заказа'); }
  check(Array.isArray(lines) && lines.length>0 && lines.length<=100,'Выберите от 1 до 100 позиций');
  const ids = new Set();
  for (const l of lines) {
    check(Number.isInteger(l?.id) && l.id>0 && l.id<=2147483647 && !ids.has(l.id)
      && Number.isInteger(l.qty) && l.qty>0 && l.qty<=999,'Проверьте товары и количество');
    ids.add(l.id);
  }
  const {rows} = await db.query(`SELECT id,brand,name,pack,price,sku,active FROM products
    WHERE id=ANY($1::int[]) ORDER BY id FOR SHARE`,[[...ids]]);
  const byId = new Map(rows.map(p=>[p.id,p]));
  const prior = new Map(original.map(l=>[l.product_id,l]));
  return lines.map(l=>{
    const p = byId.get(l.id);
    const old = prior.get(l.id);
    if (old && (old.sku||'')===(l.sku||'')) {
      check(l.price===old.price,'Цена позиции отличается от согласованной. Откройте заказ заново.',409);
      check(l.qty<=old.qty || (p?.active && p.price>0 && (p.sku||'')===(old.sku||'')),
        'Увеличить количество недоступного товара нельзя. Подберите замену.',409);
      return priced({...old,qty:l.qty},l);
    }
    const same = p?.active && p.price>0 && ((!original.length && !Object.hasOwn(l,'sku')) || (p.sku||'')===(l.sku||''));
    if (!same || p.price!==l.price) {
      const e = new DeskError(same ? `Цена изменилась · ${p.name}. Согласуйте новую сумму.`
        : 'Товар или артикул больше недоступен. Проверьте состав заказа.',409);
      e.productChange = {id:l.id,price:same?p.price:null};
      throw e;
    }
    const item=priced({product_id:p.id,sku:p.sku,name:`${p.brand} — ${p.name}${p.pack?' ('+p.pack+')':''}`,qty:l.qty,price:p.price},l);
    if (!original.length) Object.assign(item,{brand:p.brand,manual:item.base_price!=null});
    return item;
  });
}
async function create(db,req,normPhone) {
  const b = req.body, actor=req.user;
  check(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(b.key),'Откройте новую форму заказа');
  await staffLock(db,req);
  const {rows:[prior]} = await db.query('SELECT id FROM orders WHERE created_by=$1 AND checkout_key=$2',[actor.id,b.key]);
  if (prior) return (await order(db,actor,prior.id)).id;
  let selected;
  if (Object.hasOwn(b,'order_manager')) {
    check(isLead(actor),'Выбрать менеджера 1С может только главный менеджер.',403);
    check(typeof b.order_manager==='string' && /^[1-9]\d{0,9}:[1-9]\d{0,9}$/.test(b.order_manager),'Выберите менеджера 1С.');
    [selected]=await require('./onec/managerLinks').orderManagers(db,actor,b.order_manager);
    check(selected,'Сотрудник недоступен или его привязка к 1С изменилась. Обновите форму и выберите менеджера заново.',409);
  }
  const cfg = await checkoutConfig(db);
  check(b.revision === checkoutRevision(cfg, 'desk'), 'Условия оформления изменились. Обновите форму и проверьте адрес, дату и оплату.', 409);
  const previous = b.repeat_id ? await origin(db,actor,b.repeat_id,b.subject) : null;
  const buyer = await resolveBuyer(db,actor,b,normPhone,selected?.id ?? actor.id);
  check(b.points==null || /^\d{1,10}$/.test(b.points),'Укажите целое количество баллов от нуля.');
  const points=Number(b.points||0);
  // Оформления с сайта и из отдела идут по очереди для одного покупателя.
  // Иначе скидка за первый заказ может сработать и там, и там.
  await db.query('SELECT pg_advisory_xact_lock($1)',[buyer.id]);
  const selectedItems=await cart(db,b.lines);
  const rules=await offers.active(db,{channel:'desk',userId:buyer.id,warehouse:b.orderWarehouse||'',lock:true});
  const quote=offers.calculate(selectedItems,rules);
  check((b.expected_offer??'')===offerStamp(quote),
    'Условия акции изменились. Проверьте состав и новую сумму перед отправкой.',409);
  const items=offers.orderItems(quote.items), total=totalFor(items);
  check(total>0 && total<1e12,'Проверьте сумму товаров. В заказе нужен хотя бы один платный товар.');
  if (points) {
    const info=await loyaltyTerms(db,buyer.id);
    const {limit,allowed,alternative}=deskRedemption(items,info,points);
    check(points<=limit,'Доступно для списания до '+limit+' баллов. Проверьте сумму.',409);
    check(allowed,'Скидка не делится на упаковки до копейки. '+
      (alternative?'Можно списать '+alternative+' баллов.':'Измените количество баллов.'),409);
  }
  const {details,errors,comment} = CO.parseCheckout({...b,addr:'new',address:'',name:buyer.name,phone:buyer.phone},cfg,buyer,[],{staffOrder:true,staffDates:true});
  if (!['call','telegram','whatsapp'].includes(b.contact)) delete details.contact;
  check(!errors.length,errors.join('. '));
  check(details.method===b.method && details.payment===b.payment &&
    (b.method==='pickup' ? /^\d+$/.test(b.point) && cfg.pickup_points[b.point]===details.point
     : (b.date||'')===details.date && (b.slot||'')===details.slot),'Проверьте способ получения, время и оплату',409);
  const deliveryError = require('./delivery/ticket').applyDelivery(cfg,details,b,total,actor.id,undefined,{staffDates:true});
  check(!deliveryError,deliveryError,409);
  check(String(details.delivery_price??'')===b.expected_delivery,'Стоимость доставки изменилась. Обновите форму.',409);
  const routingError=await require('./onec/orderRouting').apply(details,b);
  check(!routingError,routingError,409);
  if (quote.offer) details.offer=quote.offer;
  await require('./deskSeries').apply(db,items,b.lines,details);
  applyNotes(details,b);
  await saveKennels(db,req,buyer.id,buyer.stopped);
  require('./paymentMethods').markNewPayment(details);
  const {rows:[o]} = await db.query(`INSERT INTO orders
    (user_id,items,address,comment,total,details,checkout_key,created_by,points_used,onec_manager_id,onec_manager_ref)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
    [buyer.id,JSON.stringify(items),details.address,comment,total,details,b.key,actor.id,points,selected?.id,selected?.manager_ref]);
  if (details.onecNotes && Object.values(details.onecNotes).some(s=>s.includes('{номер}'))) {
    applyNotes(details,b,o.id);
    await db.query('UPDATE orders SET details=$2 WHERE id=$1',[o.id,details]);
  }
  if (points) {
    const spent=await award(db,{userId:buyer.id,amount:-points,reason:'redeem',refType:'order',
      refId:o.id,comment:'Заказ №'+o.id,createdBy:actor.id});
    check(spent,'Не удалось списать баллы. Проверьте баланс клиента.',409);
  }
  await require('./onec/intake').record(db,o);
  await require('./adminOrderAlerts').enqueue(db,o.id,{kind:'new',actor:actor.id});
  await audit.record(db,o,actor.id,{status:'new',
    changes:items.filter(i=>i.base_price!=null).map(i=>({
      label:'Цена за шт. · '+[i.name,i.sku].filter(Boolean).join(' · '),from:rub(i.base_price),to:rub(i.price)
    })).concat(items.flatMap(i=>audit.seriesChanges(null,i)),
      quote.offer?[{label:'Акция · '+quote.offer.title,from:rub(quote.subtotal),to:rub(total)}]:[],
      points?[{label:'Списано баллов',from:'0',to:String(points)}]:[],
      selected?[{label:'Менеджер 1С',from:'',to:selected.name}]:[]),
    note:previous?'На основе заказа '+previous.label:null});
  return o.id;
}
async function deliveryRuns(db,total,lock=false) {
  const {config}=await require('./delivery/config').load(db,lock);
  if (!config.enabled) return [];
  const {quoteZone}=require('./delivery/engine');
  const now=new Date();
  return config.zones.map(z=>quoteZone(z,total,now)).filter(q=>q.matched && q.dates.length && !q.belowMinimum);
}
async function lockedOrder(db,req) {
  await staffLock(db,req);
  const o = await order(db,req.user,req.params.id,true);
  if (!req.user.is_admin && o.subject.startsWith('c')) {
    const result = await db.query(`SELECT FROM archive_contacts c WHERE c.id=$1 AND ${contactOK} FOR SHARE`,[o.subject.slice(1)]);
    check(result.rowCount,'Клиент недоступен',404);
  }
  // Пока ждали блокировку заказа, транзакция обмена могла успеть создать задание.
  // На время ожидания могла начаться оплата. Читаем её вместе с актуальным заданием.
  const link=(await db.query(`SELECT ${syncFields},${onlineEdit.fields}
    FROM ut_orders ut JOIN orders o ON o.id=ut.order_id WHERE ut.order_id=$1 FOR UPDATE OF ut`,[o.id])).rows[0];
  Object.assign(o,link||{exchange:null,remote_ref:null,remote_version:null,retail_edit:false});
  return o;
}
async function update(db,req) {
  const o = await lockedOrder(db,req);
  const editor = await locks.current(db,o.id);
  if (editor) throw new DeskError(locks.busy(editor),409);
  const {from,status} = req.body, note=text(req.body.note,1000), actor=req.user.id;
  check(req.body.total == null,'Сумму заказа нельзя менять отдельно от товаров.');
  check(from===o.status && (req.body.stage||'')===(o.warehouse_status||'') &&
    (req.body.delivery_stage||'')===(o.delivery_status||''),'Статус изменился. Откройте заказ заново.',409);
  check((req.body.edit_revision??'0')===String(o.edit_revision),'Заказ изменён. Сверьте данные перед сменой статуса.',409);
  if (req.body.last_event!=null) {
    const last=(await db.query('SELECT id FROM order_events WHERE order_id=$1 ORDER BY id DESC LIMIT 1',[o.id])).rows[0];
    check(String(last?.id||0)===req.body.last_event,'Заказ уже изменён. Сверьте историю перед продолжением.',409);
  }
  check(!['delivered','delivery_courier','delivery_failed'].includes(status)||status===from,
    'Ручное изменение статуса доставки отключено.',409);
  if (status==='retry_edit') {
    check(req.body.last_event!=null&&req.body.edit_revision!=null,'Обновите заказ.',409);
    try { await require('./onec/queue').retryEdit(db,o,req.user); }
    catch(e) {
      if(e instanceof require('./onec/exchange').Stop)throw new DeskError(e.message,409);
      throw e;
    }
    await audit.record(db,o,actor,{note:'Запрошена повторная отправка правки в 1С с проверкой обеспечения'});
    return 'Правка в очереди. После проведения проверьте резерв и потребность в 1С.';
  }
  if (status==='retry_onec') {
    const intake=require('./onec/intake');
    check(intake.canRetry(o)&&req.body.last_event!=null&&req.body.edit_revision!=null,
      'Повторная отправка недоступна. Обновите карточку заказа.',409);
    await require('./onec/queue').automatic(db,o,actor);
    const {rows:[current]}=await db.query('SELECT onec_review FROM orders WHERE id=$1',[o.id]);
    if(current.onec_review)return req.user.is_admin?'Заказ остался на ручной проверке. '+current.onec_review
      :'Заказ сохранён на сайте. Передача в 1С не завершена.';
    await audit.record(db,o,actor,{note:'Повторная отправка заказа в 1С после проверки'});
    return 'Заказ в очереди на отправку в 1С.';
  }
  if (status==='request_cancel') {
    check(!req.user.is_admin && nextStatuses(o).includes('cancelled') && note && await cancelPayment.currentReason(db,o),
      'Проверьте статус, причину отмены и предыдущие запросы.',409);
    await cancelPayment.request(db,o,actor,note);
    return 'Запрос передан администратору. Статус заказа и баллы не изменились.';
  }
  if (o.cancel_request_id || status==='reject_cancel' || req.body.request_id!=null) {
    check(req.user.is_admin && o.cancel_request_id && req.body.request_id===String(o.cancel_request_id)
      && ['reject_cancel','cancelled'].includes(status) && note,
      'Проверьте запрос на отмену и укажите причину решения.',409);
    await db.query('UPDATE orders SET cancel_request_id=NULL WHERE id=$1',[o.id]);
    if (status==='reject_cancel') {
      await audit.record(db,o,actor,{action:'reject_cancel',note:'Отмена отклонена · '+note});
      return 'Запрос отклонён. Работа с заказом продолжена.';
    }
  }
  const reviewed=req.user.is_admin && req.body.reviewed==='yes';
  check(status!=='cancelled' || from===status || note,'Укажите причину отмены.',409);
  const noteOnly = status===from;
  const fee = text(req.body.fee,30);
  const agreed = text(req.body.agreed_day,20);
  const run = text(req.body.agreed_run,100);
  check(noteOnly ? note || fee || agreed || run : transitions[orderStatus(o)]?.includes(status),'Проверьте статус или текст заметки',409);
  const before={...o,details:structuredClone(o.details)};
  let schedule;
  if ((agreed || run) && status!=='cancelled') {
    const { validDay, moscowDay } = require('./delivery/runs');
    check(!o.exchange && ['new','confirmed'].includes(from) && o.details?.method==='courier' &&
      !o.details.date, 'Дата доставки уже назначена или заказ передан в 1С.',409);
    check(!agreed || !run, 'Выберите рейс или укажите отдельную дату.');
    if (run) {
      const [zoneId,day]=run.split('/');
      const q=(await deliveryRuns(db,o.total,true)).find(z=>z.zoneId===zoneId && z.dates.includes(day));
      check(o.details.delivery && q && run===zoneId+'/'+day, 'Рейс недоступен. Обновите заказ и выберите другую дату.',409);
      Object.assign(o.details.delivery,{zoneId,warehouse:q.warehouse,route:q.route,assigned:true});
      o.details.date=day;
    } else {
      check(validDay(agreed) && agreed >= moscowDay(), 'Проверьте согласованную дату.');
      o.details.date=agreed;
    }
    schedule=['Согласована дата доставки',o.details.date.split('-').reverse().join('.'),
      o.details.delivery?.warehouse,o.details.delivery?.route].filter(Boolean).join(' · ');
  }
  let quote;
  if (fee && status!=='cancelled') {
    check(!o.exchange && ['new','confirmed'].includes(from) && o.details?.method==='courier'
      && o.details.delivery_price==null,'Условия доставки изменились. Обновите заказ.',409);
    check(/^\d{1,7}([.,]\d{1,2})?$/.test(fee),'Проверьте сумму доставки');
    const price=Number(fee.replace(',','.'));
    o.details.delivery_price=price;
    if (o.details.delivery) o.details.delivery.price=price;
    quote='Согласована доставка · '+require('./html').rub(price);
  }
  if (quote || schedule) {
    const {rows:[saved]}=await db.query('UPDATE orders SET details=$1,updated_at=now() WHERE id=$2 RETURNING *',[o.details,o.id]);
    if (noteOnly && require('./onec/intake').canRetry(o) &&
        require('./onec/orderRouting').manualCourier(saved.details,saved.created_by)) {
      await require('./onec/queue').automatic(db,saved,actor);
    }
  }
  const result = noteOnly ? {} : await change(db,o,{status,actor,cancelReason:note,reviewed});
  check(!result.error,result.error,409);
  const message = [result.queued,schedule,quote,reviewed && status==='cancelled' && 'Оплата проверена администратором',note].filter(Boolean).join('\n') || null;
  await audit.record(db,o,actor,{status:result.queued?from:status,note:message,changes:audit.diff(before,o)});
  return result.queued || (noteOnly?'Данные сохранены':'Статус заказа обновлён');
}

module.exports={DeskError,text,clients,buyerPhone,client,pointsInfo,products,list,order,orderChats,editLocks,seriesAlerts,orderAvailability,history,create,update,transitions,archive,archiveIndex,archiveDetail,customerHistory,repeatOrder,deliveryRuns,lockedOrder,cart,kennelValue,saveKennels,staffLock,applyNotes};
