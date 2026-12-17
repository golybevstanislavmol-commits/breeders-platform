const {read,condition}=require('./audit');
const {filled}=require('./products');
const log=(k,v)=>console.log('stock19167',k,JSON.stringify(v));
const one=a=>{if(a.length!==1)throw Error();return a[0]};
async function run(){
 const r=one(await read('Document_ЗаказКлиента',['Ref_Key','Number','Posted','Статус','Склад_Key','Товары','СуммаДокумента'],"НомерПоДаннымКлиента eq 'KM-R135-01'",2));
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
 return free;
 }
 await snapshot('after');
 const physical=await read('AccumulationRegister_ТоварыНаСкладах/Balance',['Склад_Key','ВНаличииBalance','КОтгрузкеBalance'],condition([sku.Ref_Key]),2000);
 log('warehouse',physical.filter(x=>x.Склад_Key===whid).map(x=>[x.ВНаличииBalance,x.КОтгрузкеBalance]));
}
module.exports={run};
