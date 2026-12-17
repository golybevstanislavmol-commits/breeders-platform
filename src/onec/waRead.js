const {configuration}=require('./metadata');
const {read,condition}=require('./audit');
const log=(k,v)=>console.log('waread20',k,JSON.stringify(v));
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
 log('check',{attrs:r.ДополнительныеРеквизиты?.length,functions:[...xml.matchAll(/<FunctionImport\s+Name="([^"]+)"/g)].map(x=>x[1]).filter(x=>/webas|ВА_|статус/i.test(x)).slice(0,20),related:names.filter(x=>/состоян.*заказ|заказ.*состоян|статус|интернетмагазин|обменссайт/i.test(x)).slice(0,35)});
 const catalog='ChartOfCharacteristicTypes_ДополнительныеРеквизитыИСведения';
 let total=0;
 for(let skip=0;skip<5000;skip+=250){
 const a=await read(catalog,['Description','DeletionMark'],'',250,'Ref_Key',skip);
 total+=a.length;
 for(const x of a)if(/webas|вебас|вэбас|статус|подтвержд[её]н|заказ.*сайт/i.test(x.Description))log('property',[x.Description.slice(0,90),x.DeletionMark]);
 if(!a.length)break;
 }
 log('properties',total);
}
module.exports={run};
