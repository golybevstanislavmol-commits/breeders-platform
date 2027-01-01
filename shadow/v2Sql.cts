'use strict';
import type { Db } from './v2Types.cts';

async function single<Row>(db:Db,sql:string,values?:unknown[]):Promise<Row|undefined>{
  return (await db.query<Row>(sql,values)).rows[0];
}
const api={single};
export type Module=typeof api;
module.exports=api;
