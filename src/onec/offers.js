const zlib = require('node:zlib');
const { filled } = require('./products');
const catalog='Catalog_СкидкиНаценки';
const storage='ХранилищеНастроекКомпоновкиДанных';
const klatz=s=>/klatz|клат[цзс]|клац/i.test(s);
function decoded(value) {
  if(typeof value!=='string'||!value||value.length>1500000) return '';
  const b=Buffer.from(value,'base64');
  // Только чтение текста, без исполнения настроек или внешних обработок.
  const limit={maxOutputLength:2*1024*1024};
  for(const start of [0,2,6,8,4,10]) {
    const bytes=b.subarray(start);
    for(const decode of [x=>x,zlib.unzipSync,zlib.inflateRawSync]) {
      try {
        const data=decode(bytes,limit);
        for(const format of ['utf8','utf16le']) {
          const s=data.toString(format);
          if(/Номенклатура|<[^>]{0,40}settings|Сегмент|Отбор|<[^>]{0,30}filter|Партнер|[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}/i.test(s)) return s;
        }
      } catch {}
    }
  }
  return '';
}
async function inspect(db,meta,items,read,condition,log) {
  const obj=name=>meta.objects.find(o=>o.name===name);
  const links=meta.objects.filter(o=>/акции|акция|маркетингов|скидк|наценк/i.test(o.name)||o.fields.some(f=>/СкидкаНаценка|МаркетинговоеМероприятие/.test(f)));
  log('links',links.map(o=>o.name).slice(0,40));
  for (const o of links.filter(o=>/^(InformationRegister|Catalog_МаркетинговыеМероприятия$|Catalog_СкидкиНаценки_)/.test(o.name)).slice(0,12)) log(o.name,o.fields.slice(0,35));
  const fields=['Ref_Key','Description','Parent_Key','IsFolder','СпособПредоставления','ЗначениеСкидкиНаценки',
    'СегментНоменклатурыОграничения_Key','УстановленДополнительныйОтбор','ВариантОтбораНоменклатуры','УсловияПредоставления','ЦеновыеГруппы'];
  const rules=await read(catalog,fields,'DeletionMark eq false',1000);
  const list=rules.filter(r=>!r.IsFolder);
  log('stats',{count:rules.length,rules:list.length,filter:list.filter(r=>r.УстановленДополнительныйОтбор).length,
    segments:list.filter(r=>filled(r.СегментНоменклатурыОграничения_Key)).length,groups:list.filter(r=>r.ЦеновыеГруппы?.length).length,
    conditions:list.filter(r=>r.УсловияПредоставления?.length).length,
    dates:list.filter(r=>/\d{1,2}[./]\d{1,2}/.test(r.Description)).length});
  log('storageTypes',Object.entries(obj(catalog).fieldTypes).filter(([k])=>k.startsWith(storage)));
  for(const r of list.filter(r=>klatz(r.Description)).slice(0,3)){
    for(const field of [storage+'_Base64Data',storage]){
      try{
        const [row]=await read(catalog,['Ref_Key',field,storage+'_Type'],condition([r.Ref_Key],'Ref_Key'),1);
        const value=row[field],s=decoded(value);
        log('payload',{field,format:typeof value,size:value?.length,decoded:s.length,
          tags:[...new Set(s.match(/Номенклатура|Сегмент|Производитель|Партнер|ЦеноваяГруппа|ВГруппе|ВИерархии|Равно|ВСписке|НеРавно|Марка|ВидНоменклатуры|ДатаНачала|ДатаОкончания|Клиент|<filter|<settings|KLATZ|Equal|InList/gi)||[])],
          ids:new Set(s.match(/[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}/gi)).size,
          refs:items.filter(i=>s.toLowerCase().includes(i.Ref_Key)).length,
          folders:items.filter(i=>filled(i.Parent_Key)&&s.toLowerCase().includes(i.Parent_Key)).length});
      }catch(e){log('fieldFailure',/^HTTP\d+$/.test(e.message)?e.message:'failed');}
    }
  }
}
module.exports={inspect,decoded};
