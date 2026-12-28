'use strict';

const minute=60000,day=1440*minute,msk=180*minute;
function stop(status,message) { throw Object.assign(new Error(message),{iamStatus:status}); }
function timestamp(s) {
  if(typeof s!=='string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(s)) stop(422,'Укажите дату и время по Москве.');
  const d=new Date(s+':00+03:00');
  if(!Number.isFinite(+d) || new Date(+d+msk).toISOString().slice(0,16)!==s) stop(422,'Проверьте дату и время.');
  return d;
}
function number(value,min,max){
  if(!['string','number'].includes(typeof value) || !/^\d{1,5}$/.test(value) || +value<min || +value>max)
    stop(422,'Проверьте срок или часы работы.');
  return +value;
}
function time(v) {
  if(typeof v==='string' && /^\d\d:\d\d$/.test(v)){
    const [h,m]=v.split(':');
    return number(h,0,23)*60+number(m,0,59);
  }
  return number(v,0,24)*60;
}
function policy(input={}){
  const {from='09:00',to='18:00',days='1,2,3,4,5',holidays=''}=input;
  const open=time(from),close=time(to);
  if(close-open<60 || typeof days!=='string' || !/^[1-7](,[1-7]){0,6}$/.test(days)
    || typeof holidays!=='string' || holidays.length>2000) stop(422,'Проверьте дни и часы работы.');
  const dates=holidays.split(/[\s,]+/).filter(Boolean);
  for(const date of dates) timestamp(date+'T00:00');
  const review=number(input.review??(input.hours===undefined?60:number(input.hours,1,120)*60),1,7200);
  const order=number(input.order??30,1,7200), decision=number(input.decision??Math.max(480,review),review,7200);
  return {from,to,days,holidays:dates.join(','),review,order,decision};
}
async function settings(db){
  const {rows:[row]}=await db.query("SELECT value FROM settings WHERE key='iam_review'");
  return policy(row?.value?JSON.parse(row.value):{});
}

// Calculate both the deadline and the budget remaining on a pause on the same
// intervals. Moscow is UTC+03. Host locale and timezone do not affect the result.
function* intervals(start,p) {
  const open=time(p.from)*minute,close=time(p.to)*minute,excluded=new Set(p.holidays.split(','));
  const first=Math.floor((+start+msk)/day)*day;
  for(let d=first;d<=first+2400*day;d+=day){
    const date=new Date(d);
    if(!p.days.includes(String(date.getUTCDay()||7)) || excluded.has(date.toISOString().slice(0,10))) continue;
    const left=Math.max(+start,d-msk+open),right=d-msk+close;
    if(left<right) yield [left,right];
  }
}
function deadline(start,input,ms){
  if(!input) return null;
  const p=policy(input);
  let remaining=ms??p.review*minute;
  if(remaining<=0) return start;
  for(const [l,r] of intervals(start,p)){
    if(r-l>=remaining) return new Date(l+remaining);
    remaining-=r-l;
  }
  stop(422,'Проверьте календарь отдела.');
}
function remaining(start,end,p){
  if(!end || end<=start)return 0;
  let total=0;
  for(const [l,r] of intervals(start,p)){
    if(l>=+end)break;
    total+=Math.min(+end,r)-l;
    if(r>=+end)break;
  }
  return total;
}
async function clock(ctx,{weekday,at,minutes,weekdays,holidays}){
  const [from,to]=weekdays.split('-');
  const start=timestamp('2026-01-0'+(4+number(weekday,1,5))+'T'+at);
  const end=deadline(start,{from,to,review:minutes,holidays:holidays.join(',')});
  const local=new Date(+end+msk);
  return {deadline:['Вс','Пн','Вт','Ср','Чт','Пт','Сб'][local.getUTCDay()]+' '+local.toISOString().slice(11,16)};
}
async function alert(db,source,item,phase,due){
  if(due) await db.query(`INSERT INTO crm_alerts(source,item,phase,deadline)
      SELECT $1,$2,$3,$4::timestamptz WHERE $4::timestamptz<now() ON CONFLICT DO NOTHING`,[source,item,phase,due]);
}
async function sync(db){
  const p=await settings(db);
  const {rows}=await db.query('SELECT order_id,created_at FROM crm_open_orders WHERE deadline IS NULL AND response_at IS NULL');
  for(const o of rows) await db.query('UPDATE crm_order_work SET deadline=$1 WHERE order_id=$2 AND deadline IS NULL',
    [deadline(o.created_at,p,p.order*minute),o.order_id]);
  await db.query(`INSERT INTO crm_alerts(source,item,phase,deadline)
     SELECT 'order',order_id,'review',deadline FROM crm_open_orders WHERE response_at IS NULL AND deadline<now()
     UNION ALL SELECT 'application',a.id,t.phase,t.deadline FROM iam_applications a
       JOIN iam_memberships m USING(user_id,kind) CROSS JOIN LATERAL
       (VALUES ('review',a.due_at),('decision',a.decision_at)) t(phase,deadline)
       WHERE m.status='pending' AND t.deadline<now() ON CONFLICT DO NOTHING`);
}
module.exports={minute,stop,timestamp,number,policy,settings,deadline,remaining,clock,alert,sync};
