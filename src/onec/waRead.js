const {configuration}=require('./metadata');
const {read,condition}=require('./audit');
const log=(k,v)=>console.log('waread19',k,JSON.stringify(v));
const match=/webas|вебас|вэбас|webass|статус.*сайт|статус.*заказ|заказ.*сайт|^ВА_/i;
const guid=x=>String(x).match(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/i)?.[0];
async function run(){
 const {url,authorization}=configuration(process.env);
 const get=async u=>{
 const r=await fetch(u,{method:'GET',redirect:'error',headers:{Authorization:authorization},signal:AbortSignal.timeout(30000)});
 if(!r.ok)throw Error('HTTP'+r.status);
 return r.text();
 };
 const xml=await get(url);
 const names=[...xml.matchAll(/<EntitySet\s+Name="([^"]+)"/g)].map(x=>x[1]);
 const O='Document_ЗаказКлиента';
 log('sets',{count:names.length,found:names.filter(n=>match.test(n)||/_ВА_|ДополнительныеСведения|ДополнительныеРеквизитыИСведения/i.test(n)).slice(0,40)});
 log('schema',[...new Set([...xml.matchAll(/\bName="([^"]+)"/g)].map(m=>m[1]).filter(x=>/webas|вебас|вэбас|^ВА_.*(заказ|статус)|_ВА_.*(заказ|статус)/i.test(x)))].slice(0,40));
 const doc=await get(new URL(O+"?$format=json&$top=2&$filter="+encodeURIComponent("НомерПоДаннымКлиента eq 'KM-R135-01'"),url));
 const r=JSON.parse(doc.replace(/^\uFEFF/,'')).value[0];
 if(r.Number!=='00УТ-019167')return;
 log('doc',{posted:r.Posted,status:r.Статус,keys:Object.keys(r).filter(x=>/статус|сайт|^ВА_|дополнительн|web|состояни/i.test(x)),confirmed:Object.keys(r).filter(k=>/подтвержд[её]н|confirmed|webas/i.test(JSON.stringify(r[k])))});
 const lookup=async(set,id)=>{
 if(!id||!names.includes(set))return 'unpublished';
 const v=(await read(set,['Description'],condition([id],'Ref_Key'),1))[0]?.Description||'';
 return match.test(v)||/статус|подтвержд[её]н/i.test(v)?v.slice(0,90):'other';
 };
 for(const x of r.ДополнительныеРеквизиты||[]){
 const n=await lookup('ChartOfCharacteristicTypes_ДополнительныеРеквизитыИСведения',x.Свойство_Key);
 const set=String(x.Значение_Type).split('.').pop();
 log('attr',{n,set,keys:Object.keys(x),confirmed:/подтвержд[её]н|confirmed/i.test(String(x.Значение)),value:await lookup(set,guid(x.Значение))});
 }
 for(const set of names.filter(n=>/^InformationRegister_ДополнительныеСведения$/.test(n))){
 const rows=await read(set,['Объект','Свойство_Key','Значение','Значение_Type'],"Объект eq cast(guid'"+r.Ref_Key+"','StandardODATA.Document_ЗаказКлиента')",50);
 log('extras',rows.length);
 for(const x of rows)log('info',{name:await lookup('ChartOfCharacteristicTypes_ДополнительныеРеквизитыИСведения',x.Свойство_Key),value:await lookup(String(x.Значение_Type).split('.').pop(),guid(x.Значение))});
 }
}
module.exports={run};
