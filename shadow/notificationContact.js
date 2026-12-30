'use strict';
const {randomUUID}=require('node:crypto');
const {parse}=require('./notificationEmail');

// The applicant and the approved customer share a contact only for the
// same live principal. Review logins, impersonation and demos stay separate.
// Never infer verification or marketing consent from the V1 users.email.
async function open({session,profiles,personalKey,personalVersion,liveAccess,current}){
  const {identity,profile}=session;
  const local=session.customer||identity.temporary;
  const key='notifications/'+(identity.live?'live/'+identity.id:personalKey);
  const version=identity.live?identity.epoch:personalVersion;
  const read=()=>{
    const row=local?profile.notification:profiles.get(key);
    return row?.version===version?row:null;
  };
  const write=email=>{
    const row={version,email,email_verified_at:null,revision:randomUUID()};
    if(local)profile.notification=row;
    else profiles.set(key,row);
  };
  if(identity.live&&!read()&&liveAccess?.email){
    const email=parse(await liveAccess.email(identity))||'';
    if(current()&&!read())write(email);
  }
  const revision=()=>read()?.revision||'none';
  return {
    get:()=>read()?.email||'',revision,
    set(email,expected=revision()){
      if(!current()||revision()!==expected)return false;
      if((read()?.email||'')!==email)write(email);
      return true;
    }
  };
}
module.exports={open};
