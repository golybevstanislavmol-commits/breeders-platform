'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {Client}=require('pg');
const {openStore}=require('../store.cts');
const {attach}=require('../statePostgres.cts');
async function setup(t){
  const u=new URL(process.env.TEST_DATABASE_URL);
  assert.ok(['127.0.0.1','localhost','[::1]'].includes(u.hostname)&&u.pathname==='/postgres');
  const pg=async()=>{const c=new Client({connectionString:u.href});await c.connect();return c};
  const owner=await pg(),name='state_'+randomUUID().replaceAll('-','');
  await owner.query('CREATE DATABASE '+name);
  u.pathname='/'+name;
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ll-state-'));
  const file=path.join(dir,'source.sqlite'),secret=randomBytes(32).toString('base64url');
  const db=await pg();await db.query('CREATE SCHEMA v2');
  t.after(async()=>{
    await db.end();
    await owner.query('DROP DATABASE '+name+' WITH (FORCE)');
    await owner.end();
    fs.rmSync(dir,{recursive:true,force:true});
  });
  const state={file,secret,origin:'source-a',destination:'dest'};
  const open=async(opts={})=>attach(await pg(),{...state,...opts});
  const old=openStore(file,secret);
  old.bind('source',state.origin);
  const now=Date.now();
  const record={id:'7',order:{id:7,total:45},events:[]};
  old.page([record]);old.publish({source:state.origin,readOnly:true,count:1},'before');
  old.page([{...record,events:[{type:'changed'}]}]);old.publish({source:state.origin,readOnly:true,count:1},'now');
  old.draft('7',2,{test:42});
  old.profiles.set('cart/test',{version:1,lines:[{id:99,qty:3}]});
  old.profiles.set('catalog/discounts/v1',{revision:7});
  old.saveTrial({id:'one',buyerSubject:'u5'});
  old.changes.save('7',1,2,{origin:'before'});
  const sid=randomBytes(32).toString('base64url');
  old.sessions.save(sid,{origin:'x',identity:{id:'42'},role:'owner',expires:now+3600000});
  old.profiles.set('personal/acting.owner/'+old.sessions.previewId(sid),{mock:true});
  old.close();
  return {db,open,state,sid,url:u.href};
}
if(process.env.NODE_ENV==='test'&&process.env.TEST_DATABASE_URL){
  test('PostgreSQL V2 · verified initial import, single writer, commits and restore without the source volume',async t=>{
    const {db,open,state,sid}=await setup(t);
    const store=await open();
    assert.equal(store.summary.phase,'imported');
    assert.equal(store.summary.counts.shadow_profiles,3);
    assert.deepEqual(store.get(7).draft,{test:42});
    assert.equal(store.history(7).length,1);
    assert.equal(store.trial('one').buyerSubject,'u5');
    assert.equal(store.changes.get('7').version,2);
    assert.equal(store.sessions.load(sid,Date.now()).role,'owner');
    await assert.rejects(open(),/V2_STATE_BUSY/);
    store.profiles.set('cart/test',{version:2});
    store.saveTrial({id:'two',buyerSubject:'u5'});
    store.sessions.delete(sid);
    const one=store.drain();
    store.profiles.set('cart/test',{version:3});
    store.profiles.set('catalog/discounts/v1',null);
    assert.ok(store.reviseTrial({id:'one',buyerSubject:'u5',total:102},1));
    store.page([]);store.publish({readOnly:true,count:0,source:state.origin},'after');
    await Promise.all([one,store.drain()]);
    assert.equal(store.drain(),null);
    assert.equal((await db.query('SELECT count(*)::int n FROM v2.state_sessions')).rows[0].n,0);
    assert.equal((await db.query('SELECT count(*)::int n FROM v2.state_profiles')).rows[0].n,1);
    assert.equal((await db.query('SELECT count(*)::int n FROM v2.state_versions')).rows[0].n,2);
    await store.close();
    const original=openStore(state.file,state.secret);
    assert.equal(original.profiles.get('cart/test').version,1);
    original.close();
    fs.renameSync(state.file,state.file+'.retired');
    await assert.rejects(open({destination:'wrong'}),/V2_STATE_BINDING/);
    const again=await open();
    assert.equal(again.summary.phase,'restored');
    assert.equal(again.profiles.get('cart/test').version,3);
    assert.equal(again.get(7).removed,true);
    assert.deepEqual(again.customerTrials('u5').map(x=>x.id).sort(),['one','two']);
    assert.equal(again.trial('one').total,102);
    assert.equal(again.sessions.load(sid,Date.now()),null);
    await again.close();
    await db.query('UPDATE v2.state_manifest SET batch=batch-1');
    await assert.rejects(open(),/V2_STATE_BINDING/);
    await db.query('UPDATE v2.state_manifest SET batch=batch+1');
    await db.query('DELETE FROM v2.state_profiles');
    await assert.rejects(open(),/V2_STATE_INCOMPLETE/);
  });
  test('Warehouse audit and profile share COMMIT, including a rejected settings update and a missing watermark',async t=>{
    const {db,open,state}=await setup(t);
    await db.query('CREATE TABLE v2.event(note text)');
    const store=await open();
    const write=name=>store.withProfile(async db=>{
      await db.query('INSERT INTO v2.event VALUES ($1)',[name]);
      return name;
    },value=>store.profiles.set('warehouse',{value}));
    await assert.rejects(store.withProfile(async()=>{throw Error('stale')},()=>assert.fail()),/stale/);
    await Promise.all([write('first'),write('second')]);
    await store.drain();
    assert.equal(store.profiles.get('warehouse').value,'second');
    await db.query('ALTER TABLE v2.state_profiles ADD CONSTRAINT reject_changes CHECK (false) NOT VALID');
    await assert.rejects(write('third'));
    await store.close();
    assert.equal((await db.query('SELECT count(*)::int n FROM v2.event')).rows[0].n,2);
    const check=await open();
    assert.equal(check.profiles.get('warehouse').value,'second');
    await check.close();
    fs.renameSync(state.file+'.pg-v1',state.file+'.unmounted');
    await assert.rejects(open(),/V2_STATE_BINDING/);
  });
  test('Проверочные логины и сессии учитываются при старте только общими числами',async t=>{
    const {open}=await setup(t);
    const store=await open();
    store.profiles.set('manager',{hash:'test'});
    store.profiles.set('owner',{hash:null});
    store.profiles.set('history/access/42',{hash:'test'});
    for(const id of ['shadow.manager','customer.42']){
      store.sessions.save(randomBytes(32).toString('base64url'),{identity:{id},role:id==='shadow.manager'?'manager':'owner',
        expires:Date.now()+3600000});
    }
    await store.close();
    const next=await open();
    assert.deepEqual(next.summary.review,{roleKeys:1,customerKeys:1,roleSessions:1,customerSessions:1});
    assert.doesNotMatch(JSON.stringify(next.summary),/shadow\.manager|customer\.42/);
    await next.close();
  });
  test('The bounded reader pool preserves read-only isolation and discards failed transactions',async t=>{
    const {url}=await setup(t);
    const {enableReadPool,readOnly}=require('../source.cts');
    const close=enableReadPool(url);
    try{
      const read=work=>readOnly(url,undefined,work);
      const inspect=async db=>(await db.query("SELECT pg_backend_pid() pid, current_setting('transaction_read_only') ro")).rows[0];
      const first=await read(inspect);
      assert.equal(first.ro,'on');
      assert.deepEqual(await read(inspect),first);
      await assert.rejects(read(db=>db.query('CREATE TABLE v2.forbidden(id int)')),/source_read/);
      assert.notEqual((await read(inspect)).pid,first.pid);
      const parallel=await Promise.all(Array.from({length:24},()=>read(inspect)));
      assert.ok(new Set(parallel.map(r=>r.pid)).size<=6);
      assert.ok(parallel.every(r=>r.ro==='on'));
    }finally{await close()}
  });
  test('PostgreSQL V2 · wrong key, wrong source and failed commit never authorize a partial restore',async t=>{
    const {db,open}=await setup(t);
    await assert.rejects(open({secret:randomBytes(32).toString('base64url')}),/V2_STATE_SOURCE/);
    await assert.rejects(open({origin:'invalid'}),/V2_STATE_SOURCE/);
    assert.equal((await db.query("SELECT to_regclass('v2.state_manifest') AS t")).rows[0].t,null);
    let fatal=0;
    const store=await open({onFatal:()=>fatal++});
    await db.query('ALTER TABLE v2.state_profiles ADD CONSTRAINT prevent_update CHECK (false) NOT VALID');
    store.saveTrial({id:'two',buyerSubject:'u5'});
    store.profiles.set('cart/test',{version:2});
    await assert.rejects(store.drain());
    assert.equal(store.available(),false);
    assert.equal(fatal,1);
    assert.equal((await db.query('SELECT count(*)::int n FROM v2.state_trials')).rows[0].n,1);
    await store.close();
    const next=await open();
    assert.equal(next.profiles.get('cart/test').version,1);
    await next.close();
  });
}


test('Повтор с той же ревизией корзины и без цены возвращает только свой принятый заказ',t=>{
  const store=openStore(':memory:',randomBytes(32).toString('base64url'));
  t.after(()=>store.close());
  const save=require('../priceOrders.cts').save;
  const input={key:randomUUID(),actor:{id:5},customer:{id:5,phone:'+79000000005',name:'Клиент'},
    record:{details:{kind:'owner'},items:[{id:31,unit:null,qty:1}]}};
  const first=save(store,input);
  assert.deepEqual(save(store,input),first);
  assert.throws(()=>save(store,{...input,actor:{id:6}}));
  assert.throws(()=>save(store,{...input,customer:{...input.customer,id:8}}));
  assert.throws(()=>save(store,{...input,record:{...input.record,items:[{id:31,unit:null,qty:2}]}}));
  assert.equal(store.trials().length,1);
});
if(process.env.NODE_ENV==='test'&&process.env.TEST_DATABASE_URL){
  test('Однократное объединение в PostgreSQL · архив 1С, сайт, V2, новая сессия, сбой и повтор',async t=>{
    const {backfill,importBook}=require('../addressImport.mts');
    const {db,open}=await setup(t);
    const buyer={id:31,role:'breeder',phone:'+79000000031',epoch:3};
    const {phone,id:uid}=buyer;
    const site=id=>({origin:'site',uid,row:{order:{id,user_id:uid}}});
    const archive=(id,props={})=>({origin:'archive',uid,sale:true,
      order:{id,phones:[phone],primary:phone,shared:false},...props});
    const entries=[...[1,2,3,4,5,6,7].map(site),archive(8),archive(9,{needsReview:true}),archive(10)];
    const index={cards:new Map([[uid,buyer]]),forUser:()=>entries,byId:new Map()};
    const history={current:()=>index};
    const address={city:'Москва',street:'ул. Садовая, д. 4',flat:'3',note:'не копировать',label:'офис'};
    await db.query(`CREATE TABLE public.orders(id int,user_id int,created_at timestamptz DEFAULT now(),
      created_by int,address text,details jsonb,status text,cancel_request_id int);
      CREATE TABLE v2.orders(id int,user_id int,kind text,channel text,created_at timestamptz DEFAULT now(),
        details jsonb,status text DEFAULT 'new',acting boolean DEFAULT false);
      CREATE TABLE public.archive_orders(id int,ordered timestamptz DEFAULT now(),posted boolean DEFAULT true,
        total numeric DEFAULT 1,phones text[],data jsonb);
      CREATE TABLE public.archive_contacts(id int,phone text,disposition text,suspect boolean);`);
    await db.query("INSERT INTO archive_contacts VALUES(1,$1,'customer',false)",[phone]);
    for(const [id,note] of [[8,'Адрес доставки: Казань, ул. Школьная, д. 10, кв. 2'],
      [9,'Адрес: Москва, ул. Проездная, д. 15'],[10,'Самовывоз']])
      await db.query('INSERT INTO archive_orders(id,phones,data) VALUES ($1,ARRAY[$2::text],$3)',[id,phone,{note}]);
    for(const [i,fields] of [
      {addr:{...address,entrance:'2'}},{addr:{...address,intercom:'333К'}},
      {recipientOther:true},{for_other:true},{phone:'+79000000005'},{method:'pickup'},{},{},{}
    ].entries()){
      const d={method:'courier',phone,addr:{...address,street:'Запретная, 1'},...fields};
      await db.query('INSERT INTO orders(id,user_id,details,status) VALUES ($1,$2,$3,$4)',
        [i+1,uid,d,i===6?'cancelled':'shipped']);
    }
    await db.query(`INSERT INTO v2.orders(id,user_id,kind,details,acting) VALUES
      (1,$1,'breeder',$2,false),(2,$1,'breeder',$3,true)`,[uid,
      {...address,method:'delivery',buyer_phone:phone,floor:'5'},
      {...address,method:'delivery',buyer_phone:phone,street:'Запретная, 2'}]);
    const store=await open();
    try{
      await assert.rejects(backfill(store,{current:()=>({...index})}),/generation/);
      assert.equal(importBook(store.profiles,buyer,{},false),false);
      const stats=await backfill(store,history);
      assert.deepEqual([stats.site,stats.v2,stats.archive,stats.unique],[2,1,1,2]);
      assert.equal(stats.fromComments,1);
      assert.equal(await backfill(store,history),undefined);
    }finally{await store.close()}
    const again=await open();
    try{
      assert.equal(await backfill(again,history),undefined);
      const personal={addresses:[{...address,entrance:'',intercom:'',floor:'',label:'Дом',note:'моё',id:'saved'}]};
      for(const mismatch of [{id:32},{phone:'+79000000032'},{epoch:4},{role:'owner'}])
        assert.equal(importBook(again.profiles,{...buyer,...mismatch},personal,false),false);
      assert.equal(importBook(again.profiles,buyer,personal,false),true);
      assert.equal(personal.addresses.length,2);
      assert.deepEqual(personal.addresses[0],{...address,id:'saved',label:'Дом',note:'моё',intercom:'333К',entrance:'2',floor:'5'});
      assert.equal(personal.addresses[1].city,'Казань');
      assert.equal(personal.addresses[1].flat,'2');
      assert.doesNotMatch(JSON.stringify(personal),/Запретная|Проездная|не копировать/);
      assert.equal(importBook(again.profiles,buyer,{},false),false);
    }finally{await again.close()}
  });

  test('PostgreSQL V2 · породы клиента и решения администратора сохраняются после перезапуска',async t=>{
    const {open}=await setup(t);
    const review=require('../breedReview.mts');
    const key='personal/live/51/breeder';
    const data={name:'Северная звезда',breed:'Речной спаниель, Горная кошка, Зимний терьер'};
    const store=await open();
    try{
      await store.withProfile(async()=>data,personal=>{
        store.profiles.set(key,{version:'v1',data:personal});
        review.propose(store.profiles,personal.breed);
      });
    }finally{await store.close()}
    const moderation=await open();
    try{
      const {profiles}=moderation;
      assert.deepEqual(profiles.get(key).data,data);
      assert.deepEqual(review.published(profiles),require('../applicationBreeds.cts'));
      const rows=review.pending(profiles);
      assert.deepEqual(rows.map(row=>row.name),data.breed.split(', '));
      const session={role:'admin',identity:{role:'admin'},token:randomUUID()};
      for(const [row,action] of [[rows[0],'approve'],[rows[1],'reject']]){
        const b={id:row.id,action,pet:'dog',token:session.token};
        assert.equal(review.handle({session,profiles,b,post:true,publish(){},send:assert.fail,redirect:to=>to}),review.path);
      }
      await moderation.drain();
    }finally{await moderation.close()}
    const restored=await open();
    try{
      const {profiles}=restored;
      assert.deepEqual(profiles.get(key).data,data);
      review.propose(profiles,data.breed);
      assert.deepEqual(review.pending(profiles).map(row=>row.name),['Зимний терьер']);
      const base=require('../applicationBreeds.cts');
      assert.deepEqual(review.published(profiles),{cat:base.cat,dog:[...base.dog,['Речной спаниель']]});
    }finally{await restored.close()}
  });

  test('PostgreSQL V2 · названия изменяет только сам заводчик, профиль и поиск сохраняются вместе',async t=>{
    const {db,open}=await setup(t);
    await require('../../src/db').applySchema(db,true);
    const {editTitles}=require('../kennelImport.mts');
    const {lookup}=require('../liveAccess.cts');
    const phone='+79000000051',kennel='Лунный свет; Вега';
    await db.query(`INSERT INTO users(id,phone,name,role,password_hash,referral_code)
      VALUES(51,$1,'Клиент','breeder',$2,'r51')`,[phone,require('bcryptjs').hashSync('test',4)]);
    await db.query(`INSERT INTO orders(id,user_id,items,address,total,details) VALUES(35,51,'[]','',100,'{"kind":"breeder"}')`);
    const {identity,user}=await lookup(db,{id:51});
    const buyer={id:51,epoch:user.access_epoch,phone};
    const changed=[];
    const history={kennelsChanged:rows=>changed.push(...rows)};
    const store=await open();
    const apply=()=>store.profiles.set('personal/live/51/breeder',{version:identity.version,data:{name:kennel}});
    try{
      const write=(patch={},customer=buyer,active=true)=>editTitles(store,history,{...identity,...patch},customer,kennel,()=>active,apply);
      for(const patch of [{live:false},{customerId:52},{role:'owner'},{version:'stale'}])
        assert.equal(await write(patch),false);
      assert.equal(await write({},{...buyer,phone:'+79000000052'}),false);
      assert.equal(await write({},buyer,false),false);
      assert.equal(changed.length,0);
      assert.equal(await write(),true);
      assert.equal(changed.length,1);
      assert.equal(changed[0].kennel,kennel);
      const desk=require('../deskBuyers.cts').create(work=>work(db));
      assert.equal((await desk.clients({q:'Вега'})).items[0].kennel,kennel);
    }finally{await store.close()}
    const reopened=await open();
    try{assert.equal(reopened.profiles.get('personal/live/51/breeder').data.name,kennel)}
    finally{await reopened.close()}
  });
}
if(process.env.NODE_ENV==='test'&&process.env.TEST_DATABASE_URL)test('Запуск отделяет проверки от рабочих заказов один раз, сохраняя архив и историю скидки',async t=>{
  const {db,open,sid}=await setup(t);
  await db.query('CREATE TABLE v2.order_cutover(singleton boolean,confirmed_at timestamptz); INSERT INTO v2.order_cutover VALUES(true,now())');
  const before=await open();
  const end=Date.now()+86400000;
  before.profiles.set('catalog/discounts/v1',{revision:2,campaigns:[{name:'Пробная скидка',end},{name:'Январь',end}]});
  await before.drain();
  await before.close();
  await assert.rejects(open({live:true}),/V2_STATE_ALREADY_LIVE/);
  await db.query('UPDATE v2.order_cutover SET confirmed_at=null');
  const live=await open({live:true});
  assert.equal(live.trial('one'),null);
  assert.equal(live.sessions.load(sid,Date.now()),null);
  assert.equal(live.summary.counts.desk_changes,0);
  assert.equal((await db.query('SELECT * FROM ll_prelaunch.state_trials')).rowCount,1);
  assert.equal((await db.query('SELECT * FROM ll_prelaunch.discounts')).rowCount,1);
  const book=live.profiles.get('catalog/discounts/v1');
  assert.equal(book.revision,3);
  assert.ok(book.campaigns[0].stoppedAt);
  assert.equal(book.campaigns[1].stoppedAt,undefined);
  live.saveTrial({id:'after',buyerSubject:'u3'});
  await live.drain();
  await live.close();
  await db.query('UPDATE v2.order_cutover SET confirmed_at=now()');
  const again=await open({live:true});
  assert.equal(again.trial('after').buyerSubject,'u3');
  assert.equal(again.profiles.get('catalog/discounts/v1').revision,3);
  await again.close();
});
