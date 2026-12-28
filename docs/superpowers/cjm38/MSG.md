# MSG · Связь и автоматические сообщения

[Начало](../README.md) · [План](../plans/2026-12-28-ll-msg.md) · [Все требования](requirements.csv) · [Как читать](README.md)

Получатели, разрешения, намерения доставки, повторы и квитанции по каналам.

Сценариев с этим основным модулем — 24. Код и тесты привязаны к `b550e71`. Учитывайте обе части приёмки и результат каждой связанной задачи.

### LL38-09-16

**Напоминания об оплате по ссылке** · §09.16 · Основной путь · P1 · M05

**Не найдено** · В фоновых заданиях есть банковский опрос, расписания писем и сообщений покупателю нет.

- Код · [`src/jobs.js:23`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/jobs.js#L23), [`src/notify.js:23`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/notify.js#L23)
- Проверки · Нет · —
- Опыт участника · Покупатель получает напоминания только в подключённые Telegram и email. В сообщении видны номер, остаток к оплате, срок и ссылка. Если нет обоих каналов, автоматических СМС не будет.
- Приёмка · Администратор задаёт количество и сроки. Проверяем остаток и исключаем дубли. При полной оплате, отмене, передаче курьеру, спорном статусе или истечении срока не отправляем.
- AC-09-16 · Добавить проверку CJM · [MSG-05](../plans/2026-12-28-ll-msg.md#msg-05)

### LL38-09-18

**Напоминания о доплате** · §09.18 · Основной путь · P1 · M05

**Не найдено** · Доплата выделяется в истории, перезапуска расписания для неё нет.

- Код · [`src/payments/managedLinks.js:144`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/payments/managedLinks.js#L144), [`src/jobs.js:23`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/jobs.js#L23)
- Проверки · Смежный · [`test/managedOrderLinks.test.js:1100`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managedOrderLinks.test.js#L1100)
- Опыт участника · После согласованного изменения видны новый итог, уже внесённая сумма и остаток. Кнопка предлагает доплатить только разницу.
- Приёмка · Применяем то же расписание, что для основной оплаты. Считаем сроки от выставления доплаты. Отменяем старые напоминания. Перед отправкой в Telegram и email сверяем остаток.
- AC-09-18 · Добавить проверку CJM · [MSG-05](../plans/2026-12-28-ll-msg.md#msg-05)

### LL38-09-19

**Передача неоплаченного заказа курьеру** · §09.19 · Основной путь · P1 · M05

**Частично** · Есть факт полной отгрузки и извещение сотрудника об оплате. Нет остановки клиентских напоминаний и доставки в оба канала.

- Код · [`src/onec/orderShipment.js:37`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/onec/orderShipment.js#L37), [`src/payments/orderLedger.js:12`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/payments/orderLedger.js#L12)
- Проверки · Смежный · [`test/shipmentWarehouse.test.js:68`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/shipmentWarehouse.test.js#L68), [`test/managedOrderLinks.test.js:677`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managedOrderLinks.test.js#L677)
- Опыт участника · Покупатель получает сообщение «Заказ № 101 у курьера». Если платёж доступен, видит сумму к оплате и кнопку, которая ведёт на /p/101. Другой получатель видит только сведения о доставке.
- Приёмка · Полная отгрузка в 1С останавливает плановые напоминания об оплате и доплате. Ссылка остаётся доступной. После оплаты сообщаем о поступлении денег один раз в каждом подключённом канале.
- AC-09-19 · Добавить проверку CJM · [MSG-05](../plans/2026-12-28-ll-msg.md#msg-05)

### LL38-09-30

**Сразу сообщаем покупателю и получателю** · §09.30 · Основной путь · P1 · M05

**Не найдено** · Отсутствуют раздельные доставки покупателю и получателю для одного выезда.

- Код · [`src/notify.js:23`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/notify.js#L23)
- Проверки · Нет · —
- Опыт участника · Покупателю пишем в подключённые Telegram и email. Другой получатель узнаёт только о срыве доставки, без сумм, товаров и ссылок.
- Приёмка · Если у получателя есть только телефон, отправляем короткую СМС. Покупателю автоматическую СМС не шлём. Один человек получает одно сообщение на канал за выезд, даже если пришёл повтор из 1С.
- AC-09-30 · Добавить проверку CJM · [MSG-04](../plans/2026-12-28-ll-msg.md#msg-04)

### LL38-10-01

**Менеджер подтвердил заказ** · §10.01 · Основной путь · P1 · M05 / M06

**Не найдено** · Нет отправки покупателю на первое подтверждение УТ. Новая розница может уйти до согласования.

- Код · [`src/notify.js:23`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/notify.js#L23), [`src/onec/intake.js:60`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/onec/intake.js#L60)
- Проверки · Смежный · [`test/exchange.test.js:636`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/exchange.test.js#L636)
- Опыт участника · После приёма в 1С в кабинете видны «Заказ № 101 — 19598», «Заказ подтверждён», шкала этапов, состав, сумма, получение и оплата.
- Приёмка · «Заказ № 101 подтверждён. Доставка 12 марта. Итого 18 090 ₽. Ссылку на оплату пришлём отдельно». Только после приёма в 1С, один раз на подключённый канал.
- AC-10-01 · Добавить проверку CJM · [MSG-03](../plans/2026-12-28-ll-msg.md#msg-03)

### LL38-10-03

**Ссылка доступна и деньги ещё не поступили** · §10.03 · Основной путь · P1 · M05 / M06

**Частично** · Постоянный адрес и ручная СМС есть, рассылки по готовности в Telegram и email нет.

- Код · [`src/payments/managedLinks.js:46`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/payments/managedLinks.js#L46), [`src/payments/orderLinkView.js:87`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/payments/orderLinkView.js#L87)
- Проверки · Смежный · [`test/managedOrderLinks.test.js:380`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managedOrderLinks.test.js#L380)
- Опыт участника · В кабинете «Оплатить 18 090 ₽» открывает Сбер после сверки суммы, состава, ордеров на весь заказ и регистрации платежа.
- Приёмка · «Заказ № 101 можно оплатить. К оплате 18 090 ₽. Ссылка действует до 17 марта, 23:59 МСК». Кнопка в сообщении ведёт на /p/101. Платёж выставлен 10 марта.
- AC-10-03 · Добавить проверку CJM · [MSG-05](../plans/2026-12-28-ll-msg.md#msg-05)

### LL38-10-04

**Платёж подтверждён** · §10.04 · Основной путь · P1 · M05 / M06

**Частично** · Событие банка для персонала есть. Общего ключа доставки покупателю при подтверждении из двух источников нет.

- Код · [`src/payments/orderLedger.js:12`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/payments/orderLedger.js#L12), [`src/utPaymentView.js:55`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/utPaymentView.js#L55)
- Проверки · Смежный · [`test/managedOrderLinks.test.js:677`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managedOrderLinks.test.js#L677)
- Опыт участника · «Оплачено». Кнопка оплаты исчезает. При платеже по ссылке достаточно подтверждения Сбера, даже если клиент закрыл страницу. Для QR или наличных ждём поступления в 1С.
- Приёмка · «Заказ № 101 оплачен. Получили 18 090 ₽. Спасибо за покупку!» Повторное отражение банковского платежа в 1С не создаёт второго сообщения.
- AC-10-04 · Добавить проверку CJM · [MSG-05](../plans/2026-12-28-ll-msg.md#msg-05)

### LL38-10-05

**Курьерская доставка** · §10.05 · Основной путь · P1 · M05 / M06

**Частично** · Этап и сумма доступны раздельно, клиентского текста с тремя вариантами оплаты нет.

- Код · [`src/orderStatus.js:26`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/orderStatus.js#L26), [`src/onec/orderShipment.js:37`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/onec/orderShipment.js#L37)
- Проверки · Смежный · [`test/customerStages.test.js:47`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/customerStages.test.js#L47)
- Опыт участника · «Заказ у курьера». Показываем согласованную дату. По принятому правилу для этого нужна полная отгрузка курьерского заказа в 1С.
- Приёмка · «Заказ № 101 у курьера. Доставка 12 марта». При доступной оплате по ссылке добавляем остаток и кнопку. При оплате на месте указываем сумму. Если оплатили, пишем «Оплачено».
- AC-10-05 · Добавить проверку CJM · [MSG-06](../plans/2026-12-28-ll-msg.md#msg-06)

### LL38-10-06

**Самовывоз** · §10.06 · Основной путь · P1 · M05 / M06

**Частично** · Есть адрес и режим работы пункта. Нет уведомления о выдаче по полной готовности.

- Код · [`src/pickup.js:52`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/pickup.js#L52), [`src/orderStatus.js:24`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/orderStatus.js#L24)
- Проверки · Смежный · [`test/pickupSettings.test.js:102`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/pickupSettings.test.js#L102)
- Опыт участника · «Можно забирать» отправляем после подтверждения в 1С готовности всей партии к выдаче в выбранном пункте. Наступление желаемой даты сообщение не запускает. По ссылке можно оплатить на месте.
- Приёмка · «Заказ № 101 можно забирать». Указываем адрес и часы. При доступной оплате добавляем кнопку и «Можно оплатить на месте». Срок напоминания зависит от даты готовности и планов покупателя.
- AC-10-06 · Добавить проверку CJM · [MSG-06](../plans/2026-12-28-ll-msg.md#msg-06)

### LL38-11-01

**Покупатель подключил Telegram и email** · §11.01 · Основной путь · P0 · M06

**Частично** · Заказы доступны в кабинете. Оповещения о заказах направлены сотрудникам. Парной рассылки покупателю и проверки почты нет.

- Код · [`src/routes/checkout.js:35`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/checkout.js#L35), [`src/notify.js:23`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/notify.js#L23), [`src/adminOrderAlerts.js:4`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/adminOrderAlerts.js#L4)
- Проверки · Смежный · [`test/customerStages.test.js:13`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/customerStages.test.js#L13), [`test/managerTelegram.test.js:112`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managerTelegram.test.js#L112)
- Опыт участника · Сообщения приходят в оба подключённых канала. Если подключён один, используем его. В кабинете заказ виден в любом случае.
- Приёмка · По одному сообщению на событие в каждый подключённый канал. При возврате — номер заказа и сумма операции. Для писем проверяем почту, в том числе после смены адреса.
- AC-11-01 · Добавить проверку CJM · [MSG-01](../plans/2026-12-28-ll-msg.md#msg-01)

### LL38-11-02

**Первое письмо и короткое сообщение в Telegram** · §11.02 · Основной путь · P0 · M06

**Не найдено** · Короткое сообщение с кнопкой открывает заказ менеджеру, состав передаётся служебному чату. Первого письма и сообщения покупателю нет.

- Код · [`src/notify.js:14`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/notify.js#L14), [`src/routes/checkout.js:87`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/checkout.js#L87)
- Проверки · Нет · —
- Опыт участника · В письме — наименование, фасовка, количество, цена, скидки, списанные баллы, стоимость доставки, итог, получение и способ оплаты. В Telegram — самое важное и кнопка «Открыть заказ».
- Приёмка · Пример письма. 10 мешков по 2 060 ₽, всего 20 600 ₽. Скидка 2 060 ₽, баллы 450 ₽, доставка бесплатна. Итог 18 090 ₽. В остальных письмах сообщаем о конкретном событии.
- AC-11-02 · Добавить проверку CJM · [MSG-03](../plans/2026-12-28-ll-msg.md#msg-03)

### LL38-11-03

**У покупателя нет подключённых каналов** · §11.03 · Основной путь · P0 · M06

**Частично** · Доступны оплата из кабинета и ручная СМС по ссылке. Задача через сутки ожидания самовывоза без каналов не создаётся.

- Код · [`src/checkout.js:456`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L456), [`src/payments/orderLinks.js:103`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/payments/orderLinks.js#L103)
- Проверки · Смежный · [`test/orderLinkView.test.js:55`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderLinkView.test.js#L55), [`test/managedOrderLinks.test.js:21`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managedOrderLinks.test.js#L21)
- Опыт участника · Статус, сумма и доступная оплата остаются в кабинете. Автоматических СМС покупателю по заказу нет.
- Приёмка · При самовывозе вместо напоминания ставим задачу менеджеру через день. Для оплаты он может вручную отправить короткую СМС «№101 https://www.ligalap.ru/p/101».
- AC-11-03 · Добавить проверку CJM · [MSG-01](../plans/2026-12-28-ll-msg.md#msg-01)

### LL38-11-04

**Получатель — другой человек** · §11.04 · Основной путь · P0 · M06

**Расхождение** · Контакты разделены, но для платёжной СМС можно выбрать получателя. Рассылки только о выдаче и общего извещения о срыве доставки нет.

- Код · [`src/checkout.js:161`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L161), [`src/payments/orderBill.js:19`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/payments/orderBill.js#L19), [`src/payments/orderLinkView.js:142`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/payments/orderLinkView.js#L142)
- Проверки · Смежный · [`test/orderPaymentLinks.test.js:173`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderPaymentLinks.test.js#L173)
- Опыт участника · О неудачной доставке сразу сообщаем обоим. Покупателю идут все сообщения. При смене на самовывоз заново уточняем получателя. Ему — только о выдаче, без товаров, сумм, баллов и ссылок.
- Приёмка · Используем подключённые каналы самого получателя. Если у него есть только телефон, отправляем короткую автоматическую СМС. При совпадении с покупателем исключаем повтор.
- AC-11-04 · Добавить проверку CJM · [MSG-04](../plans/2026-12-28-ll-msg.md#msg-04)

### LL38-11-05

**СМС отдельному получателю** · §11.05 · Основной путь · P0 · M06

**Не найдено** · Есть шаблоны кодов и ручная отправка платёжной ссылки. Шаблонов выдачи и выезда с сокращением адреса до одной СМС нет.

- Код · [`src/smsTemplates.js:6`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/smsTemplates.js#L6), [`src/payments/orderLinks.js:130`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/payments/orderLinks.js#L130)
- Проверки · Нет · —
- Опыт участника · Курьером — «ЛигаЛап. Заказ №101 у курьера. Доставка 12 марта.» Самовывоз — «ЛигаЛап. Заказ №101 готов. Москва, ул. Складская, 5. 9–18 ч.»
- Приёмка · В примерах 49 и 60 символов. Перед отправкой считаем длину с реальным номером и адресом. При длинном адресе используем короткое обозначение пункта без потери смысла.
- AC-11-05 · Добавить проверку CJM · [MSG-04](../plans/2026-12-28-ll-msg.md#msg-04)

### LL38-11-06

**Изменились дата, сумма или состав** · §11.06 · Основной путь · P0 · M06

**Частично** · Видны доплата по прежней ссылке и инструкция при переплате. Сравнение правок доступно сотруднику, у покупателя нет сверки с первым подтверждением и рассылки изменений.

- Код · [`src/payments/orderLinkView.js:54`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/payments/orderLinkView.js#L54), [`src/payments/orderLinkView.js:69`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/payments/orderLinkView.js#L69), [`src/deskView.js:406`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskView.js#L406)
- Проверки · Смежный · [`test/permanentPaymentView.test.js:201`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/permanentPaymentView.test.js#L201), [`test/managedOrderLinks.test.js:1166`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managedOrderLinks.test.js#L1166)
- Опыт участника · В сообщении указываем конкретную правку. В карточке сравниваем заказ с первым подтверждением. Для доплаты видны внесённая сумма и остаток. При переплате — разницу и порядок связи.
- Приёмка · Получателю сообщаем только изменения получения. Согласованную стоимость нового выезда и прежнюю ссылку на доплату показываем покупателю после сверки.
- AC-11-06 · Добавить проверку CJM · [MSG-03](../plans/2026-12-28-ll-msg.md#msg-03)

### LL38-11-07

**Отмена и сбои** · §11.07 · Основной путь · P0 · M06

**Частично** · При отмене возвращаются баллы, при неясной оплате переход блокируется. Оповещений покупателя об отмене и отзыва приглашения на выдачу нет.

- Код · [`src/orderFlow.js:104`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/orderFlow.js#L104), [`src/payments/orderBalance.js:108`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/payments/orderBalance.js#L108), [`src/payments/orderLinkView.js:67`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/payments/orderLinkView.js#L67)
- Проверки · Смежный · [`test/orderLifecycle.test.js:84`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderLifecycle.test.js#L84), [`test/managedOrderLinks.test.js:659`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managedOrderLinks.test.js#L659)
- Опыт участника · Сообщаем о состоявшейся отмене. Показываем возврат баллов и состояние денежного возврата. Пока банк проверяет платёж, просим не платить повторно.
- Приёмка · Перед отправкой проверяем актуальность события. Отключаем устаревшие просьбы об оплате. Если прежде звали получателя за заказом, предлагаем сообщить ему, что ехать больше не нужно.
- AC-11-07 · Добавить проверку CJM · [MSG-02](../plans/2026-12-28-ll-msg.md#msg-02)

### LL38-12-01

**Курьер забрал всю партию** · §12.01 · Основной путь · P1 · M05 / M07

**Частично** · Полный охват и этап поддержаны, сообщения с остатком и прекращение рассылки отсутствуют.

- Код · [`src/onec/orderShipment.js:37`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/onec/orderShipment.js#L37), [`src/orderStatus.js:26`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/orderStatus.js#L26)
- Проверки · Смежный · [`test/shipmentWarehouse.test.js:68`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/shipmentWarehouse.test.js#L68), [`test/customerStages.test.js:38`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/customerStages.test.js#L38)
- Опыт участника · В заказе — «У курьера», дата доставки, состав и сумма. Клиенту не нужно нажимать кнопку подтверждения получения.
- Приёмка · После полной отгрузки в 1С прекращаем плановые напоминания об оплате. В сообщении о доставке даём кнопку на остаток, если можно платить. Вручение отдельно не фиксируем.
- AC-12-01 · Добавить проверку CJM · [MSG-06](../plans/2026-12-28-ll-msg.md#msg-06)

### LL38-18-07

**Профиль и уведомления** · §18.07 · Основной путь · P2 · M08

**Частично** · Профиль содержит контакты, один адрес и Telegram. Книга адресов доступна при оформлении. Нет настроек корма и адресной рассылки по ролям получателей.

- Код · [`src/views.js:482`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/views.js#L482), [`src/views.js:500`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/views.js#L500), [`src/checkout.js:310`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L310)
- Проверки · Смежный · [`test/dashboardTelegram.test.js:47`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/dashboardTelegram.test.js#L47), [`test/checkoutAddress.test.js:72`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkoutAddress.test.js#L72)
- Опыт участника · В профиле доступны контакты, основной и другие адреса с подсказками курьеру, список получателей и каналы связи. Напоминания о корме и календаре включаются независимо.
- Приёмка · О заказах пишем в подключённый Telegram и на подтверждённую почту. Для другого получателя без этих каналов предусмотрено СМС только о доставке или самовывозе.
- AC-18-07 · Добавить проверку CJM · [MSG-01](../plans/2026-12-28-ll-msg.md#msg-01)

### LL38-47-01

**Клиент подключил канал** · §47.01 · Рабочий вариант · P0 · M06

**Частично** · Telegram подключается из кабинета, настраивается сводка календаря. Почта проверяется только по формату. Нет подтверждения адреса и раздельных согласий на корм и предложения.

- Код · [`src/routes/account.js:19`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/account.js#L19), [`src/telegram.js:217`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/telegram.js#L217), [`src/telegram.js:239`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/telegram.js#L239)
- Проверки · Смежный · [`test/dashboardTelegram.test.js:37`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/dashboardTelegram.test.js#L37), [`test/dashboardTelegram.test.js:47`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/dashboardTelegram.test.js#L47)
- Опыт участника · В профиле видны подтверждённая почта и подключённый Telegram. Доступны отдельные переключатели для ухода, корма и предложений.
- Приёмка · Почту подтверждаем по ссылке, Telegram привязываем из кабинета. При смене адреса старый отключаем сразу. Прежние сообщения на новый адрес не пересылаем.
- AC-47-01 · Добавить проверку CJM · [MSG-01](../plans/2026-12-28-ll-msg.md#msg-01)

### LL38-47-02

**Не удалось доставить письмо** · §47.02 · Рабочий вариант · P0 · M06

**Не найдено** · Повторы настроены для Telegram администраторов. Очереди писем покупателям, повторов через 5 и 30 минут и отметки постоянной ошибки адреса нет.

- Код · [`src/adminOrderAlerts.js:4`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/adminOrderAlerts.js#L4), [`src/adminOrderWorker.js:60`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/adminOrderWorker.js#L60)
- Проверки · Нет · —
- Опыт участника · Сообщение остаётся в кабинете. Если Telegram подключён, туда приходит один экземпляр. СМС по заказу автоматически покупателю не уходит.
- Приёмка · При временной ошибке повторяем только неудачную отправку через 5 и 30 минут, пока событие актуально. При постоянной ошибке отмечаем канал и предлагаем обновить контакт.
- AC-47-02 · Добавить проверку CJM · [MSG-02](../plans/2026-12-28-ll-msg.md#msg-02)

### LL38-47-03

**Пора оплатить или доплатить** · §47.03 · Рабочий вариант · P0 · M06

**Расхождение** · Остаток и постоянная ссылка доступны. Ручная СМС проверяет актуальность оплаты, но допускает отдельного получателя. Автоматических напоминаний по сроку нет.

- Код · [`src/payments/orderLinkView.js:54`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/payments/orderLinkView.js#L54), [`src/payments/orderLinks.js:109`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/payments/orderLinks.js#L109), [`src/payments/orderBill.js:19`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/payments/orderBill.js#L19)
- Проверки · Смежный · [`test/permanentPaymentView.test.js:201`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/permanentPaymentView.test.js#L201), [`test/orderPaymentLinks.test.js:173`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderPaymentLinks.test.js#L173)
- Опыт участника · В уведомлении покупателя видны остаток и постоянная ссылка. У получателя нет сумм или платёжных ссылок.
- Приёмка · В модели напоминаем через сутки и за сутки до конца срока. Перед отправкой проверяем банк и заказ. После передачи курьеру, оплаты, отмены или при споре напоминаний нет.
- AC-47-03 · Добавить проверку CJM · [MSG-05](../plans/2026-12-28-ll-msg.md#msg-05)

### LL38-47-04

**Получатель отличается от покупателя** · §47.04 · Рабочий вариант · P0 · M06

**Расхождение** · Для СМС сравниваются нормализованные номера. При различии доступна отправка ссылки на оплату получателю. Логистических уведомлений и отзыва прежнего адресата нет.

- Код · [`src/payments/orderBill.js:15`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/payments/orderBill.js#L15), [`src/payments/managedLinks.js:46`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/payments/managedLinks.js#L46), [`src/payments/orderLinks.js:115`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/payments/orderLinks.js#L115)
- Проверки · Смежный · [`test/orderPaymentLinks.test.js:173`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderPaymentLinks.test.js#L173)
- Опыт участника · Другому получателю пишем только о доставке или выдаче, включая перенос и отмену выезда. Если есть только телефон, уходит одна короткая СМС.
- Приёмка · Сравниваем нормализованные номера и учётные записи. При совпадении используем каналы покупателя. Старому получателю после замены закрываем все дальнейшие уведомления.
- AC-47-04 · Добавить проверку CJM · [MSG-04](../plans/2026-12-28-ll-msg.md#msg-04)

### LL38-47-05

**Покупатель отказался от контактов** · §47.05 · Рабочий вариант · P0 · M06

**Частично** · Запрет связи скрывает ссылку для звонка, календарь настраивается отдельно. Нет проверки согласий при рассылке предложений и напоминаний о корме.

- Код · [`src/managerClients.js:268`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/managerClients.js#L268), [`src/analyticsViews.js:207`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analyticsViews.js#L207), [`src/telegram.js:239`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/telegram.js#L239)
- Проверки · Смежный · [`test/managerClients.test.js:98`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managerClients.test.js#L98), [`test/dashboardTelegram.test.js:59`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/dashboardTelegram.test.js#L59)
- Опыт участника · «Не связываться» отключает предложения и напоминания о покупке. Для текущего заказа остаются сообщения об исполнении.
- Приёмка · Проверяем разрешения при каждой отправке и перед звонком. Про уход напоминаем по отдельному выбору. Пропущенную рекламу после повторного подключения не рассылаем.
- AC-47-05 · Добавить проверку CJM · [MSG-01](../plans/2026-12-28-ll-msg.md#msg-01)

### LL38-62-02

**Больше не хочу напоминаний** · §62.02 · Рабочий вариант · P0 · M08

**Частично** · Клиент отключает сводку Telegram. Запрет связи и снятие срока контакта доступны сотрудникам. Независимого отказа от категорий в кабинете нет.

- Код · [`src/views.js:401`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/views.js#L401), [`src/managerClients.js:207`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/managerClients.js#L207), [`src/analyticsViews.js:219`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analyticsViews.js#L219)
- Проверки · Смежный · [`test/dashboardTelegram.test.js:59`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/dashboardTelegram.test.js#L59), [`test/managerClients.test.js:98`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managerClients.test.js#L98)
- Опыт участника · Отключаю напоминания о корме, уходе или предложениях клуба отдельно. Могу выбрать «Не связываться» для инициативных контактов.
- Приёмка · Снимаем будущие напоминания и задачи о повторе. Для действующего заказа сохраняем согласованные сообщения о его исполнении. В кабинете видны все статусы.
- AC-62-02 · Добавить проверку CJM · [MSG-01](../plans/2026-12-28-ll-msg.md#msg-01)
