'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const bcrypt=require('bcryptjs');
const {ownerAccess}=require('../access.mts');
const env={SHADOW_SOURCE_URL:'dummy',SHADOW_PHONE:'8 (900) 000-00-10',SHADOW_PASSWORD:'bootstrap-only'};
test('Вход принимает маску, но незавершённый код страны не попадает в поиск аккаунта',async()=>{
  const hash=bcrypt.hashSync('fixture',4);
  const calls=[];
  const access=ownerAccess({...env,SHADOW_PHONE:'+77900000001'},async(_,phone)=>{
    calls.push(phone);
    return {id:'17',epoch:'1',hash};
  });
  for(const phone of ['+7 (900) 000-00-1','+7 (790) 000-00-12','+7 (790) 000-00-01 доб. 2'])
    assert.equal(await access.login(phone,'fixture'),null);
  assert.deepEqual(calls,[]);
  for(const phone of ['+7 (790) 000-00-01','8\u00a0(790) 000‑00‑01'])
    assert.deepEqual(await access.login(phone,'fixture'),{id:'17',epoch:'1'});
  assert.deepEqual(calls,Array(4).fill('+77900000001'));
});
test('Вход использует только действующий пароль своей административной учётной записи',async()=>{
  let current={id:'5',epoch:'17',hash:bcrypt.hashSync('учебный-пароль',4)};
  const reads=[];
  const access=ownerAccess(env,async (url,phone,{includeHash})=>{
    assert.equal(phone,'+79000000010');
    reads.push(includeHash);
    return !current?null:includeHash?current:{id:current.id,epoch:current.epoch};
  });
  assert.equal(await access.login('89000000011','учебный-пароль'),null);
  assert.deepEqual(reads,[]);
  assert.equal(await access.login('89000000010',env.SHADOW_PASSWORD),null);
  const ticket=await access.login('9000000010','учебный-пароль');
  assert.deepEqual(ticket,{id:'5',epoch:'17'});
  assert.equal(await access.current(ticket),true);
  assert.deepEqual(reads,[true,true,false,false]);
  assert.deepEqual(await access.owner(),ticket);
  assert.equal(reads.at(-1),false);
  current=null;
  assert.equal(await access.available(),false);
  assert.equal(await access.current(ticket),false);
  assert.equal(await access.login('89000000010','учебный-пароль'),null);
});
test('Смена полномочий во время входа и недоступный источник не дают доступа',async()=>{
  const hash=bcrypt.hashSync('example',4);
  const changed=ownerAccess(env,async(_u,_p,{includeHash})=>({id:'1',epoch:includeHash?'1':'2',hash}));
  assert.equal(await changed.login('89000000010','example'),null);
  const down=ownerAccess(env,async()=>{throw Error('unavailable')});
  await assert.rejects(down.login('89000000010',env.SHADOW_PASSWORD));
});
