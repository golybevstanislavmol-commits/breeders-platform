'use strict';
const {randomBytes, timingSafeEqual,createHash}=require('node:crypto');
const bcrypt=require('bcryptjs');
const {readOwner}=require('./source');
const {normalize:loginPhone}=require('./deskPhone');

const digest=s=>createHash('sha256').update(s).digest();
// Keep the same phone normalization as the shop. Never search for arbitrary
// customer logins: the only permitted identity is the configured administrator.
function normalize(value){
  if(typeof value!=='string'||!/^\+?[\d\s().-]{10,40}$/.test(value.trim()))return null;
  let digits=value.replace(/\D/g,'');
  if(digits.length===11&&digits.startsWith('8'))digits='7'+digits.slice(1);
  if(digits.length===10)digits='7'+digits;
  return /^7\d{10}$/.test(digits)?'+'+digits:null;
}
function ownerAccess(env,lookup=readOwner){
  const number=normalize(env.SHADOW_PHONE);
  if(!number||!env.SHADOW_SOURCE_URL||typeof lookup!=='function')throw Error('OWNER_CONFIG');
  const fake=bcrypt.hashSync(randomBytes(32).toString('hex'),10);
  const owner=includeHash=>lookup(env.SHADOW_SOURCE_URL,number,{ca:env.SHADOW_PG_CA,includeHash});
  const current=async identity=>{
    const account=await owner(false);
    return !!account&&identity.id===account.id&&identity.epoch===account.epoch;
  };
  async function login(phone,password){
    const same=timingSafeEqual(digest(loginPhone(phone)||''),digest(number));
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
module.exports={ownerAccess,normalize};
