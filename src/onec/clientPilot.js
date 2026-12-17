// One new individual only. The caller supplies the approved identity and transport.
// Never adopt or update a pre-existing directory entry by name.
const partners='Catalog_Партнеры',parties='Catalog_Контрагенты';
const guid=v=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v)&&!/^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(v);
async function createClient(name,io){
 if(typeof name!=='string'||!name.trim()||name.length>60||/[\x00-\x1f&%#+?]/.test(name))throw Error('name');
 const lookup=(set,fields)=>io.read(set,['Ref_Key','Description','DeletionMark',...fields],"Description eq '"+name.replaceAll("'","''")+"'",2);
 for(const set of [partners,parties])if((await lookup(set,[])).length)throw Error('duplicate');
 async function create(set,data){
   const key=await io.create(set,{Description:name,...data});
   const rows=await lookup(set,Object.keys(data));
   const r=rows[0];
   if(rows.length!==1||!guid(r.Ref_Key)||r.DeletionMark!==false||r.Description!==name||
     (key&&key!==r.Ref_Key)||Object.keys(data).some(k=>r[k]!==data[k]))throw Error('verify');
   await io.remember(set,r.Ref_Key);
   return r.Ref_Key;
 }
 const partner=await create(partners,{Клиент:true,ЮрФизЛицо:'ЧастноеЛицо'});
 const party=await create(parties,{Партнер_Key:partner,ЮрФизЛицо:'ФизЛицо'});
 return {partner,party};
}
module.exports={createClient};
