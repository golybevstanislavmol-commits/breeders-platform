const {variant,stockKey,ref}=require('./identity');
const {read,condition}=require('./audit');
const {filled}=require('./products');
async function stock(doc,key,query=read){
 const result=[],cache=new Map();
 for(const t of doc.Товары){
  const group=stockKey(t);
  if(cache.has(group)){result.push(cache.get(group));continue}
  const filter=condition([t.Номенклатура_Key]);
  const wh=doc.Склад_Key;
  const series=new Map();
  if(key)for(const row of doc.Товары){
   const id=ref(row.Серия_Key);
   if(id&&!row.Отменено&&row.ВариантОбеспечения==='Отгрузить'&&stockKey(row)===group)
    series.set(id,(series.get(id)||0)+row.Количество);
  }
  const [lines,balance]=await Promise.all([
   query('AccumulationRegister_ТоварыКОтгрузке/Balance',['Характеристика_Key','Склад_Key','ДокументОтгрузки','ВРезервеBalance','КОтгрузкеBalance','КОформлениюBalance','КСборкеBalance','СобираетсяBalance','СобраноBalance',...(series.size?['Серия_Key']:[])],filter,2000,'',0,true),
   query('AccumulationRegister_ЗапасыИПотребности/Balance',['Характеристика_Key','Склад','ВНаличииBalance','РезервироватьНаСкладеBalance','ЗаблокированоВНаличииBalance','Назначение_Key','Заказ','Заказ_Type','КОбеспечениюBalance'],filter,2000,'',0,true)
  ]);
  if(lines.length>=2000||balance.length>=2000)throw Error('Incomplete stock');
  const same=x=>variant(x.Характеристика_Key)===variant(t.Характеристика_Key);
  const own=lines.filter(x=>same(x)&&key&&x.Склад_Key===wh&&String(x.ДокументОтгрузки).includes(key));
  const rows=balance.filter(x=>same(x)&&String(x.Склад).includes(wh)&&!filled(x.Назначение_Key));
  const demand=key?balance.filter(x=>same(x)&&String(x.Склад).includes(wh)&&
   x.Заказ_Type==='StandardODATA.Document_ЗаказКлиента'&&x.Заказ===key):[];
  const sum=(arr,k)=>arr.reduce((s,r)=>s+Number(r[k+'Balance']),0);
  const seriesMatch=[...series].every(([id,qty])=>sum(own.filter(x=>ref(x.Серия_Key)===id),'КОтгрузке')===qty);
  result.push({item:t.Номенклатура_Key,need:sum(demand,'КОбеспечению'),reserved:sum(own,'ВРезерве'),shipping:sum(own,'КОтгрузке'),
   ...(series.size?{seriesMatch}:{}),
   paperwork:sum(own,'КОформлению'),picking:own.some(r=>['КСборкеBalance','СобираетсяBalance','СобраноBalance'].some(k=>Number(r[k])!==0)),
   free:sum(rows,'ВНаличии')-sum(rows,'РезервироватьНаСкладе')-sum(rows,'ЗаблокированоВНаличии')});
  cache.set(group,result.at(-1));
 }
 return result;
}
module.exports={stock};
