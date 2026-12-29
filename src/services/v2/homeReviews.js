'use strict';
const {html}=require('../../html');
const {spawn}=require('node:child_process');
const {one,list,check,found,positiveInt,clean,text,reviews,hide}=require('./home');
const level=require('./level');

// No user paths, URLs, original metadata or attachments are carried into the output.
async function media(file,allowVideo=false){
  if(!file)return {};
  try{
    if(allowVideo&&file.mimetype==='video/mp4'){
      const child=spawn('ffmpeg',['-nostdin','-loglevel','error','-protocol_whitelist','pipe','-f','mov','-i','pipe:0',
        '-threads','1','-map','0:v:0','-map','0:a:0?','-map_metadata','-1','-map_chapters','-1',
        '-t','60','-vf','scale=640:640:force_original_aspect_ratio=decrease:force_divisible_by=2',
        '-c:v','libx264','-threads','1','-preset','veryfast','-pix_fmt','yuv420p','-c:a','aac',
        '-f','mp4','-movflags','frag_keyframe+empty_moov','pipe:1'],{timeout:25000,stdio:['pipe','pipe','ignore']});
      const chunks=[];
      let size=0;
      child.stdout.on('data',c=>{
        size+=c.length;
        if(size>12000000)child.kill();
        else chunks.push(c);
      });
      child.stdin.on('error',()=>{});
      const status=new Promise((resolve,reject)=>{child.once('close',resolve);child.on('error',reject);});
      child.stdin.end(file.buffer);
      if(await status!==0||size<128||size>12000000)throw Error();
      return {mime:'video/mp4',media:Buffer.concat(chunks)};
    }
    const sharp=require('sharp');
    const input=sharp(file.buffer,{limitInputPixels:24000000});
    if(!['jpeg','png','webp'].includes((await input.metadata()).format))throw Error();
    return {mime:'image/webp',media:await input.rotate().resize({width:1280,height:1280,fit:'inside',withoutEnlargement:true}).webp().toBuffer()};
  }catch{check(false,'Не удалось обработать файл. Загрузите фото JPEG, PNG или WebP'+(allowVideo?' или короткое видео MP4.':'.'));}
}

async function purchased(db,uid,kind,pid){
  return !!await one(db,'SELECT FROM rep_lines WHERE uid=$1 AND kind=$2 AND pid=$3 LIMIT 1',[uid,kind,pid]);
}
const tasteOf=p=>Array.isArray(p.features)?p.features.find(x=>Array.isArray(x)&&clean(x[0]).toLowerCase()==='вкус')?.[1]||'':'';
const title=p=>[p.name,tasteOf(p),p.pack].filter(Boolean).join(' · ');
function author(name){
  const first=clean(name).split(' ')[0];
  return /^[a-zа-яё-]{1,40}$/i.test(first)?first:'Участник клуба';
}
const version=r=>html`<input type="hidden" name="revision" value="${r.revision}">`;
function checkVersion(body,r){
  check(body.revision===String(r.revision),'Отзыв изменился. Обновите страницу.',409);
}
function article(r,report=true,admin=false){
  const url=(admin?'/admin/home/reviews/':'/app/reviews/')+r.id+'/media';
  return html`<article class="panel" id="review-${r.id}"><h3>${author(r.author)} · ${r.rating} из 5</h3>
    <p>${r.taste||tasteOf(r)} ${r.pack} ${r.purchased&&' · Покупка подтверждена'}</p><p>${r.body}</p>
    ${r.mime==='video/mp4'?html`<video preload="none" controls width="260" src="${url}"></video>`:
      r.mime&&html`<img loading="lazy" width="220" alt="Фотография из отзыва" src="${url}">`}
    ${report&&html`<details><summary>Пожаловаться</summary><form method="post" action="/app/reviews" class="form">
      <input type="hidden" name="id" value="${r.id}">${version(r)}<label>Причина<textarea name="reason" maxlength="300" required></textarea></label>
      <button name="action" value="report" class="btn">Сообщить модератору</button></form></details>`}
  </article>`;
}
async function publicReviews(db,id,{taste,pack}={},viewer){
  const rows=await list(db,`SELECT r.id,r.revision,r.rating,r.body,r.purchased,r.mime,r.user_id,u.name AS author,p.pack,p.features
    FROM home_reviews r JOIN products p ON p.id=r.product_id JOIN users u ON r.user_id=u.id
    LEFT JOIN sku_content m ON m.product_id=p.id
    WHERE r.status='approved' AND u.home_closed_at IS NULL AND p.active AND (r.product_id=$1 OR m.line_id=(
      SELECT line_id FROM sku_content WHERE product_id=$1)) ORDER BY r.updated_at DESC,r.id DESC`,[id]);
  for(const row of rows)row.taste=tasteOf(row);
  const filter=(key,label,current)=>html`<label>${label}<select name="${key}"><option value="">Все</option>
    ${[...new Set(rows.map(r=>r[key]).filter(Boolean))].map(v=>html`<option ${current===v&&'selected'}>${v}</option>`)}</select></label>`;
  return html`<section id="reviews"><h2>Отзывы</h2><a href="/app/reviews?product=${id}">Оставить отзыв</a>
    ${rows.length?html`<form method="get" action="/app/product/${id}#reviews" class="form">
      ${filter('taste','Вкус',taste)}${filter('pack','Фасовка',pack)}<button class="btn">Показать</button></form>
      ${rows.filter(r=>(!taste||r.taste===taste)&&(!pack||r.pack===pack)).map(r=>article(r,r.user_id!==viewer))}`:'Пока нет отзывов.'}</section>`;
}
// Detect common address and order formats without rejecting weights or
// delivery times in ordinary feedback. Image content still needs moderation.
function privateText(body){
  const value=body.normalize().replace(/\p{Cf}/gu,'');
  const contact=/(?:\+?\d[\s()-]*){10,}|@|https?:\/\/|(?:^|\s)(?:www\.|t\.me\/|vk\.com\/)/iu;
  const order=/(?:\d{0,2}УТ|LL|ЛЛ)[- ]?\d{4,}|№\s*\d+|(?:заказ[ауе]?|адрес|ул\.|улица)\s*(?:№|\d|:|[\p{L}]{1,8}\s*[-/]\s*\d)/iu;
  const street=/(?:^|[^\p{L}])(?:ул\.|улиц[ауы]|проспект|пр-т|переулок|пер\.|пр-д|шоссе|набережная)\s*[\p{L}\d-]+(?:\s+[\p{L}\d-]+){0,4}[,\s]+(?:д(?:ом)?\.?\s*)?\d/iu;
  const house=/\p{L}{2,},\s*(?:д\.|дом)\s*\d/iu;
  return contact.test(value)||order.test(value)||street.test(value)||house.test(value);
}
async function send(db,req,attachment){
  const {body:b,user,iam}=req;
  const id=positiveInt(b.id);
  if(b.action==='report'){
    const reason=clean(b.reason);
    check(text(reason,300));
    const approved=found(await one(db,`SELECT revision FROM home_reviews
      WHERE id=$1 AND user_id<>$2 AND status='approved' FOR UPDATE`,[id,user.id]));
    checkVersion(b,approved);
    await db.query("UPDATE home_reviews SET status='reported',updated_at=now(),revision=revision+1 WHERE id=$1",[id]);
    await db.query('INSERT INTO home_reports(review_id,reporter,reason) VALUES($1,$2,$3)',[id,user.id,reason]);
    return;
  }
  const old=b.id?found(await one(db,'SELECT * FROM home_reviews WHERE id=$1 AND user_id=$2 AND kind=$3 FOR UPDATE',
    [id,user.id,iam.kind])):null;
  if(old){
    checkVersion(b,old);
    check(old.status!=='reported','Дождитесь решения модератора по жалобе.',409);
  }
  if(b.action==='hide'){
    check(old?.status==='approved');
    await db.query("UPDATE home_reviews SET status='hidden',updated_at=now(),revision=revision+1 WHERE id=$1",[id]);
    return;
  }
  const productId=positiveInt(b.productId),rating=positiveInt(b.rating),body=clean(b.body);
  check(['submit','draft'].includes(b.action)&&rating&&rating<=5&&(!old||old.product_id===productId));
  found(await one(db,'SELECT id FROM products WHERE id=$1 AND active',[productId]));
  check(body.length<=3000&&!privateText(body),
    'Уберите контакты, адрес и номер заказа из текста.');
  const file=attachment.media?attachment:b.removeMedia==='1'?{}:old;
  check(text(body,3000)||file?.media,'Добавьте текст, фотографию или видео.');
  const args=[rating,body,file?.media,file?.mime,await purchased(db,user.id,iam.kind,productId),b.action==='draft'?'draft':'pending'];
  if(old)await db.query(`UPDATE home_reviews SET rating=$1,body=$2,media=$3,mime=$4,purchased=$5,status=$6,
    updated_at=now(),reason=NULL,revision=revision+1 WHERE id=$7`,[...args,id]);
  else await db.query(`INSERT INTO home_reviews(rating,body,media,mime,purchased,status,product_id,user_id,kind)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,[...args,productId,user.id,iam.kind]);
}
async function moderate(db,actor,b){
  const id=positiveInt(b.id);
  const ref=found(await one(db,'SELECT user_id FROM home_reviews WHERE id=$1',[id]));
  found(await one(db,'SELECT id FROM users WHERE id=$1 AND home_closed_at IS NULL FOR UPDATE',[ref.user_id]));
  const r=found(await one(db,"SELECT * FROM home_reviews WHERE id=$1 AND status IN ('pending','reported') FOR UPDATE",[id]));
  checkVersion(b,r);
  const ok=b.action==='approve';
  const reason=clean(b.reason);
  check(ok||b.action==='return'&&text(reason,400),'Укажите, что исправить автору.');
  if(ok)check(!privateText(r.body),'Верните отзыв на правку. В тексте есть контакт, адрес или номер заказа.');
  const verified=await purchased(db,r.user_id,r.kind,r.product_id);
  let reward=r.reward;
  if(ok&&!reward){
    const q=await level.quote(db,{userId:r.user_id,kind:r.kind});
    const {points}=reviews({}, {owner:r.kind==='owner',purchased:verified,approved:true,
      amount:r.mime==='video/mp4'?q.reviewVideo:q.reviewText});
    // The author lock serializes moderation across both club profiles.
    if(points){
      const post=await db.query(`INSERT INTO level_lots(user_id,kind,source,amount,version_id)
        SELECT $1::integer,$2,$3::text,$4,$5 WHERE NOT EXISTS(
          SELECT FROM level_lots WHERE user_id=$1 AND source=$3)
        AND NOT EXISTS(SELECT FROM reviews old JOIN points p ON p.user_id=old.user_id
          AND p.ref_type='review' AND p.ref_id=old.id AND p.reason='review' AND p.amount>0
          WHERE old.user_id=$1 AND old.product_id=$6 AND old.status='accepted')
        ON CONFLICT DO NOTHING`,[r.user_id,r.kind,'review:'+r.product_id,points,q.version,r.product_id]);
      reward=hide({}, {awarded:!post.rowCount,approvedAgain:true,amount:points}).extraPoints;
    }
  }
  await db.query(`UPDATE home_reviews SET purchased=$2,reward=$3,status=$4,reason=$5,updated_at=now(),revision=revision+1 WHERE id=$1`,
    [id,verified,reward,ok?'approved':'returned',ok?null:reason]);
  await db.query('UPDATE home_reports SET closed_at=now() WHERE review_id=$1 AND closed_at IS NULL',[id]);
  await db.query('INSERT INTO home_history(user_id,actor,action,entity) VALUES($1,$2,$3,$4)',[r.user_id,actor.id,b.action,id]);
}
async function form(db,{user,iam,query}){
  const rows=await list(db,`SELECT r.id,r.revision,r.product_id,r.body,r.rating,r.status,r.reason,r.reward,r.mime,r.purchased,r.updated_at,
    p.name,p.pack,p.features,u.name AS author,
    (EXISTS(SELECT FROM level_lots l WHERE l.user_id=r.user_id AND l.source='review:'||r.product_id)
      OR EXISTS(SELECT FROM reviews old JOIN points q ON q.user_id=old.user_id
        AND q.ref_type='review' AND q.ref_id=old.id AND q.reason='review' AND q.amount>0
        WHERE old.user_id=r.user_id AND old.product_id=r.product_id AND old.status='accepted')) AS rewarded
    FROM home_reviews r JOIN products p ON p.id=r.product_id JOIN users u ON u.id=r.user_id
    WHERE r.user_id=$1 AND r.kind=$2 ORDER BY r.id DESC`,[user.id,iam.kind]);
  const products=await list(db,'SELECT id,name,pack,features FROM products WHERE active ORDER BY name,id');
  const submit=r=>html`<form class="form panel" method="post" enctype="multipart/form-data">
    ${r?html`${version(r)}<input type="hidden" name="productId" value="${r.product_id}"><input type="hidden" name="id" value="${r.id}">`:
      html`<label>Товар<select name="productId">${products.map(p=>html`<option value="${p.id}" ${String(p.id)===query.product&&'selected'}>${title(p)}</option>`)}</select></label>`}
    <label>Оценка от 1 до 5<input type="number" min="1" max="5" name="rating" required value="${r?.rating}"></label>
    <label>Отзыв<textarea name="body" maxlength="3000">${r?.body}</textarea></label>
    <label>Фото или видео до 60 секунд<input type="file" name="file" accept="image/jpeg,image/png,image/webp,video/mp4"></label>
    ${r?.mime&&html`<label class="check"><input type="checkbox" name="removeMedia" value="1"> Удалить файл</label>`}
    <button class="btn" name="action" value="draft">Предпросмотр</button>
    <button class="btn" name="action" value="submit">Отправить на проверку</button></form>`;
  const labels={pending:'На проверке',returned:'Нужны исправления',hidden:'Снят с публикации',approved:'Опубликован',reported:'Повторная проверка',draft:'Предпросмотр'};
  return html`<link rel="stylesheet" href="/v2HomeClub.css"><div class="home-club"><h1>Мои отзывы</h1>${rows.map(r=>html`<h2>${title(r)}</h2>${article(r,false)}
    <p>${labels[r.status]} · ${r.updated_at.toLocaleDateString('ru-RU')} ${r.reason}</p>
    ${r.reward?html`<p>Начислено ${r.reward} баллов</p>`:r.status==='approved'&&html`<p>Без начисления. ${iam.kind==='owner'&&!r.purchased?'Покупка не подтверждена.':r.rewarded?'Повторно за этот артикул баллы не начисляются.':'Баллы за этот формат сейчас не предусмотрены.'}</p>`}
    ${r.status==='approved'&&html`<form method="post"><a href="/app/product/${r.product_id}#review-${r.id}">Открыть публикацию</a>
      ${version(r)}<input type="hidden" name="id" value="${r.id}"><button class="btn" name="action" value="hide">Снять с публикации</button></form>`}
    ${r.status==='reported'?html`<p>Публикация скрыта до решения модератора.</p>`:
      html`<details ${r.status==='draft'&&'open'}><summary>Изменить</summary>${submit(r)}</details>`}`)}
    <h2>Добавить отзыв</h2>${submit()}</div>`;
}
module.exports={media,purchased,article,publicReviews,send,moderate,form};
