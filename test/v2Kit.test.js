const {test}=require('node:test');
const assert=require('node:assert/strict');
const {startLocal}=require('../scripts/local-test');
const kit=()=>require('../src/services/v2/kit');
const member='/app/profile/litters',staff='/manager/v2-kits',admin='/admin/kits';
const wh='11111111-1111-4111-8111-111111111111',zero='00000000-0000-0000-0000-000000000000';

test('KIT-01..05 · контрольные примеры CJM',async()=>{
  const {litter,eligibility,reserve,shipKit,releaseKit}=kit();
  assert.equal((await litter({}, {actions:['invite','kit'],publish:false})).published,false);
  assert.equal((await eligibility({}, {kg:8,perKit:2,babies:6})).available,4);
  assert.equal((await reserve({}, {capacity:6,requested:[4,4]})).reserved,6);
  assert.equal((await shipKit({}, {feed:6,accessory:4,approved:6})).complete,4);
  assert.equal((await releaseKit({}, {reserved:4,shipped:0,cancelled:true})).released,4);
});

async function fixture(t){
  const {base,db,close,password,adminPhone}=await startLocal({iam:true,onBlocked(){assert.fail('Запрос вне стенда');}});
  t.after(close);
  const one=async(q,...args)=>(await db.query(q,args)).rows[0];
  const hash=await require('bcryptjs').hash(password,4);
  let i=0;
  async function account(role,kind){
    const phone=role?'+7900111550'+(++i):adminPhone;
    const id=role?(await one(`INSERT INTO users(phone,role,name,password_hash,referral_code)
      VALUES ($1,$2,'Алексей',$3,$4) RETURNING id`,phone,role,hash,'KIT-'+i)).id:null;
    if(kind){
      await one("INSERT INTO iam_memberships(user_id,kind,status,basis) VALUES ($1,$2,'approved','application')",id,kind);
      await one('INSERT INTO iam_active(user_id,kind) VALUES ($1,$2) ON CONFLICT DO NOTHING',id,kind);
    }
    let cookie='';
    const visit=async(path,b,status=b?303:200)=>{
      const r=await fetch(base+path,{redirect:'manual',headers:{cookie,origin:base},...(b&&{method:'POST',body:new URLSearchParams(b)})});
      cookie=r.headers.get('set-cookie')?.split(';')[0]||cookie;
      const text=await r.text();
      if(status===null)return r.status;
      assert.equal(r.status,status,path+' '+text.slice(-150));
      return text;
    };
    await visit('/login',{phone,password},302);
    return {id,visit};
  }
  const buyer=await account('breeder','breeder'),owner=await account('breeder','owner');
  const manager=await account('manager'),other=await account('manager'),root=await account();
  await one("INSERT INTO analytics_actions(subject,manager,result,note) VALUES ($1,$2,'assigned','')",'u'+buyer.id,manager.id);
  const kennel=async species=>(await one(`INSERT INTO kennel_sites(user_id,slug,title,species,breeds)
    VALUES ($1,$2,'Питомник',$2,'Тест') RETURNING id`,buyer.id,species)).id;
  const dog=await kennel('dog'),cat=await kennel('cat');
  const born=new Date(Date.now()-60*86400000).toISOString().slice(0,10);
  const add=async(kennel=dog,total=6)=>{
    await buyer.visit(member,{action:'create',kennel,birth:born,total,breed:'Порода'});
    return (await one('SELECT max(id) AS id FROM site_litters WHERE user_id=$1',buyer.id)).id;
  };
  const order=async (qty=6)=>{
    const items=[{id:998,pack:'2 кг',qty,cash:qty*50000,sku:'FEED',gift:0}];
    const {id}=await one(`INSERT INTO orders(user_id,total,address,items,details,edit_revision)
      VALUES ($1,$2,'Тест',$3,$4,1) RETURNING id`,buyer.id,qty*500,JSON.stringify(items),{kind:'breeder',warehouse:wh});
    return id;
  };
  for(const [i,sku] of ['PACK','TOY','KIT'].entries()){
    const item='22222222-2222-4222-8222-22222222222'+i;
    await one("INSERT INTO products(name,brand,price,sku,onec_ref,onec_units) VALUES ('Набор','Тест',100,$1,$2,1)",sku,item);
    await one("INSERT INTO sku_stock(item,variant,warehouse,available,lots,version) VALUES ($1,$2,$3,30,'[]',1)",item,zero,wh);
  }
  const form={species:'dog',tier:'Старт',enabled:1,perBaby:1,limit:6,age:0,metric:'weight',target:'2',days:90,
    skus:'FEED',current:1,mode:'items',parts:'PACK 1\nTOY 1'};
  async function tx(fn){
    await db.query('BEGIN');
    try{const r=await fn(db);await db.query('COMMIT');return r;}
    catch(e){await db.query('ROLLBACK');throw e;}
  }
  const ask=(id,count=6)=>buyer.visit(member,{action:'request',id,count});
  const confirm=id=>manager.visit(staff,{action:'verify',id});
  const reserve=(id,orderId,count=6,status=303)=>manager.visit(staff+'/'+orderId,{action:'reserve',id,count},status);
  return {one,db,buyer,owner,manager,other,root,add,order,dog,cat,ask,confirm,reserve,form,tx};
}

test('KIT-01 KIT-02 AC-16-06 AC-23-01 AC-23-02 AC-23-03 AC-42-01 AC-57-04 AC-60-01 · общий помёт, независимые действия, уровни и возраст',async t=>{
  const {db,one,buyer,owner,manager,other,root,add,order,dog,cat,ask,confirm,reserve,form}=await fixture(t);
  await owner.visit(member,null,403);
  await manager.visit(admin,form,403);
  await root.visit(admin,{...form,mode:'kit'},422);
  await root.visit(admin,form);
  await root.visit(admin,{...form,species:'cat',age:30,mode:'kit',parts:'KIT 1'});
  const id=await add(),kitten=await add(cat);
  assert.match(await buyer.visit(member+'?kennel='+dog),/Пригласить/);
  assert.match(await buyer.visit(member+'?id='+id),/invitations\?kid=/);
  await ask(id);await ask(kitten);
  await other.visit(staff,{action:'verify',id},403);
  await confirm(id);await confirm(kitten);
  assert.equal((await one('select is_public from site_litters where id=$1',id)).is_public,false);
  await buyer.visit(member,{action:'publish',id});
  assert.equal((await one('select is_public from site_litters where id=$1',id)).is_public,true);
  const oid=await order(4);
  await reserve(kitten,oid,2,409);
  await reserve(id,oid,6,409);
  await reserve(id,oid,4);
  assert.match(await buyer.visit(member+'?id='+id),/Закреплено/);
  await root.visit(admin,{...form,species:'cat',mode:'kit',parts:'KIT 1',reuse:1});
  const second=await order(3);
  await reserve(kitten,second,3);
  const ready=await kit().prepare(db,second);
  assert.deepEqual(ready.lines.map(l=>[l.sku,l.qty]),[['KIT',3]]);
});

test('KIT-02 KIT-03 KIT-05 AC-23-04 AC-23-05 AC-60-02 AC-60-03 AC-60-05 · повторное использование, цена, отмена, гонка резервов',async t=>{
  const {db,manager,other,root,add,order,ask,confirm,reserve,form,tx}=await fixture(t);
  const a=await add(),b=await add(),oid=await order();
  await root.visit(admin,form);
  for(const id of [a,b]){await ask(id);await confirm(id);}
  await other.visit(staff+'/'+oid,null,403);
  const pair=await Promise.all([reserve(a,oid,4,null),reserve(b,oid,4,null)]);
  assert.deepEqual([...pair].sort(),[303,409]);
  const chosen=pair[0]===303?a:b;
  assert.equal((await tx(db=>kit().prepare(db,oid))).ok,true);
  await db.query("update orders set items=jsonb_set(items,'{0,qty}','2'),edit_revision=2 where id=$1",[oid]);
  assert.equal((await tx(db=>kit().prepare(db,oid))).ok,false);
  await db.query("update orders set status='cancelled' where id=$1",[oid]);
  assert.equal((await db.query('select from kit_bookings where released_at is null')).rowCount,0);
  const oid2=await order();
  await reserve(chosen,oid2,6);
  await db.query("update orders set status='confirmed' where id=$1",[oid2]);
  await reserve(chosen,oid2,1,409);
});

test('KIT-04 KIT-05 AC-23-06 AC-23-07 AC-60-04 AC-60-05 · частичная отгрузка, довоз и защита от повторной выдачи',async t=>{
  const {db,root,add,order,ask,confirm,reserve,form,tx}=await fixture(t);
  await root.visit(admin,form);
  const id=await add(),oid=await order();
  await ask(id);await confirm(id);await reserve(id,oid);
  const ready=await tx(db=>kit().prepare(db,oid));
  assert.ok(ready.ok);
  const {kitId}=ready.lines[0];
  assert.equal(ready.lines.length,2);
  await db.query("update orders set status='confirmed' where id=$1",[oid]);
  const ship=(revision,qty)=>tx(db=>kit().ship(db,oid,{revision,lines:[{kitId,sku:'PACK',qty:6},{kitId,sku:'TOY',qty}]}));
  await ship(1,4);await ship(1,4);
  assert.equal((await db.query('select shipped from kit_bookings')).rows[0].shipped,4);
  await ship(2,6);await ship(1,4);
  assert.equal((await db.query('select shipped from kit_bookings')).rows[0].shipped,6);
  assert.equal((await db.query('select from kit_shipments')).rowCount,2);
});

test('KIT-02 KIT-05 AC-23-03 AC-23-04 AC-60-01 AC-60-05 · архив зачёта, возврат корма и решение без долга',async t=>{
  const {db,one,manager,buyer,root,add,order,ask,confirm,reserve,form,tx}=await fixture(t);
  const level=require('../src/services/v2/level'),led=require('../src/services/v2/led');
  const user={userId:buyer.id,kind:'breeder'},past=await order(6);
  const quote=await level.quote(db,{...user,goods:300000});
  await tx(db=>level.spend(db,{...user,orderId:past,quote,lines:[{id:998,qty:6,cash:300000,redeemed:0}]}));
  await tx(db=>led.qualify({db},{orderId:past,ref:'UT-60',revision:1,at:new Date(Date.now()-86400000),
    shipped:true,utPaid:true,paid:300000,buyerVerified:true}));
  const amount={...form,metric:'amount',target:500,current:0};
  await root.visit(admin,amount);
  const a=await add(),b=await add(),oid=await order();
  for(const id of [a,b]){await ask(id);await confirm(id);}
  await reserve(a,oid,4);
  await reserve(b,oid,3,409);
  await db.query("update orders set status='confirmed' where id=$1",[oid]);
  const {lines}=await tx(db=>kit().prepare(db,oid));
  await db.query("INSERT INTO ut_sandbox(order_id,revision,documents,bills) VALUES ($1,1,$2,'[]')",
    [oid,JSON.stringify([{posted:true,items:lines}])]);
  await tx(db=>kit().ship(db,oid,{revision:1,lines}));
  const booking=await one('SELECT * FROM kit_bookings WHERE order_id=$1',oid);
  assert.equal(booking.shipped,4);
  await tx(db=>led.refund(db,{orderId:past,confirmed:true,matched:true,ref:'ret-1',cash:150000,lines:[{id:998,qty:3}]}));
  assert.equal((await one('SELECT issue FROM kit_bookings WHERE id=$1',booking.id)).issue,'review_return');
  assert.deepEqual((await tx(db=>kit().prepare(db,oid))).lines,lines);
  const balance=(await level.quote(db,user)).balance;
  const decision={action:'review',booking:booking.id,reason:'Состав выдачи сверили, доплата не нужна.'};
  await manager.visit(staff+'/'+oid,decision);
  assert.equal((await one('SELECT issue FROM kit_bookings WHERE id=$1',booking.id)).issue,null);
  assert.equal((await level.quote(db,user)).balance,balance);
  await manager.visit(staff+'/'+oid,decision,409);
  const next=await order(3);
  await reserve(b,next,1,409);
  await root.visit(admin,{...amount,reuse:1});
  await reserve(b,next,3);
  assert.equal((await one('SELECT count(*)::int AS n FROM kit_review_log')).n,1);
});

test('KIT · зарезервированные упаковки учитываются до импорта, после него нужна повторная проверка',async t=>{
  const {db,root,add,order,ask,confirm,reserve,form,tx}=await fixture(t);
  await root.visit(admin,{...form,mode:'kit',parts:require('../data/test-catalog.json')[1].sku+' 1'},422);
  await root.visit('/admin/sku/demo-stock',{revision:1,confirm:'yes'});
  const {rows:[p]}=await db.query('SELECT sku,warehouse FROM sku_demo_stock WHERE available=5 LIMIT 1');
  await root.visit(admin,{...form,mode:'kit',parts:p.sku+' 1'});
  const place=async()=>{
    const id=await add(),oid=await order();
    await db.query("UPDATE orders SET details=jsonb_set(details,'{warehouse}',to_jsonb($1::text)) WHERE id=$2",[p.warehouse,oid]);
    await ask(id);await confirm(id);
    return [id,oid];
  };
  const a=await place(),b=await place();
  await reserve(...a,4);
  await reserve(...b,2,409);
  await reserve(...b,1);
  assert.ok((await tx(db=>kit().prepare(db,a[1]))).ok);
  await db.query('UPDATE sku_config SET stock_version=1');
  assert.equal((await tx(db=>kit().prepare(db,a[1]))).ok,false);
});
