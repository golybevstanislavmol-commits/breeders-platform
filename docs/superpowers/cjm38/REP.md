# REP · Повторные покупки и работа отдела

[Начало](../README.md) · [План](../plans/2026-12-28-ll-rep.md) · [Все требования](requirements.csv) · [Как читать](README.md)

Контекст клиента и повтор по фактическому составу. Контакты отдела отделены от согласия на автоматические напоминания.

Сценариев с этим основным модулем — 42. Код и тесты привязаны к `b550e71`. Учитывайте обе части приёмки и результат каждой связанной задачи.

### LL38-03-06

**Хочет повторить привычную покупку** · §03.06 · Основной путь · P1 · M01

**Частично** · При повторе исключены подарочные единицы и заменённые артикулы. Сообщается только число добавленных позиций, без сравнения цен и списка пропусков.

- Код · [`src/routes/checkout.js:50`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/checkout.js#L50), [`src/routes/checkout.js:63`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/checkout.js#L63)
- Проверки · Смежный · [`test/shopProductOffers.test.js:20`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/shopProductOffers.test.js#L20), [`test/checkout.test.js:309`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L309)
- Опыт участника · «Повторить заказ» переносит весь заказ в корзину по текущим ценам. Показываем, какие фасовки недоступны, какие цены поменялись и какие акции применились.
- Приёмка · Подарок из прошлого заказа не превращаем в платную позицию. Можно исправить количество, выбрать доступный адрес и заново подтвердить итог.
- AC-03-06 · Добавить проверку CJM · [REP-03](../plans/2026-12-28-ll-rep.md#rep-03)

### LL38-07-36

**Вернуть товары в корзину** · §07.36 · Основной путь · P1 · M03 / M04 / M05

**Частично** · Доступен общий повтор, вычитаются подарки отдельным артикулом, но не бесплатная единица «2 + 1». Совпавшие количества объединяются по максимуму без выбора, недоступные пропускаются.

- Код · [`src/checkout.js:484`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L484), [`src/routes/checkout.js:54`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/checkout.js#L54), [`src/routes/checkout.js:60`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/checkout.js#L60)
- Проверки · Смежный · [`test/shopProductOffers.test.js:106`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/shopProductOffers.test.js#L106), [`test/checkout.test.js:309`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L309)
- Опыт участника · У отменённого заказа есть кнопка «Вернуть товары в корзину». Корзина меняется только после нажатия. Показываем актуальные цены и акции. Покупатель сам решает, оформлять ли новый заказ.
- Приёмка · Совпавшие фасовки предлагаем довести до нужного количества или добавить сверх имеющегося. Старые подарки не превращаем в платные позиции. Недоступные товары отмечаем и исключаем из итога.
- AC-07-36 · Добавить проверку CJM · [REP-03](../plans/2026-12-28-ll-rep.md#rep-03)

### LL38-14-01

**«Повторить заказ»** · §14.01 · Основной путь · P2 · M07 / M13

**Частично** · Повтор переносит позиции в корзину без нового заказа. Из количества вычитаются акционные подарки, возвраты не учитываются.

- Код · [`src/checkout.js:484`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L484), [`src/routes/checkout.js:54`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/checkout.js#L54)
- Проверки · Смежный · [`test/checkout.test.js:309`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L309), [`test/shopProductOffers.test.js:106`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/shopProductOffers.test.js#L106)
- Опыт участника · Одна кнопка повторяет весь заказ. Выбор отдельных товаров на этом шаге не нужен. Количество и состав можно изменить в корзине до оформления.
- Приёмка · Повтор не создаёт новый заказ и не затрагивает прежние покупки, платежи и документы. Исключаем возвращённое количество. Из десяти мешков вернули один — подставляем девять.
- AC-14-01 · Добавить проверку CJM · [REP-03](../plans/2026-12-28-ll-rep.md#rep-03)

### LL38-14-02

**Такой товар уже есть в корзине** · §14.02 · Основной путь · P2 · M07 / M13

**Расхождение** · При совпадении товара сервер без выбора берёт максимум из двух количеств. Добавить весь повтор сверх имеющегося объёма нельзя.

- Код · [`src/routes/checkout.js:60`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/checkout.js#L60)
- Проверки · Смежный · [`test/checkout.test.js:309`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L309)
- Опыт участника · «В корзине 2 мешка». Покупатель выбирает «Довести до 9» или «Добавить ещё 9». До подтверждения виден итог — 9 или 11 мешков.
- Приёмка · Сравнивать одну и ту же фасовку. Другие товары оставлять без изменений. Если в корзине уже больше, предложить оставить текущий объём или добавить ещё.
- AC-14-02 · Добавить проверку CJM · [REP-03](../plans/2026-12-28-ll-rep.md#rep-03)

### LL38-14-03

**Цена или акция изменилась** · §14.03 · Основной путь · P2 · M07 / M13

**Расхождение** · Акции пересчитываются, их подарки вычитаются. Ручной подарок может стать платным. Старую цену рядом с новой не показывают, баллы выбирают только при оформлении.

- Код · [`src/routes/checkout.js:54`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/checkout.js#L54), [`src/routes/checkout.js:26`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/checkout.js#L26), [`src/checkout.js:408`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L408)
- Проверки · Смежный · [`test/shopProductOffers.test.js:20`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/shopProductOffers.test.js#L20), [`test/desk.test.js:761`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/desk.test.js#L761)
- Опыт участника · Видно, сколько товар стоил раньше и сколько стоит сейчас. Актуальные акции применяются заново. Подарок из прошлого заказа не превращается в платный товар.
- Приёмка · Считать по текущим условиям группы покупателя. Сумму списания выбирают в корзине, на оформлении её можно изменить. Старая оплата и прошлое списание баллов не переносятся.
- AC-14-03 · Добавить проверку CJM · [REP-03](../plans/2026-12-28-ll-rep.md#rep-03)

### LL38-14-04

**Нет товара или прежней фасовки** · §14.04 · Основной путь · P2 · M07 / M13

**Расхождение** · Активный товар с нулевым остатком переносится. Неактивные позиции пропускаются, при полной недоступности кнопка скрыта. Замены не предложены.

- Код · [`src/routes/checkout.js:56`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/checkout.js#L56), [`src/routes/checkout.js:63`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/checkout.js#L63), [`src/checkout.js:440`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L440)
- Проверки · Смежный · [`test/checkout.test.js:309`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L309)
- Опыт участника · Если позиция временно недоступна, сохраняем её с пометкой, исключаем из итога и предлагаем замену. Другую фасовку не подставляем. Если товар можно заказать, сохраняем весь объём и показываем статус наличия без точного остатка.
- Приёмка · При нехватке товара согласовать срок всей партии. Когда повторять нечего, объяснить причину, предложить каталог или помощь менеджера. Не очищать текущую корзину.
- AC-14-04 · Добавить проверку CJM · [REP-03](../plans/2026-12-28-ll-rep.md#rep-03)

### LL38-14-05

**Повторный заказ оформлен** · §14.05 · Основной путь · P2 · M07 / M13

**Расхождение** · Форма единая, прежний ответственный сохраняется. Различий по группе клиента нет, автоматическая розница допускает передачу без проверки менеджера.

- Код · [`src/routes/checkout.js:29`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/checkout.js#L29), [`src/deskData.js:220`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskData.js#L220), [`src/onec/queue.js:41`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/onec/queue.js#L41)
- Проверки · Смежный · [`test/leadOrders.test.js:183`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/leadOrders.test.js#L183), [`test/exchange.test.js:659`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/exchange.test.js#L659)
- Опыт участника · Клиент проверяет условия на одной странице. У владельца менеджер согласует каждый заказ. У заводчика без изменений повторный звонок не требуется.
- Приёмка · Проверить заказ и подтвердить передачу в 1С. Если изменились условия или есть вопросы, сначала согласовать их с клиентом. Независимо от способа оформления сохраняем прежнего ответственного.
- AC-14-05 · Добавить проверку CJM · [REP-03](../plans/2026-12-28-ll-rep.md#rep-03)

### LL38-14-06

**Привычный корм может заканчиваться** · §14.06 · Основной путь · P2 · M07 / M13

**Частично** · Медианы доступны в аналитике администратора. Прогноз даты строится по клиенту в целом. В кабинете нет предложения даты по корму и ручного выбора.

- Код · [`src/analytics.js:129`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analytics.js#L129), [`src/productInsights.js:49`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/productInsights.js#L49), [`src/analyticsViews.js:168`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analyticsViews.js#L168)
- Проверки · Смежный · [`test/onec.test.js:363`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/onec.test.js#L363), [`test/onec.test.js:443`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/onec.test.js#L443)
- Опыт участника · Клуб предлагает дату по истории покупок. Пример — заказы 15 января, 12 февраля и 12 марта. При интервале в четыре недели следующую покупку удобно запланировать на 9 апреля.
- Приёмка · Для прогноза предлагаем брать покупки одного корма, учитывать возвраты и исключать отмены. Если истории мало, предложить выбрать дату вручную. До согласия сообщений нет.
- AC-14-06 · Добавить проверку CJM · [REP-04](../plans/2026-12-28-ll-rep.md#rep-04)

### LL38-14-07

**Подключение и отмена напоминания** · §14.07 · Основной путь · P2 · M07 / M13

**Не найдено** · Доступны настройки сводки календаря и отдельный повтор заказа. Нет напоминания о корме, выбора каналов или снятия по новой покупке.

- Код · [`src/telegram.js:133`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/telegram.js#L133), [`src/routes/checkout.js:50`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/checkout.js#L50)
- Проверки · Нет · —
- Опыт участника · Можно выбрать Telegram, email или оба подключённых канала, перенести дату и отключить напоминание. Нажатие «Повторить заказ» открывает подбор количества в корзине.
- Приёмка · В выбранный день отправляем одно сообщение в каждый выбранный канал. Отключение отменяет будущую отправку. Если тот же товар заказали раньше, снимаем напоминание и закрываем задачу о повторе. Другие обещания сохраняем.
- AC-14-07 · Добавить проверку CJM · [REP-04](../plans/2026-12-28-ll-rep.md#rep-04)

### LL38-28-01

**Скоро повтор** · §28.01 · Основной путь · P2 · M12 / M13

**Частично** · В карточке видны последний день и общий интервал. Медиана по товару доступна в аналитике администратора, планирования контакта по фасовке нет.

- Код · [`src/analytics.js:128`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analytics.js#L128), [`src/productInsights.js:47`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/productInsights.js#L47), [`src/managerClients.js:308`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/managerClients.js#L308)
- Проверки · Смежный · [`test/onec.test.js:363`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/onec.test.js#L363), [`test/onec.test.js:435`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/onec.test.js#L435), [`test/onec.test.js:443`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/onec.test.js#L443)
- Опыт участника · В карточке видны привычный товар, даты последних покупок и ожидаемая дата следующей. Менеджер сам решает, брать ли клиента в работу.
- Приёмка · В примере используем три дня покупки одинаковой фасовки и типичный интервал между ними. Заказы с сайта и через менеджера учитываем вместе, исключая отмены и дубли.
- AC-28-01 · Добавить проверку CJM · [REP-04](../plans/2026-12-28-ll-rep.md#rep-04)

### LL38-28-02

**Задержка** · §28.02 · Основной путь · P2 · M12 / M13

**Частично** · Задержка определяется по интервалу всех закупок и видна в административной аналитике. Нет списка менеджера с датой и числом дней опоздания по корму.

- Код · [`src/analytics.js:133`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analytics.js#L133), [`src/analyticsViews.js:105`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analyticsViews.js#L105), [`src/analyticsViews.js:168`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analyticsViews.js#L168)
- Проверки · Смежный · [`test/onec.test.js:363`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/onec.test.js#L363)
- Опыт участника · В примере Светлана покупала корм 15 января, 12 февраля и 12 марта. Привычный интервал — 28 дней. Повтор ожидался 9 апреля. На 12 апреля задержка три дня.
- Приёмка · Показываем причину попадания в список. Выход за обычный интервал сам по себе не назначает звонок, не создаёт заказ и не рассылает сообщения.
- AC-28-02 · Добавить проверку CJM · [REP-04](../plans/2026-12-28-ll-rep.md#rep-04)

### LL38-28-03

**Истории мало** · §28.03 · Основной путь · P2 · M12 / M13

**Частично** · Для одной даты хранится признак разовой закупки без прогноза. Сотрудник не может назначить согласованное время контакта.

- Код · [`src/analytics.js:132`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analytics.js#L132), [`src/analytics.js:142`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analytics.js#L142), [`src/analyticsViews.js:187`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analyticsViews.js#L187)
- Проверки · Смежный · [`test/onec.test.js:443`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/onec.test.js#L443), [`test/managerClients.test.js:98`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managerClients.test.js#L98)
- Опыт участника · После единственной покупки предлагаем пометку «Мало истории». Если клиент сам попросил связаться в определённый день, запланировать обычный контакт.
- Приёмка · Прогноз не заменяет договорённость с клиентом. Не даём точный срок, если нет сопоставимых покупок.
- AC-28-03 · Добавить проверку CJM · [REP-04](../plans/2026-12-28-ll-rep.md#rep-04)

### LL38-28-04

**Можно ли связаться** · §28.04 · Основной путь · P2 · M12 / M13

**Частично** · Отметка запрета убирает ссылку для звонка и защищена от снятия менеджером. Выбора разрешений, даты и каналов по корму нет.

- Код · [`src/managerClients.js:268`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/managerClients.js#L268), [`src/analyticsViews.js:207`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analyticsViews.js#L207)
- Проверки · Смежный · [`test/managerClients.test.js:98`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managerClients.test.js#L98), [`test/deskStages.test.js:34`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deskStages.test.js#L34)
- Опыт участника · Перед контактом проверить имеющиеся разрешения. Менеджер сам выбирает подходящий способ связи в пределах разрешений.
- Приёмка · Автоматическое напоминание о корме требует согласия клиента. Он выбирает дату и каналы, может изменить или отключить напоминание. «Не связываться» исключает контакт по повтору.
- AC-28-04 · Добавить проверку CJM · [REP-04](../plans/2026-12-28-ll-rep.md#rep-04)

### LL38-28-05

**Взять в работу** · §28.05 · Основной путь · P2 · M12 / M13

**Расхождение** · Менеджеру и главному запрещена запись задачи и срока. Администратор может поставить дату клиенту без привязки к конкретному прогнозу.

- Код · [`src/analyticsViews.js:187`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analyticsViews.js#L187), [`src/analyticsViews.js:33`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analyticsViews.js#L33)
- Проверки · Смежный · [`test/managerClients.test.js:98`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managerClients.test.js#L98)
- Опыт участника · Нажать «Взять в работу», указать дату и время. Открыть из плана привычный товар, последнюю покупку и ожидаемую дату повтора.
- Приёмка · У одного прогноза предлагаем держать одну открытую задачу. Повторное открытие показывает уже назначенный контакт. Напоминание сотруднику ничего не отправляет покупателю.
- AC-28-05 · Добавить проверку CJM · [REP-04](../plans/2026-12-28-ll-rep.md#rep-04)

### LL38-28-06

**Покупатель оформил заказ раньше** · §28.06 · Основной путь · P2 · M12 / M13

**Не найдено** · Оба обработчика создают заказ без сопоставления с прогнозом. Нет связанной с фасовкой задачи или напоминания, которые можно снять.

- Код · [`src/services/placeOrder.js:55`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/placeOrder.js#L55), [`src/deskData.js:755`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskData.js#L755)
- Проверки · Нет · —
- Опыт участника · Если заказан тот же корм, пропускаем запланированный контакт. Если клиент купил другой товар, договорённость о корме остаётся.
- Приёмка · При совпадении товара автоматически закрываем связанную задачу о повторе и снимаем напоминание клиента. Не трогаем другие обещания. Для точного совпадения в примере сверяем и фасовку.
- AC-28-06 · Добавить проверку CJM · [REP-05](../plans/2026-12-28-ll-rep.md#rep-05)

### LL38-28-07

**Результат повторной покупки** · §28.07 · Основной путь · P2 · M12 / M13

**Расхождение** · Новые заказы видны сразу. Аналитика уже учитывает подтверждённые заказы сайта, не требуя полной оплаты и отгрузки в 1С или вычета возвратов.

- Код · [`src/deskData.js:280`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskData.js#L280), [`src/analytics.js:169`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analytics.js#L169), [`src/analyticsViews.js:126`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analyticsViews.js#L126)
- Проверки · Смежный · [`test/desk.test.js:315`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/desk.test.js#L315), [`test/onec.test.js:435`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/onec.test.js#L435)
- Опыт участника · Менеджер видит новый заказ сразу, даже когда его ещё нет среди засчитанных покупок. Товар уже заказан, повторно предлагать его не нужно.
- Приёмка · Для результата сотрудника ждём полную оплату и полную отгрузку в 1С. Возвраты вычитаем. Такой же порядок для заказов, принятых по телефону.
- AC-28-07 · Добавить проверку CJM · [REP-06](../plans/2026-12-28-ll-rep.md#rep-06)

### LL38-29-01

**Что требует внимания** · §29.01 · Основной путь · P0 · M12 / M14

**Частично** · Есть переходы к свободным клиентам и заказам. Свободный архив исключён из обычного списка клиентов, единой очереди просроченных дел и заявок нет.

- Код · [`src/managerClients.js:131`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/managerClients.js#L131), [`src/deskOrderFilters.js:106`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskOrderFilters.js#L106), [`src/department.js:20`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/department.js#L20)
- Проверки · Смежный · [`test/managerClients.test.js:169`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managerClients.test.js#L169), [`test/leadOrders.test.js:146`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/leadOrders.test.js#L146)
- Опыт участника · Главный менеджер видит просроченные действия, очередь заказов и заявок без исполнителя, а также прежних клиентов, которым нужно назначить ответственного.
- Приёмка · При переходе из показателя открывается соответствующий список. Заказ без исполнителя может быть просрочен. В числе дел этот заказ учитываем один раз.
- AC-29-01 · Добавить проверку CJM · [REP-06](../plans/2026-12-28-ll-rep.md#rep-06)

### LL38-29-03

**Загрузка сотрудников** · §29.03 · Основной путь · P0 · M12 / M14

**Частично** · Главный видит число клиентов и может передать их. Сроки контактов доступны в отчёте администратора. Нет временных замен, назначения заявок и причины передачи.

- Код · [`src/managerClients.js:137`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/managerClients.js#L137), [`src/analyticsViews.js:138`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analyticsViews.js#L138), [`src/analyticsViews.js:193`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analyticsViews.js#L193)
- Проверки · Смежный · [`test/managerClients.test.js:169`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managerClients.test.js#L169), [`test/managerAssignment.test.js:95`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managerAssignment.test.js#L95)
- Опыт участника · Видны открытые дела и просрочки у каждого сотрудника. Главный менеджер может назначить исполнителя заявки и передать клиента вместе с открытыми делами.
- Приёмка · Уход в отпуск меняет исполнителей только на время отсутствия. При постоянной передаче сохраняем автора решения, причину и дату.
- AC-29-03 · Добавить проверку CJM · [REP-06](../plans/2026-12-28-ll-rep.md#rep-06)

### LL38-29-05

**Кому засчитать работу** · §29.05 · Основной путь · P0 · M12 / M14

**Частично** · Авторы правок и контактов записываются. Отчёт группирует клиентов по ответственным и не подсчитывает подтверждения и выполненные задачи фактического исполнителя.

- Код · [`src/orderAudit.js:83`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/orderAudit.js#L83), [`src/analyticsViews.js:220`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analyticsViews.js#L220), [`src/analyticsViews.js:138`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analyticsViews.js#L138)
- Проверки · Смежный · [`test/deskEdit.test.js:420`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deskEdit.test.js#L420), [`test/managerAssignment.test.js:49`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managerAssignment.test.js#L49)
- Опыт участника · Клиент закреплён за Ильёй. Пока он в отпуске, Анна взяла заказ, согласовала и подтвердила его. В отчёте Анна получает подтверждение и выполненные ею задачи.
- Приёмка · Фиксируем автора и время каждого действия. Перенос срока не равен выполнению. При автоматическом закрытии напоминания не добавляем выполненный менеджером звонок.
- AC-29-05 · Добавить проверку CJM · [REP-06](../plans/2026-12-28-ll-rep.md#rep-06)

### LL38-29-06

**Кому засчитать покупку** · §29.06 · Основной путь · P0 · M12 / M14

**Расхождение** · Отчёт связывает продажи с менеджером последнего контакта за 30 дней. Нет зачёта повтора постоянному владельцу по факту полной оплаты и отгрузки.

- Код · [`src/analyticsViews.js:123`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analyticsViews.js#L123), [`src/analyticsViews.js:127`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analyticsViews.js#L127), [`src/analytics.js:169`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analytics.js#L169)
- Проверки · Смежный · [`test/checkout.test.js:121`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L121), [`test/onec.test.js:435`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/onec.test.js#L435)
- Опыт участника · После полной оплаты и отгрузки в 1С повторную покупку получает постоянный менеджер Илья. В отчёте по отделу один заказ остаётся одной покупкой.
- Приёмка · В примере у Ильи появляется один повтор, у Анны остаётся подтверждение. Повторная сверка того же заказа не создаёт второй результат.
- AC-29-06 · Добавить проверку CJM · [REP-06](../plans/2026-12-28-ll-rep.md#rep-06)

### LL38-29-07

**Возврат и пересчёт** · §29.07 · Основной путь · P0 · M12 / M14

**Расхождение** · Для сайта в отчёт попадает полная сумма заказа. В архиве исключены отменённые строки, пересчёта повторов по частичным, полным и спорным возвратам нет.

- Код · [`src/analytics.js:165`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analytics.js#L165), [`src/analytics.js:169`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analytics.js#L169), [`src/analyticsViews.js:128`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analyticsViews.js#L128)
- Проверки · Смежный · [`test/onec.test.js:435`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/onec.test.js#L435)
- Опыт участника · При возврате части товаров предлагаем сохранить одну повторную покупку и уменьшить её сумму. Полный возврат исключает заказ из засчитанных повторов.
- Приёмка · Работу сотрудника по подтверждению и выполненные им задачи сохраняем в истории. Если возврат пока спорный, ждём сверки. Показатели продаж и история действий считаются раздельно.
- AC-29-07 · Добавить проверку CJM · [REP-06](../plans/2026-12-28-ll-rep.md#rep-06)

### LL38-30-01

**Что видно сразу** · §30.01 · Основной путь · P2 · M13

**Частично** · Есть контакты, ответственный, создание и история заказов. Не выделены группа, уровень, последняя завершённая покупка, открытый заказ и ближайшее дело.

- Код · [`src/managerClients.js:267`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/managerClients.js#L267), [`src/managerClients.js:301`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/managerClients.js#L301), [`src/managerClients.js:312`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/managerClients.js#L312)
- Проверки · Смежный · [`test/managerClients.test.js:124`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managerClients.test.js#L124), [`test/managerClients.test.js:450`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managerClients.test.js#L450)
- Опыт участника · Имя, телефон, город, группа, уровень и ответственный менеджер. Под ними последняя покупка с номером, датой, товарами и суммой.
- Приёмка · Можно связаться, начать новый заказ или открыть предыдущий. Открытый заказ и ближайшее дело показаны отдельно от завершённой покупки.
- AC-30-01 · Добавить проверку CJM · [REP-01](../plans/2026-12-28-ll-rep.md#rep-01)

### LL38-30-02

**Последняя покупка** · §30.02 · Основной путь · P2 · M13

**Расхождение** · История сортирует все заказы по дате. Для заказов сайта повтор разрешён независимо от завершения, оплаты и отгрузки. Вычета возвратов нет.

- Код · [`src/deskData.js:481`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskData.js#L481), [`src/deskData.js:487`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskData.js#L487), [`src/managerClients.js:231`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/managerClients.js#L231)
- Проверки · Смежный · [`test/managerClients.test.js:124`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managerClients.test.js#L124), [`test/desk.test.js:623`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/desk.test.js#L623)
- Опыт участника · В примере в заказе № 119 два мешка для щенков и один с лососем. Покупка стоила 6 298 ₽. Привычный корм питомника другой.
- Приёмка · Для повтора берём последний полностью оплаченный и отгруженный заказ с товарами после возвратов. Если покупок ещё нет, предлагаем создать первый заказ.
- AC-30-02 · Добавить проверку CJM · [REP-01](../plans/2026-12-28-ll-rep.md#rep-01)

### LL38-30-03

**Привычный корм** · §30.03 · Основной путь · P2 · M13

**Частично** · Аналитика объединяет строки одного товара в заказе. В карточке перечислены бренды по весу без рейтинга фасовок по частоте и давности за 90 дней.

- Код · [`src/productInsights.js:14`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/productInsights.js#L14), [`src/analytics.js:138`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analytics.js#L138), [`src/managerClients.js:311`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/managerClients.js#L311)
- Проверки · Смежный · [`test/onec.test.js:426`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/onec.test.js#L426), [`test/onec.test.js:443`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/onec.test.js#L443)
- Опыт участника · Видны точная фасовка и частота покупок за 90 дней по всему клиенту. У заводчика в примере корм с ягнёнком встречается в четырёх заказах.
- Приёмка · В макете считаем одну фасовку один раз за заказ. При равной частоте ставим выше более недавнюю покупку. Полностью возвращённую позицию исключаем.
- AC-30-03 · Добавить проверку CJM · [REP-01](../plans/2026-12-28-ll-rep.md#rep-01)

### LL38-30-04

**Как закрепить фасовки** · §30.04 · Основной путь · P2 · M13

**Не найдено** · Можно изменить названия питомников и видеть статистику брендов. Привязки выбранных фасовок к питомнику или питомцу нет.

- Код · [`src/managerClients.js:279`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/managerClients.js#L279), [`src/managerClients.js:311`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/managerClients.js#L311)
- Проверки · Нет · —
- Опыт участника · Выбрать питомник или питомца, нажать «Закрепить» и отметить нужные позиции. Если снять все отметки, снова появятся частые покупки.
- Приёмка · Вручную закреплённый корм показываем даже при отсутствии покупок за 90 дней. Другая семья или другой питомник сохраняют свой выбор.
- AC-30-04 · Добавить проверку CJM · [REP-01](../plans/2026-12-28-ll-rep.md#rep-01)

### LL38-30-05

**Повторить весь заказ** · §30.05 · Основной путь · P2 · M13

**Расхождение** · Повтор пересчитывает цены и исключает акционные подарки. Ручной подарок с нулевой ценой может стать платным, возвращённые количества не вычитаются.

- Код · [`src/deskData.js:507`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskData.js#L507), [`src/deskData.js:524`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskData.js#L524), [`public/deskForm.js:854`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/deskForm.js#L854)
- Проверки · Смежный · [`test/desk.test.js:623`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/desk.test.js#L623), [`test/deskProductOffers.test.js:102`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deskProductOffers.test.js#L102), [`test/desk.test.js:761`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/desk.test.js#L761)
- Опыт участника · «Повторить заказ» в карточке берёт последнюю покупку целиком, даже если выбран другой питомец. Менеджер может изменить состав. Если из четырёх мешков вернули один, в повторе три.
- Приёмка · Пересчитываем цены и акции на сегодня. Старое списание баллов не переносим. Подарки из прежнего заказа автоматически не превращаются в платные позиции.
- AC-30-05 · Добавить проверку CJM · [REP-03](../plans/2026-12-28-ll-rep.md#rep-03)

### LL38-30-06

**Такой корм уже заказан** · §30.06 · Основной путь · P2 · M13

**Не найдено** · Форма повторяет выбранный заказ по каталогу. Сопоставления фасовок с другими открытыми заказами клиента и предупреждения о совпадении нет.

- Код · [`src/deskData.js:514`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskData.js#L514), [`src/desk.js:117`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/desk.js#L117)
- Проверки · Нет · —
- Опыт участника · В заказе № 124 уже есть две упаковки корма для щенков. Менеджер видит номер, совпавшую фасовку и количество, даже если другие позиции отличаются.
- Приёмка · Предлагаем открыть текущий заказ или продолжить повтор. Пока менеджер изучает совпадение, дополнительный заказ не создаётся.
- AC-30-06 · Добавить проверку CJM · [REP-03](../plans/2026-12-28-ll-rep.md#rep-03)

### LL38-30-07

**Что остаётся проверить** · §30.07 · Основной путь · P2 · M13

**Расхождение** · Условия, получение и баллы доступны в форме. Кнопка сохраняет настоящий заказ и при автоматической рознице запускает обмен без отдельного согласования.

- Код · [`src/deskForm.js:345`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskForm.js#L345), [`src/deskForm.js:389`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskForm.js#L389), [`src/onec/intake.js:60`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/onec/intake.js#L60)
- Проверки · Смежный · [`test/desk.test.js:972`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/desk.test.js#L972), [`test/exchange.test.js:636`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/exchange.test.js#L636)
- Опыт участника · Уточнить состав, получение, способ оплаты и сколько баллов клиент хочет списать. Для владельца нужно согласование каждого заказа, для нового заводчика обязательно согласование первого.
- Приёмка · Для повторного заказа заводчика связь нужна при изменениях или вопросах. Все заказы передаются в 1С только после подтверждения менеджером. В макете сохраняется лишь черновик.
- AC-30-07 · Добавить проверку CJM · [REP-03](../plans/2026-12-28-ll-rep.md#rep-03)

### LL38-31-01

**Заводчик с двумя питомниками** · §31.01 · Основной путь · P1 · M13

**Частично** · Сайты разделяют животных и помёты по питомникам. В рабочей карточке названия перечислены через разделитель, город, адрес и породы общие. Сводки по животным и семьям нет.

- Код · [`src/db/multiple-kennels.sql:12`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/db/multiple-kennels.sql#L12), [`src/managerClients.js:283`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/managerClients.js#L283), [`src/managerClients.js:292`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/managerClients.js#L292)
- Проверки · Смежный · [`test/club.test.js:139`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/club.test.js#L139), [`test/managerClients.test.js:366`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managerClients.test.js#L366)
- Опыт участника · У «Южного ветра» в Краснодаре 6 взрослых лабрадоров и 6 щенков. У «Берега Кубани» в Северской 3 взрослых ретривера. Всего 15 животных.
- Приёмка · Отдельно для каждого питомника сохраняются город, породы, взрослые и малыши, корм и адрес. В подробностях видны помёт, выдача наборов и приглашённые семьи.
- AC-31-01 · Добавить проверку CJM · [REP-01](../plans/2026-12-28-ll-rep.md#rep-01)

### LL38-31-02

**Сколько корма покупает** · §31.02 · Основной путь · P1 · M13

**Расхождение** · Вес делится на три за 90 дней до последней покупки, включая лакомства и подтверждённые заказы сайта. Нет обязательной сверки оплаты, отгрузки и возвратов.

- Код · [`src/analytics.js:135`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analytics.js#L135), [`src/analytics.js:169`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analytics.js#L169), [`src/analyticsViews.js:165`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analyticsViews.js#L165)
- Проверки · Смежный · [`test/onec.test.js:435`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/onec.test.js#L435), [`test/onec.test.js:443`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/onec.test.js#L443)
- Опыт участника · За последние 90 дней по всем заказам заводчика в примере осталось 195 кг корма с вычетом возвратов. В среднем он покупает 65 кг за месяц.
- Приёмка · Делим вес за 90 дней на три. Считаем полностью оплаченные и отгруженные покупки на сайте, через менеджера и из архива. По ним нельзя судить о точном расходе конкретного питомника.
- AC-31-02 · Добавить проверку CJM · [REP-01](../plans/2026-12-28-ll-rep.md#rep-01)

### LL38-31-07

**Изменение профиля** · §31.07 · Основной путь · P1 · M13

**Частично** · Менеджер может менять общие данные даже у клиента коллеги. Есть защита от устаревшей формы, но нет веса питомца, клиентского предпросмотра и истории прежних полей.

- Код · [`src/manager.js:59`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/manager.js#L59), [`src/manager.js:65`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/manager.js#L65), [`src/routes/account.js:13`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/account.js#L13)
- Проверки · Смежный · [`test/managerClients.test.js:450`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managerClients.test.js#L450), [`test/managerClients.test.js:288`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managerClients.test.js#L288)
- Опыт участника · После разговора менеджер исправляет вес Лики с 18 до 19,3 кг. Кнопка «Как видит клиент» показывает обновлённую карточку питомца.
- Приёмка · Изменения общего профиля видны клиенту. В истории для сотрудников остаются автор, время и прежние значения. Для внутренних договорённостей есть отдельное поле.
- AC-31-07 · Добавить проверку CJM · [REP-01](../plans/2026-12-28-ll-rep.md#rep-01)

### LL38-32-01

**Цена и действующие акции** · §32.01 · Основной путь · P1 · M13

**Частично** · Уровень и акции учитываются в форме заказа, ручная цена действует на заказ. В карточке нет раздела условий с ценами и датами по группе клиента.

- Код · [`src/deskData.js:601`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskData.js#L601), [`src/deskData.js:645`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskData.js#L645), [`src/productOffers.js:22`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/productOffers.js#L22), [`src/deskData.js:609`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskData.js#L609)
- Проверки · Смежный · [`test/deskProductOffers.test.js:55`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deskProductOffers.test.js#L55), [`test/deskProductOffers.test.js:64`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deskProductOffers.test.js#L64)
- Опыт участника · В разделе «Условия» видны группа, уровень, цена фасовки, акция и дата её окончания. Для корма с лососем в примере у заводчика цена меняется с 2 590 до 2 331 ₽.
- Приёмка · У владельца цены и даты могут быть другими. Индивидуальные условия в карточке пока не вводим. Разовую правку цены сотрудник делает в самом заказе.
- AC-32-01 · Добавить проверку CJM · [REP-02](../plans/2026-12-28-ll-rep.md#rep-02)

### LL38-32-02

**Баланс и доступное списание** · §32.02 · Основной путь · P1 · M13

**Расхождение** · Лимит без доставки и баланс рассчитываются при создании. Для существующего заказа дополнительное списание скрыто и попытка изменить баллы отклоняется.

- Код · [`src/deskForm.js:345`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskForm.js#L345), [`src/deskData.js:721`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskData.js#L721), [`src/deskEdit.js:223`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskEdit.js#L223)
- Проверки · Прямой · другое правило · [`test/deskRedemption.test.js:7`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deskRedemption.test.js#L7), [`test/deskEdit.test.js:743`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deskEdit.test.js#L743)
- Опыт участника · По открытому заказу видно, сколько уже списано и сколько ещё можно списать. У владельца на балансе 250 баллов, стоимость товара 2 060 ₽, лимит 10%. Доступно 206 баллов.
- Приёмка · Различаем остаток и лимит конкретного заказа. Не учитываем доставку. При изменении количества, цены или состава пересчитываем доступное списание.
- AC-32-02 · Заменить старое ожидание · [REP-02](../plans/2026-12-28-ll-rep.md#rep-02)

### LL38-32-03

**Срок действия баллов** · §32.03 · Основной путь · P1 · M13

**Не найдено** · Баланс равен сумме всех операций. Нет срока приветственных баллов, настройки сгорания и раздельного показа срочной и бессрочной частей.

- Код · [`src/points.js:24`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L24), [`src/points.js:17`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L17), [`src/deskData.js:609`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskData.js#L609)
- Проверки · Нет · —
- Опыт участника · Из 250 баллов в примере 84 приветственных действуют до 30 апреля включительно. Остальные 166 не сгорают. Менеджер видит обе части баланса.
- Приёмка · Обычные баллы за покупки бессрочные. Срок приветственных задаёт администратор. Если все баллы бессрочные, предупреждение о сгорании не требуется.
- AC-32-03 · Добавить проверку CJM · [REP-02](../plans/2026-12-28-ll-rep.md#rep-02)

### LL38-32-04

**До следующего уровня** · §32.04 · Основной путь · P1 · M13

**Частично** · В кабинете есть прогресс по критериям уровня. Оборот суммирует товары доставленных заказов за 12 месяцев без вычета баллов и возвратов. У менеджера такого блока нет.

- Код · [`src/points.js:115`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L115), [`src/points.js:137`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L137), [`src/views.js:520`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/views.js#L520)
- Проверки · Смежный · [`test/orderLifecycle.test.js:170`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderLifecycle.test.js#L170)
- Опыт участника · Показать, сколько ещё осталось потратить или сколько заказов нужно совершить. Если у заводчика есть требования к питомнику, показать невыполненные условия.
- Приёмка · В макете выбран пример по сумме за 365 дней. Окончательные пороги и период не утверждены. При расчёте по сумме учитываем оплаченные деньгами товары после возвратов.
- AC-32-04 · Добавить проверку CJM · [REP-02](../plans/2026-12-28-ll-rep.md#rep-02)

### LL38-39-07

**Повтор покупки из истории** · §39.07 · Основной путь · P1 · M03

**Расхождение** · При повторе берётся максимум количеств без выбора и учёта возвратов. Отдельный подарок вычитается, а третья банка «2 + 1» после истечения акции может стать платной.

- Код · [`src/routes/checkout.js:54`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/checkout.js#L54), [`src/routes/checkout.js:60`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/checkout.js#L60), [`public/productOffers.js:107`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/productOffers.js#L107), [`public/productOffers.js:114`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/productOffers.js#L114)
- Проверки · Смежный · [`test/shopProductOffers.test.js:106`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/shopProductOffers.test.js#L106), [`test/checkout.test.js:309`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L309)
- Опыт участника · Переносим весь прошлый заказ с возможностью правки в корзине. Если уже есть две упаковки из девяти, показываем «Довести до 9» и «Добавить ещё 9».
- Приёмка · Берём актуальные цены и акции. Учитываем возвраты. Старые подарки не превращаются в платные товары. Совпавшие позиции не удваиваются без выбора покупателя.
- AC-39-07 · Добавить проверку CJM · [REP-03](../plans/2026-12-28-ll-rep.md#rep-03)

### LL38-42-03

**Следующая закупка** · §42.03 · Основной путь · P2 · M08

**Частично** · Работают повтор, выбор адреса и расчёт баллов. Адреса общие, напоминания о корме по истории и выбор каналов не реализованы.

- Код · [`src/routes/checkout.js:50`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/checkout.js#L50), [`src/checkout.js:302`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L302), [`src/services/addresses.js:23`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/addresses.js#L23)
- Проверки · Смежный · [`test/shopProductOffers.test.js:20`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/shopProductOffers.test.js#L20), [`test/orderLifecycle.test.js:7`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderLifecycle.test.js#L7)
- Опыт участника · Заказы и привычные товары доступны без повторного заполнения анкеты. При повторе проверяем основной адрес или адрес выбранного питомника и получателя. Если есть баллы, поясняем, сколько доступно к списанию.
- Приёмка · Дату напоминания о корме предлагаем по истории покупок. Клиент даёт согласие и выбирает один или несколько каналов. При пометке «Не связываться» сохраняем самостоятельный доступ к статусу.
- AC-42-03 · Добавить проверку CJM · [REP-04](../plans/2026-12-28-ll-rep.md#rep-04)

### LL38-55-01

**Покупок достаточно для прогноза** · §55.01 · Рабочий вариант · P2 · M13

**Расхождение** · В аналитике товара медиана берётся по всем разным датам, включая подтверждённые заказы сайта. Нет ограничения на 3–5 оплаченных и отгруженных покупок и выбора даты в кабинете.

- Код · [`src/productInsights.js:47`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/productInsights.js#L47), [`src/analytics.js:129`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analytics.js#L129), [`src/analytics.js:169`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analytics.js#L169)
- Проверки · Смежный · [`test/onec.test.js:443`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/onec.test.js#L443), [`test/onec.test.js:363`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/onec.test.js#L363)
- Опыт участника · Владелец видит, что обычно берёт эту фасовку раз в 28 дней. Рядом предложенная дата и возможность выбрать другую.
- Приёмка · Для оплаченных и отгруженных покупок фасовки берём 3–5 последних разных дней заказа. Исключаем отмены и полные возвраты. Считаем медиану интервалов между днями.
- AC-55-01 · Добавить проверку CJM · [REP-04](../plans/2026-12-28-ll-rep.md#rep-04)

### LL38-55-02

**Запаса хватит дольше** · §55.02 · Рабочий вариант · P2 · M13

**Частично** · Для прогноза клиента нужны три дня, аналитика товара хранит интервалы отдельно. Нет ручного выбора даты и пояснения о необычном объёме закупки.

- Код · [`src/productInsights.js:49`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/productInsights.js#L49), [`src/analytics.js:142`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analytics.js#L142)
- Проверки · Смежный · [`test/onec.test.js:443`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/onec.test.js#L443)
- Опыт участника · Заводчик взял больше обычного. Можно отложить напоминание или выбрать дату вручную. При смене фасовки историю прежнего веса видно отдельно.
- Приёмка · При резком изменении объёма поясняем, что дата приблизительная. Если меньше трёх сопоставимых дней покупки, оставляем ручной выбор без прогноза.
- AC-55-02 · Добавить проверку CJM · [REP-04](../plans/2026-12-28-ll-rep.md#rep-04)

### LL38-55-03

**Дата или каналы изменились** · §55.03 · Рабочий вариант · P2 · M13

**Не найдено** · Настройки относятся к сводке календаря и отключению Telegram. Нет отдельного напоминания о корме с переносом даты, почтой и проверкой согласия.

- Код · [`src/telegram.js:239`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/telegram.js#L239), [`src/telegram.js:246`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/telegram.js#L246)
- Проверки · Нет · —
- Опыт участника · Клиент переносит дату и оставляет только email. В кабинете видны новый день и выбранный канал. Можно отключить напоминание полностью.
- Приёмка · Снимаем прежнюю отправку. Перед новой проверяем согласие, подтверждение канала и запрет на связь. Отправляем один раз, без перехода на СМС.
- AC-55-03 · Добавить проверку CJM · [REP-04](../plans/2026-12-28-ll-rep.md#rep-04)

### LL38-55-04

**Раннюю покупку отменили** · §55.04 · Рабочий вариант · P2 · M13

**Не найдено** · Отменённый заказ не входит в статистику сайта. Напоминания и задачи по фасовке отсутствуют, повторный выбор даты после отмены или полного возврата не реализован.

- Код · [`src/analytics.js:169`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analytics.js#L169), [`src/orderFlow.js:104`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/orderFlow.js#L104)
- Проверки · Нет · —
- Опыт участника · Напоминание сняли после заказа той же фасовки. При отмене или полном возврате можно снова выбрать день. Прежняя рассылка сама не включается.
- Приёмка · Исключаем покупку из прогноза. Старую задачу менеджера не открываем заново. При следующем визите предлагаем новую дату, если осталось достаточно истории.
- AC-55-04 · Добавить проверку CJM · [REP-05](../plans/2026-12-28-ll-rep.md#rep-05)

### LL38-55-05

**Вернулись после долгого перерыва** · §55.05 · Рабочий вариант · P2 · M13

**Частично** · Кабинет заново читает уровень, баланс и акции. Заказ можно повторить, но снятый товар пропускается без замены. Обязательного подтверждения перед розничным обменом нет.

- Код · [`src/routes/account.js:61`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/account.js#L61), [`src/routes/checkout.js:56`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/checkout.js#L56), [`src/onec/queue.js:41`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/onec/queue.js#L41)
- Проверки · Смежный · [`test/checkout.test.js:309`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L309), [`test/shopProductOffers.test.js:20`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/shopProductOffers.test.js#L20)
- Опыт участника · В кабинете доступны история и повтор покупки. Если привычный корм снят с продажи, можно открыть варианты замены или обратиться к менеджеру.
- Приёмка · При входе обновляем уровень, баланс и предложения. Показываем текущие цены и условия. Пропущенные напоминания не отправляем. Новый заказ подтверждает менеджер.
- AC-55-05 · Добавить проверку CJM · [REP-05](../plans/2026-12-28-ll-rep.md#rep-05)
