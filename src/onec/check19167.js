const {read,condition}=require('./audit');
const {randomUUID}=require('node:crypto');
const {filled}=require('./products');
const one=a=>{if(a.length!==1)throw Error();return a[0]};
async function run(db){
 const {url,authorization}=require('./metadata').configuration(process.env);
 if(url.origin!=='https://1c.kotmatros.ru'||url.pathname!=='/distr/odata/standard.odata/$metadata')return;
 const O='Document_ЗаказКлиента',ext='KM-R135-03',variant='СоСклада';
 const response=await fetch(new URL(O+"?$format=json&$top=2&$filter="+encodeURIComponent("НомерПоДаннымКлиента eq '"+ext+"'"),url),{redirect:'error',headers:{Authorization:authorization,Accept:'application/json'},signal:AbortSignal.timeout(25000)});
 if(!response.ok)throw Error();
 const raw=await response.text();
 const z=one(JSON.parse(raw.replace(/^\uFEFF/,'')).value),t=one(z.Товары);
 const full=async()=>{const r=await fetch(response.url,{redirect:'error',headers:{Authorization:authorization,Accept:'application/json'},signal:AbortSignal.timeout(20000)});if(!r.ok)throw Error();return r.text()};
 const parse=v=>one(JSON.parse(v.replace(/^\uFEFF/,'')).value);

 const base=parse(one((await db.query("SELECT value FROM settings WHERE key='draft13503_before'")).rows).value);
 if(z.Number!=='00УТ-019169'||z.Ref_Key!==base.Ref_Key||!z.DataVersion||!/^[a-f0-9-]{36}$/i.test(z.Ref_Key))throw Error();
 const sku={Ref_Key:base.Товары[0].Номенклатура_Key},whid=base.Склад_Key;
 const diff0=(x,y)=>Object.keys({...x,...y}).filter(k=>JSON.stringify(x[k])!==JSON.stringify(y[k]));
 const snap=await db.query("INSERT INTO settings(key,value) VALUES ('manual19169_before',$1) ON CONFLICT DO NOTHING RETURNING value",[raw]);
 if(snap.rows[0]?.value!==raw)return;
 console.log('manual19169 opened',JSON.stringify({posted:z.Posted,changed:diff0(base,z),line:diff0(base.Товары[0],t),pay:diff0(base.ЭтапыГрафикаОплаты[0],z.ЭтапыГрафикаОплаты[0]||{}),approved:z.Согласован,discounts:z.СкидкиРассчитаны}));
 const key=z.Ref_Key;
 const stock=async step=>{

 const f=condition([sku.Ref_Key]);
 const rows=await read('AccumulationRegister_ТоварыКОтгрузке/Balance',['Склад_Key','ДокументОтгрузки','ВРезервеBalance','КОтгрузкеBalance'],f,2000);
 const b=await read('AccumulationRegister_ЗапасыИПотребности/Balance',['Склад','ВНаличииBalance','РезервироватьНаСкладеBalance','ЗаблокированоВНаличииBalance','Назначение_Key'],f,2000);
 if(rows.length>=2000||b.length>=2000)throw Error('limit');
 const w=rows.filter(x=>x.Склад_Key===whid);
 const s=b.filter(x=>String(x.Склад).includes(whid)&&!filled(x.Назначение_Key));
 const sum=(arr,k)=>arr.reduce((v,r)=>v+Number(r[k+'Balance']),0);
 const own=w.filter(x=>key&&String(x.ДокументОтгрузки).includes(key));
 const free=sum(s,'ВНаличии')-sum(s,'РезервироватьНаСкладе')-sum(s,'ЗаблокированоВНаличии');
 console.log('manual19169 stock',JSON.stringify({step,free,stock:sum(s,'ВНаличии'),hold:sum(s,'РезервироватьНаСкладе'),reserve:sum(w,'ВРезерве'),ship:sum(w,'КОтгрузке'),own:sum(own,'ВРезерве'),ownShip:sum(own,'КОтгрузке')}));

 return free;
 };
 const prev=parse(one((await db.query("SELECT value FROM settings WHERE key='parens19169_after'")).rows).value);
 const changes=[];
 function compare(a,b,path=''){
 if(a===b)return;
 if(a&&b&&typeof a==='object'&&typeof b==='object'){
 for(const k of new Set([...Object.keys(a),...Object.keys(b)]))compare(a[k],b[k],path?path+'.'+k:k);
 return;
 }
 const safe=x=>typeof x==='number'||typeof x==='boolean'||/^\d{4}-\d\d-\d\dT/.test(x)?x:filled(x)?'set':'empty';
 changes.push([path,safe(a),safe(b)]);
 }
 compare(prev,z);
 console.log('manual19169 compare',JSON.stringify({verified:snap.rows[0].value===raw,previous:diff0(base,prev),status:z.Статус,variant:t.ВариантОбеспечения,quantity:t.Количество,prior:prev.Статус,total:z.СуммаДокумента,n:changes.length}));
 for(let i=0;i<changes.length;i+=8) console.log('manual19169 fields',JSON.stringify(changes.slice(i,i+8)));
 await stock('saved');
}
module.exports={run};
