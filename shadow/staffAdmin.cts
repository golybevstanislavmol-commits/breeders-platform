'use strict';
import type { Row, Fields, Db, Connect, Session, Store } from './serverTypes.cts';
const bcrypt=require('bcryptjs');
const access=require('./liveAccess.cts');
const defaults=require('./deskDefaults.mts');
const {transaction}=require('./v2Ledger.cts');
const {ref}=require('../src/onec/identity');
const {normalize}=require('./phoneRules.mts');
const transfer=require('./staffTransfer.cts');
const records=require('./staffRecords.cts');
const {active,roles,check,one}=records;
const view=require('./staffAdminView.cts');
const changed='Карточка изменилась. Проверьте данные и повторите действие.';
function unavailable(status: number){
  const issue=status===403?'1С запретила чтение справочника пользователей. Проверьте права доступа в 1С.':
    status===401?'1С отклонила данные для входа. Проверьте настройки подключения.':
    'Не удалось открыть справочник 1С. Попробуйте позже.';
  return issue+' Привязка не изменилась.';
}
const base='/admin/staff';

function fields(b: Fields){
  const name=b.name?.trim(),role=b.role;
  check(name&&name.length<=100&&!/[\p{Cc}\p{Cf}]/u.test(name),'Укажите имя и фамилию сотрудника.');
  check(active(role),'Выберите роль сотрудника.');
  const credential=b.credential?.trim();
  const phone=normalize(credential),staff_login=records.loginName(credential);
  check(phone||staff_login,'Введите полный номер телефона с кодом +7 или рабочий логин от 4 до 40 символов. Начните логин с латинской буквы.');
  return {name,role,phone,staff_login};
}
async function password(b: Fields){
  check(b.password&&b.password.length>=8&&Buffer.byteLength(b.password)<=72&&b.password.trim(),
    'Пароль должен содержать не менее 8 символов и занимать до 72 байт.');
  check(b.password===b.repeat,'Пароли не совпадают.');
  return bcrypt.hash(b.password,10);
}
function preference(store: Store,identity: Row){
  const session=identity&&{role:identity.role,identity};
  return session&&defaults.read(store,session);
}
async function account(db: Db,id: number){
  return (await access.lookup(db,{id}))?.identity;
}
function create({connect,env,store,archiveService,directory=require('./staffDirectory.cts').create(env)}: { connect: Connect; env: NodeJS.ProcessEnv; store: Store; archiveService: Row; directory?: Row }){
  const run: Connect=(fn)=>connect((db: Db)=>transaction(db,()=>fn(db)));
  async function authorize(db: Db,session: Session){
    const actor=await access.validate(db,session.identity,env);
    check(actor?.is_admin,'Доступ разрешён администратору.',403);
    return actor.id;
  }
  async function change(ctx: Row,id: number | null,creating: boolean){
    const {b,session,warehouses,current}=ctx;
    const action=b.action;
    check(creating?action==='create':id&&['update','password','bind','unbind','disable','restore','handover','warehouse'].includes(action),
      'Проверьте действие.');
    const data=['create','update'].includes(action)?fields(b):null;
    const hash=['create','password','restore'].includes(action)?await password(b):null;
    const binding=action==='bind'?await directory.byId(ref(b.ref)):null;
    if(action==='bind')check(binding&&binding.ref===ref(b.ref),'Сотрудник не найден в действующем справочнике 1С.');
    const subjects: string[]=[];
    const to=b.to?Number(b.to):null;
    const work=async (db: Db)=>{
      await records.serialize(db);
      const actor=await authorize(db,session);
      check(current(),'Сеанс завершён.',403);
      if(creating){
        const key=await records.add(db,{...data,password_hash:hash});
        await records.audit(db,key,actor,'Создан сотрудник · '+roles[data!.role!]);
        return {id:key,staff:await records.employee(db,key)};
      }
      const u=await records.employee(db,id);
      check(u&&u.version===b.version,changed,409);
      check(active(u.role)===(!['restore','handover'].includes(action)),changed,409);
      const identity=active(u.role)?await account(db,id!):null;
      const old=preference(store,identity);
      let message,profile;
      if(action==='disable'||action==='handover'){
        check(b.confirm==='yes','Подтвердите отключение доступа.');
        if(to)check(Number.isInteger(to)&&to>0&&to<=2147483647&&
          (await records.employee(db,to))?.has_password,'Выберите сотрудника с действующим входом.');
        const moved=await transfer.disable(db,{id,actor,to,subjects});
        const recipient=moved.clients&&await one(db,'SELECT name FROM public.users WHERE id=$1',[to]);
        if(action==='disable'){
          await records.save(db,u,{...u,role:'staff_disabled'});
          await records.setLink(db,id,null);
        }else check(recipient,changed,409);
        message=(action==='disable'?'Доступ отключён. Привязка снята.':'Доступ остаётся отключённым.')+(recipient?' Переданы клиенты ('+moved.clients+') и задачи ('+moved.tasks+') · '+recipient.name:'')+
          (moved.covers?' Завершены замещения · '+moved.covers:'');
      }else if(action==='bind'||action==='unbind'){
        check(action==='bind'?u.manager_ref!==binding.ref:!!u.manager_ref,changed,409);
        await records.setLink(db,id,binding);
        message=binding?'Привязка к 1С · '+binding.label:'Снята привязка к 1С';
        if(u.manager_ref)message+=' (ранее '+(u.label||u.manager_ref)+')';
      }else if(action==='warehouse'){
        const selected=warehouses.find((w: Row)=>w.id===b.warehouse);
        check(identity&&(selected||b.warehouse===''),'Выберите действующий склад.');
        check((old?.warehouse||'')===b.before,changed,409);
        profile={warehouse:b.warehouse,manager:old?.manager};
        message=selected?'Склад по умолчанию · '+selected.name:'Склад по умолчанию сброшен';
      }else{
        const row={...u,...data};
        if(action==='restore'){
          check(active(b.role),'Выберите роль сотрудника.');
          row.role=b.role;
          message='Вход восстановлен · '+roles[row.role];
        }else if(action==='password')message='Установлен новый пароль';
        else{
          const diff=[];
          if(row.name!==u.name)diff.push(u.name+' → '+row.name);
          if(row.phone!==u.phone||row.staff_login!==u.staff_login)diff.push('Изменён вход');
          if(row.role!==u.role)diff.push(roles[u.role]+' → '+roles[row.role]);
          check(diff.length,'Изменений нет.');
          message=diff.join(' · ');
        }
        await records.save(db,u,{...row,password_hash:hash});
      }
      await records.audit(db,id,actor,message);
      if(!['disable','restore'].includes(action)&&(old||profile)){
        const after=await account(db,id!);
        if(after){
          const linked=await records.employee(db,id);
          const own=linked.manager_ref?id+':'+linked.revision:null;
          profile={identity:after,warehouse:(profile||old).warehouse,
            manager:action==='bind'||action==='unbind'||after.role==='manager'?own:old?.manager||own};
        }
      }
      check(current(),'Сеанс завершён.',403);
      const staff=await records.employee(db,id);
      if(action==='warehouse'){
        check(profile?.identity&&current(),'Сеанс завершён.',403);
        check((preference(store,identity)?.warehouse||'')===b.before,changed,409);
      }
      return {id,profile,staff};
    };
    function apply(result: Row){
      if(!result.profile?.identity)return;
      const {identity,warehouse,manager}=result.profile;
      const target={identity,role:identity.role};
      if(warehouse)defaults.write(store,target,warehouse,manager);
      else store.profiles.set(defaults.key(target),null);
    }
    const atomic=action==='warehouse'&&store.withProfile;
    const result=atomic?await atomic(work,apply):await run(work);
    if(!atomic)apply(result);
    const {staff}=result;
    if(!['password','warehouse'].includes(action))archiveService?.staffChanged?.({
      id:staff.id,name:staff.name,active:active(staff.role),ref:staff.manager_ref,revision:staff.revision
    },subjects,to);
    return result.id;
  }

  async function handle(ctx: Row){
    const {session,path,post,send,redirect,b,current,warehouses,phoneNonce}=ctx;
    if(session.role!=='admin'||session.admin||session.identity.role!=='admin'||session.identity.live!==undefined||!current())return send(403);
    const url=new URL(path,'https://local.invalid');
    const tail=url.pathname.slice(base.length+1);
    const creating=tail==='new',id=!creating&&tail?Number(tail):null;
    if(tail&&!creating&&(!Number.isSafeInteger(id)||id!>2147483647||id!<1))return send(404);
    let error,status=200,results;
    const q=(url.searchParams.get('q')||'').trim().slice(0,90);
    try{
      if(post){
        const key=await change(ctx,id,creating);
        session.staffNotice={id:key,created:creating};
        return redirect(base+'/'+key);
      }
      if(id&&q)results=await directory.search(q);
    }catch(cause){const e=cause as Error & Row;
      if(e.iamStatus===403)return send(403);
      status=e.iamStatus||503;
      error=e.iamStatus?e.message:e.message==='staff_directory_unavailable'?unavailable(e.httpStatus):
        'Не удалось сохранить данные. Проверьте карточку и повторите попытку.';
    }
    let data;
    try{data=await run(async (db: Db)=>{
      await authorize(db,session);
      if(creating)return {};
      const rows=await records.list(db);
      if(!id)return {rows,issues:(await db.query('SELECT employee,note FROM v2.staff_import_issues ORDER BY employee')).rows};
      const u=rows.find((r: Row)=>r.id===id);
      if(!u)return null;
      const identity=active(u.role)?await account(db,id!):null;
      const events=(await db.query(`SELECT e.action,e.created_at,a.name AS author FROM v2.staff_events e
        LEFT JOIN public.users a ON a.id=e.actor WHERE e.employee=$1 ORDER BY e.id DESC`,[id])).rows;
      return {u,rows,events,warehouse:preference(store,identity)?.warehouse,canSet:!!identity,
        totals:await transfer.summary(db,id)};
    })}catch(cause){const e=cause as Error & Row;if(e.iamStatus===403)return send(403);throw e}
    if(!data)return send(404);
    if(!current())return send(403);
    const notice=!post&&id&&session.staffNotice?.id===id?session.staffNotice:null;
    delete session.staffNotice;
    const values=post&&status===422&&['create','update'].includes(b.action)?
      {name:b.name,credential:b.credential,role:b.role}:null;
    return send(status,view.page({...data,token:session.token,creating,values,warehouses,error,notice,
      q,results,filter:url.searchParams.get('role'),phoneNonce}));
  }
  return {handle,directory};
}
module.exports={create};
