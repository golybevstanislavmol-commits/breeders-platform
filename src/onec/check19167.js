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

 const base=parse(one((await db.query("SELECT value FROM settings WHERE key='retrysave19169_after'")).rows).value);
 if(z.Number!=='00УТ-019169'||z.Ref_Key!==base.Ref_Key||!z.DataVersion||!/^[a-f0-9-]{36}$/i.test(z.Ref_Key))throw Error();
 const sku={Ref_Key:base.Товары[0].Номенклатура_Key},whid=base.Склад_Key;
 const diff0=(x,y)=>Object.keys({...x,...y}).filter(k=>JSON.stringify(x[k])!==JSON.stringify(y[k]));
 const snap=await db.query("INSERT INTO settings(key,value) VALUES ('parens19169_before',$1) ON CONFLICT DO NOTHING RETURNING value",[raw]);
 if(snap.rows[0]?.value!==raw)return;
 console.log('parens19169 opened',JSON.stringify({posted:z.Posted,changed:diff0(base,z),line:diff0(base.Товары[0],t),pay:diff0(base.ЭтапыГрафикаОплаты[0],z.ЭтапыГрафикаОплаты[0]||{}),approved:z.Согласован,discounts:z.СкидкиРассчитаны}));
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
 console.log('parens19169 stock',JSON.stringify({step,free,stock:sum(s,'ВНаличии'),hold:sum(s,'РезервироватьНаСкладе'),reserve:sum(w,'ВРезерве'),ship:sum(w,'КОтгрузке'),own:sum(own,'ВРезерве'),ownShip:sum(own,'КОтгрузке')}));

 return free;
 };
 if(!((await stock('before'))>=1))return;

 if(z.DataVersion!==base.DataVersion)return;
 if(z.Posted!==false||z.DeletionMark||z.СуммаДокумента!==512||z.Склад_Key!==whid||z.Партнер_Key!==base.Партнер_Key||z.Контрагент_Key!==base.Контрагент_Key||z.Статус!=='КОбеспечению'||t.Номенклатура_Key!==sku.Ref_Key||t.Количество!==1||t.КоличествоУпаковок!==1||t.Отменено||t.ВариантОбеспечения!==variant||t.Склад_Key!==whid)return;
 if(parse(await full()).DataVersion!==z.DataVersion)throw Error();
 try{
 const result=await fetch(new URL(O+"(guid'"+key+"')/Post()",url),{method:'POST',redirect:'error',headers:{Authorization:authorization,Accept:'application/json','Content-Type':'application/json;charset=utf-8'},signal:AbortSignal.timeout(30000)});
 const responseText=await result.text();console.log('parens19169 post',result.status,{lock:/блокиров|заблокир|другим пользователем/i.test(responseText),rights:/недостаточно прав/i.test(responseText),posting:/не удалось провести/i.test(responseText)});
 await db.query("INSERT INTO settings(key,value) VALUES ('parens19169_post',$1)",[JSON.stringify({status:result.status,result:responseText})]);
 }finally{
 const after=await full(),a2=parse(after);
 const check=await db.query("INSERT INTO settings(key,value) VALUES ('parens19169_after',$1) RETURNING value",[after]);
 const diff=(x,y)=>Object.keys({...x,...y}).filter(k=>JSON.stringify(x[k])!==JSON.stringify(y[k]));
 console.log('parens19169 after',JSON.stringify({verified:check.rows[0].value===after&&a2.Ref_Key===key,approved:a2.Согласован,discounts:a2.СкидкиРассчитаны,posted:a2.Posted,status:a2.Статус,changed:diff(z,a2),line:diff(t,a2.Товары[0]),pay:diff(z.ЭтапыГрафикаОплаты[0],a2.ЭтапыГрафикаОплаты[0])}));
 await stock('after');
 }
}
module.exports={run};
