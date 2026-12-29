'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {purchase}=require('./v2PurchaseFixture');

test('C03 · привязка дополнительного номера, проверка владельца и весь архив без ограничения 100',async t=>{
  const {browser,one,manager,lead}=await purchase(t);
  const a=await browser('breeder'),other=await browser('breeder');
  const path='/app/home/archive',second='+79000077999',bad='+79000077998';
  const {phone}=await one('SELECT phone FROM users WHERE id=$1',a.uid);
  const add={action:'link',phone:second,consent:'yes'};
  const otp=async phone=>{
    const {challenge_id,code}=await one('SELECT * FROM iam_sms_outbox WHERE phone=$1',phone);
    return {action:'verify',challenge:challenge_id,code};
  };
  const group=async(number,role)=>{
    await one("INSERT INTO archive_contacts(phone,disposition,reviewed_at) VALUES($1,'customer',now())",number);
    const {id}=await one(`INSERT INTO archive_groups(phones,roles,reviewed_at) VALUES(ARRAY[$1::text,$2::text],
      jsonb_build_object($1::text,'primary',$2::text,$3::text),now()) RETURNING id`,phone,number,role);
    await one(`INSERT INTO archive_orders(ref,num,ordered,posted,status,total,currency,phones,group_id,data)
      VALUES(gen_random_uuid(),'СОВМЕСТНЫЙ',now(),true,'Закрыт',500,'RUB',ARRAY[$1,$2],$3,
        '{"lines":[{"name":"Покупка основного номера","qty":1,"cancelled":false}]}')`,phone,number,id);
    return id;
  };
  await one("INSERT INTO archive_contacts(phone,disposition,reviewed_at) VALUES($1,'customer',now())",phone);
  const id=await group(second,'additional');
  await group(bad,'delivery');
  await one(`INSERT INTO archive_orders(ref,num,ordered,posted,status,total,currency,phones,data)
    SELECT gen_random_uuid(),'УТ-'||n,timestamp '2025-01-03 10:20:30.123456',true,'Закрыт',10,'RUB',ARRAY[$1::text],
      '{"lines":[{"name":"Свой товар","qty":1,"cancelled":false}]}'::jsonb FROM generate_series(1,108) n`,second);
  await a.visit(path,add,409);
  await a.visit(path,{action:'send',index:0});
  await a.visit(path,await otp(phone));
  assert.match((await a.visit(path)).html,/Запросить привязку через менеджера/);
  await t.test('Отклонены получатель, занятый или спорный номер и неподтверждённая группа',async()=>{
    await a.visit(path,{...add,phone:bad},409);
    await one("INSERT INTO verified_phones(phone,uid) VALUES($1,$2)",second,other.uid);
    await a.visit(path,add,409);
    await one("DELETE FROM verified_phones WHERE phone=$1",second);
    await one("UPDATE archive_groups SET reviewed_at=NULL WHERE id=$1",id);
    await a.visit(path,add,409);
    await one("UPDATE archive_groups SET reviewed_at=now() WHERE id=$1",id);
    await one("INSERT INTO iam_identity_cases(reason,phone) VALUES('dispute',$1)",second);
    await a.visit(path,add,409);
    await one("UPDATE iam_identity_cases SET decision='close' WHERE phone=$1",second);
    assert.equal(await one('SELECT FROM iam_sms_outbox WHERE phone=$1',second),undefined);
  });
  await a.visit(path,add);
  const proof=await otp(second);
  await other.visit(path,proof,409);
  await a.visit(path,{...proof,code:'000000'},422);
  await one("UPDATE archive_contacts SET suspect=true WHERE phone=$1",second);
  await a.visit(path,proof,409);
  assert.equal(await one('SELECT FROM verified_phones WHERE phone=$1',second),undefined);
  await one("UPDATE archive_contacts SET suspect=false WHERE phone=$1",second);
  await a.visit(path,proof);
  await a.visit(path,proof,409);
  await t.test('Оба кода создают только заявку. Главный менеджер проверяет ещё раз, для архива нужен новый код',async()=>{
    const pending=(await a.visit(path)).html;
    assert.match(pending,/отправлена главному менеджеру/);
    assert.doesNotMatch(pending,/Свой товар|7999|Запросить привязку через менеджера/);
    await a.visit(path,{action:'send',index:1},403);
    const queue='/manager/identity';
    await manager.visit(queue,null,403);
    const {html,hidden}=await lead.visit(queue);
    assert.match(html,/Подтвердить привязку для архива/);
    assert.doesNotMatch(html,/Разрешить новую заявку без истории/);
    const item=await one('SELECT id FROM iam_identity_cases WHERE user_id=$1 AND decision IS NULL',a.uid);
    const decision={token:hidden.token,id:item.id,action:'retain',evidence:'Сверены номера и покупатель'};
    await lead.visit(queue,{...decision,action:'release'},422);
    await one("UPDATE archive_contacts SET suspect=true WHERE phone=$1",second);
    await lead.visit(queue,decision,409);
    await one("UPDATE archive_contacts SET suspect=false WHERE phone=$1",second);
    await lead.visit(queue,decision);
    await lead.visit(queue,decision,409);
    const approved=await one('SELECT decision,reviewed_by,evidence FROM iam_identity_cases WHERE id=$1',item.id);
    assert.deepEqual(approved,{decision:'retain',reviewed_by:lead.uid,evidence:decision.evidence});
    assert.equal(await one('SELECT FROM verified_phones WHERE phone=$1',second),undefined);
    assert.doesNotMatch((await a.visit(path)).html,/Свой товар|отправлена главному менеджеру/);
    assert.doesNotMatch((await other.visit(path)).html,/7999/);
    await one("UPDATE phone_challenges SET created=now()-interval '2 minutes' WHERE phone=$1",second);
    await a.visit(path,{action:'send',index:1});
    await a.visit(path,proof,409);
    await a.visit(path,await otp(second));
  });
  assert.equal((await one('SELECT phone FROM users WHERE id=$1',a.uid)).phone,phone);
  await t.test('Более 100 одноимённых по дате покупок без повторов. Ссылка не даёт доступа другому клиенту',async()=>{
    const numbers=[];
    let url=path;
    for(let n=0;n<6;n++){
      const {html}=await a.visit(url);
      assert.doesNotMatch(html,/СОВМЕСТНЫЙ|Покупка основного номера|79000077999/);
      numbers.push(...[...html.matchAll(/№ УТ-(\d+)/g)].map(x=>+x[1]));
      url=html.match(/href="(\/app\/home\/archive\?after=[^"]+)"/)?.[1];
      if(!n){
        assert.ok(url);
        await a.visit(url+'x',null,400);
        assert.doesNotMatch((await other.visit(url)).html,/Свой товар/);
      }
    }
    assert.equal(url,undefined);
    assert.deepEqual(numbers,Array.from({length:108},(_,i)=>108-i));
  });
  await one("UPDATE archive_groups SET roles=roles||jsonb_build_object($2::text,'delivery') WHERE id=$1",id,second);
  assert.doesNotMatch((await a.visit(path)).html,/Свой товар/);
  await a.visit(path,{action:'send',index:1},403);
});
