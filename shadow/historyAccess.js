'use strict';
// Individual credentials are independent of both the six demo logins and
// source passwords. No invitation is sent. Re-check on every request.
const {randomUUID,randomBytes,createHash,timingSafeEqual}=require('node:crypto');
const {stamp}=require('./history');
const roles=require('./roles');
const {html,tokenField,frame}=require('./view').helpers;
const hash=s=>createHash('sha256').update(s).digest();
const member=/^customer\.([1-9]\d{0,9})$/;
const key=id=>'history/access/'+id;
function create({access,history,profiles}){
  const current=async identity=>{
    if(!await access.current(identity.owner))return false;
    const index=history.current();
    // During startup no archive has been published yet. Fail closed for the
    // request without treating a temporarily missing index as a revocation.
    if(!index)throw Error('HISTORY_UNAVAILABLE');
    const u=index.users.get(identity.customerId);
    const row=u&&profiles.get(key(u.id));
    return !!row?.hash&&row.version===identity.version&&row.stamp===stamp(u)&&row.role===identity.role&&
      roles.shopper(row.role)&&(!u.role||u.role===row.role)&&row.owner.id===identity.owner.id&&row.owner.epoch===identity.owner.epoch;
  };
  async function login(name,password){
    const customerId=Number(member.exec(name)?.[1]);
    if(!customerId)return null;
    const row=profiles.get(key(customerId));
    if(!timingSafeEqual(hash(password||''),row?.hash?Buffer.from(row.hash,'hex'):Buffer.alloc(32))||!row?.hash)return null;
    const identity={id:name,customerId,owner:row.owner,version:row.version,role:row.role};
    return await current(identity)?identity:null;
  }
  function panel(u,session){
    const row=profiles.get(key(u.id));
    const stale=row?.hash&&(row.stamp!==stamp(u)||row.owner.id!==session.identity.id||row.owner.epoch!==session.identity.epoch);
    return html`<details class="panel ll-h-access"><summary>Личный вход в Shadow · ${stale?'доступ устарел':row?.hash?'выдан':'закрыт'}</summary>
      <p>Для зарегистрированного клиента после проверки личности. Покупатель увидит свои заказы сайта и только подтверждённую вами часть архива. Пароль передайте лично.</p>
      <form action="/history/access" method="post">
        ${tokenField(session.token)}
        <input type="hidden" name="uid" value="${u.id}">
        <input type="hidden" name="stamp" value="${stamp(u)}">
        <input type="hidden" name="version" value="${row?.version||'none'}">
        ${u.role?html`<p>Кабинет · ${roles.title(u.role)}</p><input type="hidden" name="role" value="${u.role}">`:
          html`<label>Кабинет<select name="role" required>
          <option value="">Выберите роль</option>${['owner','breeder'].map(r=>html`<option value="${r}" ${r===row?.role&&'selected'}>${roles.title(r)}</option>`)}
          </select></label>`}
        <div class="actions"><button name="action" value="issue">${row?.hash?'Заменить пароль':'Выдать пароль'}</button>
          ${row?.hash&&html`<button name="action" value="revoke" class="quiet" formnovalidate>Отозвать доступ</button>`}</div>
      </form></details>`;
  }
  function manage({session,b,send,redirect}){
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
    return send(200,frame('Личный вход',html`<h1>Личный вход в Shadow</h1>
      <section class="panel"><h2>${u.name} · ${roles.title(b.role)}</h2>
      <p>Пароль показываем один раз. Передайте его только этому покупателю. Старый пароль больше не действует.</p>
      <label>Логин<input readonly value="customer.${u.id}" autocomplete="off"></label>
      <label>Пароль<input readonly value="${password}" autocomplete="off" spellcheck="false"></label>
      <p>Вход через <a href="/login">/login</a> в другом браузере.</p>
      <a href="${href}">Вернуться к истории клиента</a></section>`,session.token,false,'admin'));
  }
  return {current,login,manage,panel};
}
module.exports={create,member};
