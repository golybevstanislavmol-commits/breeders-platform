'use strict';
// Нужны зависимости проекта, полная локальная история ветки и TEST_DATABASE_URL
// для базы postgres на 127.0.0.1 с правом создать и удалить одноразовую базу.
// NODE_ENV=test TEST_PORT=45688 node --test docs/superpowers/cjm38/results/acceptance/migrations.cjs
const test=require('node:test');
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {readFileSync}=require('node:fs');
const {resolve}=require('node:path');
const root=resolve(__dirname,'../../../../..');
const {startLocal}=require(resolve(root,'scripts/local-test'));

// V1 создаёт штатный локальный стенд. Для V2 берём обе последовательности
// SQL из соответствующих src/db.js. Предыдущую схему не эмулируем удалением полей.
// Общий tree опубликованного 8d2456b652f41fa8d458a2127658552c9f37e877
// и локального 84d2f72e79396345f9f36f7b166e33b22bb20c93. По сети ничего не загружаем.
const tree='8294f4490cd71fc6f719ac79651747399d4e020c';
const object=(...args)=>execFileSync('git',['--no-lazy-fetch','cat-file',...args],{cwd:root,encoding:'utf8'});
const previous=file=>object('blob',tree+':src/'+file);
const current=file=>readFileSync(resolve(root,'src',file),'utf8');
function migrations(read){
  const files=[...read('db.js').matchAll(/['"](v2-[a-z0-9-]+\.sql)['"]/g)].map(m=>m[1]);
  assert.ok(files.includes('v2-led.sql')&&files.includes('v2-rep.sql'));
  return files.map(name=>read('db/'+name)).join('\n');
}

test('CJM 39 · обновление V2 с дерева 8294f44 и два повтора с заполненными LED и REP',async t=>{
  assert.equal(process.env.NODE_ENV,'test');
  assert.equal(object('-t',tree).trim(),'tree');
  const before=migrations(previous),after=migrations(current);
  const {db,close}=await startLocal({iam:false,onBlocked:()=>assert.fail('Внешний вызов')});
  t.after(close);
  const rows=async (sql,...args)=>(await db.query(sql,args)).rows;
  const one=async (...args)=>(await rows(...args))[0];
  assert.match((await one('SELECT current_database() AS name')).name,/^ligalap_test_[a-f0-9]{16}$/);
  await db.query(before);
  assert.deepEqual(await one(`SELECT to_regclass('rep_pins') AS pins,
    EXISTS(SELECT FROM pg_attribute WHERE attrelid='led_credits'::regclass AND attname='attribution_case') AS link`),
    {pins:null,link:false});

  const member=async(kind,phone)=>{
    const {id}=await one("INSERT INTO users(phone,name,password_hash,referral_code) VALUES($1,'Тест','!',$2) RETURNING id",phone,kind);
    await rows("INSERT INTO iam_memberships(user_id,kind,status,basis) VALUES($1,$2,'approved','application')",id,kind);
    return id;
  };
  const owner=await member('owner','+79000000001'),breeder=await member('breeder','+79000000002');
  const {id:pet}=await one('INSERT INTO iam_pets(owner_id,breeder_id) VALUES($1,$2) RETURNING id',owner,breeder);
  const {id:kennel}=await one("INSERT INTO kennel_sites(user_id,slug,title) VALUES($1,'trial','Тест') RETURNING id",breeder);
  const {id:pid}=await one("INSERT INTO products(brand,name,sku,pack,price) VALUES('Тест','Корм','FIXTURE','1 кг',100) RETURNING id");
  await rows("INSERT INTO iam_attribution(owner_id,pet_id,breeder_id) VALUES($1,$2,$3)",owner,pet,breeder);
  await rows("INSERT INTO rep_reminders(user_id,kind,pid,day) VALUES($1,'owner',$2,'2027-01-01')",owner,pid);
  async function credit(ref,link){
    const {id}=await one("INSERT INTO orders(user_id,total,items,address) VALUES($1,100,'[]','Тест') RETURNING id",owner);
    await rows(`INSERT INTO level_spending(order_id,user_id,kind,version_id,snapshot)
      SELECT $1,$2,kind,id,$3 FROM level_versions WHERE kind='owner' ORDER BY starts_at DESC LIMIT 1`,
      id,owner,{lines:[{id:pid,qty:1,cash:10000}]});
    await rows(`INSERT INTO level_purchases(ref,user_id,kind,revision,credited_at,archive,cash,returned)
      VALUES($1,$2,'owner',1,now(),false,10000,0)`,ref,owner);
    await rows(`INSERT INTO level_lots(user_id,kind,source,version_id,amount)
      SELECT user_id,kind,'sale:'||order_id,version_id,3 FROM level_spending WHERE order_id=$1`,id);
    if(link)await rows('INSERT INTO led_credits(order_id,ref,credited_at,earned,attribution_case) VALUES($1,$2,now(),3,$3)',id,ref,link);
    else await rows('INSERT INTO led_credits(order_id,ref,credited_at,earned) VALUES($1,$2,now(),3)',id,ref);
  }
  const snapshot=async()=>{
    const data={};
    for(const table of ['orders','level_spending','level_purchases','level_lots','iam_attribution_cases','rep_reminders','rep_lines']){
      data[table]=await rows('SELECT to_jsonb(t) AS row FROM '+table+' t ORDER BY 1');
    }
    data.credits=await rows("SELECT to_jsonb(t)-'attribution_case'-'rate_bps' AS row FROM led_credits t ORDER BY 1");
    return data;
  };
  await credit('UT-OLD');
  const {id:incident}=await one(`INSERT INTO iam_attribution_cases(pet_id,reason,previous_breeder)
    VALUES($1,'Проверка',$2) RETURNING id`,pet,breeder);
  const {order_id:order}=await one("SELECT order_id FROM led_credits WHERE ref='UT-OLD'");
  // Legacy decisions have no explicit task reference. Do not guess among duplicates.
  const create=async(n)=>one(`WITH draft AS (
    INSERT INTO ord_attempts(token,actor,buyer,kind,scope,base_id,base_revision,quote,proposed,sent_at)
      VALUES(gen_random_uuid(),$1,$1,'owner','test',$2,1,'{}','{}',now()+$3::int*interval '1 hour') RETURNING token,sent_at
    ), tasks AS (
    INSERT INTO crm_tasks(subject,order_id,creator,title,due_at,created)
      SELECT 'test',$2,$1,'Рассмотреть изменения покупателя',now(),sent_at
      FROM draft CROSS JOIN generate_series(1,$3::int) RETURNING id)
    SELECT token,id FROM draft CROSS JOIN tasks LIMIT 1`,owner,order,n);
  const exact=await create(1),ambiguous=await create(2);
  const legacy=await snapshot();
  await db.query(after);
  assert.deepEqual(await snapshot(),legacy);
  assert.deepEqual(await rows('SELECT attribution_case,rate_bps FROM led_credits'),[{attribution_case:null,rate_bps:null}]);
  assert.deepEqual(await rows('SELECT * FROM rep_pins'),[]);
  await rows('INSERT INTO rep_pins(pet_id,kennel_id,pid) VALUES($1,NULL,$3),(NULL,$2,$3)',pet,kennel,pid);
  await credit('UT-NEW',incident);
  await rows("UPDATE led_credits SET rate_bps=300 WHERE ref='UT-NEW'");
  const populated=await snapshot();
  assert.equal(populated.rep_lines.length,2);
  for(let i=0;i<2;i++){
    await db.query(after);
    assert.deepEqual(await snapshot(),populated);
    assert.deepEqual(await rows('SELECT proposal_task FROM ord_attempts WHERE token=$1',exact.token),[{proposal_task:exact.id}]);
    assert.deepEqual(await rows('SELECT proposal_task FROM ord_attempts WHERE token=$1',ambiguous.token),[{proposal_task:null}]);
    assert.deepEqual(await rows('SELECT * FROM rep_pins ORDER BY pet_id NULLS LAST'),
      [{pet_id:pet,kennel_id:null,pid},{pet_id:null,kennel_id:kennel,pid}]);
    assert.deepEqual(await rows('SELECT ref,attribution_case,rate_bps FROM led_credits ORDER BY ref'),
      [{ref:'UT-NEW',attribution_case:incident,rate_bps:300},{ref:'UT-OLD',attribution_case:null,rate_bps:null}]);
  }
  await assert.rejects(rows("UPDATE led_credits SET rate_bps=10001 WHERE ref='UT-NEW'"),{code:'23514'});
  await assert.rejects(rows('INSERT INTO rep_pins(pet_id,pid) VALUES($1,$2)',pet,pid),{code:'23505'});
  await assert.rejects(rows("UPDATE led_credits SET attribution_case=-1 WHERE ref='UT-OLD'"),{code:'23503'});
});
