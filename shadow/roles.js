'use strict';
// Only the verified owner enters the mirror. These are restricted views
// of that session, not users or grants in the source database.
const {roles}=require('../src/services/v2/reviewLogin');
const names=Object.keys(roles);
const valid=role=>typeof role==='string'&&Object.hasOwn(roles,role);
const title=role=>valid(role)?roles[role][0]:'';
const shopper=role=>['breeder','owner','both'].includes(role);
const staff=role=>['admin','lead','manager'].includes(role);
const home=role=>({
  admin:'/',lead:'/team',manager:'/manager/v2-orders',applicant:'/application',
  breeder:'/catalog?kind=breeder',owner:'/catalog?kind=owner',both:'/catalog?kind=breeder'
})[role];
const shopPaths=new Set(['/cart','/cart/add','/checkout','/purchases']);
const desk='/manager/v2-orders';
const shortcuts=/^\/(?:manager\/orders\/new|admin\/desk\/new|manager\/v2-orders\/create)\/?(?:\?|$)/;
function allowed(role,path,post,query){
  if(!valid(role))return false;
  if(!post&&path==='/')return true;
  if(query)return !post&&(staff(role)||shopper(role)&&
    (!query.has('kind')||role==='both'||role===query.get('kind')));
  if(shopPaths.has(path))return shopper(role)&&(post||path!=='/cart/add');
  if(path==='/application')return role==='applicant';
  if(path==='/applications')return staff(role);
  if(path==='/team')return !post&&(role==='lead'||role==='admin');
  if(!staff(role))return false;
  if(role==='admin')return true;
  if(post&&path==='/search')return true;
  if(!post&&(/^\/orders\/[1-9]\d{0,14}$/.test(path)||shortcuts.test(path)))return true;
  if(!path.startsWith(desk+'/'))return !post&&path===desk;
  const route=path.slice(desk.length).split('?')[0];
  return post?['/clients','/addresses','/addresses/suggest','/history','/quote','/new'].includes(route):
    ['/','/new','/products','/product-series'].includes(route)||
    /^\/(?:create\/[1-9]\d{0,9}|[0-9a-f-]{36})$/.test(route);
}
function visible(record,role){
  return !!record&&(role==='admin'||role==='lead'&&['lead','manager'].includes(record.reviewRole)||
    role==='manager'&&record.reviewRole==='manager');
}
module.exports={names,valid,title,shopper,staff,home,shopPaths,shortcuts,allowed,visible};
