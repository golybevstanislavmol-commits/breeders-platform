const safeTarget = path => typeof path === 'string' &&
  /^\/app\/(?:product|promo)\/[1-9]\d{0,9}$/.test(path) && Number(path.split('/').pop()) <= 2147483647 ? path : null;

// Unlike a product, an order can be retained only for the next login.
// Never store it on an application or allow it as a form returnTo value.
const orderTarget=path=>typeof path==='string'&&/^\/app\/orders\/[1-9]\d{0,9}$/.test(path)&&
  Number(path.split('/').pop())<=2147483647 ? path : null;
async function ownOrder(db,user,iam,path){
  const url=orderTarget(path);
  if(!url||iam?.status!=='approved')return null;
  const result=await db.query(`SELECT FROM orders o JOIN crm_order_work w ON w.order_id=o.id
    JOIN iam_active a ON a.user_id=o.user_id AND a.kind=o.details->>'kind'
    JOIN iam_memberships m ON m.user_id=a.user_id AND m.kind=a.kind
    JOIN users u ON u.id=o.user_id
    WHERE o.id=$1 AND o.user_id=$2 AND o.details->>'version'='2'
      AND a.kind=$3 AND a.epoch=$4 AND m.revision=$5 AND m.status='approved'
      AND u.access_epoch=$6 AND u.home_closed_at IS NULL`,
    [url.split('/').pop(),user.id,iam.kind,iam.epoch,iam.revision,user.access_epoch]);
  return result.rowCount===1?url:null;
}
async function landing(ctx, { signedIn, target }) {
  return { showPrice:signedIn === true && ctx.membership?.status === 'approved', target:safeTarget(target)||orderTarget(target) };
}

function loginContext(session,user) {
  if (user.staff_login || user.is_admin) return {};
  const {iamInvite,iamProof,iamTarget,iamKind} = session;
  return {iamTarget:safeTarget(iamTarget)||orderTarget(iamTarget), iamInvite, iamKind,
    iamProof:iamProof?.uid === user.id && iamProof.phone === user.phone && iamProof.epoch === user.access_epoch && iamProof.until > Date.now() ? iamProof : undefined};
}

module.exports = {landing,safeTarget,loginContext,ownOrder};
const kinds=['breeder','owner'];

async function upgradeRoles(ctx,{ownerGranted,breederGranted,staff}) {
  // The legacy role column doubles as the default for new accounts.
  return {canActAsOwner:ownerGranted===true,canActAsBreeder:breederGranted===true,staff:staff===true};
}
async function access(ctx,{membership,path}) {
  const browse=['pending','clarify','approved'].includes(membership);
  const allowed = (browse && ['shop','cart','product'].includes(path)) ||
    (membership==='approved' && ['checkout','promo','orders','home','reviews','repeat'].includes(path));
  return {allowed,showPrice:allowed && membership==='approved'};
}

async function resolve(db, uid) {
  // Persist the choice outside the session so a tab cannot post under a different role.
  const {rows:[member]}=await db.query(`SELECT m.*,a.epoch,app.reason,app.target,app.id AS application_id,app.due_at
    FROM iam_memberships m LEFT JOIN iam_active a USING(user_id,kind)
    LEFT JOIN iam_applications app USING(user_id,kind)
    WHERE user_id=$1 ORDER BY a.epoch NULLS LAST,(m.status='approved') DESC,m.kind LIMIT 1`,[uid]);
  if (!member) return null;
  if (!member.epoch) {
    const {rowCount}=await db.query(`INSERT INTO iam_active(user_id,kind) VALUES($1,$2) ON CONFLICT DO NOTHING`,[uid,member.kind]);
    if(!rowCount) {
      const current=await db.query('SELECT * FROM iam_active WHERE user_id=$1',[uid]);
      if(!current.rowCount) return null;
      if(current.rows[0].kind!==member.kind) return resolve(db,uid);
      member.epoch=current.rows[0].epoch;
    } else member.epoch=1;
  }
  return member;
}
async function activate(db, uid, kind, epoch, expectedUserEpoch) {
  if(!kinds.includes(kind)) return 403;
  const {rows:[user]}=await db.query('SELECT * FROM users WHERE id=$1 FOR UPDATE',[uid]);
  const {rows:[m]}=await db.query('SELECT status FROM iam_memberships WHERE user_id=$1 AND kind=$2 FOR UPDATE',[uid,kind]);
  if(!m || user?.home_closed_at || user?.role!=='breeder' || (expectedUserEpoch!==undefined && user.access_epoch!==expectedUserEpoch) || user?.desk_guest || user?.staff_login || user?.is_admin) return 403;
  const {rows:[active]}=await db.query('SELECT * FROM iam_active WHERE user_id=$1 FOR UPDATE',[uid]);
  if(epoch!==undefined && String(active?.epoch)!==epoch) return 409;
  await db.query(`INSERT INTO iam_active(user_id,kind) VALUES ($1,$2)
    ON CONFLICT(user_id) DO UPDATE SET kind=$2,epoch=iam_active.epoch+1 WHERE iam_active.kind<>$2`,[uid,kind]);
  return 200;
}

Object.assign(module.exports,{kinds,upgradeRoles,access,resolve,activate});
module.exports.application = async (ctx,{group,duplicate}) => ({
  newApplications: kinds.includes(group) && !duplicate ? 1 : 0
});
const {identity,archive} = require('./identity');
const {invitation,attribution} = require('./invitation');
Object.assign(module.exports,{identity,archive,invitation,attribution});
// The legacy role is a default. A login phone on its own is insufficient.
async function restoreLegacy(db,user) {
  if(user.role!=='breeder' || user.source==='iam' || user.desk_guest || user.is_admin || user.staff_login) return;
  await db.query('SELECT pg_advisory_xact_lock(915337)');
  const {rows:[profile]}=await db.query(`SELECT u.id,u.phone,u.desk_contact_id,u.access_epoch,EXISTS(
      SELECT FROM orders WHERE user_id=u.id AND status='delivered' AND total>0
        AND coalesce(details->>'kind','breeder')='breeder') AS local_purchase
    FROM users u JOIN verified_phones v ON v.uid=u.id AND v.phone=u.phone AND v.main
    WHERE u.id=$1 AND u.access_epoch=$2 AND u.phone=$3
      AND NOT EXISTS(SELECT FROM users x WHERE x.id<>u.id AND x.phone IN (u.phone,substr(u.phone,2)))
      AND NOT EXISTS(SELECT FROM iam_retired_phones WHERE phone=u.phone)
      AND NOT EXISTS(SELECT FROM iam_identity_cases WHERE phone=u.phone AND decision IS NULL)
      AND NOT EXISTS(SELECT FROM iam_memberships WHERE user_id=u.id AND kind='breeder')
      AND u.home_closed_at IS NULL AND NOT u.desk_guest AND NOT u.is_admin AND u.role='breeder'
    FOR UPDATE OF u`,[user.id,user.access_epoch,user.phone]);
  if(!profile)return;
  const archived=!profile.local_purchase&&await require('./identity').retailMember(db,profile);
  const roles=await upgradeRoles({},{breederGranted:archived||profile.local_purchase});
  if(!roles.canActAsBreeder) return;
  const inserted=await db.query(`INSERT INTO iam_memberships(user_id,kind,status,basis)
    VALUES($1,'breeder','approved',$2) ON CONFLICT DO NOTHING`,[user.id,archived?'archive':'legacy']);
  if(inserted.rowCount) await db.query(`WITH imported AS (
    INSERT INTO iam_cart_imports(user_id) VALUES($1) ON CONFLICT DO NOTHING RETURNING user_id)
    INSERT INTO iam_cart_items(user_id,kind,product_id,qty,selected,added_at)
      SELECT user_id,'breeder',product_id,qty,selected,added_at FROM imported JOIN cart_items USING(user_id)
      ON CONFLICT DO NOTHING`,[user.id]);
}
module.exports.restoreLegacy=restoreLegacy;
