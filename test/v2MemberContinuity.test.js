'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const bcrypt=require('bcryptjs');
const {startLocal}=require('../scripts/local-test');

test('Переход в клуб · кабинет действующего покупателя',async t=>{
  const {base,db,password,close}=await startLocal({iam:true,onBlocked(){assert.fail('external call')}});
  t.after(close);
  const query=async(sql,...args)=>(await db.query(sql,args)).rows;
  const one=async(...args)=>(await query(...args))[0];
  function session(){
    let cookie='';
    return async(path,body)=>{
      const response=await fetch(base+path,{redirect:'manual',headers:{cookie,origin:base},
        ...(body&&{method:'POST',body:new URLSearchParams(body)})});
      cookie=response.headers.get('set-cookie')?.split(';')[0]||cookie;
      return {status:response.status,location:response.headers.get('location'),body:await response.text()};
    };
  }
  const member=session(),guest=session(),other=session(),phone='+79000006000',second='+79000006001';
  const {id}=await one(`INSERT INTO users(phone,name,password_hash,referral_code) VALUES($1,'Тестовый покупатель',$2,'B2TEST') RETURNING id`,
    phone,await bcrypt.hash(password,4));
  await query(`INSERT INTO verified_phones(uid,phone,main) VALUES ($1,$2,true),($1,$3,false)`,id,phone,second);
  const [a,b,c]=await query('SELECT id FROM products WHERE active ORDER BY id LIMIT 3');
  await query(`INSERT INTO cart_items(user_id,product_id,qty,selected,added_at) VALUES
    ($1,$2,2,true,'2020-02-11'),($1,$3,3,false,'2020-02-12'),($1,$4,4,true,'2020-02-13')`,id,a.id,b.id,c.id);
  await query('UPDATE products SET active=false WHERE id=$1',c.id);
  await query(`INSERT INTO iam_memberships(user_id,kind,status,basis) VALUES($1,'owner','approved','application')`,id);
  assert.equal((await query('SELECT FROM iam_cart_items WHERE user_id=$1',id)).length,0);
  await query(`INSERT INTO iam_memberships(user_id,kind,status,basis) VALUES($1,'breeder','pending','application')`,id);
  await query(`INSERT INTO iam_active(user_id,kind) VALUES($1,'breeder')`,id);
  assert.equal((await member('/login',{phone,password})).status,302);
  assert.equal((await member('/app/home/kennels')).status,403);
  await query(`UPDATE iam_memberships SET status='approved',revision=revision+1 WHERE user_id=$1 AND kind='breeder'`,id);
  await t.test('C13 · при первом доступе перенесены количество, выбор и даты, удалённые позиции не воскресают',async()=>{
    const rows=await query(`SELECT c.kind,c.qty,c.selected,c.added_at=l.added_at AS original FROM iam_cart_items c
      JOIN cart_items l USING(user_id,product_id) WHERE user_id=$1 ORDER BY c.qty`,id);
    assert.deepEqual(rows.map(r=>[r.kind,r.qty,r.selected,r.original]),
      [['breeder',2,true,true],['breeder',3,false,true],['breeder',4,true,true]]);
    const cart=await member('/app/cart');
    assert.equal(cart.status,200);
    assert.ok(cart.body.includes('Удалить недоступные'));
    const form=cart.body.match(/<form[^>]*action="\/app\/cart\/action"[^>]*>(?:(?!<\/form>)[\s\S])*?value="deleteUnavailable"/)?.[0];
    assert.ok(form);
    const values=Object.fromEntries([...form.matchAll(/name="(\w+)" value="([^"]*)"/g)].map(m=>[m[1],m[2]]));
    const prompt=await member('/app/cart/action',values);
    assert.equal(prompt.status,200);
    const fingerprint=prompt.body.match(/name="fingerprint" value="([^"]+)"/)?.[1];
    assert.ok(fingerprint);
    assert.equal((await member('/app/cart/action',{...values,confirm:'1',fingerprint})).status,303);
    await query(`UPDATE iam_memberships SET status='approved' WHERE user_id=$1`,id);
    assert.deepEqual((await query('SELECT qty FROM iam_cart_items WHERE user_id=$1 ORDER BY qty',id)).map(r=>r.qty),[2,3]);
  });
  await t.test('C02 C05 C06 · общая очередь, явная публикация и снятие с каждого адреса',async()=>{
    const path='/app/home/kennels';
    assert.equal((await member(path,{action:'create',title:'Клубный питомник'})).status,303);
    const k=await one('SELECT * FROM kennel_sites WHERE user_id=$1',id);
    const baby=await one(`WITH l AS (INSERT INTO site_litters(kennel_id,user_id) VALUES ($1,$2) RETURNING id)
      INSERT INTO offspring(kennel_id,user_id,litter_id,name) SELECT $1,$2,id,'Щенок' FROM l RETURNING id`,k.id,id);
    const nursery='/nurseries/'+k.slug,site='/k/'+k.slug;
    await member(path,{action:'baby',kennelId:k.id,babyId:baby.id,publish:'1'});
    assert.equal((await member('/app/site/switch',{kennel:k.id,section:'inquiries'})).location,'/app/site/inquiries');
    const publish=async()=>{
      assert.equal((await member(path,{action:'publish',kennelId:k.id,confirm:'1'})).status,303);
      assert.equal((await guest(site)).status,404);
      assert.equal((await member('/app/site/publish',{on:'1'})).status,302);
      assert.equal((await guest(site)).status,200);assert.equal((await guest(nursery)).status,200);
    };
    await publish();
    assert.equal((await guest(nursery,{babyId:baby.id,contact:'Гость',message:'Хочу познакомиться'})).status,303);
    await query(`INSERT INTO inquiries(user_id,kennel_id,name,message) VALUES($1,$2,'Читатель','Из старой формы')`,id,k.id);
    for(const url of [path,'/app/site/inquiries']){
      const r=await member(url);assert.equal(r.status,200);
      for(const part of ['Хочу познакомиться','Из старой формы'])assert.ok(r.body.includes(part),url);
    }
    await member(path,{action:'unpublish',kennelId:k.id});
    assert.equal((await guest(site)).status,404);assert.equal((await guest(nursery)).status,404);
    await publish();
    await member('/app/site/publish',{on:'0'});
    assert.equal((await guest(site)).status,404);assert.equal((await guest(nursery)).status,404);
  });
  await t.test('C04 · QR и прежняя ссылка привязывают только действующего пригласившего',async()=>{
    assert.ok((await member('/app/home/colleague')).body.includes('data:image/png'));
    assert.equal((await other('/register?ref=B2TEST')).location,'/join/breeder');
    const join=await other('/join/breeder');
    const token=join.body.match(/name="token" value="([^"]+)"/)[1],newPhone='+79000006002';
    const request=async params=>other('/join/breeder',{token,...params});
    assert.equal((await request({action:'send',phone:newPhone,consent:'yes'})).status,303);
    const otp=await one('SELECT challenge_id,code FROM iam_sms_outbox WHERE phone=$1',newPhone);
    const challenge=otp.challenge_id;
    assert.equal((await request({action:'verify',challenge,code:otp.code})).status,303);
    assert.equal((await request({action:'complete',challenge,name:'Коллега',password,password2:password})).status,303);
    assert.equal((await one('SELECT referred_by FROM users WHERE phone=$1',newPhone)).referred_by,id);
  });
  await t.test('C03 · архив требует код и исключает номер получателя',async()=>{
    const path='/app/home/archive';
    await query("INSERT INTO archive_contacts(phone,disposition) VALUES ($1,'customer')",second);
    await query(`WITH grp AS (INSERT INTO archive_groups(phones,roles,reviewed_at)
      VALUES(ARRAY[$1::text,$2::text],jsonb_build_object($1::text,'primary',$2::text,'delivery'),now()) RETURNING id)
      INSERT INTO archive_orders(ref,num,ordered,posted,status,total,currency,phones,group_id,data)
      SELECT gen_random_uuid(),'УТ-003',now(),true,'Закрыт',37,'RUB',ARRAY[$2::text],NULL,
        '{"lines":[{"name":"Видимый товар","qty":1,"cancelled":false}]}'::jsonb FROM grp
      UNION ALL SELECT gen_random_uuid(),'УТ-004',now(),true,'Закрыт',50,'RUB',ARRAY[$1,$2],grp.id,
        '{"lines":[{"name":"Чужой товар","qty":1,"cancelled":false}]}'::jsonb FROM grp`,phone,second);
    const form=await member(path);assert.equal(form.status,200);assert.ok(!form.body.includes('УТ-003'));
    assert.equal((await member(path,{action:'send',index:1})).status,303);
    const otp=await one('SELECT challenge_id,code FROM iam_sms_outbox WHERE phone=$1',second);
    assert.equal((await member(path,{action:'verify',challenge:otp.challenge_id,code:otp.code})).status,303);
    const r=await member(path);assert.equal(r.status,200);
    assert.ok(r.body.includes('Видимый товар'));assert.ok(!r.body.includes('Чужой товар'));
    assert.equal((await one('SELECT phone FROM users WHERE id=$1',id)).phone,phone);
  });
  await t.test('C07–12 · личные данные и прежние награды видны только в разрешённой роли',async()=>{
    await query(`INSERT INTO points(user_id,amount,reason,comment) VALUES($1,500,'manual','private'),($1,-500,'manual','private')`,id);
    await query(`INSERT INTO reviews(user_id,network,url,erid,status) VALUES($1,'Блог','https://example.invalid/blog','abc123','accepted')`,id);
    await query(`INSERT INTO litters(user_id,breed,birth_date,puppies,status) VALUES($1,'Старый помёт','2024-05-05',3,'confirmed')`,id);
    await query(`INSERT INTO promotions(user_id,title) VALUES($1,'Личное предложение')`,id);
    assert.equal((await member('/app/profile/password')).status,200);
    assert.equal((await member('/app/home/profile',{name:'Член клуба',city:'Тула',epoch:1})).status,303);
    assert.equal((await one('SELECT city FROM users WHERE id=$1',id)).city,'Тула');
    for(const [url,label] of [['/app/home/points','Прежние операции с баллами'],['/app/profile/litters','Старый помёт'],
      ['/app/reviews','abc123'],['/app/home/promotions','Личное предложение']]){
      const r=await member(url);assert.equal(r.status,200,url);assert.ok(r.body.includes(label),url);
    }
    const brand=(await one('SELECT brand FROM products WHERE active AND length(brand)>2 LIMIT 1')).brand;
    const result=await member('/app/shop/suggest?q='+encodeURIComponent(brand.slice(0,2)));
    assert.equal(result.status,200);assert.ok(JSON.parse(result.body).items.some(x=>x.type==='brand'));
    assert.equal((await member('/app/membership',{kind:'owner',epoch:1})).status,302);
    assert.equal((await member('/app/home/archive')).status,403);
    assert.equal((await member('/app/site')).status,403);
    assert.ok(!(await member('/app/reviews')).body.includes('abc123'));
    assert.ok(!(await member('/app/home/points')).body.includes('Прежние операции с баллами'));
    assert.equal((await member('/app/home/promotions')).status,403);
  });
});
