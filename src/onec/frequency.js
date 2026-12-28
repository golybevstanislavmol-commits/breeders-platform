const { activeStatusSql } = require('../services/archiveStatus');
// One phone, one purchasing day. Unresolved groups only signal a possible later order.
const quant=(values,q=.5)=>{
  if(!values.length)return null;
  const a=values.slice().sort((x,y)=>x-y), k=(a.length-1)*q;
  return +(a[Math.floor(k)]+(k%1)*(a[Math.ceil(k)]-a[Math.floor(k)])).toFixed(1);
};
const range=a=>[.25,.5,.75,.9].map(q=>quant(a,q));
function summarize(rows,selected=null){
  const days=new Map(),possible=new Map(),status={};
  let used=0,eligible=0,missing=0,ambiguous=0,ignored=0;
  const day=d=>Date.parse(d)/86400000;
  const end=day(rows.at(-1).d);
  for(const r of rows){
    if(!r.posted)continue;
    const label=['Закрыт','КВыполнению','КОбеспечению','КОтгрузке','КСогласованию','НаСогласовании','Согласован','Отгружен','Выполнен','Отменен',''].includes(r.status)?r.status:'other';
    status[label]=(status[label]||0)+1;
    if(!r.ok)continue;
    eligible++;
    if(!r.phones.length){missing++;continue}
    if(!r.owner){
      if(r.phones.length>1){
        ambiguous++;
        for(const n of r.phones)possible.set(n,day(r.d));
      }else ignored++;
      continue;
    }
    used++;
    if(!days.has(r.owner))days.set(r.owner,new Set());
    days.get(r.owner).add(day(r.d));
  }
  const people=[...days].map(([n,s])=>{
    const a=[...s], gaps=a.slice(1).map((v,i)=>v-a[i]);
    return {n,a,gaps,count:a.length,age:end-a.at(-1),first:end-a[0],cycle:quant(gaps),possible:end-possible.get(n)};
  });
  const repeat=people.filter(p=>p.count>=2),regular=people.filter(p=>p.count>=3);
  const recency=list=>[list.length,...[30,60,90,120,180].map(t=>list.filter(p=>p.age>=t).length)];
  const delayed=regular.filter(p=>p.age>=90&&p.age>=2*p.cycle&&!(p.possible<90));
  if(selected)for(const p of delayed)selected.set(p.n,p);
  return {
    coverage:{from:rows[0].d,to:rows.at(-1).d,orders:rows.length,status,eligible,missing,ambiguous,ignored,used,days:people.reduce((s,p)=>s+p.count,0)},
    frequency:{counts:[1,2,3,5,10,20].map(t=>people.filter(p=>p.count>=t).length),
      gaps:range(repeat.flatMap(p=>p.gaps)),perPhone:range(repeat.map(p=>p.cycle)),regular:range(regular.map(p=>p.cycle)),
      second:range(repeat.map(p=>p.gaps[0])),
      retention:[30,60,90,120,180].map(t=>{
        const cohort=people.filter(p=>p.first>=t);
        return [t,cohort.length,cohort.filter(p=>p.gaps[0]<=t).length];
      })},
    inactive:{all:recency(people),once:recency(people.filter(p=>p.count===1)),repeat:recency(repeat),regular:recency(regular),
      confirmedGap:recency(repeat.filter(p=>!(p.possible<90))),
      overdue:delayed.length,
      past:[60,90,120].map(t=>{
        // First qualifying gap after a repeat purchase with a full 60-day observation window.
        const sample=repeat.map(p=>p.a.findIndex((v,i)=>i>=1&&end-v>=t+60&&!(p.gaps[i]<=t))).map((i,j)=>i<0?null:repeat[j].gaps[i]??Infinity).filter(v=>v!==null);
        return [t,sample.length,sample.filter(v=>v<=t+60).length];
      })}
  };
}
async function run(pool){
  if(!process.env.RAILWAY_ENVIRONMENT_ID)return;
  const key='archive_frequency_v1';
  if((await pool.query('SELECT 1 FROM settings WHERE key=$1',[key])).rowCount)return;
  const rows=await source(pool);
  if(!rows.length)return;
  for(const [section,data] of Object.entries(summarize(rows)))console.log('archive-frequency-v1',section,JSON.stringify(data));
  await pool.query("INSERT INTO settings(key,value) VALUES ($1,'done') ON CONFLICT DO NOTHING",[key]);
}
async function source(pool){
  const {rows}=await pool.query(`SELECT o.ordered::date::text AS d,o.id,o.posted,c.id AS contact,o.total::float8 AS total,o.currency,o.status,o.phones,c.phone AS owner,
    (o.total>0 AND ${activeStatusSql('o.status')} AND NOT(o.data ? 'redacted')
    AND EXISTS(SELECT FROM jsonb_array_elements(o.data->'lines') l WHERE (l->>'qty')::numeric>0 AND (l->>'cancelled') IS DISTINCT FROM 'true')) AS ok
    FROM archive_orders o LEFT JOIN archive_groups g ON g.id=o.group_id
    LEFT JOIN archive_contacts c ON c.phone=ANY(o.phones) AND (o.group_id IS NULL OR g.roles->>c.phone='primary')
    AND (c.disposition='customer' OR (c.disposition='pending' AND NOT c.suspect))
    ORDER BY o.ordered`);
  return rows;
}
module.exports={run,summarize,source};
