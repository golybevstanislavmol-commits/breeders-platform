'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const bcrypt=require('bcryptjs');
const {ownerAccess}=require('../access');
const env={SHADOW_SOURCE_URL:'dummy',SHADOW_PHONE:'8 (900) 000-00-10',SHADOW_PASSWORD:'bootstrap-only'};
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
