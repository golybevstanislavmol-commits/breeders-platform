'use strict';
const {html}=require('../../html');
const labels=require('../clientLabels');
const {alternateBuyer}=require('../../department');

// The caller supplies the work/ownership predicate. Never expand the actor's scope on a match.
function build(input={},start=3){
 const q=typeof input.q==='string'?input.q.trim().replace(/\s+/gu,' ').slice(0,160):'';
 const page=/^[1-9]\d{0,6}$/.test(input.page)?Number(input.page):1;
 const args=[];
 const bind=value=>{args.push(value);return '$'+(start+args.length-1);};
 let where='';
 if(q){
   const ref=bind(q.replace(/^№\s*/,''));
   const terms=[`o.id::text=${ref}`,`${labels.fold('s.number')}=${labels.fold(ref+'::text')}`,
     `(${ref} ~ '^[0-9]+$' AND right(s.number,length(${ref}))=${ref})`];
   if(!q.startsWith('№')){
     const key=bind(labels.searchKey(q));
     terms.push(labels.matchesValue("concat_ws(' ',c.name,c.city,c.owner)",key),
       `EXISTS(SELECT FROM users u WHERE u.id=c.uid AND ${labels.matchesValue('u.kennel',key)})`,
       `EXISTS(SELECT FROM kennel_sites k WHERE k.user_id=c.uid AND ${labels.matchesValue('k.title',key)})`);
     const digits=/^[+\d()\s-]+$/.test(q)?q.replace(/\D/g,''):'';
     if(digits.length>=3&&digits.length<=15){
       const v=bind(digits.replace(/^[78](?=\d{10}$)/,''));
       for(const field of ['c.phone',"o.details->>'phone'","o.details->'buyer'->>'phone'","o.details->>'buyer_phone'","o.details->>'recipientPhone'"])
         terms.push(`strpos(regexp_replace(${field},'[^0-9]','','g'),${v})>0`);
       if(/^(?:7|8)?\d{10}$/.test(digits))terms.push(`NOT c.stopped AND c.subject IN (WITH latest AS (
         SELECT DISTINCT ON(subject) subject,manager,result FROM analytics_actions ORDER BY subject,id DESC)
         ${alternateBuyer(v)})`);
     }
   }
   where=' AND ('+terms.join(' OR ')+')';
 }
 const limit=`LIMIT 101 OFFSET ${bind(100*(page-1))}`;
 return {where,limit,args,attach(rows){
   const more=rows.length>100;
   if(more)rows.pop();
   rows.search={q,page,more};
 }};
}
function form(search){
 if(!search)return '';
 const {page,q,more,archive}=search;
 const href=p=>'?'+new URLSearchParams({q,page:String(p),...(archive?{history:'1'}:{})});
 return html`<form method="get" class="form">${archive&&html`<input type="hidden" name="history" value="1">`}<label>Номер заказа, телефон, клиент, город, питомник или ответственный
   <input type="search" name="q" maxlength="160" value="${q}"></label><button class="btn">Найти заказ</button></form>
   ${(page>1||more)&&html`<nav class="iam-actions" aria-label="Страницы заказов">
     ${page>1&&html`<a href="${href(page-1)}">Предыдущая страница</a>`}Страница ${page}
     ${more&&html`<a href="${href(page+1)}">Следующая страница</a>`}</nav>`}`;
}
module.exports={build,form};
