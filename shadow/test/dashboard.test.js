'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {show}=require('../dashboard');
const {application}=require('../cabinets');
function fixture(role) {
  const profile={role,token:'csrf',personal:{entries:[],favorites:[]}};
  const snapshot={products:[{id:3,sku:'sample',name:'Корм & коты',pack:'4 кг',linked:true,owner:100,breeder:100},
    {id:4,sku:'manual',name:'Без цены',linked:true,owner:0,breeder:0}]};
  const ctx={profile,snapshot,applicationBox:{get:()=>null},send:(code,body)=>({code,body}),redirect:to=>({to})};
  return {profile,go:(path,b)=>show({...ctx,path,post:!!b,b}),
    form:()=>application({...ctx,session:profile,post:false}).body};
}
test('Выбор в клубе только заполняет анкету и не меняет роль',()=>{
  const {profile,go,form}=fixture('applicant');
  assert.match(go('/club').body,/Я заводчик/);
  assert.equal(go('/club',{kind:'admin'}).code,422);
  assert.equal(go('/club',{kind:'breeder'}).to,'/application');
  assert.match(form(),/value="breeder" type="radio" required checked/);
  assert.equal(go('/club',{kind:'owner'}).to,'/application');
  assert.match(form(),/value="owner" type="radio" required checked/);
  assert.equal(profile.role,'applicant');
  assert.equal(go('/profile').code,403);
});
test('У владельца свой питомец, проверенные даты и избранные товары только с ценой',()=>{
  const {profile,go}=fixture('owner');
  const post=b=>go('/profile',b);
  assert.equal(post({action:'save',name:'<img>'}).code,422);
  assert.equal(post({action:'save',name:'Феликс',breed:'Мейн-кун',city:'Москва',street:'Мира, 1',role:'manager'}).to,'/account');
  assert.equal(profile.role,'owner');
  assert.match(go('/account').body,/Феликс/);
  assert.doesNotMatch(go('/account').body,/Приглашённые семьи|Создать заказ/);
  assert.equal(post({action:'favorite',id:'4'}).code,422);
  assert.equal(post({action:'favorite',id:'3'}).to,'/profile#favorites');
  assert.match(go('/profile').body,/Корм &amp; коты/);
  assert.deepEqual(profile.favorites,[3]);
  post({action:'favorite',id:'3'});
  assert.deepEqual(profile.favorites,[]);
  assert.equal(post({action:'add',title:'Вакцинация',day:'2026-02-30'}).code,422);
  post({action:'add',title:'Вакцинация',day:'2027-03-03'});
  post({action:'add',title:'Осмотр',day:'2027-02-03'});
  const id=profile.personal.entries[0].id;
  assert.match(go('/account').body,/03.02.2027 · Осмотр/);
  assert.equal(post({action:'toggle',id}).to,'/profile#records');
  assert.match(go('/account').body,/03.03.2027 · Вакцинация/);
  post({action:'remove',id});
  assert.equal(post({action:'toggle',id}).code,422);
});
test('Заводчик сохраняет только черновик, действия календаря недоступны',()=>{
  const {go,profile}=fixture('breeder');
  assert.equal(go('/profile',{action:'add',title:'Сима'}).to,'/profile#records');
  const id=profile.personal.entries[0].id;
  assert.match(go('/profile').body,/Сима/);
  assert.match(go('/account').body,/Черновики приглашений · 1/);
  assert.doesNotMatch(go('/account').body,/Календарь ухода/);
  assert.equal(go('/profile',{action:'toggle',id}).code,422);
  assert.equal(go('/profile',{action:'remove',id}).to,'/profile#records');
  assert.equal(profile.personal.entries.length,0);
});
