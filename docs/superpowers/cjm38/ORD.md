# ORD · Заказ и согласование

[Начало](../README.md) · [План](../plans/2026-12-28-ll-ord.md) · [Все требования](requirements.csv) · [Как читать](README.md)

Версия заказа, списание, взятие и согласование до экспорта.

Сценариев с этим основным модулем — 29. Код и тесты привязаны к `b550e71`. Учитывайте обе части приёмки и результат каждой связанной задачи.

### LL38-06-06

**Оформляет новый заказ** · §06.06 · Основной путь · P0 · M02 / M03

**Расхождение** · Баллы списываются при записи, отложенное остаётся. Оплата общая, баллы выбирают на оформлении. Автообмен в рознице допускает передачу до подтверждения.

- Код · [`src/services/placeOrder.js:53`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/placeOrder.js#L53), [`src/onec/intake.js:57`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/onec/intake.js#L57), [`src/onec/queue.js:38`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/onec/queue.js#L38)
- Проверки · Смежный · [`test/checkout.test.js:309`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L309), [`test/exchange.test.js:659`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/exchange.test.js#L659)
- Опыт участника · Способы оплаты зависят от группы клиента. Баллы выбирают в корзине, на оформлении сумму можно изменить. Списание произойдёт при создании заказа.
- Приёмка · При создании списываем выбранные баллы и показываем номер сайта. Все заказы передаём в 1С только после подтверждения менеджером. Неотмеченные позиции остаются в корзине.
- AC-06-06 · Добавить проверку CJM · [ORD-01](../plans/2026-12-28-ll-ord.md#ord-01)

### LL38-07-23

**Итог и кнопка на телефоне** · §07.23 · Основной путь · P0 · M03 / M04 / M05

**Частично** · Панель закреплена, сумма не раскрывает расчёт. Подпись «Без доставки» появляется при ожидании расчёта, неизвестный маршрут затем оценивается в 0 ₽.

- Код · [`src/checkout.js:422`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L422), [`public/style.css:1198`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/style.css#L1198), [`public/shop.js:623`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/shop.js#L623)
- Проверки · Нет · —
- Опыт участника · При прокрутке внизу остаются сумма и кнопка «Оформить заказ». По нажатию на сумму открывается подробный расчёт. Повторное нажатие сворачивает его.
- Приёмка · Показываем товары, скидки, списываемые баллы и доставку. Если тариф неизвестен, у суммы пишем «Без доставки», а в расчёте — «Стоимость согласует менеджер».
- AC-07-23 · Добавить проверку CJM · [ORD-01](../plans/2026-12-28-ll-ord.md#ord-01)

### LL38-07-24

**Оплата, баллы и отправка** · §07.24 · Основной путь · P0 · M03 / M04 / M05

**Частично** · Оформление без повторного СМС, списание защищено от дублей, при отмене возможен возврат. Выбор баллов начинается только на оформлении.

- Код · [`src/checkout.js:406`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L406), [`src/services/placeOrder.js:14`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/placeOrder.js#L14), [`src/services/placeOrder.js:56`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/placeOrder.js#L56)
- Проверки · Смежный · [`test/checkout.test.js:232`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L232), [`test/checkout.test.js:260`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L260), [`test/authSecurity.test.js:232`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/authSecurity.test.js#L232)
- Опыт участника · Переносим баллы из корзины. Выбранное вручную списание увеличивает только покупатель. После оформления сразу открывается карточка заказа. Повторного СМС нет.
- Приёмка · Проверяем способ оплаты, баланс и итог. Баллы списываем один раз при создании заказа и возвращаем при отмене.
- AC-07-24 · Добавить проверку CJM · [ORD-01](../plans/2026-12-28-ll-ord.md#ord-01)

### LL38-07-25

**Итог изменился при отправке** · §07.25 · Основной путь · P0 · M03 / M04 / M05

**Расхождение** · Смена цены возвращает в корзину без старого итога. При снижении баланса или лимита сервер уменьшает списание и может создать заказ с большей суммой к оплате без согласия.

- Код · [`src/services/placeOrder.js:27`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/placeOrder.js#L27), [`src/services/placeOrder.js:44`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/placeOrder.js#L44), [`src/routes/checkout.js:81`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/checkout.js#L81)
- Проверки · Прямой · другое правило · [`test/checkout.test.js:232`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L232), [`test/checkout.test.js:384`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L384)
- Опыт участника · Если сумма выросла или снизилась, покупатель видит причину, прежний и новый итог. Чтобы принять новую сумму, он снова нажимает «Оформить заказ».
- Приёмка · При любом изменении суммы останавливаем отправку. Поля сохраняем. До подтверждения заказ не создаём и баллы не списываем. При повторном нажатии снова сверяем условия.
- AC-07-25 · Заменить старое ожидание · [ORD-01](../plans/2026-12-28-ll-ord.md#ord-01)

### LL38-07-26

**Акция «2 + 1» закончилась** · §07.26 · Основной путь · P0 · M03 / M04 / M05

**Расхождение** · Изменение акции останавливает отправку и возвращает в корзину. Выбора между двумя и тремя банками на оформлении нет.

- Код · [`src/services/checkoutConfig.js:35`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/checkoutConfig.js#L35), [`src/services/placeOrder.js:27`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/placeOrder.js#L27), [`src/routes/checkout.js:81`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/checkout.js#L81)
- Проверки · Смежный · [`test/shopProductOffers.test.js:65`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/shopProductOffers.test.js#L65)
- Опыт участника · Прямо в оформлении покупатель выбирает «Оставить 3 за 450 ₽» или «Убрать третью, 2 за 300 ₽». Остальные товары остаются на месте.
- Приёмка · Объясняем, что третья банка теперь стоит 150 ₽. Пересчитываем скидки, баллы, доставку и итог. После выбора покупатель видит обновлённый состав и сам отправляет заказ.
- AC-07-26 · Добавить проверку CJM · [ORD-01](../plans/2026-12-28-ll-ord.md#ord-01)

### LL38-07-27

**Выбранный рейс заполнен** · §07.27 · Основной путь · P0 · M03 / M04 / M05

**Частично** · Закрытый день и прошедшая отсечка учитываются. Можно выбрать доступный рейс, но вместимость не проверяется и согласования при наличии дат нет.

- Код · [`src/delivery/engine.js:14`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/delivery/engine.js#L14), [`src/delivery/ticket.js:43`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/delivery/ticket.js#L43), [`public/deliveryCheckout.js:219`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/deliveryCheckout.js#L219)
- Проверки · Смежный · [`test/deliveryIntegration.test.js:8`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deliveryIntegration.test.js#L8), [`test/deliveryEngine.test.js:50`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deliveryEngine.test.js#L50)
- Опыт участника · Вместо недоступного рейса покупатель видит свободные даты и кнопку «Согласовать другую дату с менеджером». Заполнять форму заново не нужно.
- Приёмка · Снимаем прежний выбор. Новый день выбирает покупатель. При согласовании сохраняем пожелания и известный тариф. В заказе показываем «Дату согласует менеджер».
- AC-07-27 · Добавить проверку CJM · [ORD-01](../plans/2026-12-28-ll-ord.md#ord-01)

### LL38-07-28

**Сразу в карточку заказа** · §07.28 · Основной путь · P0 · M03 / M04 / M05

**Расхождение** · Успех и повтор с тем же ключом ведут в карточку. Нет автоматического поиска после обрыва, в розничном автообмене новый заказ уже может уйти в 1С.

- Код · [`src/routes/checkout.js:74`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/checkout.js#L74), [`src/routes/checkout.js:90`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/checkout.js#L90), [`src/onec/queue.js:38`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/onec/queue.js#L38)
- Проверки · Смежный · [`test/checkout.test.js:232`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L232), [`test/exchange.test.js:659`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/exchange.test.js#L659)
- Опыт участника · После успешного оформления сразу открывается карточка заказа. В ней видны номер, статус, товары и количество, итог, оплата, получение и дальнейшие действия.
- Приёмка · Списываем выбранные баллы один раз. Если связь прервалась, проверяем, создан ли заказ, и открываем найденный. Передаём заказ в 1С только после подтверждения менеджером.
- AC-07-28 · Добавить проверку CJM · [ORD-02](../plans/2026-12-28-ll-ord.md#ord-02)

### LL38-07-29

**Пока менеджер не взял заказ** · §07.29 · Основной путь · P0 · M03 / M04 / M05

**Не найдено** · Клиенту доступны просмотр и повтор. Изменение существующего заказа под тем же номером реализовано в рабочем месте сотрудника.

- Код · [`src/routes/checkout.js:39`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/checkout.js#L39), [`src/desk.js:177`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/desk.js#L177)
- Проверки · Смежный · [`test/deskEdit.test.js:166`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deskEdit.test.js#L166)
- Опыт участника · Покупатель нажимает «Изменить заказ». Можно изменить состав, количество, адрес, дату, получателя и способ оплаты. Номер заказа сохраняется.
- Приёмка · Показываем прежний и новый итог. Проверяем цены, акции, баллы, доставку и доступность даты. Сохраняем изменения после подтверждения покупателем. Баллы повторно не списываем.
- AC-07-29 · Добавить проверку CJM · [ORD-03](../plans/2026-12-28-ll-ord.md#ord-03)

### LL38-07-30

**Менеджер взял заказ в работу** · §07.30 · Основной путь · P0 · M03 / M04 / M05

**Не найдено** · В карточке покупателя нет правки и отмены на любом этапе. Переход к связи с менеджером после взятия заказа не реализован.

- Код · [`src/checkout.js:484`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L484), [`src/desk.js:177`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/desk.js#L177), [`src/desk.js:237`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/desk.js#L237)
- Проверки · Нет · —
- Опыт участника · Кнопка «Изменить заказ» исчезает. Чтобы внести правки, покупатель выбирает «Связаться с менеджером» и может позвонить или написать. Отмена пока доступна.
- Приёмка · При сохранении проверяем этап ещё раз. Если менеджер взял заказ во время правки, показываем разницу и предлагаем передать изменения менеджеру. В заказе пока действуют прежние условия.
- AC-07-30 · Добавить проверку CJM · [ORD-03](../plans/2026-12-28-ll-ord.md#ord-03)

### LL38-07-31

**Самостоятельная отмена до подтверждения** · §07.31 · Основной путь · P0 · M03 / M04 / M05

**Частично** · Однократный возврат при отмене сотрудником есть. Самостоятельной отмены и отображения суммы возврата баллов у покупателя нет.

- Код · [`src/desk.js:237`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/desk.js#L237), [`src/orderFlow.js:104`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/orderFlow.js#L104), [`src/checkout.js:484`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L484)
- Проверки · Смежный · [`test/checkout.test.js:260`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L260), [`test/orderLifecycle.test.js:84`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderLifecycle.test.js#L84)
- Опыт участника · Покупатель может сам отменить заказ, даже если менеджер уже работает с ним. После отмены видны статус «Заказ отменён» и количество возвращённых баллов.
- Приёмка · До подтверждения отменяем заказ на сайте. Автоматически возвращаем списанные баллы один раз и исключаем передачу в 1С. После подтверждения отмена только через менеджера. Обращение само по себе баланс не меняет.
- AC-07-31 · Добавить проверку CJM · [ORD-04](../plans/2026-12-28-ll-ord.md#ord-04)

### LL38-07-32

**Что видит покупатель во время согласования** · §07.32 · Основной путь · P0 · M03 / M04 / M05

**Расхождение** · Новый заказ отмечен «Новый», а складской этап может заменить эту надпись. Дата курьера выводится отдельно. Правил связи по группе и повторности нет.

- Код · [`src/orderStatus.js:4`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/orderStatus.js#L4), [`src/checkout.js:449`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L449), [`src/checkout.js:470`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L470)
- Проверки · Прямой · другое правило · [`test/customerStages.test.js:13`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/customerStages.test.js#L13)
- Опыт участника · До и после взятия в работу статус один — «Заказ согласовывается». Срок ответа и время звонка не указываем. Дату и интервал доставки показываем отдельно.
- Приёмка · Сроки реакции остаются внутри отдела. Менеджер согласует первый заказ нового заводчика и каждую покупку владельца. При повторе заводчика связывается при изменениях или вопросах.
- AC-07-32 · Заменить старое ожидание · [ORD-05](../plans/2026-12-28-ll-ord.md#ord-05)

### LL38-07-33

**Заказ уже назначен менеджеру** · §07.33 · Основной путь · P0 · M03 / M04 / M05

**Частично** · Назначение ответственного меняет рабочую очередь. Отдельного взятия в работу, ограничивающего клиентскую правку, и кнопок правки или отмены у клиента нет.

- Код · [`src/desk.js:41`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/desk.js#L41), [`src/checkout.js:484`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L484), [`src/desk.js:237`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/desk.js#L237)
- Проверки · Смежный · [`test/desk.test.js:276`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/desk.test.js#L276)
- Опыт участника · Повторный заказ сразу попадает к своему менеджеру. Покупатель по-прежнему может нажать «Изменить заказ», даже если сотрудник уже открыл карточку.
- Приёмка · Только кнопка «Взять в работу» закрывает самостоятельную правку. Назначение менеджера и просмотр карточки оставляют эту возможность. Отмена доступна до подтверждения.
- AC-07-33 · Добавить проверку CJM · [ORD-03](../plans/2026-12-28-ll-ord.md#ord-03)

### LL38-07-34

**Менеджер начал работу во время правки** · §07.34 · Основной путь · P0 · M03 / M04 / M05

**Не найдено** · Версии и черновики привязаны к редактору из числа сотрудников. Покупатель не может сохранить свои отличия и передать их менеджеру.

- Код · [`src/deskEdit.js:143`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskEdit.js#L143), [`src/orderDraft.js:45`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/orderDraft.js#L45)
- Проверки · Смежный · [`test/deskEdit.test.js:402`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deskEdit.test.js#L402)
- Опыт участника · Покупатель видит, что успел поменять, и может одной кнопкой «Передать изменения менеджеру». До передачи черновик виден только покупателю.
- Приёмка · Сохраняем черновик и показываем отличия от текущего заказа. При передаче менеджер получает список правок к тому же номеру. До согласования состав, сумма и баллы остаются прежними.
- AC-07-34 · Добавить проверку CJM · [ORD-03](../plans/2026-12-28-ll-ord.md#ord-03)

### LL38-07-35

**Причина отмены по желанию** · §07.35 · Основной путь · P0 · M03 / M04 / M05

**Не найдено** · У покупателя нет формы отмены. Для отдельной служебной операции причина обязательна, тест проверяет возврат баллов сотрудником.

- Код · [`src/orderFlow.js:69`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/orderFlow.js#L69), [`src/deskData.js:839`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskData.js#L839), [`src/checkout.js:484`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L484)
- Проверки · Смежный · [`test/orderLifecycle.test.js:84`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderLifecycle.test.js#L84)
- Опыт участника · Можно выбрать причину из списка, написать свой вариант в поле «Другое» или просто подтвердить отмену. Если передумали, есть кнопка «Оставить заказ».
- Приёмка · Пустой ответ допустим. Перед отменой ещё раз проверяем статус. Если заказ уже подтверждён, предлагаем связаться с менеджером. При успешной отмене возвращаем баллы один раз.
- AC-07-35 · Добавить проверку CJM · [ORD-04](../plans/2026-12-28-ll-ord.md#ord-04)

### LL38-08-02

**Новый заводчик · первый заказ** · §08.02 · Основной путь · P0 · M01 / M12

**Расхождение** · После оформления связь обещана лишь при уточнениях. Кнопка подтверждения скрыта от менеджера, автоматическая розница допускает отправку до согласования.

- Код · [`src/checkout.js:450`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L450), [`src/deskView.js:459`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskView.js#L459), [`src/onec/queue.js:41`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/onec/queue.js#L41)
- Проверки · Смежный · [`test/leadOrders.test.js:205`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/leadOrders.test.js#L205), [`test/exchange.test.js:659`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/exchange.test.js#L659)
- Опыт участника · «Менеджер свяжется с вами, чтобы согласовать заказ». Даже когда есть все товары и выбран доступный рейс, нужно согласование.
- Приёмка · Связаться по каналу из заказа. Сверить товары, цены, получение, оплату и итог. Нажать «Согласовано с клиентом · Подтвердить». В истории сохраняем имя сотрудника и время.
- AC-08-02 · Добавить проверку CJM · [ORD-05](../plans/2026-12-28-ll-ord.md#ord-05)

### LL38-08-03

**Заводчик · повтор или прежняя покупка в архиве** · §08.03 · Основной путь · P0 · M01 / M12

**Частично** · Сотрудник видит связанные покупки 1С. Признак первой покупки для лояльности считается по доставленным заказам сайта, правила звонка по архиву нет.

- Код · [`src/deskData.js:476`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskData.js#L476), [`src/deskData.js:608`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskData.js#L608), [`src/points.js:114`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L114)
- Проверки · Смежный · [`test/managerClients.test.js:124`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managerClients.test.js#L124), [`test/leadOrders.test.js:227`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/leadOrders.test.js#L227)
- Опыт участника · Если ничего не изменилось, клиенту не требуется отвечать на звонок. Первый заказ на сайте после однозначно установленной прежней покупки считается повторным для обслуживания.
- Приёмка · Проверить и подтвердить заказ. Связаться при нехватке, неизвестном маршруте, вопросах, изменении состава, цены или даты. Уточнить пожелания по времени и запрос другой даты.
- AC-08-03 · Добавить проверку CJM · [ORD-05](../plans/2026-12-28-ll-ord.md#ord-05)

### LL38-08-04

**Владелец · первый и повторные заказы** · §08.04 · Основной путь · P0 · M01 / M12

**Расхождение** · Назначение действует на следующие заказы, но отдельной группы владельцев нет. Розничный обмен может начаться без обязательного контакта.

- Код · [`src/db/accounts-and-orders.sql:8`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/db/accounts-and-orders.sql#L8), [`src/deskData.js:220`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskData.js#L220), [`src/onec/queue.js:41`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/onec/queue.js#L41)
- Проверки · Смежный · [`test/exchange.test.js:659`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/exchange.test.js#L659), [`test/leadOrders.test.js:183`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/leadOrders.test.js#L183)
- Опыт участника · Условия одинаковы для владельцев по приглашению и по одобренной заявке. Повторной проверки права на вступление нет. Менеджер согласует каждую покупку.
- Приёмка · Первый заказ взять из общей очереди. Следующие остаются у того же менеджера. Связываться с покупателем по каналу из заказа при каждой покупке, включая полный повтор.
- AC-08-04 · Добавить проверку CJM · [ORD-05](../plans/2026-12-28-ll-ord.md#ord-05)

### LL38-08-05

**Оформление менеджером** · §08.05 · Основной путь · P0 · M01 / M12

**Расхождение** · Единственная кнопка создаёт заказ с защитой от повторного списания. При включённой автоматической рознице сразу запускается обмен, выбора между двумя действиями нет.

- Код · [`src/deskForm.js:389`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskForm.js#L389), [`src/deskData.js:751`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskData.js#L751), [`src/onec/intake.js:60`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/onec/intake.js#L60)
- Проверки · Прямой · другое правило · [`test/desk.test.js:972`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/desk.test.js#L972), [`test/exchange.test.js:636`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/exchange.test.js#L636)
- Опыт участника · При создании появляется номер заказа сайта и один раз списываются выбранные баллы. Повторный звонок после уже состоявшегося согласования не нужен.
- Приёмка · «Создать» сохраняет заказ на сайте без передачи в 1С. «Создать и подтвердить» сразу ставит согласованный заказ в очередь 1С. Если есть вопросы, выбрать «Создать».
- AC-08-05 · Заменить старое ожидание · [ORD-06](../plans/2026-12-28-ll-ord.md#ord-06)

### LL38-09-01

**Заказ оформил клиент или менеджер** · §09.01 · Основной путь · P0 · M05

**Расхождение** · Страница обещает контакт лишь при вопросах. Нет развилки по группе и первой покупке.

- Код · [`src/checkout.js:450`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L450)
- Проверки · Смежный · [`test/customerStages.test.js:13`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/customerStages.test.js#L13)
- Опыт участника · В карточке № 101 видны «Заказ согласовывается», состав, итог, баллы, дата или пометка о согласовании и следующий шаг. При неизвестном тарифе пишем «Без доставки».
- Приёмка · При первом заказе заводчика и любом заказе владельца сообщить о предстоящем согласовании. При повторе без изменений заводчику достаточно статуса проверки. Внутреннюю очередь не показывать.
- AC-09-01 · Добавить проверку CJM · [ORD-05](../plans/2026-12-28-ll-ord.md#ord-05)

### LL38-09-02

**После заказа что-то изменилось** · §09.02 · Основной путь · P0 · M05

**Расхождение** · Для акционных строк правка запрещена, при превышении лимита отказ вместо возврата разницы.

- Код · [`src/deskEdit.js:233`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskEdit.js#L233), [`src/deskEdit.js:238`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskEdit.js#L238)
- Проверки · Смежный · [`test/deskEdit.test.js:726`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deskEdit.test.js#L726)
- Опыт участника · В «Что изменилось» сравниваем первый подтверждённый заказ с текущим. Согласованную с менеджером дату повторно подтверждать не нужно.
- Приёмка · Согласовать изменения с клиентом. Пересчитать скидки и лимит баллов. При превышении лимита предлагаем вернуть разницу на баланс. Увеличение списания требует согласия клиента.
- AC-09-02 · Добавить проверку CJM · [ORD-01](../plans/2026-12-28-ll-ord.md#ord-01)

### LL38-09-08

**Получение, отмена или проблема с заказом** · §09.08 · Основной путь · P0 · M05

**Частично** · Отмена сотрудником защищает баллы, покупательского POST для самостоятельной отмены нет.

- Код · [`src/orderFlow.js:88`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/orderFlow.js#L88), [`src/orderFlow.js:104`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/orderFlow.js#L104), [`src/routes/checkout.js:50`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/checkout.js#L50)
- Проверки · Смежный · [`test/orderLifecycle.test.js:84`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderLifecycle.test.js#L84)
- Опыт участника · При полной отгрузке курьерского заказа — «Заказ у курьера». Отдельно вручение не фиксируем. При отмене покупатель видит отдельно возврат баллов и денег.
- Приёмка · До подтверждения покупатель отменяет сам, позже — через менеджера. При отмене баллы возвращаются один раз. Запрос баланс не меняет. Денежный возврат проверяем отдельно.
- AC-09-08 · Добавить проверку CJM · [ORD-04](../plans/2026-12-28-ll-ord.md#ord-04)

### LL38-27-01

**Проверить условия перед подтверждением** · §27.01 · Основной путь · P0 · M05 / M12 / M14

**Частично** · Из заказа открывается история, видны наличие, скидки, баллы и доставка. Группа клиента и признак повтора по архивной покупке не выведены.

- Код · [`src/deskView.js:526`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskView.js#L526), [`src/deskView.js:557`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskView.js#L557), [`src/deskData.js:608`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskData.js#L608)
- Проверки · Смежный · [`test/desk.test.js:598`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/desk.test.js#L598), [`test/managerClients.test.js:124`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managerClients.test.js#L124)
- Опыт участника · Видны группа клиента, предыдущие заказы, товары, наличие на складе, скидки, баллы, способ оплаты, дата и стоимость доставки.
- Приёмка · Когда история подтверждена, прежняя покупка в розничном архиве делает заказ заводчика повторным. Первую покупку на сайте отдельно не считаем.
- AC-27-01 · Добавить проверку CJM · [ORD-05](../plans/2026-12-28-ll-ord.md#ord-05)

### LL38-27-02

**Когда обязателен контакт** · §27.02 · Основной путь · P0 · M05 / M12 / M14

**Расхождение** · Сервер принимает подтверждение и записывает автора. Интерфейс обеих рабочих ролей скрывает эту кнопку, обязательность контакта по типу клиента не проверяется.

- Код · [`src/deskView.js:459`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskView.js#L459), [`src/deskData.js:882`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskData.js#L882), [`src/orderAudit.js:83`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/orderAudit.js#L83)
- Проверки · Прямой · другое правило · [`test/leadOrders.test.js:185`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/leadOrders.test.js#L185), [`test/leadOrders.test.js:205`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/leadOrders.test.js#L205)
- Опыт участника · С новым заводчиком согласовать первый заказ. С владельцем щенка или котёнка — каждый заказ. С прежним заводчиком связаться при изменениях или вопросах.
- Приёмка · Кнопка «Согласовано с клиентом · Подтвердить» одновременно фиксирует решение, имя сотрудника и время. Для повторного заказа заводчика без изменений — «Подтвердить».
- AC-27-02 · Заменить старое ожидание · [ORD-05](../plans/2026-12-28-ll-ord.md#ord-05)

### LL38-27-04

**Оформление самим менеджером** · §27.04 · Основной путь · P0 · M05 / M12 / M14

**Расхождение** · Форма имеет один вариант создания. Автоматическая розница сразу ставит заказ в очередь. Назначение в транзакции распространяется и на свободный архив.

- Код · [`src/deskForm.js:389`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskForm.js#L389), [`src/deskData.js:616`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskData.js#L616), [`src/deskData.js:755`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskData.js#L755), [`src/onec/intake.js:60`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/onec/intake.js#L60)
- Проверки · Прямой · другое правило · [`test/leadOrders.test.js:312`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/leadOrders.test.js#L312), [`test/exchange.test.js:636`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/exchange.test.js#L636)
- Опыт участника · Если уже всё согласовано, использовать «Создать и подтвердить». Если остались вопросы — «Создать», затем вернуться из списка дел.
- Приёмка · В первом случае заказ сразу ставим в очередь передачи. Во втором он остаётся на сайте. Свободный новый клиент после успешного создания переходит оформившему заказ сотруднику. Прежних клиентов без ответственного назначает главный менеджер.
- AC-27-04 · Заменить старое ожидание · [ORD-06](../plans/2026-12-28-ll-ord.md#ord-06)

### LL38-41-07

**Заказ создан** · §41.07 · Основной путь · P0 · M03

**Расхождение** · Заказ открывается, незаказанные позиции остаются. Повтор ключа защищён, автоматического восстановления после обрыва нет. В рознице возможен ранний обмен с 1С.

- Код · [`src/routes/checkout.js:90`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/checkout.js#L90), [`src/services/placeOrder.js:58`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/placeOrder.js#L58), [`src/onec/queue.js:38`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/onec/queue.js#L38)
- Проверки · Смежный · [`test/checkout.test.js:232`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L232), [`test/checkout.test.js:309`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L309), [`test/exchange.test.js:659`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/exchange.test.js#L659)
- Опыт участника · Сразу открываем карточку заказа с номером, статусом, составом и следующим шагом. Отложенные и временно недоступные товары остаются в корзине.
- Приёмка · При обрыве связи проверяем, создан ли заказ, чтобы не задвоить заказ или списание. Заказ уходит в 1С после подтверждения менеджером. Дальнейшие действия описаны в разделах 7 и 8.
- AC-41-07 · Добавить проверку CJM · [ORD-02](../plans/2026-12-28-ll-ord.md#ord-02)

### LL38-50-01

**Форма не отправилась** · §50.01 · Рабочий вариант · P0 · M03 / M04 / M05

**Частично** · Браузер выделяет пустые поля и фокусирует первое. Сервер показывает ошибки общим списком, улица без номера не выявляется. Неизвестный маршрут считается бесплатным.

- Код · [`public/shop.js:684`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/shop.js#L684), [`src/checkout.js:128`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L128), [`src/checkout.js:324`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L324)
- Проверки · Смежный · [`test/checkout.test.js:279`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L279), [`test/deliveryIntegration.test.js:166`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deliveryIntegration.test.js#L166)
- Опыт участника · Возле поля видно, что исправить. Например, в адресе нет номера дома. Товары, получатель и комментарий остаются на месте.
- Приёмка · Переводим к первому полю с ошибкой. Если адрес заполнен, а маршрут неизвестен, оставляем возможность согласовать условия с менеджером.
- AC-50-01 · Добавить проверку CJM · [ORD-02](../plans/2026-12-28-ll-ord.md#ord-02)

### LL38-50-02

**После нажатия пропала связь** · §50.02 · Рабочий вариант · P0 · M03 / M04 / M05

**Частично** · Повтор той же формы возвращает прежний номер без второго списания. Нет сохранения попытки в браузере и автоматической проверки результата при восстановлении связи.

- Код · [`src/services/placeOrder.js:13`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/placeOrder.js#L13), [`src/routes/checkout.js:74`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/checkout.js#L74), [`public/shop.js:695`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/shop.js#L695)
- Проверки · Смежный · [`test/checkout.test.js:232`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L232), [`test/checkout.test.js:260`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L260)
- Опыт участника · При возвращении видно «Проверяем, оформлен ли заказ». Если заказ уже есть, открывается его карточка. Иначе можно продолжить оформление.
- Приёмка · Проверяем одну попытку по её номеру. Повторное нажатие с теми же данными возвращает тот же результат. До выяснения не создаём новый заказ и не списываем баллы снова.
- AC-50-02 · Добавить проверку CJM · [ORD-02](../plans/2026-12-28-ll-ord.md#ord-02)

### LL38-50-03

**Два человека меняют заказ** · §50.03 · Рабочий вариант · P0 · M03 / M04 / M05

**Не найдено** · Проверка версии и сохранение черновика есть у сотрудников. В кабинете покупателя нет собственной правки, сравнения с сохранённым заказом и передачи отличий.

- Код · [`src/deskEdit.js:143`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskEdit.js#L143), [`src/orderDraft.js:45`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/orderDraft.js#L45), [`src/routes/checkout.js:39`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/checkout.js#L39)
- Проверки · Смежный · [`test/deskEdit.test.js:402`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deskEdit.test.js#L402), [`test/deskEdit.test.js:575`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deskEdit.test.js#L575)
- Опыт участника · Покупатель видит сохранённую версию рядом со своими правками. Можно оставить актуальный заказ или передать отличия менеджеру.
- Приёмка · Перед записью сверяем время последнего изменения и этап. Сохраняем обе версии для сравнения. Менеджер согласует только то, что ещё расходится.
- AC-50-03 · Добавить проверку CJM · [ORD-03](../plans/2026-12-28-ll-ord.md#ord-03)

### LL38-50-05

**Отмена после подтверждения** · §50.05 · Рабочий вариант · P0 · M03 / M04 / M05

**Частично** · При служебной отмене предусмотрены проверка оплаты и склада, очередь 1С и возврат баллов. Клиентского обращения из карточки и уведомления об окончательной отмене не найдено.

- Код · [`src/orderFlow.js:88`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/orderFlow.js#L88), [`src/onec/queue.js:198`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/onec/queue.js#L198), [`src/deskData.js:822`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskData.js#L822)
- Проверки · Смежный · [`test/orderDispatch.test.js:236`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderDispatch.test.js#L236), [`test/orderLifecycle.test.js:84`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderLifecycle.test.js#L84)
- Опыт участника · Покупатель связывается с менеджером. Пока возможность остановить заказ проверяют, видны прежние условия. Об окончательной отмене приходит сообщение.
- Приёмка · Менеджер сверяет склад и 1С. Если выдачу остановили, подтверждает отмену и проверяет деньги и баллы. Если товар уже у покупателя, обсуждает возврат.
- AC-50-05 · Добавить проверку CJM · [ORD-04](../plans/2026-12-28-ll-ord.md#ord-04)
