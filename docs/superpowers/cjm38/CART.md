# CART · Корзина и расчёт

[Начало](../README.md) · [План](../plans/2026-12-28-ll-cart.md) · [Все требования](requirements.csv) · [Как читать](README.md)

Корзина участника в активной роли и версия согласованного расчёта.

Сценариев с этим основным модулем — 25. Код и тесты привязаны к `b550e71`. Учитывайте обе части приёмки и результат каждой связанной задачи.

### LL38-05-03

**Корзина во время проверки** · §05.03 · Основной путь · P1 · M01

**Расхождение** · Выбор сохраняется в базе. Сумма, баллы и оформление доступны сразу после входа, отдельной корзины на проверке нет.

- Код · [`src/routes/cart.js:25`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/cart.js#L25), [`src/routes/cart.js:72`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/cart.js#L72), [`src/routes/checkout.js:33`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/checkout.js#L33)
- Проверки · Смежный · [`test/checkout.test.js:309`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L309)
- Опыт участника · Видны товары, выбранные фасовки и количество. Можно добавлять и удалять позиции. Под списком — «Корзина сохранена. После одобрения вы увидите цены и сможете оформить заказ».
- Приёмка · Сохраняем корзину без резерва и отправки в 1С. До одобрения скрываем суммы, прогноз баллов и кнопку оформления.
- AC-05-03 · Добавить проверку CJM · [CART-01](../plans/2026-12-28-ll-cart.md#cart-01)

### LL38-05-06

**Что стало с корзиной после одобрения** · §05.06 · Основной путь · P1 · M01

**Частично** · Корзина использует актуальные товары и акции, оформление сверяет состав и цены. Перерасчёт по группе при одобрении и выделение изменённых строк отсутствуют.

- Код · [`src/routes/cart.js:68`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/cart.js#L68), [`src/services/placeOrder.js:24`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/placeOrder.js#L24)
- Проверки · Смежный · [`test/shopProductOffers.test.js:20`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/shopProductOffers.test.js#L20), [`test/checkout.test.js:384`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L384)
- Опыт участника · Все выбранные позиции на месте. Видны цены за упаковку, действующие акции и итог по товарам. Заводчик проверяет список и решает, что оставить.
- Приёмка · Цены определяем по группе покупателя на момент одобрения. Заново проверяем наличие и доступность товаров. Если что-то изменилось, выделяем строку. Изменения и заказ подтверждает клиент.
- AC-05-06 · Добавить проверку CJM · [CART-01](../plans/2026-12-28-ll-cart.md#cart-01)

### LL38-05-07

**Заводчик перешёл к оформлению** · §05.07 · Основной путь · P1 · M01

**Частично** · Форма подставляет город, имя и телефон, есть расчёт рейса. Нет обязательной личной проверки первого заказа при самовывозе и адреса по выбранному питомнику.

- Код · [`src/checkout.js:347`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L347), [`src/checkout.js:379`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L379), [`src/onec/intake.js:33`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/onec/intake.js#L33)
- Проверки · Смежный · [`test/deliveryIntegration.test.js:123`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deliveryIntegration.test.js#L123), [`test/checkout.test.js:223`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L223)
- Опыт участника · На одной странице видны все поля. Подставляем имя, телефон, город и основной адрес или адрес выбранного питомника. Данные можно изменить. Сразу платить не нужно.
- Приёмка · Предлагаем ближайший рейс. При нехватке или запросе другой даты менеджер согласует срок. Первый заказ нового заводчика всегда согласуем лично, в том числе при самовывозе.
- AC-05-07 · Добавить проверку CJM · [CART-01](../plans/2026-12-28-ll-cart.md#cart-01)

### LL38-06-04

**Человек отвлёкся и вернулся позже** · §06.04 · Основной путь · P1 · M02 / M03

**Частично** · Корзина, адреса и заказы привязаны к пользователю. Перехода от проверки к ценам группы нет. Рассылка о брошенной корзине не найдена.

- Код · [`src/services/cart.js:9`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/cart.js#L9), [`src/services/addresses.js:23`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/addresses.js#L23), [`src/routes/checkout.js:36`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/checkout.js#L36)
- Проверки · Смежный · [`test/catalogPerformance.test.js:22`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/catalogPerformance.test.js#L22), [`test/checkout.test.js:238`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L238)
- Опыт участника · Корзина сохраняется и во время проверки заявки. До одобрения видны товары и выбранное количество. Затем показываем цены своей группы и пересчитываем итог перед оформлением.
- Приёмка · Не отправляем автоматические СМС о брошенной корзине. При входе в другой аккаунт не переносим чужие адреса, корзину или историю.
- AC-06-04 · Добавить проверку CJM · [CART-05](../plans/2026-12-28-ll-cart.md#cart-05)

### LL38-06-05

**Цена или дата изменились на последнем шаге** · §06.05 · Основной путь · P1 · M02 / M03

**Частично** · Ключ защищает повторную отправку без СМС. Смена цен или количества возвращает в корзину без сравнения версий и сохранения полей.

- Код · [`src/services/placeOrder.js:14`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/placeOrder.js#L14), [`src/services/placeOrder.js:27`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/placeOrder.js#L27), [`src/routes/checkout.js:75`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/checkout.js#L75)
- Проверки · Смежный · [`test/checkout.test.js:232`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L232), [`test/checkout.test.js:384`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L384), [`test/authSecurity.test.js:232`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/authSecurity.test.js#L232)
- Опыт участника · Показываем причину изменения и новый итог. При окончании акции можно убрать третью банку. Если на двух устройствах количество разное, даём выбрать и сохраняем поля формы.
- Приёмка · Оформление без повторного СМС. При обрыве связи проверяем, сохранился ли заказ. Если да, открываем его номер и текущий шаг. Повторная отправка не должна создавать дубль.
- AC-06-05 · Добавить проверку CJM · [CART-05](../plans/2026-12-28-ll-cart.md#cart-05)

### LL38-38-01

**До одобрения заявки** · §38.01 · Основной путь · P0 · M03

**Расхождение** · Корзина открыта вошедшему пользователю сразу с расчётом, акциями и переходом к оформлению. Отдельного ожидания одобрения нет.

- Код · [`src/routes/cart.js:67`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/cart.js#L67), [`src/checkout.js:266`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L266), [`src/http/access.js:46`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/http/access.js#L46)
- Проверки · Смежный · [`test/catalogPerformance.test.js:61`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/catalogPerformance.test.js#L61), [`test/authSecurity.test.js:232`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/authSecurity.test.js#L232)
- Опыт участника · Можно собрать корзину, отметить нужные товары и изменить количество. Вместо суммы видна подсказка о том, что заказ можно оформить после одобрения.
- Приёмка · Сохраняем товары и выбор клиента. Пока заявка на проверке, цены, акции, прогноз баллов и переход к оформлению скрыты.
- AC-38-01 · Добавить проверку CJM · [CART-01](../plans/2026-12-28-ll-cart.md#cart-01)

### LL38-38-02

**Цены открылись** · §38.02 · Основной путь · P0 · M03

**Частично** · Корзина заново читает активные позиции и акции. Одобрение не переключает вид цены, наличие по складу в расчёте строки не проверяется.

- Код · [`src/services/cart.js:13`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/cart.js#L13), [`src/routes/cart.js:70`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/cart.js#L70), [`src/routes/checkout.js:20`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/checkout.js#L20)
- Проверки · Смежный · [`test/shopProductOffers.test.js:57`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/shopProductOffers.test.js#L57)
- Опыт участника · Покупатель возвращается к своему списку, видит цены и проверяет позиции перед заказом. Нажатие «К оформлению» открывает форму.
- Приёмка · Берём вид цены группы из 1С. Проверяем доступность артикулов, наличие и действующие предложения. Само одобрение заказ не создаёт.
- AC-38-02 · Добавить проверку CJM · [CART-01](../plans/2026-12-28-ll-cart.md#cart-01)

### LL38-38-03

**Что видно в строке** · §38.03 · Основной путь · P1 · M03

**Частично** · Есть фото, фасовка, артикул, обычная цена и сумма до скидки. Скидка и баллы показаны суммарно, нет веса строки и статуса наличия.

- Код · [`src/checkout.js:242`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L242), [`public/shop.js:90`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/shop.js#L90), [`public/shop.js:66`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/shop.js#L66)
- Проверки · Смежный · [`test/shopProductOffers.test.js:114`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/shopProductOffers.test.js#L114)
- Опыт участника · Фото выбранной фасовки, название, вкус, вес упаковки, статус наличия и количество. Для шести мешков по 10 кг виден общий вес 60 кг.
- Приёмка · Показываем цену за штуку, скидку, сумму по строке и прогноз баллов за эту строку. При изменении количества пересчитываем строку и весь заказ. Точный остаток видят сотрудники.
- AC-38-03 · Добавить проверку CJM · [CART-02](../plans/2026-12-28-ll-cart.md#cart-02)

### LL38-38-04

**Выбор для заказа** · §38.04 · Основной путь · P1 · M03

**Частично** · Галочки и общий выбор управляют расчётом, пустой выбор блокирует оформление. Нет веса выбранного заказа и ввода числа непосредственно в счётчике корзины.

- Код · [`src/checkout.js:239`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L239), [`public/shop.js:43`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/shop.js#L43), [`src/routes/checkout.js:20`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/checkout.js#L20)
- Проверки · Смежный · [`test/shopProductOffers.test.js:114`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/shopProductOffers.test.js#L114), [`test/checkout.test.js:309`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L309)
- Опыт участника · Галочка у каждой доступной строки. Можно отметить всё или оставить на потом часть товаров. Количество меняется через «− / +» или вводом числа.
- Приёмка · Учитываем только выбранные товары при подсчёте веса, акций, списания и начисления. Если ничего не отмечено, предлагаем выбрать товары. Оформление недоступно.
- AC-38-04 · Добавить проверку CJM · [CART-02](../plans/2026-12-28-ll-cart.md#cart-02)

### LL38-38-05

**Сумма всегда под рукой** · §38.05 · Основной путь · P1 · M03

**Частично** · Сумма и кнопка закреплены на телефоне. Сумма не интерактивна, расчёт находится в отдельном блоке без общего веса.

- Код · [`src/checkout.js:277`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L277), [`public/style.css:1198`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/style.css#L1198), [`public/shop.js:75`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/shop.js#L75)
- Проверки · Смежный · [`test/shopProductOffers.test.js:141`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/shopProductOffers.test.js#L141)
- Опыт участника · На телефоне внизу закреплены сумма выбранных товаров и «К оформлению». Нажатие на сумму открывает подробный расчёт.
- Приёмка · Раскрываем стоимость товаров, скидки, подарки, баллы и итог. Отдельно показываем общий вес. При закрытии расчёта сохраняем место в списке.
- AC-38-05 · Добавить проверку CJM · [CART-02](../plans/2026-12-28-ll-cart.md#cart-02)

### LL38-38-06

**Добавление к отложенному товару** · §38.06 · Основной путь · P1 · M03

**Расхождение** · У фасовки одна строка. Добавление суммирует и отмечает всё, счётчик с установкой количества сохраняет прошлую отметку. Разделить новую и отложенную части нельзя.

- Код · [`src/routes/cart.js:29`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/cart.js#L29), [`src/services/cart.js:3`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/cart.js#L3), [`public/shop.js:13`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/shop.js#L13)
- Проверки · Нет · —
- Опыт участника · Пять мешков сняты с заказа. При добавлении ещё одного из каталога предлагаем «Заказать 1, оставить 5 на потом» или «Заказать все 6».
- Приёмка · В первом случае в расчёт входит только один новый мешок. Пять сохраняются отдельно без галочки. Во втором все шесть входят в заказ.
- AC-38-06 · Добавить проверку CJM · [CART-02](../plans/2026-12-28-ll-cart.md#cart-02)

### LL38-38-07

**Удаление и отмена действия** · §38.07 · Основной путь · P1 · M03

**Частично** · Удаляются отдельные и выбранные строки. Нет восстановления прежнего количества и отметки, множественное удаление выполняется без подтверждения.

- Код · [`src/routes/cart.js:22`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/cart.js#L22), [`src/routes/cart.js:57`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/cart.js#L57), [`public/shop.js:86`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/shop.js#L86)
- Проверки · Нет · —
- Опыт участника · Одну строку удаляем сразу, рядом с сообщением об удалении доступно «Вернуть». Если выбрано несколько строк, просим подтвердить удаление.
- Приёмка · Возвращаем прежнее количество и отметку. Сразу пересчитываем цены, подарки и баллы. Удаление отмеченных позиций не затрагивает отложенные товары.
- AC-38-07 · Добавить проверку CJM · [CART-02](../plans/2026-12-28-ll-cart.md#cart-02)

### LL38-39-01

**Вкус, фасовка и количество** · §39.01 · Основной путь · P1 · M03

**Не найдено** · Строка позволяет менять количество, перейти в карточку или удалить товар. Диалога замены с предварительным расчётом всего заказа нет.

- Код · [`src/checkout.js:242`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L242), [`src/routes/cart.js:13`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/cart.js#L13)
- Проверки · Нет · —
- Опыт участника · В строке нажимаем «Изменить». Открываются доступные варианты, количество, вес и новый итог. До нажатия «Заменить» исходная позиция остаётся на месте.
- Приёмка · Пересчитываем весь выбранный заказ с новой позицией, включая акции и баллы. Если у другого вкуса только одна фасовка, явно называем её.
- AC-39-01 · Добавить проверку CJM · [CART-03](../plans/2026-12-28-ll-cart.md#cart-03)

### LL38-39-02

**Сколько мешков оставить** · §39.02 · Основной путь · P1 · M03

**Не найдено** · В карточке можно открыть другой вес. В корзине нет пересчёта количества при замене и сравнения вариантов по массе и цене.

- Код · [`src/shopViews.js:311`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/shopViews.js#L311), [`src/checkout.js:247`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L247)
- Проверки · Нет · —
- Опыт участника · При замене 6 мешков по 10 кг на фасовку 15 кг можно сохранить общий вес (4 мешка, 60 кг) или количество (6 мешков, 90 кг). Можно ввести своё число.
- Приёмка · У обоих вариантов показываем новый вес и сумму с учётом акций и баллов. Меняем корзину только после нажатия «Заменить».
- AC-39-02 · Добавить проверку CJM · [CART-03](../plans/2026-12-28-ll-cart.md#cart-03)

### LL38-39-03

**Нужная фасовка уже есть в корзине** · §39.03 · Основной путь · P1 · M03

**Не найдено** · Добавление увеличивает количество, повтор берёт максимум. Выбор варианта объединения с заменой исходной позиции не предусмотрен.

- Код · [`src/routes/cart.js:29`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/cart.js#L29), [`src/routes/checkout.js:60`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/checkout.js#L60)
- Проверки · Нет · —
- Опыт участника · Меняем три мешка по 10 кг на упаковки по 15 кг. В корзине уже два по 15 кг. «Довести до 3» даст 45 кг, «Добавить ещё 3» даст пять мешков, или 75 кг.
- Приёмка · Клиент сам выбирает вариант и видит итог до подтверждения. Убираем старые три мешка по 10 кг только после замены. При повторе заказа действует тот же выбор.
- AC-39-03 · Добавить проверку CJM · [CART-03](../plans/2026-12-28-ll-cart.md#cart-03)

### LL38-39-04

**Партии не хватает** · §39.04 · Основной путь · P1 · M03

**Частично** · Нулевой остаток не сокращает заказ. В корзине нет предупреждения о нехватке и обязательного согласования всей партии до подтверждения.

- Код · [`src/services/placeOrder.js:38`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/placeOrder.js#L38), [`src/checkout.js:242`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L242), [`src/deskData.js:847`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskData.js#L847)
- Проверки · Смежный · [`test/checkout.test.js:309`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L309)
- Опыт участника · Покупатель запросил десять мешков. Все десять остаются в расчёте. При нехватке показываем «Дату получения всей партии согласует менеджер».
- Приёмка · При нулевом наличии показываем «Под заказ». Заказ автоматически не делим и не сокращаем. Менеджер свяжется с клиентом и укажет дату до подтверждения.
- AC-39-04 · Добавить проверку CJM · [CART-03](../plans/2026-12-28-ll-cart.md#cart-03)

### LL38-39-05

**Позиция временно недоступна** · §39.05 · Основной путь · P1 · M03

**Частично** · Неактивные строки сохраняются отдельно без участия в расчёте. Количество в этом блоке не видно, замен и обязательной проверки возврата из XML нет.

- Код · [`src/services/cart.js:13`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/cart.js#L13), [`src/checkout.js:253`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L253), [`src/services/placeOrder.js:22`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/placeOrder.js#L22)
- Проверки · Нет · —
- Опыт участника · Сохраняем фото, название и количество. Рядом с пометкой «Временно недоступен» предлагаем доступные варианты. Остальные товары можно заказать.
- Приёмка · Исключаем эту позицию из суммы, веса заказа, акций и баллов. После возвращения в XML продажу разрешает администратор. Выбор замены остаётся за покупателем.
- AC-39-05 · Добавить проверку CJM · [CART-03](../plans/2026-12-28-ll-cart.md#cart-03)

### LL38-39-06

**По группе клиента нет цены** · §39.06 · Основной путь · P1 · M03

**Частично** · Строка с нулевой ценой исключается и помечается «Снят с продажи». Цен по группам и обращения к менеджеру с артикулом нет.

- Код · [`src/services/cart.js:13`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/cart.js#L13), [`src/checkout.js:259`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L259), [`src/routes/cart.js:15`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/cart.js#L15)
- Проверки · Смежный · [`test/onec.test.js:475`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/onec.test.js#L475)
- Опыт участника · Кнопка «Уточнить цену» открывает связь с менеджером. Название и артикул уже подставлены. Покупка этой позиции доступна после появления цены.
- Приёмка · Исключаем строку из расчёта. Пустую цену нельзя считать нулевой. Цену другой группы не показываем.
- AC-39-06 · Добавить проверку CJM · [CART-03](../plans/2026-12-28-ll-cart.md#cart-03)

### LL38-40-05

**Сколько баллов потратить** · §40.05 · Основной путь · P1 · M03 / M15

**Частично** · В корзине видны баланс и максимум. Поле списания появляется только при оформлении, для акционных товаров есть проверка распределения баллов.

- Код · [`src/checkout.js:273`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L273), [`src/checkout.js:406`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L406), [`src/services/placeOrder.js:44`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/placeOrder.js#L44)
- Проверки · Смежный · [`test/shopProductOffers.test.js:77`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/shopProductOffers.test.js#L77), [`test/orderLifecycle.test.js:7`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderLifecycle.test.js#L7)
- Опыт участника · Показываем баланс, доступный максимум и выбор суммы в корзине. Например, 9 390 ₽ за товары минус 500 баллов дают 8 890 ₽ до доставки.
- Приёмка · Один балл равен одному рублю. Начислять и списывать можно в том числе на товары по акции. Выбор переносится на оформление, где его можно изменить.
- AC-40-05 · Добавить проверку CJM · [CART-04](../plans/2026-12-28-ll-cart.md#cart-04)

### LL38-40-07

**Прогноз и реальные баллы** · §40.07 · Основной путь · P1 · M03 / M15

**Частично** · Общий прогноз округляется вниз. Списание и возврат есть. Начисление при доставке вызывается вручную в тесте, вызова после оплаты и отгрузки в коде приложения не найдено.

- Код · [`public/loyaltyPoints.js:4`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/loyaltyPoints.js#L4), [`src/points.js:41`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L41), [`src/services/placeOrder.js:56`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/placeOrder.js#L56)
- Проверки · Смежный · [`test/orderLifecycle.test.js:46`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderLifecycle.test.js#L46), [`test/orderLifecycle.test.js:143`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderLifecycle.test.js#L143), [`test/checkout.test.js:260`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L260)
- Опыт участника · В строках показываем ожидаемые начисления, в расчёте — общий прогноз. При оплате 8 890 ₽ за товары и ставке 4% это 355 баллов при округлении вниз.
- Приёмка · Списываем один раз при создании заказа. При отмене восстанавливаем списанное. Начисляем только после полной оплаты и отгрузки в 1С. Доставка и переплата баллов не дают.
- AC-40-07 · Добавить проверку CJM · [CART-04](../plans/2026-12-28-ll-cart.md#cart-04)

### LL38-41-01

**Возвращение в корзину** · §41.01 · Основной путь · P1 · M03

**Частично** · Количество и выбор сохраняются отдельно для каждого аккаунта. Цены и акции читаются заново без сравнения с прошлой ценой строки. Напоминаний о корзине не найдено.

- Код · [`src/services/cart.js:11`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/cart.js#L11), [`src/routes/cart.js:70`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/cart.js#L70), [`src/checkout.js:253`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L253)
- Проверки · Смежный · [`test/catalogPerformance.test.js:61`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/catalogPerformance.test.js#L61), [`test/checkout.test.js:309`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L309)
- Опыт участника · Сохраняем выбранные фасовки, количество и отложенные строки. Если цена или доступность изменились, показываем, к какому товару относится изменение.
- Приёмка · Повторно определяем цены своей группы и применимые акции. Не переносим корзину между аккаунтами. Автоматические СМС о незавершённой покупке не отправляем.
- AC-41-01 · Добавить проверку CJM · [CART-05](../plans/2026-12-28-ll-cart.md#cart-05)

### LL38-41-02

**Срок акции истёк** · §41.02 · Основной путь · P1 · M03

**Частично** · Истёкшее правило перестаёт участвовать в расчёте, количество остаётся. Старый и новый итог не сравниваются, кнопки убрать третью банку нет.

- Код · [`src/productOffers.js:22`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/productOffers.js#L22), [`src/checkout.js:227`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L227), [`public/shopOffers.js:7`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/shopOffers.js#L7)
- Проверки · Смежный · [`test/productOffers.test.js:67`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/productOffers.test.js#L67)
- Опыт участника · После окончания «2 + 1» все три банки остаются в корзине. Показываем, как изменилась сумма за них с 300 до 450 ₽.
- Приёмка · Кнопка «Убрать третью» оставляет две банки за 300 ₽. Обновляем вес, итог и баллы. Остальные позиции и их количество сохраняем.
- AC-41-02 · Добавить проверку CJM · [CART-05](../plans/2026-12-28-ll-cart.md#cart-05)

### LL38-41-03

**Лимит списания уменьшился** · §41.03 · Основной путь · P0 · M03

**Частично** · Максимум пересчитывается. Выбор «Все» однократный, режим и ручная сумма в корзине не сохраняются, уменьшение при отправке не объясняется.

- Код · [`public/shop.js:67`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/shop.js#L67), [`src/checkout.js:315`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L315), [`src/services/placeOrder.js:44`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/placeOrder.js#L44)
- Проверки · Смежный · [`test/shopProductOffers.test.js:143`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/shopProductOffers.test.js#L143), [`test/checkout.test.js:232`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L232)
- Опыт участника · После удаления товара лимит упал с 500 до 320 баллов. Показываем причину и новое списание. Когда товары вернут, «Списать максимум» снова выберет 500.
- Приёмка · Если покупатель ввёл 500 вручную, снижаем списание до 320 и сохраняем 320 при росте лимита. Сумму можно изменить на оформлении. Списываем при создании заказа.
- AC-41-03 · Добавить проверку CJM · [CART-04](../plans/2026-12-28-ll-cart.md#cart-04)

### LL38-41-05

**Покупатель открыл два устройства** · §41.05 · Основной путь · P0 · M03

**Расхождение** · Новое количество перезаписывает единственную строку. Несовпадение при отправке возвращает в корзину без обеих версий, их сравнения и полей формы.

- Код · [`src/routes/cart.js:25`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/cart.js#L25), [`src/services/placeOrder.js:27`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/placeOrder.js#L27), [`src/routes/checkout.js:81`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/checkout.js#L81)
- Проверки · Смежный · [`test/checkout.test.js:270`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L270), [`test/checkout.test.js:384`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L384)
- Опыт участника · Клиент оформляет 6 мешков на телефоне, а на компьютере уже выбрал 8. Рядом показываем вес и итог каждого варианта. Покупатель выбирает, сколько оставить.
- Приёмка · До выбора сохраняем обе версии. После выбора обновляем расчёт. Введённые имя, адрес, комментарий и другие поля остаются на месте.
- AC-41-05 · Добавить проверку CJM · [CART-05](../plans/2026-12-28-ll-cart.md#cart-05)

### LL38-41-06

**Последняя проверка** · §41.06 · Основной путь · P0 · M03

**Расхождение** · Условия доставки перепроверяются с возвратом формы. Изменение корзины сбрасывает форму, уменьшение списания может пройти без подтверждения. Сравнения итогов нет.

- Код · [`src/services/placeOrder.js:27`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/placeOrder.js#L27), [`src/services/placeOrder.js:44`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/placeOrder.js#L44), [`src/routes/checkout.js:75`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/checkout.js#L75)
- Проверки · Смежный · [`test/checkout.test.js:384`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L384), [`test/checkout.test.js:232`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L232)
- Опыт участника · Все поля и отмеченные товары на одной странице. Если сумма изменилась в любую сторону, показываем причину и оба итога. Покупатель подтверждает новую сумму. Данные формы сохраняем.
- Приёмка · Сверяем товары, цены, акции, баллы и маршрут. Изменившиеся условия показываем в форме. Если маршрут неизвестен, предлагаем согласование или самовывоз.
- AC-41-06 · Добавить проверку CJM · [CART-05](../plans/2026-12-28-ll-cart.md#cart-05)
