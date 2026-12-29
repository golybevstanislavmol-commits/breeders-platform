'use strict';
// Read-only private deployment check. Render locally, never mint a session
// or return the generated HTML, identities, order numbers or product data.
const {randomUUID}=require('node:crypto');
const {names,allowed,shopper}=require('./roles');
const views=require('./view');
const cabinets=require('./cabinets');

async function check({desk,store,snapshot,status,checkout}){
  const token=randomUUID(),out={};
  const options=await require('./desk').optionsFor(desk);
  const orderPage=views.list({status,...store.list('',1),token,role:'admin'});
  out.admin=orderPage.includes('href="/cjm"')&&orderPage.includes('href="/orders/');
  cabinets.team({store,status,session:{role:'lead',token},send:(code,body)=>{
    out.lead=code===200&&body.includes('href="/orders/')&&!body.includes('href="/cjm"');
  }});
  cabinets.application({session:{role:'applicant',token},post:false,b:null,send:(code,body)=>{
    out.applicant=code===200&&body.includes('action="/application"')&&!body.includes('href="/catalog"');
  }});
  const applicant={token,role:'applicant'},contexts=new Map([['applicant',applicant]]);
  let submitted=false,reviewed=false;
  cabinets.application({session:applicant,post:true,b:{action:'submit',kind:'owner',pet:'dog',city:'Москва',breeds:'Корги'},
    send:()=>{},redirect:path=>{submitted=path==='/application'}});
  cabinets.reviewApplication({session:{token,role:'manager',contexts},post:true,b:{token,action:'approve',id:applicant.application?.id},
    send:()=>{},redirect:path=>{reviewed=path==='/applications'}});
  cabinets.application({session:applicant,post:false,send:(code,body)=>{
    out.applicationReview=submitted&&reviewed&&code===200&&body.includes('Одобрена')&&body.includes('Менеджер');
  }});
  const deskPage=require('./desk').page(options,{token,role:'manager'});
  out.manager=['id="df-client"','id="df-picker-open"','name="orderWarehouse"','name="order_manager"',
    'id="df-lots"','id="df-full-address"'].every(key=>deskPage.includes(key))&&
    options.managers.length>0&&options.warehouses.length>0&&!/deskOffers|deskPoints|df-points|df-offer/.test(deskPage);
  for(const role of names.filter(shopper)){
    const kind=role==='owner'?'owner':'breeder';
    const body=views.catalog({snapshot,role,token,query:new URLSearchParams({kind})});
    out[role]=body.includes('action="/cart/add"')&&body.includes('href="/purchases"')&&
      !body.includes('href="/cjm"')&&body.includes('class="catalog-roles"')===(role==='both');
  }
  out.isolated=names.filter(shopper).concat('applicant').every(role=>
    ['/orders/1','/manager/v2-orders','/team','/state','/cjm','/applications'].every(path=>!allowed(role,path,false))&&
    ['/manager/v2-orders/clients','/manager/v2-orders/new','/search','/applications'].every(path=>!allowed(role,path,true)));
  const availability=desk.availability?.(snapshot);
  const eligible=p=>p.linked&&p.breeder>0&&p.breeder===p.owner&&p.breeder<100000000;
  const empty=availability&&snapshot.products.find(p=>eligible(p)&&
    require('./catalogView').balanceFor(availability.stocks,p).state==='no');
  const pack=empty||snapshot.products.find(eligible);
  if(!pack)throw Error('sample');
  for(const kind of ['owner','breeder']){
    const session={role:kind,kind,token};
    const step=async(path,b)=>{
      let response;
      await require('./shop').handle({session,role:kind,kind,path,post:!!b,b,snapshot,availability,checkout,desk,sid:token,
        current:()=>true,send:(code,body)=>{response={code,body}},redirect:location=>{response={location}}});
      return response;
    };
    const add=await step('/cart/add',{token,kind,id:String(pack.id)});
    const review=await step('/checkout');
    const key=review.body?.match(/name="key" value="([^"]+)"/)?.[1];
    const receipt=key&&await step('/checkout',{token,kind,key,method:'delivery',city:'Москва',street:'Тестовая, 1',payment:'qr_cash'});
    const orders=await step('/purchases');
    const repeatKey=orders.body?.match(/name="key" value="([^"]+)"/)?.[1];
    const again=repeatKey&&await step('/cart',{token,kind,action:'repeat',id:'1',key:repeatKey});
    const cart=await step('/cart');
    if(empty)out[kind+'Supply']=orders.body?.includes('Под обеспечение')&&cart.body?.includes('Под обеспечение');
    out[kind+'Purchase']=add.location==='/cart'&&review.code===200&&receipt?.location==='/purchases'&&
      orders.body?.includes('Повторить заказ')&&again?.location==='/cart'&&cart.body?.includes(pack.sku);
  }
  return out;
}
module.exports={check};
