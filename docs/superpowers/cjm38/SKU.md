# SKU · Ассортимент, цены 1С и наличие

[Начало](../README.md) · [План](../plans/2026-12-28-ll-sku.md) · [Все требования](requirements.csv) · [Как читать](README.md)

Снимок XML, ключи УТ, коэффициент упаковки, прайс, склад и видимый статус наличия.

Сценариев с этим основным модулем — 13. Код и тесты привязаны к `b550e71`. Учитывайте обе части приёмки и результат каждой связанной задачи.

### LL38-05-02

**Как показать наличие каждой фасовки** · §05.02 · Основной путь · P0 · M01

**Расхождение** · Список ограничивает складские данные по роли, но карточка выводит точное число штук по трём складам. Настраиваемой шкалы наличия нет.

- Код · [`src/routes/shop.js:23`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/shop.js#L23), [`src/shopViews.js:317`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/shopViews.js#L317), [`src/cities.js:12`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/cities.js#L12)
- Проверки · Смежный · [`test/catalog.test.js:12`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/catalog.test.js#L12), [`test/catalog.test.js:43`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/catalog.test.js#L43)
- Опыт участника · В каталоге, поиске, карточке и корзине показываем только статус наличия. Покупатель видит, сколько выбрал сам. Точные остатки до и после одобрения доступны только сотрудникам.
- Приёмка · В админке настраиваем выбор склада для показа наличия и границы статусов. Начальные значения для каждой фасовки в штуках — 0 «Под заказ», 1–3 «Мало», 4–10 «В наличии», от 11 «Много».
- AC-05-02 · Добавить проверку CJM · [SKU-03](../plans/2026-12-28-ll-sku.md#sku-03)

### LL38-06-02

**Товара не хватает** · §06.02 · Основной путь · P0 · M02 / M03

**Расхождение** · Количество сохраняется даже при нуле, но карточка раскрывает штуки по складам. Нехватка не переводит доставку на согласование.

- Код · [`src/services/placeOrder.js:38`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/placeOrder.js#L38), [`src/shopViews.js:317`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/shopViews.js#L317), [`src/cities.js:12`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/cities.js#L12)
- Проверки · Прямой · другое правило · [`test/checkout.test.js:309`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L309), [`test/onec.test.js:510`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/onec.test.js#L510)
- Опыт участника · Все 10 мешков остаются в корзине. «Сейчас доступна только часть партии. Дату получения всей партии согласует менеджер». При нулевом остатке видно «Под заказ».
- Приёмка · Менеджер согласует с клиентом дату и внесёт её в заказ до подтверждения. Количество не уменьшаем. Заказ автоматически не делим. Точный остаток видят только сотрудники.
- AC-06-02 · Заменить старое ожидание · [SKU-02](../plans/2026-12-28-ll-sku.md#sku-02)

### LL38-33-06

**Наличие без точных остатков** · §33.06 · Основной путь · P0 · M02

**Расхождение** · Точные количества по трём складам скрыты в списке, но видны покупателю на странице товара. Тест прямо требует числа. Четырёх порогов наличия нет.

- Код · [`src/shopViews.js:317`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/shopViews.js#L317), [`src/cities.js:12`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/cities.js#L12), [`src/routes/shop.js:23`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/shop.js#L23)
- Проверки · Прямой · другое правило · [`test/onec.test.js:510`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/onec.test.js#L510), [`test/catalog.test.js:12`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/catalog.test.js#L12)
- Опыт участника · Видно «Под заказ», «Мало», «В наличии» или «Много». Клиент видит выбранное им количество. Остатки в штуках доступны сотрудникам.
- Приёмка · Склад и пороги задаются в настройках. Начальные значения — 0, 1–3, 4–10 и от 11 штук. Если полной партии нет, сохраняем всё количество, менеджер согласует дату.
- AC-33-06 · Заменить старое ожидание · [SKU-03](../plans/2026-12-28-ll-sku.md#sku-03)

### LL38-37-01

**Разные цены для двух групп** · §37.01 · Основной путь · P0 · M02

**Расхождение** · Для упаковки рассчитывается одна оптовая цена. Вид цены по группе не выбирается, из нескольких акций всегда применяется одна.

- Код · [`src/onec/wholesale.js:5`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/onec/wholesale.js#L5), [`src/onec/wholesale.js:63`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/onec/wholesale.js#L63), [`public/productOffers.js:118`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/productOffers.js#L118)
- Проверки · Смежный · [`test/guidExchange.test.js:54`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/guidExchange.test.js#L54), [`test/productOffers.test.js:12`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/productOffers.test.js#L12)
- Опыт участника · После одобрения покупатель видит цену своей группы. При смене фасовки цена, условия акции и итог относятся к выбранному артикулу.
- Приёмка · Для заводчиков и владельцев используется свой вид цены в 1С. Акции применяются к цене соответствующей группы. Для каждой акции отдельно задаём совместимость с другими.
- AC-37-01 · Добавить проверку CJM · [SKU-01](../plans/2026-12-28-ll-sku.md#sku-01)

### LL38-37-02

**Цена не заполнена** · §37.02 · Основной путь · P0 · M02

**Расхождение** · При отсутствии положительной цены товар скрыт, прямая ссылка даёт 404, добавление запрещено. Действия «Уточнить цену» нет.

- Код · [`src/services/storefront.js:27`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/storefront.js#L27), [`src/routes/shop.js:106`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/shop.js#L106), [`src/routes/cart.js:15`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/cart.js#L15)
- Проверки · Смежный · [`test/onec.test.js:475`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/onec.test.js#L475)
- Опыт участника · Вместо покупки появляется «Уточнить цену». Открывается связь с менеджером с названием и артикулом. После появления цены товар можно заказать.
- Приёмка · Не подставляем цену другой группы. Отсутствующая цена не превращает товар в подарок. На этапе проверки заявки сохраняется обычная корзина без цен.
- AC-37-02 · Добавить проверку CJM · [SKU-01](../plans/2026-12-28-ll-sku.md#sku-01)

### LL38-37-03

**Правка отдельного поля** · §37.03 · Основной путь · P0 · M02

**Расхождение** · Сохранение прежнего содержимого включается для всей карточки при отсутствии XML. При новом предложении фото и описание обновляются вместе, отдельных ручных блокировок нет.

- Код · [`src/feed.js:244`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/feed.js#L244), [`src/onec/catalogLinks.js:90`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/onec/catalogLinks.js#L90), [`src/routes/admin/products.js:187`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/admin/products.js#L187)
- Проверки · Смежный · [`test/catalogImport.test.js:163`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/catalogImport.test.js#L163)
- Опыт участника · Администратор исправил фото, а затем из XML пришли новые фото и описание. На сайте остаётся выбранное администратором фото, описание обновляется.
- Приёмка · Защищаем от перезаписи только исправленное поле. Администратор может отдельно вернуть автоматическое обновление поля из XML.
- AC-37-03 · Добавить проверку CJM · [SKU-05](../plans/2026-12-28-ll-sku.md#sku-05)

### LL38-37-04

**Артикул исчез из выгрузки** · §37.04 · Основной путь · P0 · M02

**Расхождение** · При исчезновении только из XML прежнее содержимое сохраняется и продажа активной позиции продолжается. Цена обнуляется при утрате привязки к упаковке 1С.

- Код · [`src/onec/catalogLinks.js:83`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/onec/catalogLinks.js#L83), [`src/onec/catalogLinks.js:102`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/onec/catalogLinks.js#L102), [`src/feed.js:262`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/feed.js#L262)
- Проверки · Прямой · другое правило · [`test/catalogImport.test.js:148`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/catalogImport.test.js#L148)
- Опыт участника · Позиция временно скрывается из продажи до проверки, даже если в 1С товар ещё числится в наличии. Остальные товары остаются доступны.
- Приёмка · Предложение по защите от ошибок — проверять отсутствие артикула только после успешной загрузки полной выгрузки. Сбой загрузки сам по себе не означает исчезновение товара.
- AC-37-04 · Заменить старое ожидание · [SKU-04](../plans/2026-12-28-ll-sku.md#sku-04)

### LL38-37-05

**Товар уже выбран** · §37.05 · Основной путь · P0 · M02

**Частично** · Снятые с продажи позиции отделены от расчёта, количество остаётся в базе. В интерфейсе его нет, при повторе такие позиции пропускаются, замены не предлагаются.

- Код · [`src/services/cart.js:13`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/cart.js#L13), [`src/checkout.js:253`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L253), [`src/routes/checkout.js:57`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/checkout.js#L57)
- Проверки · Смежный · [`test/catalogImport.test.js:189`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/catalogImport.test.js#L189)
- Опыт участника · В корзине, избранном и при повторе сохраняем позицию с пометкой «Временно недоступен». Покупателю доступны варианты замены. Остальное можно заказать.
- Приёмка · Недоступный товар исключаем из итога и из передаваемого заказа. Сохраняем выбранное количество. Замены автоматически в корзину не добавляем.
- AC-37-05 · Добавить проверку CJM · [SKU-04](../plans/2026-12-28-ll-sku.md#sku-04)

### LL38-37-06

**Артикул снова появился** · §37.06 · Основной путь · P0 · M02

**Расхождение** · Новые товары создаются скрытыми. У ранее активной связанной позиции успешная загрузка снимает ошибку и возвращает цену без обязательной проверки администратором.

- Код · [`src/feed.js:239`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/feed.js#L239), [`src/feed.js:256`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/feed.js#L256), [`src/services/storefront.js:27`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/storefront.js#L27)
- Проверки · Смежный · [`test/catalogImport.test.js:163`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/catalogImport.test.js#L163)
- Опыт участника · Пока проверка не закончена, позиция остаётся недоступной. После проверки администратором покупатель снова может выбрать её для заказа при наличии цены своей группы.
- Приёмка · Даже точное совпадение с прежней карточкой не возобновляет продажу автоматически. Среди уже оформленных заказов замен не делаем.
- AC-37-06 · Добавить проверку CJM · [SKU-04](../plans/2026-12-28-ll-sku.md#sku-04)

### LL38-37-07

**Разделение полномочий** · §37.07 · Основной путь · P0 · M02

**Частично** · Управление фасовками ограничено администратором, акции доступны также главному менеджеру. Редактор фотографий, закрепление аналогов и проверка повторной публикации не найдены.

- Код · [`src/routes/admin/products.js:120`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/admin/products.js#L120), [`src/routes/admin/products.js:187`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/admin/products.js#L187), [`src/routes/admin/productOffers.js:25`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/admin/productOffers.js#L25)
- Проверки · Смежный · [`test/adminProductOffers.test.js:6`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/adminProductOffers.test.js#L6), [`test/deskProductOffers.test.js:55`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deskProductOffers.test.js#L55)
- Опыт участника · Только администратор меняет фото и характеристики, объединяет товары в линейки, закрепляет похожие позиции и возвращает товар в продажу после проверки.
- Приёмка · Главный менеджер и администратор настраивают акции. Это право само по себе не открывает доступ к редактированию карточек. Менеджеры видят действующие предложения при оформлении.
- AC-37-07 · Добавить проверку CJM · [SKU-05](../plans/2026-12-28-ll-sku.md#sku-05)

### LL38-48-01

**Группа и цена** · §48.01 · Рабочий вариант · P0 · M02 / M04

**Расхождение** · Единственный «Оптовый прайс» ищется по названию. Привязки групп к идентификаторам нет, товар без цены скрывается, закрытого расчёта до одобрения нет.

- Код · [`src/onec/wholesale.js:5`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/onec/wholesale.js#L5), [`src/onec/wholesale.js:63`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/onec/wholesale.js#L63), [`src/services/storefront.js:27`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/storefront.js#L27)
- Проверки · Смежный · [`test/guidExchange.test.js:54`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/guidExchange.test.js#L54), [`test/onec.test.js:475`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/onec.test.js#L475)
- Опыт участника · У заводчика и владельца разные предложения. До одобрения заявки доступен выбор товаров без финансового расчёта.
- Приёмка · Администратор связывает каждую группу с отдельным видом цены по идентификатору 1С. Пустую цену заменяет «Уточнить цену». Подставлять цену соседней группы нельзя.
- AC-48-01 · Добавить проверку CJM · [SKU-01](../plans/2026-12-28-ll-sku.md#sku-01)

### LL38-48-02

**Адрес или город изменился** · §48.02 · Рабочий вариант · P0 · M02 / M04

**Расхождение** · Для витрины суммируется наличие по складам, в карточке видны точные количества. Выбор пункта или адреса не запускает проверку полноты партии и срока.

- Код · [`src/onec/wholesale.js:112`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/onec/wholesale.js#L112), [`src/shopViews.js:317`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/shopViews.js#L317), [`src/delivery/ticket.js:39`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/delivery/ticket.js#L39)
- Проверки · Смежный · [`test/onec.test.js:510`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/onec.test.js#L510), [`test/pickupSettings.test.js:81`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/pickupSettings.test.js#L81)
- Опыт участника · Покупатель видит город и наличие словами. При смене пункта проверяет новый срок. Даже при нехватке можно оставить всё количество.
- Приёмка · При самовывозе берём выбранный склад, при доставке склад маршрута. Пока адрес неизвестен, используем склад города из настроек. При отсутствии связи показываем «Уточняем».
- AC-48-02 · Добавить проверку CJM · [SKU-02](../plans/2026-12-28-ll-sku.md#sku-02)

### LL38-48-03

**Получен неполный файл товаров** · §48.03 · Рабочий вариант · P0 · M02 / M04

**Расхождение** · Повреждённый файл и массовая потеря останавливают публикацию. Если выгрузка принята, отсутствие артикула только в XML не блокирует продажу до проверки.

- Код · [`src/feed.js:55`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/feed.js#L55), [`src/feed.js:180`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/feed.js#L180), [`src/onec/catalogLinks.js:83`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/onec/catalogLinks.js#L83)
- Проверки · Прямой · другое правило · [`test/catalogImport.test.js:76`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/catalogImport.test.js#L76), [`test/catalogImport.test.js:148`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/catalogImport.test.js#L148)
- Опыт участника · Если артикул временно скрыт, он остаётся в корзине с пометкой. Выбранные доступные фасовки можно заказать.
- Приёмка · Проверяем целостность XML до сравнения. Сбой файла не меняет каталог. Пропажа из полной выгрузки закрывает продажу до решения администратора, в том числе после возврата артикула.
- AC-48-03 · Заменить старое ожидание · [SKU-04](../plans/2026-12-28-ll-sku.md#sku-04)
