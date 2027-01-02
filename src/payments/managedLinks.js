const {randomBytes}=require('node:crypto');
const {setTimeout:wait}=require('node:timers/promises');
const {current}=require('../orderEditLocks');
const {ref}=require('../onec/identity');
const {rub}=require('../html');
const {liveForm,diagnostic}=require('./gateway');
const {check,amount,numberLink,publicLink,message,contacts}=require('./orderBill');
const {expiry,registration,verifyCallback}=require('./sberRegistration');
const {enabled,error,validCode,snapshot,ledger,last,ready,sameOrder,validateUt,received,
  balance,usable,canRenew,stateFor,ticket}=require('./orderBalance');
const {project,remember,history,notifyManagers,invalidate,saveBank}=require('./orderLedger');
const {readContents}=require('./orderContents');

// В заголовок попадает только числовая часть номера документа, без префикса и ведущих нулей.
const shortNumber=value=>typeof value==='string'
  ? /^(?:[0-9a-zа-яё]+-)?0*([1-9]\d{0,9})$/i.exec(value.trim())?.[1] : undefined;

function view(o,rows,env) {
  const l=rows.at(-1), b=balance(o,rows);
  const state=stateFor(o,l,b,env);
  return {state,total:b.total,amount:b.total,paid:b.paid,due:b.due,overpaid:b.overpaid,
    canPay:state==='pending',expires:l?.expires_at,checkedAt:l?.checked_at,paidAt:l?.paid_at};
}
async function panel(db,order,env,customer=false) {
  const o=await snapshot(db,order.id);
  const rows=await ledger(db,order.id), l=rows.at(-1);
  if (!o || !l) {
    if (!enabled(env) || !['new','confirmed','shipped'].includes(order.status) || order.cancel_request_id) return null;
    const hold=(o||order).payment_choice!=null;
    const waitingReview=hold || order.onec_review || o && (o.exchange==='error'||o.job?.shipment?.paymentConflict ||
      ready(o) && o.sber_next_try>Date.now());
    const data={state:waitingReview?'review':ready(o)?'registering':'waiting',amount:amount(order),total:amount(order)};
    if (!hold && !customer && order.details.sberNumberLink===true) data.url=numberLink(env,order.id);
    return data;
  }
  if (!l.managed || !l.public_code) return !customer && l.method_changed && !l.closed_at ? {sync:true} : null;
  const data=view(o,rows,env);
  // Адрес страницы известен с момента заказа. Переход в банк и СМС зависят от готовности оплаты.
  if (!l.method_changed && o.payment_choice==null && o.details.payment==='online' && enabled(env) && (!l.by_number || o.details.sberNumberLink===true) &&
      !l.refused && (!customer || data.canPay)) data.url=publicLink(env,l);
  if (!customer) {
    const b=balance(o,rows);
    Object.assign(data,{code:l.code,sync:data.state!=='registering' && !l.refused,
      renew:canRenew(o,l,b,env),bankPaid:b.bankPaid,utPaid:b.utPaid,
      history:rows.map(r=>({number:r.bank_number,amount:Number(r.amount_kopecks),paid:received(r),
        state:r.state || (r.failed_at?'review':'registering'),paidAt:r.paid_at,createdAt:r.created_at}))});
    if (data.canPay && data.url) Object.assign(data,{smsAt:l.sms_at,contacts:contacts(order),message:message(env,l)});
  }
  return data;
}

function managed({db,tx,env,bank,readState,verify,readPayments,syncLegacy,notify=notifyManagers,existingOnly=false}) {
  const reconciliation=existingOnly && env.LL_PAYMENT_BRIDGE &&
    require('./legacyRead.cts').reader({db,env,readState});
  const readOrder=async(c,id,lock)=>{
    const o=await snapshot(c,id,lock);
    return reconciliation ? reconciliation.project(o) : existingOnly&&o?{...o,bankOnly:true,exchange:'error'}:o;
  };
  async function inspect(o) {
    check(ready(o),error);
    if (!await verify(o,o.job)) return null;
    const id=ref(o.job.ref);
    const bankIds=(await ledger(db,o.id)).filter(r=>r.state==='paid' && r.bank_id).map(r=>r.bank_id);
    const p=validateUt((await readPayments([id],undefined,{breakdown:true,bankIds})).get(id));
    return p.closed || p.total!==amount(o) ? null : p;
  }

  // До внешнего запроса фиксируем попытку. При таймауте сверяем именно её.
  // Все попытки одного заказа сериализованы блокировкой orders и уникальным индексом.
  async function issue(id,previous,actor) {
    const initial=await snapshot(db,id);
    if (!enabled(env) || !ready(initial)) return false;
    const prior=await ledger(db,id);
    const old=prior.at(-1);
    if (old) {
      if (!old.closed_at || prior.some(r=>!r.managed || r.refused || !r.closed_at)) return false;
      if (!previous && sameOrder(initial,old) && !old.invalidated_at && old.state==='expired') return false;
      // Перед доплатой подтверждаем предыдущие поступления и окончательное
      // закрытие заменяемой попытки. Ни один запрос в банк не держит транзакцию.
      for (const r of prior) if (r.bank_id && ['paid','expired','reversed'].includes(r.state)) await sync(r);
    }
    const p=await inspect(initial);
    if (!p || !old && p.paid) return false;
    const reserved=await tx(async c=>{
      const o=await snapshot(c,id,true);
      check(ready(o) && o.job.version===initial.job.version && o.job.ref===initial.job.ref &&
        o.job.hash===initial.job.hash && o.job.number===initial.job.number && !await current(c,id),error);
      const rows=await ledger(c,id), l=rows.at(-1);
      check(l?.code===old?.code && !rows.some(r=>!r.managed || !r.closed_at),error);
      if (!l) check(!(await c.query('SELECT FROM order_payment_checks WHERE order_id=$1',[id])).rowCount,error);
      const b=balance(o,rows,p);
      if (previous) check(l?.code===previous && canRenew(o,l,b,env),error);
      if (b.unsafe || !b.due) {
        if (l) {
          await remember(c,o,p,rows);
          await project(c,o,env,p);
        }
        return null;
      }
      const code=randomBytes(16).toString('base64url');
      // Пример для одного заказа в Сбере — 00УТ-018522, 00УТ-018522/1, 00УТ-018522/2.
      const number=o.job.number+(rows.length?'/'+rows.length:'');
      const {rows:[link]}=await c.query(`INSERT INTO order_payment_links
        (code,order_id,bank_number,edit_revision,amount_kopecks,actor,expires_at,managed,order_hash,ut_ref,
          next_check,created_at,credit_kopecks,total_kopecks)
        VALUES($1,$2,$3,$4,$5,$6,$7,true,$8,$9,now()+interval '1 minute',clock_timestamp(),$10,$11) RETURNING *`,
        [code,id,number,o.edit_revision,b.due,actor,expiry(),o.job.hash,o.job.ref,b.paid,b.total]);
      if (!l) await c.query('INSERT INTO order_payment_pages(order_id,code,ut_ref,by_number) VALUES($1,$2,$3,$4)',
        [id,code,o.job.ref,o.details.sberNumberLink===true]);
      await remember(c,o,p,rows);
      const data=registration({...link,code:l?.public_code||code,buyer_email:o.buyer_email,
        by_number:l ? l.by_number : o.details.sberNumberLink===true},env);
      return {link,data};
    });
    if (!reserved) return false;
    return register(reserved);
  }

  async function register({link,data},retry=false) {
    const id=link.order_id, started=Date.now();
    let answer;
    try {
      answer=await bank.call('register',data);
      check(liveForm(answer?.formUrl,answer?.orderId));
    } catch (err) {
      const {code,reason}=diagnostic(err);
      const refused=/^[1-9]\d{0,3}$/.test(code);
      console.warn('sber orders register unresolved',id,code,reason,Date.now()-started+'ms');
      await tx(async c=>{
        const o=await snapshot(c,id,true);
        const saved=await c.query(`UPDATE order_payment_links SET failed_at=coalesce(failed_at,now()),refused=$2,
          next_check=CASE WHEN $2 THEN NULL ELSE next_check END WHERE code=$1
          AND bank_id IS NULL AND bank_state IS NULL AND closed_at IS NULL`,[link.code,refused]);
        if (!saved.rowCount) return;
        await history(c,o,'Сбер не подтвердил выдачу ссылки. Проверьте статус платежа.',true);
      });
      return false;
    }
    const issued=await tx(async c=>{
      const o=await snapshot(c,id,true);
      const l=await last(c,id);
      check(l?.code===link.code && !l.state && !l.bank_id && !l.closed_at && !l.refused,error);
      await c.query(`UPDATE order_payment_links SET form_url=$2,bank_id=$3,failed_at=NULL,bank_checked_at=clock_timestamp(),
        bank_state='pending',next_check=now()+interval '5 minutes' WHERE code=$1`,[l.code,answer.formUrl,answer.orderId]);
      const b=await project(c,o,env);
      if (o.payment_choice!=null || l.method_changed) return false;
      if (!sameOrder(o,l) || o.job?.shipment?.paymentConflict || b.unsafe || b.due!==Number(l.amount_kopecks)) {
        await invalidate(c,o,l);
        await c.query('UPDATE order_payment_links SET next_check=now() WHERE code=$1',[l.code]);
        return false;
      }
      await history(c,o,(b.paid?'Готова доплата':'Готова оплата')+' · '+l.bank_number+' · '+rub(b.due/100),l.code!==l.public_code);
      return true;
    });
    console.log('sber orders register',id,retry?'retry':'new',issued?'ready':'blocked',Date.now()-started+'ms');
    return issued;
  }

  // Только первая несостоявшаяся регистрация. Платежи, доплаты и явные отказы
  // не переоткрываем. Публичная ссылка, номер в банке и срок остаются прежними.
  function retryable(o,rows,code) {
    const l=rows[0];
    if (!ready(o) || o.onec_review || rows.length!==1 || l.code!==code || l.public_code!==code ||
        !l.managed || !sameOrder(o,l) || l.bank_number!==o.job.number || l.page_ref!==l.ut_ref ||
        !l.failed_at || l.refused || l.closed_at || l.paid_at || l.invalidated_at || l.decline_attempted_at ||
        l.bank_id || l.form_url || l.state || l.checked_at || l.sms_at || !l.retry_started_at ||
        Number(l.credit_kopecks)!==0 || Number(l.refunded_kopecks)!==0 || Number(l.amount_kopecks)!==amount(o) ||
        Date.now()-l.retry_started_at>90000 ||
        Date.now()-l.created_at<60000 || l.expires_at<=Date.now()+60000) return false;
    const b=balance(o,rows);
    return !b.unsafe && !b.paid && b.due===amount(o);
  }

  async function recover({order_id:id,code}) {
    const initial=await snapshot(db,id);
    const stop=reason=>console.warn('sber orders retry blocked',id,reason);
    if (!retryable(initial,await ledger(db,id),code)) return stop('order');
    const p=await inspect(initial);
    if (!p || p.paid || p.state!=='unpaid' || !Array.isArray(p.credits) || p.credits.length) return stop('settlement');
    try {
      await bank.call('getOrderStatusExtended',{orderNumber:initial.job.number,language:'ru'});
      return stop('bank_record_exists');
    } catch (err) {
      const verdict=diagnostic(err);
      if (verdict.code!=='5' || verdict.reason!=='order_not_found') return stop(verdict.reason);
    }
    const reserved=await tx(async c=>{
      const o=await snapshot(c,id,true);
      const rows=await ledger(c,id), l=rows[0];
      if (!enabled(env) || !retryable(o,rows,code) || o.job.version!==initial.job.version ||
          o.job.ref!==initial.job.ref || o.job.hash!==initial.job.hash || o.job.number!==initial.job.number ||
          amount(o)!==p.due || await current(c,id) ||
          (await c.query('SELECT FROM order_payment_checks WHERE order_id=$1',[id])).rowCount) return;
      await remember(c,o,p,rows);
      await history(c,o,'Повторная регистрация оплаты после сверки с 1С и Сбером · '+l.bank_number);
      return {link:l,data:registration({...l,buyer_email:o.buyer_email},env)};
    });
    if (!reserved) return stop('changed');
    return register(reserved,true);
  }

  async function sync(link,{opening=false,allowDecline=true,returning=false}={}) {
    check(link?.managed && !link.refused && (link.bank_id || link.failed_at || Date.now()-link.created_at>60000),error);
    // Пока идёт повтор, ручной опрос не должен привязать номер без URL раньше ответа register.
    check(link.bank_id || !link.retry_started_at || Date.now()-link.retry_started_at>=120000,error);
    let r=await readState(link);
    // Браузер иногда возвращается раньше подтверждения банка. Повторяем
    // только чтение статуса, до проверки 1С и открытия транзакции.
    if (returning && !link.closed_at && r.state==='pending') {
      await wait(1500);
      r=await readState(link);
    }
    if (reconciliation && !link.closed_at && link.state==='pending')
      await reconciliation.check(link.order_id,true,r);
    const before=await readOrder(db,link.order_id);
    const preflight=opening && enabled(env) && !link.closed_at && r.registered && ready(before) &&
      sameOrder(before,link) && !link.invalidated_at && !link.failed_at && link.expires_at>Date.now();
    // The cutover gateway verifies the document and its shipment only.
    // The merchant bank is the sole source of settlement for issued links.
    const fresh=preflight&&!existingOnly ? await inspect(before) : undefined;
    const confirmed=preflight&&(existingOnly ? await verify(before,before.job) : !!fresh);
    const result=await tx(async c=>{
      const o=await readOrder(c,link.order_id,true);
      const rows=await ledger(c,link.order_id);
      const l=rows.find(t=>t.code===link.code);
      check(o && l && !l.refused && l.bank_id===link.bank_id && l.state===link.state &&
        l.retry_started_at?.getTime()===link.retry_started_at?.getTime() &&
        l.checked_at?.getTime()===link.checked_at?.getTime(),error);
      const credited=await saveBank(c,o,l,r,existingOnly);
      const updated=await ledger(c,o.id), active=updated.at(-1);
      if (fresh && before.job.version===o.job.version) await remember(c,o,fresh,updated);
      const b=balance(o,updated,fresh);
      const latest=l.code===active.code;
      // После смены способа продолжаем получать статус прежней операции без её отзыва.
      const monitor=o.payment_choice!=null || active.method_changed || o.details.payment!=='online';
      const mismatch=!monitor && !active.closed_at && (!sameOrder(o,active) || o.job?.shipment?.paymentConflict===true ||
        latest && preflight && !confirmed || b.bankPaid!==Number(active.credit_kopecks) ||
        b.utPaid>0 && !b.bankPaid && !b.ambiguous || updated.some(t=>['partial','refunded'].includes(t.state)));
      if (mismatch && !existingOnly) {
        await invalidate(c,o,active);
        if (!latest) await c.query('UPDATE order_payment_links SET next_check=now() WHERE code=$1',[active.code]);
      }
      const decline=!existingOnly && !monitor && latest && allowDecline && enabled(env) && (mismatch || active.invalidated_at) &&
        r.registered && l.bank_id && !l.failed_at && !l.decline_attempted_at && !l.closed_at;
      if (decline) await c.query('UPDATE order_payment_links SET decline_attempted_at=now() WHERE code=$1',[l.code]);
      await project(c,o,env,fresh,existingOnly);
      const url=latest && !mismatch && confirmed && r.registered && usable(o,active,b,env) &&
        before.job.version===o.job.version && !await current(c,o.id) && active.form_url;
      return {o,b,credited,decline,url};
    });
    if (!existingOnly && result.credited) {
      try { await notify(result.o,result.credited,result.b); }
      catch { console.warn('sber orders notification unavailable',link.order_id); }
    }
    if (result.decline) {
      try { await bank.call('decline',{orderId:r.id}); } catch { /* Ответ проверяем чтением. */ }
      const latest=await last(db,link.order_id);
      if (latest?.code===link.code) await sync(latest,{allowDecline:false});
    }
    return result;
  }

  async function resolve(code) {
    check(validCode(code));
    return (await db.query('SELECT order_id FROM order_payment_pages WHERE code=$1',[code])).rows[0]?.order_id;
  }
  async function numberPage(number,withItems=false) {
    check(typeof number==='string' && /^[1-9]\d{0,9}$/.test(number) && Number(number)<=2147483647);
    // До первого обмена могут отсутствовать и документ УТ, и банковская попытка.
    // Без подтверждения регистрации публичный номер не разрешает никаких действий по платежу.
    const {rows:[page]}=await db.query(`SELECT o.status,o.total,o.points_used,o.cancel_request_id,
        (SELECT u.job->>'number' FROM ut_orders u WHERE u.order_id=o.id) AS ut_number,
        ${withItems ? `o.id,o.items,CASE WHEN o.details->'for_other'='true'::jsonb
          THEN o.details#>>'{buyer,phone}' ELSE o.details->>'phone' END AS buyer_phone,` : ''}
        jsonb_build_object('delivery_price',o.details->'delivery_price') AS details,
        o.details->'payment_review' AS review,o.payment_choice IS NOT NULL AS hold,
        CASE WHEN EXISTS (SELECT FROM order_payment_links l WHERE l.order_id=p.order_id
          AND l.managed AND l.ut_ref=p.ut_ref AND l.bank_id IS NOT NULL AND NOT l.refused)
          THEN p.code END AS code,
        EXISTS (SELECT FROM order_payment_links l WHERE l.order_id=o.id
          AND (l.failed_at IS NOT NULL OR l.refused)) AS failed
      FROM orders o LEFT JOIN order_payment_pages p ON p.order_id=o.id
      WHERE o.id=$1 AND (p.order_id IS NULL OR p.by_number)
        AND o.details @> '{"payment":"online","sberLink":true,"sberNumberLink":true}'::jsonb`,[number]);
    return page;
  }
  async function resolveNumber(number) {
    const page=await numberPage(number);
    return page && !page.hold && page.code || null;
  }
  // Старый returnUrl мог вернуться без фрагмента. ID банка здесь только
  // находит публичную страницу, факт оплаты по нему из браузера не принимаем.
  async function returnNumber(bankId) {
    const id=ref(bankId);
    if (!id) return null;
    const {rows}=await db.query(`SELECT l.order_id FROM order_payment_links l
      JOIN order_payment_pages p ON p.order_id=l.order_id AND p.ut_ref=l.ut_ref
      WHERE l.bank_id=$1 AND l.managed AND NOT l.refused AND p.by_number LIMIT 2`,[id]);
    if (rows.length!==1) return null;
    return String(rows[0].order_id);
  }
  async function refresh(id,opening) {
    const rows=await ledger(db,id), l=rows.at(-1);
    if (opening) {
      for (const r of rows) if (r!==l && r.bank_id && ['paid','expired','reversed'].includes(r.state)) await sync(r);
    }
    return sync(l,{opening});
  }
  async function describe(id,code,{preview=false,confirmed}={}) {
    const o=await readOrder(db,id);
    const rows=await ledger(db,id), l=rows.at(-1);
    check(o && l?.public_code===code && l.page_ref===ref(o.job?.ref));
    if (preview) check(l.by_number && o.details.sberNumberLink===true && o.details.payment==='online');
    const data=view(o,rows,env);
    if (o.payment_choice!=null || l.method_changed) data.registered=false;
    data.number=l.by_number ? String(id) : o.job.number;
    if (l.by_number) {
      data.siteNumber=String(id);
      data.utNumber=shortNumber(o.job.number);
    }
    if (data.canPay && (preview || confirmed && confirmed===l.form_url)) data.ticket=ticket(env,l,data);
    else if (data.canPay) {
      data.canPay=false;
      data.state='review';
    }
    return data;
  }
  // Предпросмотр ссылки (в том числе в мессенджере) не запускает обмен.
  // Перед переходом в банк confirm заново проверяет сумму, попытку, Сбер и 1С.
  async function previewData(number,page) {
    if (!page) return null;
    if (page.code) return describe(Number(number),page.code,{preview:true});
    if (!enabled(env)) return null;
    const state=page.status==='cancelled'?'cancelled':
      page.hold || page.failed || page.review || page.cancel_request_id || !['new','confirmed','shipped'].includes(page.status)
        ? 'review' : 'waiting';
    return {siteNumber:number,utNumber:shortNumber(page.ut_number),state,total:amount(page),registered:false,canPay:false};
  }
  async function preview(number) {
    return previewData(number,await numberPage(number));
  }
  async function contents(number,digits,ip) {
    if (typeof digits!=='string' || !/^[0-9]{4}$/.test(digits)) return {status:400};
    const page=await numberPage(number,true);
    if (!await previewData(number,page)) return {status:404};
    return readContents({db,tx,env},page,digits,ip);
  }
  async function summary(code,back=false) {
    const id=await resolve(code);
    if (!id) return null;
    let confirmed=false;
    try {
      const result=await sync(await last(db,id),{opening:true,returning:back,allowDecline:!back});
      confirmed=result.url;
    } catch { /* При недоступности банка или УТ оставляем сводку без перехода. */ }
    return describe(id,code,{confirmed});
  }

  async function confirm(code,proof) {
    const id=await resolve(code);
    check(id && enabled(env) && typeof proof==='string' && proof.length===43,error);
    const rows=await ledger(db,id), l=rows.at(-1);
    const o=await snapshot(db,id);
    check(o && o.payment_choice==null && l?.public_code===code && !l.method_changed && ticket(env,l,{total:Number(l.total_kopecks),paid:Number(l.credit_kopecks),due:Number(l.amount_kopecks)})===proof,error);
    const result=await refresh(id,true);
    return tx(async c=>{
      const currentOrder=await readOrder(c,id,true);
      const all=await ledger(c,id), active=all.at(-1);
      const b=balance(currentOrder,all);
      if (stateFor(currentOrder,active,b,env)==='paid') return {paid:true};
      check(active.code===l.code && usable(currentOrder,active,b,env) &&
        proof===ticket(env,active,b) && result.url===active.form_url &&
        currentOrder.job.version===result.o.job.version && !await current(c,id),error);
      return {redirect:active.form_url};
    });
  }

  let retryChecked=false;
  async function requestedRetry() {
    // Только по разовой команде оператора. Номер сайта, номер документа и сумма
    // должны совпасть с одной попыткой, уже существовавшей в момент команды.
    const match=/^([1-9]\d{0,9})\|([A-ZА-ЯЁ0-9-]{1,36})\|([1-9]\d{0,11})\|(\d{10})$/u.exec(env.SBER_ORDER_RETRY);
    if (!match || Number(match[1])>2147483647) return console.warn('sber orders invalid retry request');
    const [,id,number,kopecks,issued]=match;
    const {rows:[retry]}=await db.query(`UPDATE order_payment_links SET retry_started_at=clock_timestamp(),
      next_check=clock_timestamp()+interval '2 minutes'
      WHERE order_id=$1 AND bank_number=$2 AND amount_kopecks=$3 AND total_kopecks=$3
        AND retry_started_at IS NULL AND failed_at<=to_timestamp($4)
        AND to_timestamp($4) BETWEEN clock_timestamp()-interval '15 minutes' AND clock_timestamp()
        AND managed AND NOT refused AND NOT method_changed AND bank_id IS NULL AND closed_at IS NULL
        AND EXISTS (SELECT FROM orders WHERE id=$1 AND payment_choice IS NULL)
      RETURNING order_id,code`,[id,number,kopecks,issued]);
    if (!retry) return console.warn('sber orders retry skipped',id);
    return recover(retry);
  }

  let warmed=false;
  async function tick() {
    if(reconciliation&&!warmed){
      warmed=true;
      const {rows}=await db.query(`SELECT order_id FROM order_payment_links
        WHERE managed AND bank_id IS NOT NULL AND NOT refused AND closed_at IS NULL AND bank_state='pending'
          AND next_check>now()+interval '20 seconds' ORDER BY next_check LIMIT 10`);
      for(const {order_id} of rows)await reconciliation.check(order_id);
    }
    if (!existingOnly && !retryChecked && enabled(env) && env.SBER_ORDER_RETRY) {
      retryChecked=true;
      try { await requestedRetry(); }
      catch { console.warn('sber orders retry verification failed'); }
    }
    // The cutover gateway can only poll earlier issued, still open attempts.
    // Use the same atomic claim, retry window and bank verification as V1.
    const selector=existingOnly
      ? "managed AND bank_id IS NOT NULL AND NOT refused AND closed_at IS NULL AND bank_state='pending'"
      : "(managed OR method_changed AND closed_at IS NULL)";
    const due=await db.query(`UPDATE order_payment_links SET next_check=now()+interval '5 minutes'
      WHERE code IN (SELECT code FROM order_payment_links WHERE next_check<=now()
         AND ${selector}
         ORDER BY next_check LIMIT 10 FOR UPDATE SKIP LOCKED) RETURNING order_id,code,managed`);
    for (const row of due.rows) {
      try {
        if (existingOnly && !row.managed) continue;
        if (!row.managed) {
          await syncLegacy(row);
          continue;
        }
        const rows=await ledger(db,row.order_id);
        const l=rows.find(t=>t.code===row.code);
        if (existingOnly && (!l?.managed || !l.bank_id || l.closed_at || l.refused || l.state!=='pending')) continue;
        if (l?.refused) {
          await db.query('UPDATE order_payment_links SET next_check=NULL WHERE code=$1',[row.code]);
          continue;
        }
        await sync(l);
      } catch (err) {
        if (existingOnly) { console.warn('Existing payment verification deferred'); continue; }
        const {code,reason}=diagnostic(err);
        console.warn('sber orders pending status',row.order_id,code,reason);
      }
    }
    if (existingOnly || !enabled(env)) return;
    const {rows:[row]}=await db.query(`UPDATE orders SET sber_next_try=now()+interval '5 minutes' WHERE id=(
      SELECT o.id FROM orders o JOIN ut_orders u ON u.order_id=o.id
      LEFT JOIN order_payment_pages p ON p.order_id=o.id
      WHERE o.status IN ('new','confirmed','shipped') AND o.details->>'payment'='online' AND o.payment_choice IS NULL
        AND o.details->'sberLink'='true'::jsonb AND o.cancel_request_id IS NULL AND u.state='synced'
        AND u.observed_version IS NULL AND u.job->'shipment'->'paymentReady'='true'::jsonb
        AND u.job->'shipment'->'paymentConflict' IS DISTINCT FROM 'true'::jsonb
        AND (o.sber_next_try IS NULL OR o.sber_next_try<=now())
        AND p.settled_revision IS DISTINCT FROM o.edit_revision
        AND NOT EXISTS(SELECT FROM order_payment_links l WHERE l.order_id=o.id
          AND (NOT l.managed OR l.closed_at IS NULL OR l.refused))
        AND (p.order_id IS NOT NULL OR NOT EXISTS(SELECT FROM order_payment_checks pc WHERE pc.order_id=o.id))
      ORDER BY o.sber_next_try NULLS FIRST,o.id LIMIT 1 FOR UPDATE OF o SKIP LOCKED) RETURNING id`);
    if (row) {
      try { await issue(row.id); }
      catch { console.warn('sber orders awaiting verification',row.id); }
    }
  }
  return {sync,refresh,issue,tick,summary,confirm,resolveNumber,returnNumber,preview,contents,reconciliation};
}

async function callback(token,db,env=process.env) {
  const number=verifyCallback(token,env);
  if (!number) return false;
  // Уведомление о более раннем поступлении также может сообщать о возврате.
  await db.query(`UPDATE order_payment_links SET next_check=now() WHERE bank_number=$1 AND managed AND NOT refused
    AND (bank_id IS NOT NULL OR created_at<now()-interval '30 seconds')`,[number]);
  return true;
}
module.exports={managed,panel,last,ledger,callback,enabled,usable,snapshot,balance};
