'use strict';
// All identifiers are generated for each run. No live endpoint or connection.
const {randomUUID}=require('node:crypto');
const {zero}=require('../src/onec/identity');
const priceKey='InformationRegister_ЦеныНоменклатуры25_RecordType';
const keys=['ТоварыНаСкладах','ТоварыКОтгрузке','ЗапасыИПотребности']
  .map(name=>'AccumulationRegister_'+name+'/Balance');
function build(){
  const [item,base,can,box,kitten,adult,owner,breeder,store,other,lot,expired]=Array.from({length:12},()=>randomUUID());
  const settings={owner,breeder,low:3,high:11,cities:JSON.stringify({'Москва':store,'Тула':other})};
  const productRows=[
    ['Q-A','250 г',can,1,adult],['Q-B','6 шт',box,6,adult],['Q-C','250 г',can,1,kitten]
  ];
  const row=(guid,fields)=>({Ref_Key:guid,DeletionMark:false,...fields});
  const pack=(guid,ratio)=>row(guid,{Owner:item,Owner_Type:'StandardODATA.Catalog_Номенклатура',Числитель:ratio,Знаменатель:1});
  const price=(kind,variant,pack,unit,value)=>({Номенклатура_Key:item,ХарактеристикаЦО_Key:variant,ВидЦены_Key:kind,УпаковкаЦО_Key:pack,Упаковка_Key:unit,Цена:value,Period:'2020-01-01T00:00:00'});
  const prices=[
    price(owner,adult,base,base,'117.81'),price(owner,adult,box,box,'660.50'),
    price(breeder,adult,zero,zero,99.91),price(breeder,kitten,can,can,31.33),
    {...price(owner,adult,can,can,510.19),Period:'2099-01-01T00:00:00'},
  ];
  const registers=[[],[],[]];
  function supply(warehouse,variant,stock){
    const dims={Номенклатура_Key:item,Характеристика_Key:variant,Назначение_Key:zero};
    const part={...dims,Склад_Key:warehouse};
    let balance=0,reserved=0;
    for(const [series,have,out,assigned,reserve] of stock){
      registers[0].push({...part,Серия_Key:series,ВНаличииBalance:have,КОтгрузкеBalance:out});
      registers[1].push({...part,Серия_Key:series,КОтгрузкеBalance:assigned,ВРезервеBalance:reserve});
      balance+=have-assigned;reserved+=reserve;
    }
    registers[2].push({...dims,Склад:warehouse,ВНаличииBalance:balance,РезервироватьНаСкладеBalance:reserved,ЗаблокированоВНаличииBalance:0,ПоступитBalance:'0.0'});
  }
  supply(store,adult,[[lot,14,1,2,1],[expired,50,0,0,0]]);
  supply(store,kitten,[[zero,12,3,1,2]]);
  supply(other,adult,[[lot,3,0,0,0]]);
  supply(other,kitten,[[zero,0,0,0,0]]);
  const series=[{id:lot,expiry:'2099-06-12'},{id:expired,expiry:'2020-01-01'}];
  const stockPacket={type:'stock',version:1,complete:true,series,warehouses:[store,other],registers};
  const pricePacket={type:'prices',version:1,complete:true,rows:prices.slice(0,4).map(r=>({...r,
    УпаковкаЦО_Key:r.УпаковкаЦО_Key===base?zero:r.УпаковкаЦО_Key,
    Упаковка_Key:r.Упаковка_Key===base?zero:r.Упаковка_Key}))};
  const page=value=>({'@odata.count':value.length,value});
  const pages={
    Catalog_Номенклатура:page([row(item,{ЕдиницаИзмерения_Key:base,ТипНоменклатуры:'Товар',ИспользованиеХарактеристик:'Индивидуальные'})]),
    Catalog_УпаковкиЕдиницыИзмерения:page([pack(can,1),pack(box,6)]),
    Catalog_ВидыЦен:page([row(owner,{Description:'Розница'}),row(breeder,{Description:'Питомники'})]),
    Catalog_Склады:page([row(store,{Description:'Первый'}),row(other,{Description:'Второй'})]),
    Catalog_СерииНоменклатуры:page(series.map(r=>row(r.id,{ГоденДо:r.expiry+'T00:00:00'}))),
    [priceKey]:page(prices),
    [keys[0]]:page(registers[0]),[keys[1]]:page(registers[1]),
    [keys[2]]:page(registers[2].map(r=>({...r,Склад:"StandardODATA.Catalog_Склады(guid'"+r.Склад.toUpperCase()+"')"}))),
  };
  return {settings,item,owner,breeder,store,other,adult,kitten,can,base,box,lot,expired,productRows,
    packet:{type:'ut',version:2,complete:true,pages},pricePacket,stockPacket};
}
module.exports={build,keys,priceKey};
