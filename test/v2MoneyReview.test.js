'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {startLocal}=require('../scripts/local-test');
const ut=require('../src/services/v2/ut');
const pay=require('../src/services/v2/pay');

const uuid='01a23bac-aa12-4f69-b0a0-112233445566';
const doc={ref:'UT-1',number:'00УТ-001234',bill:'B-1',code:'CODE'};
const card={ref:'P-1',orderRef:doc.ref,posted:true,method:'card',bankId:uuid,paid:910000};
test('UT-07 PAY-03 · регистр UUID не удваивает оплату и не скрывает расхождение суммы',()=>{
  const upper=uuid.toUpperCase();
  const bank=[{bankId:uuid,amount:910000}];
  assert.deepEqual(pay.combine([{bankId:upper,paid:910000}],bank),{manual:false,paid:910000});
  assert.equal(pay.combine([{bankId:upper,paid:900000}],bank).manual,true);
  const duplicate=ut.money(doc,[card,{...card,ref:'P-2',bankId:upper}]);
  assert.equal(duplicate.manual,true);
  assert.equal(duplicate.paid,card.paid);
  const mixed=ut.money(doc,[card,{...card,ref:'P-3',method:'cash'}]);
  assert.equal(mixed.manual,true);
  assert.equal(mixed.paid,card.paid);
  assert.equal(ut.money(doc,[{...card,bankId:'   '}]).manual,true);
});

test('UT-03 UT-06 UT-07 · значение posted из некорректного ответа не подтверждает документ, расходник и деньги',()=>{
  const o={id:1,edit_revision:1,total:9100,details:{warehouse:'M',feeCents:0},
    items:[{id:18,sku:'TEST',qty:2,cash:910000}]};
  const request=ut.payload(o,{company:'sandbox'});
  const order={...request,ref:doc.ref,number:doc.number,posted:true};
  const invoice={company:'sandbox',revision:1,total:910000,ref:'B-1',orderRef:doc.ref,posted:true};
  assert.ok(ut.recover(request,[order],[invoice]).ok);
  for(const posted of ['false','true',1,{}]){
    assert.equal(ut.recover(request,[{...order,posted}],[invoice]).ok,false);
    assert.equal(ut.recover(request,[order],[{...invoice,posted}]).ok,false);
    assert.equal(ut.stock(o,[{id:18,series:'Z',qty:2,stage:'shipped',revision:1,warehouse:'M',posted}]).shipped,false);
    const m=ut.money(doc,[{...card,posted}]);
    assert.equal(m.paid,0);
    assert.equal(m.manual,true);
  }
  assert.equal(ut.money(doc,[{...card,posted:false}]).manual,false);
});

test('UT-07 PAY-03 · операция зарегистрирована за другим заказом, начисление и повторная ссылка запрещены',async t=>{
  const {db,close}=await startLocal({iam:true,onBlocked(){assert.fail('Внешняя сеть');}});
  t.after(close);
  const one=async(sql,...args)=>(await db.query(sql,args)).rows[0];
  const {id:user}=await one("INSERT INTO users(phone,name,password_hash,referral_code) VALUES('+79006665577','Тест','!','REVIEW-1') RETURNING id");
  async function create(){
    const {id}=await one(`INSERT INTO orders(user_id,items,address,total,details,edit_revision,status)
      VALUES ($1,$2,'Тест',9100,$3,1,'confirmed') RETURNING id`,user,
      JSON.stringify([{id:18,sku:'TEST',qty:2,cash:910000}]),
      {version:2,warehouse:'M',feeCents:0,payment:'online',kind:'owner',method:'delivery'});
    await one(`INSERT INTO ord_approval(order_id,revision,actor,name,agreed,snapshot)
      SELECT $1,1,$2,'Тест',true,to_jsonb(o) FROM orders o WHERE o.id=$1`,id,user);
    const accepted=await ut.processJob(db,id,ut.simulation);
    assert.equal(accepted.ok,true);
    await one(`UPDATE ut_sandbox SET packages=$2 WHERE order_id=$1`,id,
      JSON.stringify([{id:18,series:'Z',qty:2,warehouse:'M',revision:1,stage:'shipped',posted:true}]));
    return id;
  }
  await db.query('BEGIN');
  try{
    const first=await create(),second=await create();
    await ut.processJob(db,first,ut.simulation);
    assert.equal((await pay.sync(db,first)).canPay,true);
    const {bank_id}=await one("UPDATE pay_sandbox SET status='paid' RETURNING bank_id");
    const orderRef='TEST-UT-'+second;
    await one('UPDATE ut_sandbox SET payments=$2 WHERE order_id=$1',second,
      JSON.stringify([{...card,orderRef,bankId:bank_id.toUpperCase()}]));
    const result=await ut.processJob(db,second,ut.simulation);
    assert.equal(result.issue,'settlement');
    const state=await pay.sync(db,second);
    assert.deepEqual([state.paid,state.canPay,state.state],[0,false,'review']);
    assert.equal((await db.query("SELECT FROM v2_events WHERE kind='settled' AND order_id=$1",[second])).rowCount,0);
    assert.equal((await pay.sync(db,first)).paid,910000);
  }finally{await db.query('ROLLBACK');}
});
