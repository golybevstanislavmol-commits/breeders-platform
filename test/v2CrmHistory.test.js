'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {purchase}=require('./v2PurchaseFixture');

test('CRM-08 LL39-30-08 AC-30-08 · 101 совпадение, две страницы, один клиент на строку',async t=>{
  const {db,manager,lead,browser,one}=await purchase(t);
  const responsible=await browser('manager');
  await db.query(`INSERT INTO users(name,city,phone,referral_code,role,password_hash,kennel)
    SELECT 'Участник '||lpad(i::text,3,'0'),'Москва','+7900011'||lpad(i::text,4,'0'),'crm-search-'||i::text,
       'breeder','synthetic','Северный Мёд'
    FROM generate_series(1,101) AS i`);
  await db.query(`INSERT INTO iam_memberships(user_id,kind,status,basis)
    SELECT id,'breeder','approved','application' FROM users WHERE referral_code LIKE 'crm-search-%'`);
  await db.query(`INSERT INTO analytics_actions(subject,manager,result,note,actor,owner_change)
    SELECT 'u'||id,$1,'owner','Поиск по питомнику',$1,true FROM users WHERE referral_code LIKE 'crm-search-%'`,[responsible.uid]);
  const {uid}=await one("SELECT uid FROM crm_clients WHERE name='Участник 101'");
  await db.query("INSERT INTO kennel_sites(user_id,slug,title) VALUES($1,'duplicate','Северный мед')",[uid]);
  const url='/manager/crm/clients?q='+encodeURIComponent('СЕВЕРНЫЙ мед');
  const go=(html,label)=>html.match(new RegExp('<a href="([^"]+)">'+label+'</a>'))?.[1].replaceAll('&amp;','&');
  const names=html=>html.match(/Участник \d{3}/g)||[];
  for(const actor of [manager,lead,responsible]){
    const first=await actor.visit(url);
    assert.match(first.html,/Найдено клиентов · 101/);
    assert.equal(names(first.html).length,100);
    const link=go(first.html,'Следующая страница');
    assert.ok(link?.startsWith('/manager/crm/clients?'));
    assert.equal(new URL(link,'http://localhost').searchParams.get('q'),'СЕВЕРНЫЙ мед');
    const last=await actor.visit(link);
    assert.deepEqual(names(last.html),['Участник 101']);
    assert.equal(go(last.html,'Следующая страница'),undefined);
    assert.equal(last.html.includes('/manager/v2-orders/create/'+uid),actor!==manager);
    const previous=await actor.visit(go(last.html,'Предыдущая страница'));
    assert.deepEqual(names(previous.html),names(first.html));
    assert.equal(new Set(names(previous.html+last.html)).size,101);
  }
});

test('CRM-05 AC-32-06 AC-29-04 CRM-07 AC-26-03 · одна история с составом, возвратом и границами подмены',async t=>{
  const {db,manager,lead,browser,one}=await purchase(t);
  const buyer=await browser('owner'),other=await browser('manager');
  const subject='u'+buyer.uid;
  const profile='/manager/crm/clients/'+subject;
  await db.query("UPDATE users SET name='Менеджер очереди' WHERE id=$1",[manager.uid]);
  const {id:pid}=await one("INSERT INTO products(brand,name,pack,price,sku) VALUES('Тест','Особый корм','2 кг',500,'X-CRM') RETURNING id");
  await db.query("INSERT INTO iam_owner_prices(product_id,price) VALUES($1,2060)",[pid]);
  const order=async()=>{
    await db.query("INSERT INTO iam_cart_items(user_id,kind,product_id,qty,selected) VALUES($1,'owner',$2,1,true)",[buyer.uid,pid]);
    const form={method:'pickup',point:'TEST-MSK',payment:'online',redeem:0};
    const path='/app/checkout',first=await buyer.visit(path);
    const preview=await buyer.visit(path,{...first.hidden,...form,action:'recalc'},200);
    const result=await buyer.visit(path,{...preview.hidden,...form,action:'submit'});
    return Number(result.to.split('/').pop());
  };
  const id=await order(),crm='/manager/crm/orders/'+id,card='/manager/v2-orders/'+id;
  await manager.visit(crm,{action:'claim'},302);
  const version=(await manager.visit(crm)).hidden.version;
  await manager.visit(crm,{version,action:'contact',channel:'phone',note:'Разговор',result:'Перезвонить',due:'2099-02-02T16:00'},302);
  const task=await one('SELECT id FROM crm_tasks WHERE order_id=$1',id);
  assert.ok((await manager.visit('/manager/crm/tasks/'+task.id)).html.includes('href="'+card+'"'));
  const approve=await manager.visit(card);
  await manager.visit(card,{...approve.hidden,action:'approve',agreed:1});
  const onlyOrders=profile+'?filter=orders';
  const timeline=html=>html.split('<h2>История</h2>').at(-1);
  const log=timeline((await manager.visit(onlyOrders)).html);
  for(const title of ['Создан заказ','Заказ подтверждён'])assert.equal(log.split(title).length,2);
  assert.ok(log.includes('href="'+card+'"'));
  assert.match(log,/Менеджер очереди/);
  assert.doesNotMatch(log,/Перезвонить/);
  assert.doesNotMatch(timeline((await manager.visit(profile+'?filter=talk')).html),/Создан заказ/);
  await db.query(`INSERT INTO crm_events(subject,actor,action,category,note)
    SELECT $1,$2,'contact','talk','Контакт '||n FROM generate_series(1,101) n`,[subject,manager.uid]);
  const talk=timeline((await manager.visit(profile+'?filter=talk')).html);
  assert.match(talk,/Контакт 101/);
  assert.doesNotMatch(talk,/Перезвонить/);
  const next=talk.match(/href="([^"]+)">Следующая страница/)[1].replaceAll('&amp;','&');
  assert.equal(next,profile+'?filter=talk&page=2#history');
  const older=timeline((await manager.visit(next)).html);
  assert.match(older,/Перезвонить/);
  assert.doesNotMatch(older,/Создан заказ|Контакт 101/);
  assert.doesNotMatch((await other.visit(onlyOrders)).html,/Создан заказ|Разговор|Особый корм/);
  await db.query(`INSERT INTO level_purchases(ref,user_id,kind,revision,credited_at,archive,cash,returned)
       VALUES('crm-confirm',$1,'owner',1,now(),false,206000,0)`,[buyer.uid]);
  await db.query("INSERT INTO led_credits(order_id,ref,credited_at,earned) VALUES($1,'crm-confirm',now(),0)",[id]);
  const claim=await one("INSERT INTO ret_claims(order_id,kind,actor,reason,total) VALUES($1,'physical',$2,'Уточнение',206000) RETURNING id",id,manager.uid);
  await db.query("INSERT INTO ret_events(claim_id,actor,action,info) VALUES($1,$2,'request','{}')",[claim.id,manager.uid]);
  assert.match(timeline((await lead.visit(onlyOrders)).html),/Заявка на возврат/);
  const sibling=await order();
  await lead.visit('/manager/crm/absence',{employee:manager.uid,until:'2099-02-01T12:00',reason:'Отпуск'},302);
  await other.visit(crm,{action:'claim'},302);
  const temporary=timeline((await other.visit(crm+'?filter=orders')).html);
  assert.match(temporary,/Заявка на возврат/);
  assert.ok(!temporary.includes('href="/manager/v2-orders/'+sibling+'"'));
  assert.equal(temporary.split('Создан заказ').length,2);
  await lead.visit('/manager/crm/absence',{employee:manager.uid,until:'',reason:'Возврат'},302);
  await other.visit(crm,null,403);
  await db.query("UPDATE orders SET status='delivered' WHERE id=$1",[id]);
  const archived=timeline((await manager.visit(onlyOrders)).html);
  assert.match(archived,/Особый корм/);
  assert.ok(!archived.includes('href="'+card+'"'));
});

test('CRM-07 ORD-03 AC-07-34 AC-26-03 AC-32-07 · решение по правкам из задачи доступно исполнителю заказа',async t=>{
  const {db,manager,lead,browser,one}=await purchase(t);
  const customer=await browser('owner'),sub=await browser('manager');
  const {id:pid}=await one("INSERT INTO products(brand,name,pack,price,sku) VALUES('Для проверки','Корм','1 кг',500,'X-CRM-DRAFT') RETURNING id");
  await db.query("INSERT INTO iam_owner_prices(product_id,price) VALUES($1,500)",[pid]);
  await db.query("INSERT INTO iam_cart_items(user_id,kind,product_id,qty,selected) VALUES($1,'owner',$2,1,true)",[customer.uid,pid]);
  const path='/app/checkout',first=await customer.visit(path),form={method:'pickup',point:'TEST-MSK',payment:'online',redeem:0};
  const preview=await customer.visit(path,{...first.hidden,...form,action:'recalc'},200);
  const {to}=await customer.visit(path,{...preview.hidden,...form,action:'submit'});
  const id=Number(to.split('/').pop()),crm='/manager/crm/orders/'+id,card='/manager/v2-orders/'+id;
  const draft=await customer.visit(to+'/edit');
  await manager.visit(crm,{action:'claim'},302);
  const proposal=await customer.visit(to+'/edit',{...draft.hidden,...form,recipient:'other',
    recipientName:'Получатель правки',recipientPhone:'+79000009991',['qty_'+pid]:1,action:'submit'},409);
  await customer.visit(to+'/edit',{...proposal.hidden,action:'forward'});
  const {proposal_task}=await one('SELECT proposal_task FROM ord_attempts WHERE base_id=$1 AND sent_at IS NOT NULL',id);
  const task='/manager/crm/tasks/'+proposal_task;
  const link='href="'+card+'"';
  const client='/manager/crm/clients/u'+customer.uid;
  const shared='Общая договорённость клиента';
  await manager.visit(client,{version:(await manager.visit(client)).hidden.version,action:'agreement',note:shared},302);
  await manager.visit(crm,{version:(await manager.visit(crm)).hidden.version,action:'review',note:'Заметка текущего заказа'},302);
  for(const path of [crm,card,task])assert.ok((await manager.visit(path)).html.includes(shared));
  assert.ok(!(await customer.visit(to)).html.includes(shared));
  const original=await manager.visit(task);
  assert.ok(original.html.includes(link));
  assert.match(original.html,/Рассмотреть изменения покупателя/);
  assert.doesNotMatch(original.html,/Завершить задачу/);
  await manager.visit(task,{version:original.hidden.version,action:'done',result:'Готово'},409);
  await sub.visit(task,null,403);
  await sub.visit(card,null,403);
  await lead.visit('/manager/crm/absence',{employee:manager.uid,until:'2099-02-01T12:00',reason:'Отпуск'},302);
  await sub.visit(task,{action:'claim'},302);
  assert.ok(!(await sub.visit(task)).html.includes(link));
  await sub.visit(card,null,403);
  await sub.visit(crm,{action:'claim'},302);
  assert.ok((await sub.visit(task)).html.includes(link));
  for(const path of [crm,card,task])assert.ok(!(await sub.visit(path)).html.includes(shared));
  assert.match((await sub.visit(crm)).html,/Заметка текущего заказа/);
  const review=await sub.visit(card);
  assert.match(review.html,/Получатель правки/);
  const decision={action:'declineChanges',reason:'Оставляем прежний адрес',revision:1,proposal:review.hidden.proposal};
  await lead.visit('/manager/crm/absence',{employee:manager.uid,until:'',reason:'Возврат'},302);
  await sub.visit(task,null,403);
  await sub.visit(card,null,403);
  await sub.visit(card,decision,403);
  const current=await manager.visit(card);
  await manager.visit(card,{...decision,proposal:current.hidden.proposal});
  assert.equal((await one('SELECT done_by FROM crm_tasks WHERE id=$1',proposal_task)).done_by,manager.uid);
  await manager.visit(task,null,404);
});
