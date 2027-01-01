'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const replay = require('../replay/contacts.cts');

function sample(){
  const line = {id:1, qty:3, cash:3111, lineId:'one'};
  const order = {items:[line], status:'confirmed', details:{method:'pickup', feeCents:0}};
  const ctx = {order, total:3111, goods:3111, fee:0, revision:1, history:[]};
  const row = {order:{...order, items:[{...line,price:10.37}], details:{...order.details}},
    events:[], related:{}};
  return {row, ctx};
}

test('Сценарии цен и сообщений работают без 1С. Проба не создаёт факты', async () => {
  const {row,ctx} = sample();
  const copy = structuredClone({row,ctx});
  const report = await replay(row,ctx);
  assert.deepEqual(Object.keys(report), ['SKU-01','SKU-02','MSG-01','MSG-02','MSG-03','MSG-04','MSG-05','MSG-06']);
  for (const r of Object.values(report)) {
    assert.ok(r.checks > 0);
    assert.equal(r.observed,false);
    assert.equal(r.conflict,false);
  }
  assert.deepEqual({row,ctx},copy);
});

test('SKU · рубли, копейки и количество в серии сверяются только по сохранённым данным', async () => {
  const {row,ctx} = sample();
  Object.assign(row.order.details,{version:2,kind:'owner'});
  const item = row.order.items[0];
  Object.assign(item,{unit:1037,gross:3111,seriesChoice:[{id:'a',packs:1},{id:'b',packs:2}]});
  const first = await replay(row,ctx);
  for (const id of ['SKU-01','SKU-02']) {
    assert.equal(first[id].observed,true);
    assert.equal(first[id].conflict,false);
  }
  item.price = 10.38;
  item.seriesChoice[1].packs = 1;
  const second = await replay(row,ctx);
  assert.equal(second['SKU-01'].conflict,true);
  assert.equal(second['SKU-02'].conflict,true);
  item.price = 10.37;
  item.seriesChoice[1] = {id:'A',packs:2};
  assert.equal((await replay(row,ctx))['SKU-02'].conflict,true);
});

test('Сопоставление адресатов, оплаты и стадий не раскрывает содержимого и не предполагает доставку сообщения', async () => {
  const {row,ctx} = sample();
  row.ut = {ref:'doc',posted:true,deleted:false,items:[{packs:3,quantity:15,product:'prod',pack:'pack'}]};
  row.related.ut = {ref:'doc',shipment:{stage:'prepared',uncertain:false}};
  row.related.ut_payment = {ref:'doc',state:'partial',paid:'3000',due:'111',total:'3111',stale:false};
  row.order.manager_note = 'do not expose';
  Object.assign(row.order.details,{for_other:true,buyer:{phone:'8 (900) 000-00-01'},phone:'+79000000002',date:'2026-08-12'});
  const report = await replay(row,ctx);
  for (const id of ['SKU-02','MSG-03','MSG-04','MSG-05','MSG-06']) assert.equal(report[id].observed,true,id);
  for (const id of ['SKU-01','MSG-01','MSG-02']) assert.equal(report[id].observed,false,id);
  for (const r of Object.values(report)) assert.deepEqual(Object.keys(r).sort(),['checks','conflict','observed']);
  assert.doesNotMatch(JSON.stringify(report), /900|3111|do not expose|doc|2026/);
  row.order.details.phone = '+79000000001';
  row.related.ut.shipment.uncertain = true;
  row.order.warehouse_status = 'prepared';
  row.related.ut_payment.stale = true;
  row.ut.deleted = true;
  const stale = await replay(row,ctx);
  for (const id of ['SKU-02','MSG-03','MSG-05','MSG-06']) assert.equal(stale[id].observed,false,id);
  assert.equal(stale['MSG-04'].observed,true);
});

test('Полная оплата, самовывоз, частичная отгрузка и отсутствие исходной цены', async () => {
  const {row,ctx} = sample();
  row.related.ut = {ref:'doc',shipment:{stage:'partial',uncertain:false}};
  row.related.ut_payment = {ref:'doc',state:'paid',paid:'3111',due:0,total:'3111',stale:false};
  const report = await replay(row,ctx);
  assert.equal(report['MSG-05'].observed,true);
  assert.equal(report['MSG-06'].observed,true);
  row.order.items[0].price = null;
  ctx.order.items[0].cash = ctx.total = ctx.goods = 0;
  const free = await replay(row,ctx);
  assert.deepEqual(free['SKU-01'],{checks:0,observed:false,conflict:false});
  assert.equal(free['MSG-05'].observed,false);
});

test('Действующая фасовка помогает найти строку с разделением на серии. Сама по себе проверку продажи не подтверждает', async () => {
  const {row,ctx} = sample();
  ctx.history=[{order:{total:0,details:{method:'pickup'},points_used:0}}];
  Object.assign(row.order.items[0], {catalogMapping:true,units:6,ref:'prod',packRef:'pack',variantRef:'blue'});
  const current = await replay(row,ctx);
  assert.equal(current['SKU-02'].observed,false);
  row.related.ut = {ref:'doc'};
  const part = {packs:1,quantity:4,product:'prod',pack:'pack',variant:'red'};
  row.ut = {ref:'doc',posted:true,deleted:false,items:[part]};
  assert.equal((await replay(row,ctx))['SKU-02'].observed,false);
  part.variant='blue';
  row.ut.items.push({...part,packs:2,quantity:8});
  const posted = await replay(row,ctx);
  assert.equal(posted['SKU-02'].observed,true);
  assert.equal(posted['SKU-02'].conflict,false);
});
