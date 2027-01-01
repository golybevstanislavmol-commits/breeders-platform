'use strict';
import type {Owner} from './access.mts';

import type { Fields, Profiles, Session, Client, HistoryService, Send, Redirect } from './serverTypes.cts';
// Individual credentials are independent of both the six demo logins and
// source passwords. No invitation is sent. Re-check on every request.
const {randomUUID,randomBytes,createHash,timingSafeEqual}: typeof import('node:crypto')=require('node:crypto');
const {stamp}=require('./history.cts');
const roles: typeof import('./roles.mts')=require('./roles.mts');
const {reactScreen,frame}=require('./view.cts').helpers;
const hash=(s: string)=>createHash('sha256').update(s).digest();
const member=/^customer\.([1-9]\d{0,9})$/;
const key=(id: number)=>'history/access/'+id;
function create({access,history,profiles}: { access: {current(owner: Owner): Promise<boolean>}; history: HistoryService; profiles: Profiles }){
  const current=async (identity: {owner:Owner; customerId:number; version:string; role:string})=>{
    if(!await access.current(identity.owner))return false;
    const index=history.current();
    // During startup no archive has been published yet. Fail closed for the
    // request without treating a temporarily missing index as a revocation.
    if(!index)throw Error('HISTORY_UNAVAILABLE');
    const u=index.users.get(identity.customerId);
    const row=u&&profiles.get(key(u.id));
    return !!u&&!!row?.hash&&row.version===identity.version&&row.stamp===stamp(u)&&row.role===identity.role&&
      roles.shopper(row.role)&&(!u.role||u.role===row.role)&&row.owner.id===identity.owner.id&&row.owner.epoch===identity.owner.epoch;
  };
  async function login(name: string,password: string){
    const customerId=Number(member.exec(name)?.[1]);
    if(!customerId)return null;
    const row=profiles.get(key(customerId));
    if(!timingSafeEqual(hash(password||''),row?.hash?Buffer.from(row.hash,'hex'):Buffer.alloc(32))||!row?.hash)return null;
    const identity={id:name,customerId,owner:row.owner,version:row.version,role:row.role};
    return await current(identity)?identity:null;
  }
  function panel(u: Client,session: Session){
    const row=profiles.get(key(u.id));
    const stale=row?.hash&&(row.stamp!==stamp(u)||row.owner.id!==session.identity.id||row.owner.epoch!==session.identity.epoch);
    const option=(role: string)=>({role,title:roles.title(role)});
    return reactScreen('personalAccess',{
      token:session.token,uid:u.id,stamp:stamp(u),open:!!row?.hash,stale:!!stale,version:row?.version||'none',
      fixed:u.role&&option(u.role),selected:row?.role,options:['owner','breeder'].map(option)
    });
  }
  function manage({session,b,send,redirect}: { session: Session; b: Fields; send: Send; redirect: Redirect }){
    if(session.admin||session.identity.role!=='admin'||session.role!=='admin')return send(403);
    const u=history.current()?.users.get(Number(b.uid));
    const prior=u&&profiles.get(key(u.id));
    if(!u||String(u.id)!==b.uid||b.stamp!==stamp(u)||b.version!==(prior?.version||'none'))return send(409);
    const {id,epoch}=session.identity;
    if(!id||epoch==null)return send(403);
    const href='/history/u'+u.id;
    if(b.action==='revoke'){
      profiles.set(key(u.id),null);
      return redirect(href);
    }
    if(b.action!=='issue'||!roles.shopper(b.role)||u.role&&b.role!==u.role)return send(400);
    const password=randomBytes(32).toString('base64url');
    profiles.set(key(u.id),{owner:{id,epoch},version:randomUUID(),stamp:stamp(u),role:b.role,hash:hash(password).toString('hex')});
    return send(200,frame('Личный вход',reactScreen('issuedAccess',{
      title:roles.title(b.role),login:'customer.'+u.id,password,account:{name:u.name,href}
    }),session.token,false,'admin'));
  }
  return {current,login,manage,panel};
}
module.exports={create,member};
