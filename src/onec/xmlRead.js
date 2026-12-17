const {read,condition}=require('./audit'),{group}=require('./availability');
const k='Номенклатура_Key',w='Склад_Key';
const log=(...args)=>console.log('ymcheck9',...args);
const norm=x=>String(x??'').trim().toUpperCase();
async function pages(set,fields,filter='',order='Ref_Key'){
 const arr=[];
 for(;;){
 const a=await read(set,fields,filter,1500,order,arr.length);
 if(!a.length)return arr;
 if(arr.length>=200000||arr.length&&JSON.stringify(arr[0])===JSON.stringify(a[0]))throw Error('pagination');
 arr.push(...a);
 }
}
async function run(db){
 if((await db.query("SELECT 1 FROM settings WHERE key='ym_read_9'")).rowCount)return;
 const url=new URL(await require('../feed').feedUrl());
 if(url.origin!=='https://trade.kotmatros.ru')throw Error('feed');
 const source=await (await fetch(url,{redirect:'error'})).text();
 const offers=new (require('fast-xml-parser').XMLParser)({ignoreAttributes:false,attributeNamePrefix:'',parseTagValue:false}).parse(source).yml_catalog.shop.offers.offer;
 const skus=new Set(offers.map(o=>norm(o.vendorCode))),bars=new Set(offers.flatMap(o=>[o.barcode].flat().map(norm)).filter(Boolean));
 log('offers',offers.length,skus.size,bars.size);
 const meta=await require('./probe').check();
 const obj=n=>meta.objects.find(o=>o.name===n);
 const list=async n=>(await read(n,['Ref_Key','Description','IsFolder'].filter(f=>obj(n).fields.includes(f)),'DeletionMark eq false',2000)).filter(r=>!r.IsFolder).map(r=>[r.Ref_Key,r.Description]);
 const wh=await list('Catalog_Склады'),pt=await list('Catalog_ВидыЦен');
 const all=await pages('Catalog_Номенклатура',['Ref_Key','Description','Code','Артикул'],'DeletionMark eq false and IsFolder eq false');
 log('catalog',all.length,new Set(all.map(x=>x.Ref_Key)).size,wh.length,pt.length);
 const bc=new Map();
 for(const o of meta.objects.filter(o=>/^(Catalog_ШтрихкодыУпаковокТоваров|InformationRegister_.*Штрихкод[^_]*)$/.test(o.name))){
 const fields=[...o.fields,...o.tables.flatMap(t=>t.fields)];
 log('columns',fields.join(','));
 const code='ЗначениеШтрихкода';
 log('barset',o.name,fields.includes(k),code);
 if(!fields.includes(k)||!fields.includes(code))continue;
 const set=o.name+(o.tables.some(t=>t.name==='RecordSet')?'_RecordType':'');
 const vals=[...bars].filter(x=>/^\d{13}$/.test(x));
 let errors=0;
 for(let i=0;i<vals.length;i+=18){
 const filter=vals.slice(i,i+18).map(x=>code+" eq '"+x+"'").join(' or ');
 try{
 const rows=await read(set,[k,code],"DeletionMark eq false and ("+filter+")",500);
 if(rows.length===500||rows.some(r=>!bars.has(norm(r[code]))))throw Error('limit');
 for(const r of rows)bc.set(r[k],[...bc.get(r[k])||[],norm(r[code])]);
 if(i%360===0)log('batch',i,bc.size);
 }catch(e){log('barerr',e.message.slice(0,20));if(++errors>=2)break}
 }
 log('bars',bc.size,errors);
 }
 const products=all.filter(r=>skus.has(norm(r.Артикул))||bc.get(r.Ref_Key)?.some(v=>bars.has(v))).map(r=>[r.Code,r.Артикул,r.Description,bc.get(r.Ref_Key)||[],r.Ref_Key]);
 const ids=products.map(x=>x[4]);
 log('ids',ids.length);
 const prices=[],balance=[],at=new Date();
 const names=['ТоварыНаСкладах','ТоварыКОтгрузке','ЗапасыИПотребности'];
 const sets=names.map(n=>'AccumulationRegister_'+n+'/Balance').concat('InformationRegister_ЦеныНоменклатуры25_RecordType');
 const cols=[[w,'ВНаличииBalance'],[w,'КОтгрузкеBalance','ВРезервеBalance'],['Склад','ВНаличииBalance','РезервироватьНаСкладеBalance','ЗаблокированоВНаличииBalance','Назначение_Key','ПоступитBalance'],['ВидЦены_Key','Цена','Period']];
 let count=0;
 async function batch(keys,j){
 try{
 const rows=await read(sets[j],[k,...cols[j]],condition(keys),4000);
 if(rows.length>=4000||rows.some(r=>!keys.includes(r[k])))throw Error('cap');
 return rows;
 }catch(e){
 if(keys.length===1)throw e;
 const n=Math.ceil(keys.length/2);
 return (await batch(keys.slice(0,n),j)).concat(await batch(keys.slice(n),j));
 }
 }
 let cursor=0;
 async function worker(){
 while(cursor<ids.length){
 const keys=ids.slice(cursor,cursor+24);cursor+=24;
 const parts=[];
 for(let j=0;j<4;j++)parts.push(await batch(keys,j));
 for(const r of parts[2])r[w]=String(r.Склад).match(/[a-f0-9-]{36}/i)?.[0];
 for(const r of parts.slice(0,3).flat())if(!wh.some(q=>q[0]===r[w]))wh.push([r[w],'Архив '+String(r[w]).slice(0,8)]);
 for(const r of parts[3])if(!pt.some(q=>q[0]===r.ВидЦены_Key))pt.push([r.ВидЦены_Key,'Архив '+String(r.ВидЦены_Key).slice(0,8)]);
 for(const r of group(...parts))balance.push([ids.indexOf(r[k]),wh.findIndex(q=>q[0]===r[w]),...r.values,r.mismatch?1:0,r.expected]);
 const newest=new Map();
 for(const r of parts[3]){
 const id=ids.indexOf(r[k]),type=pt.findIndex(q=>q[0]===r.ВидЦены_Key);
 const key=id+'_'+type,old=newest.get(key);
 if(Date.parse(r.Period+'+03:00')>+at)continue;
 if(!old||r.Period>old[2])newest.set(key,[id,type,r.Period,[r.Цена]]);
 else if(r.Period===old[2]&&!old[3].includes(r.Цена))old[3].push(r.Цена);
 }
 prices.push(...newest.values());
 count+=keys.length;
 if(count%240===0||count<=72)log('progress',count,prices.length,balance.length);
 }
 }
 await Promise.all([worker(),worker(),worker()]);
 log('complete',count,prices.length,balance.length);
 const xml=offers.map(o=>[o.id,o.vendorCode,o.vendor,o.name,[o.barcode].flat().map(norm).filter(Boolean)]);
 const out={at,xml,products,wh,pt,prices,balance};
 const rows=match(out);
 const counts={};
 for(const r of rows)counts[r.status]=(counts[r.status]||0)+1;
 const exact=new Set(rows.filter(r=>r.id>=0).map(r=>r.id));
 const good=prices.filter(([id,t,d,v])=>exact.has(id)&&v.length===1&&v[0]>0);
 const free=new Set(balance.filter(([id,t,a,b,c,f,m])=>exact.has(id)&&!m&&f>0).map(r=>r[0]));
 log('result',JSON.stringify({counts,unique:exact.size,free:free.size,priced:new Set(good.map(r=>r[0])).size,both:new Set(good.filter(r=>free.has(r[0])).map(r=>r[0])).size}));
 const main=new Set(['Варшавка','Краснодар','СПБ']);
 const normal=balance.filter(r=>exact.has(r[0])&&main.has(wh[r[1]][1])&&r[5]>0&&!r[6]);
 const ready=new Set(normal.map(r=>r[0]));
 const positive=new Set(good.map(r=>r[0]));
 const eligible=a=>new Set(a.filter(r=>ready.has(r[0])).map(r=>r[0])).size;
 log('normal',JSON.stringify({ready:ready.size,total:eligible(good),skuOnly:xml.filter(o=>products.filter(p=>norm(p[1])===norm(o[1])).length===1).length,barcodeMatches:xml.filter(o=>o[4].some(v=>products.some(p=>p[3].includes(v)))).length,prices:pt.map(([,n],i)=>[n,eligible(good.filter(r=>r[1]===i)),...Array.from(main,name=>good.filter(r=>r[1]===i&&normal.some(b=>r[0]===b[0]&&wh[b[1]][1]===name)).length)]),repeats:rows.filter(r=>r.id>=0).length-exact.size}));
 log('duplicates',JSON.stringify([...new Set(rows.filter(r=>r.id<0).map(r=>xml[r.index][1]))].slice(0,20)));
 const split=rows.reduce((z,r)=>{const a=products.filter(p=>norm(p[1])===norm(xml[r.index][1])).length;const key=(a===1?'one':a?'many':'none')+r.status;z[key]=(z[key]||0)+1;return z},{});
 log('split',JSON.stringify(split));
 log('ranges',JSON.stringify(pt.map(([,n],i)=>{const v=good.filter(r=>r[1]===i).map(r=>r[3][0]);return [n,Math.min(...v),Math.max(...v)]})));
 const ps=pt.map(([,name],i)=>{
 const v=good.filter(r=>r[1]===i);
 return [name,v.length,v.filter(r=>free.has(r[0])).length];
 });
 for(let i=0;i<ps.length;i+=15)log('prices',JSON.stringify(ps.slice(i,i+15)));
 for(let i=0;i<wh.length;i++){
 const a=balance.filter(r=>exact.has(r[0])&&r[1]===i);
 if(!a.length)continue;
 log('store',JSON.stringify([wh[i][1],a.filter(r=>r[2]>0).length,a.filter(r=>r[5]>0&&!r[6]).length,a.filter(r=>r[6]).length,...[2,3,4,5].map(j=>a.reduce((s,r)=>s+(j===5&&r[6]?0:r[j]),0))]));
 }
 await db.query("INSERT INTO settings(key,value) VALUES ('ym_read_9',$1) ON CONFLICT DO NOTHING",[JSON.stringify(out)]);
 log('finished');
}
function match({xml,products}){
 const sku=new Map(),bar=new Map();
 function add(map,v,i){if(!v)return;if(!map.has(v))map.set(v,new Set());map.get(v).add(i)}
 products.forEach((p,i)=>{add(sku,norm(p[1]),i);for(const v of p[3])add(bar,v,i)});
 return xml.map((o,index)=>{
 const a=[...sku.get(norm(o[1]))||[]],b=[...new Set(o[4].flatMap(v=>[...bar.get(v)||[]]))];
 const common=a.filter(i=>b.includes(i));
 let id=-1,status='Нет совпадения';
 if(common.length===1){id=common[0];status='Оба ключа'}
 else if(a.length&&b.length)status=common.length?'Несколько':'Конфликт';
 else if(a.length===1){
 if(o[4].length&&products[a[0]][3].length)status='Разные штрихкоды';
 else {id=a[0];status='Артикул'}
 }else if(b.length===1){id=b[0];status='Штрихкод'}
 else if(a.length||b.length)status='Несколько';
 return {index,id,status,options:[...new Set([...a,...b])]};
 });
}
module.exports={run,match};
