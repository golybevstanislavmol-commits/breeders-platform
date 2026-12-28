'use strict';
const {pool}=require('../db');
const {inTx}=require('../db/transaction');
const {wrap}=require('../http/access');
const {page}=require('../http/pages');
const {html}=require('../html');
const audit=require('../services/v2/cutAudit');
const root='/admin/cut';
const admin=(req,res,next)=>req.user?.is_admin&&!req.kennelSub?next():res.sendStatus(403);
const stamp=d=>d.toLocaleString('ru-RU',{dateStyle:'short',timeStyle:'medium',timeZone:'Europe/Moscow'})+' МСК';
const totals=t=>html`<span>Изменено · ${t.changed}</span><span>Отсутствует · ${t.missing}</span>
  <span>Добавлено · ${t.extra}</span><span>Повторов · ${t.duplicates}</span>`;
function comparison({id,comparison:c}){
  const changed=c.rows.filter(r=>!r.matches);
  return html`<section class="panel" id="result" role="status">
    <h2>Снимок № ${id} · ${c.matches?'Расхождений нет':'Найдены расхождения'}</h2>
    ${c.legacy&&html`<p>По составу прежней версии проверено разделов · ${c.rows.length}. Новые разделы в этом снимке отсутствуют.</p>`}
    <div class="cut-counts">${totals(c.total)}</div>
    ${changed.length>0&&html`<p>Проверьте изменения до возобновления обмена. Новые заказы и платежи за время паузы тоже попадут в отчёт.</p>
      ${changed.map(r=>html`<h3>${r.label} · было ${r.count}, сейчас ${r.now}</h3><div class="cut-counts">${totals(r)}</div>`)}`}
    <details><summary>Все разделы · ${c.rows.length}</summary>
      ${c.rows.map(r=>html`<p>${r.label} · ${r.count} → ${r.now} · ${r.matches?'совпадает':'проверить'}</p>`)}
    </details></section>`;
}
async function show(req,res,result){
  const {metrics:m,cycle,history}=await audit.overview(pool);
  page(req,res,'Контроль перехода',html`<link rel="stylesheet" href="/v2Cut.css">
    <div class="cut-review"><a href="/admin/exchange">← Тестовый обмен</a>
    <h1>Контроль перехода</h1>
    ${result?.comparison&&comparison(result)}
    ${result?.status===409&&html`<p class="panel" role="alert">Сверка недоступна. Проверьте паузу, версию снимка и актуальность формы.</p>`}
    <section class="panel"><h2>До перехода на новую версию</h2>
      <div class="cut-grid">
        <p>Открытые заказы<strong>${m.open}</strong></p>
        <p>Без ответственного<strong>${m.unassigned}</strong></p>
        <p>Действующие ссылки<strong>${m.live}</strong></p>
        <p>Отрицательный баланс<strong>${m.negative}</strong></p>
      </div>
      ${Number(m.mixed)>0&&html`<p role="alert">Проверьте связь старых заказов с новым обменом. Заказов под проверкой · ${m.mixed}</p>`}
      <p>Старые заказы без ответственного назначает главный менеджер.</p>
    </section>
    <section class="panel"><h2>Сверка после восстановления</h2>
      <p>Снимок сохраняет контрольные суммы записей. Сверка показывает, что изменилось. Она не восстанавливает данные и не запускает отправку.</p>
      ${!cycle?html`<p>Приостановите передачу в 1С, создание ссылок и уведомления в разделе «Тестовый обмен».</p>`:
        history.some(r=>r.cycle===cycle)?html`<p>Снимок этой паузы уже сохранён. Можно повторять сверку.</p>`:
        html`<form method="post" action="${root}"><input type="hidden" name="cycle" value="${cycle}">
          <button class="btn" name="action" value="capture">Зафиксировать состояние</button></form>`}
      ${history.length>0&&html`<h3>Последние снимки</h3>`}
      ${history.map(r=>html`<form class="cut-row" action="${root}" method="post">
        <span>№ ${r.id} · ${stamp(r.saved_at)}</span>
        <input type="hidden" name="checkpoint" value="${r.id}">
        ${cycle&&html`<button class="btn small" name="action" value="compare">Сверить</button>`}</form>`)}
    </section></div>`);
}
module.exports=function install(app){
  app.get(root,admin,wrap((req,res)=>show(req,res)));
  app.post(root,admin,wrap(async(req,res)=>{
    const result=await inTx(db=>audit.execute(db,req.user,req.body||{})).catch(err=>{
      if(err.code==='40001')return {status:409};
      throw err;
    });
    if(result.status===303)return res.redirect(303,root);
    if(![200,409].includes(result.status))return res.sendStatus(result.status);
    res.status(result.status);
    return show(req,res,result);
  }));
};
