// Параметры очереди используются и в списке, и при возврате из карточки.
const {ORDER_STATUS,orderStatusSql}=require('./orderStatus');
const {fields,options}=require('./deskFilterFields');
const {isCustomPayment}=require('./paymentMethods');
const {teamView}=require('./department');
const {staleSql}=require('./utPaymentView');

const staffIssues={series:'Заменить серию',delivery:'Уточнить доставку',review:'Запросы на отмену',
  payment:'Проверить оплату',shipment:'Сверить отгрузку'};
const adminIssues={amounts:'Сверить суммы',error:'Ошибки 1С',manual:'Проверить в 1С',...staffIssues};
const issuesFor=admin=>admin?adminIssues:staffIssues;
const names={wh:'Склад заказа',stage:'Статус заказа',issue:'Что проверить',method:'Способ получения',
  route:'Маршрут',delivery:'Статус доставки',manager:'Менеджер 1С',owner:'Ответственный за клиента',
  author:'Кто оформил',source:'Источник',pay:'Способ оплаты',settlement:'Оплата в 1С',check:'Онлайн-платёж'};
const defaultSort='newest';
const sorts={
 newest:['Сначала свежие','r.placed DESC'],oldest:['Сначала старые','r.placed ASC'],
 date:['По дате доставки','r.day ASC NULLS LAST'],high:['Сначала дороже','r.amount DESC'],
 low:['Сначала дешевле','r.amount ASC'],route:['По маршруту',`nullif(r.route,'__none') ASC NULLS LAST,r.day ASC NULLS LAST`],
 stage:['По статусу',`array_position(ARRAY['${Object.keys(ORDER_STATUS).join("','")}'],r.stage)`],
 number:['По номеру 1С','r.num ASC NULLS LAST']
};
const labels={...options,stage:ORDER_STATUS,source:{manager:'Менеджер',site:'С сайта'},
 settlement:{paid:'Оплачен',unpaid:'Не оплачен',partial:'Оплачен частично',extra:'Переплата',review:'Требуется сверка',unknown:'Нет данных'}};
const values=x=>Array.isArray(x)?x:x?[x]:[];
const clean=x=>typeof x==='string'&&!x.includes('\0')?x.trim():'';
function date(x) {
 const s=clean(x);
 return /^\d{4}-\d\d-\d\d$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s?s:'';
}
function normalize(user,q) {
 const f={}, team=teamView(user,q);
 for(const key of Object.keys(names)){
  if(key==='owner'&&!team&&!user.is_admin)continue;
  const list=values(q[key]).map(clean).filter(v=>{
   if(!v)return false;
   if(key==='issue')return Object.hasOwn(issuesFor(user.is_admin),v);
   if(key==='pay'&&isCustomPayment(v))return true;
   if(labels[key])return Object.hasOwn(labels[key],v);
   if(key==='route')return v.length<=180;
   return /^[1-9]\d{0,9}$/.test(v)||v===(key==='author'?'site':'free');
  });
  if(list.length)f[key]=[...new Set(list)].slice(0,40);
 }
 for(const k of ['from','to','start','end'])if(date(q[k]))f[k]=date(q[k]);
 for(const k of ['min','max']){
  const n=clean(q[k]).replace(',','.');
  if(/^\d{1,10}(\.\d{1,2})?$/.test(n))f[k]=n;
 }
 if(['today','tomorrow','none'].includes(q.day)){f.day=q.day;delete f.from;delete f.to}
 if(q.attention==='1')f.attention='1';
 if(typeof q.sort==='string'&&q.sort!==defaultSort&&Object.hasOwn(sorts,q.sort))f.sort=q.sort;
 return f;
}
function append(params,extra){
 for(const [key,value] of Object.entries(extra||{}))for(const item of values(value))params.append(key,item);
}
function getOptions(managers,routes,team,admin){
 const staff=Object.fromEntries(managers.map(m=>[m.id,m.name]));
 const result={...labels,issue:issuesFor(admin),route:{...Object.fromEntries(routes.map(r=>[r,r])),__none:'Без маршрута'},
  author:{...staff,site:'Покупатель'},manager:{...staff,free:'Не выбран'}};
 if(team||admin)result.owner={...staff,free:'Без ответственного'};
 return result;
}

// Одна строка на заказ. В группировки не попадают контакты, товары и документы УТ.
function projection(needsSeries,assignable,issues) {
 const settlement=`CASE WHEN ps.ref IS NULL THEN 'unknown'
   WHEN ${staleSql('ps')} OR (ps.due>0 AND pc.state='paid')
    OR ps.total IS DISTINCT FROM 100*${fields.amount}
    OR (o.details->>'method'='courier' AND o.details->>'delivery_price' IS NULL) THEN 'review'
   ELSE ps.state END`;
 const expressions={
  ...fields,settlement,stage:orderStatusSql(),manager:`coalesce(o.onec_manager_id::text,'free')`,
  owner:`coalesce(l.manager::text,'free')`,author:`coalesce(o.created_by::text,'site')`,
  source:`CASE WHEN o.created_by IS NULL THEN 'site' ELSE 'manager' END`,
 };
 const active=`o.status IN ('new','confirmed','shipped')`;
 const reasons={
  amounts:`ut.job->'shipment'->>'warning' IS NOT NULL`,
  series:needsSeries,error:`ut.state='error'`,
  manual:`ut.state IS NULL AND o.onec_review IS NOT NULL AND o.series_alert IS NULL`,
  delivery:`o.status IN ('new','confirmed') AND ut.state IS NULL AND o.cancel_request_id IS NULL
    AND o.details->>'method'='courier' AND (o.details->>'delivery_price' IS NULL OR
    (o.details->>'delivery' IS NOT NULL AND coalesce(o.details->>'date','')=''))`,
  review:'o.cancel_request_id IS NOT NULL',payment:`(${fields.check})='review' OR (${settlement}) IN ('review','extra')`,
  shipment:`ut.job->'shipment'->>'uncertain'='true'`
 };
 return `o.id,o.created_at AS placed,nullif(ut.job->>'number','') AS num,
  nullif(trim(o.details->>'paymentLabel'),'') AS payment_label,
  (${active}) AS active,(l.manager IS NULL AND ${assignable}) AS unassigned,
  ${Object.entries(expressions).map(([k,v])=>`(${v}) AS "${k}"`).join(',\n  ')},
  CASE WHEN ${active} THEN array_remove(ARRAY[
   ${Object.keys(issues).map(k=>`CASE WHEN ${reasons[k]} THEN '${k}' END`).join(',\n   ')}
  ],NULL) ELSE '{}'::text[] END AS issue`;
}

// «Весь отдел» расширяет список заказов, но не открывает причины для администратора.
function viewFilters(user,query) {
 const team=teamView(user,query)||user.is_admin;
 const issues=issuesFor(user.is_admin);
 const views={open:['В работе','r.active'],all:['Все','TRUE']};
 const plural=['Новые','Подтверждены','Переданы на склад','К отгрузке','Подготовлены','Частично отгружены','Отгружены','Доставлены','Отменены'];
 Object.keys(ORDER_STATUS).forEach((key,i)=>{views[key]=[plural[i],`r.stage='${key}'`]});
 for(const [k,name] of Object.entries(issues))views[k]=[name,`'${k}'=ANY(r.issue)`];
 if(team)views.free=['Без ответственного','r.active AND r.unassigned'];
 const view=typeof query.view==='string'&&Object.hasOwn(views,query.view)?query.view:'open';
 return {team,issues,views,view};
}
const calendar=`(now() AT TIME ZONE 'Europe/Moscow')::date`;
const days={today:`r.day=to_char(${calendar},'YYYY-MM-DD')`,
 tomorrow:`r.day=to_char(${calendar}+1,'YYYY-MM-DD')`,none:'r.day IS NULL'};
const attention='cardinality(r.issue)>0';
function conditions(f,bind){
 const predicates={};
 for(const k of Object.keys(names)){
  if(!f[k])continue;
  const p=bind(f[k])+'::text[]';
  predicates[k]=k==='issue'?`r.issue && ${p}`:`r."${k}"=ANY(${p})`;
 }
 for(const [k,col,op] of [['from','day','>='],['to','day','<='],['start','created','>='],['end','created','<='],['min','amount','>='],['max','amount','<=']]){
  if(f[k])predicates[k]=`r.${col}${op}${bind(f[k])}`;
 }
 if(f.day)predicates.day=days[f.day];
 if(f.attention)predicates.attention=attention;
 return predicates;
}

// Условия разных групп пересекаются. Счётчик варианта исключает собственную
// группу, чтобы рядом с выбранным складом можно было добавить ещё один.
async function select(db,{user,query,where,latest,args,needsSeries,assignable,pageSize,preview,compact}){
 const {team,issues,views,view}=viewFilters(user,query);
 const f=normalize(user,query);
 const bind=v=>'$'+args.push(v);
 const conditionsByKey=conditions(f,bind);
 const and=(...exceptions)=>Object.entries(conditionsByKey).filter(([k])=>!exceptions.includes(k))
   .map(([,sql])=>sql).join(' AND ')||'TRUE';
 const base=views[view][1], selected=`(${base}) AND ${and()}`;
 const scopeFor=k=>k==='stage'&&view==='open'?'TRUE':base;
 const counts=Object.entries(views).map(([k,[,v]])=>`count(*) FILTER(WHERE (${v}) AND ${and()})::int AS "${k}"`);
 const quick={
  today:`(${base}) AND ${and('from','to','day')} AND ${days.today}`,
  tomorrow:`(${base}) AND ${and('from','to','day')} AND ${days.tomorrow}`,
  attention:`(${base}) AND ${and('attention')} AND ${attention}`
 };
 for(const [k,v] of Object.entries(quick))counts.push(`count(*) FILTER(WHERE ${v})::int AS "${k}"`);
 const sort=f.sort||defaultSort;
 const fifo=sort==='date'&&['new','delivery','review','free'].includes(view);
 const ordering=sorts[sort][1]+(fifo?',r.placed ASC,r.id ASC':sort==='oldest'?',r.id ASC':',r.id DESC');
 const requested=Math.max(1,Math.min(10000000,parseInt(query.page,10)||1));
 const groups=Object.keys(names).filter(k=>k!=='issue'&&(k!=='owner'||team)).map(k=>
  `('${k}',r."${k}",(${scopeFor(k)}) AND ${and(k)})`);
 for(const k of Object.keys(issues))groups.push(`('issue','${k}',(${base}) AND ${and('issue')} AND '${k}'=ANY(r.issue))`);
 const facetSQL=`SELECT jsonb_object_agg(name,values) FROM (
   SELECT name,jsonb_object_agg(key,n) AS values FROM (
    SELECT name,key,count(*) FILTER(WHERE matching) AS n
    FROM filtered r CROSS JOIN LATERAL (VALUES ${groups.join(',\n')}) opts(name,key,matching)
    WHERE key IS NOT NULL GROUP BY name,key
   ) by_key GROUP BY name
  ) by_field`;
 // Берём последнее сохранённое название в области доступа, включая заказы
 // с других страниц и способы, которые уже убраны из оформления.
 const payLabelsSQL=`SELECT jsonb_object_agg(pay,payment_label) FROM (
   SELECT DISTINCT ON (pay) pay,payment_label FROM filtered
   WHERE pay IS NOT NULL AND payment_label IS NOT NULL
   ORDER BY pay,placed DESC,id DESC
  ) by_payment`;
 // Курсор страницы, итог и номера строк получаем на одном снимке базы.
 const sql=`${latest},filtered AS MATERIALIZED (
    SELECT ${projection(needsSeries,assignable,issues)} ${where}
  ),stats AS (
    SELECT ${counts.join(',\n')},coalesce(sum(r.amount) FILTER(WHERE ${selected}),0) AS total_amount
    FROM filtered r
  )
  SELECT stats.*,
    ${compact?'NULL':'('+facetSQL+')'} AS facets,
    ${compact||preview?'NULL':'('+payLabelsSQL+')'} AS pay_labels,
    ${preview?'NULL':`ARRAY(SELECT r.id FROM filtered r WHERE ${selected}
       ORDER BY ${ordering} LIMIT ${pageSize}
       OFFSET (SELECT least(${requested-1},greatest(0,("${view}"-1)/${pageSize}))*${pageSize} FROM stats))`} AS ids
    FROM stats`;
 const {rows:[result]}=await db.query(sql,args);
 const {ids,facets,total_amount,pay_labels,...totals}=result;
 const paymentLabels=Object.fromEntries(Object.entries(pay_labels||{}).filter(([key])=>isCustomPayment(key)));
 const pages=Math.ceil(totals[view]/pageSize);
 return {ids,facets:facets||{},paymentLabels,totalAmount:Number(total_amount),view,counts:totals,
   filters:Object.fromEntries(Object.entries(views).map(([k,[v]])=>[k,v])),
   page:Math.max(1,Math.min(pages,requested)),pages,extra:f,source:f.source?.[0]||'',owner:f.owner?.[0]||''};
}
module.exports={select,normalize,viewFilters,append,names,sorts,defaultSort,getOptions};
