# LED · Баллы и вознаграждения

[Начало](../README.md) · [План](../plans/2026-12-28-ll-led.md) · [Все требования](requirements.csv) · [Как читать](README.md)

Неизменяемые проводки затрат, дохода и коррекций двух участников после сверки фактов.

Сценариев с этим основным модулем — 25. Код и тесты привязаны к `b550e71`. Учитывайте обе части приёмки и результат каждой связанной задачи.

### LL38-09-03

**Оплата и баллы для двух групп** · §09.03 · Основной путь · P0 · M05

**Расхождение** · Правила зависят от delivered и общей шкалы, условия двух групп и оплаченный предел не связаны с отгрузкой.

- Код · [`src/points.js:41`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L41), [`src/points.js:127`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L127)
- Проверки · Смежный · [`test/orderLifecycle.test.js:24`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderLifecycle.test.js#L24)
- Опыт участника · При оформлении доступны способы оплаты своей группы. Выбранные баллы списываются при создании заказа. Новое начисление — после полной отгрузки и оплаты в 1С.
- Приёмка · Проверить условия группы клиента. При заказе через менеджера действуют те же правила. Переплата не увеличивает начисление. Вознаграждение заводчику за покупки семьи рассчитывается отдельно.
- AC-09-03 · Добавить проверку CJM · [LED-01](../plans/2026-12-28-ll-led.md#led-01)

### LL38-13-04

**Один мешок из десяти** · §13.04 · Основной путь · P0 · M05 / M07

**Не найдено** · При отмене возвращается полное списание, расчёта доли одной упаковки нет.

- Код · [`src/points.js:31`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L31), [`src/orderFlow.js:104`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/orderFlow.js#L104)
- Проверки · Смежный · [`test/orderLifecycle.test.js:84`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderLifecycle.test.js#L84)
- Опыт участника · В примере 10 одинаковых мешков по 1 854 ₽ после скидки. Списали 450 баллов, оплатили 18 090 ₽. Возврат за один мешок — 1 809 ₽ и 45 баллов. Осталось оплачено 16 281 ₽.
- Приёмка · Деньги показываем по подтверждённой операции. После сверки позиций восстанавливаем долю списанных баллов. При разных товарах берём распределение по исходному заказу.
- AC-13-04 · Добавить проверку CJM · [LED-03](../plans/2026-12-28-ll-led.md#led-03)

### LL38-13-05

**Баллы, заработанные за покупку** · §13.05 · Основной путь · P0 · M05 / M07

**Не найдено** · Начальная формула есть. Нет расчёта корректировки на остаток заказа с исторической ставкой.

- Код · [`src/points.js:6`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L6), [`src/points.js:41`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L41)
- Проверки · Смежный · [`test/orderLifecycle.test.js:7`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderLifecycle.test.js#L7)
- Опыт участника · Возврат списанных баллов и уменьшение начисленных показываем отдельно. Например, при ставке 3 % было 542 балла, за оставшиеся товары полагается 488. Корректировка −54 балла.
- Приёмка · Пересчитать начисление за оставшиеся товары по условиям исходной покупки. Округлить один раз за заказ, вычесть разницу. Повторная сверка не создаёт ещё одной операции.
- AC-13-05 · Добавить проверку CJM · [LED-04](../plans/2026-12-28-ll-led.md#led-04)

### LL38-13-06

**Покупку владельца вернули частично или полностью** · §13.06 · Основной путь · P0 · M05 / M07

**Не найдено** · Нет повторного поиска первой квалифицирующей покупки семьи после полного возврата.

- Код · [`src/points.js:41`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L41)
- Проверки · Смежный · [`test/orderLifecycle.test.js:24`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderLifecycle.test.js#L24)
- Опыт участника · Заводчику пересчитываем процент от оставшихся товаров. При частичном возврате первой покупки разовый бонус остаётся. При полном возврате первой покупки снимаем его.
- Приёмка · Разовый бонус положен за следующую подходящую покупку с полной оплатой и отгрузкой в 1С. Проверить и уже состоявшиеся покупки. Двойное начисление исключить.
- AC-13-06 · Добавить проверку CJM · [LED-05](../plans/2026-12-28-ll-led.md#led-05)

### LL38-13-07

**Покупатель или заводчик уже потратил баллы** · §13.07 · Основной путь · P0 · M05 / M07

**Частично** · Сумма записей допускает минус. Не реализовано отдельное сторно двух участников при возврате.

- Код · [`src/points.js:24`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L24), [`src/points.js:31`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L31)
- Проверки · Нет · —
- Опыт участника · Отрицательный баланс виден до следующих начислений. Например, у покупателя было 0. Прибавили 45 ранее списанных баллов и вычли 54 за возвращённый товар. Баланс стал −9.
- Приёмка · Считаем баланс каждого участника отдельно. Новые начисления уменьшают минус. В этом примере при начислении 20 баллов станет доступно 11. Из-за минуса доплату по заказу не выставляем.
- AC-13-07 · Добавить проверку CJM · [LED-04](../plans/2026-12-28-ll-led.md#led-04)

### LL38-15-02

**Первая покупка семьи** · §15.02 · Основной путь · P0 · M09 / M11

**Расхождение** · Разовый бонус привязан к первому delivered. Его обработчик вызывают только тесты, момент полной оплаты и отгрузки в 1С не отслеживается для начислений.

- Код · [`src/points.js:41`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L41), [`src/points.js:70`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L70), [`src/orderFlow.js:15`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/orderFlow.js#L15)
- Проверки · Смежный · [`test/orderLifecycle.test.js:143`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderLifecycle.test.js#L143), [`test/paymentSync.test.js:57`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/paymentSync.test.js#L57)
- Опыт участника · Первым учитываем заказ, по которому раньше других 1С подтвердила полную отгрузку и полную оплату. В этот день заводчику начисляем разовый бонус, если он включён.
- Приёмка · При предоплате ждём полной отгрузки. Если склад отгрузил первым, ждём полной оплаты в 1С. Повторная сверка того же заказа не даёт баллов второй раз.
- AC-15-02 · Добавить проверку CJM · [LED-02](../plans/2026-12-28-ll-led.md#led-02)

### LL38-15-03

**С какого заказа начислять процент** · §15.03 · Основной путь · P0 · M09 / M11

**Расхождение** · Жёстко заданы 1% с первого заказа и три месяца от регистрации включительно. Выбора второй покупки или бессрочного срока нет.

- Код · [`src/points.js:18`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L18), [`src/points.js:59`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L59)
- Проверки · Смежный · [`test/orderLifecycle.test.js:143`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderLifecycle.test.js#L143)
- Опыт участника · Можно выбрать «С первого заказа» или «Со второго заказа». При первом варианте разовые баллы и процент за первую покупку складываются.
- Приёмка · Ставка задаётся отдельно. Срок можно указать в месяцах или выбрать «Бессрочно». Отсчёт начинается с первого учтённого заказа, даже если процент идёт со второго. Проверяем даты по каждому заказу отдельно.
- AC-15-03 · Добавить проверку CJM · [LED-02](../plans/2026-12-28-ll-led.md#led-02)

### LL38-15-04

**Заказ через менеджера** · §15.04 · Основной путь · P0 · M09 / M11

**Частично** · Заказ менеджера содержит ID покупателя, формула может найти пригласившего. В тесте начисление вызывается вручную. Очереди уточнения и зачёта по сверке нет.

- Код · [`src/deskData.js:742`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskData.js#L742), [`src/points.js:58`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L58)
- Проверки · Смежный · [`test/desk.test.js:179`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/desk.test.js#L179), [`test/orderLifecycle.test.js:143`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderLifecycle.test.js#L143)
- Опыт участника · Заводчику засчитываются все покупки владельца, включая те, которые оформил менеджер. Менять привычный способ заказа семье не требуется.
- Приёмка · Проверяем, что покупатель связан с приглашением. Если известен только телефон получателя, откладываем начисление до уточнения. Сохраняем одну запись о покупке при сверке с 1С.
- AC-15-04 · Добавить проверку CJM · [LED-02](../plans/2026-12-28-ll-led.md#led-02)

### LL38-15-05

**Скидки, баллы и возвраты** · §15.05 · Основной путь · P0 · M09 / M11

**Частично** · Формула вычитает списанные баллы из суммы товаров и округляет один раз. Нет пересчёта процента и переноса первого бонуса при возврате.

- Код · [`src/points.js:65`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L65), [`src/payments/model.js:118`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/payments/model.js#L118)
- Проверки · Смежный · [`test/orderLifecycle.test.js:143`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderLifecycle.test.js#L143), [`test/payment-model.test.js:147`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/payment-model.test.js#L147)
- Опыт участника · Считаем процент от стоимости товаров после скидок и списания баллов, без доставки. Округляем вниз один раз за заказ.
- Приёмка · При возврате пересчитываем процент за оставшиеся товары. Если первую покупку вернули целиком, снимаем разовый бонус и переносим право на него на следующую подходящую покупку.
- AC-15-05 · Добавить проверку CJM · [LED-02](../plans/2026-12-28-ll-led.md#led-02)

### LL38-15-06

**Пример расчёта** · §15.06 · Основной путь · P0 · M09 / M11

**Расхождение** · В пределах текущего окна формула за 6 000 ₽ сразу даёт 500 + 60, за 4 000 ₽ ещё 40. Настройки для итогов 540 и 590 нет.

- Код · [`src/points.js:18`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L18), [`src/points.js:63`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L63), [`src/points.js:73`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L73)
- Проверки · Смежный · [`test/orderLifecycle.test.js:143`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderLifecycle.test.js#L143)
- Опыт участника · Пример с бонусом 500 баллов и ставкой 1% со второго заказа на 12 месяцев. Семья оплатила 6 000 ₽ 8 марта, склад отгрузил 10 марта. Второй заказ на 4 000 ₽ отгрузили 8 апреля, оплатили 10 апреля.
- Приёмка · 10 марта начисляем 500 баллов. 10 апреля добавляем 40 баллов. Заказ на 5 000 ₽ ровно через год после первого уже за пределами срока. Итого 540 баллов, при бессрочном начислении — 590.
- AC-15-06 · Добавить проверку CJM · [LED-02](../plans/2026-12-28-ll-led.md#led-02)

### LL38-15-07

**Когда засчитывать покупку** · §15.07 · Основной путь · P0 · M09 / M11

**Расхождение** · В рабочем коде нет вызова onOrderDelivered. Тест сам ставит delivered и вызывает начисление. Сверка оплаты и отгрузки его не запускает.

- Код · [`src/orderFlow.js:15`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/orderFlow.js#L15), [`src/points.js:41`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L41), [`src/points.js:64`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L64)
- Проверки · Смежный · [`test/orderLifecycle.test.js:45`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderLifecycle.test.js#L45), [`test/paymentSync.test.js:57`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/paymentSync.test.js#L57)
- Опыт участника · Заводчикам и владельцам начисляем баллы за свои покупки только после полной отгрузки и полной оплаты в 1С. Переплата не повышает базу начисления. Отдельную отметку о вручении не ждём.
- Приёмка · Вознаграждение заводчику за покупку семьи считаем отдельно по условиям программы. Если отгрузка или оплата частичные, оба начисления ждут. Повторная сверка не дублирует баллы.
- AC-15-07 · Добавить проверку CJM · [LED-01](../plans/2026-12-28-ll-led.md#led-01)

### LL38-18-06

**Какие покупки засчитать** · §18.06 · Основной путь · P0 · M08

**Расхождение** · Список включает заказы по ID клиента независимо от канала. Уровень считает delivered без вычета возвратов, связки с оплатой и отгрузкой нет.

- Код · [`src/routes/checkout.js:36`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/checkout.js#L36), [`src/points.js:114`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L114), [`src/points.js:41`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L41)
- Проверки · Смежный · [`test/desk.test.js:179`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/desk.test.js#L179), [`test/paymentSync.test.js:57`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/paymentSync.test.js#L57)
- Опыт участника · Владелец видит покупки на сайте и через менеджера. В уровне учитываем полностью оплаченные и отгруженные заказы с вычетом возвратов.
- Приёмка · Для начисления баллов обеим группам ждём полной оплаты и отгрузки в 1С. Переплата баллов не добавляет. После возврата возможен отрицательный баланс.
- AC-18-06 · Добавить проверку CJM · [LED-01](../plans/2026-12-28-ll-led.md#led-01)

### LL38-19-05

**Что входит в расчёт** · §19.05 · Основной путь · P0 · M09

**Расхождение** · Списание фиксируется в заказе, формула начисления вычитает баллы. Оборот суммирует total до их вычета, условия оплаты и отгрузки не проверяются.

- Код · [`src/services/placeOrder.js:56`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/placeOrder.js#L56), [`src/deskData.js:751`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskData.js#L751), [`src/points.js:115`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L115)
- Проверки · Смежный · [`test/desk.test.js:179`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/desk.test.js#L179), [`test/orderLifecycle.test.js:143`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderLifecycle.test.js#L143)
- Опыт участника · Покупки на сайте и через менеджера учитываем одинаково. Берём деньги за товары после скидок и баллов. Доставка и переплата в оборот не входят.
- Приёмка · Баллы списываем при создании заказа. Начисление и оборот подтверждаем по полной оплате и отгрузке в 1С. Округляем начисление вниз один раз за заказ.
- AC-19-05 · Добавить проверку CJM · [LED-01](../plans/2026-12-28-ll-led.md#led-01)

### LL38-19-06

**Отмена и возврат** · §19.06 · Основной путь · P0 · M09

**Частично** · При отмене списание возвращается. Доля по возвращённым позициям и уменьшение ранее заработанных баллов не рассчитываются.

- Код · [`src/orderFlow.js:104`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/orderFlow.js#L104), [`src/onec/queue.js:205`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/onec/queue.js#L205), [`src/payments/model.js:118`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/payments/model.js#L118)
- Проверки · Смежный · [`test/orderLifecycle.test.js:84`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderLifecycle.test.js#L84), [`test/payment-model.test.js:147`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/payment-model.test.js#L147)
- Опыт участника · При отмене возвращаем списанные баллы. При частичном возврате отдельно показываем, сколько баллов восстановили и насколько уменьшилось начисление.
- Приёмка · Используем долю баллов, пришедшуюся на возвращённые товары. Если заработанные баллы уже потрачены, возможен отрицательный баланс. Новые начисления покрывают его.
- AC-19-06 · Добавить проверку CJM · [LED-03](../plans/2026-12-28-ll-led.md#led-03)

### LL38-22-01

**Коллега или семья** · §22.01 · Основной путь · P0 · M10 / M11

**Частично** · Коллеге доступна постоянная ссылка с QR-кодом, регистрация проходит без решения менеджера. Кнопки и одноразовой ссылки для семьи нет.

- Код · [`src/views.js:615`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/views.js#L615), [`src/routes/club.js:52`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/club.js#L52), [`src/routes/auth.js:76`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/auth.js#L76)
- Проверки · Смежный · [`test/club.test.js:73`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/club.test.js#L73)
- Опыт участника · Две отдельные кнопки. Коллеге передаём ссылку или QR-код для вступления в программу заводчиков. Семье — одноразовую ссылку с рекомендацией привычного корма.
- Приёмка · Для нового коллеги требуется решение менеджера. По приглашению семьи достаточно СМС. Заводчик может выдать приглашение из карточки помёта или без неё.
- AC-22-01 · Добавить проверку CJM · [LED-02](../plans/2026-12-28-ll-led.md#led-02)

### LL38-22-02

**Новый коллега получил одобрение** · §22.02 · Основной путь · P0 · M10 / M11

**Расхождение** · Приглашённому начисляют фиксированные 500 при регистрации без одобрения и проверки архива. Пригласившему за регистрацию баллы не начисляют.

- Код · [`src/routes/auth.js:76`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/auth.js#L76), [`src/points.js:17`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L17), [`src/points.js:71`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L71)
- Проверки · Смежный · [`test/authSecurity.test.js:156`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/authSecurity.test.js#L156), [`test/club.test.js:73`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/club.test.js#L73)
- Опыт участника · После одобрения коллега получает приветственные баллы. В примере 500 баллов. Их количество настраивается.
- Приёмка · Одобрение само по себе не даёт бонуса пригласившему. Прежнему покупателю из архива не дублируем приветственные баллы за новую регистрацию.
- AC-22-02 · Добавить проверку CJM · [LED-02](../plans/2026-12-28-ll-led.md#led-02)

### LL38-22-03

**Когда приглашение засчитывается** · §22.03 · Основной путь · P0 · M10 / M11

**Частично** · Статус и число активных приглашённых определяются по наличию delivered. Повторные заказы не множат счётчик, семьи и коллеги не разделены.

- Код · [`src/routes/club.js:57`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/club.js#L57), [`src/points.js:117`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L117)
- Проверки · Смежный · [`test/club.test.js:73`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/club.test.js#L73)
- Опыт участника · Отдельно видны зарегистрированные и совершившие покупку. Для условий уровня считаем коллег и семьи раздельно.
- Приёмка · Активность засчитываем после полной оплаты и отгрузки в 1С. Подходят заказы на сайте и через менеджера. Заказы одного приглашённого не превращаются в несколько приглашений.
- AC-22-03 · Добавить проверку CJM · [LED-02](../plans/2026-12-28-ll-led.md#led-02)

### LL38-22-04

**Правила на каждом уровне** · §22.04 · Основной путь · P0 · M10 / M11

**Расхождение** · Для всех одна схема с разовыми 500 и 1% с первого заказа за три месяца от регистрации. Настроек вида приглашения и уровня нет.

- Код · [`src/points.js:16`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L16), [`src/points.js:59`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L59), [`src/routes/admin/loyalty.js:21`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/admin/loyalty.js#L21)
- Проверки · Смежный · [`test/orderLifecycle.test.js:143`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderLifecycle.test.js#L143)
- Опыт участника · Для семей и коллег можно настроить разовый бонус, процент с покупок или оба. Отдельно выбираем начало начисления процента и срок.
- Приёмка · Разовый бонус — за первую зачтённую покупку. Процент можно считать с первой или второй, бессрочно либо заданное число месяцев от первой зачтённой покупки. Для коллег это отдельная настройка.
- AC-22-04 · Добавить проверку CJM · [LED-02](../plans/2026-12-28-ll-led.md#led-02)

### LL38-22-05

**Уровень между покупками изменился** · §22.05 · Основной путь · P0 · M10 / M11

**Расхождение** · Ставка пригласившего не зависит от уровня. В пределах срока за 4 000 ₽ формула даёт 40 вместо 50, условия уровня на дату покупки не фиксируются.

- Код · [`src/points.js:63`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L63), [`src/points.js:67`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L67)
- Проверки · Смежный · [`test/orderLifecycle.test.js:143`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderLifecycle.test.js#L143)
- Опыт участника · Первая покупка семьи состоялась на «Старте». За неё заводчик получил 500 баллов. Ко второй он вышел на «Серебро». С 4 000 ₽ при ставке 1,25% ему начислили ещё 50 баллов.
- Приёмка · У каждой покупки сохраняем уровень и условия на дату, когда подтверждены и оплата, и отгрузка. В примере всего 550 баллов. Повышение или снижение не меняет старые начисления.
- AC-22-05 · Добавить проверку CJM · [LED-02](../plans/2026-12-28-ll-led.md#led-02)

### LL38-22-06

**Покупку вернули** · §22.06 · Основной путь · P0 · M10 / M11

**Не найдено** · Расчёт для пригласившего предусмотрен только при начислении. Коррекции за возврат и переноса права на разовый бонус не найдено.

- Код · [`src/points.js:65`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L65), [`src/points.js:73`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L73), [`src/payments/model.js:118`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/payments/model.js#L118)
- Проверки · Смежный · [`test/payment-model.test.js:147`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/payment-model.test.js#L147)
- Опыт участника · При частичном возврате пересчитываем процент с оставшихся товаров по прежней ставке. При полном возврате первой покупки семьи разовый бонус переносится на следующую подходящую.
- Приёмка · Один раз учитываем подтверждённые возвраты и уже сделанные покупки. Для коллег применяем тот же порядок. Суммы, от которых зависит бонус, не включают доставку, скидки и баллы.
- AC-22-06 · Добавить проверку CJM · [LED-05](../plans/2026-12-28-ll-led.md#led-05)

### LL38-54-03

**Срок баллов истёк до возврата** · §54.03 · Рабочий вариант · P0 · M05 / M09

**Не найдено** · Нет партий со сроком, его восстановления и защиты от повторного продления.

- Код · [`src/points.js:31`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L31), [`src/orderFlow.js:104`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/orderFlow.js#L104)
- Проверки · Смежный · [`test/orderLifecycle.test.js:84`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderLifecycle.test.js#L84)
- Опыт участника · Бессрочные баллы вернутся без ограничения. Для срочных будет видна новая дата. В истории отдельные строки восстановления и корректировки.
- Приёмка · При отмене или подтверждённом возврате сохраняем оставшийся срок, но даём не менее 30 дней со дня восстановления. При повторной сверке срок не продлеваем.
- AC-54-03 · Добавить проверку CJM · [LED-03](../plans/2026-12-28-ll-led.md#led-03)

### LL38-54-04

**Сумму вернули в два приёма** · §54.04 · Рабочий вариант · P0 · M05 / M09

**Не найдено** · Нет привязки финансовых подтверждений к возвращённой упаковке и накопительной разницы.

- Код · [`src/points.js:31`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L31), [`src/payments/orderBalance.js:52`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/payments/orderBalance.js#L52)
- Проверки · Смежный · [`test/managedOrderLinks.test.js:1186`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managedOrderLinks.test.js#L1186)
- Опыт участника · За один мешок поступили две выплаты. В истории видны обе суммы, а долю баллов за один мешок клиент получает один раз.
- Приёмка · После сверки позиции и подтверждения возврата за неё записываем разницу с уже начисленным. Если известна лишь сумма, ждём разбивки по товарам.
- AC-54-04 · Добавить проверку CJM · [LED-04](../plans/2026-12-28-ll-led.md#led-04)

### LL38-54-05

**Полный возврат первой покупки** · §54.05 · Рабочий вариант · P0 · M05 / M09

**Не найдено** · Право на разовое начисление по следующей зачтённой покупке не переносится.

- Код · [`src/points.js:41`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L41)
- Проверки · Смежный · [`test/orderLifecycle.test.js:24`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderLifecycle.test.js#L24)
- Опыт участника · У семьи сохраняется членство. Заводчик видит корректировку своего бонуса без чужой суммы заказа. Отрицательный баланс покрывается будущими начислениями.
- Приёмка · Первым становится следующий подходящий заказ, в том числе уже совершённый. Заново рассчитываем начало периода и право на бонус. Для каждой покупки сохраняем её ставку.
- AC-54-05 · Добавить проверку CJM · [LED-05](../plans/2026-12-28-ll-led.md#led-05)

### LL38-56-04

**Два заказа одновременно** · §56.04 · Рабочий вариант · P0 · M09

**Частично** · Оформление блокирует параллельное списание и проверяет ключ повтора. В уровне нет текущей покупки и подтверждения оплаты с отгрузкой.

- Код · [`src/services/placeOrder.js:13`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/placeOrder.js#L13), [`src/services/placeOrder.js:44`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/placeOrder.js#L44), [`src/points.js:50`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L50)
- Проверки · Смежный · [`test/checkout.test.js:232`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L232), [`test/checkout.test.js:270`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L270)
- Опыт участника · Оба расчёта видны отдельно. Оформляя второй заказ, клиент видит доступный остаток баллов с учётом первой покупки.
- Приёмка · Списываем один раз при создании. При повышении берём зачтённые покупки и этот заказ. После полной оплаты и отгрузки в 1С подтверждаем уровень и начисление.
- AC-56-04 · Добавить проверку CJM · [LED-01](../plans/2026-12-28-ll-led.md#led-01)

### LL38-57-03

**Приглашения** · §57.03 · Рабочий вариант · P0 · M10

**Расхождение** · 500 коллеге положены при регистрации. Для пригласившего формула одна — 1% с первой покупки за три месяца от регистрации, независимо от уровня.

- Код · [`src/routes/auth.js:76`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/auth.js#L76), [`src/points.js:18`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L18), [`src/points.js:59`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L59)
- Проверки · Смежный · [`test/club.test.js:73`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/club.test.js#L73), [`test/orderLifecycle.test.js:143`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderLifecycle.test.js#L143)
- Опыт участника · Новому коллеге даём 500 баллов после одобрения. Заводчику — 500 за первую зачтённую покупку семьи или коллеги и процент со второй.
- Приёмка · В модели для семьи срок 12 месяцев, для коллеги три. Считаем от первой зачтённой покупки. На дату каждой покупки ставка по уровню заводчика — 1%, 1,25% или 1,5%.
- AC-57-03 · Добавить проверку CJM · [LED-02](../plans/2026-12-28-ll-led.md#led-02)
