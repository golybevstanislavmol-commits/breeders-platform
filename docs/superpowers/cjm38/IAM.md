# IAM · Вход, членство и приглашения

**Реализация на стенде** · [Протокол IAM, 36 сценариев](../iam.md) · [Прогресс](progress.csv). Ниже сохранён исходный аудит.

[Начало](../README.md) · [План](../plans/2026-12-28-ll-iam.md) · [Все требования](requirements.csv) · [Как читать](README.md)

Членство, основания, приглашение и текущая роль. Идентификатор покупателя отделён от номера получателя.

Сценариев с этим основным модулем — 36. Код и тесты привязаны к `b550e71`. Учитывайте обе части приёмки и результат каждой связанной задачи.

### LL38-01-01

**Главная страница** · §01.01 · Основной путь · P0 · M01

**Частично** · Главная адресована заводчикам. Есть регистрация и вход, отдельных путей для семьи и прежнего покупателя нет.

- Код · [`src/views.js:171`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/views.js#L171), [`src/views.js:264`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/views.js#L264)
- Проверки · Смежный · [`test/club.test.js:28`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/club.test.js#L28)
- Опыт участника · «ЛигаЛап — клуб для заводчиков и тех, кто взял у них щенка или котёнка». Коротко о закупках для питомника, программах для помётов и привычном корме для малыша.
- Приёмка · Главная кнопка «Подать заявку заводчика». Рядом «Войти» и отдельная ссылка «Я взял щенка или котёнка». Для прежнего клиента доступно «Я уже покупал у вас».
- AC-01-01 · Добавить проверку CJM · [IAM-01](../plans/2026-12-28-ll-iam.md#iam-01)

### LL38-01-02

**Человек хочет узнать условия до заявки** · §01.02 · Основной путь · P0 · M01

**Частично** · Правила открыты, каталог требует входа. Описаны преимущества для заводчиков, условия проверки и обращение до подачи заявки отсутствуют.

- Код · [`src/views.js:255`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/views.js#L255), [`src/routes/public.js:9`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/public.js#L9), [`src/routes/shop.js:38`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/shop.js#L38)
- Проверки · Смежный · [`test/club.test.js:28`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/club.test.js#L28), [`test/checkout.test.js:151`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L151)
- Опыт участника · До подачи заявки объясняем, кто может вступить, что даёт клуб и как проходит проверка. Каталог, товары, цены и акции на этом этапе закрыты.
- Приёмка · Если человек пока не готов вступить, оставляем правила и способ задать вопрос. Если он не относится ни к одной группе, честно объясняем условия до запроса телефона.
- AC-01-02 · Добавить проверку CJM · [IAM-01](../plans/2026-12-28-ll-iam.md#iam-01)

### LL38-01-03

**Человек перешёл по ссылке на товар или акцию** · §01.03 · Основной путь · P0 · M01

**Частично** · Гость попадает на вход. Сохраняется номер служебного заказа, ссылка на товар или акцию теряется. Режима просмотра без цен нет.

- Код · [`src/http/access.js:46`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/http/access.js#L46), [`src/routes/shop.js:103`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/shop.js#L103), [`src/routes/auth.js:115`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/auth.js#L115)
- Проверки · Смежный · [`test/club.test.js:28`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/club.test.js#L28)
- Опыт участника · До входа показываем информацию о клубе и предлагаем войти. Запоминаем ссылку. Во время проверки заявки карточку товара можно открыть без цены и добавить товар в корзину.
- Приёмка · После одобрения возвращаем к выбранному товару или акции. Если акция закончилась, показываем актуальные условия. Прямая ссылка не даёт дополнительных прав.
- AC-01-03 · Добавить проверку CJM · [IAM-01](../plans/2026-12-28-ll-iam.md#iam-01)

### LL38-01-04

**Семья пришла со страницы питомника** · §01.04 · Основной путь · P0 · M01

**Частично** · Отклик попадает в отдельные обращения питомника и не создаёт кабинет. Рассмотрения заявки на вступление в клуб нет.

- Код · [`src/site.js:471`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/site.js#L471), [`src/breeding.js:121`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/breeding.js#L121), [`src/routes/auth.js:49`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/auth.js#L49)
- Проверки · Прямой · [`test/club.test.js:99`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/club.test.js#L99)
- Опыт участника · Отклик на объявление о щенке или котёнке получает питомник. Заявку на вступление в клуб рассматривает команда ЛигиЛап.
- Приёмка · Разводим эти действия. Запрос о свободном малыше сам по себе не даёт доступа к магазину и не становится заявкой в клуб.
- AC-01-04 · Добавить проверку CJM · [IAM-01](../plans/2026-12-28-ll-iam.md#iam-01)

### LL38-02-01

**Телефон и подтверждение** · §02.01 · Основной путь · P0 · M01

**Частично** · Есть СМС, смена номера и повтор запроса. Для занятого номера код регистрации не отправляется, переход к прежнему участию после проверки не реализован.

- Код · [`src/authSecurity.js:49`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/authSecurity.js#L49), [`src/views.js:354`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/views.js#L354), [`src/routes/auth.js:160`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/auth.js#L160)
- Проверки · Смежный · [`test/authSecurity.test.js:97`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/authSecurity.test.js#L97), [`test/authSecurity.test.js:280`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/authSecurity.test.js#L280)
- Опыт участника · «Подтвердите ваш телефон. Если вы уже в клубе, повторная заявка не понадобится». Объясняем, для чего нужны данные, и даём выбор входа с паролем.
- Приёмка · Если есть кабинет, предлагаем войти. Для первой заявки проверяем телефон по СМС и ищем прежнее участие. При ошибке даём изменить номер или повторить запрос кода. До подтверждения не раскрываем, есть ли клиент в базе.
- AC-02-01 · Добавить проверку CJM · [IAM-02](../plans/2026-12-28-ll-iam.md#iam-02)

### LL38-02-02

**Заводчик впервые в клубе** · §02.02 · Основной путь · P0 · M01

**Частично** · Город, породы и название питомника необязательны. Нет поля для ссылки вместо названия и шага проверки менеджером.

- Код · [`src/views.js:385`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/views.js#L385), [`src/routes/auth.js:208`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/auth.js#L208)
- Проверки · Смежный · [`test/authSecurity.test.js:127`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/authSecurity.test.js#L127)
- Опыт участника · Короткая анкета. Имя, город, породы, на выбор название питомника или ссылка на его страницу. Если питомников несколько, для старта достаточно одного. Ранее введённые данные можно проверить и исправить.
- Приёмка · Кнопка «Отправить заявку». Если нет названия и страницы, предлагаем уточнить подходящий способ подтверждения у менеджера. Фото документов по умолчанию не запрашиваем.
- AC-02-02 · Добавить проверку CJM · [IAM-05](../plans/2026-12-28-ll-iam.md#iam-05)

### LL38-02-03

**Заявка владельца без приглашения** · §02.03 · Основной путь · P0 · M01

**Не найдено** · Регистрируется заводчик. Анкеты владельца, данных питомца и проверки связи с заводчиком нет.

- Код · [`src/views.js:335`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/views.js#L335), [`src/db/accounts-and-orders.sql:8`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/db/accounts-and-orders.sql#L8)
- Проверки · Смежный · [`test/club.test.js:40`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/club.test.js#L40)
- Опыт участника · После СМС просим имя, город, название питомника или имя заводчика и сведения о питомце. Для начала предлагаем указать вид, породу и возраст.
- Приёмка · Менеджер проверяет связь семьи с заводчиком. Пока заявка на проверке, можно собрать корзину без цен. После одобрения действуют цены и акции для владельцев. Если информации мало, уточняем её в этой же заявке.
- AC-02-03 · Добавить проверку CJM · [IAM-05](../plans/2026-12-28-ll-iam.md#iam-05)

### LL38-02-04

**Заявка отправлена** · §02.04 · Основной путь · P0 · M01

**Расхождение** · После анкеты создаётся кабинет с немедленным входом. Есть подключение Telegram, но нет очереди вступления и статуса заявки.

- Код · [`src/routes/auth.js:222`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/auth.js#L222), [`src/routes/account.js:58`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/account.js#L58)
- Проверки · Смежный · [`test/authSecurity.test.js:156`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/authSecurity.test.js#L156), [`test/dashboardTelegram.test.js:37`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/dashboardTelegram.test.js#L37)
- Опыт участника · «Заявка на проверке. Корзину уже можно собрать. Цены откроются после одобрения». Сразу виден весь каталог, над ним — «Моя заявка».
- Приёмка · Новые заявки поступают в общую очередь. Любой менеджер может взять заявку на проверку. Повторный вход открывает ту же заявку. Предлагаем подключить Telegram для ответа менеджера.
- AC-02-04 · Добавить проверку CJM · [IAM-05](../plans/2026-12-28-ll-iam.md#iam-05)

### LL38-02-05

**Требуется уточнение** · §02.05 · Основной путь · P0 · M01

**Не найдено** · Можно изменить профиль. Вопросы менеджера по заявке, ответы клиента и возврат на проверку не найдены.

- Код · [`src/routes/account.js:15`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/account.js#L15), [`src/routes/shop.js:61`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/shop.js#L61)
- Проверки · Нет · —
- Опыт участника · Над товарами появляется вопрос менеджера и кнопка «Ответить». Например, «Пришлите ссылку на страницу питомника». Переход к вопросу сохраняет выбранный товар.
- Приёмка · Клиент дополняет существующую заявку. После ответа возвращаем к каталогу, а заявку — тому же менеджеру. Пока идёт проверка, цены и акции скрыты.
- AC-02-05 · Добавить проверку CJM · [IAM-05](../plans/2026-12-28-ll-iam.md#iam-05)

### LL38-02-06

**Менеджер не успел ответить** · §02.06 · Основной путь · P0 · M01

**Не найдено** · В кабинете нет дела о вступлении, срока ответа и эскалации. Отдельно проверяют помёты.

- Код · [`src/routes/account.js:62`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/account.js#L62), [`src/routes/club.js:16`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/club.js#L16)
- Проверки · Нет · —
- Опыт участника · В разделе «Моя заявка» видны дата подачи, статус и кнопка «Задать вопрос». Повторную анкету заполнять не требуется.
- Приёмка · При превышении рабочего срока главный менеджер увидит просрочку. На время отсутствия проверяющего дело попадает в общую очередь.
- AC-02-06 · Добавить проверку CJM · [IAM-05](../plans/2026-12-28-ll-iam.md#iam-05)

### LL38-02-07

**Заявка одобрена** · §02.07 · Основной путь · P0 · M01

**Не найдено** · Есть приветствие при регистрации. Событие одобрения и однократная отправка через Telegram либо СМС отсутствуют.

- Код · [`src/routes/auth.js:228`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/auth.js#L228), [`src/smsTemplates.js:6`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/smsTemplates.js#L6)
- Проверки · Нет · —
- Опыт участника · «Вы в клубе! Цены открыты». При первом входе заводчика сразу показываем весь каталог. Если в корзине есть товары, рядом с сообщением предлагаем «Проверить корзину».
- Приёмка · Одно уведомление в подключённый Telegram. Если он не подключён, отправляем одно СМС. Повторное сохранение одобренной заявки не запускает новую отправку.
- AC-02-07 · Добавить проверку CJM · [IAM-06](../plans/2026-12-28-ll-iam.md#iam-06)

### LL38-02-08

**Вступление пока не подтверждено** · §02.08 · Основной путь · P0 · M01

**Расхождение** · Обычному участнику достаточно входа для просмотра цен и оформления. Нет решения об отказе, его причины и дополнения заявки.

- Код · [`src/routes/auth.js:222`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/auth.js#L222), [`src/http/access.js:46`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/http/access.js#L46), [`src/routes/checkout.js:33`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/checkout.js#L33)
- Проверки · Нет · —
- Опыт участника · Показываем понятную причину и возможное следующее действие. Внутренние заметки сотрудника остаются закрытыми.
- Приёмка · Цены и оформление закрыты. Если данные можно исправить, предлагаем дополнить ту же заявку и сохранить корзину. В спорном случае доступна связь с менеджером.
- AC-02-08 · Добавить проверку CJM · [IAM-06](../plans/2026-12-28-ll-iam.md#iam-06)

### LL38-03-02

**Кабинет уже есть, но сессия закончилась** · §03.02 · Основной путь · P0 · M01

**Частично** · Вход по паролю и восстановление по подтверждённому логину есть. Для занятого номера регистрация не возвращает к прежней анкете.

- Код · [`src/routes/auth.js:84`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/auth.js#L84), [`src/authSecurity.js:38`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/authSecurity.js#L38), [`src/views.js:350`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/views.js#L350)
- Проверки · Смежный · [`test/authSecurity.test.js:321`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/authSecurity.test.js#L321), [`test/authSecurity.test.js:280`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/authSecurity.test.js#L280)
- Опыт участника · «Войти» по телефону и паролю. Восстановление пароля — через подтверждённый номер. Если номер ещё не подтверждён, предлагаем помощь с доступом.
- Приёмка · Если человек по ошибке начал новую заявку, после проверки номера возвращаем его к входу или к уже поданной заявке. Подтверждение для заявки не подменяет вход в существующий кабинет.
- AC-03-02 · Добавить проверку CJM · [IAM-02](../plans/2026-12-28-ll-iam.md#iam-02)

### LL38-03-03

**Есть покупка в розничном архиве** · §03.03 · Основной путь · P0 · M01

**Частично** · Архив фильтруется по проведению, контакту и роли номера в группе. Фильтр действует при просмотре истории и не управляет допуском в клуб.

- Код · [`src/phones.js:46`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/phones.js#L46), [`src/routes/auth.js:213`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/auth.js#L213)
- Проверки · Смежный · [`test/phones.test.js:7`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/phones.test.js#L7), [`test/authSecurity.test.js:232`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/authSecurity.test.js#L232)
- Опыт участника · Весь розничный архив относится к программе заводчиков. При подтверждённом номере и однозначной связи с покупателем по состоявшейся покупке открываем доступ заводчика без повторной заявки.
- Приёмка · Для отбора предлагаем учитывать проведённые покупки без отмены и основной контакт покупателя. Если номер есть только у получателя, в свободном комментарии или неразобранной группе контактов, заявку проверяет менеджер.
- AC-03-03 · Добавить проверку CJM · [IAM-04](../plans/2026-12-28-ll-iam.md#iam-04)

### LL38-03-04

**Раньше заказывал через менеджера** · §03.04 · Основной путь · P0 · M01

**Расхождение** · Гостевая карточка исключена из входа и восстановления. Нет отдельного пути подтверждения карточки без пароля с сохранением ответственного.

- Код · [`src/routes/auth.js:98`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/auth.js#L98), [`src/authSecurity.js:40`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/authSecurity.js#L40), [`src/routes/admin/users.js:166`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/admin/users.js#L166)
- Проверки · Смежный · [`test/adminUsers.test.js:46`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/adminUsers.test.js#L46), [`test/authSecurity.test.js:280`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/authSecurity.test.js#L280)
- Опыт участника · Даём отдельный вход «Я уже покупал у вас». Если заказ оформлялся на карточку без пароля, подтверждаем номер и сверяем принадлежность карточки. Проверенный заводчик проходит без новой заявки.
- Приёмка · При однозначной связи сохраняем ответственного. Если его нет, заказ сначала попадёт главному менеджеру для назначения. При совпадении нескольких карточек или общем телефоне направляем менеджеру. Не объединяем историю, адреса и баллы только по совпадению номера.
- AC-03-04 · Добавить проверку CJM · [IAM-04](../plans/2026-12-28-ll-iam.md#iam-04)

### LL38-03-05

**Другой телефон или забытый пароль** · §03.05 · Основной путь · P0 · M01

**Частично** · Восстановление и отдельная проверка архивного номера реализованы. При утрате логина профиль лишь советует написать менеджеру.

- Код · [`src/authSecurity.js:38`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/authSecurity.js#L38), [`src/phones.js:114`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/phones.js#L114), [`src/views.js:482`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/views.js#L482)
- Проверки · Смежный · [`test/phones.test.js:7`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/phones.test.js#L7), [`test/authSecurity.test.js:321`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/authSecurity.test.js#L321)
- Опыт участника · «Восстановить доступ» для подтверждённого номера и «У меня сменился номер» для случая, когда старый недоступен.
- Приёмка · Дополнительный номер проходит отдельную проверку. Не выдаём историю по телефону получателя. Новый аккаунт не должен быть единственным выходом.
- AC-03-05 · Добавить проверку CJM · [IAM-02](../plans/2026-12-28-ll-iam.md#iam-02)

### LL38-04-01

**Заводчик передаёт малыша** · §04.01 · Основной путь · P0 · M01

**Не найдено** · Смена статуса малыша и постоянная ссылка для коллег раздельны. Выдачи и отзыва семейной ссылки с рекомендацией корма нет.

- Код · [`src/breeding.js:106`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/breeding.js#L106), [`src/http/pages.js:17`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/http/pages.js#L17)
- Проверки · Нет · —
- Опыт участника · Два входа — «Пригласить владельца» в кабинете и действие из карточки помёта. При отметке «Малыш уехал домой» предлагаем создать приглашение. Из карточки переносим данные малыша, без неё достаточно указать щенка или котёнка и при желании привычный корм.
- Приёмка · Заводчик сам передаёт одноразовую ссылку. Предпросмотр в мессенджере и простое открытие не расходуют её. Заводчик может отозвать неиспользованную ссылку и выдать новую.
- AC-04-01 · Добавить проверку CJM · [IAM-07](../plans/2026-12-28-ll-iam.md#iam-07)

### LL38-04-02

**Семья открывает приглашение** · §04.02 · Основной путь · P0 · M01

**Расхождение** · Код используется при регистрации заводчика. Уже вошедший пользователь перенаправляется в кабинет без добавления питомца.

- Код · [`src/routes/auth.js:56`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/auth.js#L56), [`src/routes/auth.js:136`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/auth.js#L136), [`src/views.js:338`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/views.js#L338)
- Проверки · Смежный · [`test/club.test.js:73`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/club.test.js#L73)
- Опыт участника · «Вас пригласили в ЛигуЛап. Подтвердите телефон, чтобы увидеть корм, который рекомендовал заводчик». До входа оставляем только информацию о клубе и действие для вступления.
- Приёмка · Одноразовая ссылка и подтверждение телефона по СМС открывают доступ владельца без проверки менеджером. Ссылка погашается только при успешном вступлении. В существующем кабинете добавляем питомца без создания второго аккаунта.
- AC-04-02 · Добавить проверку CJM · [IAM-07](../plans/2026-12-28-ll-iam.md#iam-07)

### LL38-04-03

**Ссылка потеряна, отозвана или уже использована** · §04.03 · Основной путь · P0 · M01

**Не найдено** · Неизвестный код оставляет регистрацию без пригласившего. Состояния семейной ссылки и возврат к своему питомцу не предусмотрены.

- Код · [`src/routes/auth.js:56`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/auth.js#L56), [`src/routes/auth.js:138`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/auth.js#L138)
- Проверки · Нет · —
- Опыт участника · Если приглашение принято с этого аккаунта, возвращаем к питомцу. В других случаях объясняем, как получить новую ссылку. Данные других участников не показываем.
- Приёмка · Предлагаем попросить заводчика о новой ссылке или подать заявку самостоятельно. Отдельно обрабатываем случай, когда на устройстве открыт чужой кабинет.
- AC-04-03 · Добавить проверку CJM · [IAM-07](../plans/2026-12-28-ll-iam.md#iam-07)

### LL38-04-04

**Семья пришла сама** · §04.04 · Основной путь · P0 · M01

**Не найдено** · На главной только общая регистрация заводчика. Самостоятельная заявка семьи и принятие приглашения во время проверки отсутствуют.

- Код · [`src/views.js:181`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/views.js#L181), [`src/views.js:335`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/views.js#L335)
- Проверки · Нет · —
- Опыт участника · На главной «Я взял щенка или котёнка» → «Нет приглашения» → «Подать заявку». Не требуем заводить питомник и указывать собственные помёты.
- Приёмка · После отправки открываем каталог и корзину без цен. Если в это время пришло приглашение, после СМС открываем цены владельца и сохраняем выбор. Не создаём вторую заявку.
- AC-04-04 · Добавить проверку CJM · [IAM-05](../plans/2026-12-28-ll-iam.md#iam-05)

### LL38-04-06

**У одного человека несколько питомцев или ролей** · §04.06 · Основной путь · P0 · M01

**Не найдено** · Одна роль и общие данные по пользователю. Переключателя питомцев и раздельных условий личных и клубных покупок нет.

- Код · [`src/db/accounts-and-orders.sql:8`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/db/accounts-and-orders.sql#L8), [`src/db/storefront.sql:27`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/db/storefront.sql#L27), [`src/points.js:24`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L24)
- Проверки · Нет · —
- Опыт участника · В одном кабинете можно выбирать питомца. Новое приглашение не меняет действующие права заводчика. Для владельца, который сам стал заводчиком, есть переход к заявке заводчика.
- Приёмка · Закупки для питомника и личные покупки разделяем. В корзине явно показываем применённые условия. Скидки и приветственные баллы между программами автоматически не переносим.
- AC-04-06 · Добавить проверку CJM · [IAM-08](../plans/2026-12-28-ll-iam.md#iam-08)

### LL38-05-01

**Заводчик отправил заявку** · §05.01 · Основной путь · P0 · M01

**Расхождение** · После регистрации открывается кабинет. Подсказки возвращают цену, карточка показывает баллы. Проверки стадии допуска нет.

- Код · [`src/routes/auth.js:229`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/auth.js#L229), [`src/routes/shop.js:92`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/shop.js#L92), [`src/shopViews.js:323`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/shopViews.js#L323)
- Проверки · Смежный · [`test/checkout.test.js:219`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L219), [`test/catalog.test.js:12`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/catalog.test.js#L12)
- Опыт участника · Сразу открываем весь каталог. Над товарами видны статус заявки и срок проверки, если он известен. Можно искать корм по названию или артикулу, выбрать фасовку и посмотреть состав.
- Приёмка · Во время проверки не передаём цены, стоимость килограмма, скидки и расчёт баллов в карточках, поиске, подсказках и корзине. Фильтр и сортировку по цене тоже отключаем.
- AC-05-01 · Добавить проверку CJM · [IAM-06](../plans/2026-12-28-ll-iam.md#iam-06)

### LL38-05-04

**Заводчик закрыл сайт, пока ждал ответа** · §05.04 · Основной путь · P0 · M01

**Не найдено** · СМС-шаблоны обслуживают регистрацию, восстановление и архив. Нет уведомления об одобрении или возврата в каталог по нему.

- Код · [`src/smsTemplates.js:6`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/smsTemplates.js#L6), [`src/routes/auth.js:115`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/auth.js#L115)
- Проверки · Нет · —
- Опыт участника · После одобрения в подключённый Telegram приходит «Вы в клубе ЛигаЛап! Цены заводчика открыты». Кнопка «Открыть каталог» возвращает к товарам.
- Приёмка · Если Telegram не подключён, достаточно одного СМС. Предлагаемый текст из 57 символов — «ЛигаЛап. Заявка одобрена. https://www.ligalap.ru/app/shop». При необходимости после входа возвращаем в каталог.
- AC-05-04 · Добавить проверку CJM · [IAM-06](../plans/2026-12-28-ll-iam.md#iam-06)

### LL38-05-05

**Одобрение пришло во время просмотра** · §05.05 · Основной путь · P0 · M01

**Не найдено** · Нет перехода из проверки к одобрению, обновления цен при таком событии и сохранения позиции просмотра.

- Код · [`src/routes/shop.js:61`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/shop.js#L61), [`src/routes/auth.js:229`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/auth.js#L229)
- Проверки · Нет · —
- Опыт участника · «Заявка одобрена. Вам доступны цены заводчика». Показываем цены на текущем экране. Поиск, фильтры, позиция в списке и выбранная фасовка сохраняются.
- Приёмка · При первом входе после одобрения открываем каталог с ценами заводчика. Не требуем выбора между магазином, питомником и помётом. Эти разделы остаются в меню.
- AC-05-05 · Добавить проверку CJM · [IAM-06](../plans/2026-12-28-ll-iam.md#iam-06)

### LL38-15-01

**Семья приняла приглашение** · §15.01 · Основной путь · P0 · M09 / M11

**Частично** · Есть один пригласивший и статус его коллеги. При регистрации баллы получает приглашённый. Связь семьи с малышом и разбор спорной привязки отсутствуют.

- Код · [`src/routes/club.js:55`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/club.js#L55), [`src/points.js:70`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L70)
- Проверки · Смежный · [`test/club.test.js:73`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/club.test.js#L73)
- Опыт участника · Заводчик видит статус приглашения и условия начисления. Регистрация семьи сама по себе баллов заводчику не приносит.
- Приёмка · В модели у семьи один заводчик для начислений. Ещё один питомец у той же семьи не даёт повторный разовый бонус. Спорную привязку проверяет главный менеджер.
- AC-15-01 · Добавить проверку CJM · [IAM-08](../plans/2026-12-28-ll-iam.md#iam-08)

### LL38-33-01

**Кому доступен каталог** · §33.01 · Основной путь · P0 · M02

**Расхождение** · Гостя перенаправляют на вход. После регистрации каталог, цены и оформление доступны без отдельной проверки одобрения.

- Код · [`src/http/access.js:46`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/http/access.js#L46), [`src/routes/shop.js:38`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/shop.js#L38), [`src/routes/checkout.js:33`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/checkout.js#L33)
- Проверки · Смежный · [`test/catalogPerformance.test.js:22`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/catalogPerformance.test.js#L22), [`test/authSecurity.test.js:232`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/authSecurity.test.js#L232)
- Опыт участника · Пока человек не вошёл, ему доступна информация о клубе. После отправки заявки заводчик и владелец могут смотреть товары и собирать корзину.
- Приёмка · До одобрения скрываем цены, акции и итог. После одобрения показываем условия группы. Количество сохраняем, клиент сам подтверждает покупку.
- AC-33-01 · Добавить проверку CJM · [IAM-06](../plans/2026-12-28-ll-iam.md#iam-06)

### LL38-43-01

**Код задержался** · §43.01 · Рабочий вариант · P0 · M01

**Частично** · Код действует пять минут, заменяется при повторе и имеет пять попыток. Есть минутный интервал, но нет 15-минутной паузы после пяти ошибок кода.

- Код · [`src/authSecurity.js:52`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/authSecurity.js#L52), [`src/authSecurity.js:80`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/authSecurity.js#L80), [`src/phones.js:41`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/phones.js#L41)
- Проверки · Смежный · [`test/authSecurity.test.js:97`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/authSecurity.test.js#L97), [`test/authSecurity.test.js:176`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/authSecurity.test.js#L176)
- Опыт участника · Вижу номер с закрытой серединой, могу его исправить. Через минуту доступен повтор. Если код не приходит, есть связь с отделом.
- Приёмка · Код действует пять минут. Новый код заменяет прежний. После пяти ошибок делаем паузу на 15 минут. Ответ одинаков для новых и знакомых номеров.
- AC-43-01 · Добавить проверку CJM · [IAM-02](../plans/2026-12-28-ll-iam.md#iam-02)

### LL38-43-02

**Появился новый номер** · §43.02 · Рабочий вариант · P0 · M01

**Расхождение** · Проверка двух номеров позволяет сменить основной номер архива. Телефон входа остаётся прежним, смены логина и отзыва сеансов нет.

- Код · [`src/views.js:482`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/views.js#L482), [`src/phones.js:75`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/phones.js#L75), [`src/phones.js:103`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/phones.js#L103)
- Проверки · Смежный · [`test/phones.test.js:7`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/phones.test.js#L7)
- Опыт участника · В профиле выбираю «Сменить номер», подтверждаю старый и новый по СМС. Если старый недоступен, выбираю «Нужна помощь».
- Приёмка · Меняем номер после двух подтверждений, завершаем другие сеансы. При потере номера главный менеджер сверяет личность по ранее подтверждённому каналу.
- AC-43-02 · Добавить проверку CJM · [IAM-02](../plans/2026-12-28-ll-iam.md#iam-02)

### LL38-43-03

**Номер перешёл другому человеку** · §43.03 · Рабочий вариант · P0 · M01

**Не найдено** · Восстановление проверяет привязку номера к учётной записи. Механизм оспаривания, блокировки номера и сверки нового владельца не обнаружен.

- Код · [`src/authSecurity.js:38`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/authSecurity.js#L38), [`src/routes/auth.js:197`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/auth.js#L197)
- Проверки · Смежный · [`test/authSecurity.test.js:280`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/authSecurity.test.js#L280)
- Опыт участника · Вижу «Нужно уточнить данные» и могу обратиться в отдел. Если у меня новый номер, могу подать свою заявку без чужой истории.
- Приёмка · Блокируем вход по спорному номеру в старый кабинет. Главный менеджер сверяет владельца. Без подтверждения прежние заказы, адреса и баллы остаются закрыты.
- AC-43-03 · Добавить проверку CJM · [IAM-02](../plans/2026-12-28-ll-iam.md#iam-02)

### LL38-43-04

**Заявка уже есть** · §43.04 · Рабочий вариант · P0 · M01

**Не найдено** · Однократное подтверждение защищает от дубля регистрации. Повторное открытие заявки с решением, ответами и новым этапом не реализовано.

- Код · [`src/authSecurity.js:100`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/authSecurity.js#L100), [`src/routes/auth.js:213`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/auth.js#L213)
- Проверки · Смежный · [`test/authSecurity.test.js:156`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/authSecurity.test.js#L156)
- Опыт участника · После входа открываю прежнюю анкету и вижу ответ менеджера. Если ошибся, исправляю данные и отправляю дополнение.
- Приёмка · Повторное нажатие не создаёт копию. Для закрытой заявки сохраняем прежнее решение и добавляем новый этап проверки. Баллы за вступление не дублируем.
- AC-43-04 · Добавить проверку CJM · [IAM-05](../plans/2026-12-28-ll-iam.md#iam-05)

### LL38-43-05

**Две роли в одном кабинете** · §43.05 · Рабочий вариант · P0 · M01

**Расхождение** · Корзина индексируется пользователем и товаром, баланс только пользователем. Выбора покупательской роли и разделения её условий нет.

- Код · [`src/db/accounts-and-orders.sql:8`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/db/accounts-and-orders.sql#L8), [`src/db/storefront.sql:27`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/db/storefront.sql#L27), [`src/points.js:25`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/points.js#L25)
- Проверки · Нет · —
- Опыт участника · Выбираю «Для себя» или «Для питомника». Вижу свою корзину, цены и баллы для выбранной роли. Открытый заказ сохраняет исходные условия.
- Приёмка · Проверяем право на каждую роль отдельно. У корзин разные товары и расчёты. До отправки заказа показываем выбранную роль и предлагаем сменить её при ошибке.
- AC-43-05 · Добавить проверку CJM · [IAM-03](../plans/2026-12-28-ll-iam.md#iam-03) · [IAM-06](../plans/2026-12-28-ll-iam.md#iam-06)

### LL38-44-01

**Ссылка для одной семьи** · §44.01 · Рабочий вариант · P0 · M01 / M11

**Расхождение** · Ссылка использует постоянный код коллеги. Одноразовой семейной ссылки со сроком 14 дней, отзывом и подтверждением принятия нет.

- Код · [`src/http/pages.js:17`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/http/pages.js#L17), [`src/routes/auth.js:56`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/auth.js#L56)
- Проверки · Нет · —
- Опыт участника · Заводчик видит срок ссылки в кабинете и передаёт её лично. Если ошибся адресатом, отзывает приглашение и выпускает новое.
- Приёмка · Ссылка действует 14 дней. Её принимает первый человек, подтвердивший свой номер по СМС и выбравший «Принять приглашение». Предпросмотр ссылку сохраняет.
- AC-44-01 · Добавить проверку CJM · [IAM-07](../plans/2026-12-28-ll-iam.md#iam-07)

### LL38-44-02

**Открыт чужой кабинет** · §44.02 · Рабочий вариант · P0 · M01 / M11

**Не найдено** · Регистрация при активной сессии перенаправляет в кабинет. Сверка аккаунта и атомарное погашение приглашения не предусмотрены.

- Код · [`src/routes/auth.js:136`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/auth.js#L136), [`src/routes/auth.js:146`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/auth.js#L146)
- Проверки · Нет · —
- Опыт участника · Перед принятием сверяю последние цифры своего телефона. Если это чужой кабинет, нажимаю «Сменить аккаунт» и снова открываю приглашение.
- Приёмка · До подтверждения никого не привязываем. Одновременные попытки дают одно успешное принятие. Остальным предлагаем новую ссылку без данных принявшего.
- AC-44-02 · Добавить проверку CJM · [IAM-07](../plans/2026-12-28-ll-iam.md#iam-07)

### LL38-44-03

**Семья вступила по заявке** · §44.03 · Рабочий вариант · P0 · M01 / M11

**Частично** · В пользователя записывается один пригласивший по коду. Нет проверки связи по заявке семьи и отображения подтверждённого питомника.

- Код · [`src/db/accounts-and-orders.sql:18`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/db/accounts-and-orders.sql#L18), [`src/routes/auth.js:56`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/auth.js#L56)
- Проверки · Смежный · [`test/club.test.js:73`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/club.test.js#L73)
- Опыт участника · Вижу в кабинете питомник, который указал при вступлении. Если связь не подтверждена, доступ после одобрения сохраняется.
- Приёмка · При вступлении закрепляем первого подтверждённого заводчика по ссылке или заявке. Имя в анкете само по себе баллов не даёт. Самоприглашения исключаем.
- AC-44-03 · Добавить проверку CJM · [IAM-08](../plans/2026-12-28-ll-iam.md#iam-08)

### LL38-44-04

**Второй питомец из другого питомника** · §44.04 · Рабочий вариант · P0 · M01 / M11

**Не найдено** · Единственное поле пригласившего не хранит второго заводчика, карточки питомцев и раздельную видимость принятых ссылок.

- Код · [`src/db/accounts-and-orders.sql:18`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/db/accounts-and-orders.sql#L18), [`src/routes/club.js:58`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/club.js#L58)
- Проверки · Нет · —
- Опыт участника · Вижу обе карточки, рекомендации и доступные контакты каждого заводчика. У семьи сохраняются один баланс и одна история заказов.
- Приёмка · Вознаграждение идёт первому закреплённому заводчику. Другой видит принятие своей ссылки. Покупки семьи и начисления первого ему закрыты.
- AC-44-04 · Добавить проверку CJM · [IAM-08](../plans/2026-12-28-ll-iam.md#iam-08)

### LL38-44-05

**Связь указана ошибочно** · §44.05 · Рабочий вариант · P0 · M01 / M11

**Не найдено** · Есть ручная операция с баллами и комментарием. Нет обращения из карточки, истории решений и исправления ошибочной привязки семьи.

- Код · [`src/routes/admin/users.js:184`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/admin/users.js#L184), [`src/routes/auth.js:68`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/auth.js#L68)
- Проверки · Нет · —
- Опыт участника · Из карточки питомца сообщаю менеджеру об ошибке. Пока идёт сверка, могу покупать. После решения вижу исправленные сведения.
- Приёмка · Главный менеджер проверяет приглашение и обращение, сохраняет причину. Ошибочные начисления исправляет отдельными записями. Повторного бонуса за семью нет.
- AC-44-05 · Добавить проверку CJM · [IAM-08](../plans/2026-12-28-ll-iam.md#iam-08)
