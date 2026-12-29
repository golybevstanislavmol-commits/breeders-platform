'use strict';

const {pool}=require('../db');
const {inTx}=require('../db/transaction');
const {wrap,admin}=require('../http/access');
const {page}=require('../http/pages');
const {html,rub,pts}=require('../html');
const level=require('../services/v2/level');
const {field,labels,info,check,number,midnight,parse,simulate}=require('../services/v2/levelForm');

const path='/admin/levels';
const when=d=>new Date(d).toLocaleString('ru-RU',{timeZone:'Europe/Moscow',dateStyle:'medium',timeStyle:'short'})+' МСК';
const period=m=>m?'За последние '+m+' мес.':'За всё время';
const pct=n=>(n/100).toLocaleString('ru-RU')+'%';
const handle=fn=>wrap(async (req,res)=>{
  try{await fn(req,res);}
  catch(e){
    if(!e.levelStatus) throw e;
    res.status(e.levelStatus).type('text/plain').send(e.message);
  }
});

function invitations(t,render){
  return ['owner','breeder'].map(kind=>render(require('../services/v2/led').program(t,kind),
    kind==='owner'?'Семьи':'Коллеги',kind==='owner'?'family':'colleague'));
}
const input=(name,label,value='')=>html`<label>${label}<input name="${name}" value="${value}"></label>`;
const tick=(name,label,on)=>html`<label><input type="checkbox" name="${name}" value="1" ${on?'checked':''}> ${label}</label>`;
const area=(name,label,value)=>html`<label>${label}<textarea name="${name}" rows="3">${value}</textarea></label>`;
function editor(t,i,owner){
  const choices=t.any.map(group=>Object.entries(group).map(([k,n])=>labels[k]+' '+(k==='turnover'?n/100:n)).join(' | ')).join('\n');
  return html`<details class="panel" ${i?'':'open'}>
    <summary>${i+1}. ${t.name} · начисление ${pct(t.rateBps)} · списание до ${pct(t.limitBps)}</summary>
    <div class="form">${input('name'+i,'Название уровня',t.name)}
    ${input('rate'+i,'Начисление, %',t.rateBps/100)}${input('limit'+i,'Списание до, %',t.limitBps/100)}
    ${input('offers'+i,'Акции через запятую',t.offers.join(', '))}
    <h3>${owner?'Пороги для сравнения':'Обязательные условия'}</h3>
    ${input('turnover'+i,'Оборот, ₽',(t.all.turnover||0)/100)}${input('orders'+i,'Заказы',t.all.orders||0)}
    ${!owner&&html`${level.criteria.slice(2).map(k=>input(k+i,labels[k],t.all[k]||0))}
      <p>Все отмеченные сведения должны относиться к одному питомнику.</p>
      ${level.fields.map(k=>tick(field(k,i),info[k],t.required.includes(k)))}
      ${area('choices'+i,'Альтернативы · по одной группе в строке',choices)}
      <small>В каждой строке достаточно одного из условий. Например, Оборот 100000 | Семьи 4</small>
      ${invitations(t,(r,title,g)=>html`<h3>${title}</h3>
        ${input(g+'First'+i,'Баллы за первую покупку',r.first)}
        ${input(g+'Rate'+i,'Процент с покупок',r.rateBps/100)}
        <label>Начисление процента<select name="${g}From${i}">
          <option value="1" ${r.from===1?'selected':''}>С первой покупки</option>
          <option value="2" ${r.from===2?'selected':''}>Со второй покупки</option>
        </select></label>
        ${input(g+'Months'+i,'Месяцев от первой покупки · 0 бессрочно',r.months)}`)}
      ${input('kits'+i,'Условия программы «Мой малыш»',t.kits)}`}
    </div></details>`;
}

function results(examples){
  return examples.map(({months,quotes})=>html`<section class="panel">
    <h3>${period(months)}</h3>${Object.entries(quotes).map(([metric,q])=>html`
    <h4>${{orders:'По числу заказов',turnover:'По сумме покупок',combined:'По совокупности условий'}[metric]}</h4>
    <p>${q.current.name} → ${q.tier.name} · ${pct(q.rateBps)}</p>
    <p>Спишем ${q.redeem} баллов. К оплате ${rub(q.turnover/100)}. Начислим ${q.earned} баллов.</p>
    ${q.protectedThreshold&&html`<p>Ограничили списание, чтобы сохранить повышение уровня.</p>`}
    <p>Баланс после начисления · ${pts(q.projectedBalance)}</p>`)}</section>`);
}

function settings({policy:p,version,starts_at},b={},examples=[]){
  const owner=p.kind==='owner';
  return html`<section class="iam-copy"><h1>Программа лояльности</h1>
    <nav class="iam-actions"><a href="${path}">Владельцы</a><a href="${path}?kind=breeder">Заводчики</a></nav>
    <form class="form" method="post" action="${path}">
      <input type="hidden" name="kind" value="${p.kind}"><input type="hidden" name="version" value="${version}">
      <input type="hidden" name="count" value="${p.tiers.length}">
      <section class="panel form"><h2>${owner?'Владельцы':'Заводчики'}</h2>
        <p>Версия № ${version} · с ${when(starts_at)}</p>
        ${input('months','Период в месяцах · 0 за всё время',p.months)}
        ${owner?html`<label>Повышение уровня<select name="metric">
          <option value="turnover" ${p.metric==='turnover'?'selected':''}>По сумме покупок</option>
          <option value="orders" ${p.metric==='orders'?'selected':''}>По числу заказов</option>
        </select></label>
        ${input('welcome','Приветственные баллы',p.welcome)}${input('welcomeDays','Дней до сгорания · 0 бессрочно',p.welcomeDays)}
        ${input('reviewText','Отзыв с текстом или фото',p.reviewText)}${input('reviewVideo','Видеоотзыв',p.reviewVideo)}`:
        [input('first','Минимум за первую покупку, % · 0 отключает',p.firstBps/100),
        input('colleagueWelcome','Приветственные баллы новому коллеге',p.colleagueWelcome??500)]}
        <p>Для стартового уровня укажите нулевые пороги. Списывать и получать баллы можно и за товары по акции.</p>
      </section>
      ${p.tiers.map((t,i)=>editor(t,i,owner))}
      <div class="iam-actions">
        ${p.tiers.length<30&&html`<button class="btn" name="action" value="add">Добавить уровень</button>`}
        ${p.tiers.length>1&&html`<button class="btn" name="action" value="remove">Убрать последний уровень</button>`}
      </div>
      <section class="panel form" id="calculator"><h2>Калькулятор</h2>
        ${area('history','Предыдущие покупки в ₽, по одной в строке. Можно указать дату перед суммой, например 2025-05-01 9000.',b.history??'9000')}
        ${input('amount','Товары после скидок, ₽',b.amount??1150)}
        ${input('available','Баланс баллов',b.available??500)}${input('requested','Списать баллов',b.requested??172)}
        ${!owner&&html`${level.criteria.slice(2).map(k=>input('demo'+k,labels[k],b['demo'+k]??0))}
          ${level.fields.map(k=>tick('demo'+k,info[k],b['demo'+k]==='1'))}`}
        <button class="btn" name="action" value="preview" formaction="${path}#calculator">Сравнить без сохранения</button>
        ${results(examples)}
      </section>
      <section class="panel form">
        <label>Дата начала по Москве · оставьте пустой для применения сразу<input type="date" name="starts" value="${b.starts}"></label>
        <p>Изменения не затрагивают уже выданные баллы и оформленные заказы.</p>
        <button class="btn" name="action" value="publish">Сохранить версию</button>
      </section>
    </form>
    ${!owner&&html`<form class="panel form" method="post" action="${path}/proof">
      <h2>Подтверждение документа питомника</h2>${input('site','Номер питомника')}
      <button class="btn" name="action" value="confirm">Подтвердить</button>
      <button class="btn" name="action" value="revoke">Снять подтверждение</button>
    </form>`}
  </section>`;
}

async function latest(db,kind){
  check(kind==='owner'||kind==='breeder');
  const {rows:[last]}=await db.query('SELECT id AS version,starts_at,policy FROM level_versions WHERE kind=$1 ORDER BY id DESC LIMIT 1',[kind]);
  return last;
}
async function verifyAdmin(db,user){
  const allowed=await db.query('SELECT FROM users WHERE id=$1 AND is_admin AND NOT desk_guest AND access_epoch=$2 FOR UPDATE',
    [user.id,user.access_epoch]);
  check(allowed.rowCount,'Нет доступа.',403);
}

module.exports=function routes(app){
  app.get(['/app/profile/level','/app/home/points'],handle(async (req,res)=>{
    check(req.iam?.status==='approved','Нет доступа.',403);
    const wallet=require('../v2WalletViews');
    const filter=wallet.filterKey(req.query.filter);
    const pageIndex=typeof req.query.page==='string'&&/^[1-9]\d{0,8}$/.test(req.query.page)?Number(req.query.page):1;
    const model=await inTx(async db=>{
      // One snapshot for the active role, the balance, the level and the full history.
      await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
      const {id:userId}=req.user,{kind,revision,epoch}=req.iam;
      const {rows:[member]}=await db.query(`SELECT now() AS at FROM iam_active a JOIN iam_memberships m USING(user_id,kind)
        JOIN users u ON u.id=a.user_id WHERE a.user_id=$1 AND a.kind=$2 AND m.revision=$3 AND a.epoch=$4
        AND m.status='approved' AND u.access_epoch=$5 AND u.home_closed_at IS NULL`,
        [userId,kind,revision,epoch,req.user.access_epoch]);
      check(member,'Условия доступа изменились. Откройте кабинет заново.',403);
      const account={userId,kind,now:member.at};
      const q=await level.quote(db,account);
      const ledger=await require('../services/v2/walletHistory').history(db,{...account,filter,page:pageIndex});
      const earlier=await require('./v2MemberHistory').archive(db,req,'points');
      return {q,ledger,filter,now:member.at,earlier};
    });
    page(req,res,'Баллы и уровень',html`${wallet.render(model)}${model.earlier}`);
  }));
  app.get(path,admin,handle(async (req,res)=>{
    const current=await latest(pool,req.query.kind??'owner');
    const {rows}=await pool.query(`SELECT v.id,v.starts_at,count(s.order_id) AS used FROM level_versions v
     LEFT JOIN level_spending s ON s.version_id=v.id WHERE v.kind=$1 AND v.id<$2
     GROUP BY v.id ORDER BY v.id DESC LIMIT 30`,[current.policy.kind,current.version]);
    page(req,res,'Уровни',html`<p><a href="${path}/orders?version=${current.version}">Заказы по версии № ${current.version}</a></p>
      ${settings(current)}
      ${rows.length>0&&html`<details class="panel"><summary>История условий и восстановление</summary>
      <p>Новые заказы получат выбранные условия. Существующие заказы и начисления сохранят свои правила.</p>
      ${rows.map(v=>html`<form action="${path}/restore" method="post" class="form">
        <input type="hidden" name="active" value="${current.version}"><input type="hidden" name="previous" value="${v.id}">
        <label class="check"><input type="checkbox" name="confirm" value="1" required>
        Вернуть условия № ${v.id} от ${when(v.starts_at)} · заказов по этой версии ${v.used}</label>
        <a href="${path}/orders?version=${v.id}">Проверить заказы по версии № ${v.id}</a>
        <button class="btn small">Применить к новым заказам</button></form>`)}
      </details>`}`);
  }));
  app.get(path+'/orders',admin,handle(async(req,res)=>{
    const id=number(req.query.version),before=req.query.before===undefined?null:number(req.query.before);
    check(id>0&&id<=2147483647&&(before===null||before>0&&before<=2147483647));
    const {rows:[version]}=await pool.query('SELECT kind,starts_at FROM level_versions WHERE id=$1',[id]);
    check(version,'Версия не найдена.',404);
    const {rows}=await pool.query(`SELECT o.id,o.status,o.total,o.points_used,s.created_at
      FROM level_spending s JOIN orders o ON o.id=s.order_id
      WHERE s.version_id=$1 AND ($2::int IS NULL OR o.id<$2) ORDER BY o.id DESC LIMIT 51`,[id,before]);
    page(req,res,'Заказы по версии',html`<section class="panel">
      <a href="${path}?kind=${version.kind}">Вернуться к условиям</a>
      <h1 class="h1">Версия № ${id} · ${version.kind==='owner'?'Владельцы':'Заводчики'}</h1>
      <p>Условия от ${when(version.starts_at)}. Восстановление правил не меняет эти заказы и начисления.</p>
      ${!rows.length&&html`<p>Нет заказов.</p>`}
      ${rows.slice(0,50).map(r=>html`<article><hr><h2>Заказ № ${r.id}</h2>
        <p>${when(r.created_at)} · ${rub(r.total)} · списано баллов при оформлении ${pts(r.points_used)}</p>
        ${r.status==='cancelled'?'Отменён':html`<a href="/manager/v2-orders/${r.id}">Открыть заказ</a>`}</article>`)}
      ${rows.length>50&&html`<a href="${path}/orders?version=${id}&amp;before=${rows[49].id}">Следующие заказы</a>`}
    </section>`);
  }));
  app.post(path+'/restore',admin,handle(async(req,res)=>{
    const b=req.body;
    if(b.confirm!=='1')return res.sendStatus(422);
    const result=await inTx(db=>require('../services/v2/cut').restore(db,req.user,number(b.active),number(b.previous)));
    if(result.status!==200)return res.sendStatus(result.status);
    page(req,res,'Условия восстановлены',html`<section class="panel">
      <h1>Опубликована версия № ${result.id}</h1><p>Сохранены прежние условия у ${result.unchanged} заказов.</p>
      <p><a href="${path}/orders?version=${number(b.active)}">Проверить заказы прежней версии</a></p>
      <a href="${path}?kind=${result.kind}">К настройкам</a></section>`);
  }));
  app.post(path,admin,handle(async (req,res)=>{
    const b=req.body,p=parse(b),version=number(b.version);
    if(['preview','add','remove'].includes(b.action)){
      const last=await latest(pool,p.kind);
      check(version===last.version,'Условия изменились. Обновите страницу.',409);
      return page(req,res,'Уровни',settings({...last,policy:p},b,b.action==='preview'?simulate(p,b):[]));
    }
    check(b.action==='publish');
    const start=b.starts?midnight(b.starts):null;
    check(!start||+start>Date.now(),'Выберите будущую дату или оставьте поле пустым.');
    await inTx(async db=>{
      await verifyAdmin(db,req.user);
      await db.query('SELECT pg_advisory_xact_lock(915344)');
      const last=await latest(db,p.kind);
      check(version===last.version,'Условия изменились. Обновите страницу.',409);
      const result=await db.query(`INSERT INTO level_versions(kind,starts_at,policy,actor)
        VALUES($1,coalesce($2::timestamptz,clock_timestamp()),$3,$4) ON CONFLICT DO NOTHING`,
        [p.kind,start,p,req.user.id]);
      check(result.rowCount,'На эту дату уже назначена версия.',409);
    });
    res.redirect(303,path+'?kind='+p.kind);
  }));
  app.post(path+'/proof',admin,handle(async (req,res)=>{
    const site=number(req.body.site);
    check(site>0&&site<=2147483647&&['confirm','revoke'].includes(req.body.action));
    await inTx(async db=>{
      await verifyAdmin(db,req.user);
      check((await db.query('SELECT FROM kennel_sites WHERE id=$1 FOR UPDATE',[site])).rowCount,'Питомник не найден.',404);
      if(req.body.action==='confirm'){
        await db.query('INSERT INTO level_kennel_proofs(kennel_id,checked_by) VALUES ($1,$2) ON CONFLICT DO NOTHING',[site,req.user.id]);
      }else await db.query('DELETE FROM level_kennel_proofs WHERE kennel_id=$1',[site]);
    });
    res.redirect(303,path+'?kind=breeder');
  }));
};
