const {read,condition}=require('./audit');
const {randomUUID}=require('node:crypto');
const {filled}=require('./products');
const one=a=>{if(a.length!==1)throw Error();return a[0]};
async function run(db){
 const {url,authorization}=require('./metadata').configuration(process.env);
 if(url.origin!=='https://1c.kotmatros.ru'||url.pathname!=='/distr/odata/standard.odata/$metadata')return;
 const O='Document_ЗаказКлиента',ext='KM-R135-04',variant='СоСклада';
 const find=id=>read(O,['Number','Posted','Статус','Партнер_Key','Контрагент_Key','Склад_Key','Соглашение_Key','Организация_Key','Валюта_Key','ЦенаВключаетНДС','Товары','СуммаДокумента'],"НомерПоДаннымКлиента eq '"+id+"'",2);
 const old=one(await find('KM-R135-01'));
 const refs=Object.fromEntries((await db.query("SELECT key,value FROM settings WHERE key LIKE 'ut_pilot_135_%'")).rows.map(x=>[x.key,x.value]));
 const partner=refs.ut_pilot_135_partner,party=refs.ut_pilot_135_party;
 if(!partner||!party||old.Number!=='00УТ-019167'||old.Партнер_Key!==partner||old.Контрагент_Key!==party)return;
 const l=one(old.Товары),whid=old.Склад_Key,a={...old,Ref_Key:old.Соглашение_Key};
 const sku=one(await read('Catalog_Номенклатура',['Ref_Key','Артикул','СтавкаНДС_Key'],condition([l.Номенклатура_Key],'Ref_Key'),2));
 if(sku.Артикул!=='230810'||l.Цена!==512||!filled(a.Ref_Key)||one(await read('Catalog_Склады',['Description'],condition([whid],'Ref_Key'),2)).Description.trim()!=='Варшавка')return;
 const now=new Date(Date.now()+10800000).toISOString().slice(0,19);
 if(!a.ЦенаВключаетНДС||!filled(a.Организация_Key)||!filled(a.Валюта_Key)||!filled(l.Упаковка_Key)||Math.abs(l.СуммаНДС/l.СуммаСНДС-22/122)>.001||l.СтавкаНДС_Key!==sku.СтавкаНДС_Key)throw Error('verify');
 const token=randomUUID(),rowid=randomUUID();
 const note='ТЕСТ НЕ ОТГРУЖАТЬ. Самовывоз Варшавка, оплата при получении. '+token;
 const lines=(qty,cancel=false)=>[{LineNumber:1,ВариантОбеспечения:variant,ДатаОтгрузки:now,Номенклатура_Key:sku.Ref_Key,Склад_Key:whid,Упаковка_Key:l.Упаковка_Key,КоличествоУпаковок:qty,Количество:qty,Цена:512,Сумма:512*qty,СуммаСНДС:512*qty,СтавкаНДС_Key:l.СтавкаНДС_Key,СуммаНДС:Math.round(512*qty*22/122*100)/100,Отменено:cancel}];
 const pay=n=>[{LineNumber:1,ВариантОплаты:'КредитСдвиг',ВариантОтсчета:'ОтДатыОтгрузки',ДатаОтгрузки:now,ДатаПлатежа:now,СуммаПлатежа:512*n,ПроцентПлатежа:100}];
 if((await find(ext)).length)return;
 if(!(await db.query("INSERT INTO settings(key,value) VALUES ('steps13504','once') ON CONFLICT DO NOTHING")).rowCount)return;
 async function post(set,body){
 const res=await fetch(new URL(O+'?$format=json',url),{method:'POST',redirect:'error',headers:{Authorization:authorization,Accept:'application/json','Content-Type':'application/json;charset=utf-8'},body:JSON.stringify(body),signal:AbortSignal.timeout(30000)});
 console.log('steps13504 http',res.status);
 if(!res.ok)throw Error();
 const creation=await res.text();
 await db.query("INSERT INTO settings(key,value) VALUES ('steps13504_creation',$1)",[JSON.stringify({body,creation})]);
 }
   await post(O,{Date:now,Posted:false,Статус:"КОбеспечению",ДатаОтгрузки:now,ЭтапыГрафикаОплаты:pay(1),НомерПоДаннымКлиента:ext,Партнер_Key:partner,Контрагент_Key:party,Соглашение_Key:a.Ref_Key,Организация_Key:a.Организация_Key,Валюта_Key:a.Валюта_Key,Склад_Key:whid,СуммаДокумента:512,ЦенаВключаетНДС:true,НалогообложениеНДС:'ПродажаОблагаетсяНДС',ХозяйственнаяОперация:'РеализацияКлиенту',ФормаОплаты:'Безналичная',СпособДоставки:'Самовывоз',ТребуетсяДоставка:false,Комментарий:note,Товары:lines(1)});
 const response=await fetch(new URL(O+"?$format=json&$top=2&$filter="+encodeURIComponent("НомерПоДаннымКлиента eq '"+ext+"'"),url),{redirect:'error',headers:{Authorization:authorization,Accept:'application/json'},signal:AbortSignal.timeout(25000)});
 if(!response.ok)throw Error();
 const raw=await response.text();
 const z=one(JSON.parse(raw.replace(/^\uFEFF/,'')).value),t=one(z.Товары);
 if(z.Posted!==false||z.Комментарий!==note||!z.DataVersion)throw Error();
 await db.query("INSERT INTO settings(key,value) VALUES ('steps13504_before',$1)",[raw]);
 const saved=one((await db.query("SELECT value FROM settings WHERE key='steps13504_before'")).rows);
 console.log('steps13504 snapshot',JSON.stringify({verified:saved.value===raw,fields:Object.keys(z).length,line:Object.keys(t).length,payment:Object.keys(z.ЭтапыГрафикаОплаты[0]||{}).length,tables:Object.keys(z).filter(k=>Array.isArray(z[k])).length,approved:z.Согласован,discounts:z.СкидкиРассчитаны,manager:filled(z.Менеджер_Key),dept:filled(z.Подразделение_Key)}));
 console.log('steps13504 result',JSON.stringify({number:z.Number,posted:z.Posted,status:z.Статус,total:z.СуммаДокумента,qty:t.КоличествоУпаковок,match:z.Партнер_Key===partner&&z.Контрагент_Key===party&&z.Склад_Key===whid&&t.Номенклатура_Key===sku.Ref_Key&&!t.Отменено}));
 if(saved.value!==raw||z.Партнер_Key!==partner||z.Контрагент_Key!==party||z.Склад_Key!==whid||t.Номенклатура_Key!==sku.Ref_Key||t.КоличествоУпаковок!==1||t.Отменено||z.СуммаДокумента!==512||!/^[a-f0-9-]{36}$/i.test(z.Ref_Key))throw Error();
 const key=z.Ref_Key;
 const stock=async step=>{

 const f=condition([sku.Ref_Key]);
 const rows=await read('AccumulationRegister_ТоварыКОтгрузке/Balance',['Склад_Key','ДокументОтгрузки','ВРезервеBalance','КОтгрузкеBalance'],f,2000);
 const b=await read('AccumulationRegister_ЗапасыИПотребности/Balance',['Склад','ВНаличииBalance','РезервироватьНаСкладеBalance','ЗаблокированоВНаличииBalance','Назначение_Key'],f,2000);
 if(rows.length>=2000||b.length>=2000)throw Error('limit');
 const w=rows.filter(x=>x.Склад_Key===whid);
 const s=b.filter(x=>String(x.Склад).includes(whid)&&!filled(x.Назначение_Key));
 const sum=(arr,k)=>arr.reduce((v,r)=>v+Number(r[k+'Balance']),0);
 const own=w.filter(x=>key&&String(x.ДокументОтгрузки).includes(key));
 const free=sum(s,'ВНаличии')-sum(s,'РезервироватьНаСкладе')-sum(s,'ЗаблокированоВНаличии');
 console.log('steps13504 stock',JSON.stringify({step,free,stock:sum(s,'ВНаличии'),hold:sum(s,'РезервироватьНаСкладе'),reserve:sum(w,'ВРезерве'),ship:sum(w,'КОтгрузке'),own:sum(own,'ВРезерве'),ownShip:sum(own,'КОтгрузке')}));

 return free;
 };
 if(!((await stock('before'))>=1))return;
 const full=async()=>{const r=await fetch(response.url,{redirect:'error',headers:{Authorization:authorization,Accept:'application/json'},signal:AbortSignal.timeout(20000)});if(!r.ok)throw Error();return r.text()};
 const parse=v=>one(JSON.parse(v.replace(/^\uFEFF/,'')).value);
 if(parse(await full()).DataVersion!==z.DataVersion)throw Error();
 const sample=parse(one((await db.query("SELECT value FROM settings WHERE key='manual19169_before'")).rows).value);
 const ref=one(sample.Товары);
 if(!sample.Posted||sample.Number!=='00УТ-019169'||ref.Номенклатура_Key!==sku.Ref_Key||ref.Цена!==512||ref.СуммаСНДС!==512||!sample.СкидкиРассчитаны)return;
 const link=ref.КлючСвязи;
 const guid=x=>/^[a-f0-9-]{36}$/i.test(x);
 console.log('steps13504 types',typeof link,guid(link),typeof ref.ИдентификаторСтроки,guid(ref.ИдентификаторСтроки));
 const fresh=x=>guid(x)?randomUUID():typeof x==='number'?1:/^\d+$/.test(x)?'1':null;
 const ids={КлючСвязи:fresh(link),ИдентификаторСтроки:fresh(ref.ИдентификаторСтроки)};
 if(Object.values(ids).includes(null))return;
 let cur=z;
 const save=async(name,data)=>db.query("INSERT INTO settings(key,value) VALUES ($1,$2)",['steps13504_'+name,JSON.stringify(data)]);
 const valid=x=>x.Ref_Key===key&&x.Комментарий===note&&!x.DeletionMark&&x.Партнер_Key===partner&&x.Контрагент_Key===party&&x.Склад_Key===whid&&x.СуммаДокумента===512&&x.Товары.length===1&&x.Товары[0].Номенклатура_Key===sku.Ref_Key&&x.Товары[0].Цена===512&&x.Товары[0].Количество===1&&x.Товары[0].КоличествоУпаковок===1&&!x.Товары[0].Отменено&&x.Товары[0].СуммаСНДС===512;
 for(const [stage,patch] of [['ids',{Товары:[{...lines(1)[0],...ids}]}],['approve',{Согласован:true,ДатаСогласования:now.slice(0,10)+'T00:00:00'}],['discount',{СкидкиРассчитаны:true}]]){
 for(const method of ['PATCH','POST']){
 if(!valid(cur)||cur.Posted!==false||!cur.DataVersion||parse(await full()).DataVersion!==cur.DataVersion)return;
 const r=await fetch(new URL(O+"(guid'"+key+"')"+(method==='POST'?'/Post()':'?$format=json'),url),{method,redirect:'error',headers:{Authorization:authorization,Accept:'application/json','Content-Type':'application/json;charset=utf-8'},body:method==='PATCH'?JSON.stringify(patch):undefined,signal:AbortSignal.timeout(30000)});
 const result=await r.text();
 const next=parse(await full());
 await save(stage+method,{result,status:r.status,next});
 const row=one(next.Товары);
 const matched=Object.keys(ids).every(k=>row[k]===ids[k]);
 console.log('steps13504 step',JSON.stringify({stage,method,http:r.status,matched,approved:next.Согласован,date:next.ДатаСогласования,discount:next.СкидкиРассчитаны,posted:next.Posted,status:next.Статус,total:next.СуммаДокумента,valid:valid(next),changed:Object.keys(next).filter(k=>JSON.stringify(next[k])!==JSON.stringify(cur[k]))}));
 if(next.Posted||method==='POST')await stock(stage);
 if(next.Posted||!matched||!valid(next))return;
 if(method==='PATCH'&&(!r.ok||stage!=='ids'&&!next.Согласован||stage==='discount'&&!next.СкидкиРассчитаны))return;
 if(method==='POST'&&(r.status!==500||!/не удалось провести/i.test(result)||next.DataVersion!==cur.DataVersion))return;
 cur=next;
 }
 }
}
module.exports={run};
