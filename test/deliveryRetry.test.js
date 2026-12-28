const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {startLocal}=require('../scripts/local-test');
const {fingerprint}=require('../src/onec/exchange');
const problem='В 1С несколько точек по адресу или точка отключена. Проверьте справочник';
const details={method:'courier',payment:'qr_cash',delivery_price:0,date:'2030-02-01',
 address:'Тест, Озёрная 14',phone:'+79000000212',name:'Тест'};
const point='a'.repeat(64);

test('Повтор после выбора точки блокирует ручной дубль, неполную выборку и совпадение ключа сайта',async()=>{
 const {guard}=require('../src/onec/deliveryRetry');
 const item=randomUUID();
 const order={id:123,created_at:new Date('2026-01-01T22:09:43Z'),details,total:300,points_used:0};
 const lines=[{Номенклатура_Key:item,Количество:2}];
 const manual={Ref_Key:randomUUID(),Комментарий:'Другой',АдресДоставки:'Другой адрес',ДополнительнаяИнформацияПоДоставке:'',СуммаДокумента:310,Товары:lines};
 const query=(rows,key=[])=>async(path,fields,filter,limit,sort,skip,complete)=>{
  assert.equal(path,'Document_ЗаказКлиента');
  assert.equal(complete,true);
  if(filter.includes('НомерПоДаннымКлиента')){assert.match(filter,/KM-000123/);return key}
  if(filter.startsWith('Ref_Key')){assert.ok(fields.includes('Товары'));return rows}
  assert.match(filter,/2026-01-02T00:00:00/);
  return rows;
 };
 await guard(order,lines,query([manual]));
 for(const row of [
  {...manual,Комментарий:'Тел. +7 (900) 000-02-12'},
  {...manual,АдресДоставки:'ТЕСТ,Озерная 14'},
  {...manual,Комментарий:'Оплата KM-000123'},
  {...manual,СуммаДокумента:300,Товары:[{...lines[0],Количество:1},{...lines[0],Количество:1}]}
 ])await assert.rejects(guard(order,lines,query([row])),/возможный дубль/);
 await assert.rejects(guard(order,lines,query([], [manual])),/уже есть/);
 await assert.rejects(guard(order,lines,query(Array(501).fill(manual))),/сверить/);
 await assert.rejects(guard(order,lines,query([{}])),/сверить/);
 await assert.rejects(guard(order,lines,query([{...manual,СуммаДокумента:null}])),/сверить/);
 await assert.rejects(guard(order,lines,async()=>{throw Error('timeout')}),/сверить/);
});

test('Выбор точки только для своего неподтверждённого обмена. Повторный POST не возвращает задание в очередь',async t=>{
 const retry=require('../src/deskDeliveryPoint');
 const {db,close}=await startLocal(); t.after(close);
 const one=async(sql,args)=>(await db.query(sql,args)).rows[0];
 const makeUser=(role,phone)=>one(`INSERT INTO users(name,phone,password_hash,role,referral_code)
  SELECT 'Тест',$1,password_hash,$2,$3 FROM users WHERE is_admin LIMIT 1 RETURNING *`,[phone,role,randomUUID()]);
 const manager=await makeUser('manager','+79000000061'),other=await makeUser('manager','+79000000062');
 const buyer=await makeUser('breeder',details.phone);
 await db.query("INSERT INTO analytics_actions(subject,manager,result,note) VALUES($1,$2,'assigned','')",['u'+buyer.id,manager.id]);
 const ref=randomUUID();
 const product=await one(`INSERT INTO products(brand,name,sku,price,stock,onec_ref,onec_pack,onec_units)
  VALUES ('Тест','Корм','T-001',300,10,$1,$2,1) RETURNING id`,[ref,randomUUID()]);
 const o=await one(`INSERT INTO orders(user_id,items,total,address,details,created_by,onec_auto,status)
   VALUES ($1,$2,300,$3,$4,$5,true,'new') RETURNING *`,[buyer.id,JSON.stringify([{product_id:product.id,price:300,qty:1}]),details.address,details,manager.id]);
 const job={action:'prepare',dispatch:true,seriesStatus:14,hash:fingerprint(o),map:{retail:true,partner:randomUUID(),warehouse:randomUUID(),party:randomUUID()}};
 await db.query("INSERT INTO ut_orders(order_id,state,actor,job,error) VALUES($1,'error',$2,$3,$4)",[o.id,manager.id,job,problem]);
 const req=user=>({user,params:{id:String(o.id)},session:{staffEpoch:user.staff_epoch,accessEpoch:user.access_epoch},body:{}});
 const intake=require('../src/onec/intake');
 t.mock.method(intake,'enabled',()=>true);
 t.mock.method(intake,'retail',()=>true);
 const opts=t.mock.method(require('../src/onec/retailDelivery'),'pointChoices',async()=>[{value:point,label:'Точка A'},{value:'b'.repeat(64),label:'Точка B'}]);
 const guard=t.mock.method(require('../src/onec/deliveryRetry'),'guard',async()=>{});
 const tx=async fn=>{await db.query('BEGIN');try{const r=await fn(db);await db.query('COMMIT');return r}catch(e){await db.query('ROLLBACK');throw e}};
 const r=req(manager);
 await assert.rejects(retry.preview(db,req(other)),/недоступ/);
 assert.equal(opts.mock.callCount(),0);
 const view=await retry.preview(db,r);
 assert.equal(view.choices.length,2);
 assert.equal((await one('SELECT state FROM ut_orders WHERE order_id=$1',[o.id])).state,'error');
 r.body={point:'c'.repeat(64),version:view.version};
 await assert.rejects(retry.accept(db,tx,r),/точк/i);
 r.body={point,version:view.version};
 await db.query("UPDATE ut_orders SET job=job||'{\"attempted\":true}'::jsonb WHERE order_id=$1",[o.id]);
 await assert.rejects(retry.accept(db,tx,r),/недоступ|измен/);
 await db.query('UPDATE ut_orders SET job=$2 WHERE order_id=$1',[o.id,job]);
 r.body.version=(await retry.preview(db,r)).version;
 await retry.accept(db,tx,r);
 assert.ok(guard.mock.callCount()>=2);
 await assert.rejects(retry.accept(db,tx,r),/недоступ|измен/);
 const row=await one('SELECT state,job FROM ut_orders WHERE order_id=$1',[o.id]);
 assert.equal(row.state,'queued');assert.equal(row.job.action,'prepare');
 assert.equal(row.job.map.pointChoice,point);
 assert.equal(row.job.attempted,undefined);
});

test('Очередь проверяет ручной дубль и при возобновлении уже подготовленного заказа до POST',async t=>{
 const {db,close}=await startLocal();t.after(close);
 const product=randomUUID(),user=(await db.query('SELECT id FROM users WHERE is_admin LIMIT 1')).rows[0];
 const {rows:[o]}=await db.query(`INSERT INTO orders(user_id,items,total,address,details,created_by,onec_auto,status)
  VALUES ($1,'[]',300,$2,$3,$1,true,'confirmed') RETURNING *`,[user.id,details.address,details]);
 const address={ТочкаДоставки_Key:randomUUID(),ЗонаДоставки_Key:randomUUID(),АдресДоставки:details.address};
 const doc={...address,НомерПоДаннымКлиента:require('../src/onec/simulator').number(o.id),Товары:[{Номенклатура_Key:product,Количество:1,КоличествоУпаковок:1}]};
 const j={action:'create',pointRetry:true,map:{pointChoice:point},hash:fingerprint(o),doc};
 const queue=require('../src/onec/queue');
 await queue.enqueue(db,o.id,user.id,j);
 let writes=0;
 const io={lookup:async()=>null,stock:async()=>[{free:10,reserved:0,shipping:0}],
  read:async(table,fields,filter)=>filter.includes('НомерПоДаннымКлиента')?[]:[{Ref_Key:randomUUID(),Комментарий:'',ДополнительнаяИнформацияПоДоставке:'',АдресДоставки:details.address,СуммаДокумента:300}],
  create:async()=>{writes++;throw Error('unexpected')}};
 let current={...address,ТочкаДоставки_Key:randomUUID()};
 t.mock.method(require('../src/onec/retailDelivery'),'resolve',async()=>current);
 const tick=()=>queue.tick({connect:async()=>({query:db.query.bind(db),release(){}})},fn=>fn(db),io);
 await tick();
 const first=await db.query('SELECT error FROM ut_orders WHERE order_id=$1',[o.id]);
 assert.match(first.rows[0].error,/точка доставки/);
 assert.equal(writes,0);
 current=address;
 await queue.enqueue(db,o.id,user.id,j);
 await tick();
 assert.equal(writes,0);
 const {rows:[row]}=await db.query('SELECT state,job,error FROM ut_orders WHERE order_id=$1',[o.id]);
 assert.equal(row.state,'error');assert.match(row.error,/дубль/);assert.equal(row.job.attempted,undefined);
});

test('Карточка даёт проверить точки без вывода ошибки УТ. Форма не подставляет точку за менеджера',()=>{
 const {detail}=require('../src/deskView');
 const o={id:123,user_id:44,subject:'u44',assignable:true,status:'new',name:'Тест',created_at:new Date(),total:300,
  details,points_used:0,items:[{name:'Корм',qty:1,price:300}],exchange:'error',canChoosePoint:true,exchange_error:problem};
 const data={rows:[],filters:{open:'В работе'},counts:{open:1},view:'open',page:1,pages:1};
 const card=order=>String(detail('/manager/orders',order,[],'token','',null,[],data,0));
 assert.match(card(o),/Заказ не отправлен в 1С/);
 assert.match(card(o),/href="\/manager\/orders\/123\/delivery-point/);
 assert.doesNotMatch(card(o),/Заказ связан с 1С|несколько точек по адресу или точка отключена/);
 assert.doesNotMatch(card({...o,canChoosePoint:false}),/delivery-point/);
 const view={id:123,address:'<адрес>',version:'c'.repeat(64),choices:[{value:point,label:'Точка А'},{value:'b'.repeat(64),label:'Точка Б'}]};
 const form=String(require('../src/deskDeliveryPoint').form(view,'token','/manager/orders/123/delivery-point'));
 assert.equal(form.match(/type="radio"/g).length,2);
 assert.doesNotMatch(form,/checked|<адрес>/);
 assert.match(form,/Проверить и отправить в 1С/);
 assert.match(form,/name="token" value="token"/);
});
