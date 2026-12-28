'use strict';
const assert=require('node:assert/strict');
const {startLocal}=require('../scripts/local-test');
const member='/app/profile/litters',staff='/manager/v2-kits',admin='/admin/kits';
const wh='11111111-1111-4111-8111-111111111111',zero='00000000-0000-0000-0000-000000000000';

async function fixture(t){
  const {base,db,close,password,adminPhone}=await startLocal({iam:true,onBlocked(){assert.fail('Запрос вне стенда');}});
  t.after(close);
  const one=async(q,...args)=>(await db.query(q,args)).rows[0];
  const hash=await require('bcryptjs').hash(password,4);
  let i=0;
  async function account(role,kind){
    const phone=role?'+7900111550'+(++i):adminPhone;
    const id=role?(await one(`INSERT INTO users(phone,role,name,password_hash,referral_code)
      VALUES ($1,$2,'Алексей',$3,$4) RETURNING id`,phone,role,hash,'KIT-'+i)).id:null;
    if(kind){
      await one("INSERT INTO iam_memberships(user_id,kind,status,basis) VALUES ($1,$2,'approved','application')",id,kind);
      await one('INSERT INTO iam_active(user_id,kind) VALUES ($1,$2) ON CONFLICT DO NOTHING',id,kind);
    }
    let cookie='';
    const visit=async(path,b,status=b?303:200)=>{
      const r=await fetch(base+path,{redirect:'manual',headers:{cookie,origin:base},...(b&&{method:'POST',body:new URLSearchParams(b)})});
      cookie=r.headers.get('set-cookie')?.split(';')[0]||cookie;
      const text=await r.text();
      if(status===null)return r.status;
      assert.equal(r.status,status,path+' '+text.slice(-150));
      return text;
    };
    await visit('/login',{phone,password},302);
    return {id,visit,cookie:()=>cookie};
  }
  const buyer=await account('breeder','breeder'),owner=await account('breeder','owner');
  const manager=await account('manager'),other=await account('manager'),root=await account();
  await one("INSERT INTO analytics_actions(subject,manager,result,note) VALUES ($1,$2,'assigned','')",'u'+buyer.id,manager.id);
  const kennel=async species=>(await one(`INSERT INTO kennel_sites(user_id,slug,title,species,breeds)
    VALUES ($1,$2,'Питомник',$2,'Тест') RETURNING id`,buyer.id,species)).id;
  const dog=await kennel('dog'),cat=await kennel('cat');
  const born=new Date(Date.now()-60*86400000).toISOString().slice(0,10);
  const add=async(kennel=dog,total=6)=>{
    await buyer.visit(member,{action:'create',kennel,birth:born,total,breed:'Порода'});
    return (await one('SELECT max(id) AS id FROM site_litters WHERE user_id=$1',buyer.id)).id;
  };
  const order=async (qty=6)=>{
    const items=[{id:998,pack:'2 кг',qty,cash:qty*50000,sku:'FEED',gift:0}];
    const {id}=await one(`INSERT INTO orders(user_id,total,address,items,details,edit_revision)
      VALUES ($1,$2,'Тест',$3,$4,1) RETURNING id`,buyer.id,qty*500,JSON.stringify(items),{kind:'breeder',warehouse:wh,version:2});
    return id;
  };
  for(const [i,sku] of ['PACK','TOY','KIT'].entries()){
    const item='22222222-2222-4222-8222-22222222222'+i;
    await one("INSERT INTO products(name,brand,price,sku,onec_ref,onec_units) VALUES ('Набор','Тест',100,$1,$2,1)",sku,item);
    await one("INSERT INTO sku_stock(item,variant,warehouse,available,lots,version) VALUES ($1,$2,$3,30,'[]',1)",item,zero,wh);
  }
  const form={species:'dog',tier:'Старт',enabled:1,perBaby:1,limit:6,age:0,metric:'weight',target:'2',days:90,
    skus:'FEED',current:1,mode:'items',parts:'PACK 1\nTOY 1'};
  async function tx(fn){
    await db.query('BEGIN');
    try{const r=await fn(db);await db.query('COMMIT');return r;}
    catch(e){await db.query('ROLLBACK');throw e;}
  }
  const ask=(id,count=6)=>buyer.visit(member,{action:'request',id,count});
  const confirm=id=>manager.visit(staff,{action:'verify',id});
  const reserve=(id,orderId,count=6,status=303)=>manager.visit(staff+'/'+orderId,{action:'reserve',id,count},status);
  return {base,account,one,db,buyer,owner,manager,other,root,add,order,dog,cat,ask,confirm,reserve,form,tx};
}

module.exports={fixture,member,staff,admin,wh,zero};
