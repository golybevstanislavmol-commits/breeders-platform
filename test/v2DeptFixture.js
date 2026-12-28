'use strict';
const bcrypt=require('bcryptjs');
const assert=require('node:assert/strict');
const {startLocal}=require('../scripts/local-test');
const warehouse='11111111-1111-4111-8111-111111111111';
module.exports=async t=>{
 const {db,base,password,close,adminPhone}=await startLocal({iam:true,onBlocked(){assert.fail('external request')}});
 t.after(close);
 const one=async(q,...a)=>(await db.query(q,a)).rows[0];
 const ph=await bcrypt.hash(password,4);
 async function actor(n,role){
   const phone='+7900006600'+n;
   const {id}=await one('INSERT INTO users(name,role,phone,referral_code,password_hash) VALUES($1,$2,$3,$4,$5) RETURNING id','Участник'+n,role,phone,'ops'+n,ph);
   await one('INSERT INTO verified_phones(uid,phone,main) VALUES($1,$2,true)',id,phone);
   if(role==='breeder'){
     await one("INSERT INTO iam_memberships(user_id,kind,status,basis) VALUES($1,'owner','approved','application')",id);
     await one("INSERT INTO iam_active(user_id,kind) VALUES($1,'owner')",id);
   }
   let cookie='';
   async function visit(path,b,status=b?303:200){
     const response=await fetch(base+path,{redirect:'manual',headers:{origin:base,cookie},...(b&&{method:'POST',body:new URLSearchParams(b)})});
     if(response.headers.has('set-cookie'))cookie=response.headers.get('set-cookie').split(';')[0];
     const html=await response.text();
     assert.equal(response.status,status,path+' '+html.slice(-260));
     return html;
   }
   await visit('/login',{phone,password},302);
   const signInAsAdmin=()=>visit('/login',{phone:adminPhone,password},302);
   return {id,visit,phone,signInAsAdmin};
 }
 const m=await actor(1,'manager'),l=await actor(2,'lead_manager'),a=await actor(3,'breeder'),b=await actor(4,'breeder'),n=await actor(5,'manager');
 const {generation}=await one("UPDATE ship_points SET warehouse=$1 WHERE point='TEST-MSK' RETURNING generation",warehouse);
 async function create(method='delivery',override={}){
   const items=[{id:1,lineId:'sku-1',name:'Банка',qty:6,sku:'TEST',pack:'300 г',unit:15000,gross:90000,
     cash:80000,redeemed:5000,discount:5000,gift:0}];
   const d={kind:'owner',version:2,gross:90000,discount:5000,feeCents:method==='delivery'?5000:0,
     method,address:'Пункт тестовой выдачи',point:method==='pickup'?'TEST-MSK':null,pointGeneration:generation,warehouse,desiredDate:'2027-01-22',
     payment:'online',paymentLabel:'Ссылка',buyer_phone:a.phone,recipientName:'Друг',recipientOther:true,recipientPhone:b.phone,...override};
   const total=80000+d.feeCents;
   const {id}=await one(`INSERT INTO orders(user_id,items,details,total,points_used,address,status,created_by,edit_revision,manager_note)
     VALUES($1,$2,$3,$4,50,$5,'confirmed',$6,1,'Внутреннее сообщение') RETURNING id`,a.id,JSON.stringify(items),d,total/100,d.address,m.id);
   await one("INSERT INTO ord_approval(order_id,revision,actor,name,agreed,snapshot) VALUES($1,1,$2,'Тест',true,'{}')",id,m.id);
   await one(`INSERT INTO ut_state(order_id,revision,posted,covered,ref,number,bill_total,accepted_at)
     VALUES($1,1,true,true,$2,$3,$4,'2027-01-20 12:00+03')`,id,'ref'+id,'00УТ-'+id,total);
   return id;
 }
 return {a,b,m,n,l,db,one,create,warehouse,base};
};
