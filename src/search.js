// Умный поиск по магазину.
// 1) Разбор запроса: бренд, тип, для кого, возраст, вкус, вес и цена превращаются в фильтры
//    («сухой корм для котят клатц 1,5 кг» → Тип, Возраст, Бренд, Фасовка), остаток ищется по тексту.
// 2) Слова в неправильной раскладке («rjhv» → «корм»), транслит («клатц» → KLATZ!) и опечатки
//    исправляются по словарю, собранному из каталога.
// 3) Текст ищется полнотекстовым поиском PostgreSQL с русским словарём («кормом» = «корм»),
//    слова — по началу («инд» → «индейка»), с синонимами из админки; результат ранжируется.
// Parsing a local catalog (including the read-only mirror) needs no database.
const query = (...args) => require('./db').pool.query(...args);
const C = require('./catalog');

// ---------- нормализация, раскладка, транслит ----------
const norm = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е');
const EN = "qwertyuiop[]asdfghjkl;'zxcvbnm,.`";
const RU = 'йцукенгшщзхъфывапролджэячсмитьбюе';
const swapLayout = (w, from, to) => [...w].map(c => { const i = from.indexOf(c); return i < 0 ? c : to[i]; }).join('');
const en2ru = (w) => swapLayout(w, EN, RU);
const ru2en = (w) => swapLayout(w, RU, EN);
const LAT = [['sch', 'щ'], ['tz', 'ц'], ['ts', 'ц'], ['ch', 'ч'], ['sh', 'ш'], ['zh', 'ж'], ['kh', 'х'], ['ya', 'я'], ['yu', 'ю'], ['yo', 'е'],
  ['ph', 'ф'], ['th', 'т'], ['ck', 'к'], ['x', 'кс'], ['w', 'в'], ['q', 'к'], ['a', 'а'], ['b', 'б'], ['c', 'к'], ['d', 'д'], ['e', 'е'],
  ['f', 'ф'], ['g', 'г'], ['h', 'х'], ['i', 'и'], ['j', 'дж'], ['k', 'к'], ['l', 'л'], ['m', 'м'], ['n', 'н'], ['o', 'о'], ['p', 'п'],
  ['r', 'р'], ['s', 'с'], ['t', 'т'], ['u', 'у'], ['v', 'в'], ['y', 'и'], ['z', 'з']];
function lat2cyr(w) {
  let out = '';
  for (let i = 0; i < w.length;) {
    const r = LAT.find(([l]) => w.startsWith(l, i));
    if (r) { out += r[1]; i += r[0].length; } else { out += w[i]; i++; }
  }
  return out;
}
// побуквенно, без сочетаний: klatz → клатз
const lat2cyrPlain = (w) => [...w].map(c => { const r = LAT.find(([l]) => l === c); return r ? r[1] : c; }).join('');
const isLat = (w) => /[a-z]/.test(w) && !/[а-я]/.test(w);
const isCyr = (w) => /[а-я]/.test(w) && !/[a-z]/.test(w);
const wordsOf = (s) => norm(s).replace(/[^a-zа-я0-9]+/g, ' ').trim().split(' ').filter(Boolean);
const STOP = new Set(['для', 'с', 'со', 'и', 'в', 'во', 'на', 'по', 'от', 'из', 'к', 'у', 'о', 'а', 'the', 'for', 'with', 'and']);

// Расстояние Дамерау — Левенштейна с отсечкой: сколько правок отделяет слово от слова из словаря.
function dist(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    let best = Infinity;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      best = Math.min(best, d[i][j]);
    }
    if (best > max) return max + 1;
  }
  return d[a.length][b.length];
}
const maxTypos = (w) => (w.length >= 8 ? 2 : w.length >= 4 ? 1 : 0);
// «Корень» для сравнения форм слова: курица / курицей / курицу → «куриц».
const stem = (w) => (w.length <= 4 ? w : w.slice(0, Math.max(4, w.length - 2)));

// ---------- словарь из каталога ----------
// Собирается из закэшированного каталога и пересобирается, когда каталог меняется.
const lexicons = new WeakMap();
function lexicon(all) {
  if (lexicons.has(all)) return lexicons.get(all);
  const freq = new Map();
  const add = (w, n = 1) => { if (w.length >= 2 && !/^\d+$/.test(w)) freq.set(w, (freq.get(w) || 0) + n); };
  const brands = new Map(); // псевдоним (латиница, кириллица, транслит) → бренд как в каталоге
  const values = { category: new Set(), pet: new Set(), age: new Set(), taste: new Set() };
  for (const p of all) {
    const x = p.facets || C.facetsOf(p);
    for (const w of wordsOf(`${p.name} ${x.tastes.join(' ')} ${x.ages.join(' ')}`)) add(w);
    if (p.brand && !brands.has(norm(p.brand))) {
      const ws = wordsOf(p.brand), alias = ws.join(' ');
      for (const a of new Set([alias, ws.join(''), ...(isLat(alias) ? [lat2cyr(alias), lat2cyrPlain(alias)] : [])])) brands.set(a, p.brand);
      for (const w of ws) add(w, 3);
      if (isLat(alias)) for (const w of wordsOf(lat2cyr(alias))) add(w, 3);
    }
    values.category.add(x.category); values.pet.add(x.pet);
    x.ages.forEach(v => values.age.add(v)); x.tastes.forEach(v => values.taste.add(v));
  }
  for (const [k, v] of Object.entries(C.CATEGORIES)) if (values.category.has(k)) wordsOf(v).forEach(w => add(w, 2));
  for (const w of ['собака', 'собак', 'собаки', 'щенок', 'щенков', 'кошка', 'кошек', 'кошки', 'кот', 'котят', 'котенок', 'корм', 'консервы',
    'лакомство', 'наполнитель', 'витамины', 'взрослых', 'пожилых', 'стерилизованных', 'пород', 'мелких', 'крупных']) add(w, 2);
  const words = [...freq.keys()].sort();
  const lex = { freq, words, brands, values };
  lexicons.set(all, lex);
  return lex;
}
// Есть ли в каталоге слово, начинающееся так же (с запасом на окончание)?
function known(lex, w) {
  if (lex.freq.has(w) || lex.brands.has(w)) return true;
  const pre = w.length >= 5 ? stem(w) : w;
  let lo = 0, hi = lex.words.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (lex.words[m] < pre) lo = m + 1; else hi = m; }
  return lo < lex.words.length && lex.words[lo].startsWith(pre);
}
// Ближайшее слово из словаря с учётом опечаток; при равенстве — более частое.
function closest(lex, w) {
  const max = maxTypos(w);
  if (!max) return null;
  let best = null, bd = max + 1, bf = 0;
  for (const [cand, f] of lex.freq) {
    if (Math.abs(cand.length - w.length) > max) continue;
    // слово могли недопечатать: сравниваем и с началом более длинного слова
    const c = cand.length > w.length + 1 ? cand.slice(0, w.length) : cand;
    const d = dist(w, c, max);
    if (d < bd || (d === bd && f > bf)) { best = cand; bd = d; bf = f; }
  }
  for (const a of lex.brands.keys()) {
    if (a.includes(' ')) continue;
    const d = dist(w, a, max);
    if (d < bd) { best = a; bd = d; bf = 99; }
  }
  return bd <= max ? best : null;
}

// ---------- разбор запроса в фильтры ----------
const PET_WORDS = { dog: ['собак', 'собач', 'пес', 'псов', 'щен', 'dog'], cat: ['кош', 'кот', 'кошач', 'cat'] };
const CATEGORY_WORDS = {
  dry: ['сух'], wet: ['влажн', 'консерв', 'пауч', 'ламистер'], treats: ['лакомст', 'вкусняш', 'угощен'],
  litter: ['наполнит'], supplements: ['витамин', 'добавк'],
};
const AGE_WORDS = [[/котят|котен/, /котят/], [/щен/, /щен/], [/взросл/, /взросл/], [/пожил|стар|сеньор|senior/, /пожил/], [/всех возраст/, /всех/]];

function parseQuery(q, all) {
  const lex = lexicon(all);
  const f = { brand: [], category: [], pet: [], age: [], taste: [] };
  let text = norm(q).replace(/[«»"]/g, ' ');
  const notes = [];
  // Сначала разбираем единицы, чтобы «до 5 кг» не стало ограничением цены.
  text = text.replace(/(?:(?<![а-яa-z])(от|до)\s+)?(\d+(?:[.,]\d+)?)\s*(кг|килограмм[а-я]*|гр|грамм[а-я]*|г|л|литр[а-я]*|мл)(?![а-яa-z0-9])/g, (m, bound, n, u) => {
    const value = Number(n.replace(',', '.')) * (/^(кг|килограмм|л)/.test(u) ? 1000 : 1);
    const size = Math.round(value * 1000) / 1000;
    if (/^(л|мл)/.test(u)) f.vml = size;
    else {
      if (bound !== 'до') f.wmin = size;
      if (bound !== 'от') f.wmax = size;
    }
    return ' ';
  });
  // цена: «до 1000 ₽», «дешевле 500», «от 300 руб»
  text = text.replace(/(до|дешевле|не дороже|меньше)\s*(\d[\d\s]{0,6}\d|\d)\s*(₽|р(?![а-яa-z0-9])|руб[а-я]*)?/, (m, w, n) => { f.pmax = Number(n.replace(/\s/g, '')); return ' '; });
  text = text.replace(/(от|дороже|больше)\s*(\d[\d\s]{0,6}\d|\d)\s*(₽|р(?![а-яa-z0-9])|руб[а-я]*)/, (m, w, n) => { f.pmin = Number(n.replace(/\s/g, '')); return ' '; });
  // в английской раскладке «б», «ю», «ж», «э», «х», «ъ», «ё» — это , . ; ' [ ] ` : переводим такие слова целиком до разбивки
  text = text.split(/\s+/).map(t => (/[a-z]/.test(t) && /^[a-z[\];',.`]+$/.test(t) && /[[\];',.`]/.test(t.replace(/[.,]$/, '')) && known(lex, en2ru(t))
    ? en2ru(t) : t)).join(' ');
  let tokens = wordsOf(text);
  // раскладка и транслит: «rjhv» → «корм», «ащте» → «fint»
  tokens = tokens.map(w => {
    if (known(lex, w) || /^\d+$/.test(w)) return w;
    const alt = isLat(w) ? [en2ru(w), lat2cyr(w)] : isCyr(w) ? [ru2en(w)] : [];
    const hit = alt.find(a => known(lex, a));
    if (hit) { notes.push([w, hit]); return hit; }
    return w;
  });
  // тот же запрос целиком, только с исправленными опечатками — запасной вариант, если фильтры ничего не дали
  const corrected = tokens.map(w => (/^\d+$/.test(w) || known(lex, w) ? w : (closest(lex, w) || w))).join(' ');
  const used = new Array(tokens.length).fill(false);
  // бренд: сначала по 3, 2 и 1 слову подряд, потом с опечаткой
  for (let n = 3; n >= 1; n--) {
    for (let i = 0; i + n <= tokens.length; i++) {
      if (used.slice(i, i + n).some(Boolean)) continue;
      const gram = tokens.slice(i, i + n).join(' ');
      let b = lex.brands.get(gram) || (n > 1 && lex.brands.get(tokens.slice(i, i + n).join('')));
      if (!b && n > 1) { // бренд из нескольких слов с опечаткой: «фрэш комфорт»
        const max = maxTypos(gram.replace(/ /g, ''));
        for (const [a, br] of lex.brands) if (a.includes(' ') && dist(gram, a, max) <= max) { b = br; break; }
      }
      if (b) { if (!f.brand.includes(b)) f.brand.push(b); used.fill(true, i, i + n); }
    }
  }
  tokens.forEach((w, i) => {
    if (used[i] || w.length < 4 || lex.freq.has(w) && !lex.brands.has(w)) return; // точное слово из каталога — не бренд с опечаткой
    const c = closest(lex, w);
    if (c && lex.brands.has(c)) { const b = lex.brands.get(c); if (!f.brand.includes(b)) f.brand.push(b); used[i] = true; } // бренд по-русски — не опечатка, его видно плашкой
  });
  const starts = (w, list) => list.some(s => w.startsWith(s));
  tokens.forEach((w, i) => {
    if (used[i]) return;
    for (const [k, list] of Object.entries(CATEGORY_WORDS)) if (lex.values.category.has(k) && starts(w, list)) { if (!f.category.includes(k)) f.category.push(k); used[i] = true; }
    for (const [k, list] of Object.entries(PET_WORDS)) if (lex.values.pet.has(k) && starts(w, list)) { if (!f.pet.includes(k)) f.pet.push(k); used[i] = true; }
    for (const [re, val] of AGE_WORDS) if (re.test(w)) {
      const v = [...lex.values.age].find(a => val.test(norm(a)));
      if (v) { if (!f.age.includes(v)) f.age.push(v); used[i] = true; }
    }
    if (!used[i] && w.length >= 4) {
      const v = [...lex.values.taste].find(t => wordsOf(t).some(tw => tw.length >= 4 && (tw.startsWith(stem(w)) || w.startsWith(stem(tw)))));
      if (v) { if (!f.taste.includes(v)) f.taste.push(v); used[i] = true; }
    }
  });
  // «корм» лишний, только если тип товара уже понятен («сухой корм» → Тип: сухой корм)
  let rest = tokens.filter((w, i) => !used[i] && !STOP.has(w) && !(f.category.length && /^корм/.test(w)));
  // опечатки в оставшихся словах: «индеко» → «индейкой»
  rest = rest.map(w => {
    if (/^\d+$/.test(w) || known(lex, w)) return w;
    const c = closest(lex, w);
    if (c) { notes.push([w, c]); return c; }
    return w;
  });
  for (const k of ['brand', 'category', 'pet', 'age', 'taste']) if (!f[k].length) delete f[k];
  return { filters: f, rest: rest.join(' '), notes, corrected };
}

// ---------- синонимы ----------
const DEFAULT_SYNONYMS = `консервы, влажный корм, паучи, ламистеры
паштет, суфле, мусс
лакомство, вкусняшка, угощение
наполнитель, наполнитель для лотка
витамины, добавки`;
let synCache = { text: null, groups: [] };
async function synonyms() {
  const r = (await query("SELECT value FROM settings WHERE key='search_synonyms'")).rows[0];
  const text = r ? r.value : DEFAULT_SYNONYMS;
  if (synCache.text !== text) {
    synCache = { text, groups: text.split('\n').map(l => l.split(/[,;=]/).map(s => wordsOf(s).join(' ')).filter(Boolean)).filter(g => g.length > 1) };
  }
  return synCache;
}

// ---------- текстовый поиск в базе ----------
// tsquery из слов: каждое слово — по началу, с синонимами через «или».
const lexeme = (w) => w.replace(/[^a-zа-я0-9]/g, '');
const phrase = (s) => { const ws = wordsOf(s).filter(w => !STOP.has(w)).map(lexeme).filter(Boolean); return ws.length ? '(' + ws.map(w => w + ':*').join(' & ') + ')' : ''; };
function tsQuery(words, groups) {
  const parts = [];
  for (const w of words) {
    const alts = new Set([w]);
    for (const g of groups) if (g.some(s => s === w || (s.length >= 4 && !s.includes(' ') && stem(s) === stem(w)))) g.forEach(s => alts.add(s));
    const p = [...alts].map(phrase).filter(Boolean);
    if (p.length) parts.push(p.length > 1 ? '(' + p.join(' | ') + ')' : p[0]);
  }
  return parts.join(' & ');
}
// Map id → ранг. null — текста для поиска нет (показываем всё, что прошло фильтры).
async function match(text) {
  const words = wordsOf(text).filter(w => !STOP.has(w));
  if (!words.length) return null;
  const codes = words.filter(w => /^\d{4,}$/.test(w));
  const rest = words.filter(w => !codes.includes(w));
  const { groups } = await synonyms();
  const tq = tsQuery(rest, groups);
  const args = [], where = ['active','price>0'];
  let rank = '1';
  if (tq) { args.push(tq); where.push(`search_doc @@ to_tsquery('russian', $${args.length})`); rank = `ts_rank_cd('{0.1,0.2,0.4,1.0}', search_doc, to_tsquery('russian', $1), 1)`; }
  for (const c of codes) { args.push(c + '%'); where.push(`(sku LIKE $${args.length} OR barcode LIKE $${args.length} OR external_id LIKE $${args.length})`); }
  const { rows } = await query(`SELECT id, ${rank} AS r FROM products WHERE ${where.join(' AND ')}`, args);
  return new Map(rows.map(r => [r.id, Number(r.r) + 0.000001]));
}

// ---------- индекс ----------
// Документ товара: A — бренд (и транслит) и название, B — тип, для кого, возраст, вкус, фасовка, артикул,
// C — описание и характеристики.
const PET_TEXT = { dog: 'собака собаки собак щенок щенки пес', cat: 'кошка кошки кошек кот коты котенок котята' };
function docOf(p) {
  const x = C.facetsOf(p);
  const brand = wordsOf(p.brand).join(' ');
  const a = `${p.brand} ${isLat(brand) ? lat2cyr(brand) : ''} ${brand.replace(/ /g, '')} ${p.name}`;
  const b = [C.CATEGORIES[x.category] || '', PET_TEXT[x.pet] || '', x.ages.join(' '), x.tastes.join(' '), p.pack || '', p.sku || ''].join(' ');
  const feats = Array.isArray(p.features) ? p.features.map(f => (Array.isArray(f) ? f[1] : '')).join(' ') : '';
  const c = `${feats} ${String(p.description || '').slice(0, 3000)}`;
  return [norm(a), norm(b), norm(c)];
}
let indexing = null;
async function reindex(ids) {
  const run = async () => {
    const select = `SELECT id, brand, name, category, pet, pack, sku, features, left(description, 3000) AS description
      FROM products`;
    const { rows } = ids
      ? await query(select + ' WHERE id = ANY($1::int[])', [ids])
      : await query(select);
    for (let i = 0; i < rows.length; i += 500) {
      const chunk = rows.slice(i, i + 500), docs = chunk.map(docOf);
      // Вычисляем вектор один раз и не перезаписываем одинаковые строки и индекс GIN.
      await query(`WITH docs AS MATERIALIZED (
          SELECT id, setweight(to_tsvector('russian', a), 'A') || setweight(to_tsvector('russian', b), 'B')
            || setweight(to_tsvector('russian', c), 'C') AS doc
          FROM unnest($1::int[], $2::text[], $3::text[], $4::text[]) AS d(id, a, b, c)
        )
        UPDATE products p SET search_doc = docs.doc FROM docs
        WHERE p.id = docs.id AND p.search_doc IS DISTINCT FROM docs.doc`,
      [chunk.map(r => r.id), docs.map(d => d[0]), docs.map(d => d[1]), docs.map(d => d[2])]);
    }
    return rows.length;
  };
  if (ids) return run();
  if (indexing) return indexing; // полную пересборку не запускаем дважды
  indexing = run();
  try { return await indexing; } finally { indexing = null; }
}
async function status() {
  const r = (await query('SELECT count(*)::int AS total, count(search_doc)::int AS indexed FROM products WHERE active')).rows[0];
  return r;
}
// Пустые документы (новые товары) — дособрать.
async function reindexMissing() {
  const { rows } = await query('SELECT id FROM products WHERE search_doc IS NULL');
  if (rows.length) await reindex(rows.map(r => r.id));
  return rows.length;
}

// ---------- журнал ----------
function log(q, found, userId) {
  query('INSERT INTO search_log (q, found, user_id) VALUES ($1,$2,$3)', [String(q).slice(0, 100), found, userId || null])
    .catch(e => console.error('search log', e.message));
}

module.exports = { parseQuery, match, reindex, reindexMissing, status, log, synonyms, DEFAULT_SYNONYMS, lexicon, norm, en2ru, lat2cyr, closest, known };
