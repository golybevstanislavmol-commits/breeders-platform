const {randomInt,randomBytes,createHmac}=require('node:crypto');
const {html}=require('./html');
const smsTemplates=require('./smsTemplates');
const base='/app/phones';
const enabled=()=>['SMSC_LOGIN','SMSC_PASSWORD','SESSION_SECRET'].every(k=>process.env[k]?.trim());
const schema=`
CREATE TABLE IF NOT EXISTS verified_phones(
 phone text PRIMARY KEY, uid integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 verified_at timestamptz NOT NULL DEFAULT now(), main boolean NOT NULL DEFAULT false);
CREATE UNIQUE INDEX IF NOT EXISTS verified_main ON verified_phones(uid) WHERE main;
CREATE TABLE IF NOT EXISTS phone_challenges(
 id serial PRIMARY KEY, uid integer REFERENCES users(id) ON DELETE CASCADE,
 phone text NOT NULL, sid text NOT NULL, ip text NOT NULL, digest text,
 attempts integer NOT NULL DEFAULT 0, created timestamptz DEFAULT now());
ALTER TABLE phone_challenges ALTER COLUMN uid DROP NOT NULL;
ALTER TABLE phone_challenges ADD COLUMN IF NOT EXISTS purpose text NOT NULL DEFAULT 'archive';
ALTER TABLE phone_challenges ADD COLUMN IF NOT EXISTS access_epoch integer;
ALTER TABLE phone_challenges ADD COLUMN IF NOT EXISTS registration_verified_at timestamptz;
`;
async function send(phone,code,purpose,request=fetch,db){
 const message=await smsTemplates.message(purpose,code,db);
 return sendMessage(phone,message,request);
}
async function sendMessage(phone,message,request=fetch){
 const body=new URLSearchParams({login:process.env.SMSC_LOGIN,psw:process.env.SMSC_PASSWORD,
  phones:phone.slice(1),mes:message,fmt:'3',charset:'utf-8'});
 if(process.env.SMSC_SENDER)body.set('sender',process.env.SMSC_SENDER);
 const r=await request('https://smsc.ru/sys/send.php',{method:'POST',body,redirect:'error',signal:AbortSignal.timeout(8000)});
 if(!r.ok)return false;
 const j=await r.json();
 return !j.error && Number(j.cnt)>0 && Number(j.id)>0;
}
const hash=s=>createHmac('sha256',process.env.SESSION_SECRET).update(s).digest('hex');
const mobile=n=>/^\+79\d{9}$/.test(n);
// Общий лимит SMSC для кабинета, регистрации и восстановления. Вызывать в транзакции.
async function smsAllowed(db,phone,uid,ip){
  await db.query('SELECT pg_advisory_xact_lock(915337)');
  await db.query("DELETE FROM phone_challenges WHERE created<now()-interval '1 day'");
  const {rows:[r]}=await db.query(`SELECT count(*) AS total,count(*) FILTER(WHERE phone=$1 OR uid=$2) AS personal,
   count(*) FILTER(WHERE ip=$3) AS network,
   count(*) FILTER(WHERE (phone=$1 OR uid=$2) AND created>now()-interval '1 minute') AS recent
   FROM phone_challenges`,[phone,uid,hash(ip)]);
  if(+r.total>=200 || +r.personal>=10 || +r.network>=30 || +r.recent)return;
  return true;
}
const history=`SELECT o.num,o.ordered::date::text AS day,o.total,o.currency,o.data->'lines' AS lines
 FROM archive_orders o LEFT JOIN archive_groups g ON g.id=o.group_id
 WHERE o.posted AND NOT (o.data ? 'redacted') AND EXISTS (SELECT 1 FROM verified_phones v JOIN archive_contacts c USING(phone)
 WHERE v.uid=$1 AND v.phone=ANY($2::text[]) AND c.disposition='customer' AND v.phone=ANY(o.phones)
 AND (o.group_id IS NULL OR g.roles->>v.phone='primary'))
 ORDER BY o.ordered DESC,o.id DESC`;
function routes(app,{auth,wrap,page,flash,normPhone,pool,inTx,deliver=send}){
 app.use(base,auth,(req,res,next)=>{
  if(!enabled())return res.sendStatus(404);
  req.session.phoneToken ||= randomBytes(24).toString('hex');
  if(req.method!=='GET' && req.body.token!==req.session.phoneToken)return res.sendStatus(403);
  next();
 });
 const open=req=>req.session.phoneProof===req.user.id && req.session.phoneUntil>Date.now();
 app.get(base,wrap(async(req,res)=>{
  const token=html`<input type="hidden" name="token" value="${req.session.phoneToken}">`;
  const uid=req.user.id, unlocked=open(req);
  const own=unlocked?(await pool.query('SELECT * FROM verified_phones WHERE uid=$1 ORDER BY main DESC,phone',[uid])).rows:[];
  const hints=unlocked?(await pool.query(`SELECT DISTINCT right(n,4) AS ending FROM archive_groups g,
    unnest(g.phones) n JOIN archive_contacts c ON c.phone=n
    WHERE $1=ANY(g.phones) AND NOT c.suspect AND c.disposition IN ('pending','customer')
    AND NOT EXISTS(SELECT FROM verified_phones WHERE phone=n)
    AND EXISTS(SELECT FROM archive_contacts WHERE phone=$1 AND disposition='customer')
    AND coalesce(g.roles->>n,'pending') IN ('pending','additional','primary')`,[req.user.phone])).rows:[];
  const orders=unlocked?(await pool.query(history,[uid,req.session.proven])).rows:[];
  page(req,res,'Мои телефоны',html`<h1 class="h1">Мои телефоны</h1>
   <section class="panel">
   ${unlocked?html`<form method="post" action="${base}/main">${token}
    <h2>Какой номер основной?</h2>
    <p>Номер для входа останется прежним. Для просмотра покупок по дополнительному номеру подтвердите его в этом сеансе.</p>
    ${own.map(p=>html`<label><input type="radio" name="phone" value="${p.phone}" ${req.session.proven.includes(p.phone)?"":"disabled"} ${p.main?'checked':''}> ${req.session.proven.includes(p.phone)?p.phone:"•• "+p.phone.slice(-4)} ${p.main?'· основной':''}</label>`)}
    ${own.length>1?html`<button class="btn-cta-s">Сохранить основной</button>`:''}</form>
    <h2>Другие ваши номера</h2>
    ${hints.length?html`<p>В общих заказах встречаются номера с окончаниями ${hints.map(h=>'•• '+h.ending).join(', ')}. Если среди них есть ваш, введите его полностью.</p>`:''}`
   :html`<p>Подтвердите номер для входа ${req.user.phone}, чтобы посмотреть старые покупки и выбрать основной телефон. Доступ откроется на 30 минут.</p>`}
   <form method="post" action="${base}/send">${token}
   ${unlocked?html`<label>Дополнительный телефон<input type="tel" name="phone" required placeholder="+7 9…"></label>`:''}
   <button class="btn-cta-s">Получить код по СМС</button></form>
   ${req.session.challenge?html`<form method="post" action="${base}/verify">${token}
   <label>Код из СМС для •• ${req.session.challenge.end} действует 5 минут
   <input required name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6"></label>
   <button class="btn-cta-s">Подтвердить</button></form>`:''}</section>
   ${unlocked?html`<section class="panel"><h2>Архив покупок · ${orders.length}</h2>
   <p>Здесь появятся заказы после проверки менеджером.</p>
   ${orders.map(o=>html`<details class="ar-entry"><summary>${o.day} · № ${o.num} · ${o.total} ${o.currency}</summary>
   ${o.lines.map(l=>html`<p>${l.name} × ${l.qty}</p>`)}</details>`)}</section>`:''}
   <a href="/app">Вернуться в кабинет</a>`);
 }));
 app.post(base+'/:action',wrap(async(req,res)=>{
  const uid=req.user.id, sid=hash(req.sessionID), anchor=req.user.phone;
  const finish=(message,ok=false)=>{flash(req,ok?'ok':'error',message);res.redirect(base)};
  const phone=open(req)?normPhone(req.body.phone):anchor;
  if(req.params.action==='main' && open(req)){
   const changed=await inTx(async db=>{
    const {rows}=await db.query('SELECT phone FROM verified_phones WHERE uid=$1 ORDER BY phone FOR UPDATE',[uid]);
    if(!req.session.proven.includes(phone) || !rows.some(p=>p.phone===phone))return false;
    await db.query('UPDATE verified_phones SET main=false WHERE uid=$1',[uid]);
    await db.query('UPDATE verified_phones SET main=true WHERE uid=$1 AND phone=$2',[uid,phone]);
    return true;
   });
   return finish(changed?'Основной номер сохранён':'Сначала подтвердите номер',changed);
  }
  if(req.params.action==='send'){
   if(!mobile(phone))return finish('Нужен российский мобильный номер');
   const code=String(randomInt(100000,1000000));
   const id=await inTx(async db=>{
    if(!await smsAllowed(db,phone,uid,req.ip))return;
    if(phone!==anchor){
     const allowed=await db.query(`SELECT FROM archive_groups WHERE $1=ANY(phones) AND $2=ANY(phones)
      AND NOT EXISTS(SELECT FROM users WHERE phone=$2)
      AND NOT EXISTS(SELECT FROM verified_phones WHERE phone=$2 AND uid<>$3)
      AND EXISTS(SELECT FROM archive_contacts WHERE phone=$1 AND disposition='customer')
      AND EXISTS(SELECT FROM archive_contacts WHERE phone=$2 AND disposition IN ('pending','customer') AND NOT suspect)
      AND coalesce(roles->>$2,'pending') IN ('pending','primary','additional')`,[anchor,phone,uid]);
     if(!allowed.rowCount)return;
    }
    await db.query("UPDATE phone_challenges SET digest=NULL WHERE uid=$1 AND purpose='archive'",[uid]);
    return (await db.query('INSERT INTO phone_challenges(uid,phone,sid,ip,digest) VALUES($1,$2,$3,$4,$5) RETURNING id',
     [uid,phone,sid,hash(req.ip),hash(sid+phone+code)])).rows[0].id;
   });
   if(!id)return finish('Проверьте номер или повторите позже. Между отправками нужна минута.');
   if(!await deliver(phone,code,'archive').catch(()=>false)){
    await pool.query('UPDATE phone_challenges SET digest=NULL WHERE id=$1',[id]);
    return finish('Не удалось отправить СМС. Попробуйте позже.');
   }
   req.session.challenge={id,end:phone.slice(-4)};
   return finish('Код отправлен',true);
  }
  if(req.params.action==='verify' && req.session.challenge){
   const verified=await inTx(async db=>{
    await db.query('SELECT pg_advisory_xact_lock(915337)');
    const {rows:[r]}=await db.query(`UPDATE phone_challenges SET attempts=attempts+1
     WHERE id=$1 AND uid=$2 AND sid=$3 AND purpose='archive' AND digest IS NOT NULL AND attempts<5
     AND created>now()-interval '5 minutes' RETURNING *`,[req.session.challenge.id,uid,sid]);
    if(!r || !/^\d{6}$/.test(req.body.code) || hash(sid+r.phone+req.body.code)!==r.digest)return;
    await db.query('UPDATE phone_challenges SET digest=NULL WHERE id=$1',[r.id]);
    if(r.phone!==anchor && !open(req))return;
    if((await db.query('SELECT FROM users WHERE phone=$1 AND id<>$2',[r.phone,uid])).rowCount)return;
    const saved=await db.query(`INSERT INTO verified_phones(phone,uid,main)
     VALUES($1,$2,NOT EXISTS(SELECT FROM verified_phones WHERE uid=$2))
     ON CONFLICT(phone) DO UPDATE SET verified_at=now() WHERE verified_phones.uid=$2`,[r.phone,uid]);
    return saved.rowCount?r.phone:null;
   });
   if(!verified)return finish('Проверьте код и срок действия. Если номер занят, обратитесь к менеджеру.');
   delete req.session.challenge;
   if(verified===anchor){req.session.proven=[];req.session.phoneProof=uid;req.session.phoneUntil=Date.now()+1800000}
   req.session.proven.push(verified);
   if(verified===anchor && req.session.checkoutAfterPhone>Date.now()){
    delete req.session.checkoutAfterPhone;
    flash(req,'ok','Телефон подтверждён. Проверьте заказ.');
    return res.redirect('/app/checkout');
   }
   return finish('Телефон подтверждён',true);
  }
  res.redirect(base);
 }));
}
module.exports={routes,schema,enabled,send,sendMessage,history,mobile,hash,smsAllowed};
