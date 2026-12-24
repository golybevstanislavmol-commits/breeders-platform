const {condition}=require('./audit');
const {ref}=require('./identity');

const hour=3600000, day=24*hour, week=7*day;
const moscowDay=now=>Math.floor((+now+3*hour)/day);

// Документы сайта идут первыми. Отметка импорта меняется только при реальной
// правке архивного заказа. Его повторное появление в архиве не даёт второй оплаты.
async function candidates(db,now,limit){
 const {rows}=await db.query(`WITH shop AS (
    SELECT DISTINCT ON ((u.job->>'ref')::uuid) (u.job->>'ref')::uuid AS ref,o.created_at AS placed,true AS site,
      o.status IN ('new','confirmed','shipped') AS active,
      concat_ws(':','s',o.id,o.status,o.edit_revision,u.job->>'version',u.observed_version) AS revision
    FROM ut_orders u JOIN orders o ON o.id=u.order_id
    WHERE u.state IN ('synced','error','done') AND u.job->>'ref' ~* '^[a-f0-9]{8}-([a-f0-9]{4}-){3}[a-f0-9]{12}$'
    ORDER BY (u.job->>'ref')::uuid,o.id DESC
 ), sources AS (
    SELECT * FROM shop
    UNION ALL
    SELECT a.ref,a.ordered AT TIME ZONE 'Europe/Moscow',false,false,
      concat_ws(':','a',extract(epoch FROM a.imported_at),a.status,a.total)
    FROM archive_orders a
    WHERE a.posted AND a.total>0 AND NOT EXISTS (
      SELECT FROM ut_orders u WHERE lower(u.job->>'ref')=a.ref::text)
 )
 SELECT s.*,p.checked_at,p.closed_since,p.closed FROM sources s LEFT JOIN ut_payment_snapshots p USING(ref)
 WHERE s.ref<>'00000000-0000-0000-0000-000000000000' AND
  (p.ref IS NULL OR p.source_version<>s.revision OR p.next_check<=$1)
 ORDER BY s.site DESC, (p.ref IS NOT NULL AND p.next_check<=$1) DESC,
   p.next_check ASC NULLS LAST, s.placed DESC,s.ref
 LIMIT $2`,[now,limit]);
 return rows;
}

function timing(source,result,now){
 // Если до первого импорта точное время закрытия неизвестно, используем
 // дату заказа. При переходе в «Закрыт» запоминаем момент первой сверки.
 const since=result.closed ? source.closed_since || (source.checked_at?now:source.placed) : null;
 const at=+now;
 let next;
 if(since && at-since<week)next=new Date(at+hour);
 else if(!since && (source.active || at-source.placed<week))next=new Date(at+5*60000);
 else if(result.state==='paid' && result.analytics?.length)next='infinity';
 else next=new Date((moscowDay(now)+1)*day-hour); // 02:00 МСК следующего дня
 return {closed_since:since,next_check:next};
}

// Старым оплаченным не перечитываем документы по расписанию. Проверяем
// изменения по аналитикам взаиморасчётов. Остатки ловят в том числе отмену
// старого платежа, для которой в свежих движениях может не быть новой строки.
async function changedPayments(db,now,previous,query,cursor){
 // За один захват блокировки читаем только одну группу аналитик.
 const {rows}=await db.query(`SELECT DISTINCT k AS key FROM ut_payment_snapshots CROSS JOIN unnest(analytics) AS k
    WHERE next_check='infinity' AND state='paid' AND ($1::uuid IS NULL OR k>$1)
    ORDER BY key LIMIT 21`,[cursor]);
 const ids=rows.slice(0,20).map(r=>r.key);
 const reg='AccumulationRegister_РасчетыСКлиентами';
 const analytic='АналитикаУчетаПоПартнерам_Key', object='ОбъектРасчетов_Key';
 const changed=new Set();
 const since=new Date((moscowDay(previous||now)-1)*day).toISOString().slice(0,19);
 if(ids.length){
  const scope='('+condition(ids,analytic)+')';
  const recent=await query(reg+'_RecordType',[analytic,object,'Period'],
   scope+" and Active eq true and Period ge datetime'"+since+"' and Сумма ne 0",4000,'',0,true);
  const balances=await query(reg+'/Balance',[analytic,object,'КОплатеBalance','ОплачиваетсяBalance'],scope,4000,'',0,true);
  if(recent.length>=4000||balances.length>=4000)throw Error('short');
  for(const r of [...recent,...balances]){
   if(!ids.includes(ref(r[analytic])))throw Error('unexpected');
   if(ref(r[object])&&(r.Period||Number(r.КОплатеBalance)||Number(r.ОплачиваетсяBalance)))changed.add(ref(r[object]));
  }
 }
 const {rowCount}=await db.query(`UPDATE ut_payment_snapshots SET next_check=$1,stale=true
    WHERE next_check='infinity' AND state='paid' AND object=ANY($2::uuid[])`,[now,[...changed]]);
 return {changed:rowCount,cursor:rows.length>20?ids.at(-1):null};
}

function scanDue(now,previous){
 const h=(now.getUTCHours()+3)%24;
 return h>=1&&h<5 && (!previous||moscowDay(previous)<moscowDay(now));
}

module.exports={candidates,timing,scanDue,changedPayments};
