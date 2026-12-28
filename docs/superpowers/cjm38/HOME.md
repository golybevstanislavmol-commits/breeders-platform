# HOME · Кабинеты и приватность

[Начало](../README.md) · [План](../plans/2026-12-28-ll-home.md) · [Все требования](requirements.csv) · [Как читать](README.md)

Приватные и публикуемые данные кабинета и питомника, связь с семьёй.

Сценариев с этим основным модулем — 36. Код и тесты привязаны к `b550e71`. Учитывайте обе части приёмки и результат каждой связанной задачи.

### LL38-03-01

**Участник уже вошёл** · §03.01 · Основной путь · P1 · M01

**Частично** · С главной переход в общий кабинет с тремя последними заказами. Выбора старта и сквозного напоминания об оплате или выдаче нет.

- Код · [`src/routes/public.js:8`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/public.js#L8), [`src/routes/account.js:68`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/account.js#L68), [`src/views.js:559`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/views.js#L559)
- Проверки · Смежный · [`test/club.test.js:58`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/club.test.js#L58)
- Опыт участника · По прямой ссылке возвращаем его к исходной задаче. Заводчику после покупки открываем выбранную стартовую страницу. Владельцу при следующем входе показываем активный заказ и повтор покупки.
- Приёмка · Над каталогом и питомником показываем строку с номером заказа и действием, когда пора оплатить или забрать. Заказы также доступны из меню.
- AC-03-01 · Добавить проверку CJM · [HOME-01](../plans/2026-12-28-ll-home.md#home-01)

### LL38-16-01

**Заявку одобрили, покупок ещё нет** · §16.01 · Основной путь · P2 · M08

**Расхождение** · Регистрация открывает кабинет без проверки истории или одобрения. Корзина хранится по пользователю, автоматического первого входа в каталог нет.

- Код · [`src/routes/auth.js:229`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/auth.js#L229), [`src/routes/account.js:58`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/account.js#L58), [`src/services/cart.js:9`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/cart.js#L9)
- Проверки · Смежный · [`test/authSecurity.test.js:156`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/authSecurity.test.js#L156)
- Опыт участника · Первым открывается полный каталог с ценами заводчика. Если корзина уже собрана, можно сразу проверить сумму и оформить заказ.
- Приёмка · Товары и количество сохраняются. Проверенный клиент с прежними покупками сразу попадает в сценарий повторного входа.
- AC-16-01 · Добавить проверку CJM · [HOME-01](../plans/2026-12-28-ll-home.md#home-01)

### LL38-16-02

**Заводчик возвращается после покупки** · §16.02 · Основной путь · P2 · M08

**Частично** · Вход ведёт в кабинет, свой заказ открывается по ID. Выбор стартового раздела не сохраняется.

- Код · [`src/routes/auth.js:115`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/auth.js#L115), [`src/routes/account.js:26`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/account.js#L26), [`src/routes/checkout.js:39`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/checkout.js#L39)
- Проверки · Смежный · [`test/club.test.js:58`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/club.test.js#L58)
- Опыт участника · По умолчанию открывается кабинет. В профиле можно выбрать, с чего начинать в следующий раз — «Кабинет», «Каталог» или «Мой питомник».
- Приёмка · Выбор сохраняется для этого заводчика. Ссылка на конкретный заказ по-прежнему открывает сам заказ.
- AC-16-02 · Добавить проверку CJM · [HOME-01](../plans/2026-12-28-ll-home.md#home-01)

### LL38-16-03

**Нужно оплатить или забрать заказ** · §16.03 · Основной путь · P2 · M08

**Не найдено** · Платёж и складской этап видны в заказе. Общей строки оплаты или получения над стартовой страницей нет.

- Код · [`src/views.js:104`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/views.js#L104), [`src/checkout.js:456`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L456)
- Проверки · Смежный · [`test/customerStages.test.js:13`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/customerStages.test.js#L13)
- Опыт участника · Над выбранной страницей видна небольшая строка. Например, «Заказ № 101 · К оплате 18 090 ₽» и кнопка «Оплатить».
- Приёмка · При готовности к самовывозу показываем «Можно забирать» и «Адрес и время». Оставляем заводчика на выбранной стартовой странице.
- AC-16-03 · Добавить проверку CJM · [HOME-01](../plans/2026-12-28-ll-home.md#home-01)

### LL38-16-04

**Настройка главной страницы кабинета** · §16.04 · Основной путь · P2 · M08

**Не найдено** · Кабинет выводит фиксированный набор блоков. Выбор видимости и закрепление активного заказа отсутствуют.

- Код · [`src/views.js:543`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/views.js#L543), [`src/views.js:552`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/views.js#L552)
- Проверки · Нет · —
- Опыт участника · В «Настроить кабинет» можно выбрать повтор покупки, баллы, питомник, календарь, приглашения, избранное, акции, отзывы и связь с менеджером.
- Приёмка · Скрытые блоки остаются в меню. Предлагаем всегда оставлять на виду активный заказ, когда требуется действие.
- AC-16-04 · Добавить проверку CJM · [HOME-01](../plans/2026-12-28-ll-home.md#home-01)

### LL38-16-05

**У заводчика несколько питомников** · §16.05 · Основной путь · P2 · M08

**Частично** · Переключение изолирует данные сайтов и календарей. Баланс общий, но заявки на наборы тоже общие и не привязаны к питомнику.

- Код · [`src/site.js:136`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/site.js#L136), [`src/routes/club.js:13`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/club.js#L13), [`src/routes/account.js:63`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/account.js#L63)
- Проверки · Смежный · [`test/club.test.js:139`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/club.test.js#L139)
- Опыт участника · Переключатель меняет выбранный питомник. Видны его животные, помёты, календарь, обращения и заявки на наборы.
- Приёмка · Покупки, общий баланс и уровень принадлежат одному участнику клуба. Переключение питомника их не меняет.
- AC-16-05 · Добавить проверку CJM · [HOME-03](../plans/2026-12-28-ll-home.md#home-03)

### LL38-16-07

**Кого пригласили и какие баллы начислены** · §16.07 · Основной путь · P2 · M08

**Частично** · В списке коллег видны имя, питомник и статус заказа. История баллов отдельна, малыша и списка приглашений семей нет.

- Код · [`src/views.js:622`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/views.js#L622), [`src/routes/club.js:55`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/club.js#L55), [`src/views.js:637`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/views.js#L637)
- Проверки · Смежный · [`test/club.test.js:73`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/club.test.js#L73)
- Опыт участника · В «Приглашённых семьях» видны малыш, статус приглашения, факт первой покупки и свои начисления. «Пригласить коллегу» доступно только заводчикам.
- Приёмка · Контакты семьи, состав и стоимость её заказов остаются закрытыми. Сведения об уходе за питомцем предлагаем оставить у владельца.
- AC-16-07 · Добавить проверку CJM · [HOME-04](../plans/2026-12-28-ll-home.md#home-04)

### LL38-17-03

**Владелец вернулся на сайт** · §17.03 · Основной путь · P2 · M08

**Частично** · Повтор из заказа заполняет редактируемую корзину. На главной только последние заказы, без приоритета активного и привычного корма.

- Код · [`src/views.js:559`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/views.js#L559), [`src/checkout.js:484`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L484), [`src/routes/checkout.js:50`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/checkout.js#L50)
- Проверки · Смежный · [`test/shopProductOffers.test.js:20`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/shopProductOffers.test.js#L20)
- Опыт участника · Сверху активный заказ. Сразу под ним — повтор покупки привычного корма. Если активных заказов нет, первым показываем повтор.
- Приёмка · Повтор переносит весь выбранный заказ в корзину по текущим ценам. До оформления можно изменить состав и количество.
- AC-17-03 · Добавить проверку CJM · [HOME-01](../plans/2026-12-28-ll-home.md#home-01)

### LL38-17-04

**У владельца несколько питомцев** · §17.04 · Основной путь · P2 · M08

**Не найдено** · Карточки животных относятся к питомнику. Отдельных питомцев семьи со сменой рекомендаций и событий нет.

- Код · [`src/site.js:210`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/site.js#L210), [`src/site.js:218`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/site.js#L218)
- Проверки · Нет · —
- Опыт участника · В «Моих питомцах» можно переключаться между карточками. У каждого свои кличка, фото, порода, дата рождения, привычный корм и питомник.
- Приёмка · Смена карточки меняет рекомендацию и ближайшие события. Заказы, корзина и баллы общие для владельца.
- AC-17-04 · Добавить проверку CJM · [HOME-02](../plans/2026-12-28-ll-home.md#home-02)

### LL38-17-05

**Нужно записать вес или прививку** · §17.05 · Основной путь · P2 · M08

**Не найдено** · Календарь прививок принадлежит питомнику. Кабинета владельца с приватной историей и доступным менеджеру весом нет.

- Код · [`src/breeding.js:255`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/breeding.js#L255), [`src/site.js:211`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/site.js#L211)
- Проверки · Смежный · [`test/club.test.js:139`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/club.test.js#L139)
- Опыт участника · Владелец указывает вес питомца и даты прививок, добавляет в календарь осмотр, обработку или другое событие.
- Приёмка · Прививки и календарь доступны только владельцу. Вес и пожелания по питанию видны также менеджеру в общей карточке питомца.
- AC-17-05 · Добавить проверку CJM · [HOME-02](../plans/2026-12-28-ll-home.md#home-02)

### LL38-17-06

**Напоминание об уходе** · §17.06 · Основной путь · P2 · M08

**Частично** · Есть календарь питомника и общая сводка Telegram. Нет выбора почты, канала и опережения напоминания для каждого события владельца.

- Код · [`src/breeding.js:237`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/breeding.js#L237), [`src/views.js:401`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/views.js#L401)
- Проверки · Смежный · [`test/dashboardTelegram.test.js:47`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/dashboardTelegram.test.js#L47), [`test/club.test.js:139`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/club.test.js#L139)
- Опыт участника · Событие видно в календаре. Можно выбрать Telegram, подтверждённую почту либо оба канала, а также указать, за сколько дней напомнить.
- Приёмка · По умолчанию событие остаётся в календаре. Для каждого события можно изменить дату, отключить сообщения или удалить запись. Покупку корма настраиваем отдельно.
- AC-17-06 · Добавить проверку CJM · [HOME-02](../plans/2026-12-28-ll-home.md#home-02)

### LL38-17-07

**Вопрос о питомце или о заказе** · §17.07 · Основной путь · P2 · M08

**Частично** · Публичные контакты питомника выводятся на его сайте. Заказ описывает способ ответа менеджера, прямых кнопок из заказа и карточки питомца нет.

- Код · [`src/siteViews.js:412`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/siteViews.js#L412), [`src/checkout.js:445`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L445)
- Проверки · Нет · —
- Опыт участника · В карточке питомца видны название и страница питомника, рекомендация корма и «Связаться с заводчиком». В заказе — «Связаться с менеджером».
- Приёмка · Для связи с заводчиком используем только его опубликованные контакты. Если их нет, скрываем кнопку. У менеджера есть рабочий чат, телефон и резервный контакт отдела.
- AC-17-07 · Добавить проверку CJM · [HOME-02](../plans/2026-12-28-ll-home.md#home-02)

### LL38-18-03

**Отзывы** · §18.03 · Основной путь · P2 · M08

**Частично** · Видны ссылки и решения. Начисления фиксированы по формату, проверка покупки и особые условия владельца отсутствуют.

- Код · [`src/views.js:606`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/views.js#L606), [`src/routes/club.js:39`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/club.js#L39), [`src/routes/admin/moderation.js:36`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/admin/moderation.js#L36)
- Проверки · Смежный · [`test/club.test.js:73`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/club.test.js#L73)
- Опыт участника · И заводчики, и владельцы видят раздел «Отзывы». Предлагаем показать там свои публикации и решение по каждой из них.
- Приёмка · Доступ к отзывам у обеих групп. Владельцу начисляем баллы за одобренный отзыв о купленном товаре. Суммы за текст и видео настраиваются отдельно.
- AC-18-03 · Добавить проверку CJM · [HOME-05](../plans/2026-12-28-ll-home.md#home-05)

### LL38-18-04

**Баллы заводчика** · §18.04 · Основной путь · P2 · M08

**Частично** · История разделяет заказ, бонус и процент. Шкала единая, в комментарии процента есть номер чужого заказа. Отдельного учёта семей нет.

- Код · [`src/views.js:629`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/views.js#L629), [`src/points.js:156`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L156), [`src/points.js:67`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L67)
- Проверки · Смежный · [`test/club.test.js:73`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/club.test.js#L73), [`test/orderLifecycle.test.js:143`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderLifecycle.test.js#L143)
- Опыт участника · Заводчик видит свой баланс и действующие условия уровня. В истории различает свои покупки, разовый бонус за семью и процент за её покупки.
- Приёмка · Для заводчиков настраиваем свою шкалу. В начислениях за семью скрываем чужие данные и суммы заказов.
- AC-18-04 · Добавить проверку CJM · [HOME-01](../plans/2026-12-28-ll-home.md#home-01)

### LL38-19-07

**Отзыв владельца** · §19.07 · Основной путь · P1 · M09

**Расхождение** · Без заказов предлагаются популярные товары. Начисление 150 или 200 зависит только от формата и одобрения, покупки и настроек владельца нет.

- Код · [`src/routes/club.js:36`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/club.js#L36), [`src/routes/club.js:45`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/club.js#L45), [`src/routes/admin/moderation.js:37`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/admin/moderation.js#L37)
- Проверки · Смежный · [`test/club.test.js:73`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/club.test.js#L73)
- Опыт участника · Баллы за отзыв возможны только для купленного товара. Владелец видит статус отзыва и начисленную сумму после одобрения.
- Приёмка · Для текста и видео администратор задаёт суммы отдельно. Суммы 150 и 200 баллов в примере условные. Само начисление не увеличивает оборот или число заказов.
- AC-19-07 · Добавить проверку CJM · [HOME-05](../plans/2026-12-28-ll-home.md#home-05)

### LL38-22-07

**Что видит заводчик** · §22.07 · Основной путь · P1 · M10 / M11

**Частично** · Показаны условия для коллег, их имена и факт заказа. Нет статуса семейной ссылки, карточки малыша и разбирательства по связи.

- Код · [`src/views.js:616`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/views.js#L616), [`src/views.js:624`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/views.js#L624), [`src/points.js:67`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L67)
- Проверки · Смежный · [`test/club.test.js:73`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/club.test.js#L73)
- Опыт участника · Для семьи показываем малыша, статус приглашения, факт первой покупки и собственные начисления заводчика. Денежные суммы заказов, контакты семьи и товары закрыты.
- Приёмка · Условия бонусов видны до приглашения. Для спорной привязки предлагаем ручную проверку. После сверки одна покупка даёт одно начисление по соответствующему правилу.
- AC-22-07 · Добавить проверку CJM · [HOME-04](../plans/2026-12-28-ll-home.md#home-04)

### LL38-31-05

**Владелец и питомец** · §31.05 · Основной путь · P1 · M13

**Не найдено** · Животные и календарь привязаны к питомнику заводчика. Карточки питомца семьи с весом, питанием и рекомендацией в рабочем месте нет.

- Код · [`src/db/kennels.sql:26`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/db/kennels.sql#L26), [`src/breeding.js:237`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/breeding.js#L237)
- Проверки · Нет · —
- Опыт участника · Для каждого питомца видны порода, возраст, вес и пожелания по питанию. Если данные есть, показываем также заводчика, питомник и рекомендованный им корм.
- Приёмка · Показываем только данные выбранного питомца. Прививки и календарь ухода доступны владельцу. У смены питомца нет последствий для состава повтора.
- AC-31-05 · Добавить проверку CJM · [HOME-02](../plans/2026-12-28-ll-home.md#home-02)

### LL38-31-06

**Три источника сведений о корме** · §31.06 · Основной путь · P1 · M13

**Частично** · В карточке доступны купленные товары и бренды. Нет отдельного корма из профиля питомца, рекомендации заводчика и закреплённых фасовок.

- Код · [`src/managerClients.js:228`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/managerClients.js#L228), [`src/managerClients.js:311`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/managerClients.js#L311)
- Проверки · Смежный · [`test/managerClients.test.js:124`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managerClients.test.js#L124)
- Опыт участника · Заводчик рекомендовал Баксу корм с ягнёнком. Владелец предпочёл говядину. Менеджер видит рекомендацию, корм в профиле и фактические покупки.
- Приёмка · Корм, рекомендованный заводчиком, остаётся отдельной подсказкой. Смена закреплённых фасовок не переписывает ни рекомендацию, ни список купленных товаров.
- AC-31-06 · Добавить проверку CJM · [HOME-02](../plans/2026-12-28-ll-home.md#home-02)

### LL38-36-04

**Отзывы всей линейки** · §36.04 · Основной путь · P2 · M02

**Не найдено** · Участник видит свои отправленные ссылки в кабинете. Отзывов по линейке с отбором вкуса и фасовки в карточке нет.

- Код · [`src/routes/club.js:31`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/club.js#L31), [`src/shopViews.js:334`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/shopViews.js#L334)
- Проверки · Смежный · [`test/club.test.js:73`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/club.test.js#L73)
- Опыт участника · Под карточкой видны одобренные отзывы о разных вкусах и фасовках одной линейки. Можно выбрать конкретный вкус, вес или оба условия.
- Приёмка · Границы линейки задаёт администратор. Например, отзыв про щенячий рацион не должен попадать в линейку корма для взрослых собак только из-за совпавшего бренда.
- AC-36-04 · Добавить проверку CJM · [HOME-05](../plans/2026-12-28-ll-home.md#home-05)

### LL38-36-05

**Что публикуем** · §36.05 · Основной путь · P2 · M02

**Не найдено** · Модерация касается внешних публикаций за баллы. Публичной оценки, текста или медиа с подтверждением покупки конкретного артикула нет.

- Код · [`src/routes/club.js:45`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/club.js#L45), [`src/routes/admin/moderation.js:35`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/admin/moderation.js#L35), [`src/views.js:607`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/views.js#L607)
- Проверки · Смежный · [`test/club.test.js:73`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/club.test.js#L73)
- Опыт участника · После модерации видны имя, оценка, текст или медиа, вкус и фасовка. Если покупка подтверждена, появляется соответствующая отметка.
- Приёмка · Правило отображения одинаково для обеих групп. Отметка о покупке относится именно к товару из отзыва. Суммы заказов и контакты не показываем.
- AC-36-05 · Добавить проверку CJM · [HOME-05](../plans/2026-12-28-ll-home.md#home-05)

### LL38-42-02

**Заводчик хочет вести питомник или пригласить коллегу** · §42.02 · Основной путь · P2 · M08

**Частично** · Питомники разделены, для коллег есть ссылка и описание баллов. Второй кнопки для семьи и её условий нет.

- Код · [`src/siteViews.js:45`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/siteViews.js#L45), [`src/site.js:136`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/site.js#L136), [`src/views.js:615`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/views.js#L615)
- Проверки · Смежный · [`test/club.test.js:139`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/club.test.js#L139), [`test/club.test.js:73`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/club.test.js#L73)
- Опыт участника · Отдельный раздел для питомников, животных, заявок и календаря. У каждого питомника своё содержание. Для двух видов приглашений — отдельные кнопки.
- Приёмка · «Пригласить коллегу» ведёт по пути заводчика. «Пригласить владельца» создаёт одноразовую ссылку для семьи. Рядом с каждой кнопкой показываем условия начисления баллов.
- AC-42-02 · Добавить проверку CJM · [HOME-03](../plans/2026-12-28-ll-home.md#home-03)

### LL38-57-05

**Активность в клубе** · §57.05 · Рабочий вариант · P1 · M10

**Частично** · Одобрение даёт 150 или 200 без требования покупки, публикация добровольна. Активность определяется по delivered, помёт программы не связан с питомником.

- Код · [`src/routes/admin/moderation.js:37`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/admin/moderation.js#L37), [`src/points.js:117`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L117), [`src/routes/club.js:23`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/club.js#L23)
- Проверки · Смежный · [`test/club.test.js:73`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/club.test.js#L73), [`test/club.test.js:99`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/club.test.js#L99)
- Опыт участника · Баллы за одобренный отзыв заводчика — 150 за текст или фото, 200 за видео. Не требуется покупка. В кабинете показываем вклад приглашений и помётов.
- Приёмка · Публикация питомника добровольна. Для уровня считаем приглашённых после первой зачтённой покупки. Для наборов учитываем условия питомника конкретного помёта.
- AC-57-05 · Добавить проверку CJM · [HOME-05](../plans/2026-12-28-ll-home.md#home-05)

### LL38-58-01

**Предпросмотр страницы** · §58.01 · Рабочий вариант · P0 · M08

**Расхождение** · Черновик закрыт, предпросмотр есть. При создании телефон входа копируется в контакты и после публикации виден посетителям, если его не убрать.

- Код · [`src/db/kennels.sql:6`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/db/kennels.sql#L6), [`src/site.js:158`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/site.js#L158), [`src/siteViews.js:412`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/siteViews.js#L412)
- Проверки · Смежный · [`test/privacy.test.js:136`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/privacy.test.js#L136), [`test/privacy.test.js:150`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/privacy.test.js#L150)
- Опыт участника · Заполняю питомник и открываю «Как видят посетители». Выбираю фото, описание, породы и контакты для связи. Могу сохранить черновик.
- Приёмка · По умолчанию страница закрыта. Публикуем только выбранные сведения после подтверждения. Адрес доставки, документы и телефон входа остаются скрыты.
- AC-58-01 · Добавить проверку CJM · [HOME-03](../plans/2026-12-28-ll-home.md#home-03)

### LL38-58-02

**Свободные малыши** · §58.02 · Рабочий вариант · P0 · M08

**Частично** · Статус и видимость управляют числом свободных малышей и кнопкой отклика. Нет связи с историей выдачи наборов и семейным приглашением.

- Код · [`src/breeding.js:106`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/breeding.js#L106), [`src/site.js:109`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/site.js#L109), [`src/siteViews.js:552`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/siteViews.js#L552)
- Проверки · Смежный · [`test/privacy.test.js:150`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/privacy.test.js#L150)
- Опыт участника · Из карточки помёта отмечаю доступных щенков или котят. Могу снять объявление или убрать одного малыша из списка.
- Приёмка · Пометка «Уехал домой» убирает малыша из списка свободных. Сохраняем историю помёта и наборов. Приглашение семье заводчик передаёт отдельно.
- AC-58-02 · Добавить проверку CJM · [HOME-03](../plans/2026-12-28-ll-home.md#home-03)

### LL38-58-03

**Отклик на объявление** · §58.03 · Рабочий вариант · P0 · M08

**Частично** · Отклик сохраняется по питомнику, посетитель получает подтверждение. При снятии малыша форма может уйти как общий запрос без предупреждения и предложения контакта.

- Код · [`src/site.js:444`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/site.js#L444), [`src/site.js:494`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/site.js#L494), [`src/site.js:497`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/site.js#L497)
- Проверки · Смежный · [`test/club.test.js:99`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/club.test.js#L99)
- Опыт участника · Посетитель выбирает малыша и видит, какому питомнику передаст свой вопрос и контакт для ответа. После отправки получает подтверждение.
- Приёмка · Отклик видит только указанный питомник. При снятии объявления во время отправки показываем доступный публичный контакт. Заявку в клуб не создаём.
- AC-58-03 · Добавить проверку CJM · [HOME-03](../plans/2026-12-28-ll-home.md#home-03)

### LL38-58-04

**У питомца новая семья** · §58.04 · Рабочий вариант · P0 · M08

**Не найдено** · Есть смена покупателя в заявке питомника. Архива владельца, переноса разрешённых сведений новой семье и отключения прежних напоминаний нет.

- Код · [`src/breeding.js:18`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/breeding.js#L18), [`src/site.js:214`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/site.js#L214)
- Проверки · Нет · —
- Опыт участника · Прежний владелец переносит питомца в архив. Новая семья вступает по свежему приглашению или подаёт заявку и создаёт свою карточку.
- Приёмка · Отключаем старые напоминания об уходе. Передаём новой семье только выбранные прежним владельцем сведения о питомце. Календарь, заказы и баллы остаются у него.
- AC-58-04 · Добавить проверку CJM · [HOME-02](../plans/2026-12-28-ll-home.md#home-02)

### LL38-58-05

**Событие перенесли** · §58.05 · Рабочий вариант · P0 · M08

**Частично** · Событие можно завершить, повторить или удалить. Перенос даты с заменой напоминания, показом времени и каналов не предусмотрен.

- Код · [`src/breeding.js:272`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/breeding.js#L272), [`src/breeding.js:284`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/breeding.js#L284), [`src/views.js:401`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/views.js#L401)
- Проверки · Смежный · [`test/club.test.js:139`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/club.test.js#L139), [`test/dashboardTelegram.test.js:47`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/dashboardTelegram.test.js#L47)
- Опыт участника · В календаре меняю дату прививки, отмечаю выполнение или удаляю событие. Перед сохранением вижу новую дату напоминания и каналы.
- Приёмка · Отменяем прежнее напоминание. Если время отправки уже прошло, показываем событие в календаре и предлагаем назначить новую дату. Менеджер календарь не видит.
- AC-58-05 · Добавить проверку CJM · [HOME-02](../plans/2026-12-28-ll-home.md#home-02)

### LL38-59-01

**Перед публикацией** · §59.01 · Рабочий вариант · P0 · M08

**Расхождение** · Принимается ссылка на внешнюю публикацию. Нет оценки, загрузки файлов, очистки метаданных, предпросмотра и подтверждения покупки по артикулу.

- Код · [`src/views.js:600`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/views.js#L600), [`src/routes/club.js:39`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/club.js#L39), [`src/db/club.sql:15`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/db/club.sql#L15)
- Проверки · Смежный · [`test/club.test.js:73`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/club.test.js#L73)
- Опыт участника · Выбираю вкус и фасовку, ставлю оценку, добавляю текст, фото или видео. В предпросмотре вижу имя и отметку о покупке, если она подтверждена.
- Приёмка · Проверяем артикул по заказу покупателя. В публичный отзыв не переносим номер заказа, контакты и адрес. Удаляем сведения о месте съёмки из файлов.
- AC-59-01 · Добавить проверку CJM · [HOME-05](../plans/2026-12-28-ll-home.md#home-05)

### LL38-59-02

**На фото виден телефон** · §59.02 · Рабочий вариант · P0 · M08

**Частично** · Видна причина отклонения. Редактирования и повторной подачи того же отзыва нет, уже использованная ссылка отклоняется.

- Код · [`src/routes/admin/moderation.js:40`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/admin/moderation.js#L40), [`src/views.js:610`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/views.js#L610), [`src/routes/club.js:42`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/club.js#L42)
- Проверки · Смежный · [`test/club.test.js:73`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/club.test.js#L73)
- Опыт участника · В разделе «Отзывы» вижу причину возврата на правку. Могу заменить снимок, убрать контакт из текста и отправить заново.
- Приёмка · Модератор указывает конкретную правку. До её проверки материал закрыт. Низкая оценка сама по себе не служит поводом для отказа.
- AC-59-02 · Добавить проверку CJM · [HOME-05](../plans/2026-12-28-ll-home.md#home-05)

### LL38-59-03

**Материал одобрен** · §59.03 · Рабочий вариант · P0 · M08

**Расхождение** · Начисление 150 или 200 защищено от повтора для ID отзыва. Новый URL по тому же артикулу проходит, покупка и основание отказа в баллах не проверяются.

- Код · [`src/routes/admin/moderation.js:35`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/admin/moderation.js#L35), [`src/routes/club.js:42`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/club.js#L42), [`src/db/storefront.sql:47`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/db/storefront.sql#L47)
- Проверки · Смежный · [`test/club.test.js:73`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/club.test.js#L73)
- Опыт участника · Вижу ссылку на отзыв, начисление или объяснение, почему его нет. За отзыв владельца баллы положены только при подтверждённой покупке.
- Приёмка · Начисляем один раз за первый подходящий отзыв участника об артикуле. Для заводчика сохраняем 150 баллов за текст или фото и 200 за видео.
- AC-59-03 · Добавить проверку CJM · [HOME-05](../plans/2026-12-28-ll-home.md#home-05)

### LL38-59-04

**Автор изменил или скрыл отзыв** · §59.04 · Рабочий вариант · P0 · M08

**Расхождение** · Автор не может изменить или скрыть публикацию. При возврате на проверку администратор удаляет запись о начислении.

- Код · [`src/routes/admin/moderation.js:26`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/admin/moderation.js#L26), [`src/routes/club.js:39`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/club.js#L39)
- Проверки · Смежный · [`test/club.test.js:73`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/club.test.js#L73)
- Опыт участника · Могу сразу снять отзыв с публикации. Исправленный вариант открывается после проверки. Решение и дата видны в кабинете.
- Приёмка · Правки сохраняем в том же отзыве. Повторная публикация и замена формата не создают второго начисления. Прежнюю награду сохраняем.
- AC-59-04 · Добавить проверку CJM · [HOME-06](../plans/2026-12-28-ll-home.md#home-06)

### LL38-59-05

**В опубликованном отзыве чужие данные** · §59.05 · Рабочий вариант · P0 · M08

**Не найдено** · Есть административное решение по ссылке. Жалоба на публикацию, временное скрытие и отдельные ответы участникам не предусмотрены.

- Код · [`src/routes/admin/moderation.js:21`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/admin/moderation.js#L21), [`src/views.js:607`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/views.js#L607)
- Проверки · Нет · —
- Опыт участника · Из отзыва можно сообщить о чужих контактах или фотографии. В обращении уже указан нужный отзыв.
- Приёмка · Модератор временно скрывает спорный материал, проверяет обращение и сообщает автору решение. Заявителю не раскрывает данные автора и детали проверки.
- AC-59-05 · Добавить проверку CJM · [HOME-06](../plans/2026-12-28-ll-home.md#home-06)

### LL38-62-01

**Давно не заходил** · §62.01 · Рабочий вариант · P0 · M08

**Частично** · Уровень и баланс запрашиваются заново, сохранённая корзина читает текущие товары и акции. Проверки питомцев и привычного корма при возврате нет.

- Код · [`src/routes/account.js:61`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/account.js#L61), [`src/routes/cart.js:68`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/cart.js#L68), [`src/services/cart.js:11`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/cart.js#L11)
- Проверки · Смежный · [`test/shopProductOffers.test.js:20`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/shopProductOffers.test.js#L20)
- Опыт участника · После входа вижу актуальный уровень, баланс и старую корзину. Перед повтором могу проверить адрес, питомцев и привычный корм.
- Приёмка · Перерыв сам по себе не обнуляет баллы за покупки. Обновляем цены, сроки акций и условия уровня. Без согласия не отправляем приглашения вернуться.
- AC-62-01 · Добавить проверку CJM · [HOME-07](../plans/2026-12-28-ll-home.md#home-07)

### LL38-62-03

**Запрашиваю свои данные** · §62.03 · Рабочий вариант · P0 · M08

**Частично** · Можно править контакты и удалить адрес. Выгрузка доступна администратору. Нет запроса личной копии через кабинет, списка получателей и истории исправлений.

- Код · [`src/routes/account.js:26`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/account.js#L26), [`src/routes/cart.js:61`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/cart.js#L61), [`src/routes/admin/export.js:23`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/admin/export.js#L23)
- Проверки · Смежный · [`test/checkout.test.js:151`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L151)
- Опыт участника · В профиле могу проверить контакты, убрать сохранённого получателя, запросить копию своих данных или сообщить об ошибке.
- Приёмка · Подтверждаем личность. Передаём копию через защищённый кабинет. Исключаем внутренние записи сотрудников и чужие данные. Исправления сохраняем в истории.
- AC-62-03 · Добавить проверку CJM · [HOME-07](../plans/2026-12-28-ll-home.md#home-07)

### LL38-62-04

**Закрываю кабинет при открытом возврате** · §62.04 · Рабочий вариант · P0 · M08

**Не найдено** · Выход завершает сеанс, публикации снимаются отдельно. Закрытие кабинета с учётом незавершённых заказов и возвратов не найдено.

- Код · [`src/routes/auth.js:117`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/auth.js#L117), [`src/site.js:201`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/site.js#L201)
- Проверки · Нет · —
- Опыт участника · До подтверждения вижу открытые заказы, возвраты, баланс и способ связи с отделом. Получаю номер обращения и могу уточнять результат у менеджера.
- Приёмка · После проверки закрываем вход, снимаем публикации и прекращаем рассылки. Менеджер доводит заказы и возвраты до конца. Оставляем только необходимые записи.
- AC-62-04 · Добавить проверку CJM · [HOME-07](../plans/2026-12-28-ll-home.md#home-07)

### LL38-62-05

**Возвращаюсь после закрытия** · §62.05 · Рабочий вариант · P0 · M08

**Не найдено** · Реализована смена пароля действующего аккаунта. Процесса возврата после закрытия с проверкой прежнего участия и сохранённых прав нет.

- Код · [`src/routes/auth.js:197`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/auth.js#L197), [`src/authSecurity.js:38`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/authSecurity.js#L38)
- Проверки · Смежный · [`test/authSecurity.test.js:321`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/authSecurity.test.js#L321)
- Опыт участника · Подтверждаю текущий телефон. Если прежнее участие можно подтвердить, менеджер помогает восстановить доступ. Иначе доступна новая заявка.
- Приёмка · Сверяем сохранившиеся записи. Возвращаем доступ к подтверждённому балансу без повторного приветственного бонуса. Рассылки остаются выключены.
- AC-62-05 · Добавить проверку CJM · [HOME-07](../plans/2026-12-28-ll-home.md#home-07)
