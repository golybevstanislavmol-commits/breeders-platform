'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {report}=require('../historyView.cts');
const {summary}=require('../historyReport.cts');

const text=html=>html.replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim();

test('Общая сводка учитывает все заказы. В обороте только продажи',()=>{
  const first=randomUUID(),second=randomUUID();
  const name='Алексей <Тестов>';
  const visible=[
    {origin:'archive',manager:name,managerRef:first,sale:true,total:250050},
    {origin:'archive',manager:name,managerRef:first,sale:false,total:500000},
    {origin:'archive',manager:name,managerRef:second,sale:false,total:600000},
    {origin:'archive',manager:'',sale:true,total:15000},
    {origin:'site',manager:name,managerRef:first,sale:true,total:7000},
    {origin:'site',manager:'',sale:false,total:999999}
  ];
  const s=summary({visible});
  assert.equal(s.orders,6);
  assert.equal(s.withManager,4);
  assert.equal(s.sales,3);
  assert.equal(s.archive,4);
  assert.equal(s.assigned,3);
  assert.equal(s.missing,1);
  assert.equal(s.archiveSales,2);
  assert.equal(s.siteSales,1);
  assert.equal(s.total,272050);
  assert.equal(s.archiveTotal,265050);
  assert.equal(s.rows.length,3);
  const page=report({visible}).content,body=text(page);
  assert.match(body,/Продажи по менеджерам .*Заказы Всего · 6 С менеджером 1С 4 Без менеджера 2 В продажах 3 Вне продаж 3/);
  assert.match(body,/Оборот за всё время 2 720,5 ₽/);
  assert.doesNotMatch(body,/сайт|архив/i);
  assert.doesNotMatch(page,/<Тестов>/);
  assert.ok(!page.includes(first)&&!page.includes(second));
  const rows=page.match(/<tbody>([\s\S]+)<\/tbody>/)[1];
  assert.equal((rows.match(/scope="row"/g)||[]).length,3);
  assert.equal((rows.match(/Алексей &lt;Тестов&gt;/g)||[]).length,2);
  assert.match(text(rows),/Заказы 3 Продажи 2 Оборот 2 570,5 ₽/);
  assert.match(text(rows),/Заказы 1 Продажи 0 Оборот 0 ₽/);
  assert.match(text(rows),/Не указан Заказы 2 Продажи 1 Оборот 150 ₽/);
});

test('Пустой отчёт показывает нулевые итоги без мнимых строк менеджеров',()=>{
  const page=report({visible:[]}).content;
  assert.match(text(page),/Заказы Всего · 0 С менеджером 1С 0 Без менеджера 0 В продажах 0 Вне продаж 0/);
  assert.match(text(page),/Оборот за всё время 0 ₽/);
  assert.match(page,/Заказов пока нет/);
  assert.doesNotMatch(page,/<table|NaN|undefined/);
});

test('Периоды отчёта по Москве с понедельника и с первого числа, включая пограничные дни',()=>{
  const {period,presets}=require('../historyReport.cts');
  const ranges=presets(Date.parse('2025-03-02T21:00:00.000Z'));
  assert.deepEqual(ranges.map(r=>[r.from,r.to]),[
    [undefined,undefined],['2025-03-03','2025-03-03'],['2025-02-24','2025-03-02'],
    ['2025-03-01','2025-03-03'],['2025-02-01','2025-02-28']
  ]);
  const index={visible:['2025-02-23T20:59:59.999Z','2025-02-23T21:00:00.000Z','2025-03-02T20:59:59.999Z',
    '2025-03-02T21:00:00.000Z',null].map((date,i)=>({date,total:i*100,sale:true}))};
  const missing=[];
  const result=summary(index,period('?from=2025-02-24&to=2025-03-02'),missing);
  assert.equal(result.total,300);
  assert.equal(result.sales,2);
  assert.equal(result.orders,2);
  assert.deepEqual(missing,index.visible.slice(1,3));
  assert.equal(summary(index).orders,5);
});
