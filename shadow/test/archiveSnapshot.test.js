'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {Client}=require('pg');
const {stamp,save}=require('../archiveSnapshot.cts');
const {archiveFacts}=require('../archiveFacts.mts');
const {archiveReader}=require('../v2Onec.cts');
test('Архив запрашивает только заголовки по подтверждённым ссылкам и только чтением',async()=>{
  const ref=randomUUID(),env={V2_ONEC_ODATA_URL:'https://test.invalid/base/odata/standard.odata/',V2_ONEC_USER:'test',V2_ONEC_PASSWORD:'test',
    V2_ONEC_VAT_RATES:JSON.stringify({[randomUUID()]:20}),V2_ONEC_PICKUP_WAREHOUSES:JSON.stringify({Москва:randomUUID()})};
  const api=archiveReader(env,{fetch:async(url,options)=>{
    assert.equal(options.method,'GET');assert.equal(options.body,undefined);
    assert.ok(url.searchParams.get('$filter').includes(ref));
    const select=url.searchParams.get('$select');
    assert.ok(select.includes('ФормаОплаты')&&select.includes('ДатаОтгрузки'));
    assert.doesNotMatch(select,/Комментарий|Товары|АдресДоставки/);
    return Response.json({value:[{Ref_Key:ref}]});
  }});
  assert.throws(()=>api.sample(['invalid']));
  assert.deepEqual(await api.sample([ref]),[{Ref_Key:ref}]);
});
if(process.env.NODE_ENV==='test'&&process.env.TEST_DATABASE_URL)test('Архив привязан к документу и владельцу, повтор не дублирует и сбой отменяет всю запись',async t=>{
  const url=new URL(process.env.TEST_DATABASE_URL);
  assert.equal(url.hostname,'127.0.0.1');
  const setup=new Client({connectionString:url.href});await setup.connect();
  const name='ll_archive_'+randomUUID().replaceAll('-','');
  await setup.query('CREATE DATABASE '+name);url.pathname='/'+name;
  const db=new Client({connectionString:url.href});await db.connect();
  t.after(async()=>{await db.end();await setup.query('DROP DATABASE '+name);await setup.end()});
  await db.query('CREATE SCHEMA v2;CREATE TABLE public.archive_orders(id int,ref uuid,ordered timestamp,num text,total numeric,phones text[],group_id int,data jsonb)');
  const id=randomUUID();
  await db.query("INSERT INTO public.archive_orders VALUES (1,$1,now(),'УТ-00012',105.5,'{}',null,'{}')",[id]);
  const signature=async()=>(await db.query('SELECT '+stamp+' AS s FROM public.archive_orders a')).rows[0].s;
  const row={ref:id,signature:await signature(),method:'ДоКлиента',required:true,form:'Наличная',carrier:'',ship:'2026-06-05',
    ...archiveFacts({СпособДоставки:'ДоКлиента',ДатаОтгрузки:'2026-06-05',ФормаОплаты:'Наличная',АдресДоставки:'Москва, ул. Тестовая, 5'})};
  await save(db,[row]);await save(db,[row]);
  assert.equal((await db.query('SELECT * FROM v2.archive_order_facts')).rowCount,1);
  await db.query("UPDATE public.archive_orders SET phones=ARRAY['new']");
  await assert.rejects(save(db,[{...row,street:'wrong'}]));
  assert.notEqual(await signature(),row.signature);
  assert.equal((await db.query('SELECT street FROM v2.archive_order_facts')).rows[0].street,row.street);
});
