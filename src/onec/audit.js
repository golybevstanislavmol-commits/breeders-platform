// Разовая диагностика. В журнал идут только числовые сводки и имена полей/статусов.
const { configuration } = require('./metadata');
const { check } = require('./probe');
const { snapshot } = require('./klatz');
const { filled } = require('./products');
const key = 'Номенклатура_Key';
const unique = (rows, k) => new Set(rows.map(r => r[k]).filter(filled)).size;
function condition(ids, field = key) {
  return ids.map(id => {
    if (!/^[a-f0-9-]{36}$/i.test(id)) throw Error('id');
    return field + " eq guid'" + id + "'";
  }).join(' or ');
}
async function read(path, fields, filter, top = 500, order = '') {
  const { url, authorization } = configuration(process.env);
  const target = new URL(path, url);
  target.search = '?$format=json&$top=' + top + '&$select=' + fields.join(',') +
    (filter ? '&$filter=' + encodeURIComponent(filter) : '') + (order ? '&$orderby=' + encodeURIComponent(order) : '');
  const res = await fetch(target, { redirect: 'manual', signal: AbortSignal.timeout(18000),
    headers: { Authorization: authorization, Accept: 'application/json' } });
  if (!res.ok) {
    await res.body?.cancel();
    throw Error('HTTP' + res.status);
  }
  let size = 0;
  const bytes = [];
  for await (const part of res.body) {
    size += part.length;
    if (size > 6000000) throw Error('size');
    bytes.push(part);
  }
  const data = JSON.parse(Buffer.concat(bytes).toString().replace(/^\uFEFF/, ''));
  const rows = data.value ?? data.d?.results;
  if (!Array.isArray(rows) || rows.length > top) throw Error('format');
  return rows;
}
async function startup(db) {
  const run = process.env.ONEC_KLATZ_AUDIT;
  if (!/^v\d+$/.test(run || '')) return;
  if (!(await db.query("INSERT INTO settings (key,value) VALUES ($1,'started') ON CONFLICT DO NOTHING", ['klatz_audit_' + run])).rowCount) return;
  const { items, date } = await snapshot(db);
  const meta = await check();
  if (!meta.ok) throw Error('schema');
  const log = (label, stats) => console.log('kaudit', run, label, JSON.stringify(stats));
  const result = { date, at: new Date() };
  const error = e => /^(HTTP\d{3}|size|format|filter|limit)$/.test(e.message) ? e.message : 'failed';
  async function step(label, fn) {
    try {
      const [stats, data] = await fn();
      result[label] = { stats, data };
      log(label, stats);
    } catch (e) {
      result[label] = { error: error(e) };
      log(label, result[label]);
    }
  }
  const ids = items.map(p => p.Ref_Key);
  const obj = name => meta.objects.find(o => o.name === name);
  const dict = meta.objects.map(o => o.name).filter(n => /^(Catalog_(Производители|ВидыЦен|НаборыУпаковок|УпаковкиЕдиницыИзмерения|Марки|ХарактеристикиНоменклатуры)|InformationRegister_(Штрихкоды|ЦеныНоменклатуры|СостоянияЗаказовКлиентов))/.test(n));
  log('sets', dict.slice(0,20));
  const n = k => items.filter(p => filled(p[k])).length;
  log('catalog', { count: ids.length, folders: unique(items,'path'), nested: items.filter(p=>p.path.includes(' / ')).length,
    withFolder:n('path'), marks:n('Марка_Key'), makers:unique(items,'Производитель_Key'), withMaker:n('Производитель_Key'),
    units:unique(items,'ЕдиницаИзмерения_Key'), packs:unique(items,'НаборУпаковок_Key'), withPack:n('НаборУпаковок_Key'),
    weights:items.filter(p=>+p.ВесЧислитель>0 && +p.ВесЗнаменатель>0).length });
  result.catalog = items.map(p=>({ id:p.Ref_Key, sku:p.Артикул, name:p.Description, path:p.path, manufacturer:p.Производитель_Key, unit:p.ЕдиницаИзмерения_Key }));
  const wh = 'Catalog_Склады', pt = 'Catalog_ВидыЦен';
  for (const [name, field] of [[wh], [pt], ['Catalog_Производители','Производитель_Key'],
    ['Catalog_УпаковкиЕдиницыИзмерения','ЕдиницаИзмерения_Key'], ['Catalog_НаборыУпаковок','НаборУпаковок_Key']]) {
    const o = obj(name);
    if (!o) { log(name,'absent'); continue; }
    await step(name, async () => {
      const fields = ['Ref_Key','Description','IsFolder','Числитель','Знаменатель','Валюта_Key','ЦенаВключаетНДС'].filter(f=>o.fields.includes(f));
      const refs = field && [...new Set(items.map(p=>p[field]).filter(filled))];
      const data = refs && !refs.length ? [] : await read(name,fields,field ? condition(refs,'Ref_Key') : 'DeletionMark eq false');
      return [{ rows:data.length, leaves:data.filter(p=>!p.IsFolder).length, currencies:unique(data,'Валюта_Key') },data];
    });
  }
  const stock = 'AccumulationRegister_ТоварыНаСкладах', reserve = 'AccumulationRegister_ТоварыКОтгрузке';
  const prices = 'InformationRegister_ЦеныНоменклатуры';
  for (const [name, suffix, metrics] of [[stock,'/Balance',['ВНаличииBalance','КОтгрузкеBalance']],
    [reserve,'/Balance',['ВРезервеBalance','КОтгрузкеBalance']], [prices,'/SliceLast',['Цена']],
    ['InformationRegister_ШтрихкодыНоменклатуры','',['Штрихкод']]]) {
    const source = obj(name);
    if (!source) { log(name,'absent'); continue; }
    const fields = suffix === '/Balance' ? [key,'Склад_Key','Характеристика_Key','Назначение_Key',...metrics] :
      [key,'Характеристика_Key','ВидЦены_Key','Упаковка_Key','Валюта_Key','Период','Цена','Штрихкод'].filter(f =>
        source.fields.includes(f) || source.tables.some(t=>t.fields.includes(f)));
    log(name+'-fields',fields);
    await step(name, async () => {
      const rows = [];
      for (let i=0;i<ids.length;i+=10) {
        const batch = ids.slice(i,i+10);
        const data = await read(name+suffix,fields,condition(batch),2000);
        if (data.length===2000) throw Error('limit');
        if (data.some(r=>!batch.includes(r[key]))) throw Error('filter');
        rows.push(...data.map(r=>Object.fromEntries(fields.map(f=>[f,r[f]]))));
      }
      return [{ rows:rows.length, items:unique(rows,key), warehouses:unique(rows,'Склад_Key'), types:unique(rows,'ВидЦены_Key'),
        variants:unique(rows,'Характеристика_Key'), purposes:unique(rows,'Назначение_Key'),
        positive:metrics.map(f=>unique(rows.filter(r=>Number(r[f])>0),key)) },rows];
    });
  }
  const orders = 'Document_ЗаказКлиента';
  await step(orders,async () => {
    const rows = await read(orders,['Статус','Posted','Товары'],'DeletionMark eq false',100,'Date desc');
    const stats = { checked:rows.length, matched:0, posted:0, lines:0, canceled:0, statuses:{} };
    for (const row of rows) {
      if (!Array.isArray(row.Товары)) throw Error('format');
      const lines = row.Товары.filter(p=>ids.includes(p[key]));
      if (!lines.length) continue;
      stats.matched++;
      if (row.Posted) stats.posted++;
      stats.lines+=lines.length;
      stats.canceled+=lines.filter(p=>p.Отменено).length;
      const s = /^[А-Яа-яЁё]{1,50}$/.test(row.Статус) ? row.Статус : 'other';
      stats.statuses[s]=(stats.statuses[s]||0)+1;
    }
    return [stats];
  });
  await db.query("INSERT INTO settings (key,value) VALUES ('klatz_audit',$1) ON CONFLICT (key) DO UPDATE SET value=excluded.value,updated_at=now()",[JSON.stringify(result)]);
  log('done',true);
}
module.exports = { startup, condition };
