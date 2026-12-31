'use strict';
// Real form handlers, an in-memory test store and a stand-in for the V2 database.
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const {web}=require('../http');
const {openStore}=require('../store');

const fields={action:'submit',kind:'owner',pet:'dog',breeds:'Бигль',city:'Казань',consent:'yes'};
const guest={...fields,name:'  Иван  Петров ',phone:'8 (900) 000-00-20',email:' IVAN@Example.Ru ',
  password:' 12345678 ',question:'  Когда мне позвонят?  '};
async function start(t){
  const store=openStore(':memory:',randomBytes(32).toString('base64url'));
  const owner={id:'1',epoch:'2'};
  const access={login:async name=>name==='administrator'?owner:null,
    current:async u=>u.id===owner.id&&u.epoch===owner.epoch};
  const account={phone:'+79000000027',name:'',intended:'owner'};
  const liveAccess={isOwner:n=>n==='administrator',current:async u=>!!u.live,
    login:async role=>['manager','lead','applicant','breeder'].includes(role)
      ?{id:'27',live:true,epoch:'1',staffEpoch:'1',version:role,role}:null};
  const submitted=[],reviewed=[],inbox=[],accounts=new Map([['27',account]]);
  const managers=[{id:27,name:'Татьяна',self:true},{id:46,name:'Александра'}];
  const intake={
    profile:async s=>accounts.get(s.identity.id),
    submit:async(data,session)=>{
      submitted.push({data,user:session?.identity.id||null});
      if(!session&&[...accounts.values()].some(a=>a.phone===data.phone))return {};
      const {password,correction,...values}=data;
      const request={...values,id:randomUUID(),status:'pending',managers,phoneCode:'012345',
        created_at:'2026-12-30T15:00:00Z',due_at:'2026-12-31T15:00:00Z'};
      const identity=session?.identity||require('../liveAccess').applicantIdentity(100+accounts.size,0);
      const profile=accounts.get(identity.id)||{name:data.name,phone:data.phone,intended:data.kind,email:data.email};
      if(correction)profile.application.status='superseded';
      profile.application=request;
      accounts.set(identity.id,profile);
      inbox.push(request);
      return {identity};
    },
    list:async()=>inbox.filter(a=>a.status==='pending'),
    decide:async(session,{id,action,comment,manager,phoneCode,confirmMatch})=>{
      const item=inbox.find(a=>a.id===id&&a.status==='pending');
      if(!item)throw Object.assign(Error('Заявка уже обработана'),{public:true});
      if(action==='approve'&&item.phoneCode!==phoneCode)throw Object.assign(Error('Проверьте код'),{public:true});
      if(action==='approve'&&item.match&&!confirmMatch)throw Object.assign(Error('Проверьте карточку'),{public:true});
      reviewed.push({id,action,comment,manager,phoneCode,confirmMatch,actor:session.role});
      item.status={approve:'approved',clarify:'clarify',reject:'rejected'}[action];
      item.reviewer=session.role;
      item.comment=comment;
      return action==='approve'?{subject:item.subject||'u48'}:{};
    }
  };
  let now=Date.now();
  const server=web({store,access,liveAccess,orders:{intake},clock:()=>now,status:store.status});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(()=>{server.close();server.closeAllConnections();store.close()});
  const origin='http://127.0.0.1:'+server.address().port;
  async function visit(path,code,s,b,headers={}){
    const r=await fetch(origin+path,{redirect:'manual',headers:{origin,cookie:s?.cookie||'',...headers},
      ...(b&&{method:'POST',body:new URLSearchParams({token:s?.token||'',...b})})});
    const body=await r.text();
    assert.equal(r.status,code,path);
    return {body,token:body.match(/name="token" value="([^"]+)"/)?.[1]||s?.token,
      to:r.headers.get('location'),cookie:r.headers.get('set-cookie')?.split(';')[0]||s?.cookie};
  }
  async function login(phone,path,password='password'){
    const s=await visit('/login',303,null,{phone,password});
    return visit(path,200,s);
  }
  return {visit,login,submitted,reviewed,inbox,account,intake,advance:n=>{now+=n}};
}

test('Публичная форма создаёт кабинет заявителя без доступа к покупкам. Совпадение не открывает чужой кабинет',async t=>{
  const {visit,submitted}=await start(t);
  assert.match((await visit('/login',200)).body,/href="\/application">Подать заявку/);
  const form=await visit('/application?kind=owner',200);
  assert.match(form.body,/value="owner" type="radio" required checked/);
  assert.match(form.body,/name="phone" data-phone="number"/);
  assert.match(form.body,/type="password" name="password" autocomplete="new-password"/);
  assert.match(form.body,/src="\/deskPhone.js"/);
  assert.match(form.body,/type="checkbox" required name="consent"/);
  assert.doesNotMatch(form.body,/logout|\/orders|Черновик/);
  await visit('/application',403,null,guest);
  await visit('/application',403,form,{...guest,token:'bad'});
  await visit('/application',403,form,guest,{origin:'https://example.net'});
  await visit('/application',403,await visit('/application',200),{...guest,token:form.token});
  for(const invalid of [{phone:'89999999999999'},{kind:'breeder'},{consent:''},{name:''},{email:'bad'},{status:'approved'}])
    await visit('/application',422,form,{...guest,...invalid});
  assert.equal(submitted.length,0);
  const res=await visit('/application',303,form,guest);
  assert.equal(res.to,'/application');
  const pending=await visit(res.to,200,res);
  assert.match(pending.body,/Код сверки анкеты<strong>012345/);
  assert.match(pending.body,/Когда мне позвонят/);
  assert.match(pending.body,/ivan@example.ru/);
  assert.doesNotMatch(pending.body,/12345678|name="password"|Сбросить/);
  assert.deepEqual(submitted[0],{user:null,data:{kind:'owner',pet:'dog',city:'Казань',breeds:'Бигль',
    kennel:'',phone:'+79000000020',name:'Иван Петров',email:'ivan@example.ru',password:guest.password,question:'Когда мне позвонят?'}});
  await visit('/catalog',403,res);
  await visit('/applications',403,res);
  const duplicate=await visit('/application',200,await visit('/application',200),guest);
  assert.match(duplicate.body,/href="\/login"/);
  assert.doesNotMatch(duplicate.body,/Иван|79000000020|ivan@|Петров|012345/);
  await visit('/account',403,duplicate);
});

test('Обработка ошибок не возвращает пароль в HTML и учитывает лимит в байтах',async t=>{
  const {visit,submitted}=await start(t);
  const form=await visit('/application',200);
  for(const invalid of [{password:''},{password:'abcdefg '},{password:'ж'.repeat(37)},{question:'а'.repeat(501)}]){
    const rejected=await visit('/application',422,form,{...guest,...invalid});
    assert.match(rejected.body,/value="Иван Петров"/);
    assert.doesNotMatch(rejected.body,/abcdefg|жжж|12345678/);
  }
  assert.equal(submitted.length,0);
});

test('Публичную форму нельзя отправлять без ограничений или по устаревшему токену',async t=>{
  const {visit,submitted,advance,intake}=await start(t);
  const page=await visit('/application',200);
  for(let i=0;i<8;i++)await visit('/application',422,page,{...guest,phone:''});
  await visit('/application',429,page,guest);
  advance(60001);
  intake.submit=async()=>{throw Object.assign(Error('Проверьте поля заявки.'),{public:true})};
  assert.match((await visit('/application',422,page,guest)).body,/Проверьте поля заявки/);
  intake.submit=async()=>{throw Error('Внутренняя ошибка')};
  assert.doesNotMatch((await visit('/application',503,page,guest)).body,/Внутренняя ошибка/);
  advance(3600000);
  await visit('/application',403,page,guest);
  assert.equal(submitted.length,0);
});

test('Главный проверяет код и назначает менеджера. Админ подтверждает совпадение. Входы shadow.* изолированы',async t=>{
  const {visit,login,inbox,reviewed}=await start(t);
  const page=await visit('/application',200);
  await visit('/application',303,page,guest);
  await visit('/application',303,await visit('/application',200),{...guest,name:'Елена',kind:'breeder',kennel:'Лесная сказка',phone:'+79000000019'});
  const admin=await login('administrator','/roles');
  const issue=await visit('/roles',200,admin,{action:'issue',role:'manager',version:'none'});
  const password=issue.body.match(/<label>Пароль<input value="([\w-]{43})"/)[1];
  const local=await login('shadow.manager','/applications',password);
  assert.doesNotMatch(local.body,/Иван|Лесная сказка/);
  const approve={action:'approve',id:inbox[0].id,manager:'27',phoneCode:'012345'};
  await visit('/applications',409,local,{action:'approve',id:approve.id});
  const manager=await login('manager','/account');
  await visit('/applications',403,manager);
  await visit('/applications',403,manager,approve);
  const lead=await login('lead','/applications');
  assert.match(lead.body,/Иван Петров/);
  assert.match(lead.body,/Код сверки анкеты/);
  assert.match(lead.body,/Оставить себе · Татьяна/);
  assert.match(lead.body,/Когда мне позвонят/);
  assert.match(lead.body,/Рассмотреть до|Просрочено/);
  assert.match(lead.body,/Лесная сказка/);
  assert.doesNotMatch(lead.body,/ivan@example.ru|не меняет права доступа|012345|12345678/);
  await visit('/applications',403,lead,{...approve,token:local.token});
  await visit('/applications',422,lead,{...approve,subject:'u20'});
  await visit('/applications',422,lead,{...approve,manager:''});
  await visit('/applications',422,lead,{...approve,phoneCode:'12345'});
  await visit('/applications',422,lead,{...approve,confirmMatch:'true'});
  assert.match((await visit('/applications',409,lead,{...approve,phoneCode:'111111'})).body,/Проверьте код/);
  assert.equal(reviewed.length,0);
  const proceed=await visit('/applications',303,lead,approve);
  assert.equal(proceed.to,'/tasks');
  assert.equal(reviewed[0].manager,27);
  assert.equal(reviewed[0].phoneCode,'012345');
  assert.equal(reviewed[0].confirmMatch,false);
  await visit('/applications',409,lead,approve);
  inbox[1].match={subject:'c42',name:'Елена',managerId:46,manager:'Александра',orders:31,ambiguous:true};
  assert.doesNotMatch((await visit('/applications',200,admin)).body,/value="approve"/);
  inbox[1].match.ambiguous=false;
  const acting=await visit('/applications',200,admin);
  assert.match(acting.body,/Лесная сказка/);
  assert.match(acting.body,/Заказов 31/);
  assert.match(acting.body,/type="hidden" name="manager" value="46"/);
  assert.match(acting.body,/name="confirmMatch" required/);
  assert.doesNotMatch(acting.body,/Иван Петров|select name="manager"/);
  const existing={...approve,id:inbox[1].id,manager:'46'};
  await visit('/applications',409,acting,existing);
  assert.equal((await visit('/applications',303,acting,{...existing,confirmMatch:'yes'})).to,'/tasks');
  assert.equal(reviewed.length,2);
  assert.equal(reviewed[1].manager,46);
  assert.equal(reviewed[1].confirmMatch,true);
});

test('Действующий заявитель сохраняет телефон и роль профиля и видит результат проверки в кабинете',async t=>{
  const {visit,login,submitted,inbox,account}=await start(t);
  for(const params of [{start:'account'},{catalog:'auto'}]){
    const {to}=await visit('/login',303,null,{phone:'applicant',password:'password',...params});
    assert.equal(to,'/application');
  }
  const s=await login('applicant','/application');
  assert.match(s.body,/name="name"/);
  assert.match(s.body,/type="tel" readonly/);
  assert.match(s.body,/type="hidden" name="kind" value="owner"/);
  assert.doesNotMatch(s.body,/name="kennel"|Черновик/);
  await visit('/applications',403,s);
  const logged={...fields,name:'Анна'};
  await visit('/application',422,s,{...logged,password:guest.password});
  await visit('/application',422,s,{...logged,phone:guest.phone});
  await visit('/application',422,s,{...logged,kind:'breeder'});
  await visit('/application',303,s,logged);
  assert.equal(submitted[0].data.phone,account.phone);
  assert.equal(submitted[0].user,'27');
  for(const path of ['/application','/account']){
    const {body}=await visit(path,200,s);
    assert.match(body,/Казань/);
    assert.doesNotMatch(body,/Черновик|не отправляется|Сбросить/);
  }
  account.name='Анна';
  const pending=await visit('/application',200,s);
  assert.match(pending.body,/Изменить анкету или задать вопрос/);
  assert.match(pending.body,/Код сверки анкеты<strong>012345/);
  assert.doesNotMatch(pending.body,/name="password"|name="name"|name="phone"/);
  await visit('/application',422,s,{...logged,correction:inbox[0].id});
  await visit('/application',409,s,fields);
  await visit('/application',303,s,{...fields,correction:inbox[0].id,question:'Когда можно\r\nзаказывать?'});
  await visit('/application',409,s,{...fields,correction:inbox[0].id});
  const employee=await login('lead','/applications');
  assert.match(employee.body,/Когда можно заказывать/);
  const decision={action:'clarify',id:inbox[1].id,comment:'Уточните\nгород'};
  await visit('/applications',422,employee,{...decision,comment:' '});
  await visit('/applications',422,employee,{...decision,manager:'46'});
  const response=await visit('/applications',303,employee,decision);
  assert.equal(response.to,'/applications');
  const correction=await visit('/application',200,s);
  assert.match(correction.body,/Уточните город/);
  assert.match(correction.body,/value="Анна"/);
  assert.doesNotMatch(correction.body,/012345/);
  await visit('/application',409,s,fields);
  await visit('/application',303,s,{...fields,correction:decision.id,city:'Санкт-Петербург'});
  assert.equal(submitted[2].data.name,'Анна');
  assert.equal(submitted[2].data.city,'Санкт-Петербург');
  await visit('/applications',303,employee,{action:'reject',id:inbox[2].id,comment:'Пока нет доставки в ваш город'});
  const rejected=await visit('/application',200,s);
  assert.match(rejected.body,/Пока нет доставки в ваш город/);
  assert.doesNotMatch(rejected.body,/name="correction"|012345|Сбросить/);
  await visit('/application',409,s,{...fields,correction:inbox[2].id});
});
