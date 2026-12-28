'use strict';
const {ref,zero}=require('../../onec/identity');

// The bank and UT may name one charge by two different keys. Opaque document
// identifiers stay case sensitive. An ambiguous match is never resolved by amount.
function identifier(value){
  if(typeof value!=='string')return null;
  const key=value.trim();
  return key&&key!==zero&&key.length<=500&&!key.includes('\0')?ref(key)||key:null;
}
function charges(rows,total){
  if(!Array.isArray(rows)||!rows.length)return null;
  const origins=new Map();
  const list=[];
  let sum=0;
  for(const row of rows){
    if(!row||!Number.isSafeInteger(row.paid)||row.paid<=0||
       !['card','cash','transfer'].includes(row.method))return null;
    const doc=identifier(row.ref),bankId=identifier(row.bankId);
    if(!doc||(row.method==='card'?!bankId:row.bankId!=null))return null;
    const aliases=[...new Set([doc,bankId].filter(Boolean))];
    const payment={number:list.length+1,method:row.method,origin:bankId||doc,bankId,
      aliases,paid:row.paid,available:row.paid};
    for(const alias of aliases){
      if(origins.has(alias))return null;
      origins.set(alias,payment);
    }
    sum+=row.paid;
    list.push(payment);
  }
  if(!Number.isSafeInteger(sum)||sum!==Number(total))return null;
  return {list,find:key=>origins.get(identifier(key))};
}
async function allocated(db,orderId,book){
  if(!book)return false;
  const {rows}=await db.query(`SELECT p.origin,sum(p.amount) AS amount FROM ret_payouts p
    JOIN ret_units u ON u.id=p.unit_id WHERE u.order_id=$1 GROUP BY p.origin`,[orderId]);
  for(const row of rows){
    const charge=book.find(row.origin);
    if(!charge||!Number.isSafeInteger(Number(row.amount)))return false;
    charge.available-=Number(row.amount);
  }
  return true;
}
module.exports={identifier,charges,allocated};
