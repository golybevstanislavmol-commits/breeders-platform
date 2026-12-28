# PAY · Постоянная ссылка и оплата

[Начало](../README.md) · [План](../plans/2026-12-28-ll-pay.md) · [Все требования](requirements.csv) · [Как читать](README.md)

Ссылка, попытка в банке и баланс подтверждённых денег. Возврат с формы сам по себе не доказывает оплату.

Сценариев с этим основным модулем — 11. Код и тесты привязаны к `b550e71`. Учитывайте обе части приёмки и результат каждой связанной задачи.

### LL38-09-05

**Оплата по ссылке** · §09.05 · Основной путь · P0 · M05

**Расхождение** · Сверка расходника и защита состава есть. Кабинет ведёт на общую страницу, дополнительный переход в банк остаётся.

- Код · [`src/onec/orderShipment.js:112`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/onec/orderShipment.js#L112), [`src/payments/managedLinks.js:39`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/payments/managedLinks.js#L39)
- Проверки · Смежный · [`test/managedOrderLinks.test.js:380`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managedOrderLinks.test.js#L380), [`test/managedOrderLinks.test.js:424`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managedOrderLinks.test.js#L424)
- Опыт участника · До готовности платежа ждём. Из кабинета кнопка «Оплатить» ведёт сразу в Сбер. В сообщениях ссылка /p/101, где состав закрыт последними четырьмя цифрами телефона покупателя.
- Приёмка · После подтверждения менеджером нужны успешный обмен, сверка суммы и проведённые расходные ордера на весь заказ. Семь дней считаем с выставления платежа. СМС покупателю со ссылкой отправляет менеджер вручную.
- AC-09-05 · Добавить проверку CJM · [PAY-01](../plans/2026-12-28-ll-pay.md#pay-01) · [PAY-02](../plans/2026-12-28-ll-pay.md#pay-02)

### LL38-09-06

**Банк принял платёж или клиент не вернулся на сайт** · §09.06 · Основной путь · P0 · M05

**Есть** · Фоновая проверка, возврат по номеру и отдельное ожидание 1С уже есть. Реальный ответ банка требует отдельной приёмки.

- Код · [`src/payments/managedLinks.js:379`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/payments/managedLinks.js#L379), [`src/utPaymentView.js:55`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/utPaymentView.js#L55), [`src/payments/orderLinkView.js:347`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/payments/orderLinkView.js#L347)
- Проверки · Прямой · [`test/managedOrderLinks.test.js:677`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managedOrderLinks.test.js#L677), [`test/permanentPaymentView.test.js:77`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/permanentPaymentView.test.js#L77), [`test/utPaymentView.test.js:55`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/utPaymentView.test.js#L55)
- Опыт участника · Статус обновляем автоматически. После оплаты возвращаем на /p/номер. Пока ответ неизвестен, просим не платить повторно. После подтверждения всей суммы банком показываем «Оплачено».
- Приёмка · У сотрудника — «Сбер · Оплачено» и «Ждём отражения в 1С». Не требовать второй оплаты. Даже если покупатель закрыл страницу, сайт проверяет результат в фоне. Баллы ещё не начислены.
- AC-09-06 · Зафиксировать поведение · [PAY-03](../plans/2026-12-28-ll-pay.md#pay-03)

### LL38-09-07

**Сумма изменилась, ссылка истекла или платёж отклонён** · §09.07 · Основной путь · P0 · M05

**Частично** · Суммы и переплата пересчитаны. Продление есть у сотрудника, клиентский лимит отсутствует.

- Код · [`src/payments/orderBalance.js:102`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/payments/orderBalance.js#L102), [`src/payments/managedLinks.js:42`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/payments/managedLinks.js#L42)
- Проверки · Смежный · [`test/managedOrderLinks.test.js:961`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managedOrderLinks.test.js#L961), [`test/managedOrderLinks.test.js:1166`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managedOrderLinks.test.js#L1166)
- Опыт участника · Доплата — показываем новый итог, уже внесённую сумму и остаток. Переплата — сумму разницы и как связаться с менеджером. Повторную оплату всей суммы исключаем.
- Приёмка · «Продлить оплату» доступно один раз после сверки. Дальше помогает менеджер. При отказе банка исключаем списание. Спорный платёж проверяет менеджер.
- AC-09-07 · Добавить проверку CJM · [PAY-04](../plans/2026-12-28-ll-pay.md#pay-04)

### LL38-09-15

**Кнопка «Оплатить» в личном кабинете** · §09.15 · Основной путь · P0 · M05

**Расхождение** · Из кабинета открывается publicLink. Повторная проверка есть при переходе со страницы оплаты.

- Код · [`src/payments/managedLinks.js:39`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/payments/managedLinks.js#L39), [`src/payments/orderLinkView.js:87`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/payments/orderLinkView.js#L87)
- Проверки · Смежный · [`test/managedOrderLinks.test.js:380`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managedOrderLinks.test.js#L380), [`test/permanentPaymentView.test.js:138`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/permanentPaymentView.test.js#L138)
- Опыт участника · Из кабинета покупатель сразу переходит в Сбер. После оплаты возвращается на /p/101. В сообщениях и напоминаниях остаётся постоянная ссылка /p/101. Статус обновляется автоматически.
- Приёмка · Перед переходом сверяем сумму к оплате и активный платёж. Если сумма изменилась, обновляем расчёт. При неясном ответе банка повторную оплату не предлагаем.
- AC-09-15 · Добавить проверку CJM · [PAY-02](../plans/2026-12-28-ll-pay.md#pay-02)

### LL38-09-17

**Продление оплаты активного заказа** · §09.17 · Основной путь · P0 · M05

**Частично** · Правила доступности проверяются для сотрудника. Право самого покупателя не выдаётся.

- Код · [`src/payments/orderBalance.js:102`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/payments/orderBalance.js#L102), [`src/payments/managedLinks.js:42`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/payments/managedLinks.js#L42)
- Проверки · Смежный · [`test/managedOrderLinks.test.js:961`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managedOrderLinks.test.js#L961)
- Опыт участника · Покупатель может один раз нажать «Продлить оплату» и увидеть новый срок. Ссылка /p/101 остаётся прежней. Для следующего продления нужно связаться с менеджером.
- Приёмка · Сверяем заказ, остаток и ордера. Продлеваем без менеджера, если банк подтвердил, что срок истёк без списания. При отмене, закрытии, полной оплате или спорном ответе продления нет.
- AC-09-17 · Добавить проверку CJM · [PAY-05](../plans/2026-12-28-ll-pay.md#pay-05)

### LL38-09-21

**Одно самостоятельное продление** · §09.21 · Основной путь · P0 · M05

**Не найдено** · Отказ повтору с тем же кодом не ограничивает число успешных продлений на заказ для клиента.

- Код · [`src/payments/orderBalance.js:102`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/payments/orderBalance.js#L102), [`src/payments/managedLinks.js:42`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/payments/managedLinks.js#L42)
- Проверки · Смежный · [`test/managedOrderLinks.test.js:961`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managedOrderLinks.test.js#L961)
- Опыт участника · Когда срок оплаты истёк, покупатель один раз продлевает его по той же ссылке. Если и новый срок прошёл, видит «Обсудить продление с менеджером» и может позвонить или написать.
- Приёмка · Перед продлением проверяем заказ, остаток и прошлый платёж. Учитываем только успешное продление. Повторное нажатие, обновление страницы или вход с другого устройства не дают ещё одного продления.
- AC-09-21 · Добавить проверку CJM · [PAY-05](../plans/2026-12-28-ll-pay.md#pay-05)

### LL38-51-01

**Срок истёк в момент платежа** · §51.01 · Рабочий вариант · P0 · M05

**Частично** · Позднее зачисление старой попытки обрабатывается. Клиентского продления по правилам раздела 09 нет.

- Код · [`src/payments/managedLinks.js:289`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/payments/managedLinks.js#L289), [`src/payments/orderBalance.js:102`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/payments/orderBalance.js#L102)
- Проверки · Смежный · [`test/managedOrderLinks.test.js:999`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managedOrderLinks.test.js#L999)
- Опыт участника · На странице «Проверяем оплату». Покупатель может закрыть её и вернуться по той же ссылке. Повторная оплата пока недоступна.
- Приёмка · Сверяем последнюю операцию в Сбере. Успех учитываем даже после истечения срока. Если списания нет, проверяем право на продление по разделу 9.
- AC-51-01 · Добавить проверку CJM · [PAY-05](../plans/2026-12-28-ll-pay.md#pay-05)

### LL38-51-02

**Открыта старая сумма** · §51.02 · Рабочий вариант · P0 · M05

**Есть** · Старая операция сверяется, новая получает суффикс и только разницу. Проверено на имитации.

- Код · [`src/payments/managedLinks.js:73`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/payments/managedLinks.js#L73), [`src/payments/managedLinks.js:100`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/payments/managedLinks.js#L100), [`src/payments/orderBalance.js:91`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/payments/orderBalance.js#L91)
- Проверки · Прямой · [`test/managedOrderLinks.test.js:1048`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managedOrderLinks.test.js#L1048), [`test/managedOrderLinks.test.js:1100`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managedOrderLinks.test.js#L1100)
- Опыт участника · Итог изменился с 9 100 до 9 550 ₽. Если 9 100 ₽ уже внесены, на той же странице появляется «Доплатить 450 ₽».
- Приёмка · Сначала сверяем предыдущую операцию, актуальную сумму и ордера. Для нового платежа используем следующий номер в Сбере, например 00УТ-019598/1.
- AC-51-02 · Зафиксировать поведение · [PAY-04](../plans/2026-12-28-ll-pay.md#pay-04) · [PAY-01](../plans/2026-12-28-ll-pay.md#pay-01)

### LL38-51-04

**Два списания на одну сумму** · §51.04 · Рабочий вариант · P0 · M05

**Частично** · Есть агрегация по попыткам и переплата, нет заявки на проверку двух одинаковых по сумме списаний.

- Код · [`src/payments/orderBalance.js:71`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/payments/orderBalance.js#L71), [`src/payments/managedLinks.js:289`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/payments/managedLinks.js#L289)
- Проверки · Смежный · [`test/managedOrderLinks.test.js:999`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managedOrderLinks.test.js#L999), [`test/managedOrderLinks.test.js:1166`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managedOrderLinks.test.js#L1166)
- Опыт участника · При двух подтверждённых оплатах по 4 550 ₽ за заказ на 4 550 ₽ покупатель видит переплату 4 550 ₽ и контакт менеджера.
- Приёмка · Сверяем номера операций. Повторное сообщение об одном списании учитываем один раз. Второй реальный платёж относим к переплате и согласуем возврат.
- AC-51-04 · Добавить проверку CJM · [PAY-06](../plans/2026-12-28-ll-pay.md#pay-06)

### LL38-51-05

**Платёж пришёл после отмены** · §51.05 · Рабочий вариант · P0 · M05

**Частично** · Закрытый заказ недоступен для оплаты. Задача при позднем поступлении не создаётся.

- Код · [`src/payments/orderBalance.js:106`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/payments/orderBalance.js#L106), [`src/payments/managedLinks.js:379`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/payments/managedLinks.js#L379)
- Проверки · Смежный · [`test/managedOrderLinks.test.js:355`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managedOrderLinks.test.js#L355)
- Опыт участника · Заказ остаётся отменённым. Покупатель видит поступившую сумму. Менеджер объясняет, как будут возвращены деньги.
- Приёмка · По подтверждённому поступлению создаём одну задачу на возврат. Отправку, сборку и напоминания не возобновляем. Возврат показываем после подтверждения.
- AC-51-05 · Добавить проверку CJM · [PAY-06](../plans/2026-12-28-ll-pay.md#pay-06)

### LL38-61-04

**Повторная сверка и оповещения** · §61.04 · Рабочий вариант · P0 · M12 / M15

**Частично** · Короткий опрос без изменений не дублирует служебные оповещения. Неясная оплата блокирует переход. Третий сбой отгрузки даёт одно предупреждение до успешной сверки. Рассылки покупателю нет.

- Код · [`src/payments/orderBalance.js:118`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/payments/orderBalance.js#L118), [`src/onec/orderShipment.js:149`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/onec/orderShipment.js#L149), [`src/adminOrderAlerts.js:58`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/adminOrderAlerts.js#L58)
- Проверки · Прямой · [`test/managedOrderLinks.test.js:609`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managedOrderLinks.test.js#L609), [`test/incomingOrders.test.js:363`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/incomingOrders.test.js#L363), [`test/managedOrderLinks.test.js:659`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managedOrderLinks.test.js#L659)
- Опыт участника · Покупателю не приходят повторные уведомления из-за краткого сбоя сверки. При неизвестном результате платежа повторное списание недоступно.
- Приёмка · При неизменных данных сохраняем подтверждённый статус. После трёх сбоев сверки отгрузки подряд сообщаем администратору один раз. Успех сбрасывает счётчик.
- AC-61-04 · Добавить проверку CJM · [PAY-03](../plans/2026-12-28-ll-pay.md#pay-03)
