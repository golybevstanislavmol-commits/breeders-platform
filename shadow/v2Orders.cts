'use strict';
const trials:import('./disabledTrials.cts').Module=require('./disabledTrials.cts');
import type { Point } from './checkoutTypes.mts';
import type { DeskIntake } from './clientIntake.cts';
import type { ShopperRole } from './roles.mts';
import type {
  Access, Actor, AddressKey, Buyer, Channel, CheckoutLine, CheckoutPack, Connect, Db, Env,
  OrderDetails, ProjectedLine, Submission
} from './v2Types.cts';

type Authorization=Pick<Submission,'session'|'channel'|'record'|'buyer'|'archiveService'>;
type Selection={pending:boolean;subject:string;buyer:Buyer&{deskCreated?:boolean}};
type CatalogEntry={
  id:number;sku:string;name:string;brand:string;pack:string;active:boolean;cents:string|number;
  onec_ref:string;onec_pack:string;onec_variant:string|null;onec_units:number;
};
type PriceOptions={
  activeDiscounts?:Submission['activeDiscounts'];kind?:ShopperRole;channel?:Channel;
  previous?:CheckoutLine[]|undefined;
};
type Projection=ReturnType<typeof project>;

const {install,status,activate,heartbeat,transaction,lock,number}:import('./v2Ledger.cts').Module=require('./v2Ledger.cts');
const {createHash}:typeof import('node:crypto')=require('node:crypto');
const access:Access=require('./liveAccess.cts');
const roles:typeof import('./roles.mts')=require('./roles.mts');
const {ref,variant}=require('../src/onec/identity');
const {validChoice}=require('../src/deskSeries');
const {validDay}=require('../src/delivery/runs');
const {allowedDate,read}:typeof import('./deskTerms.mts')=require('./deskTerms.mts');
const {ADDR_FIELDS}:{ADDR_FIELDS:[AddressKey,string,number][]}=require('../src/checkoutFields');
const {stores}=require('../src/cities');
const {warehouseFor}=require('../src/onec/orderRouting');
const {isCustomPayment}=require('../src/paymentMethods');
const {normalize}:typeof import('./phoneRules.mts')=require('./phoneRules.mts');
const {readAddressLabel}:typeof import('./shopAddresses.mts')=require('./shopAddresses.mts');
const pickup:{configure(cfg:object):void;locations(cfg:object):Point[]}=require('../src/pickup');

const positive=(n:unknown):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>0&&n<=2147483647;
function check(ok:unknown,message:string):asserts ok {if(!ok)throw Object.assign(Error(message),{public:true})}
const {single}:import('./v2Sql.cts').Module=require('./v2Sql.cts');
const locked='Оформление временно недоступно. Заказ не отправлен.';
const denied='Для оформления войдите под своей учётной записью.';
const wrongBuyer='Данные или права покупателя изменились. Выберите клиента заново.';
const wrongItems='Изменилась фасовка, цена или количество. Проверьте состав заказа.';
const wrongTerms='Условия получения или оплаты изменились. Откройте оформление заново.';

// Only the server can supply the signed-in principal and the chosen account.
// The administrator remains the author when working under a delegated role.
async function authorize(db:Db,{session,channel,buyer,record,archiveService}:Authorization,env:Env){
  const {identity,role,admin,customer}=session||{};
  const desk=channel==='desk';
  check(identity?.role===role&&(desk?roles.staff(role):channel==='shop'&&roles.shopper(role)),denied);
  if(admin){
    check(admin.role==='admin'&&identity.owner?.id===admin.id&&identity.owner.epoch===admin.epoch&&
      (identity.id==='shadow.'+role||identity.id==='acting.'+role)&&role!=='admin',denied);
  }else check(identity.live===true||role==='admin',denied);
  const actor=await access.validate(db,admin||identity,env);
  check(actor&&actor.is_admin===!!(admin||role==='admin'),denied);
  const employee=session.employee?await access.validateEmployee(db,session):null;
  check(!session.employee||employee,denied);
  const contact=desk&&buyer?.id===null&&buyer.kind==='breeder'&&positive(buyer.contactId)&&
    record?.buyerSubject==='c'+buyer.contactId;
  check((positive(buyer?.id)||contact)&&roles.shopper(buyer.kind)&&buyer.kind===record?.details?.kind,wrongBuyer);
  check(!await trials.disabled(db,buyer.phone,buyer.id),wrongBuyer);
  if(desk){
    check(!customer,denied);
  }else{
    check(buyer.kind===role&&(admin?customer?.role===role&&customer.subject==='u'+buyer.id:
      !customer&&identity.customerId===buyer.id&&actor.id===buyer.id),wrongBuyer);
  }
  let user:({id:number|null;phone:string;name:string;access_epoch?:number|string})|null=contact?null:await access.validateBuyer(db,buyer.id,buyer.kind);
  if(desk){
    const local:Connect=work=>work(db);
    const selected:Selection|null=await require('./deskBuyers.cts').create(local,archiveService,true).resolveBuyer(record.buyerSubject,buyer.name);
    check(selected&&!selected.pending&&selected.subject===record.buyerSubject&&
      selected.buyer.id===buyer.id&&selected.buyer.phone===buyer.phone&&selected.buyer.name===buyer.name,wrongBuyer);
    if(contact){
      // Re-read both the live contact and purchase history, including on
      // retries. A public account is never created for a desk-only buyer.
      check(selected.buyer.contactId===buyer.contactId&&selected.buyer.kind===buyer.kind,wrongBuyer);
      user=selected.buyer;
    }else if(selected.buyer.deskCreated){
      check(!user&&selected.buyer.kind===buyer.kind,wrongBuyer);
      user=selected.buyer;
    }else if(!user){
      // Registered but denied accounts cannot fall back to a guest lookup.
      // The guest must have an existing order and the same linked profile.
      const row=await single(db,`SELECT id FROM public.users WHERE id=$1 AND desk_guest AND NOT is_admin
        AND role='breeder' AND staff_login IS NULL AND phone=$2 AND source IS DISTINCT FROM 'iam'
        AND NOT EXISTS(SELECT FROM v2.client_accounts WHERE id=$1 OR phone='+'||$2)
        FOR SHARE`,[buyer.id,buyer.phone.slice(1)]);
      check(row&&buyer.kind===selected.buyer.kind,wrongBuyer);
      user=selected.buyer;
    }
    check(user.phone===buyer.phone&&(!user.name?.trim()||user.name.trim()===buyer.name),wrongBuyer);
  }else{
    check(user&&(!buyer.phone||user.phone===buyer.phone)&&(!buyer.name||user.name===buyer.name),wrongBuyer);
    if(admin){
      const {stamp}=require('./history.cts');
      const {id,phone,access_epoch:epoch}=user;
      check(customer!.phone===phone&&[role,null].some(kind=>customer!.stamp===stamp({id,phone,role:kind,epoch})),wrongBuyer);
    }
  }
  const name=(desk?buyer.name:user.name)?.trim();
  check(name&&name.length<=120&&normalize(user.phone)===user.phone,wrongBuyer);
  return {actor,employee,customer:{id:user.id,kind:buyer.kind,name,phone:user.phone}};
}

function text(value:unknown,max=200){
  if(value==null)return '';
  check(typeof value==='string'&&value.length<=max&&!/[\0\ud800-\udfff]/u.test(value),wrongTerms);
  return value.trim();
}
function project({record,channel}:Pick<Submission,'record'|'channel'>){
  const d=record.details,desk=channel==='desk';
  check(!record.draft&&!record.points_used&&!d.discount&&!d.applied?.length&&d.version===2&&
    Array.isArray(record.items)&&record.items.length>0&&record.items.length<=(desk?100:200),wrongItems);
  const seen=new Set<number>();
  let goods=0;
  const items=record.items.map(l=>{
    check(positive(l?.id)&&!seen.has(l.id)&&Number.isInteger(l.qty)&&l.qty>0&&l.qty<=999&&
      typeof l.unit==='number'&&Number.isSafeInteger(l.unit)&&l.unit>0&&!l.discount&&!l.gift&&!l.autoGift&&!l.redeemed&&
      (l.cash==null||l.cash===l.unit*l.qty)&&(l.price==null||Math.round(l.price*100)===l.unit),wrongItems);
    seen.add(l.id);
    goods+=l.qty*l.unit;
    const manual=!!(l.manual||l.manualPrice);
    check(!manual||desk&&l.manual===true&&l.manualPrice===true&&
      Number.isFinite(l.base_price)&&l.base_price!>=0,wrongItems);
    const item:ProjectedLine={id:l.id,sku:text(l.sku),pack:text(l.pack),packKey:text(l.packKey),qty:l.qty,unit:l.unit,manual,
      base:manual?Math.round(l.base_price!*100):l.unit};
    if(l.seriesChoice!=null){
      check(desk&&validChoice(l.seriesChoice),'Проверьте выбранные серии.');
      // Keys are opaque identifiers. Before dispatch the worker has to
      // resolve them against fresh lots for this exact pack and warehouse.
      item.seriesChoice=l.seriesChoice.map(({key,packs})=>({key,packs})).sort((a,b)=>a.key.localeCompare(b.key));
      const assigned=item.seriesChoice.reduce((n,s)=>n+s.packs,0);
      check(assigned<=l.qty&&(assigned===l.qty||l.shortage===l.qty-assigned),
        'Проверьте распределение серий и количество под обеспечение.');
      item.supply=l.qty-assigned;
    }
    return item;
  });
  const fee=d.feeCents;
  check(fee===null||Number.isSafeInteger(fee)&&fee>=0,wrongTerms);
  const total=goods+(fee||0);
  check(Number.isSafeInteger(total)&&total>0&&total<1e14&&Math.round(Number(record.total)*100)===total,wrongItems);
  check(['pickup','delivery'].includes(d.method)&&
    (['qr_cash','online'].includes(d.payment)||isCustomPayment(d.payment)),wrongTerms);
  const details:OrderDetails={version:2,method:d.method,payment:d.payment,feeCents:fee,recipientOther:!!d.recipientOther};
  if(!desk&&d.orderNote)details.orderNote=text(d.orderNote,500);
  if(details.recipientOther){
    details.recipientName=text(d.recipientName,120);
    details.recipientPhone=normalize(d.recipientPhone,true);
    check(details.recipientName&&details.recipientPhone,'Проверьте данные получателя.');
  }
  if(d.method==='pickup'){
    check(fee===0&&d.point&&d.point!=='shadow-pickup'&&d.pickup_location?.point===d.point,wrongTerms);
    details.point=text(d.point,500);
    details.pickup_location=Object.fromEntries((['point','city','address','hours','note'] as const)
      .map(k=>[k,text(d.pickup_location![k],500)])) as Point;
  }else{
    for(const [k,,max] of ADDR_FIELDS)details[k]=text(d[k],max);
    if(desk&&d.addr_label){
      const label=readAddressLabel(d.addr_label);
      check(label!==null,wrongTerms);
      if(label)details.addr_label=label;
    }
    if(!desk&&d.addr_note)details.addr_note=text(d.addr_note,300);
    check(details.city&&details.street,'Укажите город, улицу и дом.');
    details.date=text(desk&&d.deskDate||d.date,10);
    details.interval=text(d.interval,40);
    check(!details.date||validDay(details.date),wrongTerms);
  }
  if(desk||d.orderWarehouse!=null){
    check(stores.includes(d.orderWarehouse),'Проверьте склад заказа.');
    details.orderWarehouse=d.orderWarehouse;
  }
  if(desk){
    Object.assign(details,{onec_manager_id:d.onec_manager_id,
      managerRevision:d.managerRevision,kennel:text(d.kennel,150),buyerSubject:text(record.buyerSubject,20),
      onecNotes:{order:text(d.onecNotes?.order,2000),delivery:d.method==='delivery'?text(d.onecNotes?.delivery,2000):''}});
  }
  return {items:items.sort((a,b)=>a.id-b.id),details,goods,fee,total};
}

async function catalog(db:Db,items:ProjectedLine[],packages:CheckoutPack[]|undefined,
  {activeDiscounts,kind,channel,previous}:PriceOptions={}){
  check(Array.isArray(packages),wrongItems);
  const packs=new Map(packages.map(p=>[p.id,p]));
  const {rows}=await db.query<CatalogEntry>(`SELECT id,sku,name,brand,pack,active,(price*100)::bigint AS cents,
      onec_ref,onec_pack,onec_variant,onec_units FROM public.products
    WHERE id=ANY($1::int[]) AND onec_issue IS NULL ORDER BY id FOR SHARE`,[items.map(l=>l.id)]);
  check(rows.length===items.length,wrongItems);
  const prices:typeof import('./discountPrice.mts')=require('./discountPrice.mts');
  const discounts=activeDiscounts?.()||[];
  const original=new Map(previous?.map(l=>[l.id,l]));
  for(const [i,l] of items.entries()){
    const p=rows[i]!,pack=packs.get(l.id),key=[p.onec_ref,p.onec_variant,p.onec_pack,p.onec_units].join('/');
    check(l.id===p.id&&pack&&l.sku===(p.sku||'')&&l.pack===(p.pack||'')&&
      ref(p.onec_ref)&&ref(p.onec_pack)&&variant(p.onec_variant)&&positive(p.onec_units)&&p.onec_units<=1000000&&
      l.packKey===key&&[pack.item,pack.variant,pack.unit,pack.factor].join('/')===key&&
      pack.cents===Number(p.cents)&&
      (l.base>0?p.active:l.manual&&p.sku?.trim()&&![p.sku,p.name].some(v=>/архив|^\s*del[-\s]/i.test(v))),wrongItems);
    // Use the locked order revision, never an identifier or percentage
    // supplied by the editor. Newly added packages remain at list price.
    const old=original.get(l.id);
    const retained=old&&old.sku===l.sku&&old.pack===l.pack&&old.packKey===key&&prices.agreed(old as CheckoutLine&{unit:number});
    const quoted=retained||prices.quote(discounts,pack,kind!,channel!,true);
    check(l.manual?l.base===pack.cents:l.unit===quoted.cents,wrongItems);
    prices.record(l,retained||{...quoted,before:pack.cents});
    Object.assign(l,{name:p.name,brand:p.brand,price:l.unit/100});
    if(l.manual)Object.assign(l,{manualPrice:true,base_price:l.base/100});
  }
}
async function managerFor(db:Db,d:OrderDetails,actor:Actor){
  const key=d.onec_manager_id;
  const manager=await single<{name:string;manager_ref:string}>(db,`SELECT m.manager_ref,u.name FROM public.ut_managers m JOIN public.users u ON u.id=m.uid
    WHERE m.uid=$1 AND m.revision=$2 AND NOT u.is_admin AND NOT u.desk_guest
    AND u.role IN ('manager','lead_manager') FOR SHARE OF m,u`,[key,d.managerRevision]);
  check(positive(key)&&positive(d.managerRevision)&&manager&&ref(manager.manager_ref)&&
    (actor.is_admin||['lead_manager','lead','admin'].includes(actor.role)||actor.id===key),'Проверьте выбранного менеджера 1С и его привязку.');
  return manager;
}
async function receiving(db:Db,{details:d,goods,fee}:Projection,actor:Actor,env:Env,channel:Channel){
  await db.query('SELECT pg_advisory_xact_lock_shared(915345, 1)');
  const {settings,zones,checkout}=await read(db);
  check(settings.payments.includes(d.payment),wrongTerms);
  d.onecPaymentForm=settings.onecPaymentForms?.[d.payment];
  d.paymentLabel=require('../src/paymentMethods').paymentOption(settings,d.payment)[0];
  if(channel==='desk'){
    const manager=await managerFor(db,d,actor);
    d.managerName=manager.name;
    d.managerRef=manager.manager_ref;
  }
  if(d.method==='pickup'){
    const cfg=checkout!;
    cfg.pickup_points=Array.isArray(cfg.pickup_points)?cfg.pickup_points.map(s=>String(s).trim()).filter(Boolean):[];
    pickup.configure(cfg);
    const point=pickup.locations(cfg).filter(x=>x.point===d.point);
    check(point.length===1&&(['city','address','hours'] as const).every(k=>text(point[0]![k],500)===d.pickup_location![k]),
      'Пункт самовывоза изменился. Выберите его заново.');
    d.pickup_location=point[0]!;
    if(channel==='shop')check(require('./shopCity.mts').matchesPickup(d.orderWarehouse,point[0]),
      'Выберите пункт самовывоза в городе заказа.');
    if(!d.orderWarehouse&&stores.includes(d.point))d.orderWarehouse=d.point;
  }else{
    check(settings.courier&&allowedDate(settings,d.date,channel==='shop')&&(!d.interval||
      !settings.delivery?.enabled&&settings.slots.includes(d.interval)),wrongTerms);
    if(settings.delivery?.enabled){
      const {quote:q}=await require('./logisticsGeo.cts').service(env).estimate(zones,d,goods/100,{cachedOnly:true});
      check(q.matched?fee!=null:fee===null,wrongTerms);
      // Revalidate on both channels. Dates outside the timetable are requests.
      if(d.date&&!q.dates.includes(d.date))d.requestedDate=true;
      if(fee!=null){
        check(!q.belowMinimum&&fee===Math.round(q.price*100),wrongTerms);
        check(!q.warehouse||require('../src/warehouseLabel')(d.orderWarehouse)===q.warehouse,wrongTerms);
        d.route=q.route;
        d.zoneId=q.zoneId;
      }
    }else if(fee!=null){
      check(fee===Math.round(require('../src/checkoutFields').deliveryPrice(settings,'courier',goods/100)*100),wrongTerms);
    }
  }
  if(d.orderWarehouse){
    d.warehouseRef=ref(warehouseFor(d.orderWarehouse,{ONEC_PICKUP_WAREHOUSES:env.SHADOW_PICKUP_WAREHOUSES}));
    check(d.warehouseRef,'Выбранный склад не связан с 1С.');
  }
  return needsDeliveryReview(d,fee);
}
function needsDeliveryReview(d:OrderDetails,fee:number|null){
  // An unknown fee, date or source warehouse is a request for review,
  // never a zero-priced delivery or automatic dispatch to a guessed site.
  // The retail agreement has no confirmed 1C service item for delivery.
  return !d.warehouseRef||d.method==='delivery'&&(!d.date||d.requestedDate===true||fee!==0);
}

function applyBuyer(details:OrderDetails,customer:Buyer){
  Object.assign(details,{kind:customer.kind,buyerName:customer.name,buyer_phone:customer.phone});
  if(!details.recipientOther)Object.assign(details,{recipientName:customer.name,recipientPhone:customer.phone});
}
// Only the independent reconciliation worker can release a bank job
// after validating the posted document, shipment and unpaid balance.
async function holdBank(db:Db,id:number,km:string){
  await db.query(`INSERT INTO v2.queue(order_id,target,job_key,state,reason)
    VALUES($1,'bank',$2,'held','awaiting_reconciliation')`,[id,'bank/'+km]);
}
async function submit(db:Db,ctx:Submission,env:Env=process.env){
  const {session,key,channel,packages}=ctx;
  check(ref(key),'Форма заказа устарела. Откройте её заново.');
  let intake:DeskIntake|undefined;
  const result=await transaction(db,async()=>{
    if(ctx.buyer?.fresh){
      check(channel==='desk',denied);
      const added:DeskIntake=await require('./clientIntake.cts').fromOrder(db,ctx,env);
      intake=added;
      ctx={...ctx,buyer:added.customer,record:{...ctx.record,buyerSubject:'u'+added.customer.id}};
    }
    const {actor,employee,customer}=await authorize(db,ctx,env);
    const data=project(ctx);
    const {items,details,goods,fee,total}=data;
    // A lead can assign another 1C manager. Retain both their ordinary
    // author permissions and the administrator's separate audit identity.
    if(employee)details.deskEmployee=employee.id;
    if(ctx.pricing){
      const p=ctx.pricing;
      check(channel==='desk'&&p.shopPricing?.live===true&&!p.shopPricing.issued&&p.id===key&&
        p.buyerSubject==='u'+customer.id&&p.details.kind===customer.kind&&p.phone===customer.phone,wrongBuyer);
      if(p.details.orderNote)details.orderNote=text(p.details.orderNote,500);
      if(p.details.addr_note&&details.method==='delivery')details.addr_note=text(p.details.addr_note,300);
      details.priceRequestedBy=p.shopPricing.actor;
    }
    const acting=!!session.admin;
    // Fingerprint only reviewed purchase data. Preview IDs, transient lot
    // labels, tokens and synthetic checkout contacts cannot affect replay.
    const fingerprint=createHash('sha256').update(JSON.stringify([
      channel,actor.id,session.role,acting,customer,data
    ])).digest('hex');
    await lock(db);
    // Retry of the original checkout must still match its own request and
    // must never overwrite a later staff revision.
    const existing=await single<{id:number;number:string;total_cents:string|number;request_hash:string}>(db,`SELECT o.id,o.number,o.total_cents,coalesce(c.before_hash,o.request_hash) AS request_hash
      FROM v2.orders o LEFT JOIN v2.order_changes c ON c.order_id=o.id AND c.version=2 WHERE o.checkout_key=$1`,[key]);
    if(existing){
      check(existing.request_hash===fingerprint,'Эта форма уже использована для другого заказа. Откройте новую форму.');
      return {id:existing.id,number:existing.number,total_cents:Number(existing.total_cents),duplicate:true};
    }
    await catalog(db,items,packages,{activeDiscounts:ctx.activeDiscounts,kind:customer.kind,channel,previous:ctx.pricing?.items});
    const review=await receiving(db,data,employee??actor,env,channel);
    applyBuyer(details,customer);
    const state=await status(db);
    check(state.enabled&&state.lastId!==null&&state.lastId<2147483647,locked);
    // The counter is a transactional row, not nextval(). Queue failures and
    // rolled-back orders never burn numbers or leave partially visible jobs.
    const id=state.lastId+1,km=number(id);
    await db.query('UPDATE v2.order_cutover SET last_id=$1 WHERE singleton',[id]);
    await db.query(`INSERT INTO v2.orders(id,number,checkout_key,request_hash,channel,actor_id,actor_role,
      acting,user_id,kind,items,details,goods_cents,fee_cents,total_cents)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
      [id,km,key,fingerprint,channel,actor.id,session.role,acting,customer.id,customer.kind,
        JSON.stringify(items),JSON.stringify(details),goods,fee,total]);
    await require('./staffTasks.cts').orderPlaced(db,'u'+customer.id,id);
    // A shop checkout is ready for staff review, even when its delivery
    // terms already validate. Only explicit confirmation can release it.
    const hold=channel==='shop'?'manager_confirmation':review?'delivery_review':null;
    await db.query(`INSERT INTO v2.queue(order_id,target,job_key,state,reason)
      VALUES($1,'onec',$2,$3,$4)`,[id,'onec/'+km,hold?'held':'queued',hold]);
    if(details.payment==='online')await holdBank(db,id,km);
    return {id,number:km,total_cents:total,duplicate:false};
  });
  intake?.publish(ctx.archiveService);
  return result;
}
const api={managerFor,install,status,activate,heartbeat,submit,authorize,project,catalog,receiving,needsDeliveryReview,applyBuyer,holdBank};
export type Module=typeof api;
module.exports=api;
