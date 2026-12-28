const test=require('node:test');
const assert=require('node:assert/strict');
const {startLocal}=require('../scripts/local-test');
const bcrypt=require('bcryptjs');
const {moscowDay}=require('../src/delivery/runs');
const home=()=>require('../src/services/v2/home');
const reviews=()=>require('../src/services/v2/homeReviews');

for(const [id,name,data,key,value] of [
  ['01','home',{group:'breeder',visits:2,start:'nursery',due:true},'showAction',true],
  ['02','pets',{actor:'manager',field:'vaccines'},'allowed',false],
  ['03','publicProfile',{published:true,phoneConsent:false},'showPhone',false],
  ['04','familyView',{actor:'breeder',field:'familyTotal'},'allowed',false],
  ['05','reviews',{owner:true,purchased:false,approved:true},'points',0],
  ['06','hide',{edited:true,approvedAgain:true,awarded:true},'extraPoints',0],
  ['07','exit',{openClaim:true,closeRequested:true},'deleteHistory',false]
]) test('HOME-'+id+' · '+name,async()=>assert.equal((await home()[name]({},data))[key],value));

async function setup(t){
  const {base,password,adminPhone,db,close}=await startLocal({iam:true,onBlocked(){assert.fail('external call')}});
  t.after(close);
  const one=async(query,args)=>(await db.query(query,args)).rows[0];
  const session=async(phone)=>{
    let cookie='';
    const visit=async(path,payload)=>{
      const r=await fetch(base+path,{redirect:'manual',headers:{cookie,origin:base},
        ...(payload&&{method:'POST',body:payload instanceof FormData?payload:new URLSearchParams(payload)})});
      cookie=r.headers.get('set-cookie')?.split(';')[0]||cookie;
      return {status:r.status,location:r.headers.get('location'),body:await r.text()};
    };
    if(phone) assert.equal((await visit('/login',{phone,password})).status,302);
    return visit;
  };
  const hash=await bcrypt.hash(password,4);
  async function person(phone,kind){
    const user=await one(`INSERT INTO users(phone,password_hash,name,referral_code,city)
      VALUES($1,$2,'Анна Частная',$3,'Тула') RETURNING *`,[phone,hash,phone.slice(-3)]);
    await db.query("INSERT INTO iam_memberships(user_id,kind,status,basis) VALUES ($1,$2,'approved','application')",[user.id,kind]);
    await db.query("INSERT INTO iam_active(user_id,kind) VALUES($1,$2)",[user.id,kind]);
    return {user,iam:{kind,status:'approved',user_id:user.id},visit:await session(phone)};
  }
  const breeder=await person('+79000004123','breeder'),owner=await person('+79000004124','owner'),other=await person('+79000004125','owner');
  return {db,one,owner,other,breeder,session,admin:await session(adminPhone),guest:await session()};
}

const careStamp=body=>body.match(/name="stamp" value="([a-f0-9]+)"/)?.[1];
test('HOME-01..07 · кабинет',async t=>{
  const {db,one,owner,other,breeder,session,admin,guest}=await setup(t);
  const b=breeder.visit,o=owner.visit,foreign=other.visit;
  const ok=async result=>assert.equal(result.status,303,result.body.slice(-260));
  const [{id:food},{id:otherFood},{id:unrelated}]=(await db.query('SELECT id FROM products ORDER BY id LIMIT 3')).rows;
  await t.test('HOME-01 AC-03-01 AC-16-01 AC-16-02 AC-16-03 AC-16-04 AC-17-03 AC-62-01 · приоритет заказа и предпочтения',async()=>{
    assert.equal(await home().start(db,breeder),'/app/shop');
    await db.query(`INSERT INTO level_purchases(ref,user_id,kind,revision,credited_at,archive,cash,returned)
      VALUES('old',$1,'breeder',1,now(),true,10000,0)`,[breeder.user.id]);
    assert.equal(await home().start(db,breeder),'/app/home');
    await ok(await b('/app/home/settings',{start:'nursery',points:'1'}));
    assert.equal(await home().start(db,breeder),'/app/home/kennels');
    assert.equal((await o('/app/home/kennels')).status,403);
    const order=await one(`INSERT INTO orders(user_id,total,status,address,details,items,edit_revision) VALUES
      ($1,300,'confirmed','Тест','{"version":2,"kind":"breeder","method":"pickup"}','[]',1) RETURNING id`,[breeder.user.id]);
    await db.query('INSERT INTO ut_state(order_id,revision,posted,covered,ready) VALUES ($1,1,true,true,true)',[order.id]);
    for(const path of ['/app/home','/app/shop','/app/home/kennels']) assert.match((await b(path)).body,/Можно забирать/);
    assert.doesNotMatch((await o('/app/home')).body,/Можно забирать/);
  });
  await t.test('HOME-02 AC-17-04 AC-17-05 AC-17-06 AC-31-05 AC-31-06 AC-58-04 AC-58-05 · приватность карточки и событий',async()=>{
    const path='/app/home/pets';
    await ok(await o(path,{action:'pet',pet:'Дымок',species:'cat',born:'2024-01-10',weight:'4.25',diet:'Без птицы',food:String(food)}));
    const p=await one('SELECT * FROM iam_pets WHERE owner_id=$1',[owner.user.id]);
    const event={action:'event',petId:p.id,title:'Личная прививка',date:moscowDay(5),lead:'1'};
    assert.equal((await foreign(path,event)).status,404);
    await ok(await o(path,event));
    const e=await one('SELECT * FROM home_events WHERE pet_id=$1',[p.id]);
    assert.deepEqual(e.channels,[]);
    assert.match((await o(path)).body,/Личная прививка/);
    assert.doesNotMatch((await foreign(path)).body,/Дымок|Личная прививка/);
    assert.equal((await b(path)).status,403);
    await db.query("INSERT INTO msg_contacts(user_id,email,email_verified_at,care_email) VALUES($1,'owner@example.invalid',now(),true)",[owner.user.id]);
    await ok(await o(path,{...event,id:e.id,stamp:careStamp((await o(path)).body),title:'Осмотр',date:moscowDay(6),email:'1'}));
    assert.equal((await one("SELECT count(*)::int AS n FROM msg_outbox WHERE user_id=$1 AND status='queued' AND kind='care'",[owner.user.id])).n,1);
    assert.doesNotMatch((await o(path)).body,/Личная прививка/);
    await ok(await o(path,{action:'archive',petId:p.id,shareBasics:'1'}));
    const page=await o(path);
    const token=page.body.match(/name="transfer" value="([a-f0-9]+)"/)?.[1];
    assert.ok(token);
    assert.equal((await o(path,{action:'accept',transfer:token})).status,404);
    await ok(await foreign(path,{action:'accept',transfer:token}));
    assert.equal((await foreign(path,{action:'accept',transfer:token})).status,404);
    assert.match((await foreign(path)).body,/Дымок/);
    assert.doesNotMatch((await foreign(path)).body,/Без птицы|Осмотр/);
    assert.doesNotMatch((await o(path)).body,/Осмотр/);
    assert.equal((await one("SELECT count(*)::int AS n FROM msg_outbox WHERE user_id=$1 AND status='queued' AND kind='care'",[owner.user.id])).n,0);
  });
  let k;
  await t.test('HOME-03 AC-16-05 AC-42-02 AC-58-01 AC-58-02 AC-58-03 · добровольная публикация и заявка',async()=>{
    const path='/app/home/kennels';
    await ok(await b(path,{action:'create',title:'Облако'}));
    k=await one('SELECT * FROM kennel_sites WHERE user_id=$1',[breeder.user.id]);
    const page='/nurseries/'+k.slug;
    assert.equal((await guest(page)).status,404);
    const data={action:'publish',kennelId:k.id,description:'О нас',phone:breeder.user.phone,sharePhone:'1',confirm:'1'};
    assert.equal((await b(path,data)).status,422);
    await ok(await b(path,{...data,phone:'+79000004001',shareDescription:'1'}));
    const baby=await one(`WITH l AS (INSERT INTO site_litters(kennel_id,user_id) VALUES ($1,$2) RETURNING id)
      INSERT INTO offspring(kennel_id,user_id,litter_id,name) SELECT $1,$2,id,'Луна' FROM l RETURNING id`,[k.id,k.user_id]);
    const post={action:'baby',kennelId:k.id,babyId:baby.id,publish:'1'};
    await ok(await b(path,post));
    const shown=await guest(page);
    assert.match(shown.body,/О нас/);assert.match(shown.body,/Луна/);
    assert.doesNotMatch(shown.body,/79000004123/);
    const message={babyId:baby.id,contact:'ответ',message:'Можно познакомиться?'};
    await ok(await guest(page,message));
    assert.match((await b(path)).body,/Можно познакомиться/);
    await ok(await b(path,{...post,departed:'1'}));
    assert.doesNotMatch((await guest(page)).body,/Луна/);
    assert.equal((await guest(page,message)).status,409);
    assert.equal((await one('SELECT count(*)::int AS n FROM iam_applications')).n,0);
  });
  await t.test('HOME-04 AC-16-07 AC-17-07 AC-18-04 AC-22-07 AC-57-05 · семьи без контактов и сумм',async()=>{
    const inv=await one(`INSERT INTO iam_invitations(token_hash,breeder_id,kennel_id,pet,species,accepted_by,accepted_at)
      VALUES('x',$1,$2,'Марта','cat',$3,now()) RETURNING id`,[breeder.user.id,k.id,owner.user.id]);
    await db.query(`INSERT INTO iam_pets(owner_id,invitation_id,breeder_id,pet,species) VALUES($1,$2,$3,'Марта','cat')`,[owner.user.id,inv.id,breeder.user.id]);
    const result=await b('/app/home/families');
    assert.match(result.body,/Марта/);assert.doesNotMatch(result.body,/79000004124|Частная/);
    assert.match((await o('/app/home/pets')).body,/79000004001/);
    assert.equal((await o('/app/home/families')).status,403);
  });
  await t.test('HOME-03 AC-42-02 · привязка коллеги только новому заводчику при подтверждении телефона',async()=>{
    assert.equal((await guest('/colleague/not-found')).status,404);
    assert.equal((await o('/colleague/'+breeder.user.referral_code)).location,'/app');
    const join=async (path,number)=>{
      const visit=await session();
      assert.equal((await visit('/colleague/'+breeder.user.referral_code)).location,'/join/breeder');
      const post=async (action,data)=>{
        const f=(await visit(path)).body;
        return visit(path,{token:f.match(/name="token" value="([^"]+)"/)?.[1],
          challenge:f.match(/name="challenge" value="(\d+)"/)?.[1]||'',action,...data});
      };
      await post('send',{phone:number,consent:'yes'});
      const {code}=await one('SELECT code FROM iam_sms_outbox WHERE phone=$1 ORDER BY challenge_id DESC',[number]);
      await post('verify',{code});
      assert.equal((await post('complete',{name:'Иван',password:'secure123',password2:'secure123',referred_by:other.user.id})).status,303);
      return (await one('SELECT referred_by FROM users WHERE phone=$1',[number])).referred_by;
    };
    assert.equal(await join('/join/breeder','+79000004021'),breeder.user.id);
    assert.equal(await join('/join/owner','+79000004022'),null);
  });
  let review;
  await t.test('HOME-05 AC-18-03 AC-19-07 AC-36-04 AC-36-05 AC-59-01 AC-59-02 AC-59-03 · отзыв о фасовке, один бонус',async()=>{
    await db.query("INSERT INTO sku_content(product_id,latest,line_id) VALUES ($1,'{}','Линейка'),($2,'{}','Линейка')",[food,otherFood]);
    const post={action:'submit',productId:food,rating:'1',body:'Мой первый отзыв'};
    const photo=await require('sharp')({create:{width:10,height:10,channels:3,background:'white'}}).withExif({IFD0:{Artist:'Private'}}).jpeg().toBuffer();
    const payload=new FormData();
    for(const [key,value] of Object.entries(post))payload.append(key,value);
    payload.append('file',new Blob([photo],{type:'image/jpeg'}),'a.jpg');
    await ok(await b('/app/reviews',payload));
    review=await one('SELECT * FROM home_reviews WHERE user_id=$1',[breeder.user.id]);
    assert.equal((await require('sharp')(review.media).metadata()).exif,undefined);
    assert.equal((await o('/app/reviews/'+review.id+'/media')).status,404);
    const show=async id=>String(await reviews().publicReviews(db,id,{}));
    assert.doesNotMatch(await show(food),/Мой первый отзыв/);
    assert.equal((await o('/admin/home',{action:'approve',id:review.id})).status,403);
    await ok(await admin('/admin/home',{action:'approve',id:review.id}));
    assert.match(await show(otherFood),/Мой первый отзыв/);
    assert.doesNotMatch(await show(unrelated),/Мой первый отзыв/);
    assert.doesNotMatch(await show(food),/Частная|7900000/);
    await ok(await o('/app/reviews',{...post,body:'Мнение владельца'}));
    const id=(await one('SELECT id FROM home_reviews WHERE user_id=$1',[owner.user.id])).id;
    await ok(await admin('/admin/home',{action:'approve',id}));
    assert.equal((await one("SELECT count(*)::int AS n FROM level_lots WHERE kind='owner' AND source LIKE 'review:%'")).n,0);
  });
  await t.test('HOME-06 AC-59-04 AC-59-05 · изменение, снятие и жалоба',async()=>{
    await ok(await b('/app/reviews',{action:'submit',id:review.id,productId:food,rating:'3',body:'Правка текста'}));
    assert.doesNotMatch(String(await reviews().publicReviews(db,food,{})),/Мой первый отзыв|Правка текста/);
    await ok(await admin('/admin/home',{action:'approve',id:review.id}));
    await ok(await o('/app/reviews',{action:'report',id:review.id,reason:'Чужое фото'}));
    assert.match((await admin('/admin/home')).body,/Чужое фото/);
    await ok(await admin('/admin/home',{action:'return',id:review.id,reason:'Уберите номер телефона'}));
    assert.match((await b('/app/reviews')).body,/Уберите номер телефона/);
    const reward=await one("SELECT sum(amount)::int AS n FROM level_lots WHERE user_id=$1 AND source LIKE 'review:%'",[breeder.user.id]);
    assert.equal(reward.n,150);
  });
  await t.test('HOME-07 AC-62-03 AC-62-04 AC-62-05 · защищённая копия и приостановка доступа',async()=>{
    const path='/app/home/privacy';
    await ok(await o(path,{action:'copy'}));
    const c=await one('SELECT id FROM home_requests WHERE user_id=$1',[owner.user.id]);
    const download=path+'/'+c.id;
    assert.equal((await o(download)).status,404);
    await ok(await admin('/admin/home',{action:'verify',id:c.id,verified:'1'}));
    assert.equal((await o(download)).status,200);
    assert.equal((await foreign(download)).status,404);
    assert.doesNotMatch((await o(download)).body,/79000004123|Чужое фото/);
    await ok(await b(path,{action:'close',confirm:'1'}));
    const r=await one('SELECT id FROM home_requests WHERE user_id=$1',[breeder.user.id]);
    await ok(await admin('/admin/home',{action:'verify',id:r.id,verified:'1'}));
    assert.equal((await guest('/nurseries/'+k.slug)).status,404);
    assert.ok((await one('SELECT home_closed_at FROM users WHERE id=$1',[breeder.user.id])).home_closed_at);
    await ok(await admin('/admin/home',{action:'restore',id:r.id,verified:'1'}));
    assert.equal((await one('SELECT home_closed_at FROM users WHERE id=$1',[breeder.user.id])).home_closed_at,null);
    assert.equal((await guest('/nurseries/'+k.slug)).status,404);
  });
});

test('HOME-02 AC-17-06 AC-58-05 · календарь ухода, перенос и отключение напоминаний',async t=>{
  const {db,one,owner,other,breeder}=await setup(t);
  const path='/app/home/pets',uid=owner.user.id;
  const pet=async name=>(await one("INSERT INTO iam_pets(owner_id,pet,species,home_extra) VALUES($1,$2,'cat',true) RETURNING id",[uid,name])).id;
  const petId=await pet('Рис'),second=await pet('Кекс');
  const page=async()=>(await owner.visit(path+'?id='+petId)).body;
  const stamp=async()=>careStamp(await page());
  const post=async (payload,status=303)=>{
    const result=await owner.visit(path,payload);
    assert.equal(result.status,status,result.body.slice(-260));
    return result;
  };
  const queues=async status=>(await db.query(`SELECT channel,event_key,due_at,body FROM msg_outbox
    WHERE kind='care' AND user_id=$1 AND status=$2 ORDER BY channel`,[uid,status])).rows;
  const draft={petId,action:'event',date:moscowDay(6),lead:'2',title:'Прививка от бешенства'};
  const localDate=n=>moscowDay(n).split('-').reverse().join('.');
  const initial=await page();
  assert.match(initial,/href="\/app\/orders\/notifications"/);
  assert.match(initial,/href="\/app\/repeat\?reminders=1#calendar"/);
  assert.doesNotMatch(initial,/type="checkbox" name="(telegram|email)"/);
  await post({...draft,email:'1'},422);
  await db.query("INSERT INTO msg_contacts(user_id,email,care_email,sandbox_tg,care_tg) VALUES($1,'care@example.invalid',true,true,true)",[uid]);
  const partial=await page();
  assert.match(partial,/type="checkbox" name="telegram"/);
  assert.doesNotMatch(partial,/type="checkbox" name="email"/);
  await post({...draft,email:'1'},422);
  await db.query('UPDATE msg_contacts SET email_verified_at=now() WHERE user_id=$1',[uid]);
  const saved=await post({...draft,email:'1',telegram:'1'});
  assert.equal(saved.location,path+'?id='+petId+'#care');
  const {id}=await one('SELECT id FROM home_events WHERE pet_id=$1',[petId]);
  const first=await page();
  assert.match(first,/10:00 МСК/);
  assert.ok(first.includes(localDate(4)));
  assert.match(first,/Telegram и (электронная )?почта/);
  assert.doesNotMatch(first,/care@example.invalid/);
  assert.deepEqual((await queues('queued')).map(r=>r.channel),['email','telegram']);
  assert.ok((await queues('queued')).every(r=>r.due_at.toISOString()===moscowDay(4)+'T07:00:00.000Z'&&!r.body.includes(draft.title)));
  assert.equal((await other.visit(path+'?id='+petId)).status,404);
  assert.equal((await breeder.visit(path+'?id='+petId)).status,403);
  assert.doesNotMatch((await owner.visit(path+'?id='+second)).body,/Прививка от бешенства/);
  const edit={...draft,id,stamp:careStamp(first),date:moscowDay(9),email:'1'};
  assert.ok(edit.stamp);
  assert.equal((await other.visit(path,edit)).status,404);
  await post({...edit,petId:second},404);
  await post({...edit,stamp:''},409);
  await post({...edit,lead:'-1'},422);
  await post(edit);
  assert.equal((await queues('cancelled')).length,2);
  assert.deepEqual((await queues('queued')).map(r=>r.due_at.toISOString()),[moscowDay(7)+'T07:00:00.000Z']);
  await post({...edit,action:'remove'},409);
  const fresh={...edit,stamp:await stamp()};
  await post({...fresh,action:'mute'});
  await post(fresh,409);
  assert.match(await page(),/Только в календаре/);
  assert.equal((await queues('queued')).length,0);
  assert.equal((await one('SELECT title FROM home_events WHERE id=$1',[id])).title,draft.title);
  await post({...fresh,stamp:await stamp(),telegram:'1'});
  const beforeSettings=await stamp();
  // Contact settings may cancel one channel and preserve the other without changing the event revision.
  await db.query("UPDATE msg_outbox SET status='cancelled' WHERE user_id=$1 AND kind='care' AND channel='email' AND status='queued'",[uid]);
  await db.query("UPDATE home_events SET channels='{telegram}' WHERE id=$1",[id]);
  await post({...fresh,telegram:'1',stamp:beforeSettings},409);
  assert.deepEqual((await queues('queued')).map(r=>r.channel),['telegram']);
  const afterSettings=await page();
  assert.doesNotMatch(afterSettings,/name="email"[^>]*checked/);
  await post({...fresh,stamp:careStamp(afterSettings),date:moscowDay(1),lead:'2'});
  assert.match(await page(),/Время напоминания прошло/);
  assert.equal((await queues('queued')).length,0);
  // A retry remains cancellable after the original due time. Editing the
  // appointment must not preselect that old channel as a new reminder.
  await post({...fresh,stamp:await stamp()});
  await db.query("UPDATE home_events SET day=$2 WHERE id=$1",[id,moscowDay(-1)]);
  const retry=await page();
  assert.match(retry,/В очереди на отправку/);
  assert.match(retry,/value="mute"/);
  assert.doesNotMatch(retry,/name="email"[^>]*checked/);
  await post({action:'mute',petId,id,stamp:careStamp(retry)});
  assert.equal((await queues('queued')).length,0);
  await post({...fresh,stamp:await stamp()});
  const beforeSend=await stamp();
  await db.query("UPDATE msg_outbox SET status='sent',sent_at=now() WHERE user_id=$1 AND status='queued' AND kind='care'",[uid]);
  await post({...fresh,stamp:beforeSend},409);
  const delivered=await page();
  assert.match(delivered,/Напоминание отправлено/);
  assert.doesNotMatch(delivered,/name="email"[^>]*checked/);
  await post({...fresh,stamp:careStamp(delivered)});
  const beforeDone=await stamp();
  await post({action:'done',petId,id,stamp:beforeDone});
  await post({...fresh,stamp:beforeDone},409);
  assert.equal((await queues('queued')).length,0);
  assert.match(await page(),/Выполнено/);
  await post({action:'remove',petId,id,stamp:await stamp()});
  assert.doesNotMatch(await page(),/Прививка от бешенства/);
});

test('HOME-02 AC-58-05 · до сохранения дата и каналы пересчитываются по московскому времени',()=>{
  const date={valueAsNumber:Date.UTC(2099,0,1)},lead={valueAsNumber:1},telegram={checked:true},email={checked:true};
  const fields={date,lead,telegram,email};
  const output={};
  let preview;
  const form={elements:fields,querySelector:q=>q==='output'?output:null,addEventListener:(name,f)=>{if(name==='input')preview=f;}};
  const document={querySelectorAll:q=>q==='.care-editor'?[form]:[]};
  const src=require('node:fs').readFileSync(require.resolve('../public/v2HomeCare.js'),'utf8');
  require('node:vm').runInNewContext(src,{document});
  assert.match(output.textContent,/31\.12\.2098 в 10:00 МСК · Telegram и электронная почта/);
  telegram.checked=false;
  lead.valueAsNumber=0;
  preview();
  assert.match(output.textContent,/01\.01\.2099 в 10:00 МСК · Электронная почта/);
  date.valueAsNumber=NaN;
  preview();
  assert.match(output.textContent,/дату/);
  date.valueAsNumber=Date.UTC(2000,0,1);
  preview();
  assert.match(output.textContent,/Время напоминания прошло/);
  email.checked=false;
  preview();
  assert.equal(output.textContent,'Только в календаре');
});

test('HOME-02 · повтор выполненного события без старой даты и согласия на сообщения',()=>{
  const pet={id:12,pet:'Луна'};
  const event={id:24,day:'2026-01-01',done:true,pending:[],queued:[],channels:['email'],title:'Осмотр',stamp:'abc'};
  const body=String(require('../src/v2HomeViews').pets({pets:[pet],current:pet,products:[],available:['email'],events:[event]}));
  const repeat=body.match(/<summary>Запланировать снова<\/summary>([\s\S]+?)<\/form>/)?.[1];
  assert.ok(repeat);
  assert.match(repeat,/name="title" value="Осмотр"/);
  assert.doesNotMatch(repeat,/checked|2026-01-01|name="id"|name="stamp"/);
});
