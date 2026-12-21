// Для общего контрагента основной счёт организации может быть пуст.
// Берём только повторяющуюся пару из проведённых заказов с теми же условиями.
// Номера счетов и банковские реквизиты для обмена не требуются.
const {condition}=require('./audit');
const {guid,ref,zero}=require('./identity');

async function resolve(query,a){
 const scope={Партнер_Key:a.Партнер_Key,Контрагент_Key:a.Контрагент_Key,Соглашение_Key:a.Ref_Key,
  Организация_Key:a.Организация_Key,Валюта_Key:a.Валюта_Key};
 if(!Object.values(scope).every(guid))return null;
 const keys=['БанковскийСчет_Key','БанковскийСчетКонтрагента_Key'];
 const where=Object.entries(scope).map(([key,id])=>condition([id],key)).join(' and ');
 const rows=await query('Document_ЗаказКлиента',[...keys,...Object.keys(scope),'НомерПоДаннымКлиента'],
  "Posted eq true and DeletionMark eq false and СуммаДокумента gt 0 and НомерПоДаннымКлиента eq '' and "+where,150,'Date desc');
 const old=rows.filter(r=>!r.НомерПоДаннымКлиента&&Object.entries(scope).every(([k,v])=>ref(r[k])===ref(v)));
 const pairs=old.filter(r=>keys.every(k=>guid(r[k])));
 if(pairs.length<2||keys.some(k=>old.some(r=>r[k]&&r[k]!==zero&&ref(r[k])!==ref(pairs[0][k]))))return null;
 const [org,party]=keys.map(k=>ref(pairs[0][k]));
 async function account(kind,id,ownerFields){
  const list=await query('Catalog_БанковскиеСчета'+kind,['Ref_Key','DeletionMark','Закрыт','ВалютаДенежныхСредств_Key',...ownerFields],
   'DeletionMark eq false and '+condition([id],'Ref_Key'),2);
  const r=list[0];
  return list.length===1&&ref(r.Ref_Key)===id&&r.DeletionMark===false&&r.Закрыт===false&&
   ref(r.ВалютаДенежныхСредств_Key)===ref(a.Валюта_Key)?r:null;
 }
 const [own,counter]=await Promise.all([account('Организаций',org,['Owner_Key']),account('Контрагентов',party,['Owner','Owner_Type'])]);
 if(ref(own?.Owner_Key)!==ref(a.Организация_Key)||counter?.Owner_Type!=='StandardODATA.Catalog_Контрагенты'||
    ref(counter.Owner)!==ref(a.Контрагент_Key))return null;
 return {БанковскийСчет_Key:org,БанковскийСчетКонтрагента_Key:party};
}
module.exports={resolve};
