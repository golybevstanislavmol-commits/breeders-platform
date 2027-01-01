'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {fixture}=require('./liveAccessFixture');
const review=require('../breedReview.mts');

test('Только новые названия пород попадают в очередь, без синонимов, контактов и прежних записей',()=>{
  const profiles=new Map();
  review.propose(profiles,'АКИТА ИНУ, Maine Coon, Старая порода, Новая порода, новая-порода','dog','Старая порода');
  review.propose(profiles,'НОВАЯ  ПОРОДА','cat');
  for(const value of ['www.example.ru','пример.рф','<script>','+79001234567','test@example.org','А'])
    review.propose(profiles,value);
  const [entry]=review.pending(profiles);
  assert.deepEqual(review.pending(profiles),[{id:entry.id,name:'Новая порода',pet:'dog',status:'pending'}]);
  assert.deepEqual(review.published(profiles),require('../applicationBreeds.cts'));
});

test('Модерация пород доступна только администратору, отклонение и повторное сохранение не меняют профиль',async t=>{
  const {visit,login,buyer,other,store,issue,change}=await fixture(t);
  const admin=await login('administrator'),client=await login(buyer.phone),owner=await issue(admin,'owner');
  const path=review.path,form={action:'save',name:'Морская волна',breed:'Речной спаниель, Бигль',
    kennelExtra1:'Тихий берег',kennelBreeds1:'Северная кошка'};
  const pending=()=>review.pending(store.profiles);
  const script=async(page,session,filename)=>{
    const {body}=await visit(page,200,session);
    const src=body.match(new RegExp('src="(/'+filename+'[.]js[?]v=[0-9]+)"'))?.[1];
    assert.ok(src,filename);
    return {src,code:(await visit(src,200)).body};
  };
  const applicant=await login('new.user');
  const assets=()=>Promise.all([script('/profile',client,'invitationClient'),script('/application',applicant,'applicationChoices')]);
  const preview=await change(await login('administrator'),'breeder', 'u15');
  await visit('/profile',303,preview,{action:'save',name:'Пример',breed:'Пробная порода'});
  await visit('/profile',422,client,{...form,name:''});
  assert.deepEqual(pending(),[]);
  await visit('/profile',303,client,form);
  await visit('/profile',303,owner,{action:'save',name:'Луна',breed:'северная  КОШКА'});
  await visit('/profile',303,await login(other.phone),{action:'save',name:'Заря',breed:'речной-спаниель'});
  const [first,second]=pending();
  assert.deepEqual(pending().map(row=>row.name),['Речной спаниель','Северная кошка']);
  const reviewPage=(await visit(path,200,admin)).body;
  assert.match(reviewPage,/Речной спаниель/);
  assert.doesNotMatch(reviewPage,/Морская волна|Тихий берег|79000000015/);
  const before=await assets();
  for(const {code} of before)assert.doesNotMatch(code,/Речной спаниель|Северная кошка/);
  const approve={action:'approve',id:first.id,pet:'dog'},reject={action:'reject',id:second.id};
  for(const session of [null,client,owner,applicant,preview,await login('team.lead'),await login('sales.rep')]){
    await visit(path,403,session);
    await visit(path,403,session,approve);
  }
  await visit(path,403,admin,{...approve,token:'wrong'});
  await visit(path,422,admin,{...approve,pet:'both'});
  await visit(path,422,admin,{...approve,name:'Подмена'});
  assert.equal(pending().length,2);
  await visit(path,303,admin,reject);
  await visit(path,409,admin,{...approve,id:second.id});
  await visit(path,303,admin,approve);
  await visit(path,409,admin,approve);
  const after=await assets();
  for(const [i,{src,code}] of after.entries()){
    assert.notEqual(src,before[i].src);
    assert.match(code,/Речной спаниель/);
    assert.doesNotMatch(code,/Северная кошка|Морская волна|Тихий берег|79000000015/);
    assert.ok(!code.includes(first.id)&&!code.includes(second.id));
  }
  const saved=(await visit('/profile',200,await login(buyer.phone))).body;
  assert.match(saved,/Речной спаниель, Бигль/);
  assert.match(saved,/Северная кошка/);
  await visit('/profile',303,client,form);
  await visit('/profile',303,owner,{action:'save',name:'Луна',breed:'Иная порода'});
  await visit('/profile',303,owner,{action:'save',name:'Луна',breed:'Северная кошка'});
  assert.deepEqual(pending().map(row=>row.name),['Иная порода']);
  const restored=require('../applicationChoices.cts').assets(store.profiles);
  for(const {body} of restored.values()){
    assert.match(body.toString(),/Речной спаниель/);
    assert.doesNotMatch(body.toString(),/Северная кошка|Иная порода/);
  }
});
