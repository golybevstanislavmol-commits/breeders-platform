const {read,condition}=require('./audit');
const {filled}=require('./products');
const log=(k,v)=>console.log('cancel19167',k,JSON.stringify(v));
const one=a=>{if(a.length!==1)throw Error();return a[0]};
async function run(db){
 const find=async()=>one(await read('Document_ЗаказКлиента',['Ref_Key','Number','Posted','Статус','Склад_Key','Товары','СуммаДокумента','ЭтапыГрафикаОплаты','Партнер_Key','Контрагент_Key','DataVersion','DeletionMark','ЦенаВключаетНДС'],"НомерПоДаннымКлиента eq 'KM-R135-01'",2));
 const r=await find();
 if(r.Number!=='00УТ-019167')throw Error();
 const sku=one(await read('Catalog_Номенклатура',['Ref_Key'],"Артикул eq '230810' and DeletionMark eq false and IsFolder eq false",2));
 const whid=one(await read('Catalog_Склады',['Ref_Key'],"Description eq 'Варшавка' and DeletionMark eq false",2)).Ref_Key;
 const key=r.Ref_Key;
 log('order',{posted:r.Posted,status:r.Статус,amount:r.СуммаДокумента,store:r.Склад_Key===whid,lines:r.Товары.filter(x=>x.Номенклатура_Key===sku.Ref_Key).map(x=>[x.Количество,x.КоличествоУпаковок,x.Отменено,x.ВариантОбеспечения,x.Склад_Key===whid])});
 async function snapshot(step){
 const f=condition([sku.Ref_Key]);
 const rows=await read('AccumulationRegister_ТоварыКОтгрузке/Balance',['Склад_Key','ДокументОтгрузки','ВРезервеBalance','КОтгрузкеBalance'],f,2000);
 const b=await read('AccumulationRegister_ЗапасыИПотребности/Balance',['Склад','ВНаличииBalance','РезервироватьНаСкладеBalance','ЗаблокированоВНаличииBalance','Назначение_Key'],f,2000);
 if(rows.length>=2000||b.length>=2000)throw Error('limit');
 const w=rows.filter(x=>x.Склад_Key===whid);
 const s=b.filter(x=>String(x.Склад).includes(whid)&&!filled(x.Назначение_Key));
 const sum=(arr,k)=>arr.reduce((v,r)=>v+Number(r[k+'Balance']),0);
 const own=w.filter(x=>key&&String(x.ДокументОтгрузки).includes(key));
 const free=sum(s,'ВНаличии')-sum(s,'РезервироватьНаСкладе')-sum(s,'ЗаблокированоВНаличии');
 log('rs14',{step,free,stock:sum(s,'ВНаличии'),hold:sum(s,'РезервироватьНаСкладе'),reserve:sum(w,'ВРезерве'),ship:sum(w,'КОтгрузке'),own:sum(own,'ВРезерве'),ownShip:sum(own,'КОтгрузке')});
 return sum(own,'ВРезерве')===2&&sum(own,'КОтгрузке')===0;
 }

 const {url,authorization}=require('./metadata').configuration(process.env);
 if(url.origin!=='https://1c.kotmatros.ru'||url.pathname!=='/distr/odata/standard.odata/$metadata'||!/^[a-f0-9-]{36}$/i.test(key))throw Error();
 const refs=Object.fromEntries((await db.query("SELECT key,value FROM settings WHERE key LIKE 'ut_pilot_135_%'")).rows.map(x=>[x.key,x.value]));
 const l=one(r.Товары),p=r.ЭтапыГрафикаОплаты;
 const valid=(x,n)=>x.Ref_Key===key&&x.Партнер_Key===refs.ut_pilot_135_partner&&x.Контрагент_Key===refs.ut_pilot_135_party&&x.Склад_Key===whid&&x.Статус==='КОбеспечению'&&!x.DeletionMark&&x.СуммаДокумента===512*n&&x.Товары.length===1&&x.Товары.every(t=>t.Номенклатура_Key===sku.Ref_Key&&t.Склад_Key===whid&&t.Количество===n&&t.КоличествоУпаковок===n&&t.Цена===512&&!t.Отменено&&t.ВариантОбеспечения==='СоСклада');
 log('terms',{pay:p.map(x=>x.СуммаПлатежа),vat:l.СуммаНДС,gross:l.СуммаСНДС,net:l.Сумма,inc:r.ЦенаВключаетНДС});
 if(!await snapshot('before')||!valid(r,2)||!r.Posted||!r.DataVersion||!r.ЦенаВключаетНДС||l.Сумма!==1024||l.СуммаСНДС!==1024||Math.abs(l.СуммаНДС-184.66)>.01||p.length!==1||p[0].СуммаПлатежа!==1024)return log('guard',false);
 const clean=x=>Object.fromEntries(Object.entries(x).filter(([k])=>k!=='Ref_Key'&&!k.includes('@')&&!k.includes('odata.')));
 const body={Статус:'Закрыт',СуммаДокумента:0,Товары:[{...clean(l),Отменено:true}],ЭтапыГрафикаОплаты:[]};
 const closed=x=>x.Ref_Key===key&&x.Статус==='Закрыт'&&x.СуммаДокумента===0&&x.Товары.length===1&&x.Товары[0].Отменено===true&&x.Товары[0].Номенклатура_Key===sku.Ref_Key;
 const send=async mode=>{
 const target=new URL("Document_ЗаказКлиента(guid'"+key+"')"+(mode==='POST'?'/Post?PostingModeOperational=true':'?$format=json'),url);
 const response=await fetch(target,{method:mode,redirect:'error',headers:{Authorization:authorization,Accept:'application/json','Content-Type':'application/json;charset=utf-8'},body:mode==='PATCH'?JSON.stringify(body):undefined,signal:AbortSignal.timeout(30000)});
 log(mode,response.status);
 await response.body?.cancel();
 };
 if(!(await db.query("INSERT INTO settings(key,value) VALUES ('cancel19167v1','once') ON CONFLICT DO NOTHING")).rowCount)return;
 if((await find()).DataVersion!==r.DataVersion)return log('changed',true);
 try{
 await send('PATCH');
 const x=await find();
 if(closed(x)&&x.Posted)await send('POST');
 }finally{
 const z=await find();
 log('final',{closed:closed(z),status:z.Статус,cancel:z.Товары[0]?.Отменено,posted:z.Posted,qty:z.Товары[0]?.Количество,total:z.СуммаДокумента,vat:z.Товары[0]?.СуммаНДС,pay:z.ЭтапыГрафикаОплаты[0]?.СуммаПлатежа});
 await snapshot('final');
 }
 const physical=await read('AccumulationRegister_ТоварыНаСкладах/Balance',['Склад_Key','ВНаличииBalance','КОтгрузкеBalance'],condition([sku.Ref_Key]),2000);
 log('warehouse',physical.filter(x=>x.Склад_Key===whid).map(x=>[x.ВНаличииBalance,x.КОтгрузкеBalance]));
}
module.exports={run};
