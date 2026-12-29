'use strict';
const {PGlite}=require('@electric-sql/pglite');
const {existsSync,openAsBlob}=require('node:fs');
const {writeFile}=require('node:fs/promises');
const {join}=require('node:path');
const {prepareValue}=require('pg/lib/utils');
const {types}=require('../src/money');

// Built into the image by this file's CLI. It contains only initdb output,
// never the application schema, a catalog or the state of a running worker.
const blank=join(__dirname,'pglite-blank.tar.gz');
// A single shadow worker owns this cluster. Set buffers at initdb time to
// avoid allocating PostgreSQL's server-sized defaults at startup.
const initDbStartParams=['-c','shared_buffers=4MB','-c','max_connections=10',
  '-c','work_mem=1MB','-c','maintenance_work_mem=8MB'];

async function buildBlank(){
  const engine=await PGlite.create({dataDir:'memory://',initDbStartParams});
  try{
    const dump=await engine.dumpDataDir('gzip');
    await writeFile(blank,new Uint8Array(await dump.arrayBuffer()),{flag:'wx'});
  }finally{await engine.close()}
}

// Use the storefront's text parsers for prices, int8 identifiers, timestamps
// and binary values. PGlite also uses them for the matching array types.
const parsers=Object.fromEntries([17,20,1082,1114,1184,1700].map(oid=>[oid,types.getTypeParser(oid)]));

async function openMemory(){
  // A local source checkout can start without a prebuilt archive.
  const init=existsSync(blank)?{loadDataDir:await openAsBlob(blank)}:{initDbStartParams};
  const engine=await PGlite.create({dataDir:'memory://',parsers,...init});
  const result=r=>({...r,rowCount:r.rowCount??null});
  const db={
    async exec(sql){
      return (await engine.exec(sql)).map(result);
    },
    async query(sql,args){
      if(args?.length)return result(await engine.query(sql,args.map(v=>prepareValue(v))));
      // Schema files contain multiple statements and PL/pgSQL bodies.
      const batch=await db.exec(sql);
      return batch.length===1?batch[0]:batch;
    },
    close:()=>engine.close()
  };
  try{
    await require('../src/db').applySchema(db,true);
    return db;
  }catch(error){
    await db.close();
    throw error;
  }
}

module.exports={openMemory};
if(require.main===module)buildBlank().catch(error=>{
  console.error('PGlite initdb failed',error.message);
  process.exitCode=1;
});
