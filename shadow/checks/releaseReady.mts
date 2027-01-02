// Only the private Railway network can run this probe. Keep the output
// limited to boolean checks, counts and the order sequence.
if(process.env.RAILWAY_SERVICE_NAME!=='ll-cutover-check')throw Error('private probe');
const origin='http://ll-shadow.railway.internal:8080';
const headers={'x-forwarded-proto':'https','x-forwarded-host':'www.ligalap.ru',host:'www.ligalap.ru'};
const res=await fetch(origin+'/ready',{redirect:'error',signal:AbortSignal.timeout(7000)});
if(!res.ok)throw Error('not ready');
const {independent,accountLogin,complete,populated,owner,sites,registrationSms,exchange:e}=await res.json() as {
  independent:boolean;accountLogin:boolean;complete:boolean;populated:boolean;owner:boolean;sites:{ready:boolean};
  registrationSms:boolean;exchange:Record<string,unknown>
};
const services={independent,accountLogin,complete,populated,owner,sites:sites.ready,registrationSms};
const booleans=['enabled','prepared','confirmed','configured','consistent'];
const numbers=['orders','jobs','review','payments','documents'];
const exchange=Object.fromEntries([...booleans,...numbers,'importedNumber'].map(k=>[k,booleans.includes(k)?e[k]===true:
  numbers.includes(k)?Number(e[k]):/^KM-\d{6,10}$/.test(String(e[k]))?e[k]:null]));
const {request}=await import('node:http');
const login=await new Promise<boolean>((resolve,reject)=>{
  const req=request(origin+'/login',{headers,signal:AbortSignal.timeout(7000)},r=>{
    let body='';
    r.setEncoding('utf8');
    r.on('data',part=>{body+=part});
    r.on('end',()=>resolve(r.statusCode===200&&body.includes('ЛигаЛап')));
    r.on('error',reject);
  });
  req.on('error',reject);
  req.end();
});
console.log('Cutover readiness '+JSON.stringify({services,login,exchange}));
export const ready=Object.values(services).every(x=>x===true)&&login&&e.consistent===true;
export const offline=ready&&e.prepared===true&&e.enabled===false&&e.confirmed===false&&numbers.every(k=>e[k]===0);
if(!ready)process.exitCode=1;
