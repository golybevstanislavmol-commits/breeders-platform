'use strict';

const {frame,filterAdmin}=require('./view').helpers;
const {quantity,productCount}=require('./catalogView.mts');

// Only the editor's display fields and editable flags may reach the browser.
function item({key,label,count,valuesCount,example,canFilter,canDetail,enabled,detail,highlight}){
  const summary=productCount(count)+' · '+quantity(valuesCount,'значение','значения','значений');
  return {key,label,summary,example,canFilter,canDetail,enabled,detail,highlight:(enabled||detail)&&highlight};
}

function page({token,nonce,rows,revision,saved,error}){
  const title='Фильтры и характеристики';
  const content=filterAdmin({title,token,revision,saved,error,rows:rows.map(item),xml:rows.some(row=>row.kind==='dept')});
  return frame(title,content,token,false,'admin',0,'account',rows.length?require('./uiAssets.mts').scripts('/filterAdminClient.js',nonce):null);
}
module.exports={page};
