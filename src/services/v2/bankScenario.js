'use strict';
// Локальные ответы имитатора. Сумму и номер операции берём только из исходной попытки.
const pay=require('./pay');
const {load,one,event}=require('./ut');
const actions={
 bank:{label:'Подтвердить оплату',status:'paid'},
 bankUnknown:{label:'Нет ответа банка',status:'unknown'},
 bankPending:{label:'Списания нет',status:'pending'},
 bankExpire:{label:'Срок истёк без оплаты',status:'expired'},
 bankLate:{label:'Позднее зачисление',status:'paid'}
};
const stale={ok:false,issue:'attempt_changed'};
const columns=`a.order_id,a.id,a.merchant_number,a.amount,a.revision,a.until_at,a.status,
 s.status AS fact,s.bank_id,s.scenario_revision,s.amount=a.amount AND s.merchant_number=a.merchant_number AS consistent`;

// Один порядок блокировок с pay.sync. Устаревшая кнопка не подтверждает следующую попытку.
function choices(order,row){
 if(!row.consistent||row.status==='paid'||order.payment!=='online')return [];
 if(['expired','closed'].includes(row.fact))return ['bankLate'];
 if(!['pending','unknown'].includes(row.fact))return [];
 if(order.status==='cancelled'||row.revision!==order.edit_revision||row.until_at<=new Date()){
   return row.fact==='unknown'?['bankLate','bankExpire']:['bankLate'];
 }
 if(order.status!=='confirmed')return [];
 if(row.fact==='unknown'&&row.status==='review')return ['bank','bankPending','bankExpire'];
 return row.fact==='pending'&&row.status==='pending'?['bank','bankUnknown','bankExpire']:[];
}

async function list(db,ids){
 const map=new Map();
 if(!ids.length)return map;
 const {rows}=await db.query(`SELECT ${columns} FROM pay_attempts a
    LEFT JOIN pay_sandbox s ON s.attempt_id=a.id WHERE a.order_id=ANY($1::int[]) ORDER BY a.id DESC`,[ids]);
 for(const r of rows){
   if(!map.has(r.order_id))map.set(r.order_id,[]);
   map.get(r.order_id).push(r);
 }
 return map;
}
async function apply(db,{id,revision,attempt,scenarioRev,action,actor}){
 if(![attempt,scenarioRev,revision].every(n=>Number.isInteger(n)&&n>0)||!Object.hasOwn(actions,action))return {status:422};
 const o=await load(db,id);
 if(!o?.details.kind||o.edit_revision!==revision||o.details.payment!=='online')return stale;
 const row=await one(db,`SELECT ${columns} FROM pay_attempts a JOIN pay_sandbox s ON s.attempt_id=a.id
   WHERE a.order_id=$1 AND a.id=$2 AND s.scenario_revision=$3 FOR UPDATE OF a,s`,[id,attempt,scenarioRev]);
 if(!row||!choices({...o,payment:o.details.payment},row).includes(action))return stale;
 const next=actions[action].status;
 await db.query('UPDATE pay_sandbox SET status=$2,scenario_revision=scenario_revision+1 WHERE attempt_id=$1',[attempt,next]);
 await event(db,id,'simulation','bank-'+attempt+'-'+scenarioRev,{actor,action,attempt,from:row.fact,to:next});
 // Проверка и закрытие старой формы выполняются той же процедурой, что и фоновая сверка.
 await pay.sync(db,id,{register:false});
 return {ok:true};
}
module.exports={actions,choices,list,apply};
