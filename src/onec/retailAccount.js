// Один общий покупатель. Только GET, без поиска частных карточек или записи контактов.
const {read,condition}=require('./audit');
const {guid}=require('./identity');
const accountName=value=>/^розничный (покупатель|клиент)$/i.test(String(value||'').trim());
let current=null,loading;
function configured(env=process.env){
 const {ONEC_RETAIL_PARTNER:partner,ONEC_RETAIL_PARTY:party}=env;
 if(partner||party)return guid(partner)&&guid(party)?{partner,party}:null;
 return env===process.env?current:null;
}
async function agreement(query,partner,party){
 if(!guid(partner)||!guid(party))return null;
 const where='DeletionMark eq false and '+condition([partner],'Партнер_Key')+' and '+condition([party],'Контрагент_Key');
 const fields=['Ref_Key','Статус','Партнер_Key','Контрагент_Key','Организация_Key','Валюта_Key','ЦенаВключаетНДС','ВидЦен_Key',
  'ИспользуютсяДоговорыКонтрагентов','ДатаНачалаДействия','ДатаОкончанияДействия','ЭтапыГрафикаОплаты'];
 const rows=await query('Catalog_СоглашенияСКлиентами',fields,where,20);
 const today=new Date(Date.now()+10800000).toISOString().slice(0,10);
 const active=rows.filter(r=>r.Партнер_Key===partner&&r.Контрагент_Key===party&&r.Статус==='Действует'&&
  !r.ИспользуютсяДоговорыКонтрагентов&&r.ЦенаВключаетНДС&&guid(r.Ref_Key)&&
  (!r.ДатаНачалаДействия||r.ДатаНачалаДействия.slice(0,10)<=today)&&
  (!r.ДатаОкончанияДействия||r.ДатаОкончанияДействия.startsWith('0001')||r.ДатаОкончанияДействия.slice(0,10)>=today));
 return rows.length<20&&active.length===1?active[0]:null;
}
async function verify(query=read,env=process.env){
 const filter="DeletionMark eq false and (Description eq 'Розничный клиент' or Description eq 'Розничный покупатель')";
 const find=async(name,fields)=>{
  const rows=await query('Catalog_'+name,['Ref_Key','Description',...fields],filter,2);
  if(rows.length!==1||!guid(rows[0].Ref_Key)||!accountName(rows[0].Description))throw Error('identity');
  return rows[0];
 };
 const p=await find('Партнеры',[]),c=await find('Контрагенты',['Партнер_Key']);
 const partner=p.Ref_Key,party=c.Ref_Key;
 if(c.Партнер_Key!==partner||env.ONEC_RETAIL_PARTNER&&partner!==env.ONEC_RETAIL_PARTNER||
  env.ONEC_RETAIL_PARTY&&party!==env.ONEC_RETAIL_PARTY)throw Error('identity');
 const where='DeletionMark eq false and Posted eq true and '+condition([partner],'Партнер_Key')+' and '+condition([party],'Контрагент_Key');
 const rows=await query('Document_ЗаказКлиента',['Комментарий','ТребуетсяДоставка','АдресДоставки','Соглашение_Key'],where,100,'Date desc');
 if(!rows.length)throw Error('history');
 const terms=await agreement(query,partner,party);
 if(!terms||!rows.some(r=>r.Соглашение_Key===terms.Ref_Key))throw Error('agreement');
 const count=fn=>rows.filter(fn).length;
 const stats={orders:rows.length,agreementMatches:count(r=>r.Соглашение_Key===terms.Ref_Key),withNote:count(r=>r.Комментарий?.trim()),phoneInNote:count(r=>require('./retail').numbers(r.Комментарий).size>0),
   addressInNote:count(r=>require('./commentStats').patterns.address.test(r.Комментарий)),delivery:count(r=>r.ТребуетсяДоставка),addressField:count(r=>r.АдресДоставки?.trim())};
 return {partner,party,stats};
}
async function refresh(){
 if(!loading)loading=verify().then(({partner,party,stats})=>{
  current={partner,party};
  console.log('ut-retail verified',JSON.stringify(stats));
 }).catch(()=>console.error('ut-retail verification unavailable')).finally(()=>{loading=null});
 return loading;
}
module.exports={agreement,configured,refresh,verify,accountName};
