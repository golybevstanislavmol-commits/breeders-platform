'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {parse,field,error}=require('../notificationEmail.mts');
const {application,reviewApplication}=require('../cabinets.cts');

test('Email необязателен, адрес нормализуется без усечения и подмены получателя',()=>{
  for(const v of [undefined,'','   '])assert.equal(parse(v),'');
  assert.equal(parse(' L.Kot+Club@Mail.Example.RU  '),'l.kot+club@mail.example.ru');
  assert.equal(parse('mail@пример.рф'),'mail@xn--e1afmkfd.xn--p1ai');
  const max='a'.repeat(64)+'@'+'b'.repeat(63)+'.'+'c'.repeat(63)+'.example';
  assert.equal(max.length,200);
  assert.equal(parse(max),max);
  for(const v of [null,123,false,{},['a@b.ru'],'a@localhost','a @b.ru','a@@b.ru','.x@b.ru','x.@b.ru',
    'x..y@b.ru','x@b..ru','x@-mail.ru','x@mail-.ru','x@mail.ru.','x@b.ru,y@b.ru','Имя <x@b.ru>',
    'x@b.ru\r\n','x@b.ru\nBcc:y@b.ru','x\u0000@b.ru','x\u200b@b.ru','x@b.ru/path','x@site.ru:80',
    'a'.repeat(65)+'@b.ru','x@'+'a'.repeat(64)+'.ru',max+'a'])assert.equal(parse(v),null);
});

test('Поле для уведомлений экранирует ввод, адрес необязателен и нет обещания отправки',()=>{
  const text=field('"><script>alert(1)</script>').content;
  assert.match(text,/Email для уведомлений/);
  assert.match(text,/<input(?=[^>]*name="email")[^>]*type="email"/);
  assert.match(text,/autocomplete="email"/i);
  assert.match(text,/<small>Необязательно<\/small>/);
  assert.doesNotMatch(text,/стенд|отправка писем|будут доступны|после подтверждения/i);
  assert.doesNotMatch(text,/<script|\brequired\b|checkbox|\bchecked\b/);
  assert.equal((text.match(/<input/g)||[]).length,1);
});

const data={action:'submit',kind:'owner',pet:'dog',city:'Казань',breeds:'Бигль'};
const applicant=()=>({role:'applicant',token:'token'});
const send=(code,body)=>({code,body});
const redirect=to=>({code:303,to});
function fixture(){
  let row;
  const applicationBox={get:()=>row,set:value=>{row=value}};
  return {applicationBox,
    form:(session,b,notification)=>application({session,applicationBox,post:!!b,b,notification,send,redirect}),
    review:role=>reviewApplication({session:{role,token:'staff'},applicationBox,send,redirect})};
}

test('Анкета сохраняет email отдельно от общей заявки только после успешной подачи',()=>{
  const {form,review,applicationBox}=fixture(),session=applicant(),writes=[];
  const notification={get:()=>writes.at(-1)??'old@example.ru',set:value=>writes.push(value)};
  const go=b=>form(session,b,notification);
  assert.match(go().body,/value="old@example.ru"/);
  const bad=go({...data,email:'oops'});
  assert.equal(bad.code,422);
  assert.ok(bad.body.includes(error));
  assert.match(bad.body,/value="oops"/);
  assert.equal(go({...data,email:'new@example.ru',city:''}).code,422);
  assert.equal(go({...data,email:'new@example.ru',email_verified_at:'now'}).code,422);
  assert.equal(applicationBox.get(),undefined);
  assert.deepEqual(writes,[]);
  assert.equal(go({...data,email:' New@Example.Ru '}).code,303);
  assert.equal(go({...data,email:'replace@example.ru'}).code,303);
  assert.deepEqual(writes,['new@example.ru']);
  assert.equal(session.notificationEmail,undefined);
  assert.doesNotMatch(JSON.stringify(applicationBox.get()),/email|@|consent|verified/i);
  for(const role of ['admin','manager','lead'])assert.doesNotMatch(review(role).body,/@example|email/i);
  assert.equal(go({action:'reset'}).code,303);
  assert.match(go().body,/value="new@example.ru"/);
  assert.doesNotMatch(form(applicant()).body,/new@example\.ru/);
  assert.equal(go({...data,email:''}).code,303);
  assert.deepEqual(writes,['new@example.ru','']);
  go({action:'reset'});
  assert.equal(go(data).code,303);
  assert.deepEqual(writes,['new@example.ru','']);
});

test('Без адаптера email остаётся в личном сеансе даже при общей очереди заявок',()=>{
  const {form,applicationBox}=fixture(),first=applicant(),second=applicant();
  assert.equal(form(first,{...data,email:'Local@Example.ru'}).code,303);
  assert.equal(first.notificationEmail,'local@example.ru');
  assert.equal(applicationBox.get().email,undefined);
  assert.doesNotMatch(form(second).body,/local@example\.ru/);
  form(first,{action:'reset'});
  assert.match(form(first).body,/value="local@example.ru"/);
  assert.doesNotMatch(form(second).body,/local@example\.ru/);
});
