'use strict';
const {issuedPassword}=require('../probeFields.cts');
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {randomBytes}=require('node:crypto');
const {openStore}=require('../store.cts');
const accounts=require('../accounts.mts');
const roles=require('../roles.mts');

const owner={id:'315',epoch:'4'};
const disabled=()=>null;
function testAccounts(store,access={login:disabled,current:async id=>id.id===owner.id&&id.epoch===owner.epoch}){
  return accounts.create({access,profiles:store.profiles,expire(){}});
}
function issue(api,store,role,secret){
  const session={identity:{...owner,role:'admin'},role:'admin',token:secret};
  const b={role,token:secret,action:'issue',version:store.profiles.get(role)?.version||'none'};
  const entry=api.manage({session,post:true,b,send:(code,body)=>({code,body})});
  assert.equal(entry.code,200);
  const password=issuedPassword(entry.body);
  assert.ok(password);
  return password;
}

test('В зеркале ровно шесть ролей, профиль владельца и заводчика не совмещается',()=>{
  assert.deepEqual([...roles.names].sort(),['admin','applicant','breeder','lead','manager','owner']);
  for(const name of ['both','constructor','__proto__',null,undefined,['owner']]){
    assert.equal(roles.valid(name),false);
    assert.equal(roles.allowed(name,'/',false),false);
    assert.equal(roles.loginName(name),'');
  }
  for(const role of roles.names){
    assert.equal(roles.allowed(role,'/account',false),true);
    assert.equal(roles.allowed(role,'/account',true),false);
    assert.equal(roles.allowed(role,'/roles',true),role==='admin');
    assert.equal(roles.allowed(role,'/roles',false),role==='admin');
    assert.equal(roles.allowed(role,'/profile',false),roles.shopper(role)||roles.manager(role));
    assert.equal(roles.allowed(role,'/profile',true),roles.shopper(role)||roles.manager(role));
    for(const section of ['/profile/addresses','/profile/notifications']){
      for(const post of [false,true])assert.equal(roles.allowed(role,section,post),roles.shopper(role));
    }
    assert.equal(roles.allowed(role,'/club',false),role==='applicant');
    assert.equal(roles.allowed(role,'/club',true),role==='applicant');
  }
  assert.equal(roles.allowed('owner','/catalog',false,new URLSearchParams({kind:'breeder'})),false);
  assert.equal(roles.allowed('breeder','/catalog',false,new URLSearchParams({kind:'owner'})),false);
});

test('Пароли и анкета переживают перезапуск. Смена пароля владельца отзывает все доступы',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ll-shadow-accounts-'));
  const file=path.join(dir,'profiles.sqlite'),key=randomBytes(32).toString('base64url');
  let store=openStore(file,key);
  t.after(()=>{store?.close();fs.rmSync(dir,{recursive:true,force:true})});
  let api=testAccounts(store);
  const secrets=new Map(),sessionIDs=new Set([owner.id]);
  for(const role of roles.names.filter(roles.loginName)){
    const login=roles.loginName(role);
    assert.equal(await api.login(login,'inactive'),null);
    const password=issue(api,store,role,randomBytes(32).toString('base64url'));
    assert.equal(JSON.stringify(store.profiles.get(role)).includes(password),false);
    secrets.set(role,password);
    const user=await api.login(login,password);
    assert.equal(user.role,role);
    assert.equal(user.id,login);
    assert.equal(await api.current(user),true);
    sessionIDs.add(user.id);
  }
  assert.equal(sessionIDs.size,6);
  assert.equal(new Set(secrets.values()).size,5);
  const login=role=>api.login(roles.loginName(role),secrets.get(role));
  const applicant=await login('applicant');
  const sample={id:'example',status:'pending',city:'Казань'};
  api.applicationBox(applicant).set(sample);
  assert.equal(api.applicationBox(await login('owner')),undefined);
  assert.equal(api.applicationBox(await login('breeder')),undefined);
  store.close();store=null;
  const raw=fs.readFileSync(file);
  for(const s of [...secrets.values(),sample.city])assert.equal(raw.includes(s),false);
  store=openStore(file,key);
  api=testAccounts(store);
  assert.deepEqual(api.applicationBox(await login('manager')).get(),sample);
  api.applicationBox(await login('lead')).set({...sample,status:'approved'});
  assert.equal(api.applicationBox(await login('applicant')).get().status,'approved');
  const revoked=testAccounts(store,{login:disabled,current:async()=>false});
  for(const role of secrets.keys()){
    assert.equal(await revoked.current(await login(role)),false);
    assert.equal(await revoked.login(roles.loginName(role),secrets.get(role)),null);
  }
  assert.equal(revoked.applicationBox({...owner,epoch:'5',role:'admin'}).get(),null);
  assert.equal(await api.login('shadow.breeder',secrets.get('manager')),null);
  assert.equal(await api.login('shadow.admin',secrets.get('lead')),null);
  assert.equal(await api.login('shadow.owner',secrets.get('owner')+'x'),null);
  assert.equal(await api.login('shadow.both',secrets.get('owner')),null);
});

test('Отзыв во время запроса к источнику исключает использование старого пароля',async t=>{
  const store=openStore(':memory:',randomBytes(32).toString('base64url'));
  t.after(()=>store.close());
  const role='manager',api=testAccounts(store);
  const first=issue(api,store,role,'csrf');
  const account=await api.login('shadow.manager',first);
  const race=testAccounts(store,{login:disabled,current:async()=>{issue(api,store,role,'csrf');return true}});
  assert.equal(await race.login('shadow.manager',first),null);
  assert.equal(await api.current(account),false);
  assert.equal(await api.login('shadow.manager',first),null);
});
