'use strict';

const {stores}=require('../src/cities');
const warehouseLabel=require('../src/warehouseLabel');
const known=stores.map(id=>({id,name:warehouseLabel(id)}));
const normalize=s=>String(s||'').trim().toLowerCase().replace(/^(?:г\.|г\s+|город\s+)/u,'').replace(/[\s.-]+/gu,'');

function matchWarehouse(warehouses,city){
  const key=normalize(city);
  if(!key)return '';
  return warehouses.find(w=>normalize(w.id)===key||normalize(w.name)===key)?.id||'';
}

function matchesPickup(orderWarehouse,point){
  return !orderWarehouse||[point?.point,point?.city].every(value=>{
    const id=matchWarehouse(known,value);
    return !id||id===orderWarehouse;
  });
}

function select(profile,id){
  if(profile.orderWarehouse!==id&&profile.shop)delete profile.shop.quote;
  profile.orderWarehouse=id;
}

// Read from the same per-account record as favorites. The delivery address
// can supply an initial city but changing the warehouse never edits it.
function prepare(profile,warehouses,registered){
  profile.warehouses=warehouses||[];
  const saved=profile.personal?.orderWarehouse;
  const id=profile.warehouses.find(w=>w.id===saved)?.id||
    matchWarehouse(profile.warehouses,profile.personal?.city)||
    matchWarehouse(profile.warehouses,registered?.city)||profile.warehouses[0]?.id;
  select(profile,id);
}

function change({profile,b,save,send,redirect}){
  const {orderWarehouse,returnTo}=b;
  if(Object.keys(b).some(k=>!['token','orderWarehouse','returnTo'].includes(k))||
     !profile.warehouses.some(w=>w.id===orderWarehouse))
    return send(422,'Выберите город из списка.','text/plain');
  let next=returnTo;
  if(returnTo?.startsWith('/catalog?')){
    const query=new URLSearchParams(returnTo.slice(9));
    if(query.getAll('kind').length>1||query.has('kind')&&query.get('kind')!==profile.role)return send(422);
    query.delete('page');
    next='/catalog?'+query.toString();
    if(next.length>3500)return send(422);
  }else if(!(profile.role==='breeder'&&next==='/app/site')&&!['/catalog','/favorites','/cart','/checkout','/profile','/account','/purchases'].includes(next)&&
    !require('./customerHistory').refFromPath(next)&&
    !/^\/v2\/orders\/[a-f0-9-]{36}$/.test(next))return send(422);
  if(profile.shop?.busy)return send(409,'Дождитесь завершения оформления заказа.','text/plain');
  const personal={...profile.personal,orderWarehouse};
  save(personal);
  profile.personal=personal;
  select(profile,orderWarehouse);
  return redirect(next);
}

function client(nonce){
  const {html}=require('./view').helpers;
  return nonce&&html`<script src="/shopCityClient.js?v=4" nonce="${nonce}" defer></script>`;
}

function picker(profile,returnTo,nonce){
  if(!profile?.warehouses?.length)return '';
  const {html,tokenField,icon}=require('./view').helpers;
  return html`<form class="shop-city" method="post" action="/shop-city" aria-label="Город заказа">
    ${tokenField(profile.token)}<input type="hidden" name="returnTo" value="${returnTo}">
    <label>${icon('map-pin',18)}<span>Город</span>
      <select name="orderWarehouse" aria-label="Город заказа" required>${profile.warehouses.map(w=>
        html`<option value="${w.id}" ${w.id===profile.orderWarehouse?'selected':''}>${w.name}</option>`)}</select>
    </label>
    <noscript>Для автоматической смены города включите JavaScript.</noscript>
  </form>${client(nonce)}`;
}

module.exports={matchWarehouse,matchesPickup,prepare,change,picker,client};
