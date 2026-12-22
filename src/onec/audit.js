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
async function read(path, fields, filter, top = 500, order = '', skip = 0, complete = false) {
  const { url, authorization } = configuration(process.env);
  const target = new URL(path, url);
  target.search = '?$format=json&$top=' + top + '&$select=' + fields.join(',') +
    (filter ? '&$filter=' + encodeURIComponent(filter) : '') + (order ? '&$orderby=' + encodeURIComponent(order) : '');
  if (skip) target.search += '&$skip='+Number(skip);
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
  if (!Array.isArray(rows) || rows.length > top || ((complete || !rows.length) &&
    (data['odata.nextLink'] || data['@odata.nextLink'] || data.d?.__next))) throw Error('format');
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
  if (['v20','v21','v22'].includes(run)) return require('./retail').history(meta,read,condition,log).catch(e=>log('historyError',/^(HTTP[0-9]{3}|date|changed|identity|missing|invalid-page|format|size)$/.test(e.message)?e.message:'failed'));
  if (['v18','v19'].includes(run)) return require('./retail').inspect(meta,read,condition,log);
  if (['v16','v17'].includes(run)) return require('./validity').inspect(db,meta,items,read,condition,log);
  if (['v14','v15'].includes(run)) return require('./offers').collect(db,meta,items,read,condition,log);
  if (run === 'v13') return require('./offers').inspect(db,meta,items,read,condition,log);
  if (['v9','v10','v11','v12'].includes(run)) return require('./discounts').inspect(db,meta,items,read,log);
  if (['v7','v8'].includes(run)) return require('./availability').refresh(db,items,read,condition,log,meta);
  if (['v4','v5','v6'].includes(run)) return require('./free').inspect(db,meta,items,read,condition,log);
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
  if (run === 'v3') {
    const sets = meta.objects.filter(o=>/^(Catalog|InformationRegister)_.*Штрихкод[^_]*$/.test(o.name));
    log('barcodeSets',sets.map(o=>o.name).slice(0,20));
    for (const o of sets.filter(o=>/^(Catalog_ШтрихкодыУпаковокТоваров|InformationRegister_.*Штрихкод[^_]*)$/.test(o.name))) {
      const fields = [...o.fields,...o.tables.flatMap(t=>t.fields)];
      log(o.name,fields.filter(f=>/Номенклатура|Товар|Штрихкод|Владелец|Упаковка|^Code$/.test(f)).slice(0,20));
      if (!fields.includes(key)) continue;
      await step(o.name,async()=>{
        const rows=[];
        const columns = [key,...['Штрихкод','Code','Упаковка_Key'].filter(k=>fields.includes(k))];
        for (let i=0;i<ids.length;i+=10) {
          const batch=ids.slice(i,i+10);
          const data=await read(o.name+(o.tables.some(t=>t.name==='RecordSet')?'_RecordType':''),columns,condition(batch));
          if (data.some(r=>!batch.includes(r[key]))) throw Error('filter');
          rows.push(...data);
        }
        return [{ rows:rows.length, items:unique(rows,key), codes:unique(rows,'Штрихкод') }];
      });
    }
    const previous=JSON.parse((await db.query("SELECT value FROM settings WHERE key='klatz_audit'")).rows[0].value);
    const prices=previous.InformationRegister_ЦеныНоменклатуры25.data;
    const types=[...new Set(prices.map(r=>r.ВидЦены_Key))];
    log('periods',{ dated:prices.filter(p=>p.Period).length, groups:types.map(type=>unique(prices.filter(r=>r.ВидЦены_Key===type),key)),
      characteristics:!!obj('Catalog_ХарактеристикиНоменклатуры'), states:!!obj('InformationRegister_СостоянияЗаказовКлиентов') });
    return;
  }
  const dict = meta.objects.map(o => o.name).filter(n => /^(Catalog_(Производители|ВидыЦен|НаборыУпаковок|УпаковкиЕдиницыИзмерения|Марки|ХарактеристикиНоменклатуры)|InformationRegister_(Штрихкоды|ЦеныНоменклатуры|СостоянияЗаказовКлиентов))/.test(n));
  log('other',meta.objects.map(o=>o.name).filter(n=>/штрихкод|^Catalog_ХарактеристикиНоменклатуры$|^InformationRegister_СостоянияЗаказовКлиентов$/i.test(n)).slice(0,10));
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
    [reserve,'/Balance',['ВРезервеBalance','КОтгрузкеBalance']], [prices,'/SliceLast',['Цена']], [prices+'25','/SliceLast',['Цена']],
    ['InformationRegister_ШтрихкодыНоменклатуры','',['Штрихкод']]]) {
    const source = obj(name);
    if (!source) { log(name,'absent'); continue; }
    const fields = suffix === '/Balance' ? [key,'Склад_Key','Характеристика_Key','Назначение_Key',...metrics] :
      [key,'Характеристика_Key','ВидЦены_Key','Упаковка_Key','Валюта_Key','Период','Цена','Штрихкод'].filter(f =>
        source.fields.includes(f) || source.tables.some(t=>t.fields.includes(f)));
    log(name+'-fields',fields);
    await step(name, async () => {
      const rows = [];
      let endpoint = name + suffix;
      let selected = fields;
      if (suffix === '/SliceLast') {
        const sample = items.find(p=>p.reasons.includes('артикул сайта')).Ref_Key;
        let best = -1;
        const minimal = [key,'ВидЦены_Key','Цена'];
        for (const [path, cols] of [[endpoint,minimal],[endpoint+'()',minimal],[name+'_RecordType',[...minimal,'Period']]]) {
          try {
            const test = await read(path,cols,condition([sample]),100);
            log('probe'+path,test.length);
            if (test.length>best) { best=test.length; endpoint=path; selected=cols; }
            if (best>0) break;
          } catch(e) { log('probe'+path,error(e)); }
        }
        if (best<0) throw Error('format');
      }
      for (let i=0;i<ids.length;i+=10) {
        const batch = ids.slice(i,i+10);
        const data = await read(endpoint,selected,condition(batch),2000);
        if (data.length===2000) throw Error('limit');
        if (data.some(r=>!batch.includes(r[key]))) throw Error('filter');
        rows.push(...data.map(r=>Object.fromEntries(selected.map(f=>[f,r[f]]))));
      }
      return [{ endpoint, rows:rows.length, items:unique(rows,key), warehouses:unique(rows,'Склад_Key'), types:unique(rows,'ВидЦены_Key'),
        variants:unique(rows,'Характеристика_Key'), purposes:unique(rows,'Назначение_Key'),
        positive:metrics.map(f=>unique(rows.filter(r=>Number(r[f])>0),key)) },rows];
    });
  }
  if (result[stock]?.data && result[reserve]?.data) {
    const totals = new Map();
    for (const [source, metric] of [[stock,'ВНаличииBalance'],[reserve,'ВРезервеBalance']]) {
      for (const row of result[source].data) {
        const id = row[key] + '/' + row.Склад_Key;
        const rec = totals.get(id) || { stock:0, reserve:0, a:0, b:0 };
        rec[source===stock?'stock':'reserve'] += Number(row[metric]);
        rec[source===stock?'a':'b'] += Number(row.КОтгрузкеBalance);
        totals.set(id,rec);
      }
    }
    const pairs = [...totals.values()];
    log('pairs',{ count:pairs.length, unequal:pairs.filter(r=>r.a!==r.b).length,
      reserved:pairs.filter(r=>r.reserve>0).length, both:pairs.filter(r=>r.reserve>0 && r.a>0).length,
      negative:pairs.filter(r=>r.stock-r.a-r.reserve<0).length });
  }
  const orders = 'Document_ЗаказКлиента';
  await step(orders,async () => {
    const rows = await read(orders,['Статус','Posted','Товары'],'DeletionMark eq false',250,'Date desc');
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
module.exports = { startup, condition, read };
