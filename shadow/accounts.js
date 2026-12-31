'use strict';

// The production identity is checked by access.js and can only ever be admin.
// Local review identities have fixed logins. Only a fresh owner-issued secret
// grants access, and each request also checks the owner's current access epoch.
const {randomBytes,randomUUID,createHash,timingSafeEqual}=require('node:crypto');
const roles=require('./roles');
const local=roles.names.filter(roles.loginName);
const sameOwner=(a,b)=>!!a&&!!b&&a.id===b.id&&a.epoch===b.epoch;
const principal=user=>user.role==='admin'?{id:user.id,epoch:user.epoch}:user.owner;
// These are 256-bit random machine credentials, never human-chosen passwords.
const hash=secret=>createHash('sha256').update(secret).digest();
const allowedFields=new Set(['role','token','action','version']);

function create({access,profiles,expire}){
  const read=(role,owner)=>{
    const row=profiles?.get(role);
    return sameOwner(row?.owner,owner)?row:null;
  };
  async function current(identity){
    if(identity.role==='admin')return access.current(principal(identity));
    if(!local.includes(identity.role)||!await access.current(identity.owner))return false;
    const row=read(identity.role,identity.owner);
    return !!row?.hash&&row.version===identity.version;
  }
  async function login(phone,password){
    const role=local.find(name=>roles.loginName(name)===phone?.trim());
    if(!role){
      const owner=await access.login(phone,password);
      return owner&&{id:owner.id,epoch:owner.epoch,role:'admin'};
    }
    const row=profiles?.get(role);
    const expected=row?.hash?Buffer.from(row.hash,'hex'):Buffer.alloc(32);
    if(!timingSafeEqual(hash(password||''),expected)||!row?.hash)return null;
    const user={id:roles.loginName(role),role,version:row.version,owner:row.owner};
    return await current(user)?user:null;
  }
  // One applicant principal, one isolated application. Reload on every access
  // so separate sessions see changes immediately and stale form IDs are checked.
  function applicationBox(identity,localBox){
    if(identity.role!=='applicant'&&!roles.staff(identity.role))return;
    const record=()=>read('applicant',principal(identity));
    return {
      // Admin role switches share their own inbox. A live applicant has
      // no staff reader for a form stored only in their personal session.
      get sessionOnly(){return !!identity.live&&!!localBox&&!record()?.hash},
      get(){
        const row=record();
        return row?.hash?row.application:localBox?.application||null;
      },
      set(data){
        const row=record();
        if(!row?.hash&&localBox){
          localBox.application=data||null;
          return;
        }
        if(!row?.hash)throw Error('APPLICANT_UNAVAILABLE');
        profiles.set('applicant',{...row,application:data||null});
      }
    };
  }
  function manage({session,post,b,send,redirect}){
    if(session.role!=='admin'||session.identity.role!=='admin')return send(403);
    const owner=principal(session.identity);
    if(!profiles||!owner.id||owner.epoch==null)return send(503);
    const {frame,html}=require('./view').helpers;
    if(post){
      if(!local.includes(b.role)||!['issue','revoke'].includes(b.action)||
          Object.keys(b).some(k=>!allowedFields.has(k)))return send(400);
      const prior=read(b.role,owner);
      if(b.version!==(prior?.version||'none')||b.action==='revoke'&&!prior?.hash)
        return send(409,'Доступ уже изменился. Обновите страницу.','text/plain');
      const password=b.action==='issue'?randomBytes(32).toString('base64url'):null;
      profiles.set(b.role,{owner,version:randomUUID(),hash:password?hash(password).toString('hex'):null,
        application:prior?.application||null});
      expire(b.role);
      if(!password)return redirect('/roles');
      return send(200,frame('Пароль выдан',html`<section class="panel">
        <h1>${roles.title(b.role)}</h1>
        <p>Сохраните пароль сейчас. После закрытия страницы можно будет только выпустить новый.</p>
        <label>Логин<input value="${roles.loginName(b.role)}" readonly autocomplete="off"></label>
        <label>Пароль<input value="${password}" readonly autocomplete="off" spellcheck="false"></label>
        <p>Вход по адресу <code>/roles/${b.role}</code>. Откройте его в другом профиле браузера или выйдите из кабинета администратора.</p>
        <p><a href="/roles">К управлению доступом</a></p>
      </section>`,session.token,true,'admin'));
    }
    return send(200,frame('Управление доступом',html`<h1>Управление доступом</h1>
      <p><a href="/preview">Войти в кабинет без смены пароля</a></p>
      <p>У каждого кабинета свой логин. Смена или отзыв пароля завершит все сеансы этого логина.</p>
      <p>У менеджеров есть доступ к заказам и контактам клиентов. Выдавайте пароли только доверенным сотрудникам.</p>
      <div class="role-grid">${local.map(role=>{
        const row=read(role,owner);
        return html`<section class="panel">
          <h2>${roles.title(role)}</h2><p><code>${roles.loginName(role)}</code></p>
          <p>${row?.hash?'Доступ открыт':'Доступ закрыт'}</p>
          <form method="post" action="/roles">
            <input type="hidden" name="token" value="${session.token}">
            <input type="hidden" name="role" value="${role}">
            <input type="hidden" name="version" value="${row?.version||'none'}">
            <div class="actions">
              <button name="action" value="issue">${row?.hash?'Заменить пароль':'Выдать пароль'}</button>
              ${row?.hash&&html`<button class="quiet" name="action" value="revoke">Отозвать доступ</button>`}
            </div>
          </form>
        </section>`;
      })}</div>`,session.token,true,'admin'));
  }
  return {login,current,applicationBox,manage};
}
module.exports={create};
