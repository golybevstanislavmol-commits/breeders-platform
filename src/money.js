// Calculate in integer kopecks, keep the existing rouble API.
const cents=n=>Math.round(Number(n)*100);
const totalFor=items=>items.reduce((sum,t)=>sum+cents(t.price)*t.qty,0)/100;
const money=v=>/^\d{1,10}(?:[.,]\d{1,2})?$/.test(String(v))?Number(String(v).replace(',','.')):0;
const types={getTypeParser(oid,format){
 if(oid===1700&&format!=='binary')return Number;
 return require('pg').types.getTypeParser(oid,format);
}};
module.exports={cents,totalFor,money,types};
