'use strict';

const { createHash, randomBytes } = require('node:crypto');
const { grant } = require('./membership');

// Only a deliberate confirmation backed by SMS can spend a single-use link.
// The database repeats the test on the current row after concurrent writers finish.
async function invitation(ctx, {sms, accepts}) {
  return { consumed: Number(sms === true && Number.isSafeInteger(accepts) && accepts > 0) };
}
async function attribution(ctx, {verifiedLinks}) {
  return { rewardRecipients: Number(Number.isSafeInteger(verifiedLinks) && verifiedLinks > 0) };
}
function fail(status,message) {
  throw Object.assign(new Error(message),{status});
}
function digest(token) {
  return createHash('sha256').update(token).digest();
}
function id(value) {
  if (!/^[1-9]\d{0,9}$/.test(String(value)) || Array.isArray(value) || Number(value)>2147483647) {
    fail(422,'Проверьте номер.');
  }
  return Number(value);
}
function description(value,max) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || value.length>max || value.includes('\0')) fail(422,'Проверьте текст.');
  return value.trim() || null;
}

async function member(db, req, kind) {
  const {user,iam}=req;
  if (!user || iam?.kind!==kind || iam.status!=='approved') fail(403,'Нет доступа.');
  const result=await db.query(`SELECT FROM users u JOIN iam_memberships m ON m.user_id=u.id
    JOIN iam_active a USING(user_id,kind)
    WHERE u.id=$1 AND u.access_epoch=$2 AND u.home_closed_at IS NULL AND m.kind=$3 AND m.status='approved'
      AND a.epoch=$4 AND m.revision=$5 FOR SHARE OF u,m,a`,
  [user.id,user.access_epoch,kind,iam.epoch,iam.revision]);
  if (!result.rowCount) fail(403,'Откройте кабинет заново.');
}
const activeBreeder=`SELECT FROM iam_memberships m JOIN users u ON u.id=m.user_id
    WHERE m.kind='breeder' AND m.status='approved' AND u.home_closed_at IS NULL
      AND u.role='breeder' AND NOT u.desk_guest AND NOT u.is_admin AND u.staff_login IS NULL`;
async function checkBreeder(db,owner,breeder) {
  if (Number(owner)===Number(breeder) || !(await db.query(`${activeBreeder} AND m.user_id=$1 FOR SHARE OF u,m`, [breeder])).rowCount) {
    fail(422,'Укажите другого действующего заводчика.');
  }
}
async function kidDetails(db,uid,kid) {
  const {rows:[row]}=await db.query(`SELECT o.id,o.name AS pet,o.sex,o.color,o.kennel_id,
      l.breed,l.birth_date::text AS born_on,COALESCE(d.species,k.species) AS species
    FROM offspring o JOIN site_litters l ON l.id=o.litter_id AND l.kennel_id=o.kennel_id
    JOIN kennel_sites k ON k.id=o.kennel_id
    LEFT JOIN animals d ON d.id=l.dam_id AND d.kennel_id=k.id
    WHERE o.id=$1 AND o.user_id=$2 AND k.user_id=$2 AND l.user_id=$2 FOR UPDATE OF o`,[id(kid),uid]);
  if (!row) fail(404,'Малыш не найден.');
  return row;
}
async function issue(db,uid,body) {
  const kid=body.kid ? await kidDetails(db,uid,body.kid) : {};
  const species=['cat','dog'].includes(kid.species) ? kid.species : body.species;
  if (!['dog','cat'].includes(species)) fail(422,'Выберите щенка или котёнка.');
  const product=body.product ? id(body.product) : null;
  if (product && !(await db.query('SELECT FROM products WHERE id=$1 AND active FOR SHARE',[product])).rowCount) {
    fail(422,'Выберите доступный корм.');
  }
  if (kid.id) await db.query(`UPDATE iam_invitations SET revoked_at=clock_timestamp()
    WHERE offspring_id=$1 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at<=clock_timestamp()`,[kid.id]);
  const token=randomBytes(32).toString('base64url');
  const {rows:[row]}=await db.query(`INSERT INTO iam_invitations
    (token_hash,breeder_id,offspring_id,kennel_id,species,pet,breed,born_on,color,sex,feed,product_id)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT DO NOTHING RETURNING id`,
  [digest(token),uid,kid.id,kid.kennel_id,species,kid.pet,kid.breed,kid.born_on,kid.color,kid.sex,description(body.feed,160),product]);
  if (!row) fail(409,'Приглашение для этого малыша уже есть. Непринятую ссылку можно отозвать.');
  return {uid,token,id:row.id};
}
async function revoke(db,uid,inviteId) {
  const {rows:[row]}=await db.query(`SELECT accepted_at,revoked_at FROM iam_invitations
    WHERE id=$1 AND breeder_id=$2 FOR UPDATE`,[id(inviteId),uid]);
  if (!row) fail(404,'Приглашение не найдено.');
  if (row.accepted_at || row.revoked_at) fail(409,'Ссылка уже недоступна.');
  await db.query('UPDATE iam_invitations SET revoked_at=clock_timestamp() WHERE id=$1',[inviteId]);
}

async function preview(db,token,uid) {
  if (typeof token!=='string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const {rows:[row]}=await db.query(`SELECT p.id AS pet_id, a.kind, a.epoch
    FROM iam_invitations i LEFT JOIN iam_pets p ON p.invitation_id=i.id AND p.owner_id=$2
    LEFT JOIN iam_active a ON a.user_id=p.owner_id
    WHERE token_hash=$1 AND ((p.id IS NOT NULL AND EXISTS
      (SELECT FROM iam_memberships m WHERE m.user_id=p.owner_id AND m.kind='owner' AND m.status='approved')) OR
      (accepted_at IS NULL AND revoked_at IS NULL AND expires_at>clock_timestamp() AND EXISTS
      (${activeBreeder} AND m.user_id=i.breeder_id)))`,
  [digest(token),uid]);
  return row;
}
function freshProof(req) {
  const proof=req.session.iamProof;
  return !!req.user && proof?.uid===req.user.id && proof.phone===req.user.phone &&
    proof.epoch===req.user.access_epoch && Number.isFinite(proof.until) && proof.until>Date.now();
}
async function accept(db,req) {
  const {user,session,body}=req;
  if (!user || !session.iamInvite || !session.iamIntent || session.iamIntent!==body.intent ||
      body.confirm!=='yes' || !freshProof(req)) fail(403,'Подтвердите телефон и откройте приглашение заново.');
  const {rows:[inv]}=await db.query(`SELECT * FROM iam_invitations WHERE token_hash=$1
    AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at>clock_timestamp() FOR UPDATE`,[digest(session.iamInvite)]);
  if (!inv) fail(409,'Ссылка недоступна.');
  if (inv.breeder_id===user.id) fail(403,'Своё приглашение принять нельзя.');
  const active=await db.query(`SELECT FROM users WHERE id=$1 AND access_epoch=$2 AND phone IS NOT NULL
    AND home_closed_at IS NULL AND NOT desk_guest AND NOT is_admin AND role='breeder' FOR UPDATE`,[user.id,user.access_epoch]);
  if (!active.rowCount) fail(403,'Войдите заново.');
  await checkBreeder(db,user.id,inv.breeder_id);
  if (!(await invitation({tx:db},{sms:freshProof(req),accepts:1})).consumed) fail(403,'Подтвердите телефон ещё раз.');
  const taken=await db.query(`UPDATE iam_invitations SET accepted_by=$2,accepted_at=stamp.at
    FROM (SELECT clock_timestamp() AS at) stamp WHERE id=$1 AND expires_at>stamp.at
      AND accepted_at IS NULL AND revoked_at IS NULL`,[inv.id,user.id]);
  if (!taken.rowCount) fail(409,'Ссылка недоступна.');
  await grant(db,user.id,'owner','invite');
  await db.query(`INSERT INTO iam_active(user_id,kind) VALUES ($1,'owner')
    ON CONFLICT(user_id) DO UPDATE SET kind='owner',epoch=iam_active.epoch+1 WHERE iam_active.kind<>'owner'`,[user.id]);
  const {rows:[pet]}=await db.query(`INSERT INTO iam_pets(owner_id,invitation_id,breeder_id,species,pet,breed,born)
    SELECT $1,id,breeder_id,species,pet,breed,born_on FROM iam_invitations WHERE id=$2 RETURNING *`,[user.id,inv.id]);
  await assignFirst(db,pet);
  const {rowCount}=await db.query('SELECT FROM iam_pets WHERE owner_id=$1 AND id<>$2 LIMIT 1',[user.id,pet.id]);
  return {pet:pet.id, first:!rowCount, product:inv.product_id};
}

async function assignFirst(db,pet) {
  if (!(await attribution({tx:db},{verifiedLinks:pet.breeder_id ? 1 : 0})).rewardRecipients) return;
  await db.query(`INSERT INTO iam_attribution(owner_id,pet_id,breeder_id)
    VALUES ($1,$2,$3) ON CONFLICT(owner_id) DO NOTHING`,[pet.owner_id,pet.id,pet.breeder_id]);
}
// Called inside the application decision transaction. Free text never establishes a recipient.
async function linkApplication(db,ownerId,breederId,details) {
  if (breederId!=null) await checkBreeder(db,ownerId,id(breederId));
  const {rows:[pet]}=await db.query(`INSERT INTO iam_pets(owner_id,breeder_id,claimed_kennel,species,pet,breed,age)
    VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING RETURNING *`,
  [ownerId,breederId,details.kennel,details.species,details.pet,details.breed,details.age]);
  if (pet) await assignFirst(db,pet);
  return pet;
}

async function report(db,uid,petId,body) {
  const reason=description(body.reason,500);
  if (!reason) fail(422,'Расскажите, что указано неверно.');
  // Match resolve and LED lock order so a concurrent credit sees a committed decision or hold.
  await db.query('SELECT FROM users WHERE id=$1 FOR NO KEY UPDATE',[uid]);
  const {rows:[pet]}=await db.query('SELECT * FROM iam_pets WHERE id=$1 AND owner_id=$2 FOR UPDATE',[id(petId),uid]);
  if (!pet) fail(404,'Питомец не найден.');
  await db.query(`INSERT INTO iam_attribution_cases(pet_id,reason,previous_breeder)
    VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [pet.id,reason,pet.breeder_id]);
}
async function resolve(db,lead,caseId,body) {
  const reason=description(body.reason,500);
  if (!reason) fail(422,'Укажите основание решения.');
  // Serialize removal and reassignment with any new invitation for the same owner.
  await db.query(`SELECT FROM users WHERE id=(
      SELECT p.owner_id FROM iam_attribution_cases c JOIN iam_pets p ON p.id=c.pet_id WHERE c.id=$1
    ) FOR NO KEY UPDATE`,[id(caseId)]);
  const {rows:[row]}=await db.query(`SELECT c.resolved_at,p.id,p.owner_id FROM iam_attribution_cases c
    JOIN iam_pets p ON p.id=c.pet_id WHERE c.id=$1 FOR UPDATE OF c,p`,[id(caseId)]);
  if (!row) fail(404,'Обращение не найдено.');
  if (row.resolved_at) fail(409,'Решение уже сохранено.');
  const breeder=body.breeder==='none' ? null : id(body.breeder);
  if (breeder) await checkBreeder(db,row.owner_id,breeder);
  // Replace a mistaken first link without touching the owner's access, balance or orders.
  if (!breeder) await db.query('DELETE FROM iam_attribution WHERE pet_id=$1',[row.id]);
  const {rows:[pet]}=await db.query(`UPDATE iam_pets SET breeder_id=$2,revision=revision+1,claimed_kennel=NULL
    WHERE id=$1 RETURNING *`,[row.id,breeder]);
  if (breeder) await assignFirst(db,pet);
  else await db.query(`INSERT INTO iam_attribution(owner_id,pet_id,breeder_id)
    SELECT owner_id,id,breeder_id FROM iam_pets WHERE owner_id=$1 AND breeder_id IS NOT NULL
    ORDER BY id LIMIT 1 ON CONFLICT(owner_id) DO NOTHING`,[row.owner_id]);
  await db.query(`UPDATE iam_attribution_cases SET resolved_at=clock_timestamp(),resolved_by=$2,
    decision=$3,new_breeder=$4 WHERE id=$1`,[caseId,lead.id,reason,breeder]);
  if(breeder)await require('./led').reconcileAttribution(db,id(caseId));
}
module.exports={invitation, attribution, member, issue, revoke, kidDetails, preview, freshProof, accept, linkApplication, report, resolve};
