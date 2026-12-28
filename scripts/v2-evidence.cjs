'use strict';
// node --test-reporter=./scripts/v2-evidence.cjs
// Emit IDs and source coordinates only. Never serialize test data, failure
// payloads, log messages, process arguments or connection parameters.
const {relative}=require('node:path');
const {readFileSync,readdirSync,statSync}=require('node:fs');
const {createHash}=require('node:crypto');
const unique=a=>[...new Set(a)].sort();
// A test run is tied to the runtime (including SQL, static assets and fixtures).
// Use a portable ordering and a single digest, without including environment files.
function sourceHash(){
 const paths=['package.json','package-lock.json'];
 for(const folder of ['src','public','scripts','data','test']){
   for(const rel of readdirSync(folder,{recursive:true})){
     const p=folder+'/'+rel.replaceAll('\\','/');
     if(!p.split('/').some(k=>k.startsWith('.')||k==='__pycache__')&&statSync(p).isFile())paths.push(p);
   }
 }
 const hash=createHash('sha256');
 for(const p of paths.sort((a,b)=>Buffer.compare(Buffer.from(a),Buffer.from(b)))){
   hash.update(p+'\0'+createHash('sha256').update(readFileSync(p)).digest('hex')+'\n');
 }
 return hash.digest('hex');
}
module.exports=async function* evidence(events){
 const source=sourceHash(),sources=new Map();
 let totals;
 for await(const {type,data} of events){
   if(type==='test:summary'&&!data.file)totals=data.counts;
   if(!['test:pass','test:fail'].includes(type))continue;
   const file=relative(process.cwd(),data.file||'');
   if(!/^test\/(?:v2[A-Za-z0-9]+|clientAddresses)\.test\.js$/.test(file))throw Error('Unexpected test location');
   if(!sources.has(file))sources.set(file,{sha:createHash('sha256').update(readFileSync(file)).digest('hex'),checks:[]});
   sources.get(file).checks.push({line:data.line,ok:type==='test:pass'&&!data.skip&&!data.todo,
     ids:unique(data.name.match(/\b[A-Z]{2,6}-\d{2}(?:-\d{2})?\b/g)||[])});
 }
 if(source!==sourceHash())throw Error('Sources changed during the test run');
 yield JSON.stringify({source,totals,files:Object.fromEntries(sources)})+'\n';
};
