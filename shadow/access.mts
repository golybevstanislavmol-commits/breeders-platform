import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const source: import('./source.cts').Module = require('./source.cts');
import { randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { normalize as loginPhone } from './phoneRules.mts';

export type Owner = { id: string; epoch: string };
type Lookup = (url: string, phone: string, options: { ca: string | undefined; includeHash: boolean }) =>
  Promise<(Owner & { hash?: string }) | null>;
type Config = { SHADOW_PHONE?: string; SHADOW_SOURCE_URL?: string; SHADOW_PG_CA?: string };

const digest = (s: string) => createHash('sha256').update(s).digest();
// Keep the same phone normalization as the shop. Never search for arbitrary
// customer logins: the only permitted identity is the configured administrator.
export function normalize(value: unknown): string | null {
  if(typeof value!=='string'||!/^\+?[\d\s().-]{10,40}$/.test(value.trim()))return null;
  let digits=value.replace(/\D/g,'');
  if(digits.length===11&&digits.startsWith('8'))digits='7'+digits.slice(1);
  if(digits.length===10)digits='7'+digits;
  return /^7\d{10}$/.test(digits)?'+'+digits:null;
}
export function ownerAccess(env: Config, lookup: Lookup = source.readOwner) {
  const number=normalize(env.SHADOW_PHONE);
  const url = env.SHADOW_SOURCE_URL;
  if(!number||!url||typeof lookup!=='function')throw Error('OWNER_CONFIG');
  const numberDigest = digest(number);
  const fake=bcrypt.hashSync(randomBytes(32).toString('hex'),10);
  const owner = (includeHash: boolean) => lookup(url,number,{ca:env.SHADOW_PG_CA,includeHash});
  const current = async (identity: { id: string; epoch: string | undefined }) => {
    if (identity.epoch == null) return false;
    const account=await owner(false);
    return !!account&&identity.id===account.id&&identity.epoch===account.epoch;
  };
  async function login(phone: string, password: string): Promise<Owner | null> {
    const same=timingSafeEqual(digest(loginPhone(phone)||''),numberDigest);
    const account=same?await owner(true):null;
    const correct=await bcrypt.compare(password||'',account?.hash||fake);
    if(!correct||!account?.hash||!password)return null;
    const identity={id:account.id,epoch:account.epoch};
    // Fail closed if a change of access raced the password check.
    return await current(identity)?identity:null;
  }
  return {login,current,available:async()=>!!(await owner(false)),owner:async()=>{
    const record=await owner(false);
    return record&&{id:record.id,epoch:record.epoch};
  }};
}
