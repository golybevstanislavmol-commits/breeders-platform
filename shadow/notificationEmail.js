'use strict';

const {domainToASCII}=require('node:url');
const {EMAIL_RE}=require('../src/input');
const {html}=require('./view').helpers;

const limit=200;
const error='Проверьте email для уведомлений. Укажите один адрес, например name@example.ru.';
const control=/[\p{Cc}\p{Cf}]/u;

function parse(value){
  if(value===undefined)return '';
  if(typeof value!=='string'||control.test(value))return null;
  const raw=value.trim().toLowerCase();
  if(!raw)return '';
  if(raw.length>limit||!EMAIL_RE.test(raw))return null;
  const [local,host]=raw.split('@');
  if(local.length>64||local.startsWith('.')||local.endsWith('.')||local.includes('..')||
    !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local))return null;
  // Validate the host before IDN conversion so URL syntax cannot be stripped
  // from an invalid address and accidentally select a different recipient.
  if(!/^[\p{L}\p{N}.-]+$/u.test(host)||/\.\d+$/.test(host))return null;
  const domain=domainToASCII(host);
  if(!domain||domain.split('.').some(label=>!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)))return null;
  const email=local+'@'+domain;
  return email.length<=limit?email:null;
}

function field(value){
  const text=typeof value==='string'&&value.length<=limit&&!control.test(value)?value:'';
  return html`<label>Email для уведомлений <small>Необязательно</small>
    <input type="email" name="email" autocomplete="email" autocapitalize="none" spellcheck="false"
      maxlength="${limit}" value="${text}" placeholder="name@example.ru">
    <small>Уведомления будут доступны после подтверждения email. На стенде отправка писем отключена.</small>
  </label>`;
}

module.exports={parse,field,error};
