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

  test('PostgreSQL V2 · адреса заказов менеджера сохраняются в своём кабинете один раз',async t=>{
    const {db,open}=await setup(t);
    const ledger=require('../v2Ledger.cts');
    const {lookup}=require('../liveAccess.cts');
    const {seed,update}=require('../shopAddresses.mts');
    await require('../../src/db').applySchema(db,true);
    await ledger.install(db);
    const phone=id=>'+790000000'+id;
    const hash=require('bcryptjs').hashSync(randomUUID(),4);
    for(const id of [61,62,63])await db.query(`INSERT INTO users(id,phone,name,role,password_hash,referral_code)
      VALUES($1,$2,'Тест',$3,$4,$5)`,[id,phone(id),id===63?'manager':'breeder',hash,'ref'+id]);
    const address={city:'Москва',street:'Лесная, 7',flat:'1',floor:'',entrance:'',intercom:''};
    const legacy={method:'courier',kind:'breeder',phone:phone(61),addr:{...address,street:'Садовая, 5',label:'Дача'}};
    await db.query(`INSERT INTO orders(id,user_id,created_by,items,address,total,details) VALUES
      (10,61,63,'[]','',100,$1),(11,61,NULL,'[]','',100,$2),(12,62,NULL,'[]','',100,'{"kind":"owner"}')`,
      [legacy,{...legacy,addr:{...address,street:'Не переносить, 11'}}]);
    const users=new Map();
    for(const id of [61,62]){
      const {identity,user}=await lookup(db,{id});
      users.set(id,{id,phone:user.phone,role:identity.role,epoch:user.access_epoch});
    }
    const owner=users.get(62);
    assert.equal(owner.role,'owner');
    const index={users,cards:users,byId:new Map(),forUser:uid=>(uid===61?[10,11]:[12]).map(id=>
      ({uid,origin:'site',row:{order:{id,user_id:uid,created_by:id===10?63:null}}}))};
    const history={current:()=>index};
    const put=async(id,fields={},uid=61,{channel='desk',acting=false,status='confirmed'}={})=>{
      const kind=users.get(uid).role;
      const details={...address,kind,method:'delivery',buyerSubject:'u'+uid,buyer_phone:phone(uid),
        recipientPhone:phone(uid),recipientOther:false,onecNotes:{delivery:'Служебное'},...fields};
      await db.query(`INSERT INTO v2.orders(id,number,checkout_key,request_hash,channel,actor_id,actor_role,
          acting,user_id,kind,items,details,goods_cents,fee_cents,total_cents,status)
        VALUES($1,$2,$3,repeat('d',64),$4,63,'manager',$5,$6,$7,'[{}]',$8,10000,0,10000,$9)`,
        [id,ledger.number(id),randomUUID(),channel,acting,uid,kind,details,status]);
    };
    await put(101,{addr_label:'Из заказа'});
    await put(102,{flat:'2',addr_label:'Офис'},61,{acting:true});
    await put(103,{flat:'2',addr_label:'',floor:'4'});
    await put(104,{flat:'4',addr_label:'У родителей'},62);
    await put(105,{flat:'5',recipientOther:true});
    await put(106,{flat:'6',recipientPhone:phone(62)});
    await put(107,{flat:'7',buyer_phone:phone(62)});
    await put(108,{flat:'8',buyerSubject:'u62'});
    await put(109,{flat:'9',method:'pickup'});
    await put(110,{flat:'10'},61,{status:'cancelled'});
    await put(111,{flat:'11'},61,{channel:'shop'});
    const {sync,consume}=require('../deskAddressBook.mts');
    const key='personal/live/61/breeder',second='personal/live/62/owner';
    const {identity}=await lookup(db,{id:61});
    const original={...address,id:'home',label:'Мой дом',note:'Позвонить у ворот'};
    const store=await open();
    try{
      store.profiles.set(key,{version:identity.version,data:{favorites:[9],addressVersion:randomUUID(),
        addresses:[original,{...address,id:'work',flat:'2',note:'',label:''}]}});
      const counts=await sync(store,history);
      assert.deepEqual([counts.eligible,counts.added,counts.enriched,counts.named,counts.queued],[5,1,1,2,1]);
      const {data}=store.profiles.get(key);
      assert.deepEqual(data.favorites,[9]);
      assert.equal(data.addresses.length,3);
      assert.deepEqual(data.addresses[0],original);
      assert.deepEqual(data.addresses[1],{...address,id:'work',flat:'2',floor:'4',label:'Офис',note:''});
      assert.equal(data.addresses[2].street,'Садовая, 5');
      assert.equal(data.addresses[2].label,'Дача');
      assert.doesNotMatch(JSON.stringify(data),/Служебное|У родителей/);
      assert.equal(store.profiles.get(second),null);
    }finally{await store.close()}
    const restored=await open();
    try{
      const {profiles}=restored;
      const fresh=()=>{const data={};seed(data);return data};
      for(const patch of [{role:'breeder'},{epoch:owner.epoch+1},{phone:phone(61)}]){
        const data=fresh();
        consume(profiles,{...owner,...patch},data,false);
        assert.deepEqual(data.addresses,[]);
      }
      for(const preview of [true,false]){
        const data=fresh();
        consume(profiles,owner,data,preview);
        assert.deepEqual(data.addresses.map(a=>[a.flat,a.label]),[['4','У родителей']]);
      }
      const empty=fresh();
      consume(profiles,owner,empty,false);
      assert.deepEqual(empty.addresses,[]);
      await put(112,{flat:'12',addr_label:'Питомник'});
      await put(113,{flat:'13',for_other:true});
      const saved=profiles.get(key);
      const stale={...saved,version:'previous'};
      profiles.set(key,stale);
      assert.equal((await sync(restored,history,112)).skipped,1);
      assert.deepEqual(profiles.get(key),stale);
      profiles.set(key,saved);
      assert.equal((await sync(restored,history,112)).added,1);
      assert.equal((await sync(restored,history,113)).eligible,0);
      const profile=profiles.get(key);
      assert.deepEqual(profile.data.addresses.map(a=>a.flat),['1','2','1','12']);
      const last=profile.data.addresses.at(-1);
      assert.equal(last.label,'Питомник');
      const preview=fresh();
      assert.ok(consume(profiles,users.get(61),preview,true));
      assert.equal(preview.addresses.at(-1).label,'Питомник');
      assert.notEqual(preview.addresses.at(-1).id,last.id);
      await sync(restored,history,112);
      assert.deepEqual(profiles.get(key),profile);
      assert.ok(update(profile.data,{action:'address-delete',id:last.id,addressVersion:profile.data.addressVersion}).to);
      profiles.set(key,profile);
      await sync(restored,history,112);
      await sync(restored,history);
      assert.deepEqual(profiles.get(key),profile);
    }finally{await restored.close()}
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

if(process.env.NODE_ENV==='test'&&process.env.TEST_DATABASE_URL)test('Подтверждение на двух соединениях выпускает только одну проверенную версию заказа',async t=>{
  const {db,url}=await setup(t);
  await require('../../src/db').applySchema(db,true);
  const ledger=require('../v2Ledger.cts'),{confirm}=require('../v2Confirmation.cts');
  await ledger.install(db);
  await require('../v2Onec.cts').install(db);
  await require('../v2Bank.cts').install(db);
  const password=randomUUID(),hash=require('bcryptjs').hashSync(password,4);
  const phone=i=>'+7900000000'+i;
  for(const [id,role] of [[1,'breeder'],[2,'manager'],[3,'breeder']])
    await db.query('INSERT INTO users(id,name,phone,role,password_hash,referral_code,is_admin) VALUES($1,$2,$3,$4,$5,$6,$7)',
      [id,'Тест '+id,phone(id),role,hash,'test-'+id,id===1]);
  await db.query("INSERT INTO orders(id,user_id,items,total,address) VALUES(1,3,'[]',1,'')");
  await ledger.heartbeat(db,'onec',true);
  await ledger.heartbeat(db,'bank',true);
  await ledger.activate(db,{confirmedStopped:true,finalNumber:'KM-000001'});
  const key=randomUUID(),version='c'.repeat(64);
  const env={SHADOW_PHONE:phone(1)};
  const details={kind:'breeder',version:2,feeCents:0,payment:'online',method:'pickup'};
  await db.query(`INSERT INTO v2.orders(id,number,checkout_key,request_hash,channel,actor_id,actor_role,acting,user_id,kind,
    items,details,goods_cents,fee_cents,total_cents)
    VALUES(2,'KM-000002',$1,$2,'shop',3,'breeder',false,3,'breeder','[{"qty":2,"unit":100}]',$3,200,0,200)`,
    [key,version,JSON.stringify(details)]);
  await db.query(`UPDATE v2.order_cutover SET last_id=2;
    INSERT INTO v2.queue(order_id,target,job_key,state,reason) VALUES
    (2,'onec','onec/KM-000002','held','manager_confirmation'),(2,'bank','bank/KM-000002','held','awaiting_reconciliation')`);
  const {lookup}=require('../liveAccess.cts'),employee=(await lookup(db,{id:2})).identity;
  const admin={id:'1',epoch:'0',role:'admin'};
  const scope={admin,employee,role:'manager',identity:{role:'manager',id:'acting.manager',owner:{id:'1',epoch:'0'}}};
  const command={scope,key,version,current:()=>true};
  const run=(over={})=>confirm(db,{...command,...over},env);
  const jobs=async()=>(await db.query('SELECT state,attempts FROM v2.queue ORDER BY target')).rows;
  assert.equal(await run({current:()=>false}),null);
  assert.equal(await run({scope:{role:'breeder',identity:(await lookup(db,{id:3})).identity}}),null);
  assert.match(await run({version:'d'.repeat(64)}),/изменился/);
  assert.match(await run(),/склад/);
  assert.deepEqual(await jobs(),Array(2).fill({state:'held',attempts:0}));
  await db.query('UPDATE v2.orders SET details=$1',[JSON.stringify({...details,warehouseRef:randomUUID()})]);
  const other=new Client({connectionString:url});
  await other.connect();
  try{
    const result=await Promise.all([run(),confirm(other,command,env)]);
    assert.equal(result.filter(x=>x.includes('поставлен в очередь')).length,1);
    assert.equal(result.filter(x=>x.includes('уже подтверждён')).length,1);
    assert.deepEqual(await jobs(),[{state:'held',attempts:0},{state:'queued',attempts:0}]);
    const audit=await db.query('SELECT actor_id,employee_id,acting,request_hash FROM v2.order_confirmations');
    assert.deepEqual(audit.rows,[{actor_id:1,employee_id:2,acting:true,request_hash:version}]);
  }finally{await other.end()}
});
