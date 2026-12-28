'use strict';
const assert=require('node:assert/strict');
const bcrypt=require('bcryptjs');
const {startLocal}=require('../scripts/local-test');
const val=text=>Object.fromEntries([...text.matchAll(/<input type="hidden" name="(\w+)" value="([^"]*)"/g)].map(m=>m.slice(1)));
async function purchase(t){
 const {db,base,adminPhone,password,close}=await startLocal({iam:true,onBlocked(){assert.fail('network')}});
 t.after(close);
 const one=async(sql,...args)=>(await db.query(sql,args)).rows[0];
 const pass=await bcrypt.hash(password,4);
 let i=0;
 async function browser(kind){
  const phone=kind?'+7900003070'+(++i):adminPhone;
  const staff=['manager','lead_manager'].includes(kind);
  let uid;
  if(kind){
   uid=(await one(`INSERT INTO users(phone,role,name,password_hash,city,referral_code)
     VALUES ($1,$2,'Контрольный участник',$3,'Москва',$4) RETURNING id`,phone,staff?kind:'breeder',pass,'cut-'+i)).id;
   await one('INSERT INTO verified_phones(uid,phone,main) VALUES($1,$2,true)',uid,phone);
   if(!staff){
    await one("INSERT INTO iam_memberships(user_id,kind,status,basis) VALUES($1,$2,'approved','application')",uid,kind);
    await one('INSERT INTO iam_active(user_id,kind) VALUES($1,$2)',uid,kind);
   }
  }
  let cookie='';
  async function visit(path,b,expected=b?303:200){
    const r=await fetch(base+path,{headers:{cookie,origin:base},redirect:'manual',...(b&&{method:'POST',body:new URLSearchParams(b)})});
    if(r.headers.has('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0];
    const html=await r.text();
    assert.ok([expected].flat().includes(r.status),path+' '+r.status+' '+html.replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').slice(-360));
    return {html,status:r.status,to:r.headers.get('location'),hidden:val(html)};
  }
  await visit('/login',{phone,password},302);
  return {visit,uid};
 }
 const admin=await browser(),manager=await browser('manager'),lead=await browser('lead_manager');
 const run=async callback=>{
   await db.query('BEGIN');
   try{const result=await callback(db);await db.query('COMMIT');return result;}
   catch(e){await db.query('ROLLBACK');throw e;}
 };
 return {db,one,admin,manager,lead,browser,run,base};
}
// Получаем именно ту попытку, которую администратор видит в форме.
async function confirmBank(admin,id,revision){
 const path='/admin/exchange';
 const {html}=await admin.visit(path);
 const forms=[...html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/g)].map(m=>m[0])
   .filter(f=>val(f).id===String(id)&&f.includes('name="action" value="bank"'));
 assert.equal(forms.length,1);
 const fields=val(forms[0]);
 assert.equal(fields.revision,String(revision));
 assert.ok(fields.attempt&&fields.scenarioRev);
 return admin.visit(path,{...fields,action:'bank'});
}
module.exports={purchase,val,confirmBank};
