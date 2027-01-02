'use strict';
import type { Row, Fields, Session, Store, Product, Snapshot } from './serverTypes.cts';
const {randomUUID,createHash}: typeof import('node:crypto')=require('node:crypto');
const {clientForForm}=require('../src/deskForm');
const {SORTS}=require('../src/catalog');
const rules=require('./checkoutTerms.mts');
const {moscowDay,validDay}=require('../src/delivery/runs');
const {deskPrice:price}=require('./purchaseRules.mts');
const {normalize}=require('./phoneRules.mts');
const {readAddressLabel,addressKey}:typeof import('./shopAddresses.mts')=require('./shopAddresses.mts');
const lookup=require('./deskLookup.cts');
const deskDefaults=require('./deskDefaults.mts');
const {frame,base}=require('./v2Checkout.cts');

async function optionsFor(desk: Row){
  const options=await desk.options({form:true});
  return options.settings?options:{...options,settings:await desk.terms?.settings()};
}
const stamp=(value: unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('base64url');
const writer=(session: Session)=>stamp([session.token,session.role,session.employee?.id??session.identity?.id,session.admin?.id]);

// A reopened form must match the authorized revision and writer even if
// the encrypted session carried the edit through a process restart.
function openDraft(session: Session,entry: Row,repeat: Row | null,client: Row | null){
  entry.writer=writer(session);
  const source=entry.change?.source||'trial';
  const revision=entry.draftRevision=stamp([entry.writer,source,entry.repeat,entry.editVersion,entry.change?.origin,
    entry.subject,client?.phone,entry.fixed,entry.actor,entry.pickup.map((p: Row)=>[p.point,p.city,p.address])]);
  let draft;
  for(const old of session.forms!.values()){
    if(!old.draftRevision||old.repeat!==entry.repeat||(old.change?.source||'trial')!==source)continue;
    if(old.draftRevision===revision&&!old.done&&require('./sessions.mts').currentDraft(old.draft)&&repeat?.restoreLines){
      entry.draft=old.draft;
      draft={...old.draft,lines:repeat.restoreLines(old.draft.lines)};
    }
    // The next editor owns autosave. A delayed request from a closed tab
    // must not replace a newer snapshot or recreate a discarded one.
    delete old.draft;
    delete old.draftRevision;
  }
  return {revision,draft};
}
function editDraft(session: Session,b: Fields){
  const entry=session.forms?.get(b.key||'');
  if(entry?.writer&&!entry.done&&!entry.draftRevision&&entry.writer===writer(session)&&b.token===session.token)
    return {error:'Заказ открыт в другой вкладке. В этой вкладке сохраните правки вручную.',lockLost:true};
  if(!entry?.editVersion||entry.done||!entry.draftRevision||entry.draftRevision!==b.revision||
    String(entry.editVersion)!==b.version||entry.writer!==writer(session)||!session.token||session.token!==b.token)
    return {error:'Форма устарела. Откройте заказ заново.',lockLost:true};
  if(b.op==='discard'&&!entry.pending){
    session.forms!.delete(b.key!);
    session.saveDrafts?.();
    return {ok:true};
  }
  const parsed=b.op==='draft'&&require('../src/orderDraft').parse(b);
  if(!parsed)return {error:'Проверьте поля черновика.',invalidDraft:true};
  if(entry.seq>=Number(b.seq))return {savedAt:entry.draft.savedAt};
  const {manager='',address=''}=JSON.parse(b.draft!);
  if(typeof manager!=='string'||manager&&!/^\d{1,15}:\d{1,15}$/.test(manager)||
    typeof address!=='string'||address.length>520||/[\0\ud800-\udfff]/u.test(address))
    return {error:'Проверьте поля черновика.',invalidDraft:true};
  if(!entry.actor)parsed.fields.order_manager=manager;
  if(entry.fixed?.payment)delete parsed.fields.payment;
  if(entry.fixed?.method)delete parsed.fields.method;
  if(entry.fixed?.warehouse)delete parsed.fields.orderWarehouse;
  if(entry.fixed?.point)delete parsed.fields.point;
  entry.seq=Number(b.seq);
  entry.draft={...parsed,address,savedAt:Date.now()};
  session.saveDrafts?.();
  entry.flushed=b.final==='1';
  if(entry.flushed)entry.finishDraft?.();
  return {savedAt:entry.draft.savedAt};
}
function page(options: Row,session: Session,client: Row | null=null,repeat: Row | null=null,discounts=options.discounts){
  const key=randomUUID();
  session.forms??=new Map();
  const pickup=options.pickup||[];
  const settings=options.settings;
  const managers=options.managers||[];
  const own=managers.find((m: Row)=>m.id&&m.id===Number(session.employee?.id??session.identity?.id));
  const changing=repeat?.editVersion;
  if(!changing&&repeat?.lines&&discounts?.length)
    repeat={...repeat,lines:repeat.lines.map((l: Row)=>({...l,p:lookup.withDiscounts(l.p,discounts)}))};
  const change=repeat?.change,d=repeat?.details;
  const assigned=change&&change.source!=='trial'&&Number(d.onec_manager_id);
  const pinned=assigned?managers.find((m: Row)=>m.id===assigned)||{name:d.managerName||'Привязка недоступна'}:
    deskDefaults.pin(session,own);
  const working=change?change.source!=='trial'||!!repeat!.pricing:!!options.working&&!changing;
  const priceEdit=change?.source==='trial'&&repeat!.priceEdit===true;
  const defaults=changing||pinned?.unlinked?null:options.defaults;
  const actorId=pinned?.id??(changing?repeat!.details.onec_manager_id:defaults?.manager?.id??own?.id);
  const itemsOnly=change?.source==='ledger'&&change.linked===true;
  // Only a posted V2 courier order carries its original delivery terms.
  // Bind them to this authorized revision, never to draft or form values.
  const delivery=itemsOnly&&d.method==='courier'?{feeCents:d.feeCents,date:d.date||'',slot:d.slot||''}:undefined;
  const fixed=change&&{delivery,profileSubject:repeat!.profileSubject,kind:d.kind,payment:d.payment,paymentLabel:d.paymentLabel,onecPaymentForm:d.onecPaymentForm,
    manager:assigned,kennel:d.kennel,method:change.linked&&d.method,
    point:change.linked&&d.method==='pickup'&&d.point,warehouse:change.linked&&d.orderWarehouse};
  const entry: Row={pickup,settings,repeat:repeat?.id,application:repeat?.application,editVersion:changing,agreed:changing?repeat!.agreed:undefined,subject:repeat&&client?.subject,
    actor:pinned?.value,bindingError:pinned?.unlinked&&pinned.name,change,fixed,priceEdit,prepared:options.prepared===true};
  if(d?.method==='courier'&&d.addr?.addr_label)
    entry.namedAddress={key:addressKey(d.addr),label:d.addr.addr_label,other:!!d.for_other};
  // The existing guest application posts only the buyer and the selected
  // packs. Pin the original document and phone to the server-side form.
  if(repeat&&client?.pending)entry.pendingRepeatPhone=client.phone;
  else if(repeat&&client?.subject?.startsWith('c')&&!client.profileSubject)
    entry.contactPhone=client.phone;
  const autosave=changing&&openDraft(session,entry,repeat,client);
  if(session.forms.size>=30)session.forms.delete(session.forms.keys().next().value!);
  session.forms.set(key,entry);
  const cfg={courier:true,slots:[],payments:['qr_cash','online'],...settings,
    ...(delivery&&{delivery:undefined,courier_price:delivery.feeCents/100,free_from:null,
      courier_note:'Дата и стоимость доставки закреплены за заказом.',slots:delivery.slot?[delivery.slot]:[]}),
    shadow:{...options,working,pinned,changing,priceEdit,autosave,defaults,remember:defaults?.first&&!repeat,itemsOnly},
    pickup:!!pickup.length,pickup_points:pickup.map((p: Row)=>p.point),pickup_locations:pickup.map((p: Row)=>({...p,enabled:true}))};
  if(!cfg.pickup)cfg.courier=true;
  return frame({token:session.token,formKey:key,cfg,managers,actorId,client:clientForForm(client),repeat,
    rules,sorts:SORTS,highlights:(options.filterHighlights||[]).join(' ')},session.role);
}
function compose(snapshot: Snapshot,b: Row,draft: boolean,discounts: Row | null,kind: string,agreed: Row | null){
  let lines;
  try{lines=JSON.parse(b.lines)}catch{}
  if(!Array.isArray(lines)||!lines.length||lines.length>100||
     !lines.every(l=>Number.isSafeInteger(l?.id)&&Number.isInteger(l.qty)&&l.qty>0&&l.qty<=999)||
     new Set(lines.map(l=>l.id)).size!==lines.length)return {error:'Проверьте состав заказа и количество упаковок.'};
  const catalog=new Map<number, Row>(lookup.catalog(snapshot).map((p: Row)=>[p.id,p]));
  const fields: Fields={},items: Row[]=[],overrides=[];
  let expectedCents=0;
  for(const l of lines){
    const {id,qty}=l,p=catalog.get(id);
    if(!p||(p.sku||'')!==(l.sku||''))return {error:'Фасовка изменилась. Подберите товар заново.',productChange:{id,price:null}};
    if(draft){
      items.push({id,qty,sku:p.sku,name:p.name,pack:p.pack});
      continue;
    }
    const manual=p.manualPrice||l.customPrice!=null;
    const saved=agreed?.get(id);
    if(saved&&(p.sku!==saved.sku||p.pack!==saved.pack))return {error:'Фасовка изменилась. Откройте заказ заново.'};
    const quote=saved||lookup.priceFor(p,discounts,kind),base=Math.round(p.price*100);
    if(l.price!==p.price||!manual&&(l.discountPercent??0)!==quote.percent){
      const {discountRates}=lookup.withDiscounts(p,discounts);
      return {error:'Цена изменилась. Проверьте состав.',productChange:{id,price:p.price,...(discountRates&&{discountRates})}};
    }
    let cents=quote.cents;
    if(manual){
      const amount=price(l.customPrice);
      if(!amount)return {error:'Назначьте цену за упаковку · '+p.sku};
      cents=Math.round(amount*100);
      if(p.manualPrice)fields['manual_'+id]=String(amount);
      else overrides.push({id,from:base,to:cents,manual:true});
    }else if(quote.percent||base!==cents)overrides.push({id,from:base,to:cents,
      before:quote.before??base,percent:quote.percent,campaignId:quote.campaignId,packKey:saved?.packKey});
    fields['qty_'+id]=String(qty);
    expectedCents+=cents*qty;
    items.push({id,qty,sku:p.sku,price:p.price,seriesChoice:l.seriesChoice,
      manualRemainder:b['remainder_'+id]});
  }
  if(!Number.isSafeInteger(expectedCents)||expectedCents>=1e14)return {error:'Проверьте итоговую сумму.'};
  return {items,fields,expectedCents,overrides};
}
async function order({b,session,sid,store,desk,snapshot,checkout,archiveService,discounts,orderAccess,orders}: { b: Fields; session: Session; sid: string; store: Store; desk: Row; snapshot: Snapshot; checkout: Row; archiveService: Row; discounts: Row; orderAccess: Row; orders: Row }){
  const entry=session.forms?.get(b.key||'');
  if(!entry)return {error:'Обновите форму заказа.'};
  const source=b.repeat_id??(entry.pendingRepeatPhone?entry.repeat:'');
  if((entry.repeat||'')!==source||entry.repeat&&b.subject!==entry.subject)
    return {error:'Проверьте покупателя и исходный заказ.'};
  if(entry.change){
    const fixed=entry.fixed;
    if(!entry.editVersion||!entry.repeat||!entry.subject||b.subject==='new'||!fixed?.payment||
       (b.payment!=null&&b.payment!==fixed.payment))
      return {error:'Измените способ оплаты отдельно в карточке заказа.'};
    if(fixed.manager&&!entry.actor)return {error:'Проверьте привязку менеджера 1С в карточке заказа.'};
    if(fixed.method&&fixed.method!==b.method||fixed.warehouse&&b.orderWarehouse!=null&&b.orderWarehouse!==fixed.warehouse)
      return {error:'Склад и способ получения закреплены за заказом.'};
    // Disabled controls are not submitted. Read the originals from this
    // form's server-side revision, including when the user edits as admin.
    b={...b,payment:fixed.payment,orderWarehouse:fixed.warehouse||b.orderWarehouse,
      kennel_names:b.kennel_names??fixed.kennel};
  }
  if(b.expected_offer||b.points&&b.points!=='0'||b.redeem&&b.redeem!=='0')return {error:'Обновите форму заказа.'};
  let selected;
  if(b.subject==='new'){
    const phone=normalize(b.phone),name=typeof b.name==='string'&&b.name.trim();
    if(!phone)return {error:'Проверьте телефон покупателя. Введите 10 цифр после +7.'};
    if(!name||name.length>120||/[\p{Cc}\p{Cf}]/u.test(b.name!))return {error:'Укажите имя и фамилию покупателя.'};
    if(!require('./roles.mts').shopper(b.kind))return {error:'Выберите тип клиента.'};
    const raw=b.kind==='owner'?'':b.kennel_names??'';
    const kennel=typeof raw==='string'&&require('../src/services/clientLabels').kennels(raw).join('; ');
    if(typeof raw!=='string'||raw.length>150||kennel.length>150||/[\p{Cc}\p{Cf}]/u.test(raw)||raw.trim()&&!kennel)
      return {error:'Укажите названия питомников через точку с запятой, всего до 150 символов.'};
    if((await lookup.clients(store,{phone},desk.buyers)).conflict)
      return {error:'Этот телефон уже есть в базе. Выберите существующего клиента.',phoneConflict:true};
    b={...b,kennel_names:kennel};
    selected={subject:'new',buyer:{id:null,fresh:true,kind:b.kind,name,phone,city:''}};
  }else selected=await lookup.resolveBuyer(store,b.subject,desk.buyers,b.name);
  if(entry.contactPhone){
    const index=archiveService?.current();
    const fromArchive=/^[ad]\d+$/.test(entry.repeat);
    if(selected?.pending||selected?.subject!==entry.subject||selected.buyer?.phone!==entry.contactPhone||
       'c'+selected.buyer.contactId!==entry.subject||
       fromArchive&&require('./staffOrder.mts').contactFor(index,index?.byId.get(entry.repeat))?.subject!==entry.subject)
      return {error:'Данные покупателя изменились. Откройте исходный заказ заново.'};
  }
  if(entry.pendingRepeatPhone){
    const index=archiveService?.current();
    const contact=require('./staffOrder.mts').contactFor(index,index?.byId.get(entry.repeat));
    if(!selected?.pending||selected.subject!==entry.subject||selected.buyer?.id||
       selected.buyer?.phone!==entry.pendingRepeatPhone||contact?.subject!==entry.subject||contact.phone!==entry.pendingRepeatPhone)
      return {error:'Данные покупателя изменились. Откройте исходный заказ заново.'};
  }
  if(entry.application){
    const profile=selected?.buyer?.contactId?'c'+selected.buyer.contactId:'u'+selected?.buyer?.id;
    if(!selected||selected.pending||(selected.subject||profile)!==entry.subject||
       entry.application.profile!==profile||selected.buyer?.phone!==entry.application.phone)
      return {error:'Профиль покупателя изменился. Проверьте одобрение и основной телефон клиента.'};
  }
  // Repeats use today's rates. Editing an existing order keeps its agreed prices.
  const composed=compose(snapshot,b,selected?.pending,entry.editVersion?null:discounts,selected?.buyer?.kind,entry.agreed);
  if('error' in composed)return composed;
  const {items,fields,expectedCents,overrides}=composed;
  if((b.kennel_names||'').length>150)return {error:'Сократите название питомника.'};
  if(selected?.pending){
    if((entry.repeat&&!entry.pendingRepeatPhone)||b.method||b.payment||!selected.buyer?.phone||!selected.buyer?.name)return {error:'Проверьте данные заявки.'};
    return {record:{id:b.key,draft:true,buyer:selected.buyer.name,phone:selected.buyer.phone,
      buyerSubject:b.subject,kennel:b.kennel_names,items}};
  }
  if(!selected||entry.change&&selected.subject&&selected.subject!==entry.subject||
     entry.fixed?.profileSubject&&'u'+selected.buyer?.id!==entry.fixed.profileSubject)
    return {error:'Выберите клиента заново.'};
  const pickup=b.method==='pickup',date=pickup?'':b.date||'';
  const point=pickup&&/^(0|[1-9]\d{0,3})$/.test(b.point!)&&entry.pickup[+b.point!];
  if(pickup?!point:b.method!=='courier'||!b.city?.trim()||!b.street?.trim())
    return {error:'Укажите пункт самовывоза или адрес доставки.'};
  const delivery=entry.fixed?.delivery;
  if(delivery&&(date!==delivery.date||(b.slot||'')!==delivery.slot))
    return {error:'Дата и время доставки закреплены за заказом.'};
  if(date&&(!validDay(date)||!delivery&&date<moscowDay()))return {error:'Проверьте дату доставки.'};
  if(entry.fixed?.point&&point.point!==entry.fixed.point)return {error:'Пункт самовывоза закреплён за заказом.'};
  if(!entry.settings&&!['qr_cash','online'].includes(b.payment!))return {error:'Выберите способ оплаты.'};
  const actor=entry.actor;
  if(entry.bindingError)return {error:entry.bindingError};
  if(actor&&b.order_manager&&b.order_manager!==actor)return {error:'Ответственный не соответствует роли менеджера.'};
  if(!['me','other',undefined].includes(b.who))return {error:'Проверьте получателя.'};
  const previous=entry.namedAddress;
  const label=pickup?'':readAddressLabel(b.addr_label??(
    previous&&previous.other===(b.who==='other')&&previous.key===addressKey(b)?previous.label:''));
  if(label===null)return {error:'Проверьте название адреса. Допустимо до 40 символов.'};
  if((b.onec_comment||'').length>2000||(b.onec_delivery||'').length>2000)
    return {error:'Сократите комментарий до 2000 символов.'};
  Object.assign(fields,{method:pickup?'pickup':'delivery',payment:b.payment,redeem:'0',
    contact:'call',recipient:b.who==='other'?'other':'me'});
  if(fields.recipient==='other'){
    const recipientPhone=normalize(b.r_phone,true);
    if(!recipientPhone)return {error:'Проверьте телефон получателя и код страны.'};
    Object.assign(fields,{recipientName:b.r_name,recipientPhone});
  }
  if(pickup)fields.point='shadow-pickup';
  else for(const [k,,max] of require('../src/checkoutFields').ADDR_FIELDS){
    if((b[k]||'').length>max)return {error:'Проверьте длину полей адреса.'};
    fields[k]=(b[k]||'').trim();
  }
  // Only price edits of the existing Shadow order can leave stock unresolved.
  // The form version, buyer, permission and original lines are rechecked on save.
  const priceEdit=entry.priceEdit&&require('./orderChanges.cts').access({session,orderAccess,orders});
  const verified=await desk.validate({snapshot,priceEdit,orderWarehouse:b.orderWarehouse,order_manager:actor||b.order_manager,date,items,pickup:point||undefined,withTerms:!!desk.terms});
  if(verified.error)return verified;
  const terms=verified.validateTerms?await verified.validateTerms(b,expectedCents/100,entry):
    desk.terms?await desk.terms.validate(b,expectedCents/100,entry):null;
  if(terms?.error)return terms;
  if(terms)fields.payment=terms.workerPayment;
  // Keep the original checkout role. A later legacy purchase is not
  // evidence of the role used to price this particular order.
  const buyer=entry.fixed?.kind?{...selected.buyer,kind:entry.fixed.kind}:selected.buyer;
  const result=await checkout.place({snapshot,buyer,sessionID:sid,token:session.token,fields,expectedCents,overrides,
    pickup:point&&{city:point.city,address:point.address,hours:point.hours}});
  if(!result.order)return {error:result.problem||'Обновите состав заказа.'};
  const record=result.order;
  if(label)record.details.addr_label=label;
  if(fields.recipient==='other'&&record.details?.recipientPhone!==fields.recipientPhone)
    return {error:'Проверьте код страны и номер получателя.'};
  if(record.points_used||record.details?.discount||record.items.some((l: Row)=>l.gift||l.redeemed||l.discount))
    return {error:'Условия расчёта изменились. Проверьте сумму без дополнительных условий.'};
  const checked=new Map<number,Row>(verified.items.map((l: Row)=>[l.id,l]));
  if(record.items.length!==checked.size||record.items.some((l: Row)=>{
    const p=checked.get(l.id);
    return !p||p.qty!==l.qty||(p.sku||'')!==(l.sku||'');
  }))return {error:'Состав изменился. Обновите товары.'};
  for(const line of record.items){
    const {seriesChoice:choice,shortage,stockUnknown}=checked.get(line.id)!;
    if(stockUnknown){line.stockUnknown=true;delete line.shortage}
    const rate=overrides.find(r=>r.id===line.id);
    if(rate){
      if(line.unit!==rate.to||rate.packKey&&line.packKey!==rate.packKey)return {error:'Проверьте цену товара.'};
      if(rate.manual)Object.assign(line,{manual:true,manualPrice:true,base_price:rate.from/100});
    }
    require('./discountPrice.mts').record(line,rate);
    if(shortage)line.shortage=shortage;
    if(choice)line.seriesChoice=choice.map(({key,label,packs}: { key: string; label: string; packs: Row[] })=>({key,label,packs}));
    // The worker has no live inventory. Only show the checked source state.
    line.stockLabel=shortage?'Под обеспечение · '+shortage+' шт. · без резерва':choice?'Серии проверены, без резерва':null;
  }
  Object.assign(record.details,{orderWarehouse:verified.orderWarehouse,managerName:verified.manager?.name,
    onec_manager_id:verified.manager?.id,managerRevision:verified.manager?.revision,deskDate:date,
    pickup_location:point||undefined,kennel:b.kennel_names,onecNotes:{order:b.onec_comment,delivery:pickup?'':b.onec_delivery}});
  if(terms){
    const fee=terms.fee==null?null:Math.round(terms.fee*100);
    Object.assign(record.details,{point:point?.point,feeCents:fee,interval:terms.slot,payment:terms.payment,
      paymentLabel:terms.paymentLabel,onecPaymentForm:terms.onecPaymentForm,route:terms.route,
      divisionName:terms.division,routingNotice:terms.routingNotice});
    record.total=(expectedCents+(fee||0))/100;
  }
  record.id=entry.editVersion?entry.repeat:b.key;
  record.buyerSubject=selected.subject||b.subject;
  if(buyer.fresh)Object.assign(record,{phone:buyer.phone,buyer:buyer.name});
  if(entry.repeat&&!entry.editVersion)record.repeatedFrom=entry.repeat;
  return {record,buyer};
}
async function submit(ctx: Parameters<typeof order>[0] & Row){
  const {session,b,store,valid}=ctx,entry=session.forms?.get(b.key||'');
  if(!entry)return {error:'Форма устарела. Откройте заказ заново.'};
  const digest=createHash('sha256').update(JSON.stringify(b)).digest('hex');
  if(entry.digest&&digest!==entry.digest)return {error:'Эта форма уже отправлена. Откройте новый заказ.'};
  if(entry.done)return entry.done;
  if(entry.pending)return entry.pending;
  if(entry.writer&&entry.writer!==writer(session))
    return {error:'Форма устарела. Откройте заказ заново.'};
  entry.digest=digest;
  entry.pending=order(ctx).then(async result=>{
    if(!result.record)return result;
    if(!valid())return {error:'Войдите заново.'};
    if(entry.change){
      if(!ctx.revise||!result.buyer||result.record.draft||result.record.buyerSubject!==entry.subject)
        return {error:'Заказ недоступен для изменения. Откройте карточку заново.'};
      if(entry.fixed.profileSubject)result.record.buyerSubject=entry.fixed.profileSubject;
      try{
        const saved=await ctx.revise({change:entry.change,record:result.record,buyer:result.buyer});
        if(saved?.url&&!saved.error)entry.done=saved;
        return saved;
      }catch(cause){const e=cause as Error & Row;
        return {error:e.public?e.message:'Не удалось сохранить изменения. Проверьте карточку заказа.'};
      }
    }
    if(entry.prepared&&!require('./orderChanges.cts').access(ctx))
      return {error:'Режим приёма заказов изменился. Откройте форму заново.'};
    // One application can be opened in several tabs. Its checkout key is
    // issued once, independently of each tab's form key. Ordinary repeats
    // still create separate orders.
    if(entry.application){
      const repeat=require('./deskRepeat.cts');
      if(repeat.converted(store,entry.repeat,entry.application,entry.subject))
        return {error:repeat.alreadyOrdered};
      if(entry.application.orderKey)result.record.id=entry.application.orderKey;
    }
    if(!entry.prepared&&ctx.orderAccess&&ctx.orders&&!entry.editVersion&&!result.record.draft){
      try{
        const order=await ctx.orders.submit({channel:'desk',session:ctx.orderAccess,buyer:result.buyer,
          record:result.record,key:entry.application?(entry.application.orderKey||entry.repeat):b.key,snapshot:ctx.snapshot});
        entry.done={url:order.path};
        if(!entry.repeat)deskDefaults.rememberOrder(store,session,result.record);
        return entry.done;
      }catch(cause){const e=cause as Error & Row;
        return {error:e.public?e.message:'Не удалось подтвердить заказ. Проверьте список заказов и повторите попытку.',
          ...(e.phoneConflict&&{phoneConflict:true})};
      }
    }else if(entry.editVersion){
      if(!store.reviseTrial(result.record,entry.editVersion))
        return {error:'Заказ уже изменён. Откройте последнюю версию и проверьте состав.'};
    }else{
      if(result.buyer?.fresh){
        // Only a validated staff checkout in the independent V2 environment
        // may create a shared customer. Preview logins keep a private copy.
        if(entry.prepared&&ctx.orderAccess&&ctx.orders?.intake){
          try{
            const {subject}=await ctx.orders.intake.createGuest({session:ctx.orderAccess,
              buyer:result.buyer,record:result.record,key:b.key});
            result.record.buyerSubject=subject;
          }catch(cause){const e=cause as Error & Row;
            return {error:e.public?e.message:'Не удалось создать клиента. Проверьте данные и повторите попытку.',
              ...(e.phoneConflict&&{phoneConflict:true})};
          }
        }else delete result.record.buyerSubject;
      }
      const created=store.saveTrial({...result.record,reviewRole:session.role||'admin',
        ...(result.record.draft&&{orderKey:randomUUID()})});
      if(!created&&entry.application)return {error:require('./deskRepeat.cts').alreadyOrdered};
      // A submission can arrive before the first-selection request.
      if(created&&!entry.repeat)deskDefaults.rememberOrder(store,session,result.record);
    }
    entry.done={url:base+'/'+result.record.id};
    return entry.done;
  }).finally(()=>{
    delete entry.pending;
    if(!entry.done)delete entry.digest;
    else if(entry.writer){
      for(const form of session.forms!.values()){
        if(form.writer===entry.writer&&form.repeat===entry.repeat&&form.editVersion===entry.editVersion&&
          form.change?.source===entry.change?.source&&form.change?.origin===entry.change?.origin){
          delete form.draft;
          delete form.draftRevision;
        }
      }
      session.saveDrafts?.();
    }
  });
  return entry.pending;
}
// Private release checks use a fixed SKU and a public landmark. They never
// create a session, return order details, or pass a customer address to Yandex.
async function diagnostics(desk: Row,snapshot: Snapshot){
  const options=await desk.options(),result=await desk.diagnostics();
  const markup=page(options,{token:'fixture'} as Session);
  result.pickup=options.pickup.length;
  result.form=['data-shadow','id="df-client"','id="df-picker-open"','name="orderWarehouse"',
    'id="df-lots"','id="df-full-address"','name="order_manager"'].every(key=>markup.includes(key));
  const stock=await desk.stocks(snapshot);
  const list=lookup.products(snapshot,{q:'34100028'},stock).items;
  const sample=list.find((p: Product)=>p.sku==='34100028'&&p.manualPrice);
  result.manual=list.length===1&&!!sample;
  if(!sample||!options.managers.length)return result;
  result.storesChecked=0;
  result.lotChecked=false;
  result.sampleStockKnown=!!sample.store_stock;
  result.sampleWarehouses=Object.keys(sample.store_stock||{}).length;
  result.sampleWithSeries=0;
  result.samplePositive=Object.values(sample.store_stock||{}).filter(n=>Number(n)>0).length;
  result.sampleLotChecked=false;
  result.pickerChecked=0;
  for(const {id:store} of options.warehouses){
    // Compare the first page with the regular inventory read, without
    // returning the list, series, or identifiers from this private check.
    const params=new URLSearchParams({browse:'1',sort:'popular',seriesStore:store});
    const page=await lookup.productPage(snapshot,params,desk);
    const preview=page.preview;
    if(preview?.items.length===page.items.length&&preview.store===store){
      const check=await desk.inventory({ids:page.items.map((p: Row)=>p.id),store});
      if(page.items.every((p: Row)=>{
        const live=check.items.find((i: Row)=>i.id===p.id&&i.sku===p.sku);
        const shown=preview.items.find((i: Row)=>i.id===p.id&&i.sku===p.sku);
        return live&&shown&&live.store_stock?.[store]===p.store_stock?.[store]&&
          live.unknown===shown.unknown&&live.noneAvailable===shown.noneAvailable&&
          live.series.length===shown.series.length&&live.series.every((s: Row,i: number)=>
            s.label===shown.series[i].label&&s.packs===shown.series[i].packs);
      }))result.pickerChecked++;
    }
    const ids=[sample.id,...Array.from(stock as Map<number,Row>).filter(([id,s])=>s?.[store]>0&&id!==sample.id).slice(0,24).map(([id])=>id)];
    const rows=await desk.inventory({ids,store});
    if(rows.items.find((i: Row)=>i.id===sample.id)?.series.length)result.sampleWithSeries++;
    const validate=(p: Row,seriesChoice?: Row)=>desk.validate({orderWarehouse:store,order_manager:options.managers[0].value,
      items:[{id:p.id,sku:p.sku,qty:1,seriesChoice}]});
    if(rows.items.some((p: Row)=>p.id===sample.id)&&!(await validate(sample)).error)result.storesChecked++;
    const lot=rows.items.find((p: Row)=>p.tracked&&!p.unknown&&!p.stale&&p.series[0]?.packs>0);
    const target=rows.items.find((p: Row)=>p.id===sample.id&&!p.unknown&&!p.stale&&p.series[0]?.packs>0);
    const test=target||lot;
    if(test&&(!result.lotChecked||target&&!result.sampleLotChecked)){
      const verified=await validate(test,[{key:test.series[0].key,packs:1}]);
      const accepted=!!verified.items?.[0].seriesChoice?.[0].label;
      if(target)result.sampleLotChecked=accepted;
      if(accepted)result.lotChecked=true;
    }
  }
  result.registers=desk.health();
  return result;
}
async function geoCheck(suggest:typeof import('./addressHints.mts').suggest=require('./addressHints.mts').suggest,kind:'control'|'village'|'paste'='control'){
  const r=await suggest(kind==='village'?{street:'ляхово 22'}:kind==='paste'?{street:'г. Москва, Варшавское шоссе д. 94'}:{city:'Москва',street:'ул. Тверская, д. 13'},
    {interactive:true,session:{},diagnostics:true});
  const live=r.choices.filter(i=>i.source==='Яндекс Геосаджест');
  const house=live.some(i=>i.hasHouse&&(kind==='control'||(kind==='paste'?
    /варшавское.+\b94$/iu.test(i.street):/(?:^|,\s*)(?:д(?:ом)?\.?\s*)?22$/iu.test(i.street))));
  return {status:r.providerStatus,reason:r.providerReason,count:live.length,house};
}
module.exports={page,optionsFor,editDraft,submit,diagnostics,geoCheck};
