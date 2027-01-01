'use strict';
// Store identifiers, never a name or a 1C reference. Admin edits supply a
// verified staff identity, self-service edits use the current session.
const roles=require('./roles');
const {html,frame,tokenField}=require('./view').helpers;

function key(session){
  const {role,identity}=session;
  if(!roles.manager(role)||!identity?.id||identity.role!==role||!identity.version)return null;
  return 'order-defaults/'+role+'/'+identity.id;
}
function read(store,session){
  const id=key(session);
  if(!id)return null;
  const saved=store.profiles.get(id);
  return saved?.version===session.identity.version?saved:null;
}
function write(store,session,warehouse,manager){
  const id=key(session);
  if(!id)throw Error('staff_identity');
  store.profiles.set(id,{version:session.identity.version,warehouse,manager});
}
// A live manager can never fall back to another employee's binding.
// Keep the selectable list for leads and independent preview accounts.
const unlinked='Попросите администратора привязать ваш аккаунт к пользователю 1С.';
function pin(session,own){
  if(session.role==='manager')return own||(session.identity?.live?{name:unlinked,unlinked:true}:null);
}
// Do not carry an old binding across a change to the accounting directory.
function resolve(store,session,options){
  if(!key(session))return null;
  const saved=read(store,session);
  const pinned=pin(session,options.managers.find(m=>m.id===Number(session.identity.id)));
  const manager=pinned?.unlinked?null:pinned||options.managers.find(m=>m.value===saved?.manager);
  const warehouse=options.warehouses.find(w=>w.id===saved?.warehouse);
  return {manager,pinned,warehouse,first:!saved,stale:!!saved&&(!manager||!warehouse)};
}
function rememberOrder(store,session,record){
  if(!key(session)||record.draft||record.repeatedFrom||read(store,session))return;
  const {orderWarehouse,onec_manager_id,managerRevision}=record.details;
  if(orderWarehouse&&onec_manager_id&&Number.isInteger(managerRevision))
    write(store,session,orderWarehouse,onec_manager_id+':'+managerRevision);
}

function page(session,options,prefs,error){
  const {role,token}=session;
  const {warehouse,manager,pinned}=prefs;
  const available=options.managers.length&&options.warehouses.length&&!pinned?.unlinked;
  return frame('Настройки заказов',html`<div class="ll-dash">
    <a href="/account">← Мой кабинет</a>
    <h1>Настройки заказов</h1>
    <p>Склад и менеджер 1С подставятся в новые заказы и повторы. Уже созданные заказы останутся без изменений.</p>
    ${error&&html`<p role="alert">${error}</p>`}
    ${!error&&!pinned?.unlinked&&prefs.stale&&html`<p role="alert">Склад или привязка менеджера изменились. Выберите доступное значение.</p>`}
    <form class="panel" method="post" action="/profile" autocomplete="off">${tokenField(token)}
      <label>Склад заказа
        <select name="orderWarehouse" required>
          <option value="" disabled ${!warehouse&&'selected'}>Выберите склад</option>
          ${options.warehouses.map(w=>html`<option value="${w.id}" ${warehouse?.id===w.id&&'selected'}>${w.name}</option>`)}
        </select>
      </label>
      ${pinned?html`<p>Менеджер 1С · <b>${pinned.name}</b></p>`:html`<label>Менеджер 1С
        <select name="order_manager" required>
          <option value="" disabled ${!manager&&'selected'}>Выберите менеджера</option>
          ${options.managers.map(m=>html`<option value="${m.value}" ${manager?.value===m.value&&'selected'}>${m.name}</option>`)}
        </select>
      </label>`}
      ${!available&&!pinned?.unlinked&&html`<p role="alert">Не удалось получить доступные склады или менеджеров. Попробуйте позже.</p>`}
      <div class="actions">
        <button name="action" value="save" ${!available&&'disabled'}>Сохранить</button>
        ${!prefs.first&&html`<button name="action" value="reset" class="quiet" formnovalidate>Сбросить выбор</button>`}
      </div>
    </form>
    <p class="ll-hint">Для разового изменения выберите другое значение в форме заказа. Настройки профиля сохранятся.</p>
  </div>`,token,false,role);
}
function handle({store,session,options,post,b,send,redirect}){
  const prefs=resolve(store,session,options);
  if(!prefs)return send(403);
  if(!post)return send(200,page(session,options,prefs));
  const remember=b.action==='remember';
  const status=(saved,code=200)=>send(code,JSON.stringify({saved}),'application/json');
  if(Object.keys(b).some(k=>!['action','token','order_manager','orderWarehouse'].includes(k)))return send(422);
  if(b.action==='reset'){
    if(prefs.first||!prefs.stale&&(prefs.warehouse.id!==b.orderWarehouse||
      !prefs.pinned&&prefs.manager.value!==b.order_manager))return send(409,page(session,options,prefs,'Настройки изменились. Проверьте текущий выбор.'));
    store.profiles.set(key(session),null);
    return redirect('/profile');
  }
  if(!remember&&b.action!=='save')return send(422);
  const manager=prefs.pinned||options.managers.find(m=>m.value===b.order_manager);
  const warehouse=options.warehouses.find(w=>w.id===b.orderWarehouse);
  if(!manager||manager.unlinked||!warehouse||b.order_manager&&manager.value!==b.order_manager){
    if(remember)return status(false,422);
    return send(422,page(session,options,prefs,'Проверьте склад и менеджера. Список мог измениться.'));
  }
  // A delayed first-selection request cannot overwrite explicit settings,
  // even if it was sent from another tab before the profile was updated.
  if(remember&&!prefs.first)return status(false);
  write(store,session,warehouse.id,manager.value);
  if(remember)return status(true);
  session.profile.defaultsSaved=true;
  return redirect('/account');
}
module.exports={resolve,rememberOrder,handle,read,write,key,pin};
