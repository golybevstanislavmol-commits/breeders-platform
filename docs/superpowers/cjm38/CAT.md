# CAT · Каталог и товар

[Начало](../README.md) · [План](../plans/2026-12-28-ll-cat.md) · [Все требования](requirements.csv) · [Как читать](README.md)

Подбор и представление разрешённых товаров. Фильтры сохраняют текущую семантику.

Сценариев с этим основным модулем — 25. Код и тесты привязаны к `b550e71`. Учитывайте обе части приёмки и результат каждой связанной задачи.

### LL38-04-05

**Первый вход владельца** · §04.05 · Основной путь · P1 · M01

**Не найдено** · Общий кабинет и поиск по каталогу не учитывают программу владельца, рекомендованный артикул и возраст питомца.

- Код · [`src/routes/account.js:58`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/account.js#L58), [`src/routes/shop.js:41`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/shop.js#L41)
- Проверки · Нет · —
- Опыт участника · Открываем весь каталог с ценами владельца. Сначала показываем рекомендованную заводчиком фасовку. Если рекомендации нет, предлагаем подобрать корм или спросить менеджера.
- Приёмка · При следующем входе вверху активный заказ, за ним повтор покупки привычного корма. Если питомец вырос, предлагаем проверить подходящую линейку.
- AC-04-05 · Добавить проверку CJM · [CAT-01](../plans/2026-12-28-ll-cat.md#cat-01)

### LL38-06-01

**Выбор товара** · §06.01 · Основной путь · P1 · M02 / M03

**Расхождение** · Поиск и фасовки работают. После входа цена общая, ₽/кг есть на плитках сухого корма. Режима проверки и рекомендаций владельцу нет.

- Код · [`src/routes/shop.js:38`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/shop.js#L38), [`src/services/storefront.js:25`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/storefront.js#L25), [`src/shopViews.js:68`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/shopViews.js#L68)
- Проверки · Смежный · [`test/deskSearch.test.js:107`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deskSearch.test.js#L107), [`test/onec.test.js:547`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/onec.test.js#L547)
- Опыт участника · Заводчик видит весь каталог. Владелец может начать с рекомендации для своего питомца. Для всех доступны поиск по названию и артикулу, выбор фасовки и статус наличия.
- Приёмка · После одобрения или допуска по приглашению показываем цены своей группы, цену за килограмм, условия и срок акции. До одобрения можно собрать корзину без цен.
- AC-06-01 · Добавить проверку CJM · [CAT-01](../plans/2026-12-28-ll-cat.md#cat-01)

### LL38-17-01

**Семья вошла по приглашению** · §17.01 · Основной путь · P2 · M08

**Не найдено** · Реферальная регистрация ведёт в общий кабинет. Каталог не получает от заводчика корм и нужную фасовку.

- Код · [`src/views.js:338`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/views.js#L338), [`src/routes/auth.js:229`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/auth.js#L229), [`src/routes/shop.js:41`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/shop.js#L41)
- Проверки · Нет · —
- Опыт участника · После СМС открывается полный каталог с ценами владельца. Первым виден привычный корм с пометкой «Рекомендация заводчика» и нужной фасовкой.
- Приёмка · Войти по приглашению можно один раз. Позже семья входит в свой кабинет по телефону. Остальные товары доступны с самого начала.
- AC-17-01 · Добавить проверку CJM · [CAT-01](../plans/2026-12-28-ll-cat.md#cat-01)

### LL38-17-02

**Рекомендации корма нет** · §17.02 · Основной путь · P2 · M08

**Не найдено** · Есть обычный поиск. Сценария подбора с менеджером из каталога допущенной семьи не найдено.

- Код · [`src/routes/shop.js:38`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/shop.js#L38), [`src/shopViews.js:198`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/shopViews.js#L198)
- Проверки · Нет · —
- Опыт участника · После допуска в клуб владелец видит весь каталог и может попросить менеджера подобрать товар.
- Приёмка · Это подходит и семье с одобренной заявкой без приглашения. Не выдаём произвольный товар за рекомендацию заводчика.
- AC-17-02 · Добавить проверку CJM · [CAT-01](../plans/2026-12-28-ll-cat.md#cat-01)

### LL38-18-01

**Избранное** · §18.01 · Основной путь · P2 · M08

**Не найдено** · Фасовки выбираются для корзины. Хранилища избранного и действия с сердечком не найдено.

- Код · [`src/shopViews.js:87`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/shopViews.js#L87), [`src/db/storefront.sql:22`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/db/storefront.sql#L22)
- Проверки · Нет · —
- Опыт участника · Обе группы сохраняют нужную фасовку сердечком в каталоге. В избранном видны актуальная цена и доступность именно этой упаковки.
- Приёмка · Другая фасовка того же товара остаётся отдельным выбором. Наличие показываем словами, без точного остатка.
- AC-18-01 · Добавить проверку CJM · [CAT-05](../plans/2026-12-28-ll-cat.md#cat-05)

### LL38-33-02

**Первый визит в магазин** · §33.02 · Основной путь · P1 · M02

**Частично** · Первый каталог общий. Приглашение привязано к коду участника, персональной ссылки на корм и приоритета рекомендации владельцу нет.

- Код · [`src/routes/auth.js:56`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/auth.js#L56), [`src/routes/shop.js:40`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/shop.js#L40), [`src/services/storefront.js:7`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/storefront.js#L7)
- Проверки · Смежный · [`test/club.test.js:73`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/club.test.js#L73), [`test/catalogPerformance.test.js:22`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/catalogPerformance.test.js#L22)
- Опыт участника · Заводчик без покупок видит весь каталог. Семья по приглашению сразу видит рекомендованный заводчиком корм в начале каталога.
- Приёмка · Для владельца по одноразовой ссылке достаточно подтверждения телефона по СМС. Если рекомендации нет, остаётся доступ ко всему ассортименту.
- AC-33-02 · Добавить проверку CJM · [CAT-01](../plans/2026-12-28-ll-cat.md#cat-01)

### LL38-33-03

**Каталог на телефоне** · §33.03 · Основной путь · P1 · M02

**Расхождение** · Браузер помнит размер фото, по умолчанию на телефоне одна крупная карточка в ряд. Есть вариант по две, отдельного списка и верхней полосы категорий нет.

- Код · [`public/shop.js:490`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/shop.js#L490), [`public/style.css:1391`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/style.css#L1391), [`src/shopViews.js:239`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/shopViews.js#L239)
- Проверки · Нет · —
- Опыт участника · Наверху поиск и категории «Сухой корм», «Влажный корм», «Лакомства», «Наполнители» и другие. По умолчанию в ряду два товара.
- Приёмка · Можно переключиться на список и вернуться к плитке. Сохраняем выбор покупателя. В макете вид запоминает браузер на этом устройстве.
- AC-33-03 · Добавить проверку CJM · [CAT-02](../plans/2026-12-28-ll-cat.md#cat-02)

### LL38-33-04

**С какого веса начинаем** · §33.04 · Основной путь · P1 · M02

**Расхождение** · Из доступных фасовок открывается первая по текущей сортировке. Более популярные 15 кг могут опередить дешёвые 8 кг. Цена за кг ограничена сухим кормом.

- Код · [`src/catalog.js:147`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/catalog.js#L147), [`src/catalog.js:239`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/catalog.js#L239), [`src/shopViews.js:68`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/shopViews.js#L68)
- Проверки · Смежный · [`test/deskSearch.test.js:122`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deskSearch.test.js#L122), [`test/onec.test.js:547`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/onec.test.js#L547)
- Опыт участника · В одном вкусе есть 2, 8 и 15 кг. Если 2 кг только под заказ, а 8 кг дешевле 15 кг, первой выбрана упаковка 8 кг.
- Приёмка · Сравниваем цену целой упаковки в наличии. Цену за килограмм показываем рядом. При смене веса обновляем артикул, фото, цену, доступность и акцию.
- AC-33-04 · Добавить проверку CJM · [CAT-02](../plans/2026-12-28-ll-cat.md#cat-02)

### LL38-33-05

**Вкусы и фасовки** · §33.05 · Основной путь · P1 · M02

**Частично** · Внутри группы переключаются фасовки с собственными фото, ссылкой и счётчиком. Выбора вкуса линейки и пояснения о новом весе нет.

- Код · [`src/routes/shop.js:112`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/shop.js#L112), [`src/shopViews.js:311`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/shopViews.js#L311), [`public/shop.js:142`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/shop.js#L142)
- Проверки · Смежный · [`test/catalog.test.js:12`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/catalog.test.js#L12)
- Опыт участника · Разные вкусы видны в каталоге отдельно. На странице корма можно переключать вкусы одной линейки. Вес выбирается в той же карточке.
- Приёмка · При переключении с индейки 15 кг на говядину, которая бывает только по 10 кг, выбираем 10 кг. Пишем «С этим вкусом доступно 10 кг». Ранее добавленные товары остаются в корзине.
- AC-33-05 · Добавить проверку CJM · [CAT-02](../plans/2026-12-28-ll-cat.md#cat-02)

### LL38-33-07

**Сохранить и добавить** · §33.07 · Основной путь · P1 · M02

**Частично** · У каждой фасовки свой счётчик. Число можно ввести перед первым добавлением из карточки, затем доступны только кнопки. Избранного нет.

- Код · [`src/shopViews.js:16`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/shopViews.js#L16), [`src/routes/cart.js:29`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/cart.js#L29), [`public/shop.js:9`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/shop.js#L9)
- Проверки · Смежный · [`test/catalog.test.js:12`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/catalog.test.js#L12), [`test/catalog.test.js:43`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/catalog.test.js#L43)
- Опыт участника · Сердечко сохраняет в избранном конкретную фасовку. Первое нажатие «В корзину» добавляет одну штуку. Количество можно менять кнопками или ввести числом.
- Приёмка · В корзине 6 мешков индейки по 15 кг. При выборе 10 кг у этого варианта свой счётчик. Добавление одного мешка 10 кг оставит в корзине две отдельные позиции.
- AC-33-07 · Добавить проверку CJM · [CAT-02](../plans/2026-12-28-ll-cat.md#cat-02)

### LL38-35-01

**Повторный визит** · §35.01 · Основной путь · P2 · M02

**Расхождение** · Сортировка суммирует продажи всех клиентов. История конкретного покупателя, популярность внутри группы и приглашение не задают порядок.

- Код · [`src/services/storefront.js:7`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/storefront.js#L7), [`src/catalog.js:147`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/catalog.js#L147), [`src/routes/shop.js:41`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/shop.js#L41)
- Проверки · Нет · —
- Опыт участника · Наверху привычные товары покупателя, затем популярные у других участников его группы. Заводчику и владельцу доступны свои предложения.
- Приёмка · При первом визите по приглашению первым остаётся корм от заводчика. Если истории покупок нет, клиент видит весь каталог.
- AC-35-01 · Добавить проверку CJM · [CAT-01](../plans/2026-12-28-ll-cat.md#cat-01)

### LL38-35-02

**Подсказки под строкой поиска** · §35.02 · Основной путь · P2 · M02

**Частично** · Подсказка со снимком ведёт в товар без добавления. Для группы показан список весов и минимальная цена, отдельный артикул в подсказке отсутствует.

- Код · [`src/routes/shop.js:91`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/shop.js#L91), [`public/shop.js:355`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/shop.js#L355)
- Проверки · Смежный · [`test/deskSearch.test.js:134`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deskSearch.test.js#L134), [`test/deskSearch.test.js:150`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deskSearch.test.js#L150)
- Опыт участника · Запрос «клатц индейка» показывает подходящие позиции с фото, названием, весом и артикулом. Нажатие открывает карточку именно той упаковки, которую выбрал покупатель.
- Приёмка · Корзина при переходе не меняется. В подсказках нет кнопки покупки. В обычном каталоге сохраняется быстрое добавление.
- AC-35-02 · Добавить проверку CJM · [CAT-03](../plans/2026-12-28-ll-cat.md#cat-03)

### LL38-35-03

**Как найти конкретную упаковку** · §35.03 · Основной путь · P2 · M02

**Частично** · Вес, дробные фасовки, артикул и штрихкод распознаются. Сервер учитывает переданные фильтры, но новая отправка строки поиска не включает выбранные в боковой форме условия.

- Код · [`src/services/productSearch.js:15`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/productSearch.js#L15), [`src/catalog.js:181`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/catalog.js#L181), [`src/shopViews.js:185`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/shopViews.js#L185)
- Проверки · Прямой · [`test/deskSearch.test.js:107`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deskSearch.test.js#L107), [`test/catalog.test.js:77`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/catalog.test.js#L77)
- Опыт участника · «Клатц индейка 15 кг» ведёт к фасовке 15 кг. Поиск по артикулу или штрихкоду даёт точное совпадение. Для полуторных мешков можно написать 1,5 кг.
- Приёмка · Не путать запрошенный вес с ценой, номером артикула или весом животного. В результатах учитываем выбранные фильтры.
- AC-35-03 · Добавить проверку CJM · [CAT-03](../plans/2026-12-28-ll-cat.md#cat-03)

### LL38-35-04

**Фильтр на телефоне** · §35.04 · Основной путь · P2 · M02

**Есть** · До 900 пикселей открывается отдельный экран. Счётчик обновляется до применения, ноль блокирует показ, крестик и возврат сбрасывают несохранённые отметки.

- Код · [`public/style.css:347`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/style.css#L347), [`public/shop.js:255`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/shop.js#L255), [`public/shop.js:283`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/shop.js#L283)
- Проверки · Смежный · [`test/catalogPerformance.test.js:6`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/catalogPerformance.test.js#L6)
- Опыт участника · Фильтры открываются на весь экран. Можно выбрать несколько значений, проверить число найденных товаров и нажать «Показать».
- Приёмка · Крестик и возврат назад закрывают экран без применения новых отметок. «Сбросить» очищает отбор. При нуле совпадений можно изменить выбор.
- AC-35-04 · Зафиксировать поведение · [CAT-03](../plans/2026-12-28-ll-cat.md#cat-03)

### LL38-35-05

**Фильтр на компьютере** · §35.05 · Основной путь · P2 · M02

**Есть** · Боковые фильтры применяются сразу. Есть поиск бренда и раскрытие списков. Значения внутри условия объединяются, разные условия пересекаются, итог считается по карточкам.

- Код · [`src/shopViews.js:134`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/shopViews.js#L134), [`public/shop.js:274`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/shop.js#L274), [`src/catalog.js:130`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/catalog.js#L130), [`src/routes/shop.js:61`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/shop.js#L61)
- Проверки · Смежный · [`test/catalogPerformance.test.js:6`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/catalogPerformance.test.js#L6), [`test/deskSearch.test.js:172`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deskSearch.test.js#L172)
- Опыт участника · Фильтры остаются сбоку. Изменения применяются сразу. Есть поиск по брендам, счётчики и раскрытие длинных списков.
- Приёмка · Внутри одного условия достаточно любого выбранного значения. Между разными условиями требуется совпадение всех. Итоговое число товаров учитывает объединённые фасовки.
- AC-35-05 · Зафиксировать поведение · [CAT-03](../plans/2026-12-28-ll-cat.md#cat-03)

### LL38-35-06

**Вес и дополнительные свойства** · §35.06 · Основной путь · P2 · M02

**Частично** · Ползунок и настройки шести фильтров есть. Нет размера породы, назначения, потребностей, отбора по акции и наличию. Проверка одобрения для цен отсутствует.

- Код · [`src/catalog.js:53`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/catalog.js#L53), [`src/catalog.js:208`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/catalog.js#L208), [`src/shopViews.js:143`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/shopViews.js#L143)
- Проверки · Смежный · [`test/catalog.test.js:52`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/catalog.test.js#L52), [`test/deskSearch.test.js:242`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deskSearch.test.js#L242)
- Опыт участника · Для веса сохраняем ползунок с границами по реальным фасовкам. К типу, бренду, виду животного, возрасту и вкусу добавляем размер породы, назначение и особые потребности при наличии данных.
- Приёмка · Сохраняем правила видимости и сортировки значений. Учитываем наличие и акции. Цены, отбор по цене и акции доступны после одобрения.
- AC-35-06 · Добавить проверку CJM · [CAT-03](../plans/2026-12-28-ll-cat.md#cat-03)

### LL38-35-07

**Совпадение по одной фасовке** · §35.07 · Основной путь · P2 · M02

**Есть** · Фильтрация выполняется по отдельным артикулам до объединения. По умолчанию открывается совпавший вариант, переключатель сохраняет остальные фасовки группы.

- Код · [`src/catalog.js:126`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/catalog.js#L126), [`src/catalog.js:144`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/catalog.js#L144), [`src/catalog.js:226`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/catalog.js#L226)
- Проверки · Смежный · [`test/deskSearch.test.js:134`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deskSearch.test.js#L134), [`test/catalogPerformance.test.js:6`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/catalogPerformance.test.js#L6)
- Опыт участника · Если фильтру соответствует 10 кг, в выдаче открывается вариант 10 кг. В карточке по-прежнему можно выбрать другие варианты и увидеть их собственные характеристики.
- Приёмка · Проверяем все условия на одном артикуле. Если у 10 кг есть нужная отметка, а у 15 кг её нет, одновременно выбранные вес 15 кг и эта отметка не должны давать совпадение.
- AC-35-07 · Зафиксировать поведение · [CAT-03](../plans/2026-12-28-ll-cat.md#cat-03)

### LL38-36-01

**Фотографии** · §36.01 · Основной путь · P2 · M02

**Частично** · Галерея формируется из фото конкретного артикула, есть миниатюры и перелистывание. Полноэкранное увеличение этикетки не найдено.

- Код · [`src/shopViews.js:288`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/shopViews.js#L288), [`src/shopViews.js:302`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/shopViews.js#L302), [`public/shop.js:545`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/shop.js#L545)
- Проверки · Смежный · [`test/catalogLazy.test.js:38`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/catalogLazy.test.js#L38), [`test/onec.test.js:525`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/onec.test.js#L525)
- Опыт участника · При выборе 15 кг галерея показывает только фотографии 15 кг. Нажатием можно открыть снимок крупно, увеличить этикетку и перелистать другие снимки.
- Приёмка · После смены веса или вкуса показываем первый снимок выбранного артикула. Общую галерею для разных фасовок не собираем.
- AC-36-01 · Добавить проверку CJM · [CAT-04](../plans/2026-12-28-ll-cat.md#cat-04)

### LL38-36-02

**Описание и характеристики** · §36.02 · Основной путь · P2 · M02

**Есть** · Название, фото, описание и непустые характеристики берутся из данных одной фасовки. Описание и характеристики показаны под блоком покупки.

- Код · [`src/feed.js:81`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/feed.js#L81), [`src/shopViews.js:291`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/shopViews.js#L291), [`src/shopViews.js:329`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/shopViews.js#L329)
- Проверки · Смежный · [`test/catalogPerformance.test.js:68`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/catalogPerformance.test.js#L68)
- Опыт участника · Под кнопкой покупки видны краткое описание и основные характеристики. Для корма это могут быть возраст, размер породы, назначение, вкус и особенности питания.
- Приёмка · Выводим заполненные значения выбранной фасовки. Фото, характеристики и название относятся к одному артикулу.
- AC-36-02 · Зафиксировать поведение · [CAT-04](../plans/2026-12-28-ll-cat.md#cat-04)

### LL38-36-03

**Состав и кормление** · §36.03 · Основной путь · P2 · M02

**Частично** · Выделяются текстовые разделы из характеристик текущего артикула. Они сразу раскрыты, отдельной таблицы норм и сворачивания нет.

- Код · [`src/shopViews.js:259`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/shopViews.js#L259), [`src/shopViews.js:330`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/shopViews.js#L330), [`src/shopViews.js:246`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/shopViews.js#L246)
- Проверки · Нет · —
- Опыт участника · «Состав», «Питательная ценность» и «Нормы кормления» раскрываются по нажатию. В примере у индейки KLATZ! 15 кг есть таблица норм. У 10 кг этого раздела нет.
- Приёмка · Пустые разделы скрываем. Если нужного значения нет, не переносим нормы, состав или другие характеристики с соседней фасовки.
- AC-36-03 · Добавить проверку CJM · [CAT-04](../plans/2026-12-28-ll-cat.md#cat-04)

### LL38-36-06

**Другой вес и похожие товары** · §36.06 · Основной путь · P2 · M02

**Частично** · Есть другие веса и похожие товары по виду животного, категории и продажам. Возраст, назначение и закрепление администратором не учитываются.

- Код · [`src/routes/shop.js:112`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/shop.js#L112), [`src/shopViews.js:311`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/shopViews.js#L311), [`src/shopViews.js:334`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/shopViews.js#L334)
- Проверки · Смежный · [`test/catalog.test.js:43`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/catalog.test.js#L43)
- Опыт участника · Для товара под заказ сначала предлагаем доступные фасовки того же корма. Затем показываем похожие товары. Первоначально выбранную упаковку можно оставить.
- Приёмка · Учитываем вид животного, возраст и назначение. Администратор может закрепить подходящие варианты. Добавление или замена происходит по решению покупателя.
- AC-36-06 · Добавить проверку CJM · [CAT-04](../plans/2026-12-28-ll-cat.md#cat-04)

### LL38-36-07

**Избранное и недавние просмотры** · §36.07 · Основной путь · P2 · M02

**Не найдено** · Сохранение в браузере относится к размеру фото. Серверное избранное, история просмотров и её отдельная очистка не найдены.

- Код · [`src/shopViews.js:315`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/shopViews.js#L315), [`public/shop.js:493`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/shop.js#L493)
- Проверки · Нет · —
- Опыт участника · Участник находит избранные фасовки с другого устройства после входа в свою учётную запись. Блок «Недавно смотрели» можно очистить.
- Приёмка · Очистка истории не затрагивает избранное или корзину. Избранное привязано к аккаунту. Автономный макет показывает это в одном браузере на примере двух профилей.
- AC-36-07 · Добавить проверку CJM · [CAT-05](../plans/2026-12-28-ll-cat.md#cat-05)

### LL38-49-01

**По запросу ничего не найдено** · §49.01 · Рабочий вариант · P1 · M02 / M15

**Частично** · Есть пустая выдача, снятие отдельных фильтров и сохранение глубины списка в адресе. В сообщении нет перехода к изменению фильтров, точная прокрутка не сохраняется явно.

- Код · [`src/shopViews.js:234`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/shopViews.js#L234), [`src/shopViews.js:240`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/shopViews.js#L240), [`public/shop.js:317`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/shop.js#L317)
- Проверки · Смежный · [`test/deskSearch.test.js:134`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deskSearch.test.js#L134)
- Опыт участника · Поиск «индейка 15 кг» ничего не дал. Можно изменить запрос, открыть категорию или снять один из выбранных фильтров.
- Приёмка · Показываем активные условия и действие «Изменить фильтры». При возврате из карточки восстанавливаем запрос, фильтры и место в списке.
- AC-49-01 · Добавить проверку CJM · [CAT-03](../plans/2026-12-28-ll-cat.md#cat-03)

### LL38-49-02

**Переход из старой рекомендации** · §49.02 · Рабочий вариант · P1 · M02 / M15

**Расхождение** · Для скрытой позиции возвращается 404 с поиском и ссылкой в магазин. Рекомендация после входа не восстанавливается, нет других весов и обращения к менеджеру.

- Код · [`src/http/access.js:49`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/http/access.js#L49), [`src/routes/shop.js:109`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/shop.js#L109), [`src/shopViews.js:338`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/shopViews.js#L338)
- Проверки · Смежный · [`test/checkout.test.js:221`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L221)
- Опыт участника · Корм по сохранённой ссылке временно недоступен. Можно посмотреть другие веса или написать менеджеру.
- Приёмка · После входа проверяем доступ к товару. Сохраняем исходную рекомендацию и даём выбрать замену. Прежнюю цену и акции скрытой позиции не показываем.
- AC-49-02 · Добавить проверку CJM · [CAT-01](../plans/2026-12-28-ll-cat.md#cat-01)

### LL38-49-03

**Похожий корм отличается** · §49.03 · Рабочий вариант · P1 · M02 / M15

**Частично** · Похожие товары подбираются по виду животного, категории и продажам. Нет сравнения назначения, возраста и вкуса, консультации или подтверждаемой замены.

- Код · [`src/routes/shop.js:113`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/shop.js#L113), [`src/shopViews.js:334`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/shopViews.js#L334)
- Проверки · Нет · —
- Опыт участника · Покупатель видит вкус, возраст, вес и назначение альтернативы. Если у корма есть особые показания, можно обсудить выбор с менеджером.
- Приёмка · Показываем различия по данным артикулов. Если сведений не хватает, не обещаем одинаковый состав. В корзине меняем товар только после подтверждения.
- AC-49-03 · Добавить проверку CJM · [CAT-04](../plans/2026-12-28-ll-cat.md#cat-04)
