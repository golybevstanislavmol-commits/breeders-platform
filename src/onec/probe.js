// Проверка описания после подключения. Не блокируем обработку заказов разбором XML.
const { Worker, isMainThread, workerData, parentPort } = require('node:worker_threads');
const { inspect } = require('./metadata');
if (!isMainThread && require.main === module) inspect(workerData).then(report => parentPort.postMessage(report));

const keys = ['ONEC_ODATA_URL', 'ONEC_USER', 'ONEC_PASSWORD'];
let running;
function check() {
  if (running) return running;
  const config = Object.fromEntries(keys.map(k => [k, process.env[k]]));
  if (keys.some(k => !config[k])) return inspect(config);
  running = new Promise(resolve => {
    const worker = new Worker(__filename, {
      workerData: config, env: {}, resourceLimits: { maxOldGenerationSizeMb: 256 },
    });
    const timer = setTimeout(() => worker.terminate(), 45000);
    const failed = () => resolve({ ok: false, error: 'Не удалось обработать описание за отведённое время или объём памяти.' });
    worker.once('message', resolve);
    worker.once('error', failed);
    worker.once('exit', () => { clearTimeout(timer); failed(); });
  }).finally(() => { running = null; });
  return running;
}

// В журнал идут только совпадения с известными объектами УТ и полями интеграции.
// Ни значения полей, ни произвольные строки из ответа сервера не журналируем.
const objectNames = [
  'Catalog_Номенклатура', 'Catalog_ХарактеристикиНоменклатуры', 'Catalog_Склады',
  'Catalog_Контрагенты', 'Catalog_Партнеры', 'Catalog_СоглашенияСКлиентами', 'Catalog_Организации',
  'InformationRegister_ШтрихкодыНоменклатуры', 'InformationRegister_СостоянияЗаказовКлиентов',
  'Document_ЗаказКлиента', 'Document_ЗаказПокупателя', 'Document_РеализацияТоваровУслуг',
  'AccumulationRegister_ТоварыНаСкладах', 'AccumulationRegister_ТоварыВРезервеНаСкладах',
  'AccumulationRegister_СвободныеОстатки', 'AccumulationRegister_ТоварыКОтгрузке',
  'AccumulationRegister_ЗапасыИПотребности', 'AccumulationRegister_ЗаказыКлиентов',
  'AccumulationRegister_ОбеспечениеЗаказов', 'AccumulationRegister_ТоварыОрганизаций',
];
const field = /^(Ref_Key|DataVersion|Posted|DeletionMark|Date|Number|Code|Description|Артикул|Штрихкод|Статус|Состояние|Партнер|Контрагент|Склад|Организация|Соглашение|Договор|НомерПоДаннымКлиента|ИдентификаторЗаказа|Комментарий|АдресДоставки|Валюта|СуммаДокумента|Товары|Номенклатура|Характеристика|Упаковка|КоличествоУпаковок|ЕдиницаИзмерения|Назначение|Количество|ВНаличии|ВРезерве|ВРезервеНаСкладе|Резерв|СвободныйОстаток|Доступно|КОтгрузке|Цена|Сумма|СтавкаНДС|СуммаНДС|СуммаСНДС|ВариантОбеспечения|Отменено|ЗаказКлиента|ЗаказОснование|ДатаОтгрузки|ЦенаВключаетНДС|СуммаРучнойСкидки)(_Key|Balance)?$/;
function summary(report) {
  const lines = ['sets=' + report.count];
  for (const name of objectNames) {
    const obj = report.objects.find(o => o.name === name);
    if (!obj) continue;
    lines.push(name + ' ' + obj.fields.filter(f => field.test(f)).join(','));
    for (const table of obj.tables.filter(t => t.name === 'Товары' || t.name === 'RecordSet')) {
      lines.push(name + '.' + table.name + ' ' + table.fields.filter(f => field.test(f)).join(','));
    }
    for (const t of report.balanceTypes.filter(t => t.name.startsWith(name + '_Balance')).slice(0, 1)) {
      lines.push(name + '.Balance ' + Object.keys(t.fieldTypes).filter(f => field.test(f)).join(','));
    }
  }
  return lines;
}
async function startup(db) {
  if (keys.some(k => !process.env[k])) return;
  const key = 'onec_metadata_checked_v1';
  if ((await db.query('SELECT 1 FROM settings WHERE key=$1', [key])).rowCount) return;
  const report = await check();
  if (!report.ok) {
    console.warn('onec-schema failed', report.error);
    return;
  }
  for (const line of summary(report)) console.log('onec-schema', line);
  await db.query("INSERT INTO settings (key,value) VALUES ($1,'ok') ON CONFLICT DO NOTHING", [key]);
}

module.exports = { check, startup, summary };
