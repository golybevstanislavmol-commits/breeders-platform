'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createServer,request}=require('node:http');
const {readFileSync}=require('node:fs');
const {PGlite}=require('@electric-sql/pglite');
const {create,matches}=require('../kennel');

test('Маршруты питомников не перехватывают оплату и другие разделы',()=>{
  for(const path of ['/app/site','/app/site/animals/new','/k/iris','/k/iris/apply?litter=12','/p/xxx-t.webp?v=2','/kennel.css?v=6'])
    assert.ok(matches(path));
  for(const path of ['/app/sites','/k','/p/101','/catalog','/v2/pay/abc','/app/siteX'])assert.ok(!matches(path));
});

test('Питомник · черновик, публикация, фото, помёт, заявка, смена питомника и закрытие',async t=>{
  const memory=await PGlite.create();
  t.after(()=>memory.close());
  await memory.exec(`CREATE TABLE users(id int primary key,name text,kennel text,breeds text,city text);
    INSERT INTO users(id,name,kennel,city) VALUES (1,'Тест','Ирис','Москва'),(2,'Другой',null,null),(-3,'Демо',null,null);`);
  for(const name of ['kennels','offspring-and-calendar','multiple-kennels'])
    await memory.exec(readFileSync(__dirname+'/../../src/db/'+name+'.sql','utf8'));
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
    kennel.handle({req,res,role:req.headers.role||'breeder',userId,session,send,token:session&&'form-token'});
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port;
  const kennel=create({connect:fn=>fn(db),base,domain:'ligalap.ru'});
  assert.equal(kennel.subdomain('iris.ligalap.ru'),true);
  for(const name of ['test.ligalap.ru','www.ligalap.ru','foo.iris.ligalap.ru','iris.ligalap.ru.other'])
    assert.equal(kennel.subdomain(name),false);
  const store=require('../store').openStore(':memory:',require('node:crypto').randomBytes(32).toString('base64url'));
  const shadow=require('../http').web({store,kennel,sites:{health:()=>({ready:true})},training:true,
    publicHost:'example.invalid',access:{login:async()=>null,current:async()=>false},status:()=>({})});
  await new Promise(resolve=>shadow.listen(0,'127.0.0.1',resolve));
  t.after(()=>{shadow.close();shadow.closeAllConnections();store.close()});
  function child(path,status=200,name='iris',post=false,origin='https://'+name+'.ligalap.ru'){
    return new Promise((resolve,reject)=>{
      const headers={host:name+'.ligalap.ru','x-forwarded-proto':'https',cookie:'ll_shadow=invalid',
        ...(post&&{'content-type':'application/x-www-form-urlencoded',origin})};
      const req=request({host:'127.0.0.1',port:shadow.address().port,path,headers,method:post?'POST':'GET'},res=>{
        const data=[];
        res.on('data',chunk=>data.push(chunk));
        res.on('end',()=>{
          if(res.statusCode!==status||res.headers['set-cookie'])return reject(Error(path+' '+res.statusCode));
          resolve(Buffer.concat(data).toString());
        });
      });
      req.on('error',reject);
      req.end(post?String(new URLSearchParams({name:'Тест',email:'host@example.invalid',consent:'1'})):undefined);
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
  assert.doesNotMatch(await (await get(admin,2)).text(),/Северный луч/);
  await post(admin,{token:'bad',title:'Ирис'},1,403);
  assert.equal(await post(admin,{title:'Ирис',slug:'iris'}),admin);
  const settings=await (await get(admin)).text();
  assert.match(settings,/\/k\/iris\?preview=1/);
  assert.match(settings,/https:\/\/iris\.ligalap\.ru/);
  assert.match(settings,/Предпросмотр/);
  assert.doesNotMatch(settings,/Северный луч|Название подставлено из профиля/);
  assert.doesNotMatch(settings,/\son(click|submit|change)=/);
  assert.match(await (await get(site)).text(),/Черновик/);
  await get(site,0,404);
  await get(site+'?preview=1',2,404);
  await child('/?preview=1',404);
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
  for(const path of ['animals','animals/1','litters','litters/1','kids/1','gallery','form','calendar','calendar/new','inquiries'])
    await get(admin+'/'+path);
  await post(admin+'/publish',{on:'1'});
  assert.match(await (await get(site,0)).text(),/Ирис/);
  assert.match(await (await get(site+'/l/1',0)).text(),/Роза/);
  await get(img,0,404);
  await get(site+'/a/1',0,404);
  await post(admin+'/animals/1',{name:'Астра',is_public:'1'});
  assert.match(await (await get(site+'/a/1',0)).text(),/Астра/);
  await get(img,0);
  assert.match(await child('/'),/Ирис/);
  await child('/a/1');
  await child('/l/1');
  await child('/gallery');
  await child('/apply?kid=1');
  await child(img);
  await child(img,404,'mimosa');
  for(const path of ['/kennel.css?v=6','/kennel.js?v=2','/favicon.ico?v=2','/brand/ligalap.svg?v=2','/shadow-shell.css?v=4','/deskPhone.js'])
    await child(path);
  await child('/apply',403,'iris',true,'https://other.ligalap.ru');
  await get(site+'/apply?kid=1',0);
  await post(site+'/apply',{name:'Пример',email:'buyer@example.invalid',consent:'1',kid:'1'},0);
  assert.match(await (await get(admin+'/inquiries')).text(),/buyer@example.invalid/);
  assert.equal((await db.query('SELECT offspring_id FROM inquiries')).rows[0].offspring_id,1);
  await child('/apply',303,'iris',true);
  assert.match(await (await get(admin+'/inquiries')).text(),/host@example.invalid/);
  await post(admin,{title:'Ясный день',slug:'clear-day'});
  await post(admin+'/settings',{title:'Ошибка',slug:'oops',kennelContext:'1'},1,409);
  await post(admin+'/switch',{kennel:'1'});
  await post(admin+'/publish',{on:'0'});
  await get(img,0,404);
  await get(site,0,404);
  await post(admin,{title:'Проба',slug:'demo-iris'},-3);
  await post(admin+'/publish',{on:'1'},-3,403);
  await get('/k/demo-iris',0,404);
  assert.ok(!require.cache[require.resolve('../../src/db')]);
  assert.ok(!require.cache[require.resolve('../../src/telegram')]);
});
