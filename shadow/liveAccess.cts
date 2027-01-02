'use strict';
const trials:import('./disabledTrials.cts').Module=require('./disabledTrials.cts');
import type { Row, Db, Connect } from './serverTypes.cts';
// Authenticate against the new database, using the V1 credential format.
// This adapter neither connects to V1 nor runs a migration or storefront jobs.
const {createHmac,randomBytes}: typeof import('node:crypto')=require('node:crypto');
const bcrypt=require('bcryptjs');
const {normalizeLogin,isStaff}=require('../src/department');
const {normPhone}=require('../src/input');
const {readOnly}=require('./source.cts');
const {normalize}=require('./access.mts');
const {normalize:loginPhone}=require('./phoneRules.mts');
const {shopper,manager,legacyKindSQL,legacyBuyerRole,accountConfirmedSQL}=require('./roles.mts');
const reserved=/^(?:shadow|customer)\./i;
const validId=(id: unknown)=>(typeof id==='number'||typeof id==='string')&&/^[1-9]\d{0,9}$/.test(String(id))&&Number(id)<=2147483647;
const validEpoch=(n: number)=>Number.isSafeInteger(n)&&n>=0;
const realHash=/^\$2[aby]\$(?:0[4-9]|[12]\d|3[01])\$[./a-zA-Z0-9]{53}$/;

function credential(value: string){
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
  to_regclass('v2.client_applications') IS NOT NULL AS intake,
  to_regclass('v2.client_credentials') IS NOT NULL AS credentials,
  to_regclass('public.iam_memberships') IS NOT NULL AS memberships,
  to_regclass('public.iam_active') IS NOT NULL AS active,
  to_regclass('public.iam_retired_phones') IS NOT NULL AS retired,
  to_regclass('public.iam_identity_cases') IS NOT NULL AS cases`;

async function buyerRole(db: Db,user: Row,mode: Row,lock: boolean){
  const bind=[user.id];
  const share=lock?' FOR SHARE':'';
  if(mode.memberships!==mode.active)return null;
  if(mode.memberships){
    const memberships=(await db.query(`SELECT kind,status,revision FROM public.iam_memberships
      WHERE user_id=$1 ORDER BY kind${share}`,bind)).rows;
    const active=(await db.query(`SELECT kind,epoch FROM public.iam_active WHERE user_id=$1${share}`,bind)).rows[0];
    if(memberships.length||active){
      const member=active?memberships.find((row: Row)=>row.kind===active.kind):memberships.length===1?memberships[0]:null;
      if(!member||!shopper(member.kind)||!validEpoch(member.revision)||
         active&&!validEpoch(active.epoch)||!['approved','pending','clarify','denied'].includes(member.status))return null;
      return {role:member.status==='approved'?member.kind:'applicant',
        intended:member.kind,canApprove:['pending','clarify'].includes(member.status)&&!memberships.some((m: Row)=>m.status==='approved'),
        decision:[member.kind,member.status,member.revision,active?.epoch].join('/')};
    }
  }
  if(user.source==='iam')return {role:'applicant',decision:'new',canApprove:true};
  // Legacy V1 has one public customer role. Preserve the sole explicit
  // purchasing context exactly as in the history projection.
  const {rows:[row]}=await db.query(`SELECT ${legacyKindSQL} AS kind FROM public.orders
    WHERE user_id=$1 AND details->>'kind' IN ('owner','breeder')`,bind);
  return {role:legacyBuyerRole(row?.kind),decision:'legacy'};
}

function applicantIdentity(id: number | string,epoch: number | string){
  return {live:true,id:String(id),epoch:String(epoch),staffEpoch:'0',role:'applicant',version:'signup/'+id+'/'+epoch};
}
// Until the buyer proves phone ownership, recheck the original desk binding.
// This decision grants a shopping role, never a password or a verified number.
async function preparedSource(db: Db,user: Row){
  const source:import('./returningAccess.cts').GuestSource=require('./returningAccess.cts').guestSource;
  const card=await source(db,user.phone,{id:user.id,decision:user.decision});
  if(!card||card.pending||card.kind&&card.kind!==user.kind)return false;
  if(card.id?card.id!==user.id||user.match_subject!=='u'+card.id:
    !card.cid||user.match_subject!=='c'+card.cid)return false;
  const subjects=['u'+user.id,...(card.cid?['c'+card.cid]:[])];
  const {rows}=await db.query(`SELECT FROM v2.access_reviews WHERE subject=ANY($1::text[])
    UNION ALL SELECT FROM v2.disabled_trial_clients WHERE phone=$2
    UNION ALL SELECT FROM v2.client_credentials WHERE user_id=$3
    UNION ALL SELECT FROM unnest($1::text[]) s(subject)
      WHERE (SELECT result FROM public.analytics_actions WHERE subject=s.subject ORDER BY id DESC LIMIT 1)='stop'
    LIMIT 1`,[subjects,user.phone,user.id]);
  return !rows.length;
}
// Independently registered accounts are never staff. Their role comes from
// an approved application, never from a posted role or a guest card.
async function signup(db: Db,key: Row,mode: Row,lock: boolean){
  const {rows:[u]}=await db.query(`SELECT c.id,c.phone,c.name,c.city,c.kind,c.epoch AS access_epoch,
      ${key.phone?'c.password_hash AS hash,':''} a.id AS decision,a.match_subject,
      a.id IS NOT NULL AND a.verified_at IS NULL AS prepared
    FROM v2.client_accounts c
    LEFT JOIN v2.client_applications a ON a.user_id=c.id AND a.epoch=c.epoch AND a.phone=c.phone
      AND a.identity_version='signup/'||c.id||'/'||c.epoch AND a.status='approved'
      AND a.kind=c.kind AND ${accountConfirmedSQL} AND a.subject='u'||c.id
    WHERE ${key.phone?'c.phone':'c.id'}=$1 AND ${trials.eligible('c.id')} AND NOT EXISTS(SELECT FROM public.users u
      WHERE (u.id=c.id OR u.phone IN (c.phone,substr(c.phone,2))) AND NOT (u.desk_guest AND
        u.id=c.id AND u.phone=substr(c.phone,2) AND u.role='breeder' AND NOT u.is_admin))
      AND NOT EXISTS(SELECT FROM public.verified_phones v WHERE v.phone=c.phone)
      AND (SELECT result FROM public.analytics_actions WHERE subject='u'||c.id ORDER BY id DESC LIMIT 1)
        IS DISTINCT FROM 'stop'
      ${mode.cases?'AND NOT EXISTS(SELECT FROM public.iam_identity_cases x WHERE x.decision IS NULL AND (x.phone=c.phone OR x.old_phone=c.phone))':''}
      ${mode.retired?'AND NOT EXISTS(SELECT FROM public.iam_retired_phones x WHERE x.phone=c.phone)':''}
    ${lock?'FOR SHARE OF c':''}`,[key.phone||key.id]);
  if(!u)return null;
  if(u.prepared){
    if(!await preparedSource(db,u))return null;
    delete u.hash;
  }
  const identity=applicantIdentity(u.id,u.access_epoch);
  if(u.decision)Object.assign(identity,{customerId:u.id,role:u.kind,version:identity.version+'/approved/'+u.decision});
  return {identity,user:{...u,role:'breeder',is_admin:false,desk_guest:false,intended:u.kind,canApprove:!u.decision}};
}
// Never modify the imported password or bump the membership version on reset.
async function withCredential(db: Db,mode: Row,record: Row | null,login: string | undefined,lock: boolean){
  if(!record||!mode.credentials||record.user.prepared||manager(record.identity.role))return record;
  const {identity,user}=record;
  const {rows:[entry]}=await db.query(`SELECT revision${login?',password_hash':''}
    FROM v2.client_credentials WHERE user_id=$1 AND phone=$2 AND epoch=$3 AND source=$4
    ${lock?'FOR SHARE':''}`,[user.id,user.phone,user.access_epoch,identity.version.split('/')[0]]);
  if(entry){
    identity.passwordRevision=entry.revision;
    if(login)user.hash=entry.password_hash;
  }
  return record;
}
// The staff picker and sign-in must agree, including for old phone-based
// staff accounts. Project the list in a single query without password hashes.
function available(mode: Row,owner: boolean){
  return `${owner?'u.is_admin':'NOT u.is_admin'} AND NOT u.desk_guest AND u.role<>'staff_disabled'
    AND u.password_hash ~ $2
    ${mode.closed?'AND u.home_closed_at IS NULL':''}
    ${mode.cases?`AND NOT EXISTS(SELECT FROM public.iam_identity_cases c
      WHERE c.decision IS NULL AND (c.phone=u.phone OR c.old_phone=u.phone))`:''}
    ${mode.retired?'AND NOT EXISTS(SELECT FROM public.iam_retired_phones p WHERE p.phone=u.phone)':''}`;
}
function validAccount(user: Row,owner: boolean){
  if(!validId(user.id)||!validEpoch(user.access_epoch)||!validEpoch(user.staff_epoch)||
     user.is_admin!==owner||user.desk_guest!==false||user.home_closed_at||user.role==='staff_disabled')return false;
  if(user.staff_login!==null)return isStaff(user)&&user.phone===null&&!!user.staff_login&&
    !reserved.test(user.staff_login)&&normalizeLogin(user.staff_login)===user.staff_login;
  return !!user.phone&&normPhone(user.phone)===user.phone;
}
async function lookup(db: Db,key: Row,{lock=false,owner=false,includeName=false}: { lock?: boolean; owner?: boolean; includeName?: boolean }={}){
  const {rows:[mode]}=await db.query(schema);
  if(!mode)throw Error('ACCESS_SCHEMA');
  const login=key.login||key.phone;
  const predicate=key.login?'u.staff_login=$1 AND u.phone IS NULL':
    key.phone?'u.phone=$1 AND u.staff_login IS NULL':'u.id=$1';
  const {rows}=await db.query(`SELECT u.id,u.role,u.is_admin,u.desk_guest,u.staff_login,u.phone,
      u.access_epoch,u.staff_epoch,u.source,${mode.closed?'u.home_closed_at':'NULL::timestamptz AS home_closed_at'}
      ${lock?',u.name,u.city':includeName?',u.name':''}${login?',u.password_hash AS hash':''}
    FROM public.users u WHERE ${predicate}
      AND ${available(mode,owner)}
      LIMIT 2${lock?' FOR SHARE OF u':''}`,[login||key.id,realHash.source]);
  if(!rows.length&&mode.intake&&!owner&&!key.login)
    return withCredential(db,mode,await signup(db,key,mode,lock),login,lock);
  if(rows.length!==1)return null;
  const user=rows[0]!;
  if(!validAccount(user,owner))return null;
  if(owner)return {user};
  let access;
  if(isStaff(user)){
    access={role:user.role==='lead_manager'?'lead':'manager',decision:'staff'};
  }else if(user.role==='breeder'&&!user.staff_login){
    access=await buyerRole(db,user,mode,lock);
  }
  if(!access)return null;
  let {role,decision}=access;
  const id=String(user.id),epoch=String(user.access_epoch),staffEpoch=String(user.staff_epoch);
  // Bind local profile and session to this specific account and decision.
  let version=['v1',id,epoch,staffEpoch,role,decision].join('/');
  // Only an approval for this exact authenticated user and IAM revision
  // can grant a purchasing role. Anonymous forms never carry a user ID.
  if(mode.intake&&role==='applicant'){
    user.intended=access.intended;
    user.canApprove=!!access.canApprove;
    if(user.canApprove){
      const {rows:[approval]}=await db.query(`SELECT kind,id,name,city FROM v2.client_applications
        WHERE user_id=$1 AND phone=$2 AND identity_version=$3 AND status='approved'
        ORDER BY decided_at DESC LIMIT 1`,[id,user.phone,version]);
      if(approval&&(!access.intended||approval.kind===access.intended)){
        role=approval.kind;
        version+='/approved/'+approval.id;
        user.name=approval.name;
        user.city=approval.city;
      }
    }
  }
  const identity={live:true,id,role,epoch,staffEpoch,version,...(shopper(role)&&{customerId:user.id})};
  return withCredential(db,mode,{identity,user},login,lock);
}
function same(identity: Row,record: Row | null){
  const current=record?.identity;
  return !!current&&identity.live===true&&identity.id===current.id&&identity.epoch===current.epoch&&
    identity.staffEpoch===current.staffEpoch&&identity.version===current.version&&
    identity.role===current.role&&identity.customerId===current.customerId&&identity.passwordRevision===current.passwordRevision;
}

// Reserve failed attempts before async I/O, with the V1 15-minute window.
// Keep only keyed digests in this service. Never write to V1 login_attempts.
function limiter(clock: () => number){
  const secret=randomBytes(32),attempts=new Map<symbol, {account: string | null; address: string | null; until: number}>();
  const digest=(s: string)=>createHmac('sha256',secret).update(s).digest('hex');
  const reserve=(key: Row,network?: string)=>{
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
  reserve.clear=(phone: string)=>{
    const account=digest(phone);
    for(const row of attempts.values())if(row.account===account)row.account=null;
  };
  return reserve;
}
function create(env: NodeJS.ProcessEnv,{read,clock=Date.now}: { read?: Connect; clock?: () => number }={}){
  const {SHADOW_LIVE_URL:url,SHADOW_LIVE_PG_CA:ca}=env;
  try{
    if(require('./v2Database.cts').mode(env)!=='v2')throw Error();
  }catch{throw Error('LIVE_DATABASE_CONFIG')}
  read??=(work)=>readOnly(url,ca,work);
  const owner=normalize(env.SHADOW_PHONE);
  const isOwner=(name: string)=>!!owner&&loginPhone(name)===owner;
  const reserve=limiter(clock);
  const dummy=bcrypt.hashSync(randomBytes(32).toString('hex'),10);
  async function current(identity: Row){
    if(identity?.live!==true||!validId(identity.id))return false;
    return read!(async (db: Db)=>same(identity,await lookup(db,{id:identity.id})));
  }
  async function employees(role: string){
    if(!manager(role))return [];
    return read!(async (db: Db)=>{
      const {rows:[mode]}=await db.query(schema);
      if(!mode)throw Error('ACCESS_SCHEMA');
      const {rows}=await db.query(`SELECT u.id,u.name,u.role,u.is_admin,u.desk_guest,u.staff_login,u.phone,
          u.access_epoch,u.staff_epoch FROM public.users u
        WHERE u.role=$1 AND ${available(mode,false)} ORDER BY u.name,u.id`,
        [role==='lead'?'lead_manager':'manager',realHash.source]);
      return rows.filter(user=>validAccount(user,false)).map(({id,name})=>({id,name,role}));
    });
  }
  async function employeeIdentity(id: string|number,role: string){
    if(!manager(role)||!validId(id))return null;
    const record=await read!((db: Db)=>lookup(db,{id},{includeName:true}));
    return record?.identity?.role===role?{...record.identity,name:record.user.name}:null;
  }
  async function login(name: string,password: string,network?: string){
    const key=credential(name);
    if(!key||typeof password!=='string'||!password||key.phone&&key.phone===owner)return null;
    const success=reserve(key,network);
    if(!success)return null;
    const record=await read!((db: Db)=>lookup(db,key));
    const hash=record?.user.hash;
    const valid=realHash.test(hash);
    if(!await bcrypt.compare(password,valid?hash:dummy)||!valid)return null;
    // A password, permission or active membership can change during bcrypt.
    const identity=record!.identity;
    if(!await current(identity))return null;
    success();
    return identity;
  }
  async function email(identity: Row){
    if(!identity?.live||!validId(identity.id)||!shopper(identity.role)&&identity.role!=='applicant')return '';
    return read!(async (db: Db)=>{
      const {rows:[user]}=await db.query(`SELECT email FROM public.users
        WHERE id=$1 AND access_epoch=$2 AND role='breeder' AND NOT desk_guest
          AND NOT is_admin AND staff_login IS NULL`,[identity.id,identity.epoch]);
      if(user?.email)return user.email;
      if((await db.query(schema)).rows[0]!.intake){
        const {rows:[contact]}=await db.query(`SELECT email FROM v2.client_applications
          WHERE user_id=$1 AND epoch=$2 AND (identity_version=$3 OR identity_version||'/approved/'||id=$3)
          ORDER BY created_at DESC LIMIT 1`,[identity.id,identity.epoch,identity.version]);
        return contact?.email||'';
      }
      return '';
    });
  }
  async function promoted(identity: Row){
    if(identity?.role!=='applicant'||!identity.live||!validId(identity.id))return null;
    const next=await read!(async (db: Db)=>(await lookup(db,{id:identity.id}))?.identity);
    return next&&shopper(next.role)&&next.passwordRevision===identity.passwordRevision&&
      next.version.startsWith(identity.version+'/approved/')?next:null;
  }
  async function customerIdentity(buyer: Row){
    if(!buyer||!shopper(buyer.role)||!validId(buyer.id)||buyer.guest||buyer.blocked)return null;
    const account=await read!((db: Db)=>lookup(db,{id:buyer.id}));
    const identity=account?.identity;
    return !!account&&identity?.customerId===buyer.id&&identity.role===buyer.role&&
      identity.epoch===String(buyer.epoch)&&account.user.phone===buyer.phone?identity:null;
  }
  return {login,current,isOwner,email,promoted,customerIdentity,employees,employeeIdentity,resetFailures:reserve.clear};
}

// Server-only projection for order submission. The transaction revalidates
// these principals under locks. No phone, ID or role supplied in a form is used.
type Principal={ role: string; identity: Row; admin?: Row; customer?: Row; employee?: Row };
function orderScope({role,identity,admin,customer,employee}: Principal,buyer?: Row){
  if(identity?.role!==role)return null;
  if(employee&&(!admin||customer||!manager(role)||employee.live!==true||employee.role!==role||
    !validId(employee.id)||employee.id===admin.id))return null;
  if(identity.live===true){
    if(admin||customer||!validId(identity.id)||!manager(role)&&!shopper(role))return null;
    const {id,epoch,staffEpoch,version,customerId}=identity;
    if(shopper(role)&&(!buyer||buyer.id!==customerId||String(customerId)!==id||buyer.guest||
       buyer.blocked||String(buyer.epoch)!==epoch||buyer.role&&buyer.role!==role))return null;
    return {role,identity:{live:true,id,role,epoch,staffEpoch,version,...(shopper(role)&&{customerId}),
      ...(identity.passwordRevision&&{passwordRevision:identity.passwordRevision})}};
  }
  const root=admin||identity;
  if(root.role!=='admin'||root.live!==undefined||!validId(root.id)||root.epoch==null)return null;
  const owner={id:root.id,epoch:root.epoch},principal={...owner,role:'admin'};
  if(!admin)return role==='admin'&&!customer?{role,identity:principal}:null;
  if(identity.owner?.id!==owner.id||identity.owner.epoch!==owner.epoch||
     !['shadow.'+role,'acting.'+role].includes(identity.id))return null;
  const scope={role,admin:principal,identity:{role,id:identity.id,owner}};
  if(manager(role)&&!customer)return employee?{...scope,employee}:scope;
  if(!shopper(role)||!customer||!buyer||buyer.guest||buyer.blocked||!validId(buyer.id)||
    customer.subject!=='u'+buyer.id||customer.role!==role||customer.phone!==buyer.phone||
    customer.stamp!==require('./history.cts').stamp(buyer)||buyer.role&&buyer.role!==role)return null;
  return {...scope,customer:{subject:customer.subject,phone:customer.phone,stamp:customer.stamp,role}};
}

// Only the caller's write transaction may take share locks. Keep the configured
// owner on access.js and reject every simulated role or customer.* credential.
async function validate(db: Db,identity: Row,env=process.env){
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
// The caller validates the administrator as the author. Check the selected
// employee separately under the same transaction before using their rights.
async function validateEmployee(db: Db,scope: Principal){
  if(!scope.employee||!orderScope(scope))return null;
  const user=await validate(db,scope.employee);
  return isStaff(user)?user:null;
}
async function validateBuyer(db: Db,uid: number,role: string){
  if(!validId(uid)||!shopper(role))return null;
  const record=await lookup(db,{id:uid},{lock:true});
  return record?.identity.role===role?record.user:null;
}
async function canApprove(db: Db,row: Row){
  const current=await lookup(db,{id:row.user_id},{lock:true});
  const u=current?.user;
  if(current?.identity?.role!=='applicant'||!u.canApprove||current.identity.version!==row.identity_version||
    u.access_epoch!==row.epoch||u.phone!==row.phone||u.intended&&u.intended!==row.kind)return false;
  const {rows:[last]}=await db.query('SELECT result FROM public.analytics_actions WHERE subject=$1 ORDER BY id DESC LIMIT 1',['u'+u.id]);
  return last?.result!=='stop';
}
module.exports={create,validate,validateEmployee,validateBuyer,orderScope,canApprove,applicantIdentity,lookup,same};
