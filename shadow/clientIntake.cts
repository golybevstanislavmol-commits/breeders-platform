'use strict';
const trials:import('./disabledTrials.cts').Module=require('./disabledTrials.cts');
import type { Row, Db, Connect, Session } from './serverTypes.cts';
import type { Buyer } from './v2Types.cts';

// The V2 directory extends the imported snapshot without writing to it.
const {randomUUID}: typeof import('node:crypto')=require('node:crypto');
const {normalize}: typeof import('./phoneRules.mts')=require('./phoneRules.mts');
const access=require('./liveAccess.cts');
const calendar=require('../src/services/v2/crmCalendar');
const {shopper}: typeof import('./roles.mts')=require('./roles.mts');
const {ref}=require('../src/onec/identity');
const {versions,currentConsent}=require('./privacy.cts');
const one=async(db: Db,sql: string,args?: unknown[])=>(await db.query(sql,args)).rows[0];
function check(yes: unknown,message: string,extra?: Row): asserts yes {if(!yes)throw Object.assign(Error(message),{public:true,...extra})}
const denied='Недостаточно прав. Войдите заново.';
const conflict='Телефон уже используется. Найдите клиента по номеру и выберите его карточку.';
const changed='Данные заявки изменились. Обновите страницу.';
const renew='Вернитесь к анкете и подтвердите согласие на обработку персональных данных в текущей редакции.';
const clean=(v: unknown,n: number)=>typeof v==='string'&&v.length<=n&&!/[\p{Cc}\p{Cf}]/u.test(v)?v.trim():'';
const pending=`FROM v2.client_applications a WHERE a.status='pending' AND a.verified_at IS NOT NULL AND ${trials.eligible('a.user_id')}`;
const pendingCount=`SELECT count(*)::int AS n ${pending}`;
const fields='id,phone,name,city,kennel,kind,pet,breeds,kennel_breeds AS "kennelBreeds",status,reason,comment,question,reviewer,created_at,due_at,manager,verified_at';

async function install(db: Db){
  await trials.install(db);
  await db.query(`CREATE TABLE IF NOT EXISTS v2.desk_clients(
    id integer PRIMARY KEY CHECK(id>0), phone text UNIQUE NOT NULL CHECK(phone ~ '^[+]7[0-9]{10}$'),
    name text NOT NULL, city text NOT NULL, kennel text NOT NULL,
    kind text NOT NULL CHECK(kind IN ('breeder','owner')),
    manager integer NOT NULL, actor integer NOT NULL, creation_key uuid UNIQUE NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp());
    CREATE TABLE IF NOT EXISTS v2.client_accounts(
    id integer PRIMARY KEY CHECK(id>0), phone text UNIQUE NOT NULL CHECK(phone ~ '^[+]7[0-9]{10}$'),
    password_hash text NOT NULL, epoch integer NOT NULL DEFAULT 0,
    name text NOT NULL, city text NOT NULL, kennel text NOT NULL,
    kind text NOT NULL CHECK(kind IN ('breeder','owner')), created_at timestamptz NOT NULL DEFAULT clock_timestamp());
    CREATE TABLE IF NOT EXISTS v2.client_applications(
    id uuid PRIMARY KEY, user_id integer, epoch integer, identity_version text,
    phone text NOT NULL CHECK(phone ~ '^[+]7[0-9]{10}$'), name text NOT NULL,
    city text NOT NULL, kennel text NOT NULL, kind text NOT NULL CHECK(kind IN ('breeder','owner')),
    breeds text NOT NULL, pet text NOT NULL, email text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','clarify','approved','rejected')),
    verified_at timestamptz,
    manager integer, due_at timestamptz, comment text, question text, match_subject text,
    reviewer_id integer, reviewer text, reason text, decided_at timestamptz, subject text,
    CHECK((user_id IS NULL)=(identity_version IS NULL) AND (user_id IS NULL)=(epoch IS NULL)));
    ALTER TABLE v2.client_applications ADD COLUMN IF NOT EXISTS kennel_breeds jsonb;
    ALTER TABLE v2.client_applications DROP COLUMN IF EXISTS phone_code, DROP COLUMN IF EXISTS attempts;
    CREATE UNIQUE INDEX IF NOT EXISTS applications_identity ON v2.client_applications(user_id,identity_version) WHERE status='approved';
    CREATE UNIQUE INDEX IF NOT EXISTS applications_pending_phone ON v2.client_applications(phone)
      WHERE status='pending' AND user_id IS NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS applications_pending_user ON v2.client_applications(user_id)
      WHERE status='pending' AND user_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS applications_queue ON v2.client_applications(created_at) WHERE status='pending';
    CREATE TABLE IF NOT EXISTS v2.application_consents(
      application_id uuid PRIMARY KEY, previous_id uuid,
      user_id integer NOT NULL, identity_version text NOT NULL,
      event text NOT NULL CHECK(event IN ('submit','correction','legacy')),
      consent_version text NOT NULL CHECK(length(consent_version)>0),
      accepted_at timestamptz NOT NULL, verified_at timestamptz NOT NULL,
      CHECK((event='correction')=(previous_id IS NOT NULL)));
    CREATE INDEX IF NOT EXISTS application_consent_user ON v2.application_consents(user_id,accepted_at)`);
}

// Keep the server-side acceptance time with the encrypted form across SMS retries.
// It becomes attributable to an account only after proof of phone ownership.
function accept(data: Row){
  check(data?.consent==='yes',renew,{status:422});
  check(versions.club&&data.consentVersion===versions.club,renew,{status:409});
  return {version:versions.club,acceptedAt:Date.now()};
}
function requireCurrent(consent: Row){
  check(currentConsent(consent),renew,{status:409});
}
async function recordConsent(db: Db,id: string,consent: Row,event: string,prior: string | null=null){
  // Application IDs change on correction. Link immutable revisions, never
  // cascade updates to earlier evidence or invent consent for imported rows.
  const result=await db.query(`INSERT INTO v2.application_consents
    (application_id,previous_id,user_id,identity_version,event,consent_version,accepted_at,verified_at)
    SELECT id,$2,user_id,identity_version,$3,$4,$5,verified_at
      FROM v2.client_applications WHERE id=$1 AND verified_at IS NOT NULL`,
    [id,prior,event,consent.version,new Date(consent.acceptedAt)]);
  check(result.rowCount===1,changed);
}
async function staff(db: Db,session: Session,env: NodeJS.ProcessEnv,review=false){
  const scope=access.orderScope(session);
  const who=scope&&await require('./v2Receipts.cts').viewer(db,scope,env);
  check(who?.staff&&(!review||who.role==='lead'||who.role==='admin'),denied);
  return who;
}
async function applicant(db: Db,session: Session){
  const identity=session?.identity;
  check(session?.role==='applicant'&&identity?.role==='applicant'&&identity.live&&!session.admin,denied);
  const user=await access.validate(db,identity);
  check(user&&normalize(user.phone)===user.phone,denied);
  return user;
}

// Serialize the phone check and ID allocation across staff and website
// approvals. A retry may only reuse its own customer.
const nextId=`greatest(coalesce((SELECT max(id) FROM public.users),0),
  coalesce((SELECT max(id) FROM v2.desk_clients),0),coalesce((SELECT max(id) FROM v2.client_accounts),0))+1`;
async function insertDeskClient(db: Db,{phone,name,city,kennel,kind,manager,actor,key}: { phone: string; name: string; city: string; kennel: string; kind: string; manager: number; actor: number; key: string }){
  check(normalize(phone)===phone&&phone&&name&&clean(name,120)===name&&shopper(kind)&&ref(key),
    'Проверьте имя и телефон клиента.');
  await db.query('SELECT pg_advisory_xact_lock(915345, 2)');
  check(!await trials.disabled(db,phone),conflict,{phoneConflict:true});
  const prior=await one(db,'SELECT * FROM v2.desk_clients WHERE creation_key=$1',[key]);
  if(prior){
    check(prior.actor===actor&&prior.manager===manager&&prior.name===name&&prior.phone===phone&&
      prior.kennel===kennel&&prior.kind===kind&&prior.city===city,'Эта форма уже использована. Обновите страницу.');
    return prior;
  }
  check(!await require('./deskBuyers.cts').phoneUsed(db,phone,true),conflict,{phoneConflict:true});
  return one(db,`INSERT INTO v2.desk_clients(id,phone,name,city,kennel,kind,manager,actor,creation_key)
    SELECT coalesce((SELECT id FROM v2.client_accounts WHERE phone=$1),${nextId}),
      $1,$2,$3,$4,$5,$6,$7,$8 RETURNING *`,[phone,name,city,kennel,kind,manager,actor,key]) as Promise<Row>;
}
async function fromOrder(db: Db,{session,buyer,record,key}: { session: Session; buyer: Row; record: Row; key: string },env: NodeJS.ProcessEnv){
  const who=await staff(db,session,env);
  check(buyer?.fresh===true&&buyer.id===null&&shopper(buyer.kind)&&record?.buyerSubject==='new'&&
    !record.draft&&record.details?.kind===buyer.kind&&record.buyer===buyer.name&&
    record.details.buyer_phone===buyer.phone,changed);
  const d=record.details;
  await require('./v2Orders.cts').managerFor(db,d,{...who,id:who.employeeId??who.id,is_admin:!!session.admin&&!who.employeeId});
  const row=await insertDeskClient(db,{phone:buyer.phone,name:buyer.name,kind:buyer.kind,kennel:clean(d.kennel,150),
    city:d.method==='delivery'&&!d.recipientOther?clean(d.city,120):'',manager:d.onec_manager_id,actor:who.id,key});
  const decision:Row|null=await require('./returningAccess.cts').prepareDeskAccount(db,row);
  const customer:Buyer={id:row.id,phone:row.phone,name:row.name,kind:row.kind};
  // Both checkout paths publish to the shared directory only after commit.
  // A conflicting application keeps its own access and review state.
  return {customer,publish(archiveService?:Row){
    if(decision)archiveService?.applicationApproved?.(decision);
    else archiveService?.clientAdded?.(row);
  }};
}
export type DeskIntake=Awaited<ReturnType<typeof fromOrder>>;

function create({connect,env,archiveService,sms}: { connect: Connect; env: NodeJS.ProcessEnv; archiveService: Row; sms: Row }){
  const run: Connect=(work)=>connect((db: Db)=>require('./v2Ledger.cts').transaction(db,()=>work(db)));
  async function createGuest(ctx: Parameters<typeof fromOrder>[1]){
    const added=await run((db: Db)=>fromOrder(db,ctx,env));
    added.publish(archiveService);
    return {subject:'u'+added.customer.id};
  }
  async function profile(session: Session){
    return run(async (db: Db)=>{
      const u=await applicant(db,session);
      const application=await one(db,`SELECT ${fields},email FROM v2.client_applications
        WHERE user_id=$1 AND phone=$2 AND identity_version=$3 ORDER BY created_at DESC LIMIT 1`,
        [u.id,u.phone,session.identity.version]);
      return {name:u.name,phone:u.phone,intended:u.intended,email:application?.email||'',application};
    });
  }
  // A phone challenge never creates a login or a reviewable application.
  // Recheck ownership on consumption under the same lock as desk creation.
  const reserved=(db: Db,phone: string)=>one(db,`SELECT 1 FROM public.users WHERE phone IN ($1,substr($1,2)) AND NOT desk_guest
    UNION ALL SELECT 1 FROM public.verified_phones WHERE phone=$1
    UNION ALL SELECT 1 FROM v2.client_accounts WHERE phone=$1 LIMIT 1`,[phone]);
  async function current(db: Db,session: Session,form?: Row | null){
    const u=await applicant(db,session);
    const existing=await one(db,`SELECT id,status,verified_at,breeds,pet FROM v2.client_applications
      WHERE user_id=$1 AND phone=$2 AND identity_version=$3 AND epoch=$4
      ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,[u.id,u.phone,session.identity.version,u.access_epoch]);
    if(form){
      check(form.phone===u.phone&&(!u.name?.trim()||form.name===u.name.trim())&&(!u.intended||form.kind===u.intended),changed);
      check(existing?existing.id===form.correction&&['pending','clarify'].includes(existing.status):!form.correction,changed);
    }
    return {u,existing};
  }
  async function submit(data: Row,session: Session | null,context?: Row){
    const consent=accept(data);
    const {kind,pet}=data;
    const choices=require('./applicationChoices.cts');
    const name=clean(data.name,120),phone=normalize(data.phone),city=choices.shortText(data.city),
      kennel=kind==='breeder'?require('./kennelName.mts').enteredNames(data,'kennel'):'',breeds=choices.breeds(data.breeds);
    const email=require('./notificationEmail.mts').parse(data.email);
    check(shopper(kind)&&['cat','dog','both'].includes(pet)&&phone&&name&&city&&breeds&&
      (kind!=='breeder'||kennel)&&email!==null,'Проверьте поля заявки.');
    const kennelBreeds=kind==='breeder'?require('./kennelName.mts').savedBreeds(kennel,breeds,data.kennelBreeds).kennelBreeds:null;
    const form={kind,pet,name,phone,city,kennel,breeds,kennelBreeds,email,question:clean(data.question,500),consent} as Row;
    if(!session){
      const verified=context?.verifiedPhone===phone;
      check(verified&&!data.password||typeof data.password==='string'&&data.password.trim().length>=8&&Buffer.byteLength(data.password)<=72,
        'Пароль должен содержать от 8 символов и до 72 байт.');
      if(await run((db: Db)=>reserved(db,phone)))return {};
      form.passwordHash=data.password?await require('bcryptjs').hash(data.password,11):'!';
      if(verified)return run(async (db: Db)=>{
        await db.query('SELECT pg_advisory_xact_lock(915345, 2)');
        return register(db,phone,form);
      });
    }else{
      form.correction=data.correction;
      form.contactRevision=context?.contactRevision;
      const corrected=await run(async (db: Db)=>{
        await db.query('SELECT pg_advisory_xact_lock(915345, 2)');
        const {u,existing}=await current(db,session,form);
        if(!existing)return;
        check(existing.verified_at,'Сначала подтвердите номер телефона по СМС.');
        return save(db,form,u,session.identity,existing.verified_at);
      });
      if(corrected)return corrected;
    }
    return {challenge:await sms.issue({...context,phone,form,identity:session?.identity.version??null})};
  }
  // Pending applications submitted before SMS was enabled keep their data.
  async function requestSms(session: Session,context: Row){
    const consent=accept(context);
    const {u,existing}=await run((db: Db)=>current(db,session));
    check(existing&&!existing.verified_at&&['pending','clarify'].includes(existing.status),changed);
    return {challenge:await sms.issue({binding:context.binding,ip:context.ip,phone:u.phone,
      form:{legacyId:existing.id,consent},identity:session.identity.version})};
  }
  async function verifySms({id,binding,code}: { id: string; binding: string; code: string },session: Session | null){
    const identity=session?.identity.version??null;
    return sms.verify({id,binding,code,identity},async(db: Db,proof: {phone: string; identity: string | null; form: Row & {legacyId?: string}})=>{
      const {phone,form}=proof;
      requireCurrent(form?.consent);
      check(identity===proof.identity&&identity===(session?.identity.version??null),changed);
      await db.query('SELECT pg_advisory_xact_lock(915345, 2)');
      if(session){
        const {u,existing}=await current(db,session,form.legacyId?null:form);
        check(phone===u.phone,changed);
        if(!form.legacyId){
          check(!existing&&!form.correction,changed);
          const result=await save(db,form,u,session.identity);
          return {...result,email:form.email,contactRevision:form.contactRevision};
        }
        check(existing?.id===form.legacyId&&!existing.verified_at&&['pending','clarify'].includes(existing.status),changed);
        await db.query(`UPDATE v2.client_applications SET verified_at=clock_timestamp(),due_at=$2 WHERE id=$1`,
          [existing.id,calendar.deadline(new Date(),calendar.policy())]);
        await recordConsent(db,existing.id,form.consent,'legacy');
        return {identity:session.identity,breeds:existing.breeds,pet:existing.pet};
      }
      return register(db,phone,form);
    });
  }
  async function register(db: Db,phone: string,form: Row){
      requireCurrent(form.consent);
      check(form.phone===phone&&form.passwordHash&&!form.correction&&!form.legacyId,changed);
      if(await reserved(db,phone))return {};
      const prior=await one(db,`SELECT id FROM public.users WHERE desk_guest AND phone=substr($1,2)
        UNION ALL SELECT id FROM v2.desk_clients WHERE phone=$1 LIMIT 1`,[phone]);
      const u=await one(db,`INSERT INTO v2.client_accounts(id,phone,password_hash,name,city,kennel,kind)
        SELECT coalesce($1::int,${nextId}),$2,$3,$4,$5,$6,$7 RETURNING id,epoch AS access_epoch`,
        [prior?.id,phone,form.passwordHash,form.name,form.city,form.kennel,form.kind]) as Row;
      return save(db,form,u,access.applicantIdentity(u.id,u.access_epoch));
  }
  async function save(db: Db,form: Row,u: Row,identity: Row,verifiedAt=new Date()){
    const {phone,name,city,kennel,kind,breeds,pet,email,question,correction}=form;
    const id=randomUUID(),due=calendar.deadline(new Date(),calendar.policy());
    const params=[id,u.id,u.access_epoch,identity.version,phone,name,city,kennel,kind,breeds,pet,email,
      verifiedAt,due,question,form.kennelBreeds?JSON.stringify(form.kennelBreeds):null];
    if(correction){
      await db.query('UPDATE v2.client_accounts SET city=$2,kennel=$3 WHERE id=$1',[u.id,city,kennel]);
      // Changing the revision invalidates every previously opened review.
      const updated=await db.query(`UPDATE v2.client_applications SET id=$1,verified_at=$13,due_at=$14,
        name=$6,city=$7,kennel=$8,kind=$9,breeds=$10,pet=$11,email=$12,question=$15,kennel_breeds=$16,
        reviewer=NULL,reviewer_id=NULL,decided_at=NULL,comment=NULL,status='pending'
        WHERE user_id=$2 AND epoch=$3 AND identity_version=$4 AND phone=$5 AND id=$17 AND status IN ('pending','clarify')`,
        [...params,correction]);
      check(updated.rowCount===1,changed);
    }else{
      await db.query(`INSERT INTO v2.client_applications
        (id,user_id,epoch,identity_version,phone,name,city,kennel,kind,breeds,pet,email,verified_at,due_at,question,kennel_breeds)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,params);
    }
    await recordConsent(db,id,form.consent,correction?'correction':'submit',correction);
    return {identity,breeds,pet};
  }
  async function employees(db: Db,who: Row){
    return (await db.query(`SELECT id,name,id=$1 AS self FROM public.users
      WHERE role IN ('manager','lead_manager') AND NOT is_admin AND NOT desk_guest
        AND staff_epoch IS NOT NULL ORDER BY id=$1 DESC,name,id`,[who.employeeId??who.id])).rows;
  }
  function possible(row: Row,managers: Row[]){
    const index=archiveService?.current();
    if(!index)return;
    const found=require('./clients.cts').directory(index).filter((c: Row)=>c.phone===row.phone||c.verified?.includes(row.phone));
    if(!found.length)return;
    const c=found[0],owner=require('./staffAssignment.mts').client(index,c);
    const manager=managers.find((m: Row)=>'u'+m.id===owner?.key);
    return {subject:c.subject,name:c.name,orders:c.orders.length,manager:manager?.name,managerId:manager?.id,
      ambiguous:found.length!==1||c.phone!==row.phone||!!c.id&&c.id!==row.user_id};
  }
  async function count(session: Session){
    return run(async (db: Db)=>{
      await staff(db,session,env,true);
      return (await one(db,pendingCount))!.n;
    });
  }
  async function list(session: Session,page=1){
    const size=100;
    check(Number.isSafeInteger(page)&&page>0&&page<=9999999,changed);
    return run(async (db: Db)=>{
      const who=await staff(db,session,env,true);
      const {rows}=await db.query(`SELECT ${fields},user_id,count(*) OVER()::int AS total
        ${pending}
        ORDER BY created_at,id LIMIT $1 OFFSET $2`,[size,(page-1)*size]);
      const total=rows[0]?.total||0;
      const managers=total?await employees(db,who):[];
      return {total,pages:Math.ceil(total/size),rows:rows.map((row: Row)=>({...row,managers,match:possible(row,managers)}))};
    });
  }
  async function decide(session: Session,{id,action,manager,confirmMatch,comment}: { id: string; action: string; manager?: number; confirmMatch?: boolean; comment?: string }){
    check(ref(id)&&['approve','reject','clarify'].includes(action),changed);
    const result=await run(async (db: Db)=>{
      const who=await staff(db,session,env,true);
      await db.query('SELECT pg_advisory_xact_lock(915345, 2)');
      const row=await one(db,`SELECT * ${pending} AND id=$1 FOR UPDATE`,[id]);
      check(row,changed);
      if(action!=='approve'){
        const answer=clean(comment,500);
        check(answer,'Укажите вопрос или причину отказа.');
        await db.query(`UPDATE v2.client_applications SET status=$2,reviewer_id=$3,reviewer=$4,
          decided_at=clock_timestamp(),comment=$5 WHERE id=$1`,
          [id,action==='clarify'?'clarify':'rejected',who.id,who.role,answer]);
        return {};
      }
      check(!archiveService||archiveService.current(),'История клиентов обновляется. Повторите проверку через минуту.');
      const managers=await employees(db,who),match=possible(row,managers);
      // Recheck concurrent desk orders and restricted contacts under the
      // same lock used to allocate accounts, even during an index refresh.
      if(row.identity_version.startsWith('signup/')){
        const existing=(await db.query(`SELECT 'u'||id AS subject,false AS restricted
            FROM v2.desk_clients WHERE phone=$1
          UNION ALL SELECT 'u'||id,NOT desk_guest FROM public.users WHERE phone IN ($1,substr($1,2))
          UNION ALL SELECT 'c'||c.id,c.suspect OR c.disposition NOT IN ('pending','customer') OR
            (SELECT result FROM public.analytics_actions WHERE subject='c'||c.id ORDER BY id DESC LIMIT 1)='stop'
            FROM public.archive_contacts c WHERE c.phone=$1`,[row.phone])).rows;
        check(!existing.some((r: Row)=>r.restricted)&&(!existing.length||existing.some((r: Row)=>r.subject===match?.subject))&&
          existing.filter((r: Row)=>r.subject.startsWith('u')).every((r: Row)=>r.subject==='u'+row.user_id&&r.subject===match?.subject),
          'Проверьте совпадения в истории клиентов. Обновите список перед активацией.');
      }
      check(managers.some((m: Row)=>m.id===manager)&&(!match?.managerId||match.managerId===manager),
        'Выберите действующего ответственного менеджера.');
      check(!match?.ambiguous&&(!match||confirmMatch===true),'Проверьте существующую карточку клиента.');
      check(await access.canApprove(db,row),'Проверьте действующий статус и роль клиента.');
      const subject='u'+row.user_id;
      const decision=await one(db,`UPDATE v2.client_applications SET status='approved',reviewer_id=$2,reviewer=$3,
        manager=$4,decided_at=clock_timestamp(),subject=$5,match_subject=$6
        WHERE id=$1 RETURNING user_id,epoch,identity_version,name,phone,kind,kennel,breeds,kennel_breeds,city,status,manager,reviewer_id,subject,match_subject,verified_at`,
        [id,who.id,who.role,manager,subject,match?.subject]);
      await require('./staffTasks.cts').activated(db,{subject,manager,actor:who.id,applicationId:id});
      return {subject,decision};
    });
    if(result.decision)archiveService?.applicationApproved?.(result.decision);
    return result.subject?{subject:result.subject}:{};
  }
  return {createGuest,profile,submit,requestSms,verifySms,list,count,decide};
}
module.exports={install,create,fromOrder,nextId,pendingCount,pending};
