const {read,condition}=require('./audit');
const {filled}=require('./products');
const log=(k,v)=>console.log('cart19171',k,JSON.stringify(v));
const one=a=>{if(a.length!==1)throw Error();return a[0]};
async function run(db){
 const find=async()=>one(await read('Document_ЗаказКлиента',['Ref_Key','Number','Posted','Статус','Склад_Key','Товары','СуммаДокумента','ЭтапыГрафикаОплаты','Партнер_Key','Контрагент_Key','DataVersion','DeletionMark','ЦенаВключаетНДС'],"НомерПоДаннымКлиента eq 'KM-R135-05'",2));
 const r=await find();
 if(r.Number!=='00УТ-019171')throw Error();
 const sku=one(await read('Catalog_Номенклатура',['Ref_Key'],"Артикул eq '230810' and DeletionMark eq false and IsFolder eq false",2));
 const whid=one(await read('Catalog_Склады',['Ref_Key'],"Description eq 'Варшавка' and DeletionMark eq false",2)).Ref_Key;
 const key=r.Ref_Key;
 log('order',{posted:r.Posted,status:r.Статус,amount:r.СуммаДокумента,store:r.Склад_Key===whid,lines:r.Товары.filter(x=>x.Номенклатура_Key===sku.Ref_Key).map(x=>[x.Количество,x.КоличествоУпаковок,x.Отменено,x.ВариантОбеспечения,x.Склад_Key===whid])});
 async function snapshot(sku){
 const f=condition([sku.Ref_Key]);
 const rows=await read('AccumulationRegister_ТоварыКОтгрузке/Balance',['Склад_Key','ДокументОтгрузки','ВРезервеBalance','КОтгрузкеBalance'],f,2000);
 const b=await read('AccumulationRegister_ЗапасыИПотребности/Balance',['Склад','ВНаличииBalance','РезервироватьНаСкладеBalance','ЗаблокированоВНаличииBalance','Назначение_Key'],f,2000);
 if(rows.length>=2000||b.length>=2000)throw Error('limit');
 const w=rows.filter(x=>x.Склад_Key===whid);
 const s=b.filter(x=>String(x.Склад).includes(whid)&&!filled(x.Назначение_Key));
 const sum=(arr,k)=>arr.reduce((v,r)=>v+Number(r[k+'Balance']),0);
 const own=w.filter(x=>key&&String(x.ДокументОтгрузки).includes(key));
 const stock=sum(s,'ВНаличии'),hold=sum(s,'РезервироватьНаСкладе');
 return {sku:sku.Артикул,stock,hold,free:stock-hold-sum(s,'ЗаблокированоВНаличии'),reserve:sum(w,'ВРезерве'),own:sum(own,'ВРезерве'),ship:sum(own,'КОтгрузке')};
 }
 const {url,authorization}=require('./metadata').configuration(process.env);
 const assert=require('node:assert/strict'),uuid=require('node:crypto').randomUUID;
 const prev=one(JSON.parse(one((await db.query("SELECT value FROM settings WHERE key='pilot13505_after'")).rows).value.replace(/^\uFEFF/,'')).value);
 assert(url.origin==='https://1c.kotmatros.ru'&&url.pathname==='/distr/odata/standard.odata/$metadata'&&prev.Ref_Key===key&&prev.DataVersion===r.DataVersion&&prev.Комментарий.startsWith('ТЕСТ НЕ ОТГРУЖАТЬ'));
 const l=one(r.Товары),pay=one(r.ЭтапыГрафикаОплаты);
 assert(r.Posted&&!r.DeletionMark&&r.Статус==='КОбеспечению'&&r.Склад_Key===whid&&l.Склад_Key===whid&&l.Номенклатура_Key===sku.Ref_Key&&l.Количество===1&&l.Цена===512&&r.СуммаДокумента===512&&pay.СуммаПлатежа===512&&r.ЦенаВключаетНДС&&!l.Отменено);
 sku.Артикул='230810';sku.price=512;
 const items=[sku],start=[await snapshot(sku)];
 assert(start[0].own===1&&start[0].ship===0&&start[0].free>=2);
 const choices=(await db.query("SELECT trim(sku) sku,min(price) price FROM products WHERE active AND upper(brand) LIKE '%KLATZ%' AND trim(sku)<>'230810' GROUP BY trim(sku) HAVING count(*)=1 ORDER BY abs(min(price)-512) LIMIT 30")).rows;
 for(const c of choices){
 if(items.length===3)break;
 if(!/^\d+$/.test(c.sku)||!(+c.price>0&&+c.price<=1500))continue;
 const hits=await read('Catalog_Номенклатура',['Ref_Key','Артикул','Description','СтавкаНДС_Key','ЕдиницаИзмерения_Key'],"Артикул eq '"+c.sku+"' and DeletionMark eq false and IsFolder eq false",2);
 if(hits.length!==1)continue;
 const x=hits[0];
 if(x.СтавкаНДС_Key!==l.СтавкаНДС_Key||!filled(x.ЕдиницаИзмерения_Key)||!/klatz/i.test(x.Description))continue;
 const balance=await snapshot(x);
 if(balance.free>=5&&!balance.own&&!balance.ship){items.push({...x,price:+c.price});start.push(balance)}
 }
 log('selected',items.map(x=>[x.Артикул,x.price,x.Description]));log('initial',start);
 if(items.length<2)return log('choices',choices.length);
 const clean=x=>Object.fromEntries(Object.entries(x).filter(([k])=>k!=='Ref_Key'&&!k.includes('@')&&!k.includes('odata.')));
 const ids=items.map(()=>uuid());
 let current=r;
 const send=async body=>{
 assert(current.DataVersion&&current.DataVersion===(await find()).DataVersion);
 const target=new URL("Document_ЗаказКлиента(guid'"+key+"')"+(body?'?$format=json':'/Post()'),url);
 const res=await fetch(target,{method:body?'PATCH':'POST',redirect:'error',headers:{Authorization:authorization,Accept:'application/json','Content-Type':'application/json;charset=utf-8'},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(30000)});
 const resp=await res.text();
 if(!res.ok){log('error',[body?'patch':'post',res.status,/не удалось провести/i.test(resp)]);throw Error()}
 current=await find();
 assert(current.Ref_Key===key&&current.Склад_Key===whid&&current.Партнер_Key===prev.Партнер_Key&&current.Контрагент_Key===prev.Контрагент_Key&&!current.DeletionMark);
 };
 const stage=async(name,qty,close=false,repeat=false)=>{
 const rows=qty.map((q,i)=>{
 const x=items[i],a=q*x.price;
 const t=current.Товары.find(v=>v.Номенклатура_Key===x.Ref_Key);
 const base=t?clean(t):{LineNumber:i+1,КлючСвязи:String(i+1),ИдентификаторСтроки:ids[i],ВариантОбеспечения:'СоСклада',ДатаОтгрузки:l.ДатаОтгрузки,Номенклатура_Key:x.Ref_Key,Склад_Key:whid,Упаковка_Key:x.ЕдиницаИзмерения_Key,Цена:x.price,СтавкаНДС_Key:l.СтавкаНДС_Key};
 return {...base,Количество:q,КоличествоУпаковок:q,Сумма:a,СуммаСНДС:a,СуммаНДС:Math.round(a*2200/122)/100,Отменено:close};
 });
 const total=close?0:rows.reduce((s,t)=>s+t.Сумма,0);
 const body={Статус:close?'Закрыт':'КОбеспечению',СкидкиРассчитаны:true,СуммаДокумента:total,Товары:rows,ЭтапыГрафикаОплаты:close?[]:[{...clean(pay),СуммаПлатежа:total}]};
 const valid=()=>current.Статус===body.Статус&&current.СуммаДокумента===total&&current.Товары.length===rows.length&&current.Товары.every((t,i)=>t.Номенклатура_Key===items[i].Ref_Key&&t.Количество===qty[i]&&t.КоличествоУпаковок===qty[i]&&t.Цена===items[i].price&&t.Склад_Key===whid&&t.Отменено===close)&&(!close?one(current.ЭтапыГрафикаОплаты).СуммаПлатежа===total:!current.ЭтапыГрафикаОплаты.length);
 if(!repeat)await send(body);
 assert(valid());
 if(!close||current.Posted)await send();
 const balances=await Promise.all(items.map(snapshot));
 log(name,{total,posted:current.Posted,status:current.Статус,valid:valid(),qty,vat:current.Товары.map(x=>x.СуммаНДС),balances});
 assert(valid()&&current.Posted&&balances.every((b,i)=>b.own===(close?0:qty[i]||0)&&b.ship===0));
 };
 if(!(await db.query("INSERT INTO settings(key,value) VALUES ('cart19171','once') ON CONFLICT DO NOTHING")).rowCount)return;
 const all=items.map((_,i)=>i?1:2);
 await stage('two',[2]);
 await stage('mixed',all);
 await stage('repeat',all,false,true);
 await stage('increase',all.map((q,i)=>i===1?2:q));
 await stage('decrease',all);
 await stage('cancel',all,true);
 log('verify',await Promise.all(items.map(snapshot)));
}
module.exports={run};
