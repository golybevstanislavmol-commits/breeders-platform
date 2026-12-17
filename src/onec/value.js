const {summarize,source}=require('./frequency');
const {html}=require('../html');
const round=x=>Math.round(x*10)/10;
const fmt=x=>round(x).toLocaleString('ru-RU');
function weight(name){
 const matches=[...String(name).toLowerCase().matchAll(/(?:(\d+)\s*[xх×*]\s*)?(\d+(?:[.,]\d+)?)\s*(кг|kg|грамм(?:ов|а)?|гр|г|g)(?![a-zа-яё])/gu)];
 if(matches.length!==1)return 0;
 const [,units,v,u]=matches[0];
 const kg=(units||1)*Number(v.replace(',','.'))/(/кг|kg/.test(u)?1:1000);
 return kg>0&&kg<=40?kg:0;
}
async function loadWeights(pool,lines,refresh){
 const key='archive_value_catalog_v2';
 if(!refresh)return JSON.parse((await pool.query('SELECT value FROM settings WHERE key=$1',[key])).rows[0]?.value||'{}');
 const {dictionary}=require('./archive'),meta=await require('./probe').check();
 const read=(name,refs,fields=['Description'])=>dictionary(name,refs,fields,()=>{});
 const products=await read('Catalog_Номенклатура',lines.map(l=>l.ref),['Марка_Key','ВесЧислитель','ВесЗнаменатель','ВесЕдиницаИзмерения_Key','НаименованиеПолное']);
 const items=[...products.values()];
 const brands=new Map(),units=new Map();
 for(const {name} of meta.objects||[]){
   const mark=/^Catalog_(?:Марки|ТорговыеМарки|Бренды)(?:Номенклатуры|Товаров)?$/.test(name);
   if(!mark&&!/^Catalog_(УпаковкиЕдиницыИзмерения|ЕдиницыИзмерения|КлассификаторЕдиницИзмерения)$/.test(name))continue;
   const lookup=await read(name,items.map(p=>mark?p.Марка_Key:p.ВесЕдиницаИзмерения_Key)).catch(()=>new Map());
   for(const [id,p] of lookup)(mark?brands:units).set(id,p.Description);
 }
 const entries={};
 for(const p of items){
   const u=units.get(p.ВесЕдиницаИзмерения_Key)||'';
   const factor=/^кг$|килограмм/i.test(u)?1:/^г$|^грамм/i.test(u)?.001:0;
   entries[p.Ref_Key]={brand:brands.get(p.Марка_Key),kg:p.ВесЗнаменатель?factor*p.ВесЧислитель/p.ВесЗнаменатель:0,title:p.НаименованиеПолное};
 }
 console.log('archive-value-v3 catalog',JSON.stringify({products:items.length,brands:brands.size,units:[...units.values()],weights:Object.values(entries).filter(v=>v.kg).length}));
 await pool.query('INSERT INTO settings(key,value) VALUES($1,$2) ON CONFLICT(key) DO UPDATE SET value=excluded.value',[key,JSON.stringify(entries)]);
 return entries;
}
function item(l,catalog){
 const title=(l.name||'').replace(/^архив[ ._-]*/i,''),p=catalog.get(String(l.sku).trim()),ref=catalog.refs?.[l.ref];
 const known=['KLATZ','ALLEVA','MONGE','BLITZ','FINT','ДИЛЛИ','ТИКСФЛИ','ТЕЛАЗОЛ','МУЛЬТИФЕЛ','БАРС','ФИПРИСТ','СИМПАРИКА','СЕЛАФОРТ','МИЛПРАЗОН','КИЛТИКС','БИНАКАР','INSPECTOR','АДВОКАТ','AMSTREL','DOCTRINE','ROLF CLUB','FRESH COMFORT','ZILLII'];
 const brand=(title.match(/BOWL WOW|DUO NUTRITION/i)?.[0]||known.find(b=>title.toUpperCase().startsWith(b+' ')||title.toUpperCase().startsWith(b+'!'))||ref?.brand||p?.brand||'Прочее').toUpperCase().replace(/!$/,'');
 const food=!/наполнител|шампун|капли|таблет|суспенз|ошейник|пакет-майка|вакцин|глист|клещ|блох|доз[аы]|игрушк|буклет|листовк|каталог|стикер/i.test(title)&&
   (/корм|консерв|пауч|лакомств|паштет|сухой|влажный|croquettes/i.test(title)||['KLATZ','ALLEVA','BLITZ','FINT','ДИЛЛИ','ZILLII'].includes(brand));
 const kg=food?(weight(title)||weight(ref?.title)||weight(p?.pack)||(ref?.kg>0&&ref.kg<=40?ref.kg:0)):0;
 return {brand,kg:kg*Number(l.qty),food};
}
function calculate(rows,selected,lines,catalog){
 const brands=new Map(),clients=[],other=new Map();
 let closedHalf=0,closedHalfKg=0,food=0,foodClosed=0,unweighed=0,foodLines=0,total=0,closed=0,half=0,kg=0,kgClosed=0,halfKg=0,orders=0,closedOrders=0,lines90=0,weighted=0,noKg=0,mismatch=0,short=0,all=0;
 const byOwner=new Map();
 for(const r of rows){
   if(!r.ok||!r.posted||!selected.has(r.owner))continue;
   if(!byOwner.has(r.owner))byOwner.set(r.owner,[]);
   byOwner.get(r.owner).push(r);
 }
 for(const [n,p] of selected){
   const list=byOwner.get(n),last=list.at(-1),person={id:last.contact,date:last.d,age:p.age,cycle:p.cycle,count:p.count,rub:0,kg:0,brands:new Set()};
   if(p.first-p.age<89)short++;
   for(const r of list){
     all+=r.total;
     const lag=p.a.at(-1)-Date.parse(r.d)/86400000;
     if(lag>=180)continue;
     half+=r.total;
     const done=r.status==='Закрыт';
     const items=lines.get(r.id).filter(l=>!l.cancelled&&+l.qty>0);
     const sum=items.reduce((s,l)=>s+Math.max(0,+l.amount||0),0);
     if(done)closedHalf+=r.total;
     if(lag<90){
       orders++;total+=r.total;person.rub+=r.total;
       if(done){closed+=r.total;closedOrders++}
       if(Math.abs(sum-r.total)>.01)mismatch++;
     }
     for(const l of items){
       const it=item(l,catalog);
       halfKg+=it.kg;if(done)closedHalfKg+=it.kg;
       if(lag>=90)continue;
       const amount=sum?r.total*Math.max(0,+l.amount||0)/sum:r.total/items.length;
       if(it.food){food+=amount;foodLines++;if(done)foodClosed+=amount;if(!it.kg)unweighed+=amount}
       lines90++;kg+=it.kg;person.kg+=it.kg;
       if(done)kgClosed+=it.kg;
       if(it.kg)weighted++;else noKg+=amount;
       if((it.brand==='ПРОЧЕЕ'||(it.food&&!it.kg))){
         const k=(l.name||'').match(/^.{1,66}/)?.[0]?.toUpperCase()||'?';
         other.set(k,(other.get(k)||0)+amount);
       }
       person.brands.add(it.brand);
       if(!brands.has(it.brand))brands.set(it.brand,{name:it.brand,people:new Set(),rub:0,kg:0,closed:0,kgClosed:0});
       const b=brands.get(it.brand);
       b.people.add(n);b.rub+=amount;b.kg+=it.kg;
       if(done){b.closed+=amount;b.kgClosed+=it.kg}
     }
   }
   clients.push(person);
 }
 clients.sort((a,b)=>b.rub-a.rub);
 const monthly=brands.size?[...brands.values()].sort((a,b)=>b.rub-a.rub).map(b=>[b.name,b.people.size,...[b.rub,b.kg,b.closed,b.kgClosed].map(x=>round(x/3))]):[];
 return {clients,monthly,other:[...other].sort((a,b)=>b[1]-a[1]).slice(0,12).map(([k,v])=>[k,round(v/3)]),
  stats:{closedHalf:round(closedHalf),closedHalfKg:round(closedHalfKg),food:round(food),foodClosed:round(foodClosed),unweighed:round(unweighed),foodLines,asOf:rows.at(-1).d,people:clients.length,orders,closedOrders,total:round(total),closed:round(closed),kg:round(kg),kgClosed:round(kgClosed),half:round(half),halfKg:round(halfKg),all:round(all),lines90,weighted,noKg:round(noKg),mismatch,short,top10:round(clients.slice(0,10).reduce((s,c)=>s+c.rub,0)/3)}};
}
async function report(pool,refresh=false){
 const rows=await source(pool),selected=new Map();
 if(!rows.length)return null;
 summarize(rows,selected);
 const ids=rows.filter(r=>r.ok&&r.posted&&selected.has(r.owner));
 if(new Set(ids.map(r=>r.currency)).size>1)throw Error('currencies');
 const lines=new Map((await pool.query("SELECT id,data->'lines' AS items FROM archive_orders WHERE id=ANY($1::int[])",[ids.map(r=>r.id)])).rows.map(r=>[r.id,r.items]));
 const catalog=new Map((await pool.query("SELECT trim(sku) sku,min(brand) brand,min(pack) pack FROM products WHERE trim(sku)<>'' GROUP BY trim(sku) HAVING count(*)=1")).rows.map(p=>[p.sku,p]));
 catalog.refs=await loadWeights(pool,[...lines.values()].flat(),refresh).catch(()=>({}));
 return calculate(rows,selected,lines,catalog);
}
async function run(pool){
 if(!process.env.RAILWAY_ENVIRONMENT_ID)return;
 const key='archive_value_v3';
 if((await pool.query('SELECT 1 FROM settings WHERE key=$1',[key])).rowCount)return;
 const result=await report(pool,!(await pool.query("SELECT 1 FROM settings WHERE key='archive_value_catalog_v2'")).rowCount);
 if(!result)return;
 for(const k of ['stats','monthly'])console.log('archive-value-v3',k,JSON.stringify(result[k]));
 await pool.query("INSERT INTO settings(key,value) VALUES ($1,'done') ON CONFLICT DO NOTHING",[key]);
}
async function view(pool){
 const r=await report(pool);
 if(!r)return html`Нет данных`;
 const s=r.stats;
 return html`<a href="/admin/breeders">← Заводчики</a><h1>Клиенты с долгим перерывом</h1>
 <section class="panel"><b>Срез архива на ${s.asOf} · ${s.people} контактов</b>
 <p>За 30 дней раньше заказывали на <strong>${fmt(s.total/3)} ₽</strong> · ≈ ${fmt(s.kg/3)} кг</p>
 <p>Корма и лакомства · ${fmt(s.food/3)} ₽ за 30 дней. Вес указан только по этой категории.</p><p>Все закрытые заказы за 30 дней на ${fmt(s.closed/3)} ₽ · ≈ ${fmt(s.kgClosed/3)} кг</p>
 <p>По полугодовой истории · ${fmt(s.half/6)} ₽ и ≈ ${fmt(s.halfKg/6)} кг за 30 дней.</p>
 <details><summary>Как считаем</summary><p>Минимум три дня покупок, перерыв от 90 дней и двух обычных интервалов. Исключены контакты с недавними неоднозначными заказами. Дата отсчёта — последний заказ в архиве.</p>
 <p>Суммы проведённых заказов за последние 90 дней каждого клиента по дату его последнего заказа делим на три. Это оценка прежнего оборота. У ${s.short} контактов история короче окна. Вес кормов и лакомств определён для ${s.weighted} из ${s.foodLines} пищевых строк. Бренд по названию или артикулу. Сумма распределена по долям строк.</p></details></section>
 <section class="panel"><h2>Бренды и линейки за 30 дней</h2>${r.monthly.map(([name,count,sum,kg,closed])=>html`<div class="ar-entry"><b>${name} · ${count} конт.</b><div>${fmt(sum)} ₽ ${kg?html`· ≈ ${fmt(kg)} кг`:""}<br><small>Закрыто · ${fmt(closed)} ₽</small></div></div>`)}</section>
 <section class="panel"><h2>Контакты по прежнему обороту</h2>${r.clients.map(c=>html`<div class="ar-entry"><a href="/admin/breeders/contact/${c.id}">Контакт № ${c.id}</a> · ${fmt(c.rub/3)} ₽ / 30 дней · ≈ ${fmt(c.kg/3)} кг
 <div>${[...c.brands].join(', ')}</div><small>Покупок по дням · ${c.count}. Интервал · ${c.cycle} дн. Перерыв · ${c.age} дн.</small></div>`)}</section>`;
}
module.exports={item,loadWeights,run,view,weight,calculate};
