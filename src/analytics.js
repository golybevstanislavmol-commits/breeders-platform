const insights=require('./productInsights');
const {lineCents}=require('./money');
const archive=require('./onec/archive');
const {source}=require('./onec/frequency');
const {loadWeights,item}=require('./onec/value');
const schema=`
CREATE TABLE IF NOT EXISTS analytics_daily (
 day date PRIMARY KEY, built timestamptz NOT NULL DEFAULT now(), summary jsonb NOT NULL);
CREATE TABLE IF NOT EXISTS analytics_actions (
 id serial PRIMARY KEY, subject text NOT NULL, manager integer REFERENCES users(id),
 result text NOT NULL, note text NOT NULL, due date, created timestamptz NOT NULL DEFAULT now());
ALTER TABLE analytics_actions ADD COLUMN IF NOT EXISTS actor integer REFERENCES users(id);
ALTER TABLE analytics_actions ADD COLUMN IF NOT EXISTS owner_change boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS analytics_subject ON analytics_actions(subject,created DESC);`;
// В старых назначениях служебная запись имела тот же результат, что и
// открытая задача. Уточняем только известные записи при чтении, без
// переписывания истории и без потери реальных задач без срока.
const actionResult = `CASE WHEN a.result='assigned' AND a.due IS NULL AND (
  (a.actor IS NULL AND (a.note LIKE 'Закреплён по истории 1С%' OR a.note LIKE 'На распределение%'))
  OR a.note IN ('Создан при оформлении заказа','Передано администратору после снятия роли')
) THEN 'owner' ELSE a.result END`;
const day=ms=>Math.floor((ms+10800000)/86400000);
const iso=d=>new Date(d*86400000).toISOString().slice(0,10);
const num=d=>Date.parse(d)/86400000;
const sum=(list,f)=>list.reduce((s,x)=>s+f(x),0);
function median(a){
 const s=a.slice().sort((x,y)=>x-y);
 return (s[Math.floor(s.length/2)]+s[Math.floor((s.length-1)/2)])/2;
}
function metrics(orders){
 const rub=sum(orders,o=>o.rub);
 return {rub,kg:sum(orders,o=>o.kg),count:orders.length,avg:orders.length?rub/orders.length:0,
  buyers:new Set(orders.map(o=>o.key).filter(Boolean)).size,unknown:orders.filter(o=>!o.key).length,
  missing:sum(orders,o=>o.missing),closed:sum(orders,o=>o.closed?o.rub:0)};
}
function products(current,previous){
 const rows=new Map();
 for(const orders of [previous,current])for(const o of orders){
   const seen=new Set();
   for(const l of o.lines){
     const id=l.id||l.title||l.name;
     if(!rows.has(id))rows.set(id,{id:insights.idFor(l),title:l.title||l.name,sku:l.sku,brand:l.name,rub:0,before:0,qty:0,kg:0,count:0,days:new Map(),prior:new Set()});
     const p=rows.get(id);
     if(orders===previous){
       p.before+=l.rub;
       if(o.key)p.prior.add(o.key);
       continue;
     }
     p.rub+=l.rub;p.qty+=Number(l.qty)||0;p.kg+=l.kg;
     if(!seen.has(id))p.count++;
     seen.add(id);
     if(o.key){
       if(!p.days.has(o.key))p.days.set(o.key,new Set());
       p.days.get(o.key).add(o.day);
     }
   }
 }
 return [...rows.values()].map(({days,prior,...p})=>({...p,buyers:days.size,
   repeat:[...days.values()].filter(d=>d.size>1).length,
   kept:[...prior].filter(k=>days.has(k)).length,prior:prior.size
 })).sort((a,b)=>b.rub-a.rub);
}
function stats(orders,today,span){
 const current=orders.filter(o=>today-o.day<span);
 const previous=orders.filter(o=>today-o.day>=span&&today-o.day<span*2);
 const brands=new Map();
 for(const o of [...previous,...current])for(const l of o.lines){
   if(!brands.has(l.name))brands.set(l.name,{name:l.name,kg:0,rub:0,before:0,keys:new Set(),prior:new Set()});
   const b=brands.get(l.name);
   if(today-o.day>=span){b.before+=l.rub;if(o.key)b.prior.add(o.key)}
   else {b.kg+=l.kg;b.rub+=l.rub;if(o.key)b.keys.add(o.key)}
 }
 const step=span===30?5:span===90?15:span===180?30:31;
 const trend=[];
 for(let start=today-span+1;start<=today;start+=step){
   const end=Math.min(today,start+step-1);
   trend.push({start,end,before:metrics(previous.filter(o=>o.day>=start-span&&o.day<=end-span)),...metrics(current.filter(o=>o.day>=start&&o.day<=end))});
 }
 const switches=new Map(),old=new Map(),now=new Map();
 for(const [list,map] of [[previous,old],[current,now]])for(const o of list)if(o.key){
   if(!map.has(o.key))map.set(o.key,new Map());
   const totals=map.get(o.key);
   for(const l of o.lines)if(l.kg>0)totals.set(l.name,(totals.get(l.name)||0)+l.kg);
 }
 const top=map=>map&&[...map].sort((a,b)=>b[1]-a[1])[0]?.[0];
 for(const [key,totals] of now){
   const a=top(old.get(key)),b=top(totals);
   if(a&&b&&a!==b){
     const pair=a+' → '+b;
     switches.set(pair,1+(switches.get(pair)||0));
   }
 }
 return {trend,products:products(current,previous),changes:[...switches].sort((a,b)=>b[1]-a[1]).slice(0,10),current:metrics(current),previous:metrics(previous),
  brands:[...brands.values()].map(({keys,prior,...b})=>({...b,buyers:keys.size,prior:prior.size,kept:[...keys].filter(k=>prior.has(k)).length})).sort((a,b)=>b.rub-a.rub)};
}
function analyze(orders,today,possible=new Map()){
 const sorted=orders.filter(o=>o.day<=today).sort((a,b)=>a.day-b.day);
 // Pair copies one-to-one only when all line SKUs are known.
 const copies=new Map(),map=new Map();
 function signature(o){
   if(!o.key||!o.lines.length)return;
   const basket=new Map();
   for(const l of o.lines){
     if(!l.sku||!(l.qty>0))return;
     basket.set(l.sku,(basket.get(l.sku)||0)+Number(l.qty));
   }
   return JSON.stringify([o.key,o.day,Math.round(o.rub*100),[...basket].sort()]);
 }
 for(const o of sorted)if(o.src==='retail'){
   const k=signature(o);
   if(k)copies.set(k,(copies.get(k)||0)+1);
 }
 const active=sorted.filter(o=>{
   if(o.src!=='site')return true;
   const k=signature(o);
   if(!copies.get(k))return true;
   copies.set(k,copies.get(k)-1);
   return false;
 });
 const sources={all:{last:active.at(-1)?.day,windows:Object.fromEntries([30,90,180,365].map(span=>[span,stats(active,today,span)]))}};
 for(const o of active)if(o.key){
   if(!map.has(o.key))map.set(o.key,[]);
   map.get(o.key).push(o);
 }
 const clients=[];
 for(const [key,list] of map){
   list.sort((a,b)=>a.day-b.day);
   const days=[...new Set(list.map(o=>o.day))],last=days.at(-1),age=today-last;
   const gaps=days.slice(1).map((d,i)=>d-days[i]),cycle=gaps.length?Math.round(median(gaps)*10)/10:null;
   const risk=days.length>=3&&age>=90&&age>=2*cycle;
   const uncertain=(possible.get(key)??-Infinity)>today-90;
   const state=uncertain&&age>=90?'check':risk?'lost':days.length===1?'once':
     gaps.at(-1)>=90&&age<30?'back':age>=2*cycle?'risk':age>cycle?'late':cycle-age<=7?'due':'active';
   const unique=list;
   const recent=unique.filter(o=>last-o.day<90);
   const volume=metrics(recent),life=metrics(unique);
   const byBrand=new Map();
   for(const o of recent)for(const l of o.lines)byBrand.set(l.name,(byBrand.get(l.name)||0)+l.kg/3);
   const due=cycle?last+Math.ceil(cycle):null;
   clients.push({sales:unique.filter(o=>today-o.day<365).map(o=>[o.day,o.rub]),key,age,last,state,cycle,due,count:days.length,life:life.rub,avg:life.avg,
     rub:volume.rub/3,kg:volume.kg/3,brands:[...byBrand].sort((a,b)=>b[1]-a[1]),
     next:days.length>=3&&due>=today&&due<today+30&&!uncertain?
      {rub:sum(recent,o=>o.rub)/new Set(recent.map(o=>o.day)).size,kg:volume.kg/new Set(recent.map(o=>o.day)).size}:null});
 }
 return {version:4,history:insights.history(active),today,sources,clients:clients.sort((a,b)=>b.rub-a.rub)};
}
async function calculate(db,today){
 const rows=await source(db);
 const valid=rows.filter(r=>r.ok&&r.posted);
 if(new Set(valid.map(r=>r.currency)).size>1)throw Error('currency');
 const links=new Map((await db.query("SELECT phone,uid FROM verified_phones")).rows.map(x=>[x.phone,'u'+x.uid]));
 const contacts=new Map((await db.query("SELECT id,phone FROM archive_contacts")).rows.map(c=>[c.phone,links.get(c.phone)||'c'+c.id]));
 const lines=new Map((await db.query("SELECT id,data->'lines' AS lines FROM archive_orders WHERE posted")).rows.map(x=>[x.id,x.lines]));
 const catalog=new Map((await db.query("SELECT trim(sku) sku,min(brand) brand,min(pack) pack FROM products WHERE trim(sku)<>'' GROUP BY trim(sku) HAVING count(*)=1")).rows.map(p=>[p.sku,p]));
 catalog.refs=await loadWeights(db,[],false);
 const siteSkus=new Map((await db.query("SELECT id,sku FROM products")).rows.map(p=>[p.id,p.sku]));
 const orders=[],possible=new Map();
 function add(src,key,d,rub,closed,items){
   const amount=sum(items,l=>l.amount);
   const list=items.map(l=>({id:l.sku?.trim()?"sku:"+l.sku.trim():src+":"+(l.ref||l.product_id||l.title),title:l.title,sku:l.sku?.trim(),qty:l.qty,name:l.brand,rub:amount?l.amount*rub/amount:rub/items.length,kg:l.kg}));
   orders.push({src,key,day:num(d),rub,closed,lines:list,kg:sum(list,l=>l.kg),missing:items.filter(l=>l.food&&!l.kg).length});
 }
 for(const r of valid){
   if(!r.owner&&r.phones.length>1)for(const n of r.phones)possible.set(contacts.get(n),num(r.d));
   const items=lines.get(r.id).filter(l=>!l.cancelled&&+l.qty>0).map(l=>({...item(l,catalog),ref:l.ref,title:l.name||l.code,sku:l.sku,qty:l.qty,amount:Math.max(0,+l.amount||0)}));
   add('retail',contacts.get(r.owner),r.d,r.total,r.status==='Закрыт',items);
 }
 const site=await db.query(`SELECT o.user_id,u.desk_contact_id,o.items,o.total,o.status,(o.created_at AT TIME ZONE 'Europe/Moscow')::date::text AS d
 FROM orders o JOIN users u ON u.id=o.user_id WHERE o.status IN ('confirmed','shipped','delivered') AND NOT u.is_admin AND o.total>0`);
 for(const r of site.rows)add('site',r.desk_contact_id?'c'+r.desk_contact_id:'u'+r.user_id,r.d,r.total,r.status==='delivered',r.items.map(l=>{
   const info=item(l,catalog);
   return {...info,product_id:l.product_id,title:l.name,sku:siteSkus.get(l.product_id),qty:l.qty,brand:l.name.split(' — ')[0]||info.brand,amount:lineCents(l)/100};
 }));
 return analyze(orders,today,possible);
}
async function refresh(db,today,docs){
 await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
 try{
   if(docs)await archive.save(db,docs,true);
   const report=await calculate(db,today);
   await db.query(`INSERT INTO analytics_daily(day,summary) VALUES($1,$2)
     ON CONFLICT(day) DO UPDATE SET summary=excluded.summary,built=now()`,[iso(today),report]);
   await db.query("DELETE FROM analytics_daily WHERE day<$1",[iso(today-7)]);
   await db.query('COMMIT');
   return report;
 }catch(e){await db.query('ROLLBACK');throw e}
}
async function tick(pool){
 const db=await pool.connect();
 let locked=false;
 try{
   locked=(await db.query('SELECT pg_try_advisory_lock(915340) ok')).rows[0].ok;
   if(!locked)return;
   const now=Date.now(),today=day(now),target=iso(day(now-6*3600000));
   const get=async k=>(await db.query('SELECT value FROM settings WHERE key=$1',[k])).rows[0]?.value;
   const set=(k,v)=>db.query('INSERT INTO settings(key,value) VALUES($1,$2) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=now()',[k,v]);
   if(await get('analytics_success')===target){
     const old=(await db.query("SELECT summary->>'version' AS v FROM analytics_daily ORDER BY day DESC LIMIT 1")).rows[0];
     if(old?.v!=='4'){
       const report=await refresh(db,today);
       console.log('analytics-daily upgraded',report.clients.length);
     }
     return;
   }
   if(now-Number(await get('analytics_attempt')||0)<3600000)return;
   await set('analytics_attempt',String(now));
   if(!(await db.query('SELECT 1 FROM analytics_daily LIMIT 1')).rowCount)await refresh(db,today);
   try{
     await set('analytics_state','running');
     console.log('analytics-daily start',target);
     const docs=await archive.fetchOrders(()=>{});
     const old=Number((await db.query('SELECT count(*) FROM archive_orders WHERE posted')).rows[0].count);
     if(docs.filter(d=>d.posted).length<old*.9)throw Error('incomplete');
     const coverage=await archive.enrich(docs,()=>{});
     if(coverage.unknown)throw Error('catalog');
     const flat=docs.flatMap(d=>d.data.lines);
     const known=await loadWeights(db,[],false);
     if(flat.some(l=>!known[l.ref]))await loadWeights(db,flat,true);
     const report=await refresh(db,today,docs);
     await set('analytics_success',target);
     await set('analytics_state','ok');
     console.log('analytics-daily ready',target,docs.length,report.clients.length,report.clients.filter(c=>c.state==='lost').length);
   }catch(e){
     await set('analytics_state','failed');
     console.error('analytics-daily failed',/^(HTTP\d+|incomplete|catalog|verify|currency|identity|size|changed|date|format|invalid-page)$/.test(e.message)?e.message:e.code?.slice?.(0,5)||'source');
     // Keep the last consistent snapshot when 1C is unavailable.
   }
 }finally{
   if(locked)await db.query('SELECT pg_advisory_unlock(915340)').catch(()=>{});
   db.release();
 }
}
function start(pool){
 if(process.env.NODE_ENV==='test'||!process.env.RAILWAY_ENVIRONMENT_ID)return;
 const run=()=>tick(pool).catch(()=>console.error('analytics-daily unavailable'));
 run();setInterval(run,300000).unref();
}
module.exports={schema,actionResult,analyze,calculate,refresh,day,iso,start};
