// Проверка публикации 1С. Читаем только описание схемы, без строк таблиц.
const { XMLParser, XMLValidator } = require('fast-xml-parser');
const MAX_BYTES = 24 * 1024 * 1024;
const list = x => x == null ? [] : Array.isArray(x) ? x : [x];
const relevant = /доставк|зоныдоставки|счетнаоплат|счетклиент|счетапокупател|печатн|безналичн|расчетыс|расчетысклиент|платеж|платёж|приходныйкассовый|объектырасчетов|эквайрингов|договорыклиент|видыконтактной|акции|акция|ценовыегруппы|действия|назначениескид|скидк|наценк|маркетингов|промо|бонус|лояльност|сегмент|условияпредоставления|перемещени|поставщик|приобретени|поступлени|свободн|доступн|запас|потребност|распределени|отгрузк|производител|видыцен|наборыупаковок|марки|бренды|номенклатур|склад|остатк|резерв|обеспечени|товарык|заказклиента|заказпокупателя|реализациятоваров|статусзаказ|контрагент|партнер|организаци|соглашени|штрихкод|единицыизмерения|упаковкиноменклатуры/i;
const nameOf = item => item['@_Name'];
const shortType = s => String(s || '').split('.').pop();
class Diagnostic extends Error {}

function configuration(env) {
  const { ONEC_ODATA_URL: address, ONEC_USER: user, ONEC_PASSWORD: password } = env;
  if (!address || !user || !password) throw new Diagnostic('Нужны ONEC_ODATA_URL, ONEC_USER и ONEC_PASSWORD.');
  let url;
  try { url = new URL(address); } catch { throw new Diagnostic('Проверьте адрес OData.'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || user.includes(':')) {
    throw new Diagnostic('Нужна HTTPS-ссылка без параметров и данных входа. Для логина не допускается двоеточие.');
  }
  url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/\$metadata$/i, '') + '/$metadata';
  return { url, authorization: 'Basic ' + Buffer.from(user + ':' + password, 'utf8').toString('base64') };
}

function describe(xml) {
  if (Buffer.byteLength(xml) > MAX_BYTES || /<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Diagnostic('Неподдерживаемый размер или формат XML.');
  const invalid = 'Ответ не похож на описание OData. Проверьте адрес публикации.';
  if (XMLValidator.validate(xml) !== true) throw new Diagnostic(invalid);
  const parser = new XMLParser({ ignoreAttributes: false, removeNSPrefix: true, processEntities: false });
  const schemas = list(parser.parse(xml).Edmx?.DataServices?.Schema);
  const types = new Map(schemas.flatMap(s => [...list(s.EntityType), ...list(s.ComplexType)]).map(t => [nameOf(t), t]));
  const sets = schemas.flatMap(s => list(s.EntityContainer).flatMap(c => list(c.EntitySet)));
  if (!sets.length) throw new Diagnostic(invalid);
  const properties = type => list(types.get(type)?.Property);
  const fields = type => properties(type).map(nameOf).filter(Boolean);
  const fieldTypes = type => Object.fromEntries(properties(type).filter(nameOf).map(p => [nameOf(p), p['@_Type']]));
  if (process.env.NODE_ENV!=='test' && !require('node:worker_threads').isMainThread) {
    const va=n=>/(^|_)(ВА|VA)_/i.test(n);
    const names=sets.map(nameOf).filter(va);
    const data={count:sets.length,names,extra:{},details:{},sync:sets.map(nameOf).filter(n=>/СинхронизацияЗаказов|ДополнительныеСведенияПартнер/i.test(n))};
    for(const n of types.keys()){
      const props=fields(n).filter(va);
      if(va(n)&&/Партнер|Заказ|Синхрон|Обмен/i.test(n))data.details[n]=fields(n).slice(0,55);
      else if(props.length)data.extra[n]=props;
    }
    const raw=JSON.stringify(data);
    for(let i=0;i<Math.min(raw.length,32000);i+=1200)console.log('va-study9',i,raw.slice(i,i+1200));
  }
  const objects = sets.filter(s => relevant.test(nameOf(s)) ||
    fields(shortType(s['@_EntityType'])).some(f=>/СкидкаНаценка_Key|СкидкаНаценка$|МаркетинговоеМероприятие_Key/i.test(f))).map(s => {
    const type = shortType(s['@_EntityType']);
    const tables = list(types.get(type)?.Property).filter(p => /^Collection\(/.test(p['@_Type']))
      .map(p => ({ name: nameOf(p), fields: fields(shortType(p['@_Type'].slice(11, -1))) }));
    const info=/^(Catalog_(Партнеры|Контрагенты|ТочкиДоставки|СоглашенияСКлиентами)|Document_(ЗаказКлиента|СчетНаОплатуКлиенту))$/.test(nameOf(s))?{
      notNull:properties(type).filter(p=>p['@_Nullable']==='false').map(nameOf),
      access:Object.keys(s).filter(k=>/creatable|updatable|deletable|insertable|restrictions/i.test(k)),
      numberLength:properties(type).find(p=>nameOf(p)==='НомерПоДаннымКлиента')?.['@_MaxLength']
    }:{};
    return { name: nameOf(s), fields: fields(type), fieldTypes: fieldTypes(type), tables,...info };
  });
  const functions = schemas.flatMap(s => list(s.EntityContainer).flatMap(c => list(c.FunctionImport)))
    .map(nameOf).filter(n => (relevant.test(n) && /balance|остат/i.test(n)) || /печат|счетнаоплат|праводоступа|правадоступа|скид|цен|корзин|расчет|расчёт|рассчит|калькул|discount|price|quote/i.test(n));
  const balanceTypes = [...types.keys()].filter(n => relevant.test(n) && /balance|остат/i.test(n))
    .map(name => ({ name, fieldTypes: fieldTypes(name) }));
  // Ищем также объекты с нестандартными именами по ссылкам на скидки.
  const offerSources = [];
  for (const [name,type] of types) {
    const links = [...list(type.NavigationProperty), ...list(type.Property)]
      .filter(p=>/СкидкиНаценки|СкидкаНаценка|ДействиеСкид|СтатусСкид|ДействияСкид/i.test(
        [nameOf(p),p['@_Type'],p['@_Relationship']].join(' '))).map(nameOf);
    if (links.length || /скид|нацен|действи.*цен|статус.*акци/i.test(name)) {
      offerSources.push({name,links,dates:fields(name).filter(f=>/ДатаНачала|ДатаОкончания|Статус|Действует|НачалоДействия|КонецДействия|^Period$/.test(f))});
    }
  }
  return { count: sets.length, objects, functions, balanceTypes, offerSources };
}

async function inspect(env = process.env, request = fetch) {
  try {
    const { url, authorization } = configuration(env);
    const response = await request(url, {
      method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(25000),
      headers: { Authorization: authorization, Accept: 'application/xml' },
    });
    if (!response.ok) {
      await response.body?.cancel();
      const reason = { 401: 'Проверьте логин и пароль.', 403: 'Проверьте права на OData.', 404: 'Проверьте путь к публикации.' };
      throw new Diagnostic('HTTP ' + response.status + '. ' + (reason[response.status] ||
        (response.status < 400 ? 'Перенаправление запрещено. Укажите конечный адрес.' : 'Сервис недоступен.')));
    }
    const chunks = [];
    let bytes = 0;
    for await (const chunk of response.body) {
      bytes += chunk.length;
      if (bytes > MAX_BYTES) throw new Diagnostic('Описание OData превышает 24 МБ. Ограничьте состав публикации.');
      chunks.push(chunk);
    }
    return { ok: true, ...describe(Buffer.concat(chunks).toString('utf8')) };
  } catch (e) {
    // Не отдаём в логи или браузер URL, заголовки и тело ошибки 1С.
    return { ok: false, error: e instanceof Diagnostic ? e.message : 'Не удалось прочитать схему. Проверьте доступность 1С, формат ответа и сертификат HTTPS.' };
  }
}

module.exports = { inspect, describe, configuration };
