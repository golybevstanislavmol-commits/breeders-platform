'use strict';
// Authenticate against the new database, using the V1 credential format.
// This adapter neither connects to V1 nor runs a migration or storefront jobs.
const {createHmac,randomBytes}=require('node:crypto');
const bcrypt=require('bcryptjs');
const {normalizeLogin,isStaff}=require('../src/department');
const {normPhone}=require('../src/input');
const {readOnly}=require('./source');
const {normalize}=require('./access');
const {normalize:loginPhone}=require('./deskPhone');
const {shopper,manager}=require('./roles');
const reserved=/^(?:shadow|customer)\./i;
const validId=id=>(typeof id==='number'||typeof id==='string')&&/^[1-9]\d{0,9}$/.test(String(id))&&Number(id)<=2147483647;
const validEpoch=n=>Number.isSafeInteger(n)&&n>=0;
const realHash=/^\$2[aby]\$(?:0[4-9]|[12]\d|3[01])\$[./a-zA-Z0-9]{53}$/;

function credential(value){
  const input=typeof value==='string'?value.trim():'';
  if(!input||reserved.test(input))return null;
  const login=normalizeLogin(input);
  if(login)return {login};
  const phone=/^[+\d\s().-]+$/.test(input)&&normPhone(input);
  return phone?{phone}:null;
}

// Imported accounts may predate IAM. Detect the optional projections within
// the same transaction that validates the account. Never install migrations.
const schema=`SELECT
  EXISTS(SELECT FROM pg_catalog.pg_attribute WHERE attrelid='public.users'::regclass
    AND attname='home_closed_at' AND NOT attisdropped) AS closed,
  to_regclass('public.iam_memberships') IS NOT NULL AS memberships,
  to_regclass('public.iam_active') IS NOT NULL AS active,
  to_regclass('public.iam_retired_phones') IS NOT NULL AS retired,
  to_regclass('public.iam_identity_cases') IS NOT NULL AS cases`;

async function buyerRole(db,user,mode,lock){
  const bind=[user.id];
  const share=lock?' FOR SHARE':'';
  if(mode.memberships!==mode.active)return null;
  if(mode.memberships){
    const memberships=(await db.query(`SELECT kind,status,revision FROM public.iam_memberships
      WHERE user_id=$1 ORDER BY kind${share}`,bind)).rows;
    const active=(await db.query(`SELECT kind,epoch FROM public.iam_active WHERE user_id=$1${share}`,bind)).rows[0];
    if(memberships.length||active){
      const member=active?memberships.find(row=>row.kind===active.kind):memberships.length===1?memberships[0]:null;
      if(!member||!shopper(member.kind)||!validEpoch(member.revision)||
         active&&!validEpoch(active.epoch)||!['approved','pending','clarify','denied'].includes(member.status))return null;
      return {role:member.status==='approved'?member.kind:'applicant',
        decision:[member.kind,member.status,member.revision,active?.epoch].join('/')};
    }
  }
  if(user.source==='iam')return {role:'applicant',decision:'new'};
  // Legacy V1 has one public customer role. Preserve the sole explicit
  // purchasing context exactly as in the history projection.
  const {rows:[row]}=await db.query(`SELECT CASE WHEN count(DISTINCT details->>'kind')=1
    THEN min(details->>'kind') END AS kind FROM public.orders
    WHERE user_id=$1 AND details->>'kind' IN ('owner','breeder')`,bind);
  return {role:row?.kind||'breeder',decision:'legacy'};
}

async function lookup(db,key,{lock=false,owner=false}={}){
  const {rows:[mode]}=await db.query(schema);
  const login=key.login||key.phone;
  const predicate=key.login?'u.staff_login=$1 AND u.phone IS NULL':
    key.phone?'u.phone=$1 AND u.staff_login IS NULL':'u.id=$1';
  const {rows}=await db.query(`SELECT u.id,u.role,u.is_admin,u.desk_guest,u.staff_login,u.phone,
      u.access_epoch,u.staff_epoch,u.source,${mode.closed?'u.home_closed_at':'NULL::timestamptz AS home_closed_at'}
      ${lock?',u.name,u.city':''}${login?',u.password_hash AS hash':''}
    FROM public.users u WHERE ${predicate}
      AND ${owner?'u.is_admin':'NOT u.is_admin'} AND NOT u.desk_guest AND u.role<>'staff_disabled'
      AND u.password_hash ~ $2
      ${mode.closed?'AND u.home_closed_at IS NULL':''}
      ${mode.cases?`AND NOT EXISTS(SELECT FROM public.iam_identity_cases c
        WHERE c.decision IS NULL AND (c.phone=u.phone OR c.old_phone=u.phone))`:''}
      ${mode.retired?'AND NOT EXISTS(SELECT FROM public.iam_retired_phones p WHERE p.phone=u.phone)':''}
      LIMIT 2${lock?' FOR SHARE OF u':''}`,[login||key.id,realHash.source]);
  if(rows.length!==1)return null;
  const user=rows[0];
  if(!validId(user.id)||!validEpoch(user.access_epoch)||!validEpoch(user.staff_epoch)||
     user.is_admin!==owner||user.desk_guest!==false||user.home_closed_at||user.role==='staff_disabled')return null;
  if(user.staff_login!==null){
    if(!isStaff(user)||user.phone!==null||!user.staff_login||reserved.test(user.staff_login)||
       normalizeLogin(user.staff_login)!==user.staff_login)return null;
  }else if(!user.phone||normPhone(user.phone)!==user.phone)return null;
  if(owner)return {user};
  let access;
  if(isStaff(user)){
    access={role:user.role==='lead_manager'?'lead':'manager',decision:'staff'};
  }else if(user.role==='breeder'&&!user.staff_login){
    access=await buyerRole(db,user,mode,lock);
  }
  if(!access)return null;
  const {role,decision}=access;
  const id=String(user.id),epoch=String(user.access_epoch),staffEpoch=String(user.staff_epoch);
  // Bind local profile and session to this specific account and decision.
  const version=['v1',id,epoch,staffEpoch,role,decision].join('/');
  const identity={live:true,id,role,epoch,staffEpoch,version,...(shopper(role)&&{customerId:user.id})};
  return {identity,user};
}
function same(identity,record){
  const current=record?.identity;
  return !!current&&identity.live===true&&identity.id===current.id&&identity.epoch===current.epoch&&
    identity.staffEpoch===current.staffEpoch&&identity.version===current.version&&
    identity.role===current.role&&identity.customerId===current.customerId;
}

// Reserve failed attempts before async I/O, with the V1 15-minute window.
// Keep only keyed digests in this service. Never write to V1 login_attempts.
function limiter(clock){
  const secret=randomBytes(32),attempts=new Map();
  const digest=s=>createHmac('sha256',secret).update(s).digest('hex');
  return (key,network)=>{
    const now=clock(),account=digest(key.login?'staff:'+key.login:key.phone);
    const address=typeof network==='string'&&network?digest(network):null;
    let logins=0,requests=0;
    for(const [id,row] of attempts){
      if(row.until<=now){attempts.delete(id);continue}
      if(row.account===account)logins++;
      if(address&&row.address===address)requests++;
    }
    if(logins>=10||requests>=40)return null;
    const id=Symbol();
    attempts.set(id,{account,address,until:now+900000});
    return ()=>attempts.delete(id);
  };
}
function create(env,{read,clock=Date.now}={}){
  const {SHADOW_LIVE_URL:url,SHADOW_LIVE_PG_CA:ca}=env;
  try{
    if(require('./v2Database').mode(env)!=='v2')throw Error();
  }catch{throw Error('LIVE_DATABASE_CONFIG')}
  read??=work=>readOnly(url,ca,work);
  const owner=normalize(env.SHADOW_PHONE);
  const isOwner=name=>!!owner&&loginPhone(name)===owner;
  const reserve=limiter(clock);
  const dummy=bcrypt.hashSync(randomBytes(32).toString('hex'),10);
  async function current(identity){
    if(identity?.live!==true||!validId(identity.id))return false;
    return read(async db=>same(identity,await lookup(db,{id:identity.id})));
  }
  async function login(name,password,network){
    const key=credential(name);
    if(!key||typeof password!=='string'||!password||key.phone&&key.phone===owner)return null;
    const success=reserve(key,network);
    if(!success)return null;
    const record=await read(db=>lookup(db,key));
    const hash=record?.user.hash;
    const valid=realHash.test(hash);
    if(!await bcrypt.compare(password,valid?hash:dummy)||!valid)return null;
    // A password, permission or active membership can change during bcrypt.
    const identity=record.identity;
    if(!await current(identity))return null;
    success();
    return identity;
  }
  async function email(identity){
    if(!identity?.live||!validId(identity.id)||!shopper(identity.role)&&identity.role!=='applicant')return '';
    return read(async db=>{
      const {rows:[user]}=await db.query(`SELECT email FROM public.users
        WHERE id=$1 AND access_epoch=$2 AND role='breeder' AND NOT desk_guest
          AND NOT is_admin AND staff_login IS NULL`,[identity.id,identity.epoch]);
      return user?.email||'';
    });
  }
  return {login,current,isOwner,email};
}

// Server-only projection for order submission. The transaction revalidates
// these principals under locks. No phone, ID or role supplied in a form is used.
function orderScope({role,identity,admin,customer},buyer){
  if(identity?.role!==role)return null;
  if(identity.live===true){
    if(admin||customer||!validId(identity.id)||!manager(role)&&!shopper(role))return null;
    const {id,epoch,staffEpoch,version,customerId}=identity;
    if(shopper(role)&&(!buyer||buyer.id!==customerId||String(customerId)!==id||buyer.guest||
       buyer.blocked||String(buyer.epoch)!==epoch||buyer.role&&buyer.role!==role))return null;
    return {role,identity:{live:true,id,role,epoch,staffEpoch,version,...(shopper(role)&&{customerId})}};
  }
  const root=admin||identity;
  if(root.role!=='admin'||root.live!==undefined||!validId(root.id)||root.epoch==null)return null;
  const owner={id:root.id,epoch:root.epoch},principal={...owner,role:'admin'};
  if(!admin)return role==='admin'&&!customer?{role,identity:principal}:null;
  if(identity.owner?.id!==owner.id||identity.owner.epoch!==owner.epoch||
     !['shadow.'+role,'acting.'+role].includes(identity.id))return null;
  const scope={role,admin:principal,identity:{role,id:identity.id,owner}};
  if(manager(role)&&!customer)return scope;
  if(!shopper(role)||!customer||!buyer||buyer.guest||buyer.blocked||!validId(buyer.id)||
    customer.subject!=='u'+buyer.id||customer.role!==role||customer.phone!==buyer.phone||
    customer.stamp!==require('./history').stamp(buyer)||buyer.role&&buyer.role!==role)return null;
  return {...scope,customer:{subject:customer.subject,phone:customer.phone,stamp:customer.stamp,role}};
}

// Only the caller's write transaction may take share locks. Keep the configured
// owner on access.js and reject every simulated role or customer.* credential.
async function validate(db,identity,env=process.env){
  if(!identity||!validId(identity.id))return null;
  const owner=identity.role==='admin'&&identity.live===undefined;
  if(!owner&&identity.live!==true)return null;
  const record=await lookup(db,{id:identity.id},{lock:true,owner});
  if(!record)return null;
  if(owner){
    const {user}=record;
    return user.phone===normalize(env.SHADOW_PHONE)&&String(user.access_epoch)===identity.epoch?user:null;
  }
  return same(identity,record)?record.user:null;
}
async function validateBuyer(db,uid,role){
  if(!validId(uid)||!shopper(role))return null;
  const record=await lookup(db,{id:uid},{lock:true});
  return record?.identity.role===role?record.user:null;
}
module.exports={create,validate,validateBuyer,orderScope};
