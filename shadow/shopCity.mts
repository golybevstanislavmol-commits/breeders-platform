import { createRequire } from 'node:module';
import { isProfilePath } from './profilePages.mts';
import { stores } from '../src/cities.js';
import warehouseLabel from '../src/warehouseLabel.js';
import { scripts } from './uiAssets.mts';

export type Warehouse = { id: string; name: string };
type Picker = {
  token?: string; warehouses?: readonly Warehouse[]; orderWarehouse?: string | undefined;
};
type Personal = { city?: string; orderWarehouse?: string };
type Profile = Picker & {
  role: string; personal?: Personal; shop?: { busy?: boolean; quote?: unknown };
};
type Change<T> = {
  profile: Profile;
  b: Record<string, unknown>;
  save(personal: Personal): void;
  send(code: number, message?: string, type?: string): T;
  redirect(to: string): T;
};
const require = createRequire(import.meta.url);
const history: { refFromPath(path: string): unknown } = require('./customerHistory.cts');
const known=stores.map(id=>({id,name:warehouseLabel(id)}));
const normalize=(s: unknown)=>String(s||'').trim().toLowerCase().replace(/^(?:г\.|г\s+|город\s+)/u,'').replace(/[\s.-]+/gu,'');

export function matchWarehouse(warehouses: readonly Warehouse[], city: unknown){
  const key=normalize(city);
  if(!key)return '';
  return warehouses.find(w=>normalize(w.id)===key||normalize(w.name)===key)?.id||'';
}

export function matchesPickup(orderWarehouse: string | undefined, point?: {point?: string; city?: string}){
  return !orderWarehouse||[point?.point,point?.city].every(value=>{
    const id=matchWarehouse(known,value);
    return !id||id===orderWarehouse;
  });
}

function select(profile: Profile, id: string | undefined){
  if(profile.orderWarehouse!==id&&profile.shop)delete profile.shop.quote;
  profile.orderWarehouse=id;
}

// Read from the same per-account record as favorites. The delivery address
// can supply an initial city but changing the warehouse never edits it.
export function prepare(profile: Profile, warehouses?: readonly Warehouse[], registered?: {city?: string} | null){
  profile.warehouses=warehouses||[];
  const saved=profile.personal?.orderWarehouse;
  const id=profile.warehouses.find(w=>w.id===saved)?.id||
    matchWarehouse(profile.warehouses,profile.personal?.city)||
    matchWarehouse(profile.warehouses,registered?.city)||profile.warehouses[0]?.id;
  select(profile,id);
}

export function change<T>({profile,b,save,send,redirect}: Change<T>){
  const {orderWarehouse,returnTo}=b;
  if(Object.keys(b).some(k=>!['token','orderWarehouse','returnTo'].includes(k))||
     typeof orderWarehouse!=='string'||!profile.warehouses?.some(w=>w.id===orderWarehouse))
    return send(422,'Выберите город из списка.','text/plain');
  if(typeof returnTo!=='string')return send(422);
  let next=returnTo;
  if(returnTo.startsWith('/catalog?')){
    const query=new URLSearchParams(returnTo.slice(9));
    if(query.getAll('kind').length>1||query.has('kind')&&query.get('kind')!==profile.role)return send(422);
    query.delete('page');
    next='/catalog?'+query.toString();
    if(next.length>3500)return send(422);
  }else if(!(profile.role==='breeder'&&next==='/app/site')&&!isProfilePath(next)&&
    !['/catalog','/favorites','/cart','/checkout','/account','/purchases'].includes(next)&&
    !history.refFromPath(next)&&
    !/^\/v2\/orders\/[a-f0-9-]{36}$/.test(next))return send(422);
  if(profile.shop?.busy)return send(409,'Дождитесь завершения оформления заказа.','text/plain');
  const personal={...profile.personal,orderWarehouse};
  save(personal);
  profile.personal=personal;
  select(profile,orderWarehouse);
  return redirect(next);
}

export function client(nonce?: string){
  return nonce&&scripts('/shopCityClient.js?v=4',nonce);
}

export function pickerProps(profile: Picker, returnTo: string){
  if(!profile?.warehouses?.length)return null;
  return {token:profile.token??'',returnTo,current:profile.orderWarehouse??'',warehouses:profile.warehouses};
}
