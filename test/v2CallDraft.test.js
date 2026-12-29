'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const bcrypt=require('bcryptjs');
const {startLocal}=require('../scripts/local-test');
const basePath='/manager/v2-orders/create',draft=basePath+'?mode=draft',saved=basePath+'?mode=saved';
const hidden=(html,name)=>html.match(new RegExp('name="'+name+'" value="([^"]+)"'))?.[1];
test('S04 · заявка до одобрения и оформление с проверкой номера и полномочий',async t=>{
  const {base,db,password,close}=await startLocal({iam:true,onBlocked(){assert.fail('external request');}});
  t.after(close);
  const one=async(q,...args)=>(await db.query(q,args)).rows[0];
  const hash=await bcrypt.hash(password,4);
  const phone='+79000051001';
  async function user(phone,role='breeder'){
    return (await one(`INSERT INTO users(role,phone,name,password_hash,referral_code,city)
      VALUES($1,$2,'Пользователь',$3,$4,'Москва') RETURNING id`,role,phone,hash,'draft'+phone)).id;
  }
  async function login(phone){
    const id=await user(phone,'manager');
    let cookie='';
    const visit=async(path,b,status=b?303:200)=>{
      const r=await fetch(base+path,{redirect:'manual',headers:{origin:base,cookie},...(b&&{method:'POST',body:new URLSearchParams(b)})});
      if(r.headers.get('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0];
      const html=await r.text();
      assert.equal(r.status,status,path+' '+html.slice(-440));
      return {html,to:r.headers.get('location')};
    };
    await visit('/login',{phone,password},302);
    return {id,visit};
  }
  const manager=await login('+79000051002'),other=await login('+79000051003');
  const visit=manager.visit;
  const {id}=await one("INSERT INTO products(brand,name,pack,price,sku) VALUES('Тест','Корм для звонка','2 кг',7981,'DRAFT-1') RETURNING id");
  const {id:second}=await one("INSERT INTO products(brand,name,pack,price,sku) VALUES('Тест','Второй корм','1 кг',200,'DRAFT-2') RETURNING id");
  await one("INSERT INTO iam_owner_prices(product_id,price) VALUES($1,1357),($2,400)",id,second);
  await t.test('Общий вход, сохранённые ссылки и поиск без раскрытия цен',async()=>{
    const list=(await visit('/manager/v2-orders')).html;
    assert.match(list,/href="\/manager\/v2-orders\/create">Создать заказ/);
    assert.doesNotMatch(list,/v2-drafts/);
    assert.equal((await visit('/manager/v2-drafts',null,303)).to,draft);
    assert.equal((await visit('/manager/v2-drafts?page=2&phone=1234',null,303)).to,saved+'&page=2');
    const entry=(await visit(basePath)).html;
    assert.match(entry,/Выберите клиента/);
    assert.ok(entry.includes(draft)&&entry.includes(saved));
  });
  const {html}=await visit(draft);
  assert.match(html,/id="df-picker-open"/);
  assert.match(html,/data-sku="DRAFT-1"/);
  assert.doesNotMatch(html,/Первый заказ по телефону|name="addPrice"|name="manual_/);
  const token=hidden(html,'token');
  const key=p=>html.match(new RegExp('<option value="('+p+'[.][0-9a-f]+)"'))?.[1];
  const form={token,phone:'8 900 005-10-01',kind:'owner',product:key(id),qty:2};
  const open={phone,draft:token};
  const lines=Object.entries(form).concat([['product',key(second)],['qty',1]]);
  await t.test('Можно сохранить несколько позиций без учётной записи, цен и дублей',async()=>{
    assert.doesNotMatch(html.replace(/value="[^"]*"/g,''),/7981|1357|7\s981|1\s357|₽|data-price=/);
    await visit(basePath,{...form,qty:0},422);
    await visit(basePath,{...form,product:'1.invalid'},409);
    assert.equal((await visit(basePath,lines)).to,saved);
    await visit(basePath,lines);
    const r=await one('SELECT * FROM ord_call_drafts WHERE actor=$1',manager.id);
    assert.deepEqual(r.items.map(i=>i.qty),[2,1]);
    assert.equal(r.order_id,null);
    assert.equal(r.ending,'1001');
    assert.ok(!JSON.stringify(r).includes(phone));
    assert.equal(await one('SELECT FROM users WHERE phone=$1',phone),undefined);
    const page=(await visit(saved)).html;
    assert.doesNotMatch((await other.visit(saved)).html,/Корм для звонка/);
    assert.match(page,/Корм для звонка · 2 кг · DRAFT-1 × 2/);
    assert.doesNotMatch(page,/79000051001|₽/);
    await visit(basePath+'/open',open,409);
    await other.visit(basePath+'/open',open,403);
  });
  await t.test('Освобождение и повторная выдача номера не переносят заявку другому человеку',async()=>{
    const reused='+79000051008';
    async function fresh(){
      const token=hidden((await visit(draft)).html,'token');
      await visit(basePath,{...form,token,phone:reused});
      return {draft:token,phone:reused};
    }
    async function register(){
      const id=await user(reused);
      await one("INSERT INTO iam_memberships(user_id,kind,status,basis) VALUES($1,'owner','approved','application')",id);
      await one("INSERT INTO verified_phones(uid,phone,main) VALUES($1,$2,true)",id,reused);
      return id;
    }
    async function retire(id){
      await one('INSERT INTO iam_retired_phones(phone) VALUES($1) ON CONFLICT DO NOTHING',reused);
      await one('DELETE FROM verified_phones WHERE uid=$1',id);
      await one("UPDATE users SET phone='retired:'||id,referral_code='former:'||id WHERE id=$1",id);
    }
    const before=await fresh();
    const first=await register();
    const bound=await fresh();
    const oldPath=(await visit(basePath+'/open',before)).to;
    const preview=await visit(oldPath);
    await visit(basePath+'/open',bound);
    await retire(first);
    const second=await register();
    await visit(basePath+'/open',before,409);
    await visit(basePath+'/open',bound,409);
    const path='/manager/v2-orders/create/'+second+'?kind=owner&draft='+before.draft;
    await visit(path,null,409);
    await visit(path,{...before,action:'submit',attempt:hidden(preview.html,'attempt')},409);
    const latest=await fresh();
    const current=(await visit(basePath+'/open',latest)).to;
    await visit(current);
    await db.query('BEGIN');
    try{
      await db.query('SELECT pg_advisory_xact_lock(915337)');
      await visit(basePath+'/open',latest,409);
      await visit(current,null,409);
    }finally{
      await db.query('ROLLBACK');
    }
    await visit(current);
    // A second release keeps the original retired_at, so time alone is insufficient.
    await retire(second);
    await register();
    await visit(basePath+'/open',latest,409);
    assert.equal(await one('SELECT FROM orders WHERE user_id=ANY($1::int[])',[first,second]),undefined);
  });
  const guest=await user(phone.slice(1));
  await one("UPDATE users SET desk_guest=true,password_hash='!' WHERE id=$1",guest);
  await visit(basePath+'/open',open,409);
  const buyer=await user(phone);
  await one("INSERT INTO iam_memberships(user_id,kind,status,basis) VALUES($1,'owner','pending','application')",buyer);
  await t.test('Гость, дубликат и неодобренный или неподтверждённый профиль не подходят',async()=>{
    await visit(basePath+'/open',open,409);
    await one("UPDATE iam_memberships SET status='approved' WHERE user_id=$1",buyer);
    await visit(basePath+'/open',open,409);
    await one("INSERT INTO verified_phones(uid,phone,main) VALUES($1,$2,true)",buyer,phone);
    await visit(basePath+'/open',open,409);
    await one("UPDATE users SET phone='79000051004' WHERE id=$1",guest);
    await visit(basePath+'/open',{...open,phone:'+79000051004'},409);
    assert.equal(await one('SELECT FROM orders WHERE user_id=$1',buyer),undefined);
    assert.equal((await one('SELECT manager FROM crm_clients WHERE uid=$1',buyer)).manager,null);
  });
  const path=(await visit(basePath+'/open',open)).to;
  assert.equal(path,'/manager/v2-orders/create/'+buyer+'?kind=owner&draft='+token);
  const preview=await visit(path);
  const data={draft:token,attempt:hidden(preview.html,'attempt'),method:'pickup',point:'TEST-MSK',payment:'online',
    ['qty_'+id]:2,['qty_'+second]:1,action:'recalc'};
  assert.equal(hidden(preview.html,'draft'),token);
  assert.match(preview.html,/3\s114/);
  await t.test('Чужая заявка, удалённый токен, замена фасовки и потеря одобрения блокируют заказ',async()=>{
    await other.visit(path,null,403);
    const {draft,...forged}=data;
    await visit(path.split('&')[0],forged,403);
    await one("UPDATE products SET pack='3 кг' WHERE id=$1",id);
    await visit(path,data,409);
    await one("UPDATE products SET pack='2 кг' WHERE id=$1",id);
    await one("UPDATE iam_memberships SET status='pending' WHERE user_id=$1",buyer);
    await visit(path,data,403);
    await one("UPDATE iam_memberships SET status='approved' WHERE user_id=$1",buyer);
    await one("DELETE FROM verified_phones WHERE uid=$1",buyer);
    await visit(path,data,409);
    await one("INSERT INTO verified_phones(uid,phone,main) VALUES($1,$2,true)",buyer,phone);
  });
  await t.test('После пересчёта по свежей цене две формы создают один заказ',async()=>{
    const calc=await visit(path,data,200);
    await one('UPDATE iam_owner_prices SET price=1500 WHERE product_id=$1',id);
    const submit={...data,attempt:hidden(calc.html,'attempt'),action:'submit'};
    const changed=await visit(path,submit,409);
    assert.match(changed.html,/Итог изменился/);
    const again=await visit(path,data,200);
    await visit(path,{...submit,attempt:hidden(changed.html,'attempt')});
    await visit(path,{...submit,attempt:hidden(again.html,'attempt')},409);
    const {rows}=await db.query('SELECT * FROM orders WHERE user_id=$1',[buyer]);
    assert.equal(rows.length,1);
    assert.equal(Number(rows[0].total),3400);
    assert.equal(rows[0].created_by,manager.id);
    assert.equal((await one('SELECT order_id FROM ord_call_drafts WHERE token=$1',token)).order_id,rows[0].id);
    assert.equal(await one('SELECT FROM iam_cart_items WHERE user_id=$1',buyer),undefined);
  });
});
