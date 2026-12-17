const {read,condition}=require('./audit');
const {randomUUID}=require('node:crypto');
const {filled}=require('./products');
const one=a=>{if(a.length!==1)throw Error();return a[0]};
async function run(db){
 const {url,authorization}=require('./metadata').configuration(process.env);
 if(url.origin!=='https://1c.kotmatros.ru'||url.pathname!=='/distr/odata/standard.odata/$metadata')return;
 const O='Document_ЗаказКлиента',ext='KM-R135-03',variant='СоСклада';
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
 if(!(await db.query("INSERT INTO settings(key,value) VALUES ('draft13503','once') ON CONFLICT DO NOTHING")).rowCount)return;
 async function post(set,body){
 const res=await fetch(new URL(O+'?$format=json',url),{method:'POST',redirect:'error',headers:{Authorization:authorization,Accept:'application/json','Content-Type':'application/json;charset=utf-8'},body:JSON.stringify(body),signal:AbortSignal.timeout(30000)});
 console.log('draft13503 http',res.status);
 if(!res.ok)throw Error();
 const creation=await res.text();
 await db.query("INSERT INTO settings(key,value) VALUES ('draft13503_creation',$1)",[JSON.stringify({body,creation})]);
 }
   await post(O,{Date:now,Posted:false,Статус:"КОбеспечению",ДатаОтгрузки:now,ЭтапыГрафикаОплаты:pay(1),НомерПоДаннымКлиента:ext,Партнер_Key:partner,Контрагент_Key:party,Соглашение_Key:a.Ref_Key,Организация_Key:a.Организация_Key,Валюта_Key:a.Валюта_Key,Склад_Key:whid,СуммаДокумента:512,ЦенаВключаетНДС:true,НалогообложениеНДС:'ПродажаОблагаетсяНДС',ХозяйственнаяОперация:'РеализацияКлиенту',ФормаОплаты:'Безналичная',СпособДоставки:'Самовывоз',ТребуетсяДоставка:false,Комментарий:note,Товары:lines(1)});
 const response=await fetch(new URL(O+"?$format=json&$top=2&$filter="+encodeURIComponent("НомерПоДаннымКлиента eq '"+ext+"'"),url),{redirect:'error',headers:{Authorization:authorization,Accept:'application/json'},signal:AbortSignal.timeout(25000)});
 if(!response.ok)throw Error();
 const raw=await response.text();
 const z=one(JSON.parse(raw.replace(/^\uFEFF/,'')).value),t=one(z.Товары);
 if(z.Posted!==false||z.Комментарий!==note||!z.DataVersion)throw Error();
 await db.query("INSERT INTO settings(key,value) VALUES ('draft13503_before',$1)",[raw]);
 const saved=one((await db.query("SELECT value FROM settings WHERE key='draft13503_before'")).rows);
 console.log('draft13503 snapshot',JSON.stringify({verified:saved.value===raw,fields:Object.keys(z).length,line:Object.keys(t).length,payment:Object.keys(z.ЭтапыГрафикаОплаты[0]||{}).length,tables:Object.keys(z).filter(k=>Array.isArray(z[k])).length,approved:z.Согласован,discounts:z.СкидкиРассчитаны,manager:filled(z.Менеджер_Key),dept:filled(z.Подразделение_Key)}));
 console.log('draft13503 result',JSON.stringify({number:z.Number,posted:z.Posted,status:z.Статус,total:z.СуммаДокумента,qty:t.КоличествоУпаковок,match:z.Партнер_Key===partner&&z.Контрагент_Key===party&&z.Склад_Key===whid&&t.Номенклатура_Key===sku.Ref_Key&&!t.Отменено}));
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
 console.log('draft13503 stock',JSON.stringify({step,free,stock:sum(s,'ВНаличии'),hold:sum(s,'РезервироватьНаСкладе'),reserve:sum(w,'ВРезерве'),ship:sum(w,'КОтгрузке'),own:sum(own,'ВРезерве'),ownShip:sum(own,'КОтгрузке')}));

 return free;
 };
 if(!((await stock('before'))>=1))return;
 const full=async()=>{const r=await fetch(response.url,{redirect:'error',headers:{Authorization:authorization,Accept:'application/json'},signal:AbortSignal.timeout(20000)});if(!r.ok)throw Error();return r.text()};
 const parse=v=>one(JSON.parse(v.replace(/^\uFEFF/,'')).value);
 if(parse(await full()).DataVersion!==z.DataVersion)throw Error();
 try{
 const result=await fetch(new URL(O+"(guid'"+key+"')/Post?PostingModeOperational=true",url),{method:'POST',redirect:'error',headers:{Authorization:authorization,Accept:'application/json','Content-Type':'application/json;charset=utf-8'},signal:AbortSignal.timeout(30000)});
 console.log('draft13503 post',result.status);
 await db.query("INSERT INTO settings(key,value) VALUES ('draft13503_post',$1)",[JSON.stringify({status:result.status,result:await result.text()})]);
 }finally{
 const after=await full(),a2=parse(after);
 const check=await db.query("INSERT INTO settings(key,value) VALUES ('draft13503_after',$1) RETURNING value",[after]);
 const diff=(x,y)=>Object.keys({...x,...y}).filter(k=>JSON.stringify(x[k])!==JSON.stringify(y[k]));
 console.log('draft13503 after',JSON.stringify({verified:check.rows[0].value===after&&a2.Ref_Key===key,posted:a2.Posted,status:a2.Статус,changed:diff(z,a2),line:diff(t,a2.Товары[0]),pay:diff(z.ЭтапыГрафикаОплаты[0],a2.ЭтапыГрафикаОплаты[0])}));
 await stock('after');
 }
}
module.exports={run};
