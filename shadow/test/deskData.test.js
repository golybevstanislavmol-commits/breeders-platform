'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const {join}=require('node:path');
const {readFileSync}=require('node:fs');
const {Client}=require('pg');
const {createDesk}=require('../deskData.cts');
const {moscowDay}=require('../../src/delivery/runs');
const {zero}=require('../../src/onec/identity');

const store='Варшавка',wh=randomUUID(),second=randomUUID();
const config=url=>({SHADOW_SOURCE_URL:url,
  SHADOW_PICKUP_WAREHOUSES:JSON.stringify({[store]:wh,СПБ:second,Краснодар:zero,wrong:randomUUID()})});

test('Параметры склада, даты и ограничение пачки проверяются до обращения к источнику', async()=>{
  const desk=createDesk(config('invalid'));
  for(const input of [{ids:''},{ids:'1 OR true'},{ids:'1,,2'},{ids:'2147483648'},
    {ids:Array(26).fill(1)},{store:'Москва'},{store:wh},{date:'2026-02-30'}])
    assert.equal(await desk.inventory({ids:'1',store,...input}),null);
  assert.deepEqual(await desk.inventory({ids:'1',store:'Краснодар'}),{unavailable:true});
  const item={id:1,sku:'A',qty:1};
  for(const input of [{orderWarehouse:wh},{items:[item,item]},{items:[{...item,qty:0}]},
    {lines:'not json',items:null},{date:'2025-02-29'}])
    assert.ok((await desk.validate({orderWarehouse:store,items:[item],...input})).error);
});
test('Список сотрудников не читается при небезопасной транзакции',async t=>{
  t.mock.method(Client.prototype,'connect',async()=>{});
  t.mock.method(Client.prototype,'end',async()=>{});
  const q=t.mock.method(Client.prototype,'query',async()=>({rows:[{ro:'off',isolation:'repeatable read'}]}));
  const desk=createDesk(config('postgres://reader:example@127.0.0.1/test'));
  await assert.rejects(desk.options(),{message:'source_mode'});
  assert.equal(q.mock.callCount(),2);
});

if(process.env.NODE_ENV==='test'&&process.env.TEST_DATABASE_URL){
  test('Склад старого сайта, ревизия привязки и распределение общих серий в READ ONLY',async t=>{
    const url=new URL(process.env.TEST_DATABASE_URL);
    assert.ok(url.protocol==='postgres:'&&url.hostname==='127.0.0.1'&&url.pathname==='/postgres'&&
      !url.hash&&!url.search&&url.username&&url.password,'Local PostgreSQL only');
    const name='ligalap_shadow_desk_'+randomBytes(8).toString('hex');
    const setup=new Client({connectionString:url.href});
    await setup.connect();
    t.after(()=>setup.end());
    await setup.query('CREATE DATABASE '+name);
    url.pathname='/'+name;
    const db=new Client({connectionString:url.href});
    try{
      await db.connect();
      for(const file of ['accounts-and-orders','order-history','club','storefront','onec-exchange'])
        await db.query(readFileSync(join(__dirname,'../../src/db',file+'.sql'),'utf8'));
      const item=randomUUID(),lot=randomUUID(),lot2=randomUUID(),expiry=moscowDay(10);
      await db.query(`INSERT INTO users(name,phone,password_hash,referral_code,role,is_admin,desk_guest)
        SELECT 'Имя '||i,'private-'||i,'secret',i::text,
          CASE WHEN i=2 THEN 'lead_manager' WHEN i=5 THEN 'staff_disabled' ELSE 'manager' END,i=3,i=4
        FROM generate_series(1,6) i;
        INSERT INTO ut_managers(uid,manager_ref,label,revision)
          SELECT id,gen_random_uuid(),'private',9 FROM users WHERE id<>6;`);
      for(const [sku,units,price,active,issue] of [['A',2,100,true],['B',3,120,true],['Z',4,0,false],
        ['DEL-777',4,0,false],['АРХИВ',4,0,false],['ERR',4,0,false,'issue'],['HIDDEN',4,101,false]]){
        await db.query(`INSERT INTO products(brand,name,sku,price,active,onec_ref,onec_pack,onec_units,onec_issue,
           store_stock,stock_snapshot_at,stock)
          VALUES ('Клуб','Фасовка',$1,$2,$3,$4,$5,$6,$7,$8,now(),$9)`,
          [sku,price,active,item,randomUUID(),units,issue,{[store]:price?Math.floor(12/units):999,private:1000},Math.floor(12/units)]);
      }
      await db.query(`INSERT INTO onec_series(id,label,expiry) VALUES ($1,'А', $3),($2,'Б',$4)`,[lot,lot2,expiry,moscowDay(20)]);
      await db.query(`INSERT INTO onec_series_stock(item,variant,warehouse,tracked,lots,available,checked_at)
          VALUES ($1,$2,$3,true,$4,12,now()), ($1,$2,$5,false,'{}',0,now())`,
          [item,zero,wh,{[lot]:6,[lot2]:9},second]);
      const queries=[],original=Client.prototype.query;
      t.mock.method(Client.prototype,'query',function(sql,...params){
        if(this!==db&&this!==setup)queries.push(sql);
        return original.call(this,sql,...params);
      });
      const desk=createDesk(config(url.href));
      const options=await desk.options();
      const inventory=t.mock.method(require('../deskLive.cts'),'createInventory',()=>({
        async load(products,known){
          assert.equal(products.length,3);
          assert.equal(products.filter(p=>p.unpriced).length,1);
          assert.equal(known.get(lot).label,'А');
          return new Map(products.map(p=>[p.id,new Map([store,'СПБ'].map(s=>[s,{
            store_stock:{[store]:Math.floor(20/p.onec_units),СПБ:0},available:s===store?20:0,
            tracked:s===store,lots:s===store?[{id:lot,label:'А',expiry,free:20}]:[],stale:false
          }]))]));
        },
        health:()=>({})
      }));
      const active=createDesk(config(url.href));
      const stop=active.start();
      await stop();
      inventory.mock.restore();
      assert.equal(active.health().fresh,true);
      assert.equal(active.health().coverage.unpricedWithStock,1);
      assert.deepEqual((await active.stocks()).get(3),{[store]:5,СПБ:0});
      const [unpriced]=(await active.inventory({ids:'3',store})).items;
      assert.equal(unpriced.series[0].packs,5);
      assert.equal(unpriced.store_stock[store],5);
      assert.ok((await active.validate({items:[{id:3,qty:5,sku:'Z',
        seriesChoice:[{key:unpriced.series[0].key,packs:5}]}],orderWarehouse:store,order_manager:'2:9'})).items);
      const report=await require('../source.cts').readCatalog(url.href);
      const snapshot=require('../catalog.cts').build(report,report.source,Date.now());
      const beforePreview=queries.length;
      const preview=active.preview(snapshot,[3],store);
      assert.deepEqual(preview.items[0].series,[{label:unpriced.series[0].label,packs:5}]);
      assert.deepEqual(active.preview(snapshot,[3],'СПБ').items[0].series,[]);
      assert.equal(active.preview(snapshot,[3],'Краснодар'),null);
      const changed=require('../catalog.cts').build({...report,excluded:report.excluded.map(p=>
        p.id===3?{...p,onec_units:5}:p)},report.source,Date.now());
      assert.deepEqual(active.preview(changed,[3],store).items[0].series,[]);
      assert.deepEqual(active.preview(changed,[1,3],store).items.map(p=>p.series.length),[1,0]);
      assert.equal(queries.length,beforePreview);
      const submit=()=>active.validate({snapshot,items:[{id:1,qty:1,sku:'A',price:100},
        {id:3,qty:1,sku:'Z',price:0}],orderWarehouse:'СПБ',order_manager:'2:9'});
      assert.deepEqual((await submit()).items.map(l=>l.shortage),[1,1]);
      // Only the fixture writer modifies this temporary database.
      await db.query('UPDATE products SET onec_units=5 WHERE id=3');
      assert.match((await submit()).error,/Фасовка изменилась/);
      await db.query('UPDATE products SET onec_units=4 WHERE id=3');
      await db.query('UPDATE products SET price=100.01 WHERE id=1');
      assert.match((await submit()).error,/прайсе/);
      await db.query('UPDATE products SET price=100 WHERE id=1');
      assert.equal((await submit()).items.length,2);
      assert.deepEqual(options.warehouses,[{id:store,name:'Москва'},{id:'СПБ',name:'Санкт-Петербург'}]);
      assert.deepEqual(options.managers,[{id:1,name:'Имя 1',revision:9,value:'1:9'},
        {id:2,name:'Имя 2',revision:9,value:'2:9'}]);
      assert.deepEqual(options.pickup,[]);
      await db.query(readFileSync(join(__dirname,'../../src/db/search-and-settings.sql'),'utf8'));
      const savePickup=cfg=>db.query("INSERT INTO settings(key,value) VALUES ('checkout',$1) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        [JSON.stringify(cfg)]);
      assert.deepEqual((await desk.options()).pickup,[]);
      await savePickup({pickup:true,pickup_points:[' Москва, ул. Примерная, 15 · 9–18 ','СПБ','СПБ']});
      assert.deepEqual((await desk.options()).pickup,[
        {point:'Москва, ул. Примерная, 15 · 9–18',city:'Москва',address:'ул. Примерная, 15',hours:'9–18',note:''},
        {point:'СПБ',city:'Санкт-Петербург',address:'',hours:'',note:''}]);
      const pickup={point:'Варшавка',city:'Москва',address:'ул. Примерная, 7',hours:'10–18',note:'Вход № 2'};
      const locations=[{...pickup,enabled:true,secret:'private',ref:randomUUID()},
        {...pickup,point:'СПБ',enabled:false},{...pickup,point:'Краснодар',address:'',enabled:true},
        {...pickup,point:randomUUID(),enabled:true}];
      await savePickup({pickup_locations:locations,other:'private'});
      assert.deepEqual((await desk.options()).pickup,[pickup]);
      const stock=await desk.stocks();
      assert.deepEqual([...stock].sort(([a],[b])=>a-b),[[1,{[store]:6}],[2,{[store]:4}],[3,{[store]:3,СПБ:0}]]);
      const count=queries.length;
      assert.equal(await desk.stocks(),stock);
      assert.equal(queries.length,count);
      const check=await desk.diagnostics();
      assert.deepEqual(check,{readOnly:true,warehouses:2,managers:2,products:3,withStock:3,seriesRows:2,tracked:1,fresh:2,withLots:1});
      const result=await desk.inventory({ids:'1,2,3,4,5,6,7',store});
      assert.equal(result.items.length,3);
      const [a,b,z]=result.items;
      assert.equal(result.stale,false);
      assert.equal(a.group,b.group);
      assert.equal(z.group,b.group);
      assert.deepEqual(z.store_stock,{[store]:3});
      assert.deepEqual([a.limit,b.limit,z.limit],[6,4,3]);
      assert.deepEqual(a.series.map(l=>l.packs),[3,4]);
      assert.deepEqual(z.series.map(l=>l.packs),[1,2]);
      const [key,other]=a.series.map(l=>l.key);
      const later=await desk.inventory({ids:[1],store,date:expiry});
      assert.deepEqual(later.items[0].series.map(l=>l.key),[other]);
      const line=(p,n,k)=>({id:p.id,sku:p.sku,qty:n,seriesChoice:k?[{key:k,packs:n,label:'private'}]:null});
      const input={orderWarehouse:store,order_manager:'2:9',items:[line(a,2,key),line(b,2,other)]};
      const saved=await desk.validate({...input,lines:JSON.stringify(input.items),items:undefined});
      assert.deepEqual(saved.manager,options.managers[1]);
      assert.deepEqual(await desk.validate({...input,pickup}),saved);
      for(const field of ['point','city','address','hours','note'])
        assert.match((await desk.validate({...input,pickup:{...pickup,[field]:'новое'}})).error,/самовывоза/);
      await savePickup({pickup_locations:[{...locations[0],hours:'11–20'}]});
      assert.match((await desk.validate({...input,pickup})).error,/самовывоза/);
      await savePickup({pickup_locations:[{...locations[0],enabled:false}]});
      assert.deepEqual((await desk.options()).pickup,[]);
      assert.match((await desk.validate({...input,pickup})).error,/самовывоза/);
      assert.equal(saved.items[0].seriesChoice[0].label,a.series[0].label);
      assert.doesNotMatch(JSON.stringify({options,result,saved,check}),/private|secret|[a-f0-9]{8}-[a-f0-9]{4}-/i);
      for(const change of [{order_manager:'1:8'},{order_manager:'3:9'},{order_manager:''},{date:expiry},
        {items:[line(a,2,key),line(b,1,key)]},{items:[line(a,3,key),line(b,3,other)]},
        {items:[line(a,1,'f'.repeat(32))]},{items:[{...line(a,1,key),qty:2}]},
        {items:[{...line(a,2,key),seriesChoice:[{key,packs:1},{key,packs:1}]}]},
        {items:[{...line(a,1,key),sku:'wrong'}]},{orderWarehouse:'СПБ'}])
        assert.ok((await desk.validate({...input,...change})).error);
      await db.query("UPDATE onec_series_stock SET checked_at=now()-interval '11 minutes'");
      assert.equal((await desk.inventory({ids:'1',store})).stale,true);
      assert.equal((await createDesk(config(url.href)).stocks()).get(3),null);
      const stale=await desk.validate(input);
      assert.match(stale.error,/нет свежих/i);
      assert.deepEqual(stale.seriesNotice.choice,[{key,packs:2}]);
      const auto={...input,items:[line(a,2)]};
      assert.deepEqual((await desk.validate(auto)).items,[{id:1,sku:'A',qty:2}]);
      await db.query('UPDATE ut_managers SET revision=revision+1 WHERE uid=2');
      assert.match((await desk.validate(auto)).error,/менеджера/);
      assert.equal((await db.query('SELECT count(*)::int n FROM orders')).rows[0].n,0);
      assert.equal(queries.filter(q=>q==='BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY').length,
        queries.filter(q=>q==='ROLLBACK').length);
      assert.ok(queries.every(sql=>/^(SELECT|BEGIN|ROLLBACK|WITH)\b/.test(sql)));
      assert.doesNotMatch(queries.join(' '),/\b(?:INSERT|UPDATE|DELETE|ALTER|LOCK)\b|FOR SHARE|password_hash|phone/i);
    }finally{
      await db.end();
      await setup.query('DROP DATABASE '+name);
    }
  });
}
