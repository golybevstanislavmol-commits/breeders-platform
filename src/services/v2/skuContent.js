'use strict';

const {parseFeed}=require('../../feed');
const {checkLoss,lossLimit}=require('../../catalogImportGuard');
const {ensure,integer,audit,lockAdmin,importState,override}=require('./sku');

const fieldNames={name:'Название',description:'Описание',photo:'Фотографии',weight:'Вес, кг'};
function source(p){
  return {name:p.name,description:p.description,features:p.features??[],weight:p.weight,
    photo:[...new Set([p.image,...(p.images||[])].filter(Boolean))]};
}

async function metadata(db,p){
  await db.query(`INSERT INTO sku_content(product_id,latest,hidden) VALUES ($1,$2,$3)
    ON CONFLICT(product_id) DO NOTHING`,[p.id,source(p),!p.active]);
  return (await db.query('SELECT * FROM sku_content WHERE product_id=$1 FOR UPDATE',[p.id])).rows[0];
}

function manualValue(field,raw){
  ensure(typeof raw==='string' && !raw.includes('\0'),'Введите значение поля.');
  const text=raw.trim();
  if(field==='weight'){
    const num=Number(text.replace(',','.'));
    ensure(/^\d{1,7}([.,]\d{1,3})?$/.test(text) && num>0,'Вес указывается в килограммах.');
    return num;
  }
  if(field==='photo'){
    const urls=[...new Set(text.split(/\s+/).filter(Boolean))];
    ensure(urls.length<=12 && urls.every(s=>{
      if(!URL.canParse(s) || s.length>2000) return false;
      const u=new URL(s);
      return u.protocol==='https:' && !u.username && !u.password;
    }),'Укажите не более 12 ссылок HTTPS.');
    return urls;
  }
  ensure(text.length<=20000 && (field!=='name'||(text.length && text.length<=240)),'Проверьте длину поля.');
  return text;
}

async function writeFields(db,id,fields){
  const setters=[],args=[id];
  function set(name,value){
    args.push(value);
    setters.push(name+'=$'+args.length);
  }
  for(const [key,value] of Object.entries(fields)){
    ensure(key==='features'||Object.hasOwn(fieldNames,key),'Это поле не редактируется.');
    if(key==='photo'){
      set('image',value[0]||null);
      set('images',JSON.stringify(value));
    }else set(key,key==='features'?JSON.stringify(value):value);
  }
  if(setters.length) await db.query('UPDATE products SET '+setters.join(',')+' WHERE id=$1',args);
}

// An XML publisher may change case or spacing without changing the field.
// Keep the established label so a protected field still has one editable key.
const featureKey=s=>s.normalize('NFC').trim().replace(/\s+/gu,' ').toLowerCase();
function importedFeatures(p,m,features){
  const labels=new Map((p.features||[]).map(([name])=>[featureKey(name),name]));
  for(const key of m.manual){
    if(key.startsWith('feature:'))labels.set(featureKey(key.slice(8)),key.slice(8));
  }
  const latest=new Map();
  for(const [name,value] of features){
    const key=featureKey(name);
    if(!labels.has(key))labels.set(key,name);
    const label=labels.get(key);
    latest.set(label,latest.has(label)?latest.get(label)+', '+value:value);
  }
  return [...latest];
}

async function applyXml(db,packet,products){
  ensure(typeof packet.xml==='string' && !/<!DOCTYPE/i.test(packet.xml) &&
    Buffer.byteLength(packet.xml)<=30*1024*1024 && !packet.xml.includes('\0'),'Проверьте файл XML.');
  let feed;
  try{ feed=parseFeed(packet.xml); }
  catch{ ensure(false,'Неполная или повреждённая выгрузка XML.'); }
  ensure(integer(packet.count) && packet.count===feed.length,'Количество записей не совпадает с манифестом XML.');
  const items=new Map(feed.map(p=>[p.external_id,p]));
  const linked=products.filter(p=>p.external_id);
  const matches=linked.filter(p=>items.has(p.external_id));
  ensure(matches.length,'В файле нет подтверждённых связей.');
  checkLoss('XML',linked.length,matches.length,lossLimit());
  for(const p of linked){
    const n=items.get(p.external_id);
    if(n) ensure(!n.sku || !p.sku || p.sku===n.sku,'Артикул не совпадает с привязанной фасовкой.');
  }
  for(const p of linked){
    const next=items.get(p.external_id);
    const m=await metadata(db,p);
    const state=!next?'missing':m.state==='active'?'active':'review';
    const visible=await importState({}, {xmlComplete:true,missing:!next,hidden:m.hidden,reappeared:state==='review'});
    if(next){
      const latest=source(next);
      latest.features=importedFeatures(p,m,latest.features);
      const {updated}=await override({}, {manual:m.manual,changed:Object.keys(latest)});
      const changes=Object.fromEntries(updated.map(field=>[field,latest[field]]));
      const features=new Map(latest.features);
      for(const [name,value] of p.features||[]){
        if(m.manual.includes('feature:'+name)) features.set(name,value);
      }
      changes.features=[...features];
      await writeFields(db,p.id,changes);
      await db.query('UPDATE sku_content SET latest=$1 WHERE product_id=$2',[latest,p.id]);
    }
    await db.query('UPDATE sku_content SET state=$1 WHERE product_id=$2',[state,p.id]);
    await db.query('UPDATE products SET active=$1 WHERE id=$2',[visible.active,p.id]);
  }
}

async function edit(db,actor,id,body){
  await lockAdmin(db,actor,body.revision);
  const {rows:[p]}=await db.query('SELECT * FROM products WHERE id=$1 FOR UPDATE',[id]);
  ensure(p,'Позиция не найдена.',404);
  const m=await metadata(db,p);
  const {action,field}=body;
  if(action==='edit'||action==='reset'){
    ensure(typeof field==='string','Поле недоступно.');
    const feature=field.startsWith('feature:')?field.slice(8):null;
    const existing=new Map(p.features||[]);
    ensure(Object.hasOwn(fieldNames,field)||(feature && existing.has(feature)),'Поле недоступно.');
    const manual=new Set(m.manual);
    if(action==='edit') manual.add(field);
    else manual.delete(field);
    if(feature){
      const latest=new Map(m.latest.features||[]);
      const value=action==='edit'?manualValue(field,body.value):latest.get(feature);
      if(value==null) existing.delete(feature);
      else{
        ensure(value.length>0,'Введите значение характеристики.');
        existing.set(feature,value);
      }
      await writeFields(db,id,{features:[...existing]});
    }else{
      const value=action==='edit'?manualValue(field,body.value):m.latest[field];
      await writeFields(db,id,{[field]:value});
    }
    await db.query('UPDATE sku_content SET manual=$1 WHERE product_id=$2',[[...manual],id]);
  }else if(action==='links'){
    const line=typeof body.line==='string' && body.line.trim();
    ensure(typeof line==='string' && line.length<=100 && !line.includes('\0') &&
      typeof body.similar==='string','Проверьте линейку и список похожих товаров.');
    const similar=body.similar.split(/[,\s]+/).filter(Boolean).map(Number);
    ensure(similar.length<=20 && similar.every(i=>integer(i) && i!==id) &&
      (await db.query('SELECT FROM products WHERE id=ANY($1::int[]) AND active',[similar])).rowCount===similar.length,
      'Укажите разные доступные позиции, кроме самой карточки.');
    await db.query('UPDATE sku_content SET line_id=$1,similar_ids=$2 WHERE product_id=$3',[line||null,similar,id]);
  }else{
    ensure(['approve','show','hide'].includes(action),'Неизвестное действие.');
    if(action==='approve'){
      ensure(m.state==='review' && !!p.onec_ref && !!p.onec_pack && !p.onec_issue,'Дождитесь корректной выгрузки.',409);
      m.state='active';
    }else{
      ensure(action!=='show'||m.state==='active','Подтвердите возвращённую карточку отдельно.',409);
      m.hidden=action==='hide';
    }
    await db.query('UPDATE sku_content SET hidden=$1,state=$2 WHERE product_id=$3',[m.hidden,m.state,id]);
    await db.query('UPDATE products SET active=$1 WHERE id=$2',[!m.hidden && m.state==='active',id]);
  }
  await audit(db,actor,action,id,['edit','reset'].includes(action)?field:null);
}
module.exports={fieldNames,applyXml,edit,source};
