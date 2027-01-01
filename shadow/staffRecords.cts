'use strict';
import type { Row, Db } from './serverTypes.cts';
// Only the standalone V2 database is writable. Keep the same employee IDs
// and directory rows used by login, assignments, history and order assembly.
const {lock}=require('../src/services/v2/crm');
const {stop}=require('../src/services/v2/crmCalendar');
const {normalizeLogin}=require('../src/department');
const {normalize}: typeof import('./phoneRules.mts')=require('./phoneRules.mts');
const {nextId}=require('./clientIntake.cts');
const {phoneUsed}=require('./deskBuyers.cts');
const {ref}=require('../src/onec/identity');
const one=async(db: Db,sql: string,args: unknown[])=>(await db.query(sql,args)).rows[0];
const eligible="NOT u.is_admin AND NOT u.desk_guest AND u.role IN ('manager','lead_manager','staff_disabled')";
const roles={manager:'Менеджер',lead_manager:'Главный менеджер',staff_disabled:'Доступ отключён'};
const active=(role: string)=>role==='manager'||role==='lead_manager';
const hashPattern=/^\$2[aby]\$(?:0[4-9]|[12]\d|3[01])\$[./a-zA-Z0-9]{53}$/;
function check(ok: unknown,msg: string,status=422): asserts ok {if(!ok)stop(status,msg)}
const loginName=(s: string)=>/^(?:shadow|customer)\./i.test(s?.trim())?null:normalizeLogin(s);
async function install(db: Db){
  await db.query(`CREATE TABLE IF NOT EXISTS v2.staff_events(
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, employee integer NOT NULL, actor integer,
    action text NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp());
    CREATE INDEX IF NOT EXISTS staff_events_employee ON v2.staff_events(employee,id DESC);
    CREATE TABLE IF NOT EXISTS v2.staff_import_issues(
      employee integer PRIMARY KEY, note text NOT NULL);
    CREATE TABLE IF NOT EXISTS v2.staff_import(
      singleton boolean PRIMARY KEY CHECK(singleton), counts jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp());
    ALTER TABLE public.ut_managers ADD COLUMN IF NOT EXISTS label text;
    CREATE UNIQUE INDEX IF NOT EXISTS v2_staff_link_user ON public.ut_managers(uid);
    CREATE UNIQUE INDEX IF NOT EXISTS v2_staff_link_ref ON public.ut_managers(manager_ref);
    CREATE UNIQUE INDEX IF NOT EXISTS v2_staff_login ON public.users(lower(staff_login)) WHERE staff_login IS NOT NULL`);
}
async function serialize(db: Db){
  await db.query('SELECT pg_advisory_xact_lock(915345,2)');
  await lock(db);
}
const listSql=`SELECT u.id,u.name,u.phone,u.staff_login,u.role,u.access_epoch,u.staff_epoch,
  u.password_hash ~ $1 AS has_password,m.manager_ref,m.label,m.revision,
  coalesce((SELECT max(e.id) FROM v2.staff_events e WHERE e.employee=u.id),0)::text AS version
  FROM public.users u LEFT JOIN public.ut_managers m ON m.uid=u.id WHERE ${eligible}`;
const list=async (db: Db)=>(await db.query(listSql+' ORDER BY (u.role=\'staff_disabled\'),u.name,u.id',[hashPattern.source])).rows;
const employee=(db: Db,id: number)=>one(db,listSql+' AND u.id=$2 FOR UPDATE OF u',[hashPattern.source,id]);
async function audit(db: Db,id: number,actor: number | null,text: string){
  await db.query('INSERT INTO v2.staff_events(employee,actor,action) VALUES($1,$2,$3)',[id,actor,text]);
}
type StaffRow = Row & { staff_login: string | null; phone: string | null };
async function checkIdentity(db: Db,{staff_login,phone}: StaffRow,prior?: Row){
  check((!!staff_login!==!!phone)&&(!staff_login||staff_login===loginName(staff_login))&&
    (!phone||normalize(phone)===phone),'Укажите телефон или рабочий логин. Для логина используйте от 4 до 40 символов, начните с латинской буквы.');
  if(staff_login&&prior?.staff_login!==staff_login)
    check(!await one(db,'SELECT 1 FROM public.users WHERE lower(staff_login)=$1',[staff_login]),'Этот логин уже занят.',409);
  if(phone&&prior?.phone!==phone)
    check(!await phoneUsed(db,phone,true)&&!await one(db,`SELECT 1 FROM v2.client_accounts WHERE phone=$1
      UNION ALL SELECT 1 FROM v2.client_applications WHERE phone=$1 AND status='pending'`,[phone]),
      'Телефон уже используется. Для отдельного рабочего входа укажите логин.',409);
}
async function add(db: Db,row: StaffRow,requestedId: number | null=null){
  const {name,role,phone,staff_login,password_hash}=row;
  await checkIdentity(db,row);
  check(active(role)&&hashPattern.test(password_hash),'Проверьте роль и пароль.');
  const {id}=(await one(db,`INSERT INTO public.users(id,name,role,phone,staff_login,password_hash,
    is_admin,desk_guest,access_epoch,staff_epoch,source)
    SELECT coalesce($1::integer,${nextId}),$2,$3,$4,$5,$6,false,false,0,0,'staff-v2' RETURNING id`,
    [requestedId,name,role,phone,staff_login,password_hash]))!;
  return id;
}
async function save(db: Db,prior: Row,row: StaffRow){
  await checkIdentity(db,row,prior);
  const revoke=prior.role!==row.role||prior.phone!==row.phone||prior.staff_login!==row.staff_login||!!row.password_hash;
  check((active(row.role)||row.role==='staff_disabled')&&(!row.password_hash||hashPattern.test(row.password_hash)),
    'Проверьте роль и пароль.');
  const result=await db.query(`UPDATE public.users u SET name=$2,role=$3,phone=$4,staff_login=$5,
    password_hash=coalesce($6,password_hash),access_epoch=access_epoch+$7,staff_epoch=staff_epoch+$7
    WHERE u.id=$1 AND ${eligible}`,
    [prior.id,row.name,row.role,row.phone,row.staff_login,row.password_hash||null,revoke?1:0]);
  check(result.rowCount===1,'Сотрудник недоступен.',409);
}
async function setLink(db: Db,id: number,link: {ref: string; label: string} | null){
  if(link){
    check(ref(link.ref)&&link.label?.trim(),'Проверьте пользователя 1С.');
    const taken=await one(db,'SELECT uid FROM public.ut_managers WHERE manager_ref=$1 AND uid<>$2',[link.ref,id]);
    check(!taken,'Этот пользователь 1С уже связан с другим сотрудником.',409);
  }
  await db.query(`INSERT INTO public.ut_managers AS m(uid,manager_ref,label,revision)
    VALUES($1,$2,$3,1) ON CONFLICT(uid) DO UPDATE SET manager_ref=excluded.manager_ref,label=excluded.label,
    revision=CASE WHEN m.manager_ref IS DISTINCT FROM excluded.manager_ref THEN m.revision+1 ELSE m.revision END`,
    [id,link?.ref||null,link?.label||null]);
}
module.exports={install,serialize,list,employee,one,check,roles,active,loginName,hashPattern,add,save,audit,setLink};
