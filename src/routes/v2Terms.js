const {pool}=require('../db');
const {inTx}=require('../db/transaction');
const {wrap}=require('../http/access');
const {page}=require('../http/pages');
const {html}=require('../html');
const {isLead}=require('../department');
const path='/manager/terms';
const permit=(req,res,next)=>req.user?.is_admin || isLead(req.user) ? next() : res.sendStatus(403);
const text=(x,n)=>typeof x==='string' && x.length<=n ? x.trim() : '';
const number=(x,min,max)=>/^\d+$/.test(String(x))&&+x>=min&&+x<=max?+x:null;
const date=x=>typeof x==='string'&&/^20\d\d-\d\d-\d\d$/.test(x)&&!isNaN(Date.parse(x))&&new Date(x).toISOString().startsWith(x);
function parse(b){
 const title=text(b.title,100);
 const skus=text(b.skus,2500).split(/[,;\s]+/).filter(Boolean);
 const p={mode:b.mode,kind:b.kind,tier:text(b.tier,60),brand:text(b.brand,80),skus,
  combine:b.combine==='1',mix:b.mix==='1',priority:number(b.priority||0,0,999),
  min:number(b.min||0,0,9999999)*100};
 if(!title || (!skus.length&&!p.brand)||!date(b.starts)||!date(b.ends)||b.ends<b.starts||
   !['owner','breeder','all'].includes(p.kind)||p.priority==null||number(b.min||0,0,9999999)==null)return null;
 if(b.mode==='percent'){
  if(!number(b.percent,1,99))return null;
  p.bps=+b.percent*100;
 }else if(b.mode==='bundle'){
  if(!number(b.buy,1,99)||!number(b.free,1,99)||!number(b.repeat,1,999)||
      !['lowest','groups'].includes(b.method))return null;
  Object.assign(p,{buy:+b.buy,free:+b.free,method:b.method,repeat:+b.repeat});
 }else return null;
 return {params:p,title};
}
module.exports=app=>{
 app.get(path,permit,wrap(async(req,res)=>{
  const {rows}=await pool.query('SELECT *,ends::text AS until,starts::text AS since FROM v2_campaigns ORDER BY id DESC');
  page(req,res,'Акции',html`<h1>Акции</h1>
    <section class="panel"><form method="post" class="form">
      <label>Название<input name="title" required maxlength="100"></label>
      <label>Для кого<select name="kind"><option value="breeder">Заводчики</option><option value="owner">Владельцы</option><option value="all">Обе группы</option></select></label>
      <label>Уровень, если требуется<input name="tier"></label>
      <div class="two"><label>Первый день<input type="date" name="starts" required></label>
        <label>Последний день включительно<input type="date" name="ends" required></label></div>
      <p>Укажите бренд или артикулы. Если заполнены оба поля, участвуют оба списка.</p>
      <label>Бренд<input name="brand"></label><label>Артикулы через запятую<input name="skus"></label>
      <label>Сумма участвующих товаров от, ₽<input name="min" type="number" min="0" value="0"></label>
      <label>Условие<select name="mode"><option value="percent">Скидка в процентах</option><option value="bundle">Товар в подарок</option></select></label>
      <label>Скидка, %<input type="number" name="percent" min="1" max="99" value="10"></label>
      <details><summary>Настроить подарок</summary>
       <label>Купить<input type="number" name="buy" min="1" max="99" value="2"></label>
       <label>Получить бесплатно<input type="number" name="free" min="1" max="99" value="1"></label>
       <label>Максимум наборов<input type="number" name="repeat" min="1" max="999" value="99"></label>
       <label><input type="checkbox" name="mix" value="1"> Смешивать артикулы</label>
       <label>Расчёт<select name="method"><option value="lowest">Самые дешёвые во всём наборе</option>
          <option value="groups">Самый дешёвый в каждой группе от дорогих к дешёвым</option></select></label>
      </details>
      <label><input type="checkbox" name="combine" value="1"> Совмещать с другими разрешёнными акциями на другие товары</label>
      <label>Приоритет при равной выгоде<input type="number" name="priority" min="0" max="999" value="0"></label>
      <button class="btn">Добавить на стенде</button>
    </form></section>
    ${rows.map(r=>html`<section class="panel"><h2>${r.title}</h2>
      <p>${r.since} — ${r.until} · ${r.params.brand} ${r.params.skus.join(', ')} · ${r.params.bps?r.params.bps/100+'%':r.params.buy+' + '+r.params.free}</p>
      ${r.enabled?html`<form method="post"><button class="link" name="stop" value="${r.id}">Остановить</button></form>`:'Остановлена'}</section>`)}`);
 }));
 app.post(path,permit,wrap(async(req,res)=>{
  const b=req.body;
  const code=await inTx(async db=>{
   const {rowCount}=await db.query(`SELECT FROM users WHERE id=$1 AND access_epoch=$2 AND
     (is_admin OR role='lead_manager') AND NOT desk_guest FOR SHARE`,[req.user.id,req.user.access_epoch]);
   if(!rowCount)return 403;
   await db.query('SELECT pg_advisory_xact_lock(792134)');
   if(b.stop && number(b.stop,1,2147483647)){
    await db.query('UPDATE v2_campaigns SET enabled=false,version=version+1 WHERE id=$1 AND enabled',[b.stop]);
    return 303;
   }
   const rule=parse(b);
   if(!rule)return 422;
   const {rows:[{n}]}=await db.query(`SELECT count(*)::int n FROM v2_campaigns WHERE enabled AND starts<=$2 AND ends>=$1`,[b.starts,b.ends]);
   if(n>=12)return 409;
   await db.query(`INSERT INTO v2_campaigns(title,params,starts,ends,actor) VALUES($1,$2,$3,$4,$5)`,
    [rule.title,rule.params,b.starts,b.ends,req.user.id]);
   return 303;
  });
  if(code===303)return res.redirect(303,path);
  res.status(code).send(code===409?'Слишком много одновременных предложений. Остановите лишние.':'Проверьте параметры акции.');
 }));
};
