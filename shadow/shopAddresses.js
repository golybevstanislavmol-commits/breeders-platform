'use strict';
const {randomUUID}=require('node:crypto');
const {ADDR_FIELDS}=require('../src/checkoutFields');
const {addressKey,uniqueAddresses}=require('./deskBuyers');
const {html,tokenField}=require('./view').helpers;

const path='/profile#street';
const fields=[['label','Название адреса',40],...ADDR_FIELDS,['note','Комментарий к адресу',300]];
const limit=100;
const required=k=>k==='city'||k==='street';
const clean=value=>typeof value==='string'?value.trim():'';

function read(values,legacy=false){
  const result={};
  for(const [k,,max] of fields){
    const value=clean(values[k]);
    if(required(k)&&!value&&!(legacy&&k==='city')||value.length>max||/[<>\x00-\x1f]/.test(value))return null;
    result[k]=value;
  }
  return result;
}

// The first item is the default. An empty book is authoritative too.
function replace(personal,addresses){
  // V1 also stored single-line addresses without a city. Keep them editable,
  // never use them to calculate delivery before the customer fills in the city.
  personal.addresses=[...addresses.filter(a=>a.city),...addresses.filter(a=>!a.city)];
  personal.addressVersion=randomUUID();
}
function seed(personal,imported=[],preview=false){
  if(personal.addresses)return;
  const list=imported.map(a=>read(a,true)).filter(Boolean);
  // The old two-field profile could be a truncated copy of a full address.
  // Never guess an apartment when there are several at the same street.
  const old=!preview&&read(personal,true);
  if(old){
    const atHouse=a=>addressKey({city:a.city,street:a.street});
    const matches=list.filter(a=>atHouse(a)===atHouse(old));
    if(matches.length===0)list.unshift(old);
    else if(matches.length===1)list.unshift(matches[0]);
  }
  replace(personal,uniqueAddresses(list).map(a=>({...a,id:randomUUID()})));
  delete personal.street;
}

// Keep the address-book operation separate from the delivery calculator.
// An unedited selection always uses the buyer's stored fields.
function checkout(personal,b,version){
  const list=personal?.addresses||[];
  const id=b.addr&&b.addr!=='new'?b.addr:null;
  const current=id&&list.find(a=>a.id===id);
  if(id&&(!current||!version||version!==personal?.addressVersion||version!==b.addressVersion))
    return {stale:true,error:'Список адресов изменился. Проверьте адрес доставки перед оформлением.'};
  if(current&&b.addr_edit!=='1'){
    if(!current.city)return {error:'Уточните населённый пункт в адресе доставки.'};
    return {address:current};
  }
  const address=read({...b,label:b.addr_label,note:b.addr_note});
  if(!address)return {error:'Проверьте поля адреса. Укажите населённый пункт, улицу и дом.'};
  const duplicate=list.find(a=>a.id!==id&&addressKey(a)===addressKey(address));
  if(duplicate&&id&&b.who!=='other')
    return {error:'Такой адрес уже есть. Выберите его в списке или отмените изменения.'};
  // Explicit new-address entry at an existing destination must not create
  // another row or erase the existing label when the title was left blank.
  if(duplicate&&b.addr==='new'&&version===b.addressVersion){
    address.label=address.label||duplicate.label;
    return {address,save:true,id:duplicate.id};
  }
  return {address,save:true,id};
}

// Commit only after the order succeeds. The profile and checkout share the
// same duplicate, ownership and version checks, including after an await.
function remember(personal,version,values,id){
  if(!personal?.addresses||!version||personal.addressVersion!==version)return false;
  return !!update(personal,{...values,id,addressVersion:version,action:id?'address-save':'address-create'}).to;
}

function update(personal,b){
  if(b.action==='address-cancel')return {to:path};
  const list=personal.addresses;
  const stale={error:'Список адресов изменился. Проверьте актуальные данные и повторите действие.'};
  if(!b.addressVersion||b.addressVersion!==personal.addressVersion)return stale;
  const current=list.find(a=>a.id===b.id);
  const creating=b.action==='address-create';
  if(creating?b.id:!current)return stale;
  switch(b.action){
    case 'address-edit':return {form:current};
    case 'address-confirm':return {remove:current};
    case 'address-delete':replace(personal,list.filter(a=>a!==current));break;
    case 'address-primary':
      if(!current.city)return {form:current,error:'Укажите населённый пункт.'};
      replace(personal,[current,...list.filter(a=>a!==current)]);
      break;
    case 'address-create':
    case 'address-save':{
      if(creating&&list.length>=limit)return {error:'В книге уже 100 адресов. Удалите один из них, чтобы добавить новый.'};
      const item=read(b);
      if(!item)return {form:b,error:'Проверьте длину полей. Укажите населённый пункт, улицу и дом.'};
      if(list.some(a=>a!==current&&addressKey(a)===addressKey(item)))
        return {form:b,error:'Такой адрес уже есть. Выберите его в списке, чтобы изменить.'};
      item.id=current?.id||randomUUID();
      const next=creating?[...list,item]:list.map(a=>a===current?item:a);
      replace(personal,b.primary==='1'?[item,...next.filter(a=>a!==item)]:next);
      break;
    }
    default:return stale;
  }
  return {to:path};
}

function section(profile,{form,remove,error}={}){
  const {addresses:list,addressVersion}=profile.personal;
  const hidden=id=>html`${tokenField(profile.token)}
    <input type="hidden" name="addressVersion" value="${addressVersion}">
    ${id&&html`<input type="hidden" name="id" value="${id}">`}`;
  const cancel=html`<button class="quiet" formnovalidate name="action" value="address-cancel">Отмена</button>`;
  const location=a=>[a.city,a.street,a.flat&&'кв. / офис '+a.flat,a.entrance&&'подъезд '+a.entrance,
    a.floor&&'этаж '+a.floor].filter(Boolean).join(', ');
  const editor=a=>html`<form class="panel ll-address-edit" method="post" action="${path}" autocomplete="off">
    ${hidden(a.id)}
    <div class="ll-address-fields">
      ${fields.map(([k,label,max])=>html`<label>${label}
        <input name="${k}" value="${a[k]||''}" maxlength="${max}" ${required(k)&&'required'}
          ${k==='label'&&html`placeholder="Например, дом или работа"`}></label>`)}
    </div>
    ${list.length>0&&list[0].id!==a.id&&html`<label class="ll-address-default">
      <input type="checkbox" name="primary" value="1" ${a.primary==='1'&&'checked'}> Сделать основным</label>`}
    <div class="ll-address-buttons">
      <button name="action" value="${a.id?'address-save':'address-create'}">Сохранить адрес</button>${cancel}
    </div></form>`;
  return html`<section class="ll-addresses" id="street"><h2>Мои адреса</h2>
    ${error&&html`<p role="alert">${error}</p>`}
    ${remove?html`<form class="panel" method="post" action="${path}">${hidden(remove.id)}
      <h3>Удалить адрес?</h3><p>${location(remove)}</p><p>В оформленных заказах адрес сохранится.</p>
      <div class="ll-address-buttons"><button name="action" value="address-delete">Удалить адрес</button>${cancel}</div>
      </form>`:form?html`<h3>${form.id?'Изменить адрес':'Новый адрес'}</h3>${editor(form)}`:html`
      <p>${list[0]?.city?'Основной адрес подставится при оформлении заказа.':list.length?
        'Для доставки укажите населённый пункт в сохранённом адресе.':'Добавьте первый адрес, чтобы не вводить его при заказе.'}</p>
      ${list.map((a,i)=>html`<form class="panel ll-address" method="post" action="${path}">
        ${hidden(a.id)}
        <div><h3>${a.label||a.city||'Уточните город'}${!i&&a.city&&html`<span>Основной</span>`}</h3>
          <div>${location(a.label?a:{...a,city:''})}</div></div>
        <div class="ll-address-buttons">
          <button class="quiet" name="action" value="address-edit">Изменить</button>
          ${i>0&&a.city&&html`<button class="quiet" name="action" value="address-primary">Сделать основным</button>`}
          <button class="quiet" name="action" value="address-confirm">Удалить</button>
        </div></form>`)}
      ${list.length<limit&&html`<details class="ll-address-add"><summary>+ Добавить адрес</summary>${editor({})}</details>`}
    `}
  </section>`;
}

module.exports={seed,checkout,remember,update,section};
