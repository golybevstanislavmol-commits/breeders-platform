const {read,condition}=require('./audit');
const {randomUUID}=require('node:crypto');
const {filled}=require('./products');
const one=a=>{if(a.length!==1)throw Error();return a[0]};
async function run(db){
 const {url,authorization}=require('./metadata').configuration(process.env);
 if(url.origin!=='https://1c.kotmatros.ru'||url.pathname!=='/distr/odata/standard.odata/$metadata')return;
 const O='Document_ЗаказКлиента',ext='KM-R135-02',variant='СоСклада';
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
 if(!(await db.query("INSERT INTO settings(key,value) VALUES ('draft13502','once') ON CONFLICT DO NOTHING")).rowCount)return;
 async function post(set,body){
 const res=await fetch(new URL(O+'?$format=json',url),{method:'POST',redirect:'error',headers:{Authorization:authorization,Accept:'application/json','Content-Type':'application/json;charset=utf-8'},body:JSON.stringify(body),signal:AbortSignal.timeout(30000)});
 console.log('draft13502 http',res.status);
 await res.body?.cancel();
 }
   await post(O,{Date:now,Posted:false,Статус:"КОбеспечению",ДатаОтгрузки:now,ЭтапыГрафикаОплаты:pay(1),НомерПоДаннымКлиента:ext,Партнер_Key:partner,Контрагент_Key:party,Соглашение_Key:a.Ref_Key,Организация_Key:a.Организация_Key,Валюта_Key:a.Валюта_Key,Склад_Key:whid,СуммаДокумента:512,ЦенаВключаетНДС:true,НалогообложениеНДС:'ПродажаОблагаетсяНДС',ХозяйственнаяОперация:'РеализацияКлиенту',ФормаОплаты:'Безналичная',СпособДоставки:'Самовывоз',ТребуетсяДоставка:false,Комментарий:note,Товары:lines(1)});
 const z=one(await find(ext)),t=one(z.Товары);
 console.log('draft13502 result',JSON.stringify({number:z.Number,posted:z.Posted,status:z.Статус,total:z.СуммаДокумента,qty:t.КоличествоУпаковок,match:z.Партнер_Key===partner&&z.Контрагент_Key===party&&z.Склад_Key===whid&&t.Номенклатура_Key===sku.Ref_Key&&!t.Отменено}));
}
module.exports={run};
