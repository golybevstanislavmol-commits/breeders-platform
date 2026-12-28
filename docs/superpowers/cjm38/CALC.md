# CALC · Акции и распределение скидок

[Начало](../README.md) · [План](../plans/2026-12-28-ll-calc.md) · [Все требования](requirements.csv) · [Как читать](README.md)

Правила акции и неизменный результат по строке. Сумму рассчитывает сервер.

Сценариев с этим основным модулем — 17. Код и тесты привязаны к `b550e71`. Учитывайте обе части приёмки и результат каждой связанной задачи.

### LL38-18-02

**Акции и персональные предложения** · §18.02 · Основной путь · P0 · M08

**Частично** · Есть персональные и уровневые акции по датам, скидки в корзине. В списке нет ссылки на фасовку, разделения групп и сокрытия на проверке.

- Код · [`src/points.js:147`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L147), [`src/views.js:528`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/views.js#L528), [`src/productOffers.js:35`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/productOffers.js#L35)
- Проверки · Смежный · [`test/productOffers.test.js:67`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/productOffers.test.js#L67), [`test/shopProductOffers.test.js:20`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/shopProductOffers.test.js#L20)
- Опыт участника · Видны подходящие акции, условия, сроки и персональные предложения. Из акции можно открыть нужную фасовку.
- Приёмка · У каждой группы свои цены и акции. В корзине показываем итог по действующим условиям. На проверке цены и скидки скрыты.
- AC-18-02 · Добавить проверку CJM · [CALC-01](../plans/2026-12-28-ll-calc.md#calc-01)

### LL38-34-01

**Акция на другую упаковку** · §34.01 · Основной путь · P0 · M02 / M15

**Частично** · Условия и срок включительно выводятся для открытой фасовки. На переключателях других фасовок есть цены, метки акции нет.

- Код · [`src/routes/shop.js:119`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/shop.js#L119), [`src/shopViews.js:274`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/shopViews.js#L274), [`src/shopViews.js:311`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/shopViews.js#L311)
- Проверки · Смежный · [`test/shopProductOffers.test.js:50`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/shopProductOffers.test.js#L50)
- Опыт участника · Клиент выбрал 10 кг, а скидка действует на 15 кг. На кнопке «15 кг» есть метка «Акция». Цена 10 кг остаётся прежней.
- Приёмка · При выборе 15 кг показываем условия и дату окончания включительно. При возврате на 10 кг блок скидки для 15 кг исчезает. Метка остаётся на 15 кг.
- AC-34-01 · Добавить проверку CJM · [CALC-01](../plans/2026-12-28-ll-calc.md#calc-01)

### LL38-34-02

**Покупка поштучно** · §34.02 · Основной путь · P0 · M02 / M15

**Частично** · Первое добавление из списка даёт одну единицу, шаг счётчика равен единице. Быстрого прибавления шести нет.

- Код · [`src/shopViews.js:20`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/shopViews.js#L20), [`src/shopViews.js:23`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/shopViews.js#L23), [`src/routes/cart.js:29`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/cart.js#L29)
- Проверки · Смежный · [`test/catalog.test.js:12`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/catalog.test.js#L12)
- Опыт участника · Цена банки 150 ₽. «В корзину» добавляет одну банку. Если нужна целая упаковка, рядом есть быстрое действие «Взять 6».
- Приёмка · В корзине считаем банки. Быстрое действие прибавляет шесть к текущему количеству. Клиент может уменьшить количество на одну банку.
- AC-34-02 · Добавить проверку CJM · [CALC-01](../plans/2026-12-28-ll-calc.md#calc-01)

### LL38-34-03

**Две банки в корзине** · §34.03 · Основной путь · P0 · M02 / M15

**Частично** · При двух банках указано, сколько не хватает. Скидка считается при трёх, но кнопки добавления подарка с будущим итогом нет.

- Код · [`public/shopOffers.js:16`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/shopOffers.js#L16), [`public/productOffers.js:77`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/productOffers.js#L77), [`src/checkout.js:215`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L215)
- Проверки · Смежный · [`test/shopProductOffers.test.js:7`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/shopProductOffers.test.js#L7), [`test/shopProductOffers.test.js:57`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/shopProductOffers.test.js#L57)
- Опыт участника · Две банки по 150 ₽ стоят 300 ₽. Появляется «Добавить третью бесплатно». Под кнопкой покупатель видит будущий итог «3 банки за 300 ₽».
- Приёмка · До нажатия в корзине остаются две банки. После добавления в заказе три банки, одна из них в подарок. Скидка 150 ₽.
- AC-34-03 · Добавить проверку CJM · [CALC-02](../plans/2026-12-28-ll-calc.md#calc-02)

### LL38-34-04

**Шесть банок за одно нажатие** · §34.04 · Основной путь · P0 · M02 / M15

**Частично** · Повторяемая акция даёт две бесплатные единицы из шести. Отдельного действия с ценой за шесть и расчёта прироста при смеси нет.

- Код · [`public/productOffers.js:66`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/productOffers.js#L66), [`public/productOffers.js:78`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/productOffers.js#L78), [`src/shopViews.js:20`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/shopViews.js#L20)
- Проверки · Смежный · [`test/productOffers.test.js:33`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/productOffers.test.js#L33)
- Опыт участника · Если акцию можно применить дважды, в пустой корзине видны кнопка «Взять 6 за 600 ₽» и пояснение «2 банки в подарок».
- Приёмка · Добавляем ровно шесть банок. Оплачиваются четыре. Если в корзине уже есть другие вкусы, показываем, на сколько реально вырастет итог.
- AC-34-04 · Добавить проверку CJM · [CALC-02](../plans/2026-12-28-ll-calc.md#calc-02)

### LL38-34-05

**Можно ли смешивать вкусы** · §34.05 · Основной путь · P0 · M02 / M15

**Есть** · Правило различает один артикул и смесь участников акции. Для двух банок по 150 ₽ и одной за 146 ₽ проверенный итог смеси 300 ₽, при раздельном учёте 446 ₽.

- Код · [`public/productOffers.js:14`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/productOffers.js#L14), [`public/productOffers.js:65`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/productOffers.js#L65), [`public/productOffers.js:77`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/productOffers.js#L77)
- Проверки · Прямой · [`test/productOffers.test.js:33`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/productOffers.test.js#L33)
- Опыт участника · У каждой акции своё правило. При условии «Один артикул» две банки с говядиной и одна с сердцем вместе не дают подарок.
- Приёмка · Если смешивание разрешено, учитываем только позиции из списка акции. Две по 150 ₽ плюс одна за 146 ₽ дают 446 ₽ до скидки. В подарок идёт банка за 146 ₽, к оплате 300 ₽.
- AC-34-05 · Зафиксировать поведение · [CALC-02](../plans/2026-12-28-ll-calc.md#calc-02)

### LL38-34-06

**Третья банка дороже** · §34.06 · Основной путь · P0 · M02 / M15

**Частично** · При добавлении банки за 150 ₽ к двум по 146 ₽ расчёт даёт 296 ₽. Подсказка показывает число недостающих единиц без доплаты 4 ₽ и будущего итога.

- Код · [`public/productOffers.js:69`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/productOffers.js#L69), [`public/shopOffers.js:20`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/shopOffers.js#L20)
- Проверки · Смежный · [`test/productOffers.test.js:33`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/productOffers.test.js#L33)
- Опыт участника · Две банки по 146 ₽ уже стоят 292 ₽. Если добавить третью за 150 ₽, к оплате будет 296 ₽. В подарок пойдёт одна из банок за 146 ₽.
- Приёмка · На кнопке — «Добавить за 4 ₽». Под кнопкой показываем новый итог и стоимость подарка. Бесплатное добавление обещаем только при неизменном итоге.
- AC-34-06 · Добавить проверку CJM · [CALC-03](../plans/2026-12-28-ll-calc.md#calc-03)

### LL38-34-07

**Пересчёт и несколько подарков** · §34.07 · Основной путь · P0 · M02 / M15

**Частично** · После удаления итог обновляется. Для смешанного набора скидка идёт по самым дешёвым единицам, отдельного правила группировки троек от дорогих к дешёвым нет.

- Код · [`public/shop.js:83`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/shop.js#L83), [`public/productOffers.js:65`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/productOffers.js#L65), [`public/shopOffers.js:16`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/shopOffers.js#L16)
- Проверки · Смежный · [`test/productOffers.test.js:33`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/productOffers.test.js#L33), [`test/shopProductOffers.test.js:114`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/shopProductOffers.test.js#L114)
- Опыт участника · После удаления банки сразу видны оставшиеся товары, скидка и итог. Для двух одинаковых банок по 150 ₽ после удаления третьей снова предлагаем подарок.
- Приёмка · В настройках акции выбираем правило. Три банки по 200 ₽ и три по 150 ₽ дают 750 ₽ с двумя самыми дешёвыми в подарок. Если собрать тройки от дорогих к дешёвым и подарить одну в каждой, итог 700 ₽.
- AC-34-07 · Добавить проверку CJM · [CALC-03](../plans/2026-12-28-ll-calc.md#calc-03)

### LL38-40-01

**Добавление подарка** · §40.01 · Основной путь · P0 · M03 / M15

**Частично** · Есть подсказка о недостающем количестве, правила смешивания и повторения. Нет добавления третьей с точной доплатой и отметки подарка в строке.

- Код · [`public/shopOffers.js:20`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/shopOffers.js#L20), [`public/productOffers.js:65`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/productOffers.js#L65), [`public/productOffers.js:114`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/productOffers.js#L114)
- Проверки · Смежный · [`test/productOffers.test.js:33`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/productOffers.test.js#L33), [`test/shopProductOffers.test.js:7`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/shopProductOffers.test.js#L7)
- Опыт участника · Две банки по 150 ₽ стоят 300 ₽. Кнопка «Добавить третью бесплатно» кладёт в корзину третью банку. В строке видно, что одна из трёх идёт в подарок.
- Приёмка · Добавляем товар по нажатию. Бесплатное добавление обещаем только при неизменном итоге. Правила смешивания вкусов и повторения акции задаются в настройках.
- AC-40-01 · Добавить проверку CJM · [CALC-02](../plans/2026-12-28-ll-calc.md#calc-02)

### LL38-40-02

**Галочку сняли с платной банки** · §40.02 · Основной путь · P0 · M03 / M15

**Частично** · Итог и скидки обновляются по отмеченным позициям. При потере подарка нет объяснения изменения и действия для возврата прежнего выбора.

- Код · [`public/shop.js:43`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/shop.js#L43), [`public/shop.js:54`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/shop.js#L54), [`public/shopOffers.js:20`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/shopOffers.js#L20)
- Проверки · Смежный · [`test/shopProductOffers.test.js:114`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/shopProductOffers.test.js#L114)
- Опыт участника · В корзине три разных вкуса по «2 + 1». После снятия галочки с одной из двух платных банок остаются две выбранные. Вторая теперь тоже оплачивается.
- Приёмка · Сразу обновляем расчёт. Показываем «Подарок пропал. Для акции нужны три банки» и действие «Вернуть». По нажатию восстанавливаем прежний выбор и пересчитываем выгоду.
- AC-40-02 · Добавить проверку CJM · [CALC-03](../plans/2026-12-28-ll-calc.md#calc-03)

### LL38-40-03

**Две акции в одном заказе** · §40.03 · Основной путь · P0 · M03 / M15

**Расхождение** · Расчёт выбирает одну акцию для всей корзины. Уровень и даты проверяются, сочетание разных акций и отдельная группа клиента не поддерживаются.

- Код · [`public/productOffers.js:118`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/productOffers.js#L118), [`src/productOffers.js:35`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/productOffers.js#L35), [`src/routes/admin/productOffers.js:25`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/admin/productOffers.js#L25)
- Проверки · Прямой · другое правило · [`test/productOffers.test.js:12`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/productOffers.test.js#L12), [`test/deskProductOffers.test.js:55`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deskProductOffers.test.js#L55)
- Опыт участника · Например, у KLATZ! скидка 10%, а у FINT третья банка в подарок. Если совместное применение разрешено, клиент видит обе скидки отдельно.
- Приёмка · Совместимость задаём для каждой акции. Учитываем группу и уровень клиента, сроки, артикулы и выбранное количество. Управление доступно главному менеджеру и администратору.
- AC-40-03 · Заменить старое ожидание · [CALC-04](../plans/2026-12-28-ll-calc.md#calc-04)

### LL38-40-04

**Решение при несовместимости** · §40.04 · Основной путь · P0 · M03 / M15

**Частично** · Применяется предложение с минимальным итогом. Покупатель не видит сравнения альтернатив и не может вручную предпочесть подарок.

- Код · [`public/productOffers.js:122`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/productOffers.js#L122), [`src/shopViews.js:283`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/shopViews.js#L283)
- Проверки · Смежный · [`test/productOffers.test.js:12`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/productOffers.test.js#L12)
- Опыт участника · По умолчанию применяем самую выгодную акцию. Между скидкой 450 ₽ и подарком стоимостью 300 ₽ сайт выберет скидку. Покупатель может выбрать подарок.
- Приёмка · Сравниваем оба итога. При смене выбора снимаем прежнюю акцию и сразу пересчитываем заказ. Одновременно действует только одно из этих предложений.
- AC-40-04 · Добавить проверку CJM · [CALC-04](../plans/2026-12-28-ll-calc.md#calc-04)

### LL38-49-04

**Третья банка увеличит итог** · §49.04 · Рабочий вариант · P0 · M02 / M15

**Частично** · Проверенный итог смешанной тройки равен 296 ₽ при скидке 146 ₽. Разница 4 ₽ до добавления на кнопке не рассчитывается.

- Код · [`public/productOffers.js:69`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/productOffers.js#L69), [`public/shopOffers.js:20`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/shopOffers.js#L20)
- Проверки · Смежный · [`test/productOffers.test.js:33`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/productOffers.test.js#L33)
- Опыт участника · Две банки по 146 ₽ стоят 292 ₽. Для третьей за 150 ₽ показываем «Добавить за 4 ₽». Итог за три банки — 296 ₽.
- Приёмка · Скидка равна цене самой дешёвой банки — 146 ₽. Сумму на кнопке считаем по разнице итогов до и после добавления. При нулевой разнице пишем «Бесплатно».
- AC-49-04 · Добавить проверку CJM · [CALC-03](../plans/2026-12-28-ll-calc.md#calc-03)

### LL38-49-05

**Подарок закончился** · §49.05 · Рабочий вариант · P0 · M02 / M15

**Частично** · Остаток подарка проверяется повторно, пропажа меняет расчёт и прерывает отправку. Покупатель получает общий возврат в корзину без выбора другого подарка.

- Код · [`src/productOffers.js:38`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/productOffers.js#L38), [`src/productOffers.js:48`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/productOffers.js#L48), [`src/services/placeOrder.js:27`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/placeOrder.js#L27)
- Проверки · Смежный · [`test/shopProductOffers.test.js:87`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/shopProductOffers.test.js#L87), [`test/orderDispatch.test.js:914`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderDispatch.test.js#L914)
- Опыт участника · Рядом с товаром видно, что подарок недоступен. Покупатель может выбрать другой разрешённый подарок или продолжить без него.
- Приёмка · Повторно проверяем условия акции. Показываем обновлённый итог и ждём выбора. Согласие на платную замену заранее не ставим.
- AC-49-05 · Добавить проверку CJM · [CALC-03](../plans/2026-12-28-ll-calc.md#calc-03)

### LL38-54-01

**Было несколько скидок** · §54.01 · Рабочий вариант · P0 · M05 / M09

**Частично** · Есть расчёт выгоды и списания, но нет неизменного распределения всех скидок и баллов на возвращаемые единицы.

- Код · [`src/productOffers.js:33`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/productOffers.js#L33), [`src/points.js:6`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L6)
- Проверки · Смежный · [`test/productOffers.test.js:33`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/productOffers.test.js#L33)
- Опыт участника · В расчёте видны стоимость возвращаемой позиции после скидок и её доля списанных баллов. Текущая цена товара не влияет на возврат.
- Приёмка · Сохраняем распределение сумм при покупке. Общую скидку и баллы распределяем пропорционально стоимости строк, остатки округления относим к наибольшим дробным долям.
- AC-54-01 · Добавить проверку CJM · [CALC-05](../plans/2026-12-28-ll-calc.md#calc-05)

### LL38-54-02

**Вернули подарок** · §54.02 · Рабочий вариант · P0 · M05 / M09

**Частично** · Есть количество подарков. Условия удержания подарка при возврате не проверяются.

- Код · [`src/checkout.js:463`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L463), [`src/productOffers.js:33`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/productOffers.js#L33)
- Проверки · Смежный · [`test/productOffers.test.js:33`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/productOffers.test.js#L33)
- Опыт участника · За бесплатную банку денежного возврата нет. По платной части менеджер показывает согласованный расчёт.
- Приёмка · Учитываем фактическое распределение скидки в заказе. Если подарок остался у клиента, а основание исчезло, менеджер согласует решение до одобрения. Доплат автоматически нет.
- AC-54-02 · Добавить проверку CJM · [CALC-05](../plans/2026-12-28-ll-calc.md#calc-05)

### LL38-61-02

**Проверка акции** · §61.02 · Рабочий вариант · P0 · M12 / M15

**Частично** · Учитываются период, уровень, фасовка и смешанные наборы, выбирается одна акция. Нет проверки возврата по её исходным условиям и отдельных групп владельцев и заводчиков.

- Код · [`src/productOffers.js:22`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/productOffers.js#L22), [`public/productOffers.js:126`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/productOffers.js#L126), [`src/routes/admin/productOffers.js:225`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/admin/productOffers.js#L225)
- Проверки · Смежный · [`test/productOffers.test.js:12`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/productOffers.test.js#L12), [`test/productOffers.test.js:33`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/productOffers.test.js#L33), [`test/productOffers.test.js:67`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/productOffers.test.js#L67)
- Опыт участника · Покупатель видит действующие даты и выгоду только для своего уровня и выбранной фасовки. Спорный итог можно обсудить с менеджером.
- Приёмка · Главный менеджер или администратор проверяет сочетания, группы, границы дат, смешанные вкусы и возврат. В модели без явного разрешения акции несовместимы.
- AC-61-02 · Добавить проверку CJM · [CALC-04](../plans/2026-12-28-ll-calc.md#calc-04)
