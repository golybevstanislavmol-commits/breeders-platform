'use strict';
import type { Row } from './serverTypes.cts';

const {frame,filterAdmin}=require('./view.cts').helpers;
const {quantity,productCount}=require('./catalogView.mts');

// Only the editor's display fields and editable flags may reach the browser.
function item({key,label,count,valuesCount,example,canFilter,canDetail,enabled,detail,highlight}: { key: string; label: string; count: number; valuesCount: Row; example: Row; canFilter: Row; canDetail: Row; enabled: Row; detail: Row; highlight: Row }){
  const summary=productCount(count)+' · '+quantity(valuesCount,'значение','значения','значений');
  return {key,label,summary,example,canFilter,canDetail,enabled,detail,highlight:(enabled||detail)&&highlight};
}

function page({token,nonce,rows,revision,saved,error}: { token: string; nonce: string; rows: Parameters<typeof item>[0][] & Row[]; revision: string; saved: boolean; error: string }){
  const title='Фильтры и характеристики';
  const content=filterAdmin({title,token,revision,saved,error,rows:rows.map(item),xml:rows.some((row: Row)=>row.kind==='dept')});
  return frame(title,content,token,false,'admin',0,'account',rows.length?require('./uiAssets.mts').scripts('/filterAdminClient.js',nonce):null);
}
module.exports={page};
