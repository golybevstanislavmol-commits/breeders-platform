'use strict';
const {issuedPassword}=require('../probeFields.cts');
// Real form handlers, an in-memory test store and a stand-in for the V2 database.
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const {web}=require('../http.cts');
const {openStore}=require('../store.cts');

const accepted={consent:'yes',consentVersion:require('../privacy.cts').versions.club};
const fields={action:'submit',kind:'owner',pet:'dog',breeds:'Бигль',city:'Казань',...accepted};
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
  const challenges=new Map();
  let now=Date.now();
  function issue(data,binding){
    const challenge={id:randomUUID(),phone:data?.phone||account.phone,expiresAt:now+300000,resendAt:now+60000};
    challenges.set(challenge.id,{challenge,data,binding});
    return challenge;
  }
  const sms={
    read:async({id,binding})=>{
      const row=challenges.get(id);
      return row&&row.binding===binding?row.challenge:null;
    },
    resend:async({id,binding})=>{
      const {data}=challenges.get(id);
      challenges.delete(id);
      return issue(data,binding);
    },
    cancel:async({id,binding})=>challenges.get(id)?.binding===binding&&challenges.delete(id)
  };
  function save(data,session){
    if(!data){
      account.application.verified_at=new Date(now).toISOString();
      return {identity:session.identity};
    }
    const {password,correction,...values}=data;
    const request={...values,id:randomUUID(),status:'pending',managers,verified_at:new Date(now).toISOString(),
      created_at:'2026-12-30T15:00:00Z',due_at:'2026-12-31T15:00:00Z'};
    const identity=session?.identity||require('../liveAccess.cts').applicantIdentity(100+accounts.size,0);
    const profile=accounts.get(identity.id)||{name:data.name,phone:data.phone,intended:data.kind,email:data.email};
    if(correction)profile.application.status='superseded';
    profile.application=request;
    accounts.set(identity.id,profile);
    inbox.push(request);
    return {identity};
  }
  const intake={
    profile:async s=>accounts.get(s.identity.id),
    submit:async(data,session,{binding}={})=>{
      submitted.push({data,user:session?.identity.id||null});
      if(!session&&[...accounts.values()].some(a=>a.phone===data.phone))return {};
      return data.correction?save(data,session):{challenge:issue(data,binding)};
    },
    requestSms:async(session,{binding})=>({challenge:issue(null,binding)}),
    verifySms:async({id,binding,code},session)=>{
      const row=challenges.get(id);
      if(!row||binding!==row.binding||code!=='012345')throw Object.assign(Error('Проверьте код'),{public:true,status:400});
      challenges.delete(id);
      return save(row.data,session);
    },
    list:async(s,page=1)=>{
      const rows=inbox.filter(a=>a.status==='pending'&&a.verified_at);
      return {rows:rows.slice((page-1)*100,page*100),total:rows.length,pages:Math.ceil(rows.length/100)};
    },
    decide:async(session,{id,action,comment,manager,confirmMatch})=>{
      const item=inbox.find(a=>a.id===id&&a.status==='pending'&&a.verified_at);
      if(!item)throw Object.assign(Error('Заявка уже обработана'),{public:true});
      if(action==='approve'&&item.match&&!confirmMatch)throw Object.assign(Error('Проверьте карточку'),{public:true});
      reviewed.push({id,action,comment,manager,confirmMatch,actor:session.role});
      item.status={approve:'approved',clarify:'clarify',reject:'rejected'}[action];
      item.reviewer=session.role;
      item.comment=comment;
      return action==='approve'?{subject:item.subject||'u48'}:{};
    }
  };
  const server=web({store,access,liveAccess,orders:{intake,sms},clock:()=>now,status:store.status});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(()=>{server.close();server.closeAllConnections();store.close()});
  const origin='http://127.0.0.1:'+server.address().port;
  async function visit(path,code,s,b,headers={}){
    const cookies=new Map(s?.cookies);
    const cookie=[...cookies].map(([name,value])=>name+'='+value).join('; ');
    const r=await fetch(origin+path,{redirect:'manual',headers:{origin,cookie,...headers},
      ...(b&&{method:'POST',body:new URLSearchParams({token:s?.token||'',...b})})});
    const body=await r.text();
    assert.equal(r.status,code,path);
    for(const line of r.headers.getSetCookie()){
      const [name,value]=line.split(';')[0].split('=');
      if(value)cookies.set(name,value);
      else cookies.delete(name);
    }
    return {body,token:body.match(/name="token" value="([^"]+)"/)?.[1]||s?.token,
      challenge:body.match(/name="challenge" value="([^"]+)"/)?.[1],
      to:r.headers.get('location'),cookies};
  }
  async function login(phone,path,password='password'){
    const s=await visit('/login',303,null,{phone,password});
    return visit(path,200,s);
  }
  async function begin(s,data){
    const next=await visit('/application',303,s,data);
    assert.equal(next.to,'/application');
    const entry=await visit(next.to,200,next);
    assert.ok(entry.challenge);
    assert.match(entry.body,/<input(?=[^>]*name="code")[^>]*autocomplete="one-time-code"/i);
    assert.doesNotMatch(entry.body,/name="password"|12345678|012345|790000000(20|27)/);
    return entry;
  }
  const verify=(s,code='012345',status=303)=>visit('/application',status,s,{action:'verifySms',challenge:s.challenge,code});
  return {visit,login,begin,verify,challenges,submitted,reviewed,inbox,account,intake,advance:n=>{now+=n}};
}

test('До подтверждения СМС нет ни кабинета, ни заявки. Подтверждение не открывает каталог или чужой кабинет',async t=>{
  const {visit,submitted,begin,verify,inbox,advance}=await start(t);
  for(const path of ['/','/login','/roles/manager','/roles/admin']){
    const {body}=await visit(path,200);
    assert.doesNotMatch(body,/Все кабинеты|href="\/roles"/);
    assert.match(body,/action="\/login"/);
    if(path==='/'||path==='/login')assert.match(body,/href="\/application">Подать заявку/);
  }
  const form=await visit('/application?kind=owner',200);
  assert.match(form.body,/<input(?=[^>]*name="kind")(?=[^>]*value="owner")(?=[^>]*type="radio")(?=[^>]*required)[^>]*checked/i);
  assert.match(form.body,/<input(?=[^>]*name="phone")[^>]*data-phone="number"/);
  assert.match(form.body,/<input(?=[^>]*name="password")(?=[^>]*type="password")[^>]*autocomplete="new-password"/i);
  assert.match(form.body,/src="\/deskPhone.js\?v=\d+"/);
  assert.match(form.body,/<input(?=[^>]*name="consent")(?=[^>]*type="checkbox")[^>]*required/i);
  assert.match(form.body,/Получить код по СМС/);
  assert.match(form.body,/<label>Комментарий <small>Необязательно<\/small>\s*<textarea name="question" rows="2" maxlength="500">/i);
  assert.doesNotMatch(form.body,/Вопрос в клуб|Чем мы можем помочь/);
  assert.match(form.body,/после активации/);
  assert.doesNotMatch(form.body,/logout|\/orders|Черновик|позвонит/);
  await visit('/application',403,null,guest);
  await visit('/application',403,form,{...guest,token:'bad'});
  await visit('/application',403,form,guest,{origin:'https://example.net'});
  await visit('/application',403,await visit('/application',200),{...guest,token:form.token});
  for(const invalid of [{phone:'89999999999999'},{phone:'+7 (495) 000-00-00'},{kind:'breeder'},{consent:''},{name:''},{email:'bad'},{status:'approved'}])
    await visit('/application',422,form,{...guest,...invalid});
  assert.equal(submitted.length,0);
  advance(60001);
  const otp=await begin(form,guest);
  assert.match(otp.body,/••• 0020/);
  assert.match(otp.body,/Изменить номер/);
  assert.doesNotMatch(otp.body,/Иван|Петров|ivan@|logout/);
  await visit('/account',403,otp);
  const failed=await verify(otp,'999999',400);
  assert.match(failed.body,/role="alert"/);
  assert.doesNotMatch(failed.body,/999999|012345|12345678|79000000020/);
  assert.equal(inbox.length,0);
  const res=await verify(failed);
  assert.equal(res.to,'/application');
  assert.equal(res.cookies.has('ll_registration'),false);
  assert.equal(inbox.length,1);
  const pending=await visit(res.to,200,res);
  assert.match(pending.body,/Телефон подтверждён/);
  assert.doesNotMatch(pending.body,/Код сверки|012345|Получить код|name="code"/);
  assert.match(pending.body,/<strong>Комментарий<\/strong>Когда мне позвонят/);
  assert.match(pending.body,/ivan@example.ru/);
  assert.doesNotMatch(pending.body,/12345678|name="password"|Сбросить/);
  assert.deepEqual(submitted[0],{user:null,data:{...accepted,kind:'owner',pet:'dog',city:'Казань',breeds:'Бигль',
    kennel:'',phone:'+79000000020',name:'Иван Петров',email:'ivan@example.ru',password:guest.password,question:'Когда мне позвонят?'}});
  await visit('/catalog',403,res);
  await visit('/applications',403,res);
  const duplicate=await visit('/application',200,await visit('/application',200),guest);
  assert.match(duplicate.body,/href="\/login"/);
  assert.doesNotMatch(duplicate.body,/Иван|79000000020|ivan@|Петров|012345/);
  await visit('/account',403,duplicate);
});

test('Обновление не запрашивает новый код. Повтор и смена номера работают с текущей заявкой',async t=>{
  const {visit,begin,advance,challenges,inbox}=await start(t);
  const otp=await begin(await visit('/application',200),guest);
  const reload=await visit('/application',200,otp);
  assert.equal(reload.challenge,otp.challenge);
  assert.equal(challenges.size,1);
  const resend={action:'resendSms',challenge:otp.challenge};
  advance(60001);
  await visit('/application',403,otp,{...resend,token:'wrong'});
  const next=await begin(reload,resend);
  assert.notEqual(next.challenge,otp.challenge);
  await visit('/application',409,next,{action:'verifySms',challenge:otp.challenge,code:'012345'});
  await visit('/application',422,next,{action:'verifySms',challenge:next.challenge,code:'012345',phone:'+79000000001'});
  const back=await visit('/application',303,next,{action:'cancelSms',challenge:next.challenge});
  const form=await visit(back.to,200,back);
  assert.match(form.body,/<input(?=[^>]*name="phone")[^>]*data-phone="number"/);
  assert.doesNotMatch(form.body,/012345|12345678|name="code"/);
  assert.equal(challenges.size,0);
  assert.equal(inbox.length,0);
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

test('К следующей странице 101 проверенной анкеты допущен только уполномоченный сотрудник',async t=>{
  const {visit,login,begin,verify,inbox}=await start(t);
  await verify(await begin(await visit('/application',200),guest));
  for(let i=2;i<=101;i++)inbox.push({...inbox[0],id:randomUUID(),name:'Заявитель '+i});
  const lead=await login('lead','/applications');
  assert.match(lead.body,/На рассмотрении · 101/);
  assert.match(lead.body,/href="\/applications\?page=2"/);
  assert.doesNotMatch(lead.body,/Заявитель 101/);
  const last=await visit('/applications?page=2',200,lead);
  assert.match(last.body,/Заявитель 101/);
  assert.doesNotMatch(last.body,/Заявитель 100/);
  assert.equal((await visit('/applications?page=3',303,lead)).to,'/applications');
  await visit('/applications?page=2',403,await login('manager','/account'));
});

test('Главный назначает менеджера без кода. Админ подтверждает совпадение. Входы shadow.* изолированы',async t=>{
  const {visit,login,begin,verify,inbox,reviewed}=await start(t);
  const page=await visit('/application',200);
  await verify(await begin(page,guest));
  await verify(await begin(await visit('/application',200),{...guest,name:'Елена',kind:'breeder',kennel:'Лесная сказка',phone:'+79000000019'}));
  const admin=await login('administrator','/roles');
  const issue=await visit('/roles',200,admin,{action:'issue',role:'manager',version:'none'});
  const password=issuedPassword(issue.body);
  const local=await visit('/applications',200,await login('shadow.manager','/account',password));
  assert.doesNotMatch(local.body,/Иван|Лесная сказка/);
  const approve={action:'approve',id:inbox[0].id,manager:'27'};
  await visit('/applications',409,local,{action:'approve',id:approve.id});
  const manager=await login('manager','/account');
  await visit('/applications',403,manager);
  await visit('/applications',403,manager,approve);
  const lead=await login('lead','/applications');
  assert.match(lead.body,/Иван Петров/);
  assert.match(lead.body,/Телефон подтверждён по СМС/);
  assert.doesNotMatch(lead.body,/Код сверки анкеты|phoneCode|Позвоните клиенту/);
  assert.match(lead.body,/Оставить себе · Татьяна/);
  assert.match(lead.body,/Когда мне позвонят/);
  assert.match(lead.body,/Рассмотреть до|Просрочено/);
  assert.match(lead.body,/Лесная сказка/);
  assert.doesNotMatch(lead.body,/ivan@example.ru|не меняет права доступа|012345|12345678/);
  await visit('/applications',403,lead,{...approve,token:local.token});
  await visit('/applications',422,lead,{...approve,subject:'u20'});
  await visit('/applications',422,lead,{...approve,manager:''});
  await visit('/applications',422,lead,{...approve,phoneCode:'012345'});
  await visit('/applications',422,lead,{...approve,confirmMatch:'true'});
  assert.equal(reviewed.length,0);
  const proceed=await visit('/applications',303,lead,approve);
  assert.equal(proceed.to,'/tasks');
  assert.equal(reviewed[0].manager,27);
  assert.equal(reviewed[0].confirmMatch,false);
  await visit('/applications',409,lead,approve);
  inbox[1].match={subject:'c42',name:'Елена',managerId:46,manager:'Александра',orders:31,ambiguous:true};
  assert.doesNotMatch((await visit('/applications',200,admin)).body,/value="approve"/);
  inbox[1].match.ambiguous=false;
  const acting=await visit('/applications',200,admin);
  assert.match(acting.body,/Лесная сказка/);
  assert.match(acting.body,/Заказов 31/);
  assert.match(acting.body,/type="hidden" name="manager" value="46"/);
  assert.match(acting.body,/<input(?=[^>]*name="confirmMatch")[^>]*required/i);
  assert.doesNotMatch(acting.body,/Иван Петров|select name="manager"/);
  const existing={...approve,id:inbox[1].id,manager:'46'};
  await visit('/applications',409,acting,existing);
  assert.equal((await visit('/applications',303,acting,{...existing,confirmMatch:'yes'})).to,'/tasks');
  assert.equal(reviewed.length,2);
  assert.equal(reviewed[1].manager,46);
  assert.equal(reviewed[1].confirmMatch,true);
});

test('Действующий заявитель сохраняет телефон и роль профиля и видит результат проверки в кабинете',async t=>{
  const {visit,login,begin,verify,submitted,inbox,account}=await start(t);
  for(const params of [{start:'account'},{catalog:'auto'}]){
    const {to}=await visit('/login',303,null,{phone:'applicant',password:'password',...params});
    assert.equal(to,'/application');
  }
  let s=await login('applicant','/application');
  assert.match(s.body,/name="name"/);
  assert.match(s.body,/<input(?=[^>]*type="tel")[^>]*readonly/i);
  assert.match(s.body,/type="hidden" name="kind" value="owner"/);
  assert.doesNotMatch(s.body,/name="kennel"|Черновик/);
  await visit('/applications',403,s);
  const logged={...fields,name:'Анна'};
  await visit('/application',422,s,{...logged,password:guest.password});
  await visit('/application',422,s,{...logged,phone:guest.phone});
  await visit('/application',422,s,{...logged,kind:'breeder'});
  const otp=await begin(s,logged);
  assert.match(otp.body,/••• 0027/);
  assert.match(otp.body,/Вернуться к анкете/);
  assert.equal(inbox.length,0);
  s=await verify(otp);
  assert.equal(submitted[0].data.phone,account.phone);
  assert.equal(submitted[0].user,'27');
  for(const path of ['/application','/account']){
    const {body}=await visit(path,200,s);
    assert.match(body,/Казань/);
    assert.doesNotMatch(body,/Черновик|не отправляется|Сбросить/);
  }
  account.name='Анна';
  const pending=await visit('/application',200,s);
  assert.match(pending.body,/Изменить анкету или оставить комментарий/);
  assert.match(pending.body,/Телефон подтверждён/);
  assert.doesNotMatch(pending.body,/Код сверки|Получить код|name="code"/);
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

test('Ранее поданную анкету можно подтвердить на номер профиля без повторного заполнения',async t=>{
  const {visit,login,begin,verify,submitted,inbox,account}=await start(t);
  const prior={...fields,id:randomUUID(),status:'pending',phone:account.phone,name:'Анна',verified_at:null};
  account.application=prior;
  inbox.push(prior);
  const s=await login('applicant','/application');
  const reviewer=await login('lead','/applications');
  assert.doesNotMatch(reviewer.body,/Анна|value="approve"/);
  assert.match(s.body,/<button(?=[^>]*name="action")(?=[^>]*value="sendSms")[^>]*>Получить код по СМС/);
  assert.doesNotMatch(s.body,/Изменить анкету|name="correction"|name="phone"|Код сверки/);
  await visit('/application',409,s,{...fields,correction:prior.id});
  await visit('/application',422,s,{action:'sendSms',phone:guest.phone});
  await visit('/application',422,s,{action:'sendSms'});
  await visit('/application',422,s,{action:'sendSms',...accepted,consentVersion:'old'});
  const pending=await verify(await begin(s,{action:'sendSms',...accepted}));
  assert.ok(prior.verified_at);
  assert.equal(submitted.length,0);
  assert.equal(inbox.length,1);
  const page=await visit('/application',200,pending);
  assert.match(page.body,/Изменить анкету/);
  assert.doesNotMatch(page.body,/value="sendSms"/);
  assert.match((await visit('/applications',200,reviewer)).body,/Анна/);
});

test('Политика и самостоятельные согласия открываются без входа, не затрагивают заявку и доступны из кабинета',async t=>{
  const {visit,login,submitted}=await start(t);
  const docs=require('../privacy.cts');
  assert.notEqual(docs.versions.kennel,docs.versions.club);
  const paths=['/privacy','/consent','/consent/kennel','/privacy/rights'];
  for(const path of paths){
    const s=await visit(path,200);
    assert.equal(s.cookies.size,0);
    assert.match(s.body,/ООО «КОТМАТРОС-ДИСТРИБЬЮЦИЯ»/);
    assert.match(s.body,/9705226010/);
    assert.doesNotMatch(s.body,/Амстердаме|До переноса в Россию|ll-location/);
    assert.match(s.body,/1247700414917/);
    assert.match(s.body,/vendor@kotmatros.ru/);
    assert.doesNotMatch(s.body,/<form|<script|name="token"|action="\/logout"/);
    for(const other of paths.filter(p=>p!==path))assert.ok(s.body.includes('href="'+other+'"'));
    assert.equal((s.body.match(/<h1>/g)||[]).length,1);
  }
  assert.match(docs.render('/privacy/rights'),/отзываю согласие/);
  assert.match(docs.render('/consent'),/СМС-центр/);
  assert.match(docs.render('/consent/kennel'),/владельцу конкретного питомника/);
  assert.match((await visit('/login',200)).body,/href="\/privacy"/);
  assert.match((await login('applicant','/account')).body,/href="\/privacy"/);
  const form=await visit('/application',200);
  assert.equal((form.body.match(/href="\/privacy"/g)||[]).length,1);
  assert.match(form.body,/href="\/consent" target="_blank" rel="noopener noreferrer"/);
  assert.ok(form.body.includes('name="consentVersion" value="'+accepted.consentVersion+'"'));
  assert.doesNotMatch(form.body,/<input(?=[^>]*name="consent")[^>]*checked/i);
  for(const consentVersion of ['old','',docs.versions.kennel]){
    const rejected=await visit('/application',422,form,{...guest,consentVersion});
    assert.match(rejected.body,/Условия обработки данных обновились/);
    assert.doesNotMatch(rejected.body,/<input(?=[^>]*name="consent")[^>]*checked/i);
  }
  assert.equal(submitted.length,0);
});
