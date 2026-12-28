# LEVEL · Правила баллов и порогов

[Начало](../README.md) · [План](../plans/2026-12-28-ll-level.md) · [Все требования](requirements.csv) · [Как читать](README.md)

Версии условий, уровни и доступный лимит. Расчёт не создаёт начислений за покупки.

Сценариев с этим основным модулем — 27. Код и тесты привязаны к `b550e71`. Учитывайте обе части приёмки и результат каждой связанной задачи.

### LL38-18-05

**Уровень владельца** · §18.05 · Основной путь · P0 · M08

**Расхождение** · Прогресс отображается, но расчёт ставки исключает текущую покупку. Своя шкала владельца и настраиваемый период отсутствуют.

- Код · [`src/points.js:50`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L50), [`src/points.js:112`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L112), [`src/views.js:520`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/views.js#L520)
- Проверки · Смежный · [`test/orderLifecycle.test.js:170`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderLifecycle.test.js#L170)
- Опыт участника · Своя шкала по покупкам. Повышение действует уже в заказе, который позволил его получить. Показываем, что учитывается и сколько осталось до следующего уровня.
- Приёмка · Показатель и период задаёт администратор. Примеры — сумма покупок или число заказов за 12 месяцев либо за всё время. Параметры модели — в разделе 56.
- AC-18-05 · Добавить проверку CJM · [LEVEL-02](../plans/2026-12-28-ll-level.md#level-02)

### LL38-19-01

**Вступление в клуб** · §19.01 · Основной путь · P0 · M09

**Расхождение** · 500 баллов выдаются при регистрации с действующим кодом. Бонуса за одобренную самостоятельную заявку владельца нет.

- Код · [`src/routes/auth.js:76`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/auth.js#L76), [`src/points.js:17`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L17)
- Проверки · Смежный · [`test/authSecurity.test.js:156`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/authSecurity.test.js#L156), [`test/club.test.js:73`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/club.test.js#L73)
- Опыт участника · Владелец получает приветственные баллы для первой покупки. Они доступны и по приглашению заводчика, и после одобрения самостоятельной заявки.
- Приёмка · Выдаём один раз на владельца. Ещё один питомец не создаёт второй бонус. 500 баллов взяты для примеров. Один балл равен одному рублю.
- AC-19-01 · Добавить проверку CJM · [LEVEL-01](../plans/2026-12-28-ll-level.md#level-01)

### LL38-19-02

**На сколько хватит приветственных баллов** · §19.02 · Основной путь · P0 · M09

**Частично** · Лимит уровня применяется к балансу. Весь баланс бессрочен, отдельного срока и даты истечения приветственной части нет.

- Код · [`src/points.js:24`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L24), [`src/points.js:144`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L144), [`src/views.js:545`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/views.js#L545)
- Проверки · Смежный · [`test/checkout.test.js:232`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L232)
- Опыт участника · Списать можно в пределах лимита уровня. Остаток доступен для следующих покупок. При ограниченном сроке показываем, когда истекают баллы.
- Приёмка · Сумму и срок задаёт администратор. Сгорание можно отключить. Баллы за покупки не сгорают даже при снижении уровня.
- AC-19-02 · Добавить проверку CJM · [LEVEL-01](../plans/2026-12-28-ll-level.md#level-01)

### LL38-19-03

**Первый заказ на 2 060 ₽** · §19.03 · Основной путь · P0 · M09

**Расхождение** · При списании 206 из 2 060 ₽ формула первой покупки по 5% даёт 92 балла вместо 55. Начальный лимит по умолчанию 50%.

- Код · [`src/points.js:22`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L22), [`src/db/loyalty.sql:17`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/db/loyalty.sql#L17), [`src/checkout.js:317`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L317)
- Проверки · Смежный · [`test/orderLifecycle.test.js:7`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderLifecycle.test.js#L7), [`test/orderLifecycle.test.js:143`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderLifecycle.test.js#L143)
- Опыт участника · Из 500 баллов тратим 206 при лимите 10%. К оплате 1 854 ₽. На балансе остаются 294 приветственных балла.
- Приёмка · При 3% за эту покупку начислим 55 баллов. Итоговый баланс — 349. Для первого заказа нет отдельной надбавки. Если покупка повысила уровень, действует его ставка.
- AC-19-03 · Добавить проверку CJM · [LEVEL-03](../plans/2026-12-28-ll-level.md#level-03)

### LL38-19-04

**Покупка со скидкой** · §19.04 · Основной путь · P0 · M09

**Частично** · Скидка уменьшает базу списания и прогноз. При 10% и 3% формула даёт 164 и 44, но у первой покупки минимум 5%, рабочего начисления нет.

- Код · [`src/services/placeOrder.js:26`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/placeOrder.js#L26), [`src/services/placeOrder.js:44`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/placeOrder.js#L44), [`src/checkout.js:317`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L317)
- Проверки · Смежный · [`test/shopProductOffers.test.js:20`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/shopProductOffers.test.js#L20), [`test/orderLifecycle.test.js:7`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderLifecycle.test.js#L7)
- Опыт участника · Мешок за 2 060 ₽ со скидкой 20% стоит 1 648 ₽. При лимите 10% можно списать 164 балла. За товары остаётся оплатить 1 484 ₽.
- Приёмка · Баллы на акционные товары можно и списывать, и начислять. При ставке 3% начислим 44 балла. Специальные акции настраиваем для каждого уровня отдельно.
- AC-19-04 · Добавить проверку CJM · [LEVEL-03](../plans/2026-12-28-ll-level.md#level-03)

### LL38-20-01

**Настройки администратора** · §20.01 · Основной путь · P0 · M09

**Частично** · Администратор меняет уровни, пороги и ставки. Нет отдельной шкалы владельца и настройки расчётного периода.

- Код · [`src/routes/admin/loyalty.js:20`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/admin/loyalty.js#L20), [`src/points.js:100`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L100), [`src/views.js:520`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/views.js#L520)
- Проверки · Смежный · [`test/orderLifecycle.test.js:170`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderLifecycle.test.js#L170)
- Опыт участника · У владельца собственная шкала по покупкам. Он видит текущий уровень и оставшуюся до повышения сумму или число заказов.
- Приёмка · Настраиваем число уровней, пороги, показатель, период, процент начисления, лимит списания и акции. Для заводчиков действуют отдельные правила.
- AC-20-01 · Добавить проверку CJM · [LEVEL-02](../plans/2026-12-28-ll-level.md#level-02)

### LL38-20-02

**Пример шкалы для сравнения** · §20.02 · Основной путь · P0 · M09

**Частично** · Ставки 3/4/5% есть. Начальные лимиты 50/70/100%, пороги 30 и 100 тыс. ₽. Числа меняются вручную, калькулятора сравнения нет.

- Код · [`src/db/loyalty.sql:17`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/db/loyalty.sql#L17), [`src/routes/admin/loyalty.js:21`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/admin/loyalty.js#L21)
- Проверки · Смежный · [`test/orderLifecycle.test.js:170`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderLifecycle.test.js#L170)
- Опыт участника · «Старт» — начисление 3%, списание до 10%. «Серебро» — 4% и 15%. «Золото» — 5% и 20%.
- Приёмка · По сумме примерные пороги составляют 10 000 ₽ и 20 000 ₽. По числу заказов — 5 и 10. Вариант по количеству доступен для сравнения в калькуляторе.
- AC-20-02 · Добавить проверку CJM · [LEVEL-02](../plans/2026-12-28-ll-level.md#level-02)

### LL38-20-03

**Одинаковые расходы, разная частота** · §20.03 · Основной путь · P0 · M09

**Расхождение** · Число заказов берётся за всё время, сумма за 12 месяцев. По исходным порогам обе семьи с 24 720 ₽ остаются на «Старте».

- Код · [`src/points.js:114`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L114), [`src/points.js:123`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L123), [`src/db/loyalty.sql:18`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/db/loyalty.sql#L18)
- Проверки · Смежный · [`test/orderLifecycle.test.js:170`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderLifecycle.test.js#L170)
- Опыт участника · Семья покупает по мешку за 2 060 ₽ каждый месяц. Другая берёт по три мешка раз в квартал. Обе потратили по 24 720 ₽ за год.
- Приёмка · По сумме обе получат «Золото». По числу заказов у первой «Золото», у второй «Старт». Учитываем подтверждённые заказы за выбранный период с учётом возвратов.
- AC-20-03 · Добавить проверку CJM · [LEVEL-02](../plans/2026-12-28-ll-level.md#level-02)

### LL38-20-04

**Повышение прямо в первой покупке** · §20.04 · Основной путь · P0 · M09

**Расхождение** · Уровень определяется без текущего заказа, первая ставка минимум 5%. Для 10 000 ₽ формула даёт 500 баллов вместо 400.

- Код · [`src/points.js:50`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L50), [`src/points.js:22`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L22), [`src/services/storefront.js:46`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/storefront.js#L46)
- Проверки · Смежный · [`test/orderLifecycle.test.js:143`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderLifecycle.test.js#L143)
- Опыт участника · За пять мешков нужно заплатить 10 300 ₽. Списываем 300 из 500 баллов. При пороге 10 000 ₽ сразу получаем «Серебро» и 400 баллов за этот заказ.
- Приёмка · В корзине показываем расчёт заранее. После подтверждения в 1С баланс составит 600 баллов. Повышенную ставку применяем к этой покупке, включая первую.
- AC-20-04 · Добавить проверку CJM · [LEVEL-03](../plans/2026-12-28-ll-level.md#level-03)

### LL38-20-05

**Новый лимит может помешать повышению** · §20.05 · Основной путь · P0 · M09

**Расхождение** · Лимит считается по прежнему уровню и балансу. Списание не ограничивается сохранением порога, в оборот входит сумма до вычета баллов.

- Код · [`src/services/placeOrder.js:44`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/placeOrder.js#L44), [`src/points.js:115`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L115), [`src/points.js:144`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L144)
- Проверки · Смежный · [`test/orderLifecycle.test.js:7`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderLifecycle.test.js#L7)
- Опыт участника · Уже зачтено 9 000 ₽. В корзине 1 150 ₽. На «Серебре» лимит 15% позволил бы списать 172 балла, но в оборот вошли бы только 978 ₽.
- Приёмка · Ограничиваем списание 150 баллами. Остаётся 1 000 ₽ за товары. Порог выполнен, начисляем 40 баллов по ставке 4%. Объясняем ограничение рядом с выбором списания.
- AC-20-05 · Добавить проверку CJM · [LEVEL-03](../plans/2026-12-28-ll-level.md#level-03)

### LL38-20-06

**Возврат после повышения** · §20.06 · Основной путь · P0 · M09

**Расхождение** · Частичный возврат не распределяет баллы по оставшимся товарам. Оборот не уменьшен на возврат, ставка исходного заказа не применяется для коррекции.

- Код · [`src/points.js:115`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L115), [`src/payments/model.js:118`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/payments/model.js#L118)
- Проверки · Смежный · [`test/payment-model.test.js:147`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/payment-model.test.js#L147)
- Опыт участника · Было 7 000 ₽ в зачёте. Два мешка по 2 060 ₽ со списанием 500 баллов добавили 3 620 ₽. Начислено 144 балла по ставке 4%. Один мешок вернули.
- Приёмка · Восстанавливаем 250 списанных баллов. Оборот снижается до 8 810 ₽, уровень возвращается на «Старт». За оставшиеся 1 810 ₽ сохраняем ставку 4%. Остаётся 72 балла начисления.
- AC-20-06 · Добавить проверку CJM · [LEVEL-05](../plans/2026-12-28-ll-level.md#level-05)

### LL38-20-07

**Старые покупки вышли из периода** · §20.07 · Основной путь · P0 · M09

**Расхождение** · Оборот проверяется на текущую дату за 12 месяцев. Автоматический уровень меняется без льготных 30 дней и выбора бессрочного учёта.

- Код · [`src/points.js:84`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L84), [`src/points.js:116`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L116), [`src/points.js:135`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L135)
- Проверки · Смежный · [`test/orderLifecycle.test.js:170`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderLifecycle.test.js#L170)
- Опыт участника · В расчёте за 12 месяцев осталось 8 500 ₽ при пороге 10 000 ₽. В кабинете показываем 30 дней на сохранение уровня и недостающие 1 500 ₽.
- Приёмка · На это время сохраняем привилегии. Если порог снова выполнен, уровень остаётся. Иначе пересчитываем его через 30 дней. При бессрочном учёте давность покупок не влияет на уровень.
- AC-20-07 · Добавить проверку CJM · [LEVEL-05](../plans/2026-12-28-ll-level.md#level-05)

### LL38-21-01

**Вступление или возврат в клуб** · §21.01 · Основной путь · P0 · M10

**Расхождение** · Архив виден отдельно. При расчёте уровня и признака первой покупки учитываются только заказы сайта со статусом delivered.

- Код · [`src/points.js:114`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L114), [`src/phones.js:46`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/phones.js#L46), [`src/services/storefront.js:47`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/storefront.js#L47)
- Проверки · Смежный · [`test/phones.test.js:7`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/phones.test.js#L7), [`test/orderLifecycle.test.js:170`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderLifecycle.test.js#L170)
- Опыт участника · Новый заводчик после одобрения начинает с доступного ему уровня. Прежний клиент видит уровень с учётом уже подтверждённых покупок.
- Приёмка · Заказы из архива за выбранный период входят в оборот и количество заказов. Проверяем связь с покупателем, оплату и отгрузку. Дубли исключаем. За архивные покупки баллы задним числом не начисляем.
- AC-21-01 · Добавить проверку CJM · [LEVEL-04](../plans/2026-12-28-ll-level.md#level-04)

### LL38-21-02

**Какие условия можно задать** · §21.02 · Основной путь · P0 · M10

**Частично** · Видны прогресс и незаполненные поля. Критериев четыре, без разных групп приглашённых, проверки документов, помётов и отзывов.

- Код · [`src/points.js:89`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L89), [`src/points.js:100`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L100), [`src/views.js:521`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/views.js#L521)
- Проверки · Смежный · [`test/orderLifecycle.test.js:170`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderLifecycle.test.js#L170)
- Опыт участника · Заводчик видит требования для следующего уровня, свой результат и что осталось выполнить. В профиле можно указать данные питомника.
- Приёмка · Для каждого уровня выбираем поля и подтверждения. Отдельные показатели — оборот, число заказов, активные коллеги, активные семьи, подтверждённые помёты и одобренные отзывы.
- AC-21-02 · Добавить проверку CJM · [LEVEL-04](../plans/2026-12-28-ll-level.md#level-04)

### LL38-21-03

**Обязательные условия и выбор** · §21.03 · Основной путь · P0 · M10

**Расхождение** · Для всех заданных порогов требуется одновременное выполнение. Групп альтернатив и проверки документов питомника нет.

- Код · [`src/points.js:123`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L123), [`src/db/loyalty.sql:19`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/db/loyalty.sql#L19)
- Проверки · Нет · —
- Опыт участника · Пример для «Золота» — подтвердить документы и породы, сделать три заказа. Дополнительно нужно набрать 100 000 ₽ оборота, привлечь двух коллег или четыре семьи с покупками.
- Приёмка · Все обязательные условия действуют одновременно. В каждой заданной группе альтернатив достаточно одного выполненного условия. Для примера взяли условные пороги.
- AC-21-03 · Добавить проверку CJM · [LEVEL-04](../plans/2026-12-28-ll-level.md#level-04)

### LL38-21-04

**Несколько питомников** · §21.04 · Основной путь · P0 · M10

**Частично** · Уровень общий, учитываются поля пользователя. Нет проверки полного набора сведений одного питомника или привязки к нему заявки на наборы.

- Код · [`src/points.js:95`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L95), [`src/routes/club.js:23`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/club.js#L23), [`src/site.js:136`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/site.js#L136)
- Проверки · Смежный · [`test/club.test.js:139`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/club.test.js#L139)
- Опыт участника · У заводчика один уровень, баланс и история покупок. Достаточно, чтобы хотя бы один питомник полностью отвечал требованиям уровня.
- Приёмка · Породы одного питомника и документы другого складывать нельзя. Для набора проверяем именно питомник, в котором родился помёт. Публичный сайт для этого не требуется.
- AC-21-04 · Добавить проверку CJM · [LEVEL-04](../plans/2026-12-28-ll-level.md#level-04)

### LL38-21-05

**Покупка повышает уровень** · §21.05 · Основной путь · P0 · M10

**Расхождение** · Первая ставка не ниже 5% и не отключается. Текущий заказ исключён при выборе уровня, лимит не защищает порог, рабочей сверки для начисления нет.

- Код · [`src/points.js:22`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L22), [`src/points.js:50`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L50), [`src/services/placeOrder.js:44`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/placeOrder.js#L44)
- Проверки · Смежный · [`test/orderLifecycle.test.js:143`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderLifecycle.test.js#L143)
- Опыт участника · Новый процент действует уже в этом заказе. Сайт показывает, сколько можно списать, чтобы оплаченная деньгами сумма после скидок достигла порога.
- Приёмка · Начисляем после полной оплаты и отгрузки в 1С. Администратор задаёт минимум для первой покупки или отключает его. Если ставка уровня выше, применяем её. Прежняя покупка исключает повторный стартовый бонус.
- AC-21-05 · Добавить проверку CJM · [LEVEL-05](../plans/2026-12-28-ll-level.md#level-05)

### LL38-21-06

**Что даёт уровень** · §21.06 · Основной путь · P0 · M10

**Частично** · Уровень задаёт ставку, лимит и акции. За отзывы предусмотрены 150 и 200 без проверки покупки. Правила приглашений и наборов по уровням отсутствуют.

- Код · [`src/views.js:516`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/views.js#L516), [`src/points.js:147`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L147), [`src/routes/admin/moderation.js:37`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/admin/moderation.js#L37)
- Проверки · Смежный · [`test/club.test.js:73`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/club.test.js#L73), [`test/productOffers.test.js:67`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/productOffers.test.js#L67)
- Опыт участника · Видны ставка за собственные покупки, лимит списания, специальные акции, бонусы за приглашения и условия выдачи наборов.
- Приёмка · За одобренный отзыв сохраняем 150 баллов за текст или фото и 200 за видео. Требование о покупке товара из программы владельцев автоматически не переносим.
- AC-21-06 · Добавить проверку CJM · [LEVEL-05](../plans/2026-12-28-ll-level.md#level-05)

### LL38-21-07

**Покупки вышли из периода** · §21.07 · Основной путь · P0 · M10

**Частично** · Отмена возвращает списание. Нет периода сохранения уровня, пропорционального возврата и пересчёта начислений по первоначальной ставке.

- Код · [`src/points.js:116`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L116), [`src/orderFlow.js:104`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/orderFlow.js#L104), [`src/payments/model.js:118`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/payments/model.js#L118)
- Проверки · Смежный · [`test/orderLifecycle.test.js:84`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderLifecycle.test.js#L84), [`test/payment-model.test.js:147`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/payment-model.test.js#L147)
- Опыт участника · Когда давние покупки перестают учитываться, на сохранение уровня есть 30 дней. Показываем дату и недостающий оборот или число заказов.
- Приёмка · При отмене восстанавливаем списанные баллы. При возврате после сверки восстанавливаем их долю и корректируем начисления за оставшиеся товары по ставке исходной покупки.
- AC-21-07 · Добавить проверку CJM · [LEVEL-05](../plans/2026-12-28-ll-level.md#level-05)

### LL38-40-06

**Защита повышения уровня** · §40.06 · Основной путь · P0 · M03 / M15

**Расхождение** · Оборот суммирует полную стоимость доставленных товаров без вычета баллов. Ставка исключает текущий заказ, защиты повышения при списании нет.

- Код · [`src/points.js:50`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L50), [`src/points.js:115`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L115), [`src/points.js:144`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L144)
- Проверки · Смежный · [`test/orderLifecycle.test.js:170`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderLifecycle.test.js#L170)
- Опыт участника · До нового уровня осталось оплатить 1 000 ₽. Товары стоят 1 150 ₽. Если новый лимит 15%, для сохранения повышения можно списать до 150 баллов.
- Приёмка · При расчёте по сумме учитываем денежную часть товаров после скидок и списания. Новый уровень применяется уже к покупке, на которой выполнены условия.
- AC-40-06 · Добавить проверку CJM · [LEVEL-03](../plans/2026-12-28-ll-level.md#level-03)

### LL38-56-01

**Вступление** · §56.01 · Рабочий вариант · P0 · M09

**Расхождение** · 500 выдаются по коду при регистрации. Баланс складывается без дат истечения и очерёдности, интерфейс обещает бессрочность всех баллов.

- Код · [`src/routes/auth.js:76`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/auth.js#L76), [`src/views.js:545`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/views.js#L545), [`src/points.js:26`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L26)
- Проверки · Смежный · [`test/club.test.js:73`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/club.test.js#L73), [`test/checkout.test.js:232`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L232)
- Опыт участника · 500 приветственных баллов доступны один раз после вступления. Один балл равен рублю. Остаток можно использовать в следующих заказах.
- Приёмка · В модели даём 90 дней. Показываем дату до списания. В первую очередь используем баллы с ближайшим сроком. Обычные баллы за покупки бессрочны.
- AC-56-01 · Добавить проверку CJM · [LEVEL-01](../plans/2026-12-28-ll-level.md#level-01)

### LL38-56-02

**Как определить уровень** · §56.02 · Рабочий вариант · P0 · M09

**Расхождение** · Есть прогресс за 12 месяцев. Суммируются товары доставленных заказов по дате создания без вычета баллов и возвратов.

- Код · [`src/points.js:114`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L114), [`src/points.js:116`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L116), [`src/views.js:521`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/views.js#L521)
- Проверки · Смежный · [`test/orderLifecycle.test.js:170`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderLifecycle.test.js#L170)
- Опыт участника · Участник видит оборот за последние 12 месяцев и сколько нужно до следующего уровня. Покупки через менеджера учитываются наравне с сайтом.
- Приёмка · Выбираем сумму товаров после скидок и списания баллов. Доставку, возвраты и переплату исключаем. Альтернативы по числу заказов и за всё время остаются в калькуляторе.
- AC-56-02 · Добавить проверку CJM · [LEVEL-02](../plans/2026-12-28-ll-level.md#level-02)

### LL38-56-03

**Три уровня** · §56.03 · Рабочий вариант · P0 · M09

**Расхождение** · Начальные лимиты 50/70/100%, первая ставка не ниже 5%. Порог считается без текущей покупки, ограничения списания ради повышения нет.

- Код · [`src/db/loyalty.sql:17`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/db/loyalty.sql#L17), [`src/points.js:22`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L22), [`src/points.js:50`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L50)
- Проверки · Смежный · [`test/orderLifecycle.test.js:143`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderLifecycle.test.js#L143), [`test/orderLifecycle.test.js:170`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderLifecycle.test.js#L170)
- Опыт участника · Старт — начисляем 3%, списываем до 10%. От 10 000 ₽ — 4% и 15%. От 20 000 ₽ — 5% и 20%. Доступны акции своего уровня.
- Приёмка · Применяем достигнутый уровень к этому же заказу. У первой покупки нет надбавки. Лимит списания ограничиваем суммой, которая сохраняет достигнутый порог.
- AC-56-03 · Добавить проверку CJM · [LEVEL-02](../plans/2026-12-28-ll-level.md#level-02)

### LL38-56-05

**Условия изменились** · §56.05 · Рабочий вариант · P0 · M09

**Расхождение** · При пересчёте нет отсрочки на 30 дней или коррекции по возврату. Суммы за отзывы совпадают, покупка не проверяется.

- Код · [`src/points.js:135`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L135), [`src/payments/model.js:118`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/payments/model.js#L118), [`src/routes/admin/moderation.js:37`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/admin/moderation.js#L37)
- Проверки · Смежный · [`test/payment-model.test.js:147`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/payment-model.test.js#L147), [`test/club.test.js:73`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/club.test.js#L73)
- Опыт участника · После выхода старых покупок из периода участник видит 30 дней на сохранение уровня. После возврата сразу видны новое положение и причина.
- Приёмка · При возврате пересчитываем уровень. Ставку на оставшуюся часть заказа сохраняем. За одобренный отзыв о купленном товаре в модели даём 150 баллов за текст или фото, 200 за видео.
- AC-56-05 · Добавить проверку CJM · [LEVEL-05](../plans/2026-12-28-ll-level.md#level-05)

### LL38-57-01

**Первая покупка и архив** · §57.01 · Рабочий вариант · P0 · M10

**Расхождение** · Ставка 3% и первый минимум 5% заложены в формулу. Лимит по умолчанию 50%. Архив не участвует ни в уровне, ни в признаке первой покупки.

- Код · [`src/db/loyalty.sql:17`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/db/loyalty.sql#L17), [`src/points.js:22`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L22), [`src/points.js:114`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L114)
- Проверки · Смежный · [`test/orderLifecycle.test.js:143`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderLifecycle.test.js#L143), [`test/phones.test.js:7`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/phones.test.js#L7)
- Опыт участника · Начальный уровень даёт 3% за покупки и списание до 10%. Для первой покупки в модели действует минимум 5%.
- Приёмка · Берём 12 месяцев. Полностью оплаченные и отгруженные покупки из архива учитываем в уровне. За них не начисляем баллы задним числом. Давний клиент не получает надбавку повторно.
- AC-57-01 · Добавить проверку CJM · [LEVEL-04](../plans/2026-12-28-ll-level.md#level-04)

### LL38-57-02

**Серебро и золото** · §57.02 · Рабочий вариант · P0 · M10

**Расхождение** · Выбирается высший подходящий уровень либо закреплённый вручную. Серебро от 30 тыс. ₽, лимиты 70/100%. У золота нет альтернатив и проверки документов.

- Код · [`src/db/loyalty.sql:18`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/db/loyalty.sql#L18), [`src/points.js:123`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L123), [`src/points.js:135`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L135)
- Проверки · Смежный · [`test/orderLifecycle.test.js:170`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderLifecycle.test.js#L170)
- Опыт участника · Серебро от 50 000 ₽ даёт 4% и списание до 15%. Золото даёт 5% и списание до 20%. В профиле виден каждый выполненный пункт.
- Приёмка · Для золота нужны порода и документ одного питомника, три заказа и одно из условий — оборот 100 000 ₽, два активных коллеги или четыре семьи. Берём высший доступный уровень.
- AC-57-02 · Добавить проверку CJM · [LEVEL-04](../plans/2026-12-28-ll-level.md#level-04)

### LL38-61-01

**Изменились условия программы** · §61.01 · Рабочий вариант · P0 · M12 / M15

**Расхождение** · Применённая товарная акция сохраняется в заказе. Уровни меняются на месте, ставка определяется при доставке. Нет версий программы с датой начала и исходного расчёта возврата.

- Код · [`src/routes/admin/loyalty.js:46`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/admin/loyalty.js#L46), [`src/points.js:50`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L50), [`src/services/placeOrder.js:37`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/services/placeOrder.js#L37)
- Проверки · Смежный · [`test/deskProductOffers.test.js:64`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deskProductOffers.test.js#L64), [`test/orderLifecycle.test.js:143`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/orderLifecycle.test.js#L143)
- Опыт участника · До оформления видны новые условия и перерасчёт. Сохранённая покупка и уже начисленные баллы остаются в истории.
- Приёмка · Администратор задаёт дату начала версии. Правила покупки сохраняем с заказом, для приглашений фиксируем условия на дату зачёта покупки. Возврат использует исходный расчёт.
- AC-61-01 · Добавить проверку CJM · [LEVEL-05](../plans/2026-12-28-ll-level.md#level-05)
