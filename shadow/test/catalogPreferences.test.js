'use strict';
const {issuedPassword}=require('../probeFields.cts');

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const {openStore}=require('../store.cts');
const {web}=require('../http.cts');
const search=require('../catalogSearch.cts');
const {restore,path}=require('../catalogPreferences.cts');
const {build}=require('../catalog.cts');

function snapshot(){
  const rows=['Индейка','Курица'].map((value,i)=>({id:i+1,sku:'KL'+i,brand:'KLATZ!',name:'Корм',pack:'75 г',pet:'cat',category:'wet',
    features:[['Вкус',value],['Класс','Премиум'],['Порода',i?'Персидская':'Британская'],['Примечание','Строка <в скобках>'],
      ['Оптовая цена','555 ₽']],cents:2300,linked:true,onec_ref:randomUUID(),onec_pack:randomUUID(),onec_units:1}));
  return build({source:'test',readOnly:true,expected:rows.length,rows},'test',Date.now());
}
const read=(body,name)=>body.match(new RegExp('name="'+name+'" value="([^"]+)"'))?.[1];
test('Проверка фильтров на копии каталога не меняет настройки посетителей',()=>{
  const data=snapshot();
  const initial=search.settings(data);
  const flags=require('../roleChecks.cts').filterChecks(data);
  assert.ok(flags.extra>0);
  for(const key of ['editor','configured','detail','owner','breeder'])assert.equal(flags[key],true,key);
  assert.deepEqual(search.settings(data),initial);
});
test('Настройки меняет только сам администратор. Фильтр, выделение и порядок сохраняются при обновлении каталога',async t=>{
  const store=openStore(':memory:',randomBytes(32).toString('base64url'));
  let data=snapshot();
  const server=web({store,status:()=>({}),catalog:()=>data,access:{
    login:async(user,pw)=>user==='admin'&&pw==='local'?{id:'admin',epoch:'1'}:null,current:async()=>true}});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(()=>{server.close();server.closeAllConnections();store.close()});
  const origin='http://127.0.0.1:'+server.address().port;
  async function go(uri,status,cookie='',b,headers={}){
    const r=await fetch(origin+uri,{redirect:'manual',headers:{origin,cookie,...headers},...(b&&{method:'POST',body:new URLSearchParams(b)})});
    assert.equal(r.status,status,uri);
    const body=await r.text();
    return {body,cookie:r.headers.get('set-cookie')?.split(';')[0],location:r.headers.get('location'),token:read(body,'token'),revision:read(body,'revision')};
  }
  const login=await go(path,200);
  assert.match(login.body,/Вход администратора/);
  assert.equal(read(login.body,'resume'),path);
  assert.doesNotMatch(login.body,/Персидская/);
  const {cookie,location}=await go('/login',303,'',{phone:'admin',password:'local',role:'admin',resume:path});
  assert.equal(location,path);
  assert.match((await go('/account',200,cookie)).body,/href="\/admin\/catalog-filters"/);
  const {token,revision,body}=await go(path,200,cookie);
  assert.ok(token&&revision);
  assert.match(body,/Порода/);
  assert.match(body,/&lt;в скобках&gt;/);
  assert.doesNotMatch(body,/Оптовая цена|555 ₽/);
  const key=search.featureKey('Порода');
  const rows=search.settings(data).map(({key,enabled,detail,highlight})=>({key,enabled,detail,highlight}));
  const [breed]=rows.splice(rows.findIndex(r=>r.key===key),1);
  rows.unshift({...breed,highlight:true,enabled:true});
  rows.find(r=>r.key==='taste').detail=false;
  rows.find(r=>r.key==='brand').enabled=false;
  const save={token,action:'save',revision,rows:JSON.stringify(rows)};
  await go(path,403,cookie,{...save,token:'other'});
  await go(path,403,cookie,save,{origin:'https://invalid.example'});
  await go(path,422,cookie,{...save,rows:JSON.stringify(rows.slice(1))});
  await go(path,422,cookie,{...save,rows:JSON.stringify([rows[1],...rows.slice(1)])});
  await go(path,422,cookie,{...save,rows:JSON.stringify([{...rows[0],detail:1},...rows.slice(1)])});
  await go(path,400,cookie,{...save,role:'admin'});
  for(const role of ['manager','lead','owner','breeder','applicant']){
    const issue=await go('/roles',200,cookie,{role,token,action:'issue',version:'none'});
    const password=issuedPassword(issue.body);
    const user=await go('/login',303,'',{phone:'shadow.'+role,password,role});
    await go(path,403,user.cookie);
    const userToken=(await go('/account',200,user.cookie)).token;
    await go(path,403,user.cookie,{...save,token:userToken});
  }
  const saved=await go(path,303,cookie,save);
  assert.equal(saved.location,path);
  const after=await go(path,200,cookie);
  assert.match(after.body,/Настройки каталога сохранены/);
  assert.notEqual(after.revision,revision);
  await go(path,409,cookie,{...save,action:'reset'});
  data=snapshot();
  restore(data,store.profiles);
  const list=(await go('/catalog',200,cookie)).body;
  assert.ok(list.includes('data-key="'+key+'" data-highlight'));
  assert.ok(list.indexOf('data-key="'+key+'"')<list.indexOf('data-key="category"'));
  assert.doesNotMatch(list,/data-key="brand"/);
  const detail=(await go('/catalog?id=1',200,cookie)).body;
  assert.ok(detail.includes('<dt class="dc-highlight">Порода</dt>'));
  assert.ok(detail.indexOf('Порода</dt>')<detail.indexOf('Класс</dt>'));
  assert.doesNotMatch(detail,/Вкус<\/dt>|Оптовая цена/);
  const option=search.search(data,'owner',{}).groups[0].values.find(v=>v.label==='Персидская');
  const url='/catalog?'+new URLSearchParams({[key]:option.value});
  const filtered=(await go(url,200,cookie)).body;
  assert.match(filtered,/data-product="2"/);
  assert.doesNotMatch(filtered,/data-product="1"/);
  const counter=(await go(url,200,cookie,null,{'x-ll-catalog':'filters'})).body;
  assert.match(counter,/data-total="1"/);
  assert.match(counter,/Показать 1 товар</);
  assert.doesNotMatch(counter,/data-product=/);
  await go(path,303,cookie,{token,revision:after.revision,action:'reset'});
  assert.ok(!search.settings(data).find(r=>r.key===key).enabled);
  assert.match((await go('/catalog?id=1',200,cookie)).body,/Вкус<\/dt>/);
  data.stale=true;
  await go(path,503,cookie,save);
});

test('Возврат после изменения количества восстанавливает множественный фильтр и не принимает посторонние параметры',()=>{
  const {catalogReturn}=require('../catalogView.mts');
  const key=search.featureKey('Материал');
  const params='kind=owner&'+key+'=a000000000000000&'+key+'=b000000000000000&pet=cat&pet=dog';
  assert.equal(catalogReturn(params,'owner'),'/catalog?'+params);
  assert.equal(catalogReturn(params+'&'+key+'=other','owner'),null);
  assert.equal(catalogReturn(params+'&token=other','owner'),null);
  assert.equal(catalogReturn(params+'&kind=owner','owner'),null);
});
