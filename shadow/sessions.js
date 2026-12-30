'use strict';
const roles=require('./roles');
const minute=60000,day=1440*minute;
const cookieId=/^[\w-]{43}$/;

// One process owns the Shadow volume. Never put a usable browser cookie in
// SQLite. Bind each encrypted record to its index and its expiration time.
function vault(db,{seal,open,hash}){
  db.exec(`
    CREATE TABLE IF NOT EXISTS shadow_sessions(
      id TEXT PRIMARY KEY, login TEXT, expires INTEGER NOT NULL, data BLOB NOT NULL);
    CREATE INDEX IF NOT EXISTS session_expiry ON shadow_sessions(expires);
    CREATE INDEX IF NOT EXISTS session_login ON shadow_sessions(login) WHERE login IS NOT NULL;
    CREATE TRIGGER IF NOT EXISTS clear_temporary_shoppers AFTER DELETE ON shadow_sessions
    BEGIN
      DELETE FROM shadow_profiles WHERE name IN (
        'personal/acting.owner/'||OLD.id, 'cart/personal/acting.owner/'||OLD.id,
        'personal/acting.breeder/'||OLD.id, 'cart/personal/acting.breeder/'||OLD.id
      );
    END;
  `);
  const read=db.prepare('SELECT expires,data FROM shadow_sessions WHERE id=? AND expires>?');
  // Renewals and role switches are updates. Only a real deletion clears
  // temporary shopping data (logout, invalidated access or expiration).
  const write=db.prepare(`INSERT INTO shadow_sessions(id,login,expires,data) VALUES(?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET login=excluded.login,expires=excluded.expires,data=excluded.data`);
  const remove=db.prepare('DELETE FROM shadow_sessions WHERE id=?');
  const revoke=db.prepare('DELETE FROM shadow_sessions WHERE login=?');
  const sweep=db.prepare('DELETE FROM shadow_sessions WHERE expires<=?');
  const index=id=>hash(['session',id]);
  const trial=id=>hash(['trial-login',id]);
  const label=(id,expires)=>'session/v1/'+id+'/'+expires;
  return {
    previewId:index,
    load(sid,now){
      const id=index(sid),row=read.get(id,now);
      if(!row)return null;
      const {expires}=row;
      const saved=open(label(id,expires),row.data);
      return {...saved,expires};
    },
    save(sid,{origin,identity,role,token,expires,admin,customer}){
      // Persist access only. No rendered profiles, carts, order histories,
      // form drafts, checkout authorizations or customer contact details.
      const id=index(sid);
      const login=!admin&&roles.loginName(role)===identity.id?trial(identity.id):null;
      const data={origin,identity,role,token,admin,
        customer:customer&&{role,subject:customer.subject,stamp:customer.stamp}};
      write.run(id,login,expires,seal(label(id,expires),data));
    },
    delete:sid=>remove.run(index(sid)),
    revoke:login=>revoke.run(trial(login)),
    sweep:now=>sweep.run(now)
  };
}

function create({storage,training,clock}){
  const ttl=training?30*minute:90*day;
  // The cache holds transient forms and mutable request state. Its eviction
  // cannot sign out another browser. Stale async requests compare by reference.
  const cache=new Map();
  let nextSweep=0;
  function resume(sid,origin,now){
    if(now>=nextSweep){
      storage?.sweep(now);
      for(const [id,s] of cache){
        if(s.expires<=now||storage&&s.lastSeen<=now-day)cache.delete(id);
      }
      nextSweep=now+60*minute;
    }
    if(!sid||!cookieId.test(sid))return null;
    let s=cache.get(sid);
    if(!s){
      const saved=storage?.load(sid,now);
      if(!saved||saved.origin!==origin)return null;
      s={...saved,profile:{}};
      if(s.admin){
        s.application={};
        if(!s.customer){
          const {version,temporary}=s.identity;
          s.workspaces=new Map([[s.role,{version,profile:s.profile,temporary:temporary&&version}]]);
        }
      }
      cache.set(sid,s);
    }
    if(s.origin!==origin||s.expires<=now)return null;
    s.lastSeen=now;
    return s;
  }
  function set(id,session){
    storage?.save(id,session);
    session.lastSeen=clock();
    cache.set(id,session);
  }
  function renew(id,s){
    const expires=clock()+ttl;
    // Coalesce clicks, parallel requests and typing into at most one write
    // per minute. A role switch always persists the new scope and form token.
    if(training||expires-s.expires<minute)return false;
    storage?.save(id,{...s,expires});
    s.expires=expires;
    return true;
  }
  return {
    ttl,resume,set,renew,get:id=>cache.get(id),
    delete(id){
      storage?.delete(id);
      cache.delete(id);
    },
    revoke(login){
      storage?.revoke(login);
      for(const [id,s] of cache)if(!s.admin&&s.identity.id===login)cache.delete(id);
    }
  };
}
module.exports={vault,create};
