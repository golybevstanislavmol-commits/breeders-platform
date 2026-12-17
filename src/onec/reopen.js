const {read,condition}=require('./audit');
const {configuration}=require('./metadata');
const one=a=>{if(a.length!==1)throw Error('count');return a[0]};
async function run(db){
 const {url,authorization}=configuration(process.env);
 if(url.origin!=='https://1c.kotmatros.ru'||url.pathname!=='/distr/odata/standard.odata/$metadata')return;
 const refs=Object.fromEntries((await db.query("SELECT key,value FROM settings WHERE key LIKE 'ut_pilot_135_%'")).rows.map(x=>[x.key,x.value]));
 const partner=refs.ut_pilot_135_partner,party=refs.ut_pilot_135_party;
 if(!partner||!party)return;
 const O='Document_ЗаказКлиента';
 const find=async()=>one(await read(O,['Ref_Key','Number','Posted','DeletionMark','Статус','СуммаДокумента','Товары','НомерПоДаннымКлиента','Контрагент_Key','Партнер_Key','Склад_Key','Комментарий','ДатаОтгрузки','ЭтапыГрафикаОплаты','СпособДоставки','DataVersion'],"НомерПоДаннымКлиента eq 'KM-R135-01'",2));
 const r=await find(),l=one(r.Товары);
 if(r.Number!=='00УТ-019167'||r.Партнер_Key!==partner||r.Контрагент_Key!==party||r.Posted!==false||r.DeletionMark!==false||r.Статус!=='Закрыт'||!r.Комментарий.startsWith('ТЕСТ НЕ ОТГРУЖАТЬ.')||r.СпособДоставки!=='Самовывоз'||l.Отменено!==true||l.Количество!==1||l.Цена!==512||l.Склад_Key!==r.Склад_Key||l.ВариантОбеспечения!=='СоСклада')throw Error('guard');
 const sku=one(await read('Catalog_Номенклатура',['Артикул'],condition([l.Номенклатура_Key],'Ref_Key'),2));
 const wh=one(await read('Catalog_Склады',['Description'],condition([r.Склад_Key],'Ref_Key'),2));
 if(sku.Артикул!=='230810'||wh.Description.trim()!=='Варшавка'||!/^[a-f0-9-]{36}$/i.test(r.Ref_Key))throw Error('item');
 const now=r.ДатаОтгрузки;
 const line={LineNumber:1,ВариантОбеспечения:'СоСклада',ДатаОтгрузки:now,Номенклатура_Key:l.Номенклатура_Key,Склад_Key:r.Склад_Key,Упаковка_Key:l.Упаковка_Key,КоличествоУпаковок:1,Количество:1,Цена:512,Сумма:512,СуммаСНДС:512,СтавкаНДС_Key:l.СтавкаНДС_Key,СуммаНДС:92.33,Отменено:false};
 const pay={LineNumber:1,ВариантОплаты:'КредитСдвиг',ВариантОтсчета:'ОтДатыОтгрузки',ДатаОтгрузки:now,ДатаПлатежа:now,СуммаПлатежа:512,ПроцентПлатежа:100};
 if(!(await db.query("INSERT INTO settings(key,value) VALUES ('reopen19167','once') ON CONFLICT DO NOTHING")).rowCount)return;
 if((await find()).DataVersion!==r.DataVersion)throw Error('changed');
 const response=await fetch(new URL(O+"(guid'"+r.Ref_Key+"')?$format=json",url),{method:'PATCH',redirect:'error',headers:{Authorization:authorization,Accept:'application/json','Content-Type':'application/json;charset=utf-8'},body:JSON.stringify({Статус:'КОбеспечению',СуммаДокумента:512,Товары:[line],ЭтапыГрафикаОплаты:[pay]}),signal:AbortSignal.timeout(30000)});
 await response.body?.cancel();
 const z=await find(),t=one(z.Товары);
 console.log('reopen19167',JSON.stringify({http:response.status,same:z.Ref_Key===r.Ref_Key&&t.Номенклатура_Key===l.Номенклатура_Key&&r.Склад_Key===z.Склад_Key&&z.Партнер_Key===partner,posted:z.Posted,status:z.Статус,total:z.СуммаДокумента,qty:t.Количество,cancel:t.Отменено,pay:z.ЭтапыГрафикаОплаты[0]?.СуммаПлатежа}));
}
module.exports={run};
