'use strict';
const {one,list,check}=require('./home');
const {normPhone,phoneSearch}=require('../../input');
const {mobile,hash}=require('../../phones');
const {activeStatusSql}=require('../archiveStatus');
const otp=require('./identityOtp');
const limit=20;
const params=req=>[req.user.id,req.user.access_epoch,req.iam.epoch,req.iam.revision];
const valid=(req,s)=>s&&s.uid===req.user.id&&s.epoch===req.user.access_epoch&&s.role===req.iam.epoch&&s.revision===req.iam.revision;
const stale='Запрос устарел. Подтвердите телефон заново.';
const manual='Не удалось однозначно проверить номер. Обратитесь к менеджеру клуба.';

// A reviewed primary/additional pair is the only evidence for adding a new
// number. Co-occurrence, delivery, service, pending and separate never suffice.
// Re-evaluate that evidence at challenge creation, verification and every read.
const pair=(except='NULL')=>`SELECT g.id FROM archive_groups g
  JOIN archive_contacts a ON a.phone=u.phone AND a.disposition='customer' AND NOT a.suspect
  JOIN archive_contacts c ON c.phone=v.phone AND c.disposition='customer' AND NOT c.suspect
  WHERE g.phones @> ARRAY[u.phone,v.phone] AND g.reviewed_at IS NOT NULL
    AND u.phone<>v.phone AND (g.roles->>u.phone,g.roles->>v.phone) IN (('primary','additional'),('additional','primary'))
    AND NOT EXISTS(SELECT FROM unnest(g.phones) n WHERE n NOT IN (u.phone,v.phone)
      AND coalesce(g.roles->>n,'pending') NOT IN ('delivery','service'))
    AND EXISTS(SELECT FROM archive_orders o WHERE o.group_id=g.id AND o.phones=g.phones
      AND o.posted AND o.total>0 AND o.status ~ '[^[:space:]]' AND ${activeStatusSql('o.status')}
      AND NOT (o.data?'redacted') AND NOT coalesce((o.data->'service') ?| ARRAY[u.phone,v.phone],false))
    AND NOT EXISTS(SELECT FROM users x WHERE x.id<>u.id AND (x.desk_contact_id IN (a.id,c.id)
      OR x.phone IN (u.phone,v.phone,substr(u.phone,2),substr(v.phone,2))))
    AND NOT EXISTS(SELECT FROM iam_retired_phones r WHERE r.phone IN (u.phone,v.phone))
    AND NOT EXISTS(SELECT FROM iam_identity_cases x WHERE x.decision IS NULL AND x.id IS DISTINCT FROM ${except}
      AND (x.phone IN (u.phone,v.phone) OR (x.old_phone IN (u.phone,v.phone) AND x.archive_group_id IS NULL)))
    AND NOT EXISTS(SELECT FROM archive_groups h WHERE h.phones @> ARRAY[v.phone] AND h.id<>g.id AND
      (h.reviewed_at IS NULL OR coalesce(h.roles->>v.phone,'pending') NOT IN ('primary','additional')
        OR (h.roles->>v.phone='additional' AND (h.roles->>u.phone IS DISTINCT FROM 'primary'
          OR EXISTS(SELECT FROM unnest(h.phones) n WHERE n<>u.phone AND h.roles->>n='primary')))))`;
const binding=`SELECT v.phone, v.phone=u.phone AS login FROM (
    SELECT phone,uid,main,NULL::int AS archive_group_id FROM verified_phones WHERE uid=$1
    UNION ALL
    SELECT i.phone,i.user_id,false,i.archive_group_id FROM iam_identity_cases i JOIN users owner
      ON owner.id=i.user_id AND owner.phone=i.old_phone
    WHERE i.user_id=$1 AND i.reason='archive' AND i.archive_group_id IS NOT NULL
      AND i.decision='retain' AND i.reviewed_by IS NOT NULL AND i.reviewed_at IS NOT NULL
      AND NOT EXISTS(SELECT FROM verified_phones p WHERE p.phone=i.phone)
  ) v JOIN users u ON u.id=v.uid
  JOIN iam_active a ON a.user_id=u.id AND a.kind='breeder'
  JOIN iam_memberships m ON m.user_id=a.user_id AND m.kind=a.kind AND m.status='approved'
  WHERE v.uid=$1 AND u.access_epoch=$2 AND u.home_closed_at IS NULL AND a.epoch=$3 AND m.revision=$4
    AND u.role='breeder' AND NOT u.desk_guest AND NOT u.is_admin AND u.staff_login IS NULL
    AND NOT EXISTS(SELECT FROM users x WHERE x.id<>u.id AND (x.phone IN (v.phone,substr(v.phone,2))
      OR x.desk_contact_id IN (SELECT id FROM archive_contacts WHERE phone=v.phone)))
    AND NOT EXISTS(SELECT FROM iam_retired_phones p WHERE p.phone=v.phone)
    AND NOT EXISTS(SELECT FROM iam_identity_cases c WHERE c.decision IS NULL AND
      (c.phone=v.phone OR (c.old_phone=v.phone AND c.archive_group_id IS NULL)))
    AND (v.archive_group_id IS NULL OR (EXISTS(SELECT FROM verified_phones own WHERE own.uid=u.id AND own.phone=u.phone)
      AND EXISTS(${pair()} AND g.id=v.archive_group_id)))
  ORDER BY v.main DESC,v.phone`;
const anchor=(numbers,s)=>numbers.some(r=>r.login&&r.phone===s.phone);
async function candidate(db,uid,phone,except=null){
  check(mobile(phone),manual,409);
  const row=await one(db,`SELECT linked.id FROM users u CROSS JOIN (SELECT $2::text AS phone) v
    JOIN LATERAL (${pair('$3::int')} ORDER BY g.id LIMIT 1 FOR SHARE OF g,a,c) linked ON true
    WHERE u.id=$1 AND NOT EXISTS(SELECT FROM verified_phones p WHERE p.phone=v.phone)
      AND NOT EXISTS(SELECT FROM iam_identity_cases i WHERE i.reason='archive' AND i.archive_group_id IS NOT NULL
        AND (i.phone=v.phone AND i.decision='retain' OR i.user_id=u.id AND i.decision IS NULL AND i.id IS DISTINCT FROM $3))`,[uid,phone,except]);
  check(row,manual,409);
  return row.id;
}
// Called inside identity.review with the phone lock and the case row locked.
async function approveLink(db,item){
  const user=await one(db,`SELECT u.id FROM users u JOIN verified_phones p ON p.uid=u.id AND p.phone=u.phone
    JOIN iam_memberships m ON m.user_id=u.id AND m.kind='breeder' AND m.status='approved'
    WHERE u.id=$1 AND u.access_epoch=$2 AND u.phone=$3 AND u.home_closed_at IS NULL AND u.role='breeder'
      AND NOT u.is_admin AND NOT u.desk_guest AND u.staff_login IS NULL
      AND $4::timestamptz>now()-interval '24 hours' FOR SHARE OF u,m,p`,[item.user_id,item.access_epoch,item.old_phone,item.created]);
  if(!user)return false;
  try{return await candidate(db,user.id,item.phone,item.id)===item.archive_group_id;}
  catch(e){if(e.homeStatus===409)return false;throw e;}
}
async function verifyNumber(db,req){
  await db.query('SELECT pg_advisory_xact_lock(915337)');
  const numbers=await list(db,binding,params(req));
  const ctx={sid:req.sessionID,ip:req.ip},b=req.body,s=req.session.clubArchive;
  if(b.action==='send'||b.action==='link'){
    let phone,adding;
    if(b.action==='link'){
      check(valid(req,s)&&s.until>Date.now()&&anchor(numbers,s)&&b.consent==='yes',stale,409);
      phone=typeof b.phone==='string'&&b.phone.length<=40&&phoneSearch(b.phone)&&normPhone(b.phone);
      const group=await candidate(db,req.user.id,phone);
      adding={group,login:s.phone,until:s.until};
    }else{
      phone=numbers.find((_,i)=>String(i)===b.index)?.phone;
      check(mobile(phone),'Проверьте номер.',403);
    }
    const r=await otp.issue(db,ctx,phone,adding?'history_add':'history',req.user);
    if(r.step)Object.assign(r.step,{uid:req.user.id,epoch:req.user.access_epoch,role:req.iam.epoch,revision:req.iam.revision,adding});
    return r;
  }
  check(b.action==='verify'&&valid(req,s)&&!s.until&&String(s.id)===b.challenge,stale,409);
  if(s.adding){
    check(s.adding.until>Date.now()&&numbers.some(r=>r.login&&r.phone===s.adding.login)&&
      await candidate(db,req.user.id,s.phone)===s.adding.group,stale,409);
  }else check(numbers.some(r=>r.phone===s.phone),stale,409);
  const r=await otp.verify(db,ctx,s,b.code);
  if(!r.challenge)return r;
  const proof=await otp.consume(db,ctx,s);
  check(proof&&proof.uid===req.user.id&&proof.access_epoch===req.user.access_epoch,stale,409);
  if(s.adding){
    check((await db.query(`INSERT INTO iam_identity_cases(reason,user_id,access_epoch,phone,old_phone,archive_group_id)
      VALUES('archive',$1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
      [req.user.id,req.user.access_epoch,s.phone,s.adding.login,s.adding.group])).rowCount===1,manual,409);
    return {step:null};
  }
  return {step:{...s,adding:null,until:Date.now()+15*60000}};
}
const token=(s,key)=>key+'.'+hash(['archive-page',s.id,s.uid,s.phone,key].join('|'));
async function history(db,req){
  const numbers=await list(db,binding,params(req));
  const s=req.session.clubArchive;
  const pending=await one(db,`SELECT id FROM iam_identity_cases WHERE user_id=$1 AND reason='archive'
    AND archive_group_id IS NOT NULL AND decision IS NULL`,[req.user.id]);
  const view={numbers,rows:[],pending};
  if(!valid(req,s))return view;
  if(!s.until){
    if(s.adding?s.adding.until>Date.now()&&numbers.some(r=>r.login&&r.phone===s.adding.login):
      numbers.some(r=>r.phone===s.phone))view.challenge=s;
    return view;
  }
  if(s.until<=Date.now()||!numbers.some(r=>r.phone===s.phone))return view;
  view.unlocked=true;
  view.canLink=!pending&&anchor(numbers,s);
  const after=req.query.after;
  let date=null,id=null;
  if(after!==undefined){
    const key=typeof after==='string'&&after.length<=180&&after.split('.')[0];
    check(key&&token(s,key)===after,'Откройте архив с первой страницы.',400);
    [date,id]=JSON.parse(Buffer.from(key,'base64url').toString());
    view.after=true;
  }
  // Keyset by database timestamp, retaining microseconds on equal dates.
  // Recheck active owner, phone and role in the same statement as the orders.
  const rows=await list(db,`SELECT o.id,o.num,o.ordered,o.ordered::text AS stamp,o.total,
    (SELECT jsonb_agg(jsonb_build_object('name',l->>'name','qty',l->>'qty'))
      FROM jsonb_array_elements(o.data->'lines') l WHERE l->>'cancelled'='false') AS items
    FROM archive_orders o JOIN archive_contacts c ON c.phone=$5 AND c.disposition='customer' AND NOT c.suspect
    LEFT JOIN archive_groups g ON g.id=o.group_id
    WHERE o.phones @> ARRAY[$5::text] AND o.posted AND o.total>0 AND o.status ~ '[^[:space:]]' AND ${activeStatusSql('o.status')}
      AND NOT (o.data ? 'redacted') AND NOT coalesce((o.data->'service') ? $5,false)
      AND ((o.group_id IS NULL AND cardinality(o.phones)=1) OR (g.reviewed_at IS NOT NULL AND g.phones=o.phones
        AND g.roles->>$5='primary' AND (SELECT count(*) FROM unnest(o.phones) n WHERE g.roles->>n='primary')=1
        AND NOT EXISTS(SELECT FROM unnest(o.phones) n WHERE coalesce(g.roles->>n,'pending')
          NOT IN ('primary','additional','delivery','service'))))
      AND NOT EXISTS(SELECT FROM ut_orders ut WHERE lower(ut.job->>'ref')=o.ref::text)
      AND EXISTS(SELECT FROM (${binding}) verified WHERE verified.phone=$5)
      AND ($6::timestamp IS NULL OR (o.ordered,o.id)<($6::timestamp,$7::int))
    ORDER BY o.ordered DESC,o.id DESC LIMIT $8`,[...params(req),s.phone,date,id,limit+1]);
  view.rows=rows.slice(0,limit);
  if(rows.length>limit){
    const last=view.rows.at(-1);
    view.next=token(s,Buffer.from(JSON.stringify([last.stamp,last.id])).toString('base64url'));
  }
  return view;
}
module.exports={history,verifyNumber,approveLink};
