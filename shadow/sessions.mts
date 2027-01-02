import type { DatabaseSync } from 'node:sqlite';
import type { Owner } from './access.mts';
import { staff, loginName, type Role } from './roles.mts';

export type Identity = {
  id: string;
  role: Role;
  owner?: Owner;
  version?: string;
  temporary?: boolean;
  epoch?: string;
  live?: boolean;
  customerId?: number;
  staffEpoch?: string;
  passwordRevision?: string;
};
type Customer = { role: Role; subject: string; stamp: string };
type Draft = { savedAt: number; address: string; fields: Record<string, string>; lines: unknown[] };
type Edit = {
  draftRevision: string;
  repeat: string | undefined;
  draft: Draft;
  change: { source: string } | null | undefined;
};
type Form = Partial<Edit> & { done?: { url: string }; flushed?: boolean };
type Binding = {
  origin: string;
  identity: Identity;
  role: Role;
  token: string;
  admin?: (Owner & { role: 'admin' }) | undefined;
  customer?: Customer | undefined;
  employee?: (Identity & { name?: string }) | undefined;
};
type Payload = Binding & { edits?: Edit[] };
type Cipher = {
  seal(label: string, value: Payload): Uint8Array;
  open(label: string, raw: Uint8Array): Payload;
  hash(parts: [string, string]): string;
};
type Stored = Binding & { expires: number; forms?: Map<string | symbol, Form> };
type Profile = Record<string, unknown>;
type Workspace = { profile: Profile; version: string | undefined; temporary: string | false | undefined };
export type Session = Stored & {
  profile: Profile;
  lastSeen?: number;
  application?: Record<string, unknown>;
  workspaces?: Map<Role, Workspace>;
  saveDrafts?: () => void;
};
type Options = {
  storage?: ReturnType<typeof vault> | null;
  training?: boolean;
  clock: () => number;
};

const minute=60000,day=1440*minute;
const cookieId=/^[\w-]{43}$/;
export function currentDraft(draft: Draft | null | undefined, now = Date.now()): draft is Draft {
  return draft != null && Number.isSafeInteger(draft.savedAt) && draft.savedAt > now - day;
}

// One process owns the Shadow volume. Never put a usable browser cookie in
// SQLite. Bind each encrypted record to its index and its expiration time.
export function vault(db: DatabaseSync, { seal, open, hash }: Cipher){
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
  const index=(id: string)=>hash(['session',id]);
  const trial=(id: string)=>hash(['trial-login',id]);
  const label=(id: string, expires: number)=>'session/v1/'+id+'/'+expires;
  return {
    previewId:index,
    load(sid: string, now: number): Stored | null {
      const id=index(sid),row=read.get(id,now);
      if (!row || typeof row.expires !== 'number' || !(row.data instanceof Uint8Array)) return null;
      const {expires}=row;
      const {edits,...saved}=open(label(id,expires),row.data);
      // An autosave is only input to a newly authorized edit. No HTTP
      // request can present a Symbol as a previously issued form key.
      const restored: Stored = { ...saved, expires };
      if (staff(saved.role) && edits?.length) {
        restored.forms = new Map(edits.filter(e => currentDraft(e.draft, now))
          .map(e => [Symbol(), { ...e, flushed: true }]));
      }
      return restored;
    },
    save(sid: string, { origin, identity, role, token, expires, admin, customer, employee, forms }: Stored, now = Date.now()) {
      const id=index(sid);
      const login=!admin&&loginName(role)===identity.id?trial(identity.id):null;
      const data: Payload = {origin,identity,role,token,admin,...(employee && {employee}),
        customer:customer&&{role,subject:customer.subject,stamp:customer.stamp}};
      // Only the bounded, parsed edit payload and its binding. Never store
      // the original POST, form keys, checkout rights or rendered profiles.
      if(staff(role)&&forms?.size){
        const edits: Edit[] = [];
        for(const {draftRevision,repeat,draft,change,done} of forms.values()){
          if(!done&&draftRevision&&currentDraft(draft,now))
            edits.push({draftRevision,repeat,draft,change:change&&{source:change.source}});
        }
        if(edits.length)data.edits=edits;
      }
      write.run(id,login,expires,seal(label(id,expires),data));
    },
    delete: (sid: string) => remove.run(index(sid)),
    revoke: (login: string) => revoke.run(trial(login)),
    sweep: (now: number) => sweep.run(now)
  };
}

export function create({ storage, training, clock }: Options) {
  const ttl=training?30*minute:90*day;
  // The cache holds transient forms and mutable request state. Its eviction
  // cannot sign out another browser. Stale async requests compare by reference.
  const cache = new Map<string, Session>();
  function remember(id: string, s: Session) {
    if(storage&&!training&&staff(s.role)){
      Object.defineProperty(s,'saveDrafts',{configurable:true,value:()=>{
        const now=clock();
        if(cache.get(id)===s&&s.expires>now)storage.save(id,s,now);
      }});
    }
    cache.set(id,s);
  }
  let nextSweep=0;
  function resume(sid: string | undefined, origin: string, now: number) {
    if(now>=nextSweep){
      storage?.sweep(now);
      for(const [id,s] of cache){
        if (s.expires <= now || storage && s.lastSeen !== undefined && s.lastSeen <= now - day) cache.delete(id);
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
        if(!s.customer&&!s.employee){
          const {version,temporary}=s.identity;
          s.workspaces=new Map([[s.role,{version,profile:s.profile,temporary:temporary&&version}]]);
        }
      }
      remember(sid,s);
    }
    if(s.origin!==origin||s.expires<=now)return null;
    s.lastSeen=now;
    return s;
  }
  function set(id: string, session: Session) {
    storage?.save(id,session,clock());
    session.lastSeen=clock();
    remember(id,session);
  }
  function renew(id: string, s: Session) {
    const expires=clock()+ttl;
    // Coalesce clicks, parallel requests and typing into at most one write
    // per minute. A role switch always persists the new scope and form token.
    if(training||expires-s.expires<minute)return false;
    storage?.save(id,{...s,expires},clock());
    s.expires=expires;
    return true;
  }
  return {
    ttl,resume,set,renew,get: (id: string) => cache.get(id),
    delete(id: string) {
      storage?.delete(id);
      cache.delete(id);
    },
    revoke(login: string) {
      storage?.revoke(login);
      for(const [id,s] of cache)if(!s.admin&&s.identity.id===login)cache.delete(id);
    }
  };
}
