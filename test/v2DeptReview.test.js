'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fixture=require('./v2DeptFixture');
const {moscowDay}=require('../src/delivery/runs');
const {event}=require('../src/services/v2/ut');
const msg=require('../src/services/v2/msg');
const desk=id=>'/manager/v2-orders/'+id;

test('Проверка границ отдела · CRM, ORD, OPS, MSG',async t=>{
  const {a,b,m,n,db,one,create,base}=await fixture(t);
  const tick=async(at=new Date(),send)=>{
    await db.query('BEGIN');
    try{await msg.processQueue(db,{at,send});await db.query('COMMIT');}
    catch(e){await db.query('ROLLBACK');throw e;}
  };
  const id=await create();
  await t.test('Чужая карточка, подтверждение и связь с покупателем закрыты',async()=>{
    await n.visit(desk(id),null,403);
    await n.visit(desk(id),{revision:1,action:'approve',agreed:1},403);
    await n.visit(desk(id)+'/ops',{revision:1,action:'fail'},403);
    await n.visit(desk(id)+'/sms',{recipient:'buyer'},403);
    await b.visit('/app/orders/'+id,null,403);
    await a.visit(desk(id),null,403);
    assert.equal(await one('SELECT FROM msg_outbox WHERE order_id=$1',id),undefined);
  });
  await t.test('Гость не различает существующий и отсутствующий заказы в отделе',async()=>{
    for(const key of [id,id+500000]){
      for(const [tail,form] of [['',null],['',{action:'approve'}],['/ops',{action:'fail'}],['/sms',{recipient:'buyer'}]]){
        const res=await fetch(base+desk(key)+tail,{redirect:'manual',headers:{origin:base},
          ...(form&&{method:'POST',body:new URLSearchParams(form)})});
        assert.equal(res.status,403);
        assert.doesNotMatch(await res.text(),/Банка|Внутреннее сообщение/);
      }
    }
  });
  // Pending orders must resolve to a sellable SKU for both groups.
  const {id:product}=await one("INSERT INTO products(brand,name,sku,pack,price) VALUES ('Тест','Банка','TEST','300 г',150) RETURNING id");
  await one('INSERT INTO iam_owner_prices(product_id,price) VALUES($1,150)',product);
  async function draft(kind,date){
    const key=await create('delivery',{kind,date});
    for(const table of ['ut_state','ut_queue','ord_approval'])await one(`DELETE FROM ${table} WHERE order_id=$1`,key);
    await one(`UPDATE orders SET status='new',items=jsonb_set(items,'{0}',items->0||
      jsonb_build_object('id',$2::int,'stockLabel','Уточняем')) WHERE id=$1`,key,product);
    return key;
  }
  await t.test('Нельзя выдать действие создания за подтверждение существующего заказа владельца',async()=>{
    const key=await draft('owner',moscowDay(2));
    await m.visit(desk(key),{action:'confirm',revision:1},422);
    await m.visit(desk(key),{action:'approve',revision:1},422);
    assert.equal(await one('SELECT FROM ut_queue WHERE order_id=$1',key),undefined);
    await m.visit(desk(key),{action:'approve',agreed:1,revision:1});
    assert.ok((await one('SELECT agreed FROM ord_approval WHERE order_id=$1',key)).agreed);
  });
  await one("INSERT INTO iam_memberships(user_id,kind,status,basis) VALUES($1,'breeder','approved','application')",a.id);
  await one(`INSERT INTO level_purchases(ref,user_id,kind,revision,credited_at,archive,cash,returned)
    VALUES('old-1',$1,'breeder',1,now()-interval '30 days',true,80000,0)`,a.id);
  await t.test('Повтор без вопросов подтверждается без дополнительного контакта',async()=>{
    const key=await draft('breeder',moscowDay(2));
    await m.visit(desk(key),{action:'approve',revision:1});
    assert.equal((await one('SELECT agreed FROM ord_approval WHERE order_id=$1',key)).agreed,false);
  });
  await t.test('Будущая покупка не освобождает от согласования первого заказа',async()=>{
    const key=await draft('breeder',moscowDay(2));
    await one("UPDATE level_purchases SET credited_at=now()+interval '1 day' WHERE ref='old-1'");
    try{await m.visit(desk(key),{action:'approve',revision:1},422);}
    finally{await one("UPDATE level_purchases SET credited_at=now()-interval '30 days' WHERE ref='old-1'");}
  });
  for(const date of [null,moscowDay(-1)]){
    await t.test('Повтор с отсутствующей или истекшей датой согласуют с покупателем · '+date,async()=>{
      const key=await draft('breeder',date),next=moscowDay(2);
      await m.visit(desk(key),{action:'approve',revision:1,date:next},422);
      assert.equal(await one('SELECT FROM ut_queue WHERE order_id=$1',key),undefined);
      assert.match(await m.visit(desk(key)),/name="date"/);
      await m.visit(desk(key),{action:'approve',agreed:1,revision:1,date:next});
      assert.equal((await one("SELECT details->>'date' AS day FROM orders WHERE id=$1",key)).day,next);
    });
  }
  const shared='family@example.invalid';
  await one(`INSERT INTO msg_contacts(user_id,email,email_verified_at,repeat_email)
    VALUES($1,$3,now(),true),($2,$3,now(),true)`,a.id,b.id,shared);
  await one('UPDATE users SET tg_chat_id=99123 WHERE id=$1',b.id);
  await t.test('Общий адрес семьи получает одно письмо, отдельный Telegram получателя сохраняется',async()=>{
    const key=await create('pickup');
    await one('UPDATE ut_state SET ready=true WHERE order_id=$1',key);
    await event(db,key,'ready',1);
    await tick();await tick();
    const rows=(await db.query(`SELECT recipient,channel FROM msg_outbox WHERE order_id=$1
      AND kind='ready' AND status='sent' ORDER BY channel`,[key])).rows;
    assert.deepEqual(rows,[{recipient:'buyer',channel:'email'},{recipient:'other',channel:'telegram'}]);
  });
  await t.test('Отзыв старого приглашения не уходит на номер, утративший подтверждение получателя',async()=>{
    const key=await create('pickup');
    await one('UPDATE ut_state SET ready=true WHERE order_id=$1',key);
    await event(db,key,'ready',1);await tick();
    assert.ok(await one("SELECT FROM msg_outbox WHERE order_id=$1 AND recipient='other' AND status='sent'",key));
    await one('DELETE FROM verified_phones WHERE uid=$1',b.id);
    await event(db,key,'withdraw_recipient',1,{beforeRevision:1});await tick();
    assert.equal(await one("SELECT FROM msg_outbox WHERE order_id=$1 AND kind='withdraw_recipient' AND status='sent'",key),undefined);
  });
  await t.test('Перенос повторной попытки за полночь не продлевает напоминание о корме',async()=>{
    const at=new Date('2027-02-01T20:59:00Z');
    await one(`INSERT INTO msg_outbox(user_id,channel,kind,event_key,body,due_at) VALUES
      ($1,'email','repeat','retry','Корм',$2)`,a.id,at);
    await tick(at,async r=>r.event_key==='retry'?'temporary':'sent');
    await tick(new Date(+at+310000));
    assert.equal((await one("SELECT status FROM msg_outbox WHERE event_key='retry'")).status,'cancelled');
  });
  await t.test('Повторная покупка · напоминание сегодня отправляется, вчерашнее отменяется без остановки очереди',async()=>{
    const at=new Date('2027-02-01T21:05:00Z');
    await one(`INSERT INTO msg_outbox(user_id,channel,kind,event_key,body,due_at) VALUES
      ($1,'email','repeat','old','Корм','2027-02-01 20:59Z'),($1,'email','repeat','today','Корм','2027-02-01 21:00Z')`,a.id);
    await tick(at);
    const states=(await db.query("SELECT status FROM msg_outbox WHERE event_key IN ('old','today') ORDER BY event_key")).rows;
    assert.deepEqual(states,[{status:'cancelled'},{status:'sent'}]);
  });
});
