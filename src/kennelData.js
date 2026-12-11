// Общие справочники для малышей, анкеты, листа ожидания и календаря питомника.

// Класс малыша — так принято у заводчиков в СНГ.
const KLASS = { pet: 'Пет', breed: 'Брид', show: 'Шоу' };
const KLASS_LONG = { pet: 'Пет — в семью', breed: 'Брид — для разведения', show: 'Шоу — для выставок' };

// Статусы малыша.
const KID_STATUS = { available: 'Свободен', reserved: 'Бронь', sold: 'Уехал домой', kept: 'Остаётся в питомнике' };
const kidStatus = (k) => k.status === 'available' ? (k.sex === 'f' ? 'Свободна' : 'Свободен')
  : k.status === 'sold' ? (k.sex === 'f' ? 'Уехала домой' : 'Уехал домой') : KID_STATUS[k.status] || '';

// Заявки и лист ожидания.
const INQ_STATUS = { new: 'Новая', waitlist: 'В листе ожидания', matched: 'Совпало', done: 'Закрыта', rejected: 'Отказ' };

// Готовые вопросы анкеты. want_* сохраняются отдельно — по ним подбираем малышей.
const PRESETS = [
  { k: 'want_sex', label: 'Желаемый пол', type: 'choice', options: ['Мальчик', 'Девочка', 'Не важно'] },
  { k: 'want_class', label: 'Для чего', type: 'choice', options: ['В семью (пет)', 'Для разведения (брид)', 'Для выставок (шоу)'] },
  { k: 'want_color', label: 'Желаемый окрас', type: 'text', ph: 'Например, голубой или не важно' },
  { k: 'timing', label: 'Когда планируете взять', type: 'choice', options: ['Как можно скорее', 'В ближайшие 3 месяца', 'Позже', 'Готов(а) ждать подходящего'] },
  { k: 'housing', label: 'Где будет жить питомец', type: 'choice', options: ['Квартира', 'Частный дом', 'Дом с участком или вольером', 'Другое'] },
  { k: 'pets', label: 'Другие животные дома', type: 'text', ph: 'Нет / кошка, 5 лет' },
  { k: 'kids', label: 'Дети в семье', type: 'text', ph: 'Нет / двое, 6 и 10 лет' },
  { k: 'experience', label: 'Опыт', type: 'choice', options: ['Первый питомец', 'Были другие животные', 'Уже был(а) этой породы', 'Я заводчик'] },
];
const DEFAULT_FORM = { presets: { want_sex: 'on', want_class: 'on', timing: 'on', housing: 'on', experience: 'on' }, custom: [] };
const MAX_CUSTOM = 5;
const SEX_OF = { 'Мальчик': 'm', 'Девочка': 'f' };
const CLASS_OF = { 'В семью (пет)': 'pet', 'Для разведения (брид)': 'breed', 'Для выставок (шоу)': 'show' };

// Вопросы анкеты, которые видит покупатель: [{ name, label, type, options, ph, req }].
function formQuestions(cfg) {
  const c = cfg && typeof cfg === 'object' ? cfg : DEFAULT_FORM;
  const p = c.presets || {};
  const list = PRESETS.filter(q => p[q.k] === 'on' || p[q.k] === 'req')
    .map(q => ({ ...q, name: q.k, req: p[q.k] === 'req' }));
  (Array.isArray(c.custom) ? c.custom : []).slice(0, MAX_CUSTOM).forEach((q, i) => {
    if (q && q.label) list.push({ name: 'q' + i, label: q.label, type: q.type === 'choice' && q.options && q.options.length ? 'choice' : 'text', options: q.options || [], req: !!q.req });
  });
  return list;
}

// Календарь: типы событий и их цвета.
const EV = {
  vaccine: { label: 'Прививка', color: '#3FA66A', repeat: 365 },
  parasite: { label: 'Обработка от паразитов', color: '#8A6CD8', repeat: 90 },
  heat: { label: 'Течка', color: '#F35D6B' },
  mating: { label: 'Вязка', color: '#E8913A' },
  birth: { label: 'Роды', color: '#1F78B8' },
  gohome: { label: 'Разъезд малышей', color: '#2BA9D9' },
  show: { label: 'Выставка', color: '#B0855B' },
  vet: { label: 'Ветеринар', color: '#444141' },
  other: { label: 'Другое', color: '#9AA3A8' },
};
const REPEATS = [[0, 'Не повторять'], [14, 'Через 2 недели'], [30, 'Через месяц'], [90, 'Через 3 месяца'], [180, 'Через полгода'], [365, 'Через год']];

// Сроки (в днях) — ориентиры, заводчик всегда может поставить свою дату.
const GESTATION = { dog: 63, cat: 65 };
const GOHOME = { dog: 60, cat: 84 };
const HEAT_DEFAULT = { dog: 183 };

// Telegram: как часто и когда присылать сводку календаря.
const TG_FREQ = { daily: 'Каждый день', weekly: 'Раз в неделю', off: 'Не присылать' };
const TG_HOURS = [6, 7, 8, 9, 10, 11, 12, 14, 16, 18, 19, 20, 21, 22];
const WDAYS = ['понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота', 'воскресенье'];
const WDAYS_SHORT = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
const WDAYS_ACC = ['по понедельникам', 'по вторникам', 'по средам', 'по четвергам', 'по пятницам', 'по субботам', 'по воскресеньям'];
const tgPrefs = (u) => ({
  freq: TG_FREQ[u.tg_freq] ? u.tg_freq : 'daily',
  hour: TG_HOURS.includes(u.tg_hour) ? u.tg_hour : 9,
  wday: u.tg_wday >= 1 && u.tg_wday <= 7 ? u.tg_wday : 1,
});
const tgDescribe = (u) => { const p = tgPrefs(u); return p.freq === 'off' ? 'сводка календаря отключена' : `${p.freq === 'weekly' ? WDAYS_ACC[p.wday - 1] : 'каждый день'} в ${p.hour}:00`; };

module.exports = { TG_FREQ, TG_HOURS, WDAYS, WDAYS_SHORT, tgPrefs, tgDescribe,
  KLASS, KLASS_LONG, KID_STATUS, kidStatus, INQ_STATUS, PRESETS, DEFAULT_FORM, MAX_CUSTOM, SEX_OF, CLASS_OF, formQuestions,
  EV, REPEATS, GESTATION, GOHOME, HEAT_DEFAULT,
};
