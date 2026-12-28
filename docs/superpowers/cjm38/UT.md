# UT · Обмен заказами с 1С

[Начало](../README.md) · [План](../plans/2026-12-28-ll-ut.md) · [Все требования](requirements.csv) · [Как читать](README.md)

Единственный писатель заказов УТ и регистратор входящих фактов. Допуск к отправке отделён от наличия задания.

Сценариев с этим основным модулем — 14. Код и тесты привязаны к `b550e71`. Учитывайте обе части приёмки и результат каждой связанной задачи.

### LL38-08-07

**После подтверждения** · §08.07 · Основной путь · P0 · M01 / M12

**Расхождение** · В кабинете есть дата, интервал и итог. Номер 1С копируется в рабочей карточке. Автоматическая розница принимает ещё неподтверждённый заказ, извещения покупателю нет.

- Код · [`src/checkout.js:470`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L470), [`src/onec/queue.js:41`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/onec/queue.js#L41), [`src/deskView.js:433`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskView.js#L433)
- Проверки · Смежный · [`test/exchange.test.js:659`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/exchange.test.js#L659), [`test/deskQueueNumber.test.js:21`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deskQueueNumber.test.js#L21)
- Опыт участника · До приёма заказа в 1С видны номер сайта, дата, интервал и сумма. После приёма добавляем номер 1С и сообщаем о подтверждении. Для самовывоза ждём «Можно забирать».
- Приёмка · Сверить наличие и цену. Передать в 1С только подтверждённый заказ. При сбое исключить повторное создание и передать проверку администратору. Готовность к оплате и выдаче проверять отдельно.
- AC-08-07 · Добавить проверку CJM · [UT-01](../plans/2026-12-28-ll-ut.md#ut-01)

### LL38-09-04

**Оплата при получении** · §09.04 · Основной путь · P0 · M05

**Частично** · Оплата читается отдельно от отгрузки, клиенту в деталях показывают способ без остатка по QR.

- Код · [`src/onec/paymentRead.js:194`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/onec/paymentRead.js#L194), [`src/utPaymentView.js:31`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/utPaymentView.js#L31)
- Проверки · Смежный · [`test/paymentRead.test.js:177`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/paymentRead.test.js#L177), [`test/customerStages.test.js:13`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/customerStages.test.js#L13)
- Опыт участника · Покупатель видит «QR или наличные при получении» и согласованную сумму. При самовывозе ждёт сообщения о готовности. Если уже оплатил, повторять платёж не нужно.
- Приёмка · QR на счёте и оплата по ссылке — разные способы. При расчёте по QR или наличными ждать отражения поступления в 1С. Сам факт отгрузки оплату не подтверждает.
- AC-09-04 · Добавить проверку CJM · [UT-07](../plans/2026-12-28-ll-ut.md#ut-07)

### LL38-09-09

**Подтверждение после приёма заказа в 1С** · §09.09 · Основной путь · P0 · M05

**Расхождение** · Розница может попасть в автоматическую очередь в new. Нет адресованного покупателю события первого приёма.

- Код · [`src/onec/intake.js:60`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/onec/intake.js#L60), [`src/notify.js:23`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/notify.js#L23)
- Проверки · Смежный · [`test/exchange.test.js:636`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/exchange.test.js#L636)
- Опыт участника · Сначала видны «Заказ № 101» и «Заказ согласовывается». Когда 1С приняла заказ, в кабинете появляется «Заказ подтверждён». Покупатель получает сообщение в каждом подключённом канале.
- Приёмка · После подтверждения менеджером самостоятельная отмена закрыта. Ждём успешного приёма в 1С. При задержке сообщение не отправляем. Повторная сверка не дублирует заказ или уведомление.
- AC-09-09 · Добавить проверку CJM · [UT-04](../plans/2026-12-28-ll-ut.md#ut-04)

### LL38-09-10

**Два номера в одном заголовке** · §09.10 · Основной путь · P0 · M05

**Частично** · Сокращённый номер есть на странице платежа, в заголовке заказа кабинета только номер сайта.

- Код · [`src/payments/orderLinkView.js:210`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/payments/orderLinkView.js#L210), [`src/checkout.js:455`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L455)
- Проверки · Смежный · [`test/permanentPaymentView.test.js:77`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/permanentPaymentView.test.js#L77)
- Опыт участника · До ответа 1С виден номер сайта. После приёма заказа заголовок в кабинете совпадает с заголовком страницы оплаты — «Заказ № 101 — 19598».
- Приёмка · Из номера 00УТ-019598 берём последние цифры без префикса и ведущих нулей. Сохраняем полный номер у сотрудника. Адрес оплаты остаётся /p/101.
- AC-09-10 · Добавить проверку CJM · [UT-04](../plans/2026-12-28-ll-ut.md#ut-04)

### LL38-09-11

**Шкала этапов и отдельный статус оплаты** · §09.11 · Основной путь · P0 · M05

**Частично** · Отдельные признаки есть, но статус склада подменяет основной значок, шкала статична.

- Код · [`src/orderStatus.js:12`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/orderStatus.js#L12), [`src/checkout.js:449`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L449)
- Проверки · Смежный · [`test/customerStages.test.js:13`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/customerStages.test.js#L13)
- Опыт участника · На шкале видны создание, подтверждение, сборка и последний этап. Для доставки это «У курьера», для самовывоза — «Можно забирать». Рядом с оплатой видны её статус и следующее действие.
- Приёмка · Платёж не двигает шкалу. Для курьера нужна полная отгрузка, для выдачи — готовность всей партии в 1С. До готовности ссылки кнопка оплаты скрыта. После оплаты повторно платить не предлагаем.
- AC-09-11 · Добавить проверку CJM · [UT-06](../plans/2026-12-28-ll-ut.md#ut-06)

### LL38-09-12

**Согласованная замена в блоке «Что изменилось»** · §09.12 · Основной путь · P0 · M05

**Частично** · История правок есть у персонала, для клиента выводится только текущий состав.

- Код · [`src/orderAudit.js:27`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/orderAudit.js#L27), [`src/checkout.js:459`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L459)
- Проверки · Смежный · [`test/deskEdit.test.js:215`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deskEdit.test.js#L215)
- Опыт участника · Сравниваем колонки «При подтверждении» и «Сейчас». Видны замена, количество, цена и разница в итоге. Блок можно свернуть и снова открыть.
- Приёмка · Показываем изменившиеся данные, включая дату, если она поменялась. В составе и расчёте остаются актуальные значения. Уже согласованную замену повторно подтверждать на сайте не нужно.
- AC-09-12 · Добавить проверку CJM · [UT-05](../plans/2026-12-28-ll-ut.md#ut-05)

### LL38-09-13

**Склад собрал только часть заказа** · §09.13 · Основной путь · P0 · M05

**Частично** · Покрытие блокирует неполный платёж. Уведомление о готовности и связанный процесс переноса пока отсутствуют.

- Код · [`src/onec/orderShipment.js:112`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/onec/orderShipment.js#L112), [`src/checkout.js:437`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L437)
- Проверки · Смежный · [`test/shipmentWarehouse.test.js:33`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/shipmentWarehouse.test.js#L33), [`test/managedOrderLinks.test.js:300`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managedOrderLinks.test.js#L300)
- Опыт участника · Виден общий статус «Ждём часть товаров». В составе остаются все заказанные позиции и их количество. Какие именно товары ждём и сколько есть на складе, не указываем.
- Приёмка · Пока не готова вся партия, не открываем оплату по ссылке и не приглашаем забирать заказ. О частичной сборке отдельно не пишем. Если срок меняется, менеджер связывается с покупателем.
- AC-09-13 · Добавить проверку CJM · [UT-06](../plans/2026-12-28-ll-ut.md#ut-06)

### LL38-09-14

**Несколько изменений после подтверждения** · §09.14 · Основной путь · P0 · M05

**Частично** · Журнал пишет отдельные события, первого клиентского снимка и накопленной разницы нет.

- Код · [`src/orderAudit.js:81`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/orderAudit.js#L81), [`src/checkout.js:459`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L459)
- Проверки · Смежный · [`test/deskEdit.test.js:437`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deskEdit.test.js#L437)
- Опыт участника · В одном сворачиваемом блоке «Что изменилось» сравниваем первый подтверждённый заказ с текущим. Показываем только отличия в товарах, количестве, цене, доставке, дате и итоге.
- Приёмка · Сохраняем исходные условия при первом успешном приёме в 1С. Новые правки не меняют эту основу. Если вернулись к исходным условиям, блок исчезает. Сотруднику доступна история правок.
- AC-09-14 · Добавить проверку CJM · [UT-05](../plans/2026-12-28-ll-ut.md#ut-05)

### LL38-10-02

**Склад начал сборку или собрал только часть** · §10.02 · Основной путь · P0 · M05 / M06

**Частично** · Этапы читаются отдельно, клиентских сообщений о частичной сборке нет. Отдельная политика уведомлений о выдаче не реализована.

- Код · [`src/onec/orderShipment.js:37`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/onec/orderShipment.js#L37), [`src/notify.js:14`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/notify.js#L14)
- Проверки · Смежный · [`test/shipmentWarehouse.test.js:13`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/shipmentWarehouse.test.js#L13)
- Опыт участника · При частичной сборке только «Ждём часть товаров». Состав и количество сохраняем без отметок по строкам. При изменении срока свяжется менеджер.
- Приёмка · Ничего не отправляем. О технических этапах, номерах документов и повторных сверках клиенту писать не нужно. Пока готова только часть, не зовём забирать заказ.
- AC-10-02 · Добавить проверку CJM · [UT-06](../plans/2026-12-28-ll-ut.md#ut-06)

### LL38-27-05

**Заказ принят в 1С** · §27.05 · Основной путь · P0 · M05 / M12 / M14

**Частично** · Номер 1С копируется, показаны ожидание ордера и поступление в Сбере до отражения в 1С. Оповещения покупателя о приёме документа нет.

- Код · [`src/deskView.js:439`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskView.js#L439), [`src/deskView.js:153`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskView.js#L153), [`src/utPaymentView.js:76`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/utPaymentView.js#L76)
- Проверки · Смежный · [`test/desk.test.js:477`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/desk.test.js#L477), [`test/deskStages.test.js:17`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deskStages.test.js#L17), [`test/deskStages.test.js:79`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deskStages.test.js#L79)
- Опыт участника · У сотрудника полный номер 1С и кнопка копирования. Покупателю уходит подтверждение. До готовности расходника сотрудник видит «Ждем расходник».
- Приёмка · Обычное ожидание остаётся в заказах. Если Сбер подтвердил всю сумму до отражения в 1С, показываем оба статуса. Повторную оплату не предлагаем. Технические ошибки видит администратор.
- AC-27-05 · Добавить проверку CJM · [UT-01](../plans/2026-12-28-ll-ut.md#ut-01)

### LL38-27-06

**Изменение после подтверждения** · §27.06 · Основной путь · P0 · M05 / M12 / M14

**Частично** · История показывает источник, автора и изменения значений. В очередь Telegram по правкам попадают администраторы, уведомление ответственному менеджеру не найдено.

- Код · [`src/deskView.js:394`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskView.js#L394), [`src/deskView.js:406`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskView.js#L406), [`src/adminOrderAlerts.js:4`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/adminOrderAlerts.js#L4)
- Проверки · Смежный · [`test/deskStages.test.js:123`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deskStages.test.js#L123), [`test/deskStages.test.js:150`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deskStages.test.js#L150), [`test/adminOrderWorker.test.js:82`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/adminOrderWorker.test.js#L82)
- Опыт участника · При изменении цены, состава или даты в 1С менеджер получает уведомление. Предлагаем показать прежнее и новое значение рядом.
- Приёмка · В истории различаем, кто изменил заказ на сайте и что пришло из 1С. Подтверждение в 1С фиксируем отдельно. Обязательного отчёта об изменении нет.
- AC-27-06 · Добавить проверку CJM · [UT-05](../plans/2026-12-28-ll-ut.md#ut-05)

### LL38-50-04

**Нет ответа от 1С** · §50.04 · Рабочий вариант · P0 · M03 / M04 / M05

**Частично** · Поиск по номеру сайта и флаг попытки защищают от второго создания. Неоднозначный ответ останавливает обмен. Отдельного согласования переноса даты при сбое нет.

- Код · [`src/onec/exchange.js:41`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/onec/exchange.js#L41), [`src/onec/exchange.js:217`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/onec/exchange.js#L217), [`src/onec/exchange.js:284`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/onec/exchange.js#L284)
- Проверки · Прямой · [`test/exchange.test.js:32`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/exchange.test.js#L32)
- Опыт участника · В кабинете остаётся номер сайта. Повторять заказ не нужно. Если меняется день получения, менеджер согласует другую дату.
- Приёмка · До повторной отправки ищем документ по номеру заказа сайта. При неоднозначном результате останавливаем передачу, сотрудник проверяет совпадения.
- AC-50-04 · Добавить проверку CJM · [UT-03](../plans/2026-12-28-ll-ut.md#ut-03)

### LL38-51-03

**QR в счёте или наличные** · §51.03 · Рабочий вариант · P0 · M05

**Частично** · Кассовый приход и идентификатор банка читаются. Сверка QR по коду и назначению не найдена.

- Код · [`src/onec/paymentRead.js:124`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/onec/paymentRead.js#L124), [`src/onec/paymentRead.js:194`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/onec/paymentRead.js#L194)
- Проверки · Смежный · [`test/paymentRead.test.js:97`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/paymentRead.test.js#L97), [`test/paymentRead.test.js:122`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/paymentRead.test.js#L122)
- Опыт участника · Покупатель уже заплатил, но в заказе старый статус. Можно связаться с менеджером и назвать номер заказа. Повторно вносить деньги не нужно.
- Приёмка · По QR сверяем поступление в 1С с кодом и назначением перевода. По наличным — поступление по заказу. При совпадении только суммы передаём на ручную сверку.
- AC-51-03 · Добавить проверку CJM · [UT-07](../plans/2026-12-28-ll-ut.md#ut-07)

### LL38-61-03

**Исправление заказа** · §61.03 · Рабочий вариант · P0 · M12 / M15

**Есть** · Журнал различает правку на сайте и данные 1С, сохраняет автора и изменения. Расхождение сумм блокирует опасные действия до сверки.

- Код · [`src/orderAudit.js:9`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/orderAudit.js#L9), [`src/deskView.js:394`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskView.js#L394), [`src/onec/shipmentBill.js:64`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/onec/shipmentBill.js#L64), [`src/onec/incoming.js:227`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/onec/incoming.js#L227)
- Проверки · Прямой · [`test/deskStages.test.js:150`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deskStages.test.js#L150), [`test/incomingOrders.test.js:195`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/incomingOrders.test.js#L195), [`test/deskReconcile.test.js:50`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deskReconcile.test.js#L50)
- Опыт участника · В истории понятно, кто изменил заказ и что подтвердили в 1С. Сумма и состав показывают последний согласованный результат.
- Приёмка · Различаем правку на сайте и изменение из 1С. Сотрудник видит автора, предыдущие значения и результат обмена. При расхождении расчётов ставим проверку и блокируем опасные правки.
- AC-61-03 · Зафиксировать поведение · [UT-05](../plans/2026-12-28-ll-ut.md#ut-05)
