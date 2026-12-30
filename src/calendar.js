// Календарь питомника: события из базы + расчётные (роды, разъезд, прививки помёта, прогноз течки).
// Всё считается по одному питомнику (kennelId).
const { EV, GESTATION, GOHOME, HEAT_DEFAULT } = require('./kennelData');

// Даты — строки YYYY-MM-DD, считаем в UTC, «сегодня» — по Москве.
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Moscow' }).format(new Date());
const addDays = (d, n) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const diffDays = (a, b) => Math.round((new Date(a + 'T00:00:00Z') - new Date(b + 'T00:00:00Z')) / 864e5);

const pairName = (l) => [l.dam || l.dam_name, l.sire || l.sire_name].filter(Boolean).join(' × ') || l.breed || 'помёт';

// Прогноз следующей течки по прошлым: средний интервал (нужно 2+ записи), для собак по одной — ~полгода.
function heatForecast(dates, species, from) {
  if (!dates.length) return null;
  let interval = null;
  if (dates.length >= 2) {
    const gaps = dates.slice(1).map((d, i) => diffDays(d, dates[i])).filter(g => g >= 14 && g <= 400);
    if (gaps.length) interval = Math.round(gaps.reduce((a, b) => a + b, 0) / gaps.length);
  }
  if (!interval) interval = HEAT_DEFAULT[species] || null;
  if (!interval) return null;
  let next = addDays(dates[dates.length - 1], interval);
  // прогноз, который прошёл недавно, ещё актуален: течка могла начаться, но не отмечена
  while (next < addDays(from, -14)) next = addDays(next, interval);
  return { date: next, interval };
}

async function autoEvents(kennelId, species, from, to, pool = require('./db').pool) {
  const out = [];
  const sp = (s) => s === 'cat' ? 'cat' : 'dog';
  const litters = (await pool.query(
    `SELECT l.id, l.status, l.breed, l.sire_name, l.dam_name, s.name AS sire, d.name AS dam, d.species AS dam_species,
       to_char(l.mating_date,'YYYY-MM-DD') AS mating, to_char(l.birth_date,'YYYY-MM-DD') AS born, to_char(l.gohome_date,'YYYY-MM-DD') AS gohome
     FROM site_litters l LEFT JOIN animals s ON s.id=l.sire_id LEFT JOIN animals d ON d.id=l.dam_id
     WHERE l.kennel_id=$1 AND l.status <> 'closed'`, [kennelId])).rows;
  const push = (e) => { if (e.date >= from && e.date <= to) out.push({ ...e, auto: true }); };
  for (const l of litters) {
    const s = sp(l.dam_species || species), name = pairName(l);
    if (l.mating && !l.born) {
      push({ type: 'vet', date: addDays(l.mating, 28), title: `УЗИ на беременность: ${name}`, note: 'Ориентир — 4 недели после вязки', litter_id: l.id });
      push({ type: 'birth', date: addDays(l.mating, GESTATION[s]), title: `Ожидаемые роды: ${name}`, note: `${GESTATION[s]} дней после вязки, роды возможны на несколько дней раньше или позже`, litter_id: l.id });
    }
    if (l.born) {
      if (s === 'dog') push({ type: 'other', date: addDays(l.born, 30), title: `Обследование помёта и клеймение: ${name}`, note: 'По правилам РКФ — в 30–45 дней', litter_id: l.id });
      push({ type: 'vaccine', date: addDays(l.born, 56), title: `Первая прививка малышам: ${name}`, note: 'Ориентир — 8 недель, схему уточните у ветеринара', litter_id: l.id });
      push({ type: 'vaccine', date: addDays(l.born, 84), title: `Ревакцинация малышам: ${name}`, note: 'Ориентир — 12 недель', litter_id: l.id });
      push({ type: 'gohome', date: l.gohome || addDays(l.born, GOHOME[s]), title: `Разъезд по новым домам: ${name}`, note: l.gohome ? '' : `Ориентир — ${GOHOME[s] === 84 ? '12 недель' : '2 месяца'}, точную дату можно указать в помёте`, litter_id: l.id });
    }
  }
  const heats = (await pool.query(
    `SELECT a.id, a.name, a.species, array_agg(to_char(e.date,'YYYY-MM-DD') ORDER BY e.date) AS dates
     FROM animals a JOIN events e ON e.animal_id=a.id AND e.type='heat'
     WHERE a.kennel_id=$1 AND a.sex='f' AND NOT a.retired AND e.date <= $2 GROUP BY a.id`, [kennelId, from])).rows;
  for (const a of heats) {
    // будущая течка уже в календаре — прогноз не нужен
    const f = heatForecast(a.dates, a.species, from);
    if (f && f.date < from) push({ type: 'heat', date: from, title: `Течка ожидается сейчас: ${a.name}`, note: `По прогнозу — примерно с ${f.date.split('-').reverse().join('.')}. Отметьте, когда начнётся.`, animal_id: a.id, forecast: true });
    else if (f) push({ type: 'heat', date: f.date, title: `Прогноз течки: ${a.name}`, note: `По прошлым циклам — примерно каждые ${f.interval} дн.`, animal_id: a.id, forecast: true });
  }
  return out;
}

const EVENT_SQL = `SELECT e.id, e.type, e.title, to_char(e.date,'YYYY-MM-DD') AS date, e.repeat_days, e.note, e.done, e.animal_id, e.litter_id,
    a.name AS animal, l.breed AS l_breed, ls.name AS l_sire, ld.name AS l_dam, l.sire_name AS l_sire_name, l.dam_name AS l_dam_name
  FROM events e LEFT JOIN animals a ON a.id=e.animal_id LEFT JOIN site_litters l ON l.id=e.litter_id
  LEFT JOIN animals ls ON ls.id=l.sire_id LEFT JOIN animals ld ON ld.id=l.dam_id`;
const withLitter = (e) => ({ ...e, litter: e.litter_id ? pairName({ dam: e.l_dam, sire: e.l_sire, dam_name: e.l_dam_name, sire_name: e.l_sire_name, breed: e.l_breed }) : null });

async function loadCalendar(kennelId, species, days, type, pool = require('./db').pool) {
  const from = today(), to = addDays(from, days);
  const own = (await pool.query(`${EVENT_SQL} WHERE e.kennel_id=$1 AND (e.date BETWEEN $2 AND $3 OR (NOT e.done AND e.date < $2)) ORDER BY e.date, e.id`,
    [kennelId, from, to])).rows.map(withLitter);
  let auto = await autoEvents(kennelId, species, from, to, pool);
  // Подсказку не показываем, если такое событие уже есть в календаре (то же животное/помёт, тот же тип, ±21 день).
  const near = (await pool.query(`SELECT type, animal_id, litter_id, to_char(date,'YYYY-MM-DD') AS date FROM events
    WHERE kennel_id=$1 AND date BETWEEN $2 AND $3`, [kennelId, addDays(from, -45), addDays(to, 45)])).rows;
  auto = auto.filter(a => !near.some(e => e.type === a.type
    && (a.litter_id ? e.litter_id === a.litter_id : e.animal_id === a.animal_id)
    && (a.forecast ? e.date >= addDays(from, -14) : Math.abs(diffDays(e.date, a.date)) <= 21)));
  let list = [...own, ...auto];
  if (type && EV[type]) list = list.filter(e => e.type === type);
  const byDate = (a, b) => a.date.localeCompare(b.date) || (a.auto ? 1 : 0) - (b.auto ? 1 : 0);
  const overdue = list.filter(e => !e.auto && !e.done && e.date < from);
  const all = list.filter(e => e.date >= from).sort(byDate);
  // выполненные уходят из основного списка в «Выполненные», откуда их можно вернуть
  const upcoming = all.filter(e => !e.auto && !e.done), suggest = all.filter(e => e.auto);
  const doneCount = await countDone(kennelId, type, pool);
  return { from, to, overdue, upcoming, suggest, all, doneCount };
}

// «Выполненные»: отмеченные события, свежие сверху. Ничего не удаляется — «Вернуть» снимает отметку.
const countDone = async (kennelId, type, pool) => (await pool.query(
  `SELECT count(*)::int n FROM events WHERE kennel_id=$1 AND done${type && EV[type] ? ' AND type=$2' : ''}`,
  type && EV[type] ? [kennelId, type] : [kennelId])).rows[0].n;
async function loadDone(kennelId, type, limit, pool = require('./db').pool) {
  const t = type && EV[type] ? type : null;
  const rows = (await pool.query(`${EVENT_SQL} WHERE e.kennel_id=$1 AND e.done${t ? ' AND e.type=$3' : ''} ORDER BY e.date DESC, e.id DESC LIMIT $2`,
    t ? [kennelId, limit + 1, t] : [kennelId, limit + 1])).rows.map(withLitter);
  return { list: rows.slice(0, limit), more: rows.length > limit, total: await countDone(kennelId, t, pool) };
}

// Для страницы животного: последние и ближайшие события.
async function animalEvents(kennelId, animalId, pool = require('./db').pool) {
  const t = today();
  const rows = (await pool.query(`${EVENT_SQL} WHERE e.kennel_id=$1 AND e.animal_id=$2 ORDER BY e.date DESC, e.id DESC LIMIT 30`, [kennelId, animalId])).rows.map(withLitter);
  const next = rows.filter(e => !e.done && e.date >= t).reverse().slice(0, 5);
  const past = rows.filter(e => e.done || e.date < t).slice(0, 6);
  const heats = rows.filter(e => e.type === 'heat' && e.date <= t).map(e => e.date).reverse();
  return { next, past, heats };
}

const dueCount = async (kennelId, pool = require('./db').pool) => (await pool.query('SELECT count(*)::int n FROM events WHERE kennel_id=$1 AND NOT done AND date <= $2', [kennelId, today()])).rows[0].n;

module.exports = { today, addDays, diffDays, heatForecast, autoEvents, loadCalendar, loadDone, animalEvents, dueCount };
