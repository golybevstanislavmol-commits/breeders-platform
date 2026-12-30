'use strict';
const {ref}=require('../src/onec/identity');

// Count all visible archive documents, but only eligible sales in turnover.
// Never combine distinct 1C users just because their displayed names match.
function summary(index){
  const groups=new Map();
  const result={archive:0,assigned:0,missing:0,archiveSales:0,siteSales:0,archiveTotal:0,total:0};
  for(const e of index.visible){
    const archive=e.origin==='archive';
    if(!archive&&!e.sale)continue;
    const manager=ref(e.managerRef)||ref(archive?e.order?.managerRef:e.row?.order?.onec_manager_ref);
    const name=archive&&!manager?'':e.manager?.trim()||'';
    const staff=e.row?.order?.onec_manager_id;
    const key=archive&&!name?'unknown':manager||(name&&staff!=null?'staff:'+staff:name?'name:'+name:'unknown');
    if(!groups.has(key))groups.set(key,{name,documents:0,site:0,archive:0,total:0});
    const row=groups.get(key);
    row.name||=name;
    if(archive){
      result.archive++;
      row.documents++;
      if(manager&&name)result.assigned++;
      else result.missing++;
    }
    if(!e.sale)continue;
    if(archive){row.archive++;result.archiveSales++;result.archiveTotal+=e.total}
    else{row.site++;result.siteSales++}
    result.total+=e.total;
    row.total+=e.total;
  }
  const rows=[...groups.values()];
  for(const row of rows)row.name||='Не указан';
  rows.sort((a,b)=>b.total-a.total||b.documents-a.documents||a.name.localeCompare(b.name,'ru'));
  return {...result,rows};
}
module.exports={summary};
