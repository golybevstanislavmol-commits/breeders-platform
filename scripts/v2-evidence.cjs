'use strict';
// node --test-reporter=./scripts/v2-evidence.cjs
// Emit IDs and source coordinates only. Never serialize test data, failure
// payloads, log messages, process arguments or connection parameters.
const {relative}=require('node:path');
const {readFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const unique=a=>[...new Set(a)].sort();
module.exports=async function* evidence(events){
 const sources=new Map();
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
 yield JSON.stringify({totals,files:Object.fromEntries(sources)})+'\n';
};
