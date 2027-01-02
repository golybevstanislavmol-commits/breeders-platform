'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createServer,request}=require('node:http');
const {readFileSync}=require('node:fs');
const {PGlite}=require('@electric-sql/pglite');
const {create,matches}=require('../kennel.cts');

test('Маршруты питомников не перехватывают оплату и другие разделы',()=>{
  for(const path of ['/app/site','/app/site/animals/new','/k/iris','/k/iris/apply?litter=12','/p/xxx-t.webp?v=2','/kennel.css?v=6'])
    assert.ok(matches(path));
  for(const path of ['/app/sites','/k','/p/101','/catalog','/v2/pay/abc','/app/siteX'])assert.ok(!matches(path));
});

test('Общий шаблон без настроек Shadow сохраняет исходную форму',()=>{
  const form=String(require('../../src/siteViews').publicApply({
    s:{base:'/k/iris',title:'Ирис',apply_open:true,slug:'iris',pathOnly:true},litters:[],values:{},base:'https://example.invalid'
  }));
  assert.match(form,/заводчик увидит их, чтобы связаться со мной/);
  assert.doesNotMatch(form,/consentVersion|consentRecipient|\/consent\/kennel/);
});

test('Питомник · черновик, публикация, фото, помёт, заявка, смена питомника и закрытие',async t=>{
  const memory=await PGlite.create();
  t.after(()=>memory.close());
  await memory.exec(`CREATE SCHEMA ll_sites;
    SET search_path=ll_sites,pg_catalog;
    CREATE TABLE users(id int primary key,name text,kennel text,breeds text,city text);
    INSERT INTO users(id,name,kennel,city) VALUES (1,'Тест','Ирис','Москва'),(2,'Другой',null,null),(-3,'Демо',null,null);`);
  for(const name of ['kennels','offspring-and-calendar','multiple-kennels'])
    await memory.exec(readFileSync(__dirname+'/../../src/db/'+name+'.sql','utf8'));
  // Upgrade an existing imported database twice. Do not reimport any data
  // or ascribe consent to inquiries that predate the new form.
  await memory.exec(`CREATE TABLE import_state(singleton boolean PRIMARY KEY,version integer,counts jsonb);
    INSERT INTO import_state VALUES(true,1,'{}');
    INSERT INTO inquiries(user_id,name) VALUES(2,'Прежняя заявка')`);
  for(let i=0;i<2;i++)await require('../siteDatabase.cts').install(memory);
  assert.deepEqual((await memory.query(`SELECT consent_version,consent_at,consent_kennel_title,consent_owner_id
    FROM inquiries`)).rows,[{consent_version:null,consent_at:null,consent_kennel_title:null,consent_owner_id:null}]);
  const db={async query(...args){
    const result=await memory.query(...args);
    for(const row of result.rows)if(row.b instanceof Uint8Array)row.b=Buffer.from(row.b);
    return result;
  }};
  const sessions={1:{},2:{},'-3':{}};
  const server=createServer((req,res)=>{
    const userId=Number(req.headers.user);
    const session=sessions[userId];
    const send=(code,body)=>{res.writeHead(code,{'Content-Type':'text/html; charset=utf-8'});res.end(body)};
    kennel.handle({req,res,role:req.headers.role||'breeder',userId,session,send,token:session&&'form-token',
      profile:session&&Object.assign(session,{role:'breeder',token:'form-token',warehouses:[{id:'СПБ',name:'Санкт-Петербург'}]})});
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port;
  const kennel=create({connect:fn=>fn(db),base,domain:'ligalap.ru'});
  assert.equal(kennel.subdomain('iris.ligalap.ru'),true);
  for(const name of ['test.ligalap.ru','www.ligalap.ru','foo.iris.ligalap.ru','iris.ligalap.ru.other'])
    assert.equal(kennel.subdomain(name),false);
  const store=require('../store.cts').openStore(':memory:',require('node:crypto').randomBytes(32).toString('base64url'));
  const shadow=require('../http.cts').web({store,kennel,sites:{health:()=>({ready:true})},training:true,
    publicHost:'example.invalid',access:{login:async()=>null,current:async()=>false},status:()=>({})});
  await new Promise(resolve=>shadow.listen(0,'127.0.0.1',resolve));
  t.after(()=>{shadow.close();shadow.closeAllConnections();store.close()});
  const {productionHost,rootHost}=require('../publicHost.mts');
  const access={login:async()=>null,current:async()=>false};
  const live=require('../http.cts').web({store,publicHost:productionHost,access,liveAccess:access,status:()=>({}),
    kennel:create({connect:fn=>fn(db),base:'https://'+productionHost,domain:rootHost}),sites:{health:()=>({ready:true})}});
  await new Promise(resolve=>live.listen(0,'127.0.0.1',resolve));
  t.after(()=>{live.close();live.closeAllConnections()});
  function child(path,status=200,name='iris',post=false,origin='https://'+name+'.ligalap.ru',target=shadow){
    return new Promise((resolve,reject)=>{
      const headers={host:name+'.ligalap.ru','x-forwarded-proto':'https',cookie:'ll_shadow=invalid; __Host-ll_v2=invalid',
        ...(post&&{'content-type':'application/x-www-form-urlencoded',origin})};
      const req=request({host:'127.0.0.1',port:target.address().port,path,headers,method:post?'POST':'GET'},res=>{
        const data=[];
        res.on('data',chunk=>data.push(chunk));
        res.on('end',()=>{
          if(res.statusCode!==status||res.headers['set-cookie'])return reject(Error(path+' '+res.statusCode));
          resolve(Buffer.concat(data).toString());
        });
      });
      req.on('error',reject);
      req.end(post?String(new URLSearchParams(post)):undefined);
    });
  }
  const get=async(path,user=1,status=200,role='breeder')=>{
    const res=await fetch(base+path,{headers:{user,role},redirect:'manual'});
    assert.equal(res.status,status,path);
    return res;
  };
  const post=async(path,values,user=1,status=303)=>{
    const body=values instanceof FormData?values:new URLSearchParams(values);
    if(user&&!body.has('token'))body.append('token','form-token');
    const res=await fetch(base+path,{method:'POST',headers:{user,origin:base},body,redirect:'manual'});
    assert.equal(res.status,status,path);
    return res.headers.get('location');
  };
  const admin='/app/site',site='/k/iris';
  await get(admin,0,403);
  await get(admin,1,403,'owner');
  assert.match(await (await get(admin)).text(),/name="token" value="form-token"/);
  sessions[1].personal={name:'Северный луч'};
  const prefilled=await (await get(admin)).text();
  assert.match(prefilled,/name="title"[^>]*value="Северный луч"/);
  assert.match(prefilled,/Название подставлено из профиля/);
  assert.match(prefilled,/href="\/style.css/);
  assert.match(prefilled,/class="ll-shop-head"/);
  assert.match(prefilled,/class="dc-search"/);
  assert.match(prefilled,/name="returnTo" value="\/app\/site"/);
  assert.equal(prefilled.match(/class="ll-head"/g).length,1);
  assert.doesNotMatch(await (await get(admin,2)).text(),/Северный луч/);
  await post(admin,{token:'bad',title:'Ирис'},1,403);
  assert.equal(await post(admin,{title:'Ирис',slug:'iris'}),admin);
  const settings=await (await get(admin)).text();
  assert.equal(settings.split('href="'+base+'/privacy"').length,2);
  assert.ok(settings.includes('href="'+base+'/privacy" target="_blank" rel="noopener noreferrer"'));
  assert.match(settings,/\/k\/iris\?preview=1/);
  assert.match(settings,/https:\/\/iris\.ligalap\.ru/);
  assert.match(settings,/Предпросмотр/);
  assert.doesNotMatch(settings,/Северный луч|Название подставлено из профиля/);
  assert.doesNotMatch(settings,/\son(click|submit|change)=/);
  assert.match(await (await get(site)).text(),/Черновик/);
  await get(site,0,404);
  await get(site+'?preview=1',2,404);
  await child('/?preview=1',404);
  const publicSite=(path,status=200)=>child(path,status,'iris',false,undefined,live);
  await publicSite('/?preview=1',404);
  await publicSite('/account',404);
  await publicSite('/v2/pay/node',404);
  await child('/app/site',404);
  await child('/v2/pay/node',404);
  await child('/k/iris',404);
  await post(site+'/apply',{name:'Пример'},0,404);
  const upload=new FormData();
  upload.set('name','Астра');
  const image=await require('sharp')({create:{width:32,height:24,channels:3,background:'blue'}}).png().toBuffer();
  upload.set('photos',new Blob([image],{type:'image/png'}),'cover.png');
  assert.equal(await post(admin+'/animals',upload),admin+'/animals/1');
  const key=(await db.query('SELECT key FROM photos')).rows[0].key;
  const img='/p/'+key+'-t.webp?v=2';
  assert.equal((await get(img)).headers.get('content-type'),'image/webp');
  await get(img,0,404);
  await get(img,2,404);
  await post(admin+'/litters',{status:'born',breed:'Шпиц',is_public:'1'});
  await post(admin+'/litters/1/kids',{name:'Роза',sex:'f',is_public:'1',status:'available'});
  for(const path of ['animals','animals/new','animals/1','litters','litters/new','litters/1','litters/1/kids/new','kids/1',
    'gallery','form','calendar','calendar/done','calendar/new','inquiries']){
    const body=await (await get(admin+'/'+path)).text();
    assert.doesNotMatch(body,/ on(?:click|submit|change)=|<script>|href="\/app\/(?:litters|invitations)/);
    for(const form of body.match(/<form [^>]*action="\/app\/site[^"]*"[^>]*>[\s\S]*?<\/form>/g)||[]){
      assert.equal(form.match(/name="token" value="form-token"/g)?.length,1,path);
      assert.equal(form.match(/name="kennelContext" value="1"/g)?.length,1,path);
    }
    if(path==='animals/1'){
      assert.match(body,/data-confirm="Удалить животное и все его фото\?"/);
      assert.match(body,/data-confirm="Удалить фото\?"/);
    }
  }
  await post(admin+'/publish',{on:'1'});
  const publicResponse=await get(site,0);
  const publicBody=await publicResponse.text();
  assert.match(publicBody,/Ирис/);
  assert.doesNotMatch(publicBody,/form-token|kennelContext|fonts\.googleapis|\/app\/site/);
  const nonce=publicResponse.headers.get('content-security-policy').match(/script-src 'nonce-([\w-]+)'/)[1];
  const tags=publicBody.match(/<(?:style|script)\b[^>]*>/g);
  assert.equal(tags.length,4);
  assert.ok(tags.every(tag=>tag.includes('nonce="'+nonce+'"')));
  assert.match(await (await get(site+'/l/1',0)).text(),/Роза/);
  await get(img,0,404);
  await get(site+'/a/1',0,404);
  await post(admin+'/animals/1',{name:'Астра',is_public:'1'});
  assert.match(await (await get(site+'/a/1',0)).text(),/Астра/);
  await get(img,0);
  assert.match(await child('/'),/Ирис/);
  assert.match(await publicSite('/'),/Ирис/);
  assert.ok((await publicSite('/apply')).includes('https://'+productionHost+'/privacy'));
  await publicSite(img);
  await child('/a/1');
  await child('/l/1');
  await child('/gallery');
  function agreement(markup){
    for(const endpoint of ['/privacy','/consent/kennel']){
      const href='href="'+base+endpoint+'"';
      assert.equal(markup.split(href).length,2);
      assert.ok(markup.includes(href+' target="_blank" rel="noopener noreferrer"'));
    }
    assert.match(markup,/передачу данных заявки владельцу питомника «Ирис»/);
    assert.equal((markup.match(/name="consent"/g)||[]).length,1);
    const checkbox=markup.match(/<input [^>]*name="consent"[^>]*>/)?.[0];
    assert.match(checkbox,/type="checkbox"/);
    assert.match(checkbox,/value="1"/);
    assert.match(checkbox,/\srequired\b/);
    assert.doesNotMatch(checkbox,/\schecked\b/);
    const read=name=>markup.match(new RegExp('name="'+name+'" value="([^"]+)"'))[1];
    assert.equal(read('consentVersion'),require('../privacy.cts').versions.kennel);
    return {consent:'1',consentVersion:read('consentVersion'),consentRecipient:read('consentRecipient')};
  }
  const fromChild={name:'Тест',email:'host@example.invalid',...agreement(await child('/apply?kid=1'))};
  await child(img);
  await child(img,404,'mimosa');
  for(const path of ['/kennel.css?v=6','/kennel.js?v=2','/favicon.ico?v=2','/brand/ligalap.svg?v=2','/shadow-shell.css?v=4','/deskPhone.js'])
    await child(path);
  await child('/apply',403,'iris',fromChild,'https://other.ligalap.ru');
  const apply=site+'/apply';
  const values={name:'Пример',email:'buyer@example.invalid',kid:'1',
    ...agreement(await (await get(apply+'?kid=1',0)).text())};
  for(const consent of ['0','yes','',false])await post(apply,{...values,consent},0,422);
  const {consent,...missing}=fromChild;
  assert.match(await child('/apply',422,'iris',missing),/Нужно согласие/);
  await post(apply,{...values,consentVersion:'old'},0,409);
  await post(apply,{...values,consentRecipient:'invalid'},0,409);
  await db.query("UPDATE kennel_sites SET title='Другой <питомник>' WHERE slug='iris'");
  const changed=await child('/apply',409,'iris',fromChild);
  assert.match(changed,/Проверьте получателя/);
  assert.match(changed,/владельцу питомника «Другой &lt;питомник&gt;»/);
  assert.doesNotMatch(changed,/host@example.invalid|<питомник>/);
  await db.query("UPDATE kennel_sites SET title='Ирис',user_id=2 WHERE slug='iris'");
  await post(apply,values,0,409);
  await db.query("UPDATE kennel_sites SET user_id=1 WHERE slug='iris'");
  assert.equal((await db.query('SELECT id FROM inquiries WHERE kennel_id=1')).rows.length,0);
  await post(apply,values,0);
  assert.match(await (await get(admin+'/inquiries')).text(),/buyer@example.invalid/);
  assert.equal((await db.query('SELECT offspring_id FROM inquiries WHERE kennel_id=1')).rows[0].offspring_id,1);
  await child('/apply',303,'iris',fromChild);
  assert.match(await (await get(admin+'/inquiries')).text(),/host@example.invalid/);
  const saved=(await db.query('SELECT * FROM inquiries WHERE kennel_id=1')).rows;
  assert.equal(saved.length,2);
  for(const row of saved){
    assert.equal(row.consent_version,values.consentVersion);
    assert.equal(row.consent_kennel_title,'Ирис');
    assert.equal(row.consent_owner_id,1);
    assert.ok(row.consent_at>=row.created_at);
  }
  await post(admin,{title:'Ясный день',slug:'clear-day'});
  await post(admin+'/settings',{title:'Ошибка',slug:'oops',kennelContext:'1'},1,409);
  await post(admin+'/switch',{kennel:'1'});
  await post(admin+'/publish',{on:'0'});
  await get(img,0,404);
  await get(site,0,404);
  await post(admin,{title:'Проба',slug:'demo-iris'},-3);
  const preview=await (await get(admin,-3)).text();
  assert.match(preview,/доступен только предпросмотр/);
  assert.doesNotMatch(preview,/action="\/app\/site\/publish"/);
  await post(admin+'/publish',{on:'1'},-3,403);
  await get('/k/demo-iris',0,404);
  assert.ok(!require.cache[require.resolve('../../src/db')]);
  assert.ok(!require.cache[require.resolve('../../src/telegram')]);
});
