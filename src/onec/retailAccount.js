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
 const rows=await query('Document_ЗаказКлиента',['Комментарий','ТребуетсяДоставка','АдресДоставки'],where,100,'Date desc');
 if(!rows.length)throw Error('history');
 const count=fn=>rows.filter(fn).length;
 const stats={orders:rows.length,withNote:count(r=>r.Комментарий?.trim()),phoneInNote:count(r=>require('./retail').numbers(r.Комментарий).size>0),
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
module.exports={configured,refresh,verify,accountName};
