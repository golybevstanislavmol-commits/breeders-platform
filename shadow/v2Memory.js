'use strict';
const {PGlite}=require('@electric-sql/pglite');
const {prepareValue}=require('pg/lib/utils');
const {types}=require('../src/money');

// Tests only. Application checkout never starts an embedded database.
const initDbStartParams=['-c','shared_buffers=4MB','-c','max_connections=10',
  '-c','work_mem=1MB','-c','maintenance_work_mem=8MB'];

// Use the storefront's text parsers for prices, int8 identifiers, timestamps
// and binary values. PGlite also uses them for the matching array types.
const parsers=Object.fromEntries([17,20,1082,1114,1184,1700].map(oid=>[oid,types.getTypeParser(oid)]));

async function openMemory(){
  const engine=await PGlite.create({dataDir:'memory://',parsers,initDbStartParams});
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
