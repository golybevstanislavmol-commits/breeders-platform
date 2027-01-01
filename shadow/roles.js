'use strict';
// The six shadow principals are independent of source accounts and preview links.
// Only the verified source owner may administer accounts in this mirror.
const roles=Object.freeze({
  admin:'Администратор',lead:'Главный менеджер',manager:'Менеджер',
  breeder:'Заводчик',owner:'Владелец питомца',applicant:'Заявитель'
});
const names=Object.freeze(Object.keys(roles));
const valid=role=>typeof role==='string'&&Object.hasOwn(roles,role);
const loginName=role=>valid(role)&&role!=='admin'?'shadow.'+role:'';
const title=role=>valid(role)?roles[role]:'';
const shopper=role=>role==='breeder'||role==='owner';
// V1 stored all registered customers under one role. Only a single
// purchasing context distinguishes an owner. This never activates an applicant.
const legacyKindSQL="CASE WHEN count(DISTINCT details->>'kind')=1 THEN min(details->>'kind') END";
const legacyBuyerRole=kind=>shopper(kind)?kind:'breeder';
const manager=role=>role==='manager'||role==='lead';
const staff=role=>role==='admin'||manager(role);
const home=role=>valid(role)?({
  admin:'/account',lead:'/',manager:'/',applicant:'/application',
  breeder:'/account',owner:'/account'
})[role]:null;
const shopPaths=new Set(['/cart','/cart/add','/checkout','/purchases']);
const desk='/manager/v2-orders';
const shortcuts=/^\/(?:manager\/orders\/new|admin\/desk\/new|manager\/v2-orders\/create)\/?(?:\?|$)/;
function allowed(role,path,post,query){
  if(!valid(role))return false;
  if(/^\/v2\/orders\/[0-9a-f-]{36}$/.test(path))return !post&&(shopper(role)||staff(role));
  if(path.startsWith('/admin/staff')||path==='/roles'||path.startsWith('/admin/delivery')||path==='/admin/checkout'||path==='/admin/catalog-filters')return role==='admin';
  if(path==='/history/report'||path.startsWith('/history/report?'))return !post&&(role==='lead'||role==='admin');
  if(path==='/admin/discounts'||!post&&path.startsWith('/admin/discounts/products?'))return role==='admin'||role==='lead';
  if(path==='/account')return !post;
  if(path==='/password')return shopper(role)||role==='applicant';
  if(path==='/access/reviews')return role==='admin';
  if(path==='/club')return role==='applicant';
  if(path==='/favorites')return !post&&shopper(role);
  if(/^\/app\/site(?:[/?]|$)/.test(path))return role==='breeder';
  if(path==='/profile')return shopper(role)||manager(role);
  if(['/shop-city','/checkout/addresses/suggest','/checkout/quote'].includes(path))return post&&shopper(role);
  if(!post&&path==='/')return true;
  if(query)return !post&&(staff(role)||shopper(role)&&
    (!query.has('kind')||role===query.get('kind')));
  if(shopPaths.has(path))return shopper(role)&&(post||path!=='/cart/add');
  if(path==='/application')return role==='applicant';
  if(path==='/clients'||path==='/tasks')return staff(role);
  if(path==='/applications')return staff(role);
  if(path==='/team')return !post&&(role==='lead'||role==='admin');
  if(!staff(role))return false;
  if(role==='admin')return true;
  if(/^\/history\/[ad][1-9]\d{0,15}$/.test(path))return true;
  if(!post&&/^\/history\/[uc][1-9]\d{0,9}$/.test(path))return true;
  if(post&&path==='/search')return true;
  if(!post&&(/^\/orders\/[1-9]\d{0,14}$/.test(path)||shortcuts.test(path)))return true;
  if(!path.startsWith(desk+'/'))return !post&&path===desk;
  const route=path.slice(desk.length).split('?')[0];
  return post?['/clients','/addresses','/addresses/suggest','/history','/quote','/new','/payment-method','/edit-draft'].includes(route):
    ['/','/new','/products','/product-series'].includes(route)||
    /^\/(?:create\/[1-9]\d{0,9}|[0-9a-f-]{36})$/.test(route);
}
function visible(record,role){
  return !!record&&!record.shopPricing?.issued&&(role==='admin'||role==='lead'&&['lead','manager'].includes(record.reviewRole)||
    role==='manager'&&record.reviewRole==='manager');
}
module.exports={legacyKindSQL,legacyBuyerRole,names,valid,loginName,title,shopper,manager,staff,home,shopPaths,shortcuts,allowed,visible};
