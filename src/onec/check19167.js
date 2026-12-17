const {read,condition}=require('./audit');
const {filled}=require('./products');
const log=(k,v)=>console.log('compare19168',k,JSON.stringify(v));
const one=a=>{if(a.length!==1)throw Error();return a[0]};
async function run(){
 const r=one(await read('Document_ЗаказКлиента',['Ref_Key','Number','Posted','Статус','Склад_Key','Товары','СуммаДокумента'],"НомерПоДаннымКлиента eq 'KM-R135-02'",2));
 if(r.Number!=='00УТ-019168')throw Error();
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
 return free;
 }
 await snapshot('after');
 const physical=await read('AccumulationRegister_ТоварыНаСкладах/Balance',['Склад_Key','ВНаличииBalance','КОтгрузкеBalance'],condition([sku.Ref_Key]),2000);
 log('warehouse',physical.filter(x=>x.Склад_Key===whid).map(x=>[x.ВНаличииBalance,x.КОтгрузкеBalance]));
 const {url,authorization}=require('./metadata').configuration(process.env);
 const ext='KM-R135-02',variant='СоСклада',now='2026-12-17T21:45:37';
 const get=async id=>{
 const res=await fetch(new URL("Document_ЗаказКлиента?$format=json&$top=2&$filter="+encodeURIComponent("НомерПоДаннымКлиента eq '"+id+"'"),url),{method:'GET',redirect:'error',headers:{Authorization:authorization},signal:AbortSignal.timeout(20000)});
 return one(JSON.parse((await res.text()).replace(/^\uFEFF/,'')).value);
 };
 const z=await get(ext),old=await get('KM-R135-01');
 if(z.Ref_Key!==key||old.Number!=='00УТ-019167')return;
 const partner=old.Партнер_Key,party=old.Контрагент_Key,a={...old,Ref_Key:old.Соглашение_Key},l=one(old.Товары),note=z.Комментарий;
 sku.СтавкаНДС_Key=l.СтавкаНДС_Key;
 const lines=(qty,cancel=false)=>[{LineNumber:1,ВариантОбеспечения:variant,ДатаОтгрузки:now,Номенклатура_Key:sku.Ref_Key,Склад_Key:whid,Упаковка_Key:l.Упаковка_Key,КоличествоУпаковок:qty,Количество:qty,Цена:512,Сумма:512*qty,СуммаСНДС:512*qty,СтавкаНДС_Key:l.СтавкаНДС_Key,СуммаНДС:Math.round(512*qty*22/122*100)/100,Отменено:cancel}];
 const pay=n=>[{LineNumber:1,ВариантОплаты:'КредитСдвиг',ВариантОтсчета:'ОтДатыОтгрузки',ДатаОтгрузки:now,ДатаПлатежа:now,СуммаПлатежа:512*n,ПроцентПлатежа:100}];
 const original={Date:now,Posted:false,Статус:"КОбеспечению",ДатаОтгрузки:now,ЭтапыГрафикаОплаты:pay(1),НомерПоДаннымКлиента:ext,Партнер_Key:partner,Контрагент_Key:party,Соглашение_Key:a.Ref_Key,Организация_Key:a.Организация_Key,Валюта_Key:a.Валюта_Key,Склад_Key:whid,СуммаДокумента:512,ЦенаВключаетНДС:true,НалогообложениеНДС:'ПродажаОблагаетсяНДС',ХозяйственнаяОперация:'РеализацияКлиенту',ФормаОплаты:'Безналичная',СпособДоставки:'Самовывоз',ТребуетсяДоставка:false,Комментарий:note,Товары:lines(1)};
 const compare=(tag,x,y)=>{
 const diff={};
 for(const [k,v] of Object.entries(x)){
 if(Array.isArray(v))continue;
 if(y[k]!==v)diff[k]=k.endsWith('_Key')?'changed':y[k]??'missing';
 }
 const extra=Object.keys(y).filter(k=>!(k in x)&&!k.includes('odata')&&!k.endsWith('_Type')&&y[k]&&filled(y[k])&&!String(y[k]).startsWith('0001')&&(!Array.isArray(y[k])||y[k].length));
 log(tag,{diff,extra});
 };
 log('summary',{total:z.СуммаДокумента,vat:z.Товары[0]?.СуммаНДС,pay:z.ЭтапыГрафикаОплаты?.map(p=>p.СуммаПлатежа),date:z.Date,shipping:z.ДатаОтгрузки,method:z.ФормаОплаты,shippingMode:z.СпособДоставки,extra:z.ДополнительныеРеквизиты?.length});
 compare('header',original,z);
 compare('line',lines(1)[0],z.Товары[0]||{});
 compare('terms',pay(1)[0],z.ЭтапыГрафикаОплаты?.[0]||{});
}
module.exports={run};
