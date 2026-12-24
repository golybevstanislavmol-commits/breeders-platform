const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { startLocal } = require('../scripts/local-test');
const { ordersPage, orderPage } = require('../src/checkout');

const details = {
  method:'courier', delivery_price:0, date:'2026-12-25', address:'Тестовая, 1',
  payment:'qr', name:'Покупатель', phone:'+79000000043',
};
const items = [{ product_id:1, name:'Корм', price:200, qty:2 }];

test('Складской этап виден в списке и карточке покупателя отдельно от способа оплаты', () => {
  const view = o => [String(ordersPage({orders:[o]})), String(orderPage({o,products:[]}))];
  const base = {id:1,created_at:new Date(),items,details,total:400,points_used:0,status:'new'};
  const fresh=String(orderPage({o:base,products:[],isNew:true}));
  assert.match(fresh,/badge b-new">Новый/);
  assert.doesNotMatch(fresh,/чтобы подтвердить заказ/);
  for (const [stage, label] of Object.entries({
    warehouse:'Передан на склад', to_ship:'К отгрузке', prepared:'Подготовлен',
    partial:'Частично отгружен', shipped:'Отгружен',
  })) {
    const pages = view({...base,warehouse_status:stage});
    for (const page of pages) {
      assert.ok(page.includes('class="badge b-'+stage+'">'+label+'</span>'));
      assert.doesNotMatch(page,/b-new|b-delivered|>Оплачен</);
    }
    assert.match(pages[1],/QR при получении/);
  }
  for (const status of ['delivered','cancelled']) {
    for (const page of view({...base,status,warehouse_status:'shipped'})) {
      assert.ok(page.includes('class="badge b-'+status+'"'));
      assert.doesNotMatch(page,/b-shipped/);
    }
  }
});

test('В админке у отгруженного заказа можно подтвердить вручение отдельно от склада', t => {
  t.mock.method(require('../src/onec/exchangeAdmin'),'enabled',()=>true);
  const orders = require('../src/adminViews').orders;
  const render = (stage,uncertain=false) => String(orders({counts:{},token:'test',list:[{
    id:7,created_at:new Date(),items,details,total:400,points_used:0,delivery_status:'courier',
    status:'new',warehouse_status:stage,dispatch:true,warehouse_state:'locked',
    exchange:'synced',onec_auto:true,remote_shipment:{stage,uncertain},
  }]}));
  const shipped = render('shipped');
  assert.match(shipped,/name="stage" value="shipped"/);
  assert.match(shipped,/name="delivery_stage" value="courier"/);
  assert.match(shipped,/Доставка · Передан курьеру/);
  assert.match(shipped,/<option value="new">Отгружен<\/option>/);
  assert.match(shipped,/<option value="delivered">Доставлен<\/option>/);
  assert.doesNotMatch(shipped,/option value="confirmed"|option value="shipped"/);
  for (const page of [render('partial'),render('prepared'),render('shipped',true)]) {
    assert.doesNotMatch(page,/name="status"/);
  }
  assert.match(render('shipped',true),/Сверить отгрузку с 1С/);
});

test('Кабинет, админка, фильтры, рейсы и выгрузка показывают один этап. Старую форму нельзя применить', async t => {
  const {base, db, adminPhone, password, close} = await startLocal();
  t.after(close);
  const one = async (q,args) => (await db.query(q,args)).rows[0];
  const buyer = await one(`INSERT INTO users(name,phone,password_hash,referral_code)
    SELECT 'Тест',$1,password_hash,$2 FROM users WHERE is_admin LIMIT 1 RETURNING id,phone`,
    [details.phone, randomUUID()]);
  const {id} = await one(`INSERT INTO orders(user_id,items,total,address,details,onec_auto)
    VALUES ($1,$2,400,$3,$4,true) RETURNING id`,[buyer.id,JSON.stringify(items),details.address,details]);
  async function login(phone) {
    const session = await fetch(base+'/login',{method:'POST',redirect:'manual',headers:{origin:base},
      body:new URLSearchParams({phone,password})});
    assert.equal(session.status,302);
    const cookie = session.headers.get('set-cookie').split(';')[0];
    return async (path, body, expected=200) => {
      const res = await fetch(base+path,{method:body?'POST':'GET',redirect:'manual',headers:{cookie,origin:base},
        body:body && new URLSearchParams(body)});
      assert.equal(res.status,expected,path);
      return res.text();
    };
  }
  const admin = await login(adminPhone), customer = await login(buyer.phone);
  const initial = await admin('/admin/orders?status=new');
  const token = initial.match(/name="token" value="([^"]+)"/)[1];
  assert.match(initial,/class="badge b-new"/);
  await db.query("UPDATE orders SET warehouse_status='partial' WHERE id=$1",[id]);
  await db.query("INSERT INTO ut_orders(order_id,state,job) VALUES($1,'synced',$2)",
    [id,{dispatch:true, number:'00УТ-000001',warehouse:'locked', shipment:{stage:'partial',orders:[{number:'УТ-000002'}]}}]);
  for (const path of ['/app','/app/orders','/app/orders/'+id+'?new=1']) {
    const page = await customer(path);
    assert.match(page,/class="badge b-partial">Частично отгружен/);
    assert.doesNotMatch(page,/УТ-00000|чтобы подтвердить заказ/);
  }
  const filtered = await admin('/admin/orders?status=partial');
  assert.match(filtered,/class="badge b-partial">Частично отгружен/);
  assert.doesNotMatch(filtered,/option value="(?:partial|shipped|delivered)"/);
  assert.doesNotMatch(await admin('/admin/orders?status=new'),/class="badge b-new"/);
  assert.match(await admin('/admin/users/'+buyer.id),/class="badge b-partial">Частично отгружен/);
  assert.match(await admin('/admin/delivery/runs?day='+details.date),/Частично отгружен/);
  assert.match(await admin('/admin/export/orders.csv'),/;partial;/);
  const stale = await admin('/admin/orders/'+id,{token,from:'new',status:'confirmed'},409);
  assert.match(stale,/Статус изменился/);
  await admin('/admin/orders/'+id,{token,from:'new',stage:'partial',status:'prepared'},400);
  assert.deepEqual(await one('SELECT status,warehouse_status FROM orders WHERE id=$1',[id]),
    {status:'new',warehouse_status:'partial'});
});
