'use strict';

const {randomBytes}=require('node:crypto');
const {admin,auth,wrap}=require('../http/access');
const {page,flash}=require('../http/pages');
const {pool}=require('../db');
const {inTx}=require('../db/transaction');
const {html}=require('../html');
const {validDay,moscowDay}=require('../delivery/runs');
const {validOnecForm}=require('../paymentMethods');
const {ref}=require('../onec/identity');
const {positiveInt}=require('../services/v2/iamShop');
const ship=require('../services/v2/ship');
const {one,text,clean}=ship;
const views=require('../v2ShipViews');

function check(ok,message='Проверьте заполнение полей.',status=422){
  if(!ok) throw Object.assign(Error(message),{shipStatus:status});
}
async function saveAddressBook(db,{body:b,user,iam}){
  const id=user.id;
  check(await one(db,`SELECT u.id FROM users u JOIN iam_active a ON a.user_id=u.id
    JOIN iam_memberships m ON m.user_id=u.id AND m.kind=a.kind
    WHERE u.id=$1 AND u.access_epoch=$2 AND a.kind=$3 AND a.epoch=$4 AND m.status='approved'
    AND m.revision=$5 FOR UPDATE OF u,a,m`,[id,user.access_epoch,iam.kind,iam.epoch,iam.revision]),'Обновите страницу.',409);
  const row=positiveInt(b.id);
  if(b.action==='address'||b.action==='update'){
    const kennelId=positiveInt(b.kennelId);
    if(b.kennelId) check(iam.kind==='breeder'&&kennelId&&
      await one(db,'SELECT id FROM kennel_sites WHERE id=$1 AND user_id=$2 FOR SHARE',[kennelId,id]));
    const note=clean(b.note);
    check(!note||text(note,500));
    const original=b.action==='update'&&await one(db,'SELECT * FROM user_addresses WHERE id=$1 AND user_id=$2 FOR UPDATE',[row,id]);
    if(b.action==='update')check(original,'Адрес недоступен.',404);
    if(original)check(ship.addressStamp(original)===b.stamp,'Адрес изменился. Обновите страницу.',409);
    const address=Object.fromEntries(Object.keys(ship.addressFields).map(k=>[k,clean(b[k]??original?.[k])]));
    const label=clean(b.label??original?.label);
    check(!label||text(label,80));
    check(address.city&&address.street.length>=3&&Object.entries(ship.addressFields).every(([k,n])=>!address[k]||text(address[k],n)));
    if(original){
      const duplicate=await one(db,`SELECT id FROM user_addresses WHERE user_id=$1 AND id<>$2 AND
        lower(city)=lower($3) AND lower(street)=lower($4) AND lower(flat)=lower($5)
        AND lower(entrance)=lower($6) AND lower(floor)=lower($7) AND lower(intercom)=lower($8)`,
        [id,row,...Object.values(address)]);
      check(!duplicate,'Такой адрес уже сохранён.');
      await require('../services/addresses').saveAddress(db,id,{type:'update',id:row,a:{...address,label,note}});
    }
    const addressId=await ship.saveAddress(db,id,iam.kind,address,note,b.main==='1',kennelId);
    if(!original)await db.query("UPDATE user_addresses SET note=$1,label=coalesce(nullif($2,''),label) WHERE id=$3 AND user_id=$4",[note,label,addressId,id]);
  }else if(b.action==='removeAddress'){
    const old=await one(db,'SELECT * FROM user_addresses WHERE id=$1 AND user_id=$2 FOR UPDATE',[row,id]);
    check(old,'Адрес недоступен.',404);
    check(b.confirm==='1'&&ship.addressStamp(old)===b.stamp,'Проверьте адрес и подтвердите удаление.',409);
    await db.query('DELETE FROM user_addresses WHERE id=$1 AND user_id=$2',[row,id]);
  }else if(b.action==='contact'){
    check(Object.hasOwn(ship.contactsList,b.contact));
    await db.query(`INSERT INTO ship_preferences(user_id,kind,contact) VALUES($1,$2,$3)
      ON CONFLICT(user_id,kind) DO UPDATE SET contact=EXCLUDED.contact`,[id,iam.kind,b.contact]);
  }else if(b.action==='recipient'){
    const name=clean(b.recipientName),number=ship.phone(clean(b.recipientPhone));
    check(text(name,120)&&number);
    await ship.rememberRecipient(db,id,name,number);
  }else if(b.action==='forget'){
    check((await db.query('DELETE FROM ship_recipients WHERE user_id=$1 AND id=$2',[id,row])).rowCount);
  }else check(false);
}

async function configure(db,{user,body:b}){
  check(await one(db,'SELECT id FROM users WHERE id=$1 AND is_admin AND access_epoch=$2 FOR SHARE',
    [user.id,user.access_epoch]),'Нет доступа.',403);
  const {revision}=await one(db,'SELECT revision FROM ship_rules FOR UPDATE');
  check(b.revision==null||b.revision===String(revision),'Настройки изменились. Обновите страницу.',409);
  if(b.action==='payment'){
    const receipt=b.receipt==='1';
    const key=b.key||'custom_'+(receipt?'r_':'p_')+randomBytes(8).toString('hex');
    const label=clean(b.label),hint=clean(b.hint);
    check(text(label,80)&&(!hint||text(hint,180))&&validOnecForm(b.form));
    check(key!=='online'||!receipt,'Оплата по ссылке не принимается при получении.');
    if(b.key) check(await one(db,'SELECT key FROM ship_payments WHERE key=$1',[key]));
    const rows=await ship.list(db,'SELECT * FROM ship_payments WHERE key<>$1',[key]);
    check(!rows.some(p=>p.label.toLowerCase()===label.toLowerCase()),'Способ с таким названием уже есть.');
    for(const kind of ['owner','breeder']) check(b[kind]==='1'||rows.some(p=>p[kind]),'Оставьте каждой группе способ оплаты.');
    await db.query(`INSERT INTO ship_payments(key,label,hint,receipt,form,breeder,owner)
      VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(key) DO UPDATE SET label=$2,hint=$3,receipt=$4,form=$5,breeder=$6,owner=$7`,
      [key,label,hint,receipt,b.form,b.breeder==='1',b.owner==='1']);
  }else if(b.action==='point'){
    const city=clean(b.city),address=clean(b.address),hours=clean(b.hours);
    check(text(city,120)&&text(address,250)&&text(hours,120)&&(!b.warehouse||ref(b.warehouse)));
    if(b.point) check(await one(db,'SELECT point FROM ship_points WHERE point=$1',[b.point]));
    await db.query(`INSERT INTO ship_points(point,city,address,hours,warehouse,enabled) VALUES($1,$2,$3,$4,$5,$6)
      ON CONFLICT(point) DO UPDATE SET city=$2,address=$3,hours=$4,warehouse=$5,enabled=$6`,
      [b.point||randomBytes(8).toString('hex'),city,address,hours,ref(b.warehouse),b.enabled==='1']);
  }else if(b.action==='run'){
    const interval=clean(b.interval).replace(/\s*[-—–]\s*/,'–');
    check(!interval||(/^([01]\d|2[0-3]):[0-5]\d–([01]\d|2[0-3]):[0-5]\d$/.test(interval)&&interval.slice(0,5)<interval.slice(-5)));
    check(validDay(b.date)&&b.date>=moscowDay()&&(await ship.settings(db)).config.zones.some(z=>z.id===b.zone&&z.active));
    await db.query(`INSERT INTO ship_runs(zone,day,slot,is_full) VALUES($1,$2,$3,$4)
      ON CONFLICT(zone,day) DO UPDATE SET slot=$3,is_full=$4`,[b.zone,b.date,interval,b.full==='1']);
  }else check(false);
  await db.query('UPDATE ship_rules SET revision=revision+1,actor=$1,updated_at=now()',[user.id]);
}
function change(fn){
  return wrap(async(req,res)=>{
    try{
      await inTx(db=>fn(db,req));
      flash(req,'ok','Изменения сохранены.');
      res.redirect(303,req.path);
    }catch(e){
      if(!e.shipStatus) throw e;
      res.status(e.shipStatus);
      page(req,res,'Проверьте данные',html`<section class="panel"><p>${e.message}</p><a href="${req.path}">Вернуться</a></section>`);
    }
  });
}
module.exports=function register(app){
  const path='/app/checkout/addresses';
  app.get(path,auth,wrap(async(req,res)=>{
    page(req,res,'Контакты и адреса',views.addressBook(await ship.book(pool,req.user.id,req.iam.kind)));
  }));
  app.post(path,auth,change(saveAddressBook));
  const suggest=staff=>wrap(async(req,res)=>{
    if(staff?!req.user.is_admin&&!require('../department').isStaff(req.user):req.iam?.status!=='approved')return res.sendStatus(403);
    if(!req.body||Object.keys(req.body).some(k=>!['city','street'].includes(k)||
      typeof req.body[k]!=='string'||req.body[k].length>ship.addressFields[k]||req.body[k].includes('\0')))return res.sendStatus(422);
    res.json(await require('../services/v2/shipHints').hints(pool,staff?{body:req.body}:req));
  });
  app.post('/app/checkout/addresses/suggest',auth,suggest(false));
  app.post('/manager/v2-orders/addresses/suggest',auth,suggest(true));
  app.get('/admin/shipping',admin,wrap(async(req,res)=>{
    page(req,res,'Получение и оплата',views.admin(await ship.settings(pool)));
  }));
  app.post('/admin/shipping',admin,change(configure));
};
