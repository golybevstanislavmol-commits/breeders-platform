'use strict';
const {stop}=require('./crmCalendar');
const {hash}=require('../../phones');
const {EMAIL_RE}=require('../../input');
const {kennels}=require('../clientLabels');
const limits={name:100,kennel:150,city:100,address:500,breeds:200,email:200};
const fields=Object.keys(limits);
const one=async(db,sql,args)=>(await db.query(sql,args)).rows[0];
async function profile(db,item,lock=false){
 const archive=item.subject[0]==='c';
 const args=[Number(item.subject.slice(1))];
 const q=archive?`SELECT display_name AS name,kennel,city,address,breeds,email,revision FROM archive_contacts
   WHERE id=$1 AND disposition='customer' AND NOT suspect`:
   `SELECT name,kennel,city,address,breeds,email FROM users WHERE id=$1
      AND role='breeder' AND NOT is_admin AND desk_contact_id IS NULL AND home_closed_at IS NULL`;
 const row=await one(db,q+(lock?' FOR UPDATE':''),args);
 if(!row)stop(409,'Проверьте актуальные данные клиента.');
 let guest;
 if(archive){
   guest=await one(db,`SELECT name,kennel,city,address,breeds,email FROM users
      WHERE desk_guest AND desk_contact_id=$1 AND NOT is_admin AND role='breeder'`+(lock?' FOR UPDATE':''),args);
 }
 const stamp=hash(JSON.stringify([item.subject,row,guest]));
 return {stamp,...Object.fromEntries(fields.map(k=>[k,row[k]||guest?.[k]||'']))};
}
async function edit(db,item,b){
 const before=await profile(db,item,true);
 if(b.profileStamp!==before.stamp)stop(409,'Карточка изменилась. Обновите данные.');
 const values={};
 for(const field of fields){
   const raw=b[field];
   if(typeof raw!=='string'||raw.length>limits[field]||/\p{Cc}/u.test(field==='address'?raw.replace(/\r?\n/g,''):raw))
     stop(422,'Проверьте заполнение карточки.');
   values[field]=raw.trim();
 }
 if(!/\p{L}/u.test(values.name)||/[<>]/.test(values.name))stop(422,'Укажите имя клиента.');
 if(values.email&&!EMAIL_RE.test(values.email))stop(422,'Проверьте электронную почту.');
 values.email=values.email.toLowerCase();
 values.kennel=kennels(values.kennel).join('; ');
 if(values.kennel.length>150)stop(422,'Сократите названия питомников.');
 const changed=fields.filter(k=>values[k]!==before[k]);
 if(!changed.length)stop(422,'Данные не изменились.');
 const archive=item.subject[0]==='c';
 const args=[Number(item.subject.slice(1)),...changed.map(k=>k==='kennel'?values[k]:values[k]||null)];
 const set=contact=>changed.map((k,i)=>(contact&&k==='name'?'display_name':k)+'=$'+(i+2)).join(',');
 if(archive)await db.query('UPDATE archive_contacts SET '+set(true)+',revision=revision+1 WHERE id=$1',args);
 const where=archive?'desk_guest AND desk_contact_id=$1':'id=$1 AND desk_contact_id IS NULL';
 await db.query("UPDATE users SET "+set(false)+" WHERE "+where+" AND role='breeder' AND NOT is_admin",args);
 return changed;
}
async function block(db,u,item,block,reason){
 if(!block&&!u.is_admin)stop(403,'Снять запрет отдела может только администратор.');
 if(!reason)stop(422,'Укажите причину.');
 const row=await one(db,`SELECT result FROM analytics_actions WHERE subject=$1 ORDER BY id DESC LIMIT 1`,[item.subject]);
 if((row?.result==='stop')===block)stop(409,'Откройте карточку заново.');
 await db.query(`INSERT INTO analytics_actions(subject,manager,result,note,actor)
     VALUES($1,$2,$3,$4,$5)`,[item.subject,item.manager,block?'stop':'owner',reason,u.id]);
 if(block&&item.uid)await require('./noticeCenter').cancelProactive(db,item.uid);
}
module.exports={profile,edit,block};
