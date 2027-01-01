'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {openMemory}=require('../v2Memory.cts');
const {web}=require('../http.cts');
const {openStore}=require('../store.cts');
const {create,matches}=require('../logistics.cts');
const geo=require('../logisticsGeo.cts');
const {allowed}=require('../roles.mts');

const zone={id:'central',name:'Внутри кольца',warehouse:'Москва',active:true,
  days:[1,2,3,4,5,6,7],price:250.75,min:1000,freeFrom:3000,polygon:[[37,55],[38,55],[38,56],[37,56]]};
const config={enabled:true,zones:[zone]};
const input={city:'Москва',street:'ул. Тверская, д. 13, кв. 72, домофон 154',flat:'876',name:'CLIENT_PRIVATE',phone:'+70000000011'};
const mockAddress={data:{region_with_type:'г Москва',city_with_type:'г Москва',street_with_type:'ул Тверская',
  house:'13',house_type:'д',geo_lon:'37.61',geo_lat:'55.75',qc_geo:'0'}};
test('Геокодирование дома не отправляет данные получателя, не доверяет координатам формы и не кэширует цены',async()=>{
  const calls=[];
  const g=geo.create({SHADOW_MODE:'mirror',V2_SETTINGS:'local',V2_DADATA_TOKEN:'mock'},{
    request:async(url,opts)=>{
      calls.push([url,opts.body]);
      return Response.json({suggestions:[mockAddress]});
    }
  });
  const [paid,free]=await Promise.all([g.estimate(config,{...input,lon:1,lat:1,exact:true},2999.99),g.estimate(config,input,3000)]);
  assert.equal(calls.length,1);
  assert.match(calls[0][0],/^https:\/\/suggestions\.dadata\.ru\//);
  assert.equal(JSON.parse(calls[0][1]).query,'Москва, ул. Тверская, д. 13');
  assert.equal(paid.address.exact,true);
  assert.equal(paid.quote.price,250.75);
  assert.equal(free.quote.price,0);
  assert.equal((await g.estimate(config,input,999)).quote.belowMinimum,true);
  assert.equal((await g.check('55.75,37.61',config,2000)).quote.zoneId,zone.id);
  assert.equal((await g.check('55.75,39',config,2000)).quote.price,null);
  assert.equal((await g.check('55,37',config,2000)).quote.price,null);
  assert.equal((await g.estimate(config,{city:'Москва',street:'СЕКРЕТ Иван Иванович',lon:37.61,lat:55.75,exact:true},2000)).quote.price,null);
  assert.equal(calls.length,1);
});

test('Админские маршруты ограничены точными адресами и ролью',()=>{
  for(const path of ['/admin/delivery','/admin/delivery/runs?day=2027-01-05','/admin/checkout']){
    assert.ok(matches(path));
    for(const role of ['breeder','manager','lead','applicant','owner'])assert.ok(!allowed(role,path,false));
  }
  assert.ok(!matches('/admin/delivery/runs?day=2027-02-30'));
  assert.ok(!matches('/admin/delivery/runs?day=pending&other'));
  assert.ok(matches('/admin/delivery/runs?day=&warehouse=none&route=1234567890abcdef'));
  assert.ok(!matches('/admin/delivery/runs?warehouse=none&warehouse=none'));
  assert.ok(!matches('/admin/delivery/runs?day=pending&route=1234'));
  assert.ok(!matches('/admin/delivery/check'));
  assert.ok(!matches('/admin/delivery/runs',true));
  assert.throws(()=>create({SHADOW_MODE:'mirror',SHADOW_SOURCE_URL:'postgres://local:local@postgres.railway.internal/source'}));
});

test('Зоны и самовывоз в изолированной V2. Проверка, запись, доступ и конфликт ревизий',async t=>{
  const db=await openMemory();
  t.after(()=>db.close());
  const store=openStore(':memory:',randomBytes(32).toString('base64url'));
  t.after(()=>store.close());
  await db.exec("ALTER TABLE public.settings DROP CONSTRAINT settings_pkey; SET search_path=pg_catalog");
  const logistics=create({},{connect:fn=>fn(db)});
  const server=web({store,logistics,status:()=>({}),access:{
    login:async()=>({id:'7',epoch:'1'}),current:async()=>true}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.close();server.closeAllConnections()});
  const origin='http://127.0.0.1:'+server.address().port;
  let cookie='';
  const visit=(path,body,form=false)=>fetch(origin+path,{redirect:'manual',headers:{origin,cookie,
    ...(!form&&body?{'content-type':'application/json'}:{})},...(body&&{method:'POST',body:form?new URLSearchParams(body):JSON.stringify(body)})});
  const main='/admin/delivery';
  const districts=await visit('/districts/index.json');
  assert.equal(districts.status,200);
  assert.match(districts.headers.get('content-type'),/^application\/json/);
  assert.ok(Object.keys((await districts.json()).regions).length>1);
  const border=await visit('/'+require('../../src/delivery/config').mkadFile);
  assert.equal(border.status,200);
  assert.match(border.headers.get('content-type'),/^application\/geo\+json/);
  const login=await (await visit(main)).text();
  assert.match(login,/name="resume" value="\/admin\/delivery"/);
  assert.doesNotMatch(login,/data-state=/);
  assert.equal((await visit(main,{config})).status,403);
  const session=await visit('/login',{phone:'70000000000',password:'local',role:'admin',resume:main},true);
  assert.equal(session.headers.get('location'),main);
  cookie=session.headers.get('set-cookie').split(';')[0];
  const body=await (await visit(main)).text();
  const token=body.match(/data-token="([^"]+)"/)[1];
  const {revision}=JSON.parse(body.match(/data-state="([^"]+)"/)[1].replaceAll('&quot;','"'));
  const data={token,revision,config};
  assert.equal((await visit(main,{...data,token:{}})).status,403);
  assert.equal((await visit(main,{...data,config:{zones:[{...zone,price:-1}]}})).status,422);
  const trial=await (await visit(main+'/check',{token,config,goods:1999.99,query:'55.75,37.61'})).json();
  assert.equal(trial.quote.price,250.75);
  assert.equal((await db.query("SELECT * FROM public.settings WHERE key='delivery_zones'")).rowCount,0);
  const saved=await (await visit(main,data)).json();
  assert.equal(saved.ok,true);
  assert.notEqual(saved.revision,revision);
  assert.equal((await visit(main,data)).status,409);
  assert.equal((await visit(main,{...data,revision:saved.revision})).status,200);
  const form=await (await visit('/admin/checkout')).text();
  const key=form.match(/name="revision" value="([^"]+)"/)[1];
  const values={token,revision:key,courier:'1',days:'5',slots:'',free_from:'',courier_price:'200',courier_note:'',pickup_enabled_0:'1',
    pickup_address_0:'Тестовая, 10',pickup_hours_0:'9–18',pickup_note_0:'Ворота'};
  assert.equal((await visit('/admin/checkout',{...values,payments:'foo'},true)).status,422);
  assert.equal((await visit('/admin/checkout',values,true)).status,303);
  assert.equal((await visit('/admin/checkout',values,true)).status,409);
  const current=await require('../deskTerms.mts').read(db);
  assert.equal(current.checkout.pickup_locations[0].address,'Тестовая, 10');
  assert.ok(current.zones.enabled);
  assert.equal(current.zones.zones[0].price,250.75);
  await db.query('CREATE SCHEMA v2');
  await require('../v2Ledger.cts').install(db);
  const result=await logistics.probe({
    terms:require('../deskTerms.mts').create(fn=>fn(db),{}),
    options:async()=>({pickup:[{point:'Варшавка'}]})
  });
  assert.equal(result.stage,'complete',JSON.stringify(result));
  assert.ok(result.pickupZero&&result.map&&result.pickupForm&&result.runs.rendered);
  assert.equal(result.cases[0].price,null);
  assert.ok(!JSON.stringify(result).includes('Тестовая'));
  const defaults=(await require('../../src/delivery/config').load({query:async()=>({rows:[]})})).config;
  await db.query("UPDATE public.settings SET value=$1 WHERE key='delivery_zones'",[JSON.stringify({...defaults,enabled:true})]);
  const provider=geo.create({SHADOW_MODE:'mirror',V2_SETTINGS:'local',V2_DADATA_TOKEN:'test'},{
    request:async()=>Response.json({suggestions:[mockAddress]})
  });
  const checks=await create({},{connect:fn=>fn(db),geo:provider}).probe({
    terms:require('../deskTerms.mts').create(fn=>fn(db),{}),options:async()=>({pickup:[{point:'Варшавка'}]})
  });
  assert.equal(checks.stage,'complete');
  assert.equal(checks.runs.filters,true);
  assert.deepEqual(checks.draft,{admin:250.75,manager:250.75,buyer:250.75,minimum:true,
    atMinimum:250.75,belowFree:250.75,threshold:0,mismatch:true,boundary:true,outside:true,excluded:true,unchanged:true});
});

test('Экран карты сохраняет исходные кольца и передаёт только доступность провайдеров',()=>{
  const {mkadTemplate,ckadTemplate}=require('../../src/delivery/config');
  const {render,assets}=require('../logisticsMap.cts');
  const mkad=mkadTemplate(),ckad=ckadTemplate();
  const edited={...ckad,polygon:zone.polygon,name:'Рейс «А» <1> & "Б"'};
  const config={enabled:true,zones:[mkad,edited]};
  const html=render({config,token:'form-token',nonce:'local-nonce',revision:'current',
    status:{suggestYandex:true,dadata:true,secret:'do-not-render'}});
  assert.doesNotMatch(html,/do-not-render|<1>|https?:\/\/[^"]+\.js/);
  const state=JSON.parse(html.match(/data-state="([^"]+)"/)[1]
    .replaceAll('&quot;','"').replaceAll('&lt;','<').replaceAll('&gt;','>').replaceAll('&amp;','&'));
  assert.deepEqual(state.config,config);
  assert.equal(state.mkad.polygon,undefined);
  assert.deepEqual(state.ckad.polygon,ckad.polygon);
  assert.deepEqual(state.status,{suggestYandex:true,dadata:true,yandex:false});
  assert.match(html,/id="da-compare"/);
  assert.equal((html.match(/id="da-template"/g)||[]).length,1);
  const scripts=[...html.matchAll(/<script\b[^>]*>/g)].map(([tag])=>{
    assert.match(tag,/nonce="local-nonce"/);
    const path=tag.match(/src="([^"]+)"/)[1];
    assert.equal(assets.get(path)?.type,'text/javascript');
    return path;
  });
  assert.equal(scripts.at(-1),'/logisticsMapLocal.js');
  assert.equal(scripts.length,new Set(scripts).size);
});
