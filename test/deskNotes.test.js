const test = require('node:test');
const assert = require('node:assert/strict');
const {templates, merge, print} = require('../public/deskNotes');
const {composeAddress, detailsText} = require('../src/checkout');
const {paymentNote, onReceipt} = require('../src/paymentMethods');

const data = {
  name:'Заказчик', phone:'+79000000011', other:true, recipient:'Получатель', recipientPhone:'+79000000012',
  city:'Тверь', street:'Первая, 7', flat:'2', entrance:'1', floor:'3', intercom:'2К', date:'2026-12-24',
  slot:'10–12', dynamic:true, warehouse:'Москва', route:'Север', payment:paymentNote('qr_cash'), onReceipt:onReceipt('qr_cash'), points:50, amount:1000.5
};

test('Готовые комментарии повторяют формат УТ с разными заказчиком и получателем', () => {
  const {order,delivery} = templates(data);
  const address = composeAddress(data);
  const details = {method:'courier', for_other:true, name:data.recipient, phone:data.recipientPhone, buyer:data, address,
    delivery:data, date:data.date, slot:data.slot, payment:'qr_cash'};
  assert.equal(print(order),detailsText({details},{forOnec:true})+'\nСписано баллов: 50\nЗаказ сайта № {номер}');
  assert.equal(print(delivery),['Курьером · '+address, 'Когда: ЧТ, 24 дек, 10–12', 'Получатель, +79000000012',
    'Оплата: QR или наличные при получении'].join('\n'));
  const online = print(templates({...data, onReceipt:onReceipt('online'), payment:paymentNote('online')}).delivery);
  assert.match(online,/Оплата: По ссылке\nПеред выдачей проверьте оплату/);
  assert.doesNotMatch(online,/К получению|Сумма заказа|₽/);
  assert.match(print(templates({...data,review:true}).delivery),/Деньги при доставке не принимайте/);
});

test('Исправленные строки, удаления, пустые поля и отдельные инструкции сохраняются при пересчёте', () => {
  const a = templates(data);
  const b = templates({...data, amount:705, street:'Новая, 65', date:'2026-12-25'});
  const manual = new Set();
  const custom = print(a.delivery).replace(a.delivery.recipient,'Встречает Иван').replace(a.delivery.place+'\n','')+'\nПозвонить заранее';
  const moved = merge(a.delivery,b.delivery,custom,manual);
  assert.equal(moved,'Когда: ПТ, 25 дек, 10–12\nВстречает Иван\nОплата: QR или наличные при получении\nПозвонить заранее');
  assert.equal(merge(b.delivery,a.delivery,moved,manual),custom);
  assert.equal(merge(a.order,b.order,'',new Set()),'');
  assert.equal(merge(a.delivery,b.delivery,'Свой текст',new Set()),'Свой текст');
});

test('Пересчёт заказа не добавляет сумму и не заменяет текст менеджера в инструкции курьеру', () => {
  const before = templates(data).delivery;
  const after = templates({...data,amount:500,points:100}).delivery;
  assert.deepEqual(before,after);
  const manual = print(before)+'\nК получению: 100 ₽';
  assert.equal(merge(before,after,manual,new Set()),manual);
});

test('Строки о доставке и баллах появляются по мере ввода, удалённая дата и номер не возвращаются', () => {
  const start = templates({...data, date:'', route:'', street:'', city:'', points:0}).order;
  const courier = templates(data).order;
  const pickup = templates({...data,pickup:true,place:'Склад',hours:'9–19'}).order;
  const manual = new Set();
  const custom = print(start).replace(start.date+'\n','').replace(start.number,'Моя заметка');
  const filled = merge(start,courier,custom,manual);
  assert.doesNotMatch(filled,/Москва|Север/);
  assert.match(filled,/Списано баллов: 50/);
  const atPoint = merge(courier,pickup,filled,manual);
  assert.match(atPoint,/Самовывоз · Склад · 9–19/);
  assert.doesNotMatch(atPoint,/Север|Курьером/);
  const back = merge(pickup,courier,atPoint,manual);
  assert.doesNotMatch(back,/Когда:|Заказ сайта/);
  assert.match(back,/Моя заметка/);
  assert.match(back,/Курьером · Тверь/);
});

test('Смена маршрута не добавляет строку в комментарий и не убирает текст менеджера', () => {
  const before = templates(data);
  const next = templates({...data, route:'Юг', warehouse:'Краснодар'});
  assert.deepEqual(next,before);
  assert.doesNotMatch(print(before.order),/Москва|Север/);
  const written = print(before.order)+'\nМосква · Север';
  assert.equal(merge(before.order,next.order,written,new Set()),written);
});
