'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {fixture,member,staff,admin,wh}=require('./v2KitFixture');
const kit=require('../src/services/v2/kit');
const ut=require('../src/services/v2/ut');
const byLitter=id=>member+'?id='+id;

test('KIT-01 AC-16-06 AC-23-01 AC-23-02 AC-42-01 · состав до заявки, приглашение, публикация на странице питомника',async t=>{
 const {one,buyer,root,form,add,cat,account}=await fixture(t);
 await root.visit(admin,{...form,species:'cat',target:1,mode:'kit',parts:'KIT 1'});
 const id=await add(cat,2);
 const before=await buyer.visit(byLitter(id));
 assert.match(before,/Готовый набор/);
 assert.match(before,/KIT × 1/);
 assert.match(before,/1 кг/);
 const outsider=await account('breeder','breeder');
 assert.doesNotMatch(await outsider.visit(byLitter(id)),/KIT × 1/);
 await outsider.visit(member,{id,action:'publish'},403);
 const {id:kid}=await one('SELECT id FROM offspring WHERE litter_id=$1 ORDER BY id',id);
 await buyer.visit('/app/invitations',{kid,feed:'Корм'});
 await buyer.visit('/app/invitations',{kid,feed:'Корм'},409);
 const invite=await one('SELECT * FROM iam_invitations WHERE offspring_id=$1',kid);
 assert.equal(invite.species,'cat');
 assert.equal(invite.kennel_id,cat);
 assert.equal(invite.breed,'Порода');
 assert.match(await buyer.visit(byLitter(id)),/Приглашение отправлено|Ссылка создана/);
 assert.equal(await one('SELECT FROM kit_litters WHERE litter_id=$1',id),undefined);
 await one("INSERT INTO home_pages(kennel_id,published) VALUES($1,jsonb_build_object('title','Питомник'))",cat);
 const publicPage=()=>buyer.visit('/nurseries/cat');
 assert.doesNotMatch(await publicPage(),/Малыш 1/);
 await buyer.visit(member,{action:'publish',id});
 assert.match(await publicPage(),/Малыш 1/);
 await buyer.visit(member,{action:'hide',id});
 assert.doesNotMatch(await publicPage(),/Малыш 1/);
 assert.equal((await one('SELECT revoked_at FROM iam_invitations WHERE offspring_id=$1',kid)).revoked_at,null);
});

test('KIT-02 AC-23-03 AC-23-04 AC-57-04 AC-60-01 · 8 из 12 кг, дефицит и вес мультиупаковки',async t=>{
 const {one,buyer,manager,root,form,add,ask,confirm,order,reserve}=await fixture(t);
 await root.visit(admin,form);
 const id=await add(),oid=await order(4);
 await ask(id);await confirm(id);
 const preview=await buyer.visit(byLitter(id));
 assert.match(preview,/Доступно 4/);
 assert.match(preview,/Не хватает 4 кг/);
 const page=await manager.visit(staff+'/'+oid);
 assert.match(page,/Доступно 4/);
 assert.match(page,/Не хватает 4 кг/);
 assert.match(page,/12 кг/);
 assert.match(await buyer.visit(byLitter(id)),/Повторный зачёт между помётами запрещён/);
 await one("UPDATE orders SET items=jsonb_set(items,'{0,pack}',to_jsonb('2 × 1 кг'::text)) WHERE id=$1",oid);
 await reserve(id,oid,4);
 await reserve(id,oid,4,409);
 assert.match(await buyer.visit(byLitter(id)),/Можно запросить ещё 2/);
});

test('KIT-03 AC-60-02 AC-60-03 · исправление размера, занятые малыши, повторная проверка и независимая подмена',async t=>{
 const {one,db,buyer,manager,other,root,form,add,ask,confirm,order,reserve}=await fixture(t);
 await root.visit(admin,form);
 const id=await add(),oid=await order();
 await ask(id);await confirm(id);await reserve(id,oid);
 const {id:kid}=await one('SELECT id FROM offspring WHERE litter_id=$1 ORDER BY id DESC',id);
 await buyer.visit('/app/invitations',{kid});
 const resize={action:'resize',id,total:4,previous:6};
 await buyer.visit(member,resize);
 await buyer.visit(member,resize,409);
 assert.equal((await one('SELECT puppies FROM litters')).puppies,4);
 assert.equal((await one('SELECT count(*)::int n FROM offspring WHERE litter_id=$1',id)).n,4);
 assert.ok(await one('SELECT FROM offspring WHERE id=$1',kid));
 assert.match(await buyer.visit(byLitter(id)),/Согласуйте|согласует|сверке/);
 assert.equal((await kit.prepare(db,oid)).ok,false);
 await manager.visit(staff+'/'+oid,{action:'release',id});
 await reserve(id,oid,5,409);
 await reserve(id,oid,4);
 const next=await add(),another=await order();
 await ask(next);
 const {lease}=await one("INSERT INTO iam_absences(manager_id,until_at) VALUES($1,now()+interval '1 day') RETURNING lease",manager.id);
 await one('UPDATE crm_order_work SET coverage=$1,substitute=$2 WHERE order_id=$3',lease,other.id,another);
 await other.visit(staff,{action:'verify',id:next},403);
 const substitute=await other.visit(staff+'/'+another);
 assert.doesNotMatch(substitute,new RegExp('Заказ № '+oid+'(?![0-9])'));
 await other.visit(staff+'/'+another,{action:'verify',id:next});
 await other.visit(staff+'/'+another,{action:'reserve',id:next,count:2});
 await one('DELETE FROM iam_absences WHERE manager_id=$1',manager.id);
 await other.visit(staff+'/'+another,{action:'release',id:next},403);
});

test('KIT-03 KIT-04 AC-23-05 AC-23-06 · оплаченные позиции и подарки делят остаток одного артикула',async t=>{
 const {one,root,form,add,ask,confirm,order,reserve}=await fixture(t);
 const pack=await one("SELECT * FROM products WHERE sku='PACK'");
 await one('UPDATE sku_stock SET available=5 WHERE item=$1 AND warehouse=$2',pack.onec_ref,wh);
 await root.visit(admin,form);
 const id=await add(),oid=await order();
 await ask(id);await confirm(id);
 const extra={id:pack.id,sku:pack.sku,qty:2,cash:4000};
 await one('UPDATE orders SET items=items||$2::jsonb WHERE id=$1',oid,JSON.stringify([extra]));
 await reserve(id,oid,4,409);
 await reserve(id,oid,3);
});

test('KIT-04 KIT-05 AC-23-06 AC-23-07 AC-60-04 AC-60-05 · состав и довоз по ордеру, недовложение двух, закрытие без дубля',async t=>{
 const {one,tx,manager,buyer,root,form,add,ask,confirm,order,reserve}=await fixture(t);
 await root.visit(admin,form);
 const id=await add(),oid=await order();
 await ask(id);await confirm(id);await reserve(id,oid);
 await one(`UPDATE orders SET status='confirmed',details=details||'{"method":"delivery","payment":"qr_cash","feeCents":0,"version":2}' WHERE id=$1`,oid);
 await one(`INSERT INTO ord_approval(order_id,revision,actor,name,agreed,snapshot)
   SELECT id,edit_revision,$2,'Тест',true,to_jsonb(o) FROM orders o WHERE id=$1`,oid,manager.id);
 const step=()=>tx(db=>ut.processJob(db,oid,ut.simulation));
 assert.equal((await step()).ok,true);
 const {documents:[doc]}=await one('SELECT documents FROM ut_sandbox WHERE order_id=$1',oid);
 const kits=doc.items.filter(x=>x.kitId);
 assert.deepEqual(kits.map(x=>[x.sku,x.qty,x.cash]),[['PACK',6,0],['TOY',6,0]]);
 const deliver=async count=>{
   const packages=(count===4?kits:doc.items).map(x=>({...x,qty:x.sku==='TOY'?count:x.qty,stage:'shipped',posted:true,series:'S'+x.sku,revision:1,warehouse:wh}));
   if(count===4)packages.push(packages.at(-1)); // duplicate row, not another delivery
   await one('UPDATE ut_sandbox SET packages=$2 WHERE order_id=$1',oid,JSON.stringify(packages));
   assert.equal((await step()).ok,true);
 };
 await deliver(4);
 assert.equal((await one('SELECT shipped FROM ut_state WHERE order_id=$1',oid)).shipped,false);
 assert.equal((await one('SELECT shipped FROM kit_bookings WHERE order_id=$1',oid)).shipped,4);
 const partial=await buyer.visit(byLitter(id));
 assert.match(partial,/Выдано 4/);
 assert.match(partial,/На сверке 2/);
 assert.match(await manager.visit(staff+'/'+oid),/TOY × 2/);
 await manager.visit(staff+'/'+oid,{action:'release',id},409);
 await deliver(4);await deliver(6);await deliver(6);
 assert.match(await buyer.visit(byLitter(id)),/Выдано 6/);
 assert.equal((await one('SELECT count(*)::int n FROM kit_shipments')).n,2);
});

async function accepted(t){
 const f=await fixture(t);
 const {root,form,add,ask,confirm,order,reserve,manager,one,tx}=f;
 await root.visit(admin,form);
 const id=await add(),oid=await order();
 await ask(id);await confirm(id);await reserve(id,oid);
 await one(`UPDATE orders SET status='confirmed',details=details||'{"method":"delivery","payment":"qr_cash","feeCents":0}' WHERE id=$1`,oid);
 await one(`INSERT INTO ord_approval(order_id,revision,actor,name,agreed,snapshot)
   SELECT id,edit_revision,$2,'Тест',true,to_jsonb(o) FROM orders o WHERE id=$1`,oid,manager.id);
 const step=()=>tx(db=>ut.processJob(db,oid,ut.simulation));
 const {id:booking}=await one('SELECT id FROM kit_bookings WHERE order_id=$1',oid);
 const refuse={action:'refuse',id,booking,revision:1,agreed:1,reason:'Отказ заводчика до отгрузки'};
 const url=staff+'/'+oid;
 return {...f,id,oid,refuse,url,step};
}

test('KIT-05 AC-60-05 · отказ до отгрузки только по версии, после сверки и подтверждения, тот же заказ и счёт',async t=>{
 const {one,manager,buyer,other,id,oid,refuse,url,step}=await accepted(t);
 assert.ok((await step()).ok);
 const original=await one('SELECT * FROM ut_sandbox');
 await other.visit(url,refuse,403);
 await manager.visit(url,{...refuse,agreed:0},409);
 await manager.visit(url,{...refuse,revision:2},409);
 await one("UPDATE ut_state SET issue='mismatch'");
 await manager.visit(url,refuse,409);
 assert.equal((await one('SELECT issue FROM ut_state')).issue,'mismatch');
 await one("UPDATE ut_state SET issue=NULL");
 await one("UPDATE v2_controls SET enabled=false WHERE name='ut_dispatch'");
 await manager.visit(url,refuse,409);
 await one("UPDATE v2_controls SET enabled=true WHERE name='ut_dispatch'");
 await one("UPDATE ut_sandbox SET packages='[{\"posted\":true,\"stage\":\"shipped\"}]'");
 await manager.visit(url,refuse,409);
 await one("UPDATE ut_sandbox SET packages='[]',payments='[{\"posted\":true}]'");
 await manager.visit(url,refuse,409);
 await one("UPDATE ut_sandbox SET payments='[]'");
 // Removing a receipt is itself a new journal revision. The kit, invoice
 // and payment data must be unchanged both before and after the next poll.
 assert.deepEqual(await one('SELECT * FROM ut_sandbox'),{...original,payments_dirty:true});
 assert.ok((await step()).ok);
 assert.deepEqual(await one('SELECT * FROM ut_sandbox'),original);
 assert.equal((await one('SELECT released_at FROM kit_bookings')).released_at,null);
 assert.match(await manager.visit(url),/Отказ от наборов/);
 await manager.visit(url,refuse);
 await manager.visit(url,refuse,409);
 assert.ok((await step()).ok);
 const now=await one('SELECT * FROM ut_sandbox WHERE order_id=$1',oid);
 assert.equal(now.revision,2);
 assert.equal(now.documents.length,1);assert.equal(now.bills.length,1);
 assert.equal(now.documents[0].ref,original.documents[0].ref);
 assert.equal(now.bills[0].ref,original.bills[0].ref);
 assert.equal(now.documents[0].total,original.documents[0].total);
 assert.deepEqual(now.documents[0].items,original.documents[0].items.filter(x=>!x.kitId));
 assert.equal((await one('SELECT revision FROM ord_approval')).revision,2);
 const log=await one('SELECT * FROM kit_bookings');
 assert.equal(log.release_actor,manager.id);
 assert.equal(log.release_reason,refuse.reason);
 assert.match(await buyer.visit(byLitter(id)),/Бронь снята/);
});

test('KIT-05 AC-60-05 · отказ без отправки и отсутствие дубля при повторе очереди',async t=>{
 const {one,manager,url,refuse,step}=await accepted(t);
 await manager.visit(url,refuse);
 assert.equal(await one('SELECT FROM ut_sandbox'),undefined);
 assert.ok((await step()).ok);
 assert.ok((await step()).ok);
 const {documents}=await one('SELECT * FROM ut_sandbox');
 assert.equal(documents.length,1);
 assert.ok(documents[0].items.every(x=>!x.kitId));
});

test('KIT-04 AC-60-04 · конфликт состава после отправки, отмена после отгрузки части только на сверку',async t=>{
 const {one,manager,oid,url,refuse,step,tx}=await accepted(t);
 assert.ok((await step()).ok);
 const {documents}=await one('SELECT * FROM ut_sandbox');
 await one("UPDATE ut_sandbox SET documents=documents#-'{0,items,2}'#-'{0,items,1}'");
 assert.equal((await tx(db=>kit.prepare(db,oid))).ok,false);
 await one("UPDATE ut_sandbox SET documents=$1,packages=$2",JSON.stringify(documents),JSON.stringify([
   {...documents[0].items[1],revision:1,stage:'shipped',posted:true,warehouse:wh}]));
 assert.ok((await step()).ok);
 await manager.visit(url,refuse,409);
 await one("UPDATE orders SET status='cancelled' WHERE id=$1",oid);
 assert.equal((await one('SELECT issue FROM kit_bookings')).issue,'cancelled_after_shipment');
 assert.equal((await one('SELECT released_at FROM kit_bookings')).released_at,null);
});


test('KIT-02 KIT-03 AC-23-02 AC-60-02 · документ своего питомника, выход из программы и защита от устаревших форм',async t=>{
 const {one,manager,buyer,root,form,cat,dog,add,ask,confirm,order,reserve}=await fixture(t);
 const settings={...form,proof:1,expected:0};
 await root.visit(admin,settings);
 await root.visit(admin,settings,409);
 const id=await add(),oid=await order();
 await ask(id);await confirm(id);
 const proof=k=>one('INSERT INTO level_kennel_proofs(kennel_id,checked_by) VALUES($1,$2)',k,manager.id);
 await proof(cat);
 assert.match(await buyer.visit(byLitter(id)),/Не подтверждён документ/);
 await reserve(id,oid,1,409);
 await proof(dog);
 await reserve(id,oid,4);
 const first=(await one('SELECT id FROM kit_bookings')).id;
 const release={action:'release',id,booking:first};
 await manager.visit(staff+'/'+oid,release);
 await reserve(id,oid,4);
 await manager.visit(staff+'/'+oid,release,409);
 await one("UPDATE iam_memberships SET status='denied' WHERE user_id=$1",buyer.id);
 assert.match(await manager.visit(staff+'/'+oid),/Нет действующего профиля/);
});

test('KIT-05 AC-60-05 · возврат чужого артикула не открывает повторную сверку уже выданного набора',async t=>{
 const {db,buyer,tx,one,manager,form,root,add,ask,order,confirm,reserve}=await fixture(t);
 const id=await add(),oid=await order();
 await root.visit(admin,form);
 await ask(id);await confirm(id);await reserve(id,oid,2);
 await one('UPDATE kit_bookings SET shipped=approved');
 const level=require('../src/services/v2/level'),led=require('../src/services/v2/led');
 const user={userId:buyer.id,kind:'breeder'},quote=await level.quote(db,{...user,goods:300000});
 await tx(db=>level.spend(db,{...user,orderId:oid,quote,lines:[{id:998,qty:6,cash:300000,redeemed:0}]}));
 await tx(db=>led.qualify({db},{orderId:oid,ref:'UT-K',revision:1,at:new Date(),shipped:true,utPaid:true,paid:300000,buyerVerified:true}));
 const refund=(ref,lines)=>one('INSERT INTO led_refunds(order_id,ref,cash,lines,restored,reversed) VALUES($1,$2,500,$3,0,0)',oid,ref,lines);
 await refund('unused',{999:1});
 assert.equal((await one('SELECT issue FROM kit_bookings')).issue,null);
 await refund('used',{998:1,999:1});
 const {id:booking,issue}=await one('SELECT * FROM kit_bookings');
 assert.equal(issue,'review_return');
 await manager.visit(staff+'/'+oid,{action:'review',booking,reason:'Зачёт после возврата сверен'});
 await refund('other',{998:1,999:2});
 assert.equal((await one('SELECT issue FROM kit_bookings')).issue,null);
});
