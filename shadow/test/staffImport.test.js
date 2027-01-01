'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const bcrypt=require('bcryptjs');
const {openMemory}=require('../v2Memory.cts');
const {tables}=require('../v2Tables.cts');
const ledger=require('../v2Ledger.cts');
const records=require('../staffRecords.cts');
const {readStaff,reconcile}=require('../staffImport.cts');

test('Справочник V1 читается только из неизменного снимка в режиме чтения',async()=>{
  for(const [ro,isolation] of [['off','repeatable read'],['on','read committed']]){
    const db={query:async sql=>{
      assert.match(sql,/current_setting/);
      return {rows:[{ro,isolation}]};
    }};
    await assert.rejects(readStaff(db),/source_mode/);
  }
});

test('Однократная сверка сотрудников V1 и V2 сохраняет кабинеты, вход и ручные правки',async t=>{
  const db=await openMemory();
  t.after(()=>db.close());
  // Recreate only the projected columns. No V1 defaults, labels, unique
  // constraints or password/role triggers may make the import pass.
  for(const name of ['users','ut_managers'])await db.exec(`
    ALTER TABLE public.${name} RENAME TO original_${name};
    CREATE TABLE public.${name} AS SELECT ${tables[name].columns.join(',')} FROM public.original_${name}`);
  await db.exec('CREATE SCHEMA v2; SET search_path=pg_catalog');
  await ledger.install(db);
  await records.install(db);
  const url='postgresql://test:dummy@postgres-gegq.railway.internal:5432/ligalap_v2';
  const phone=n=>'+7900000'+String(n).padStart(4,'0');
  const auth=require('../liveAccess.cts').create({
    SHADOW_MODE:'mirror',SHADOW_SOURCE_URL:url,SHADOW_LIVE_URL:url,SHADOW_PHONE:phone(1)
  },{read:fn=>fn(db)});
  const password=randomUUID(),changed=randomUUID();
  const hash=bcrypt.hashSync(password,4),newHash=bcrypt.hashSync(changed,4);
  const [sameRef,oldRef,newRef,createdRef]=Array.from({length:4},()=>randomUUID());
  const person=(id,login,ref=null,role='manager')=>({
    id,name:'Сотрудник '+id,staff_login:login,phone:login?null:phone(id),role,password_hash:hash,
    manager_ref:ref,label:ref?'Имя в 1С '+id:null
  });
  const same=person(2,'anna.sales',sameRef);
  const previous=person(3,null,oldRef);
  const customer=person(5,null,null,'breeder');
  const disabled=person(8,'ex.manager',null,'staff_disabled');
  const edited=person(9,'current.manager');
  for(const row of [same,previous,customer,disabled,edited]){
    await db.query(`INSERT INTO public.users(id,name,phone,staff_login,role,password_hash,is_admin,desk_guest,access_epoch,staff_epoch)
      VALUES($1,$2,$3,$4,$5,$6,false,false,10,4)`,[row.id,row.name,row.phone,row.staff_login,row.role,row.password_hash]);
    if(row.manager_ref)await db.query('INSERT INTO public.ut_managers(uid,manager_ref,revision) VALUES($1,$2,7)',[row.id,row.manager_ref]);
  }
  await db.query(`INSERT INTO v2.desk_clients(id,phone,name,city,kennel,kind,manager,actor,creation_key)
    VALUES(10,$1,'Покупатель','','','owner',2,2,$2)`,[phone(10),randomUUID()]);
  await records.audit(db,9,1,'Сохранено вручную в V2');
  const sameSession=await auth.login(same.staff_login,password);
  const previousSession=await auth.login(previous.phone,password);
  assert.ok(sameSession&&previousSession);
  const former=person(14,'former.employee');
  const revoked=person(15,'revoked.employee');
  for(const u of [former,revoked]){
    await records.add(db,u,u.id);
    await records.setLink(db,u.id,{ref:randomUUID(),label:'Бывший сотрудник'});
  }
  const formerIdentity=await auth.login(former.staff_login,password);
  const source=[{...revoked,role:'staff_disabled'},
    same,{...previous,role:'lead_manager',password_hash:newHash,manager_ref:newRef,label:'Новое имя в 1С'},
    person(4,'sales.rep',createdRef),person(5,'other.login'),{...person(6,null),phone:customer.phone},
    person(7,'other.manager',sameRef),disabled,{...edited,name:'Изменение из V1',password_hash:newHash},
    person(10,'occupied.id'),person(11,null)
  ];
  const result=await reconcile(db,async()=>source);
  assert.deepEqual(result,{total:11,matched:2,created:2,updated:2,logins:2,phones:2,
    passwords:4,linked:3,disabled:3,conflicts:5});
  const employee=id=>records.employee(db,id);
  const details=id=>records.one(db,'SELECT * FROM public.users WHERE id=$1',[id]);

  await t.test('Снятые на старом сайте роли и отключённые учётные записи не сохраняют доступ и привязку',async()=>{
    for(const u of [former,revoked]){
      assert.equal((await employee(u.id)).role,'staff_disabled');
      assert.equal((await employee(u.id)).manager_ref,null);
      assert.equal(await auth.login(u.staff_login,password),null);
    }
    assert.equal(await auth.current(formerIdentity),false);
    const result=await require('../staffImport.cts').verify(db);
    assert.equal(result.enabled,result.loginReady);
    assert.equal(result.refs.length,3);
  });
  await t.test('Совпадение не меняет пароль, сеанс и версию связи при дозаполнении подписи',async()=>{
    const u=await employee(2);
    assert.equal(u.staff_login,same.staff_login);
    assert.equal(u.manager_ref,sameRef);
    assert.equal(u.label,same.label);
    assert.equal(u.revision,7);
    assert.equal((await details(2)).password_hash,hash);
    assert.equal(await auth.current(sameSession),true);
  });
  await t.test('Новый пароль, роль и привязка отзывают старый вход и старую версию связи',async()=>{
    const u=await employee(3);
    assert.equal(u.manager_ref,newRef);
    assert.equal(u.revision,8);
    assert.equal(u.label,'Новое имя в 1С');
    assert.equal((await details(3)).password_hash,newHash);
    assert.equal(await auth.current(previousSession),false);
    assert.equal(await auth.login(u.phone,password),null);
    assert.equal((await auth.login(u.phone,changed)).role,'lead');
  });
  await t.test('Новые сотрудники входят по логину и телефону, отключённый доступа не получает',async()=>{
    assert.equal((await auth.login('Sales.Rep',password)).id,'4');
    assert.equal((await auth.login(phone(11),password)).id,'11');
    assert.equal((await employee(4)).manager_ref,createdRef);
    assert.equal((await employee(11)).manager_ref,null);
    assert.equal(await auth.login(disabled.staff_login,password),null);
  });
  await t.test('Совпадения по ID и телефону с клиентами, занятая связь и локальная правка не перезаписываются',async()=>{
    assert.equal((await details(5)).role,'breeder');
    assert.equal((await details(5)).phone,customer.phone);
    for(const id of [6,7,10])assert.equal(await details(id),undefined);
    assert.equal((await details(9)).name,edited.name);
    assert.equal((await details(9)).password_hash,hash);
    const actions=JSON.stringify((await db.query('SELECT * FROM v2.staff_events')).rows);
    for(const sensitive of [hash,newHash,password,changed])assert.ok(!actions.includes(sensitive));
  });
  await t.test('Перезапуск не читает источник повторно и не затирает дальнейшие изменения администратора',async()=>{
    await ledger.transaction(db,async()=>{
      await records.serialize(db);
      const before=await employee(4);
      await records.save(db,before,{...before,name:'Новое имя',staff_login:'new.login',password_hash:newHash});
      await records.setLink(db,4,null);
      await records.audit(db,4,1,'Изменено администратором');
    });
    const updated=await employee(4);
    await records.install(db);
    assert.deepEqual(await reconcile(db,()=>assert.fail('Повторное чтение V1')),{...result,previous:true});
    assert.deepEqual(await employee(4),updated);
    assert.equal(updated.name,'Новое имя');
    assert.equal(updated.manager_ref,null);
    assert.equal((await auth.login('new.login',changed)).id,'4');
    assert.equal(await auth.login('sales.rep',password),null);
  });
});
