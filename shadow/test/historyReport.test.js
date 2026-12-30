'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {report}=require('../historyView');
const {summary}=require('../historyReport');

const text=html=>html.replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim();

test('Сводка архива учитывает все документы. Оборот только по продажам обоих источников',()=>{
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
  assert.equal(s.archive,4);
  assert.equal(s.assigned,3);
  assert.equal(s.missing,1);
  assert.equal(s.archiveSales,2);
  assert.equal(s.siteSales,1);
  assert.equal(s.total,272050);
  assert.equal(s.archiveTotal,265050);
  assert.equal(s.rows.length,3);
  const page=report({visible}).content,body=text(page);
  assert.match(body,/Продажи по менеджерам Архив 1С Всего · 4 С менеджером 1С 3 Без менеджера 1 В продажах 2 Вне продаж 2/);
  assert.match(body,/Оборот за всё время 2 720,5 ₽ Продажи сайта 1 Продажи архива 2/);
  assert.match(body,/Оборот архива · 2 650,5 ₽/);
  assert.doesNotMatch(page,/<Тестов>/);
  assert.ok(!page.includes(first)&&!page.includes(second));
  const rows=page.match(/<tbody>([\s\S]+)<\/tbody>/)[1];
  assert.equal((rows.match(/scope="row"/g)||[]).length,3);
  assert.equal((rows.match(/Алексей &lt;Тестов&gt;/g)||[]).length,2);
  assert.match(text(rows),/Всего в архиве 2 Продажи архива 1 Продажи сайта 1 Оборот 2 570,5 ₽/);
  assert.match(text(rows),/Всего в архиве 1 Продажи архива 0 Продажи сайта 0 Оборот 0 ₽/);
  assert.match(text(rows),/Не указан Всего в архиве 1 Продажи архива 1 Продажи сайта 0 Оборот 150 ₽/);
});

test('Пустой отчёт показывает нулевые итоги без мнимых строк менеджеров',()=>{
  const page=report({visible:[]}).content;
  assert.match(text(page),/Архив 1С Всего · 0 С менеджером 1С 0 Без менеджера 0 В продажах 0 Вне продаж 0/);
  assert.match(text(page),/Оборот за всё время 0 ₽ Продажи сайта 0 Продажи архива 0/);
  assert.match(page,/Заказов пока нет/);
  assert.doesNotMatch(page,/<table|NaN|undefined/);
});
