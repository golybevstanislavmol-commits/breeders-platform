'use strict';

const {randomUUID} = require('node:crypto');
const {activeStatusSql} = require('../archiveStatus');
const {clearAttempts} = require('../../authSecurity');
const otp = require('./identityOtp');

async function identity(ctx, {verified,phoneReused,uniqueBuyer}) {
  return {showArchive:verified===true && uniqueBuyer===true && !phoneReused};
}
async function archive(ctx, input) {
  const access = await identity(ctx,input);
  return {requiresReview:!access.showArchive || !(input.retail || input.guestProof)};
}

async function phoneBlocked(db, phone) {
  return (await db.query(`SELECT FROM iam_identity_cases
    WHERE phone=$1 AND reason='dispute' AND decision IS NULL`,[phone])).rowCount>0;
}

async function openCase(db, reason, phone, user, oldPhone) {
  await db.query(`INSERT INTO iam_identity_cases(reason,phone,user_id,access_epoch,old_phone)
    VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,[reason,phone,user?.id,user?.access_epoch,oldPhone]);
  return {review:true};
}

async function login(db, phone) {
  const {rows:[u]} = await db.query(`SELECT u.*,
    EXISTS(SELECT FROM verified_phones v WHERE v.uid=u.id AND v.phone=u.phone) AS verified
    FROM users u WHERE u.phone=$1 AND NOT u.desk_guest FOR UPDATE`,[phone]);
  return u;
}
const buyer = u => u && !u.home_closed_at && u.role==='breeder' && !u.is_admin && !u.desk_guest && !u.staff_login;
const current = (u,proof) => buyer(u) && u.id===proof.uid && u.access_epoch===proof.access_epoch;
const unavailable = {status:409,error:'Нужно уточнить данные. Обратитесь в отдел клуба.'};

async function occupied(db, phone, uid) {
  return (await db.query(`SELECT FROM users WHERE phone IN ($1,substr($1,2)) AND id IS DISTINCT FROM $2
    UNION ALL SELECT FROM verified_phones WHERE phone=$1 AND uid IS DISTINCT FROM $2
    UNION ALL SELECT FROM iam_identity_cases WHERE phone=$1 AND reason='dispute' AND decision IS NULL`,
    [phone,uid])).rowCount>0;
}

// Password verification is done by the caller. Recheck the SMS-bound login
// under the phone lock, including any change while bcrypt was running.
async function afterPassword(db, user, proof) {
  if (!proof || !user?.phone || proof.uid!==user.id || proof.phone!==user.phone ||
      proof.epoch!==user.access_epoch || !Number.isSafeInteger(proof.until) || proof.until<=Date.now()) return false;
  await db.query('SELECT pg_advisory_xact_lock(915337)');
  const account = await login(db,proof.phone);
  if (!buyer(account) || account.id!==proof.uid || account.access_epoch!==proof.epoch ||
      await occupied(db,proof.phone,proof.uid) || proof.until<=Date.now()) return false;
  // An explicitly chosen main number can differ from the login.
  const saved = await db.query(`INSERT INTO verified_phones(phone,uid,main)
    VALUES($1,$2,NOT EXISTS(SELECT FROM verified_phones WHERE uid=$2 AND main AND phone<>$1))
    ON CONFLICT(phone) DO UPDATE SET verified_at=now(),main=EXCLUDED.main
    WHERE verified_phones.uid=EXCLUDED.uid`,[proof.phone,proof.uid]);
  return saved.rowCount===1;
}

// Raw comment matches alone are never evidence. Require a reviewed customer,
// a posted transaction with active lines and exactly one primary buyer.
async function lookup(db, phone, returningId) {
  if ((await db.query('SELECT FROM iam_retired_phones WHERE phone=$1',[phone])).rowCount) {
    return await occupied(db,phone) ? {review:true} : {fresh:true};
  }
  const {rows:[contact]} = await db.query('SELECT * FROM archive_contacts WHERE phone=$1 FOR SHARE',[phone]);
  const {rows:users} = await db.query(`SELECT * FROM users WHERE phone IN ($1,substr($1,2))
    OR desk_contact_id=$2 OR id IN (SELECT uid FROM verified_phones WHERE phone=$1)
    ORDER BY id FOR UPDATE`,[phone,contact?.id]);
  const {rows:[history]} = await db.query(`SELECT
    EXISTS(SELECT FROM iam_identity_cases WHERE phone=$1 AND reason='archive' AND decision IS NULL) AS pending`,[phone]);
  if (history.pending) return {review:true};
  // A returning account has already passed password and verified main phone
  // checks. It must be the only linked row. Do not attach a second card.
  if (returningId && (users.length!==1 || users[0].id!==returningId || !buyer(users[0]) ||
      users[0].desk_contact_id && users[0].desk_contact_id!==contact?.id)) return {review:true};
  const guest = returningId ? null : users[0];
  if (users.length>1 || (guest && (!guest.desk_guest || guest.password_hash!=='!' ||
      guest.role!=='breeder' || guest.is_admin || guest.home_closed_at || guest.phone!==phone.slice(1) ||
      guest.desk_contact_id!==(contact?.id ?? null)))) return {review:true};
  if (contact && (contact.suspect || contact.disposition!=='customer')) return {review:true};
  if (contact) {
    const {rows:orders} = await db.query(`SELECT o.id,
        ((o.group_id IS NULL AND o.phones=ARRAY[$1]) OR (g.phones=o.phones AND g.roles->>$1='primary'
          AND (SELECT count(*) FROM jsonb_each_text(g.roles) WHERE value='primary')=1
          AND NOT EXISTS(SELECT FROM unnest(o.phones) n WHERE coalesce(g.roles->>n,'pending')
            NOT IN ('primary','additional','delivery','service')))) AS primary_buyer,
        o.posted AND o.total>0 AND o.status ~ '[^[:space:]]' AND ${activeStatusSql('o.status')}
          AND NOT (o.data ? 'redacted') AND NOT coalesce((o.data->'service') ? $1,false)
          AND EXISTS (SELECT FROM jsonb_array_elements(o.data->'lines') l
            WHERE (l->>'qty')::numeric>0 AND (l->>'cancelled') IS DISTINCT FROM 'true')
          AND NOT EXISTS(SELECT FROM ut_orders ut WHERE lower(ut.job->>'ref')=o.ref::text) AS eligible
      FROM archive_orders o LEFT JOIN archive_groups g ON g.id=o.group_id
      WHERE o.phones @> ARRAY[$1] FOR SHARE OF o`,[phone]);
    if (!orders.some(o=>o.eligible) || orders.some(o=>!o.primary_buyer)) return {review:true};
  }
  if (guest) {
    const hasOrders = await db.query(`SELECT FROM orders WHERE user_id=$1 AND status='delivered' AND total>0
      AND created_by IS NOT NULL AND coalesce(details->>'kind','breeder')='breeder' LIMIT 1 FOR SHARE`,[guest.id]);
    if (!hasOrders.rowCount) return {review:true};
    return {guest,contact};
  }
  return contact ? {contact} : {fresh:true};
}

// Called under the same phone and account locks as restoreLegacy(). An
// archive match grants membership only, never a transfer of data or balances.
async function retailMember(db,user) {
  const {contact}=await lookup(db,user.phone,user.id);
  if (!contact) return false;
  const subject=user.desk_contact_id?'c'+contact.id:'u'+user.id;
  const assigned=await db.query('SELECT manager FROM analytics_actions WHERE subject=$1 ORDER BY id DESC LIMIT 1',[subject]);
  if(!assigned.rows[0]?.manager)await openCase(db,'assign',user.phone,user);
  return true;
}

async function register(db, step, proof, input) {
  const {phone} = proof;
  const match = await lookup(db,phone);
  if (match.review) return openCase(db,'archive',phone);
  const {guest,contact} = match;
  if (step.guestId!==guest?.id || step.contactId!==contact?.id) return otp.stale;
  let user;
  if (guest || contact) {
    const order = guest && typeof input.order==='string' && /^[1-9]\d{0,9}$/.test(input.order)
      && (await db.query(`SELECT FROM orders WHERE id=$1::bigint AND user_id=$2
        AND status='delivered' AND total>0 AND created_by IS NOT NULL AND coalesce(details->>'kind','breeder')='breeder' FOR SHARE`,[input.order,guest.id])).rowCount>0;
    const guestProof = order && input.name.toLowerCase()===guest.name.trim().toLowerCase();
    const decision = await archive({tx:db},{verified:true,uniqueBuyer:true,retail:!!contact && !guest,guestProof});
    if (decision.requiresReview) return openCase(db,'archive',phone);
  }
  if (guest) {
    // Keep the original subject and its assigned manager. Never copy orders,
    // addresses or points from a different subject.
    user = (await db.query(`UPDATE users SET desk_guest=false,phone=$1,password_hash=$2
      WHERE id=$3 AND desk_guest RETURNING id,phone,access_epoch`,[phone,input.hash,guest.id])).rows[0];
  } else {
    user = (await db.query(`INSERT INTO users(phone,name,password_hash,referral_code,source,desk_contact_id)
      VALUES($1,$2,$3,$4,'iam',$5) RETURNING id,phone,access_epoch`,
      [phone,input.name,input.hash,randomUUID(),contact?.id])).rows[0];
  }
  await db.query('INSERT INTO verified_phones(phone,uid,main) VALUES($1,$2,true)',[phone,user.id]);
  await clearAttempts(db,phone);
  if (!guest && !contact && step.stage==='breeder' && step.referrer?.until>Date.now()) {
    await db.query(`UPDATE users u SET referred_by=m.user_id FROM iam_memberships m JOIN users sender
      ON sender.id=m.user_id AND sender.home_closed_at IS NULL AND NOT sender.desk_guest
      WHERE m.user_id=$1 AND m.kind='breeder' AND m.status='approved' AND u.id=$2 AND u.id<>m.user_id
      AND u.referred_by IS NULL AND u.desk_contact_id IS NULL`,[step.referrer.id,user.id]);
  }
  let approved = false;
  if (guest || contact) {
    await db.query(`INSERT INTO iam_memberships(user_id,kind,status,basis)
      VALUES($1,'breeder','approved','archive') ON CONFLICT DO NOTHING`,[user.id]);
    approved = (await db.query(`SELECT FROM iam_memberships
      WHERE user_id=$1 AND kind='breeder' AND status='approved'`,[user.id])).rowCount===1;
    const subject = contact ? 'c'+contact.id : 'u'+user.id;
    const assigned = await db.query(`SELECT manager FROM analytics_actions WHERE subject=$1 ORDER BY id DESC LIMIT 1`,[subject]);
    if (!assigned.rows[0]?.manager) await openCase(db,'assign',phone,user);
  }
  return {user,approved,proofUntil:step.proofUntil};
}

async function replaceNumber(db, user, phone) {
  if (await occupied(db,phone,user.id)) return unavailable;
  await db.query('DELETE FROM verified_phones WHERE uid=$1 AND phone=$2',[user.id,user.phone]);
  await db.query('UPDATE verified_phones SET main=false WHERE uid=$1 AND main',[user.id]);
  await db.query(`INSERT INTO verified_phones(phone,uid,main) VALUES($1,$2,true)
    ON CONFLICT(phone) DO UPDATE SET main=true,verified_at=now() WHERE verified_phones.uid=$2`,[phone,user.id]);
  const {rows:[updated]} = await db.query('UPDATE users SET phone=$2 WHERE id=$1 RETURNING id,phone,access_epoch',[user.id,phone]);
  await db.query('INSERT INTO iam_retired_phones(phone) VALUES($1) ON CONFLICT DO NOTHING',[user.phone]);
  await otp.invalidate(db,user.phone);
  await otp.invalidate(db,phone);
  await clearAttempts(db,phone);
  return {user:updated};
}

async function review(db, actor, {id, action, evidence, channel}) {
  await db.query('SELECT pg_advisory_xact_lock(915337)');
  const lead = await db.query(`SELECT FROM users WHERE id=$1 AND access_epoch=$2
    AND role='lead_manager' AND NOT is_admin AND NOT desk_guest FOR SHARE`,[actor.id,actor.access_epoch]);
  if (!lead.rowCount) return {status:403};
  const item = (await db.query('SELECT * FROM iam_identity_cases WHERE id=$1::bigint AND decision IS NULL FOR UPDATE',[id])).rows[0];
  if (!item) return {status:409};
  if (item.reason==='archive' && item.archive_group_id!=null) {
    if (!['retain','close'].includes(action)) return {status:422};
    if ((await db.query('SELECT FROM iam_absences WHERE manager_id=$1 AND until_at>now()',[actor.id])).rowCount) return {status:403};
    if (action==='retain' && !await require('./archiveHistory').approveLink(db,item)) return unavailable;
  } else if (item.reason==='dispute') {
    if (!['retain','release'].includes(action)) return {status:422};
    const u = await login(db,item.phone);
    if (item.user_id!== (u?.id ?? null) || (u && (!buyer(u) || u.access_epoch!==item.access_epoch))) return unavailable;
    if (action==='release') await db.query('INSERT INTO iam_retired_phones(phone) VALUES($1) ON CONFLICT DO NOTHING',[item.phone]);
    if (action==='release' && u) {
      // Retire the disputed credential while keeping the entire former account
      // separate. Only a newly verified registration can use the released phone.
      await db.query('DELETE FROM verified_phones WHERE phone=$1 AND uid=$2',[item.phone,u.id]);
      await db.query(`UPDATE users SET phone='retired:'||id||':'||$2::text WHERE id=$1`,[u.id,item.id]);
    }
    await otp.invalidate(db,item.phone);
  } else if (item.reason==='archive' && action==='release') {
    // Only allow an unrelated application. Never transfer an existing
    // credential, guest card, order or membership through this review.
    if (await occupied(db,item.phone) || (await db.query(`SELECT FROM users u JOIN archive_contacts c
      ON u.desk_contact_id=c.id WHERE c.phone=$1 FOR SHARE`,[item.phone])).rowCount) return unavailable;
    await db.query('INSERT INTO iam_retired_phones(phone) VALUES($1) ON CONFLICT DO NOTHING',[item.phone]);
    await otp.invalidate(db,item.phone);
  } else if (item.reason==='lost' && action==='change') {
    const u = await login(db,item.old_phone);
    if (!buyer(u) || !u.verified || item.user_id!==u.id || item.access_epoch!==u.access_epoch ||
        await phoneBlocked(db,u.phone) || !channel || [item.phone,item.old_phone].includes(channel)) return unavailable;
    const verified = await db.query(`SELECT FROM verified_phones WHERE uid=$1 AND phone=$2
      AND verified_at<$3 AND $3::timestamptz > now()-interval '24 hours' FOR SHARE`,[u.id,channel,item.created]);
    if (!verified.rowCount) return unavailable;
    const changed = await replaceNumber(db,u,item.phone);
    if (!changed.user) return changed;
  } else if (action!=='close') return {status:422};
  await db.query(`UPDATE iam_identity_cases SET decision=$1, reviewed_by=$2, reviewed_at=now(), evidence=$3
    WHERE id=$4`,[action,actor.id,evidence,item.id]);
  return {done:true};
}

async function afterCode(db, ctx, step, proof) {
  const {phone,stage} = step;
  const u = await login(db,phone);
  if (stage==='lost') {
    const prior = await login(db,step.oldPhone);
    return openCase(db,'lost',phone,buyer(prior) && prior.verified ? prior : null,step.oldPhone);
  }
  if (await phoneBlocked(db,phone)) return {review:true};
  if (stage==='dispute') {
    if (u && !buyer(u)) return unavailable;
    if (u) {
      const {rows:[revoked]} = await db.query('UPDATE users SET staff_epoch=staff_epoch+1 WHERE id=$1 RETURNING id,phone,access_epoch',[u.id]);
      return openCase(db,'dispute',phone,revoked);
    }
    return openCase(db,'dispute',phone);
  }
  if (stage==='old' || stage==='new') {
    const actor = await login(db,ctx.actor.phone);
    if (!current(actor,proof) || actor.id!==ctx.actor.id || ctx.actor.access_epoch!==actor.access_epoch ||
        !actor.verified || await phoneBlocked(db,actor.phone)) return unavailable;
    if (stage==='old') {
      if (actor.phone!==phone) return unavailable;
      const issued = await otp.issue(db,ctx,step.newPhone,'new',actor);
      if (issued.error) return issued;
      issued.step.previous = step;
      return issued;
    }
    if (!await otp.consume(db,ctx,step.previous)) return otp.stale;
    return replaceNumber(db,actor,phone);
  }
  if (stage==='reset') {
    if (!u?.verified || !current(u,proof)) return {help:true};
  } else if (ctx.actor) {
    if (stage!=='invite' || !current(u,proof) || ctx.actor.id!==u.id || ctx.actor.access_epoch!==u.access_epoch) return unavailable;
    return {user:u};
  } else if (u) {
    if (!buyer(u)) return {help:true};
    if (!current(u,proof)) return otp.stale;
    return {login:true,user:u};
  } else {
    if (proof.uid) return otp.stale;
    const match = await lookup(db,phone);
    if (match.review) return openCase(db,'archive',phone);
    step = {...step,guestId:match.guest?.id,contactId:match.contact?.id};
  }
  return {step:{...step,verified:true,proofUntil:Date.now()+300000}};
}

async function command(db, ctx, step, input) {
  await db.query('SELECT pg_advisory_xact_lock(915337)');
  const {action,stage} = input;
  if (action==='support') {
    await otp.cancel(db,ctx,step);
    return openCase(db,'sms',step.phone);
  }
  if (action==='change') {
    await otp.cancel(db,ctx,step);
    return {clear:true};
  }
  if (action==='send' || action==='resend') {
    const phone = action==='send' ? input.phone : step.phone;
    const mode = action==='send' ? stage : step.stage;
    const bindLogin = ['reset','breeder','owner','returning','invite'].includes(mode);
    const u = bindLogin ? await login(db,phone) : ctx.actor;
    const issued = await otp.issue(db,ctx,phone,mode,u);
    if (issued.error) return issued;
    return {step:{...issued.step,referrer:action==='send'?ctx.referrer:step.referrer,oldPhone:input.oldPhone ?? step?.oldPhone,newPhone:input.newPhone ?? step?.newPhone,
      previous:step?.previous}};
  }
  if (action==='verify') {
    const result = await otp.verify(db,ctx,step,input.code);
    if (!result.challenge) return result;
    return afterCode(db,ctx,step,result.challenge);
  }
  if (action!=='complete') return otp.stale;
  const proof = await otp.consume(db,ctx,step);
  if (!proof || await phoneBlocked(db,proof.phone)) return otp.stale;
  if (stage==='reset') {
    const u = await login(db,proof.phone);
    if (!current(u,proof) || !u.verified) return otp.stale;
    await db.query('UPDATE users SET password_hash=$1 WHERE id=$2',[input.hash,u.id]);
    await clearAttempts(db,proof.phone);
    return {reset:true};
  }
  return register(db,step,proof,input);
}

module.exports = {identity,archive,retailMember,phoneBlocked,afterPassword,review,command};
