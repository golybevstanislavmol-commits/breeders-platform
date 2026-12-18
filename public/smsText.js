// Общие для формы и сервера правила подстановки кода. Здесь нет настроек магазина.
const SmsText = (() => {
  const marker = '{code}';
  const max = 200;
  const normalize = value => value.replace(/\r\n?/g, '\n').trim();

  function error(value) {
    if (typeof value !== 'string' || !normalize(value)) return 'Введите текст СМС.';
    const text = normalize(value);
    if (text.length > max) return `Сократите текст до ${max} символов.`;
    if (text.split(marker).length !== 2 || /[{}]/.test(text.replace(marker, ''))) {
      return 'Укажите {code} ровно один раз. Другие подстановки не поддерживаются.';
    }
    if (/[\u0000-\u0009\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(text)) {
      return 'Удалите управляющие символы из текста.';
    }
    return '';
  }

  const format = (text, code) => normalize(text).replace(marker, code);

  // Приблизительное число тарифицируемых частей. В GSM-7 знаки из
  // дополнительной таблицы занимают две позиции, в Unicode считаем UTF-16.
  const basic = '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';
  const extended = '^{}\\[~]|€';
  function parts(text) {
    const chars = Array.from(text);
    const gsm = chars.every(c => basic.includes(c) || extended.includes(c));
    const units = chars.map(c => gsm ? (extended.includes(c) ? 2 : 1) : c.length);
    if (units.reduce((a,b) => a + b, 0) <= (gsm ? 160 : 70)) return 1;
    let count = 1, used = 0;
    for (const n of units) {
      if (used + n > (gsm ? 153 : 67)) { count++; used = 0; }
      used += n;
    }
    return count;
  }
  return { marker, max, normalize, error, format, parts };
})();
if (typeof module !== 'undefined') module.exports = SmsText;
