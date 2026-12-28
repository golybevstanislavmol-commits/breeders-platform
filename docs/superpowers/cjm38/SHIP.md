# SHIP · Маршрут, выдача и адреса

[Начало](../README.md) · [План](../plans/2026-12-28-ll-ship.md) · [Все требования](requirements.csv) · [Как читать](README.md)

Стоимость, минимальная сумма, желаемая дата, рейс и адресная книга. Неизвестно и ноль различаются.

Сценариев с этим основным модулем — 28. Код и тесты привязаны к `b550e71`. Учитывайте обе части приёмки и результат каждой связанной задачи.

### LL38-06-03

**Корзина и доставка** · §06.03 · Основной путь · P1 · M02 / M03

**Частично** · Нижняя панель показывает сумму отмеченных товаров. Раскрытия расчёта, тарифа по адресу и рейса в корзине нет.

- Код · [`src/checkout.js:226`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L226), [`src/checkout.js:277`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L277), [`src/routes/cart.js:68`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/cart.js#L68)
- Проверки · Смежный · [`test/shopProductOffers.test.js:114`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/shopProductOffers.test.js#L114)
- Опыт участника · В заказ попадают только отмеченные товары. Сумма и «К оформлению» закреплены внизу. Нажатие на сумму открывает расчёт скидок, подарков и баллов. При неизвестном тарифе пишем «Без доставки».
- Приёмка · Для сохранённого адреса показываем город, предварительный тариф и ближайший рейс при наличии всей партии. Без маршрута предлагаем согласование или самовывоз. Адрес сохраняем.
- AC-06-03 · Добавить проверку CJM · [SHIP-02](../plans/2026-12-28-ll-ship.md#ship-02)

### LL38-07-01

**Переход из корзины** · §07.01 · Основной путь · P1 · M03 / M04 / M05

**Частично** · На одной странице переключение скрывает адрес и сохраняет введённые поля. У самовывоза нет выбора желаемого дня.

- Код · [`src/checkout.js:330`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L330), [`src/checkout.js:363`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L363), [`public/shop.js:591`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/shop.js#L591)
- Проверки · Смежный · [`test/pickupSettings.test.js:81`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/pickupSettings.test.js#L81)
- Опыт участника · Получение, адрес или пункт, дата, контакты, оплата, комментарий и итог — на одной странице. Поля можно менять.
- Приёмка · При самовывозе вместо адреса доставки показываем пункт и желаемую дату. Введённый адрес сохраняем при переключении.
- AC-07-01 · Добавить проверку CJM · [SHIP-01](../plans/2026-12-28-ll-ship.md#ship-01)

### LL38-07-02

**Какой адрес подставить** · §07.02 · Основной путь · P1 · M03 / M04 / M05

**Расхождение** · Выбирается последний использованный адрес, без приоритета основного адреса или питомника. Смена адреса запускает новый расчёт при включённой маршрутизации.

- Код · [`src/checkout.js:310`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L310), [`src/services/addresses.js:23`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/addresses.js#L23), [`public/deliveryCheckout.js:260`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/deliveryCheckout.js#L260)
- Проверки · Смежный · [`test/checkoutAddress.test.js:89`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkoutAddress.test.js#L89), [`test/deliveryIntegration.test.js:123`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deliveryIntegration.test.js#L123)
- Опыт участника · По умолчанию берём основной адрес. Если выбран питомник, подставляем его текущий адрес.
- Приёмка · При смене адреса проверяем маршрут, цену доставки и доступные даты.
- AC-07-02 · Добавить проверку CJM · [SHIP-01](../plans/2026-12-28-ll-ship.md#ship-01)

### LL38-07-03

**Новый адрес доставки** · §07.03 · Основной путь · P1 · M03 / M04 / M05

**Есть** · При создании заказа новый адрес автоматически попадает в книгу. Заполненный адрес профиля и прошлые заказы сохраняются. Совпадающие адреса объединяются.

- Код · [`src/checkout.js:129`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L129), [`src/services/placeOrder.js:60`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/placeOrder.js#L60), [`src/services/addresses.js:35`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/addresses.js#L35)
- Проверки · Смежный · [`test/checkoutAddress.test.js:72`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkoutAddress.test.js#L72)
- Опыт участника · Все новые адреса доставки сохраняем автоматически. Они появятся в списке адресов клиента.
- Приёмка · Основной адрес и адреса прошлых заказов при этом не меняются. Отдельной галочки нет.
- AC-07-03 · Зафиксировать поведение · [SHIP-01](../plans/2026-12-28-ll-ship.md#ship-01)

### LL38-07-04

**Получатель и связь** · §07.04 · Основной путь · P1 · M03 / M04 / M05

**Частично** · По умолчанию выбран покупатель. Для другого человека отдельно сохраняются оба контакта в заказе. Списка получателей и сохранения для будущих покупок нет.

- Код · [`src/checkout.js:157`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L157), [`src/checkout.js:373`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L373)
- Проверки · Смежный · [`test/deskEdit.test.js:166`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deskEdit.test.js#L166)
- Опыт участника · По умолчанию — «Я». Другого получателя выбирают из списка или вводят его имя и телефон. Нового получателя можно сохранить.
- Приёмка · Менеджер согласует заказ с покупателем. Получателю сообщаем только о доставке или самовывозе. Телефон покупателя сохраняем.
- AC-07-04 · Добавить проверку CJM · [SHIP-01](../plans/2026-12-28-ll-ship.md#ship-01)

### LL38-07-05

**Комментарий к адресу** · §07.05 · Основной путь · P1 · M03 / M04 / M05

**Расхождение** · Подсказка читается из адреса. При редактировании комментарий перезаписывается и в адресной книге, отдельной разовой правки нет.

- Код · [`src/checkout.js:117`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L117), [`src/checkout.js:122`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L122), [`src/services/addresses.js:32`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/addresses.js#L32)
- Проверки · Нет · —
- Опыт участника · У каждого адреса своя подсказка курьеру. Для дома — «Звонить за час», для питомника — «Въезд через вторые ворота».
- Приёмка · Подставляем комментарий выбранного адреса. Разовая правка действует только для этого заказа. В профиле остаётся исходный текст.
- AC-07-05 · Добавить проверку CJM · [SHIP-01](../plans/2026-12-28-ll-ship.md#ship-01)

### LL38-07-06

**Есть вся партия и известен маршрут** · §07.06 · Основной путь · P1 · M03 / M04 / M05

**Частично** · По адресу рассчитываются тариф и даты, выбирается ближайшая. Нет проверки полноты партии, вместимости рейса и выбора согласования при доступных датах.

- Код · [`src/delivery/engine.js:232`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/delivery/engine.js#L232), [`public/deliveryCheckout.js:213`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/deliveryCheckout.js#L213), [`src/delivery/ticket.js:43`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/delivery/ticket.js#L43)
- Проверки · Смежный · [`test/deliveryIntegration.test.js:123`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deliveryIntegration.test.js#L123)
- Опыт участника · Если минимум выполнен, предлагаем ближайший рейс. В итогах видны день и стоимость доставки. Можно выбрать другую дату или согласовать её.
- Приёмка · Обновляем расчёт при изменениях. Если рейс заполнен, предлагаем другие даты или согласование с менеджером.
- AC-07-06 · Добавить проверку CJM · [SHIP-03](../plans/2026-12-28-ll-ship.md#ship-03)

### LL38-07-07

**Не хватает хотя бы одной позиции** · §07.07 · Основной путь · P1 · M03 / M04 / M05

**Расхождение** · Все единицы остаются в заказе. Маршрут рассчитывается по сумме без остатков, поэтому даже при нехватке может быть выбран обязательный рейс.

- Код · [`src/services/placeOrder.js:41`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/placeOrder.js#L41), [`src/delivery/ticket.js:39`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/delivery/ticket.js#L39), [`public/deliveryCheckout.js:213`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/deliveryCheckout.js#L213)
- Проверки · Смежный · [`test/checkout.test.js:309`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L309), [`test/deliveryIntegration.test.js:123`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deliveryIntegration.test.js#L123)
- Опыт участника · Все товары остаются в заказе. Для доставки вместо рейсов показываем «Дату согласует менеджер». Известный тариф включаем в итог.
- Приёмка · Менеджер согласует дату всей партии и укажет её сам. Без автовыбора рейса и повторного подтверждения.
- AC-07-07 · Добавить проверку CJM · [SHIP-03](../plans/2026-12-28-ll-ship.md#ship-03)

### LL38-07-08

**Адрес указан, маршрута нет** · §07.08 · Основной путь · P1 · M03 / M04 / M05

**Расхождение** · Для неизвестного маршрута возвращается и записывается цена 0 ₽. Интерфейс обещает бесплатную доставку, согласуется только дата.

- Код · [`src/delivery/engine.js:107`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/delivery/engine.js#L107), [`public/deliveryCheckout.js:198`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/deliveryCheckout.js#L198), [`src/delivery/ticket.js:49`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/delivery/ticket.js#L49)
- Проверки · Прямой · другое правило · [`test/deliveryIntegration.test.js:166`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deliveryIntegration.test.js#L166)
- Опыт участника · «Дату и стоимость согласует менеджер». Предлагаем оформить заказ или выбрать самовывоз. Под суммой товаров с учётом баллов пишем «Без доставки».
- Приёмка · Если адрес неполный, помогаем его дополнить. Полный итог покажем после согласования. Бесплатную доставку заранее не обещаем.
- AC-07-08 · Заменить старое ожидание · [SHIP-02](../plans/2026-12-28-ll-ship.md#ship-02) · [UT-02](../plans/2026-12-28-ll-ut.md#ut-02)

### LL38-07-09

**Сумма ниже минимума по маршруту** · §07.09 · Основной путь · P1 · M03 / M04 / M05

**Частично** · Считается недостающая сумма, сервер блокирует доставку ниже минимума. В сообщении нет быстрых кнопок добора и самовывоза.

- Код · [`public/deliveryCheckout.js:208`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/deliveryCheckout.js#L208), [`src/delivery/ticket.js:41`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/delivery/ticket.js#L41)
- Проверки · Смежный · [`test/deliveryIntegration.test.js:123`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deliveryIntegration.test.js#L123)
- Опыт участника · Минимум 5 000 ₽, товаров на 3 708 ₽. Подсказка «До минимума ещё 1 292 ₽». Кнопки «Добавить товары» и «Выбрать самовывоз».
- Приёмка · До минимума этого маршрута доставка недоступна. После добавления проверяем сумму, наличие, тариф и рейсы.
- AC-07-09 · Добавить проверку CJM · [SHIP-02](../plans/2026-12-28-ll-ship.md#ship-02)

### LL38-07-10

**Бесплатная доставка и списание баллов** · §07.10 · Основной путь · P1 · M03 / M04 / M05

**Есть** · Порог проверяется по товарам после применения акции и до вычета баллов. При отправке сервер пересчитывает тариф по адресу и актуальной сумме.

- Код · [`src/services/placeOrder.js:39`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/placeOrder.js#L39), [`src/delivery/engine.js:236`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/delivery/engine.js#L236), [`public/shop.js:616`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/shop.js#L616)
- Проверки · Смежный · [`test/deliveryEngine.test.js:23`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deliveryEngine.test.js#L23), [`test/deliveryIntegration.test.js:123`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deliveryIntegration.test.js#L123)
- Опыт участника · После скидок товары стоят 12 300 ₽. Бесплатная доставка от 12 000 ₽. Клиент списывает 500 баллов и платит 11 800 ₽. Доставка остаётся бесплатной.
- Приёмка · Для порога берём стоимость выбранных товаров после скидок, до списания баллов. При смене адреса, состава или акции проверяем условия ещё раз.
- AC-07-10 · Зафиксировать поведение · [SHIP-02](../plans/2026-12-28-ll-ship.md#ship-02)

### LL38-07-11

**Как добрать до бесплатной доставки** · §07.11 · Основной путь · P1 · M03 / M04 / M05

**Частично** · Виден порог бесплатной доставки, после минимальной суммы доступен платный рейс. Нет шкалы добора и добавления предложенных товаров.

- Код · [`public/deliveryCheckout.js:206`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/deliveryCheckout.js#L206), [`src/delivery/engine.js:236`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/delivery/engine.js#L236)
- Проверки · Смежный · [`test/deliveryEngine.test.js:23`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deliveryEngine.test.js#L23)
- Опыт участника · При сумме 11 400 ₽ на шкале видно, что до бесплатной доставки ещё 600 ₽. Рядом — подходящие товары с ценой и кнопкой добавления.
- Приёмка · Обновляем шкалу, тариф и итог после каждого выбора. Если минимум выполнен, можно сразу оформить с платной доставкой.
- AC-07-11 · Добавить проверку CJM · [SHIP-02](../plans/2026-12-28-ll-ship.md#ship-02)

### LL38-07-12

**Три ближайшие даты и «Другие даты»** · §07.12 · Основной путь · P1 · M03 / M04 / M05

**Частично** · Выбирается первая из не более чем трёх дат. Остальные даты сервис отсекает, выбранный день в сводку оформления не выводится.

- Код · [`src/delivery/engine.js:24`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/delivery/engine.js#L24), [`public/deliveryCheckout.js:200`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/deliveryCheckout.js#L200), [`public/deliveryCheckout.js:213`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/deliveryCheckout.js#L213)
- Проверки · Смежный · [`test/deliveryIntegration.test.js:140`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deliveryIntegration.test.js#L140), [`test/deliveryEngine.test.js:50`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deliveryEngine.test.js#L50)
- Опыт участника · Если вся партия есть и минимум по маршруту выполнен, видны три ближайшие доступные даты. Сначала выбран ближайший рейс.
- Приёмка · «Другие даты» открывает следующие рейсы по адресу клиента. При выборе обновляем срок в итогах заказа.
- AC-07-12 · Добавить проверку CJM · [SHIP-03](../plans/2026-12-28-ll-ship.md#ship-03)

### LL38-07-13

**Время рейса** · §07.13 · Основной путь · P1 · M03 / M04 / M05

**Частично** · Интервалы доступны как общие настройки без маршрутизации. Для рейса сохраняется только дата, интервал из расписания не подставляется.

- Код · [`src/checkout.js:139`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L139), [`src/checkout.js:368`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L368), [`public/deliveryCheckout.js:233`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/deliveryCheckout.js#L233)
- Проверки · Смежный · [`test/checkout.test.js:419`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L419)
- Опыт участника · Если интервал известен, рядом с датой видны часы, например «20 ноября, 10:00–14:00». Если время неизвестно, показываем только дату.
- Приёмка · Интервал берём из расписания выбранного рейса. При смене даты обновляем время в итогах. Часы предыдущего рейса убираем.
- AC-07-13 · Добавить проверку CJM · [SHIP-03](../plans/2026-12-28-ll-ship.md#ship-03)

### LL38-07-14

**Пожелания по времени** · §07.14 · Основной путь · P1 · M03 / M04 / M05

**Не найдено** · Есть комментарии к адресу и заказу. Отдельное пожелание по времени в форме и данных заказа не найдено.

- Код · [`src/checkout.js:353`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L353), [`src/checkout.js:398`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L398)
- Проверки · Нет · —
- Опыт участника · В отдельном поле «Пожелания по времени» можно написать «После 15:00». Рядом пояснение «Менеджер уточнит, возможна ли доставка в это время».
- Приёмка · Пожелание хранится отдельно от подсказки к адресу. Пока менеджер уточняет время, в итогах остаётся интервал рейса.
- AC-07-14 · Добавить проверку CJM · [SHIP-03](../plans/2026-12-28-ll-ship.md#ship-03)

### LL38-07-15

**Ни одна дата не подходит** · §07.15 · Основной путь · P1 · M03 / M04 / M05

**Расхождение** · При наличии рейсов сервер отклоняет пустую дату. Согласование без выбора возможно только при отсутствии доступных дат.

- Код · [`src/delivery/ticket.js:43`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/delivery/ticket.js#L43), [`public/deliveryCheckout.js:226`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/deliveryCheckout.js#L226)
- Проверки · Прямой · другое правило · [`test/deliveryIntegration.test.js:147`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deliveryIntegration.test.js#L147)
- Опыт участника · Кнопка «Согласовать другую дату с менеджером» позволяет оформить заказ без выбора рейса. В итогах — «Дату согласует менеджер».
- Приёмка · Снимаем выбор рейса и сохраняем остальные поля, включая пожелание и известную стоимость доставки. Менеджер согласует день и укажет его в заказе.
- AC-07-15 · Заменить старое ожидание · [SHIP-03](../plans/2026-12-28-ll-ship.md#ship-03)

### LL38-07-16

**Какой способ получения выбран** · §07.16 · Основной путь · P1 · M03 / M04 / M05

**Частично** · По умолчанию выбран первый разрешённый способ, обычно курьер. Переключение сохраняет поля, историю последнего заказа форма не читает.

- Код · [`src/checkout.js:303`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L303), [`public/shop.js:591`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/shop.js#L591)
- Проверки · Смежный · [`test/pickupSettings.test.js:141`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/pickupSettings.test.js#L141)
- Опыт участника · При первой покупке выбрана доставка. Далее берём способ из последнего заказа. Выбор можно изменить.
- Приёмка · После самовывоза снова предлагаем самовывоз. При смене способа сохраняем данные и проверяем условия.
- AC-07-16 · Добавить проверку CJM · [SHIP-04](../plans/2026-12-28-ll-ship.md#ship-04)

### LL38-07-17

**Карточка пункта самовывоза** · §07.17 · Основной путь · P1 · M03 / M04 / M05

**Частично** · При выборе видны адрес, часы и подсказка. Ссылка на карту появляется в оформленном заказе. Проверки партии по складу и карты при выборе нет.

- Код · [`src/pickupView.js:39`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/pickupView.js#L39), [`src/pickupView.js:55`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/pickupView.js#L55)
- Проверки · Смежный · [`test/pickupSettings.test.js:81`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/pickupSettings.test.js#L81)
- Опыт участника · Покупатель видит адрес, часы работы, карту с отметкой пункта и кнопку «Построить маршрут». Рядом указано, есть ли в этом пункте вся партия.
- Приёмка · Сверяем состав и количество по складу. Точных остатков покупатель не видит. Наличие ещё не означает готовность к выдаче.
- AC-07-17 · Добавить проверку CJM · [SHIP-04](../plans/2026-12-28-ll-ship.md#ship-04)

### LL38-07-18

**В выбранном пункте не хватает товара** · §07.18 · Основной путь · P1 · M03 / M04 / M05

**Частично** · Пункт и количество сохраняются независимо от остатка. Нехватка отдельно не распознаётся, желаемый день указать нельзя.

- Код · [`src/checkout.js:150`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L150), [`src/services/placeOrder.js:38`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/placeOrder.js#L38), [`src/pickupView.js:46`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/pickupView.js#L46)
- Проверки · Смежный · [`test/pickupSettings.test.js:81`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/pickupSettings.test.js#L81)
- Опыт участника · Пункт и количество остаются прежними. Покупатель видит «Срок согласует менеджер» и может указать, в какой день ему удобно приехать.
- Приёмка · Другой склад не предлагаем. Менеджер уточняет, когда вся партия будет в выбранном пункте, согласует срок с клиентом и указывает дату в заказе.
- AC-07-18 · Добавить проверку CJM · [SHIP-04](../plans/2026-12-28-ll-ship.md#ship-04)

### LL38-07-19

**Желаемая дата самовывоза** · §07.19 · Основной путь · P1 · M03 / M04 / M05

**Частично** · Есть совет ждать сообщения со склада. Желаемый и согласованный дни самовывоза отсутствуют, приглашение по готовности всей партии не найдено.

- Код · [`src/checkout.js:150`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L150), [`src/checkout.js:437`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L437), [`src/pickupView.js:46`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/pickupView.js#L46)
- Проверки · Смежный · [`test/pickupSettings.test.js:81`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/pickupSettings.test.js#L81), [`test/customerStages.test.js:13`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/customerStages.test.js#L13)
- Опыт участника · Клиент указывает желаемый день без выбора интервала. До поездки ждёт сообщение «Можно забирать», даже если этот день уже наступил.
- Приёмка · Согласованный срок виден отдельно. Приглашаем только после подтверждения в 1С, что вся партия подготовлена и доступна к выдаче.
- AC-07-19 · Добавить проверку CJM · [SHIP-04](../plans/2026-12-28-ll-ship.md#ship-04)

### LL38-07-20

**Способ оплаты по умолчанию** · §07.20 · Основной путь · P1 · M03 / M04 / M05

**Частично** · Первым обычно выбран QR или наличные. При новой покупке снова берётся начало общего списка без учёта предыдущей оплаты и группы.

- Код · [`src/checkout.js:394`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L394), [`src/paymentMethods.js:13`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/paymentMethods.js#L13), [`src/paymentSettings.js:21`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/paymentSettings.js#L21)
- Проверки · Смежный · [`test/checkout.test.js:223`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L223), [`test/checkout.test.js:309`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L309)
- Опыт участника · При первой покупке выбрано «QR или наличные при получении». При повторной — последний использованный способ, доступный сейчас. Покупатель может изменить выбор.
- Приёмка · Сначала проверяем, какие способы доступны группе клиента. Если прошлый заказ оплачен по ссылке и этот способ доступен, снова выбираем «Оплата по ссылке».
- AC-07-20 · Добавить проверку CJM · [SHIP-05](../plans/2026-12-28-ll-ship.md#ship-05)

### LL38-07-21

**Платит другой получатель** · §07.21 · Основной путь · P0 · M03 / M04 / M05

**Не найдено** · При смене получателя показываются поля контактов. Предупреждения о необходимости оплаты при получении нет.

- Код · [`src/checkout.js:383`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L383), [`public/shop.js:596`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/shop.js#L596)
- Проверки · Нет · —
- Опыт участника · Если заказ получает другой человек и выбрана оплата при получении, покупатель видит предупреждение «Получателю потребуется оплатить заказ».
- Приёмка · Показываем только текст. Способ оплаты остаётся прежним. Когда покупатель выбирает «Я» или оплату по ссылке, предупреждение исчезает.
- AC-07-21 · Добавить проверку CJM · [SHIP-05](../plans/2026-12-28-ll-ship.md#ship-05)

### LL38-07-22

**Как менеджеру связаться с покупателем** · §07.22 · Основной путь · P1 · M03 / M04 / M05

**Частично** · Канал записывается в детали заказа и сводку менеджера. По умолчанию всегда звонок, предпочтение из профиля не читается.

- Код · [`src/checkout.js:390`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L390), [`src/checkout.js:177`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L177), [`src/checkout.js:196`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L196)
- Проверки · Смежный · [`test/deskEdit.test.js:166`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deskEdit.test.js#L166)
- Опыт участника · Подставляем предпочтительный способ связи из профиля. Покупатель может изменить его только для этого заказа.
- Приёмка · Менеджер видит выбранный канал в заказе и согласует детали с покупателем. Настройки профиля и уведомлений сохраняются. Получателю сообщаем только о доставке или самовывозе.
- AC-07-22 · Добавить проверку CJM · [SHIP-05](../plans/2026-12-28-ll-ship.md#ship-05)

### LL38-31-03

**Какой адрес выбрать** · §31.03 · Основной путь · P1 · M13

**Расхождение** · В повтор подставляется прежний адрес собственной доставки. Справочник адресов есть, но выбора питомника и подстановки его актуального адреса нет.

- Код · [`src/deskData.js:503`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskData.js#L503), [`src/deskForm.js:201`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskForm.js#L201), [`src/desk.js:124`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/desk.js#L124)
- Проверки · Смежный · [`test/clientAddresses.test.js:89`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/clientAddresses.test.js#L89), [`test/desk.test.js:623`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/desk.test.js#L623)
- Опыт участника · Даже если в карточке выбран «Берег Кубани», при повторе менеджер выбирает питомник заново. Возможен общий заказ без привязки.
- Приёмка · Если питомников несколько, предлагаем выбор. Берём текущий адрес питомника, для общего заказа — основной адрес клиента. В прежнем заказе адрес сохраняется.
- AC-31-03 · Добавить проверку CJM · [SHIP-01](../plans/2026-12-28-ll-ship.md#ship-01)

### LL38-31-04

**Получатель и покупатель** · §31.04 · Основной путь · P1 · M13

**Расхождение** · Получатель отделён от покупателя в заказе. Нет независимой книги получателей, а ручную СМС с платёжной ссылкой можно адресовать получателю.

- Код · [`src/checkout.js:161`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L161), [`src/deskData.js:384`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskData.js#L384), [`src/payments/orderBill.js:19`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/payments/orderBill.js#L19)
- Проверки · Смежный · [`test/deskEdit.test.js:166`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deskEdit.test.js#L166), [`test/orderPaymentLinks.test.js:173`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderPaymentLinks.test.js#L173)
- Опыт участника · В «Контактах и адресах» есть отдельный список получателей с именами и телефонами. В него попадают и те, кого сохранил клиент. Выбор получателя не зависит от адреса.
- Приёмка · Номер для входа остаётся у покупателя. Другому получателю адресуются только сообщения о доставке или самовывозе. Его контакт не используется для поиска покупок владельца.
- AC-31-04 · Добавить проверку CJM · [SHIP-01](../plans/2026-12-28-ll-ship.md#ship-01)

### LL38-41-04

**Доставка до оформления** · §41.04 · Основной путь · P1 · M03

**Не найдено** · В корзине есть только товарный итог. Адрес, стоимость, пороги и даты рассчитываются на следующем шаге, проверки полноты партии нет.

- Код · [`src/checkout.js:266`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L266), [`src/checkout.js:363`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L363), [`public/shop.js:616`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/shop.js#L616)
- Проверки · Смежный · [`test/deliveryIntegration.test.js:123`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deliveryIntegration.test.js#L123)
- Опыт участника · Для сохранённого адреса показываем город и предварительную стоимость. При выполненном минимуме и наличии всей партии предлагаем ближайший рейс. Если до бесплатной доставки можно добрать, показываем прогресс.
- Приёмка · При нехватке дату всей партии согласует менеджер. Если тариф неизвестен, показываем итог без доставки и предлагаем согласование или самовывоз. На оформлении проверяем пороги маршрута.
- AC-41-04 · Добавить проверку CJM · [SHIP-02](../plans/2026-12-28-ll-ship.md#ship-02)

### LL38-48-04

**Выбор оплаты** · §48.04 · Рабочий вариант · P0 · M02 / M04

**Частично** · Оба начальных способа есть с формой «Любая». Ссылка исключает оплату при получении. Настройки общие, соответствие боевому документу 1С требует проверки.

- Код · [`src/paymentMethods.js:13`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/paymentMethods.js#L13), [`src/paymentMethods.js:17`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/paymentMethods.js#L17), [`src/paymentSettings.js:23`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/paymentSettings.js#L23)
- Проверки · Смежный · [`test/checkout.test.js:223`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L223), [`test/pickupSettings.test.js:170`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/pickupSettings.test.js#L170)
- Опыт участника · В обеих группах начинаем с «QR или наличные при получении» и «Оплата по ссылке». Другие способы появятся только при включении для группы.
- Приёмка · В модели для обоих способов задаём «Любая». По ссылке деньги при получении не принимаем. Настройку проверяем по документу 1С перед включением.
- AC-48-04 · Добавить проверку CJM · [SHIP-05](../plans/2026-12-28-ll-ship.md#ship-05)

### LL38-48-05

**Новый способ оплаты** · §48.05 · Рабочий вариант · P0 · M02 / M04

**Частично** · Настраиваются название, подсказка, тип приёма денег и форма 1С. Отключение сохраняет прежний заказ. Ограничить новый способ по группе нельзя.

- Код · [`src/paymentSettings.js:43`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/paymentSettings.js#L43), [`src/paymentSettings.js:57`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/paymentSettings.js#L57), [`src/checkout.js:168`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L168)
- Проверки · Смежный · [`test/pickupSettings.test.js:218`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/pickupSettings.test.js#L218), [`test/pickupSettings.test.js:170`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/pickupSettings.test.js#L170)
- Опыт участника · В списке видны название и подсказка. Если способ отключили в корзине, пользователь выбирает доступный. Старый заказ сохраняет свой способ.
- Приёмка · Администратор задаёт группы, подсказку, приём денег и форму в правилах оплаты 1С — «Наличная», «Безналичная», «Платежная карта», «СБП» или «Любая».
- AC-48-05 · Добавить проверку CJM · [SHIP-05](../plans/2026-12-28-ll-ship.md#ship-05)
