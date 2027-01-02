const money = new Intl.NumberFormat('ru-RU', {maximumFractionDigits:2});
export const rub = (v: number | null | undefined) => v != null && Number.isFinite(Number(v)) ? money.format(v!/100)+' ₽' : '—';
const clock = new Intl.DateTimeFormat('ru-RU', {dateStyle:'short',timeStyle:'short',timeZone:'Europe/Moscow'});
export const time = (v: string | number | Date | null | undefined) => {
  if(!v&&v!==0)return '—';
  const at=new Date(v);
  return Number.isFinite(at.getTime())?clock.format(at):'—';
};
