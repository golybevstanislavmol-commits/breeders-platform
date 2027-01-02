import { randomUUID } from 'node:crypto';
import identityRules from '../src/onec/identity.js';
import type { ShopperRole } from './roles.mts';
import type { OrderRecord } from './v2Types.cts';

export type Line = {
  id: number; qty: number;
  sku?: string | null; name?: string; brand?: string; pack?: string | null;
  identity?: string; unit?: number | null; manualPrice?: boolean; cover?: string | null | undefined; needsReview?: boolean;
};
type Cart = {
  version: string | undefined;
  kind: ShopperRole;
  revision: string;
  lines: Line[];
};
type Profiles = {
  get(key: string): Cart | null | undefined;
  set(key: string, value: Cart): void;
};
type PricingOrder = Pick<OrderRecord,'id'|'buyerSubject'|'details'|'shopPricing'>;
type Store = {
  profiles: Profiles;
  trial(revision: string): PricingOrder | null | undefined;
  drain(): Promise<void>;
};
type Database = {
  query<R>(sql: string, params: [string | string[]]): Promise<{ rows: R[] }>;
};
type Order = { checkout_key: string; user_id: number; kind: ShopperRole };
type Shop = {
  kind: ShopperRole;
  lines: Map<number, Line>;
  sequence: number;
  history: unknown[];
  revision?: string | null | undefined;
  quote?: unknown;
  notice?: unknown;
  undo?: unknown;
};
type Session = {
  identity: { version?: string };
  customer?: { subject: string };
  role: ShopperRole;
  profile: { shop?: Shop };
};


// A crash can follow the order COMMIT but precede the profile COMMIT. Before
// serving carts, remove only revisions already accepted for the same buyer.
// A later addition must not carry the purchased lines into a new order.
export async function reconcile(db: Database, store: Store) {
  let cursor='';
  for(;;){
    const {rows}=await db.query<{ name: string }>(`SELECT name FROM v2.state_profiles
      WHERE name LIKE 'cart/personal/live/%' AND name>$1 ORDER BY name LIMIT 256`,[cursor]);
    const last = rows.at(-1);
    if (!last) break;
    cursor = last.name;
    const candidates: { name: string; user: number; cart: Cart }[] = [];
    for(const {name} of rows){
      const match=/^cart\/personal\/live\/([1-9]\d{0,9})\/(owner|breeder)$/.exec(name);
      if(!match)continue;
      const cart=store.profiles.get(name);
      if(!cart||cart.kind!==match[2]||!Array.isArray(cart.lines)||!cart.lines.length||!identityRules.ref(cart.revision))continue;
      candidates.push({name,user:Number(match[1]),cart});
    }
    if(!candidates.length)continue;
    // Delegated purchases use the buyer's cart but keep the admin as author.
    const accepted=await db.query<Order>(`SELECT checkout_key,user_id,kind FROM v2.orders
      WHERE checkout_key=ANY($1::uuid[]) AND channel='shop' AND actor_role=kind
        AND ((NOT acting AND actor_id=user_id) OR (acting AND actor_id>0 AND actor_id<>user_id))`,[candidates.map(c=>c.cart.revision)]);
    const orders=new Map(accepted.rows.map(o=>[o.checkout_key,o]));
    let changed=false;
    for(const {name,user,cart} of candidates){
      const order=orders.get(cart.revision);
      if(order){
        if(order.user_id!==user||order.kind!==cart.kind)continue;
      }else{
        // Unpriced orders are durable before the manager issues their KM.
        const prior=store.trial(cart.revision);
        if(!prior?.shopPricing?.live||prior.id!==cart.revision||
           prior.buyerSubject!=='u'+user||prior.details?.kind!==cart.kind)continue;
        const {actor,acting}=prior.shopPricing;
        if(!Number.isSafeInteger(actor)||actor<=0||(acting===true)!==(actor!==user))continue;
      }
      const current=store.profiles.get(name);
      if(current?.revision!==cart.revision||current.version!==cart.version||current.kind!==cart.kind)continue;
      store.profiles.set(name,{kind:cart.kind,version:cart.version,revision:randomUUID(),lines:[]});
      changed=true;
    }
    if(changed)await store.drain();
  }
}

// One Shadow web process owns the encrypted profile store. Restore and save
// are synchronous. Only checkout spans awaits and needs an account-wide lock.
export function create(profiles: Profiles) {
  const checkingOut = new Set<string>(), cleanup = new Map<string, string>();
  return function attach({ identity, customer, role, profile }: Session, personalKey: string, version = identity.version) {
    if(customer)return;
    const key='cart/'+personalKey;
    const state: Shop = profile.shop ??= { kind: role, lines: new Map<number, Line>(), history: [], sequence: 0 };
    function write(lines: Line[]): Cart {
      // Never persist form tokens, trial history or delivery fields.
      const data={version,kind:role,revision:randomUUID(),lines};
      profiles.set(key,data);
      cleanup.delete(key);
      return data;
    }
    function read(){
      const data=profiles.get(key);
      if(!data||data.version!==version||data.kind!==role)return null;
      // Never resurrect a committed cart in another tab while its cleanup
      // is pending. Retry only the exact revision that was purchased.
      if(!cleanup.has(key))return data;
      if(cleanup.get(key)!==data.revision){
        cleanup.delete(key);
        return data;
      }
      try{return write([])}catch{return null}
    }
    const saved=read(),revision=saved?.revision;
    if(state.revision!==revision){
      state.lines=new Map(saved?.lines.map(line=>[line.id,line]));
      state.revision=revision;
      delete state.quote;
      delete state.notice;
      delete state.undo;
    }
    return {
      // The ledger key survives lost responses and restarts. This is not
      // the browser's review nonce, which must still expire independently.
      orderKey:revision,
      busy:()=>checkingOut.has(key),
      begin:()=>checkingOut.add(key),
      end:()=>checkingOut.delete(key),
      current:()=>revision===read()?.revision,
      save({purchased=false}={}){
        try{
          if(purchased&&revision!==read()?.revision)return;
          state.revision=write([...state.lines.values()]).revision;
        }catch(error){
          if(purchased&&revision)cleanup.set(key,revision);
          state.revision=null; // force a reload even if the first write failed
          throw error;
        }
      }
    };
  };
}
