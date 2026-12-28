# CRM · Очереди, права персонала и задачи

[Начало](../README.md) · [План](../plans/2026-12-28-ll-crm.md) · [Все требования](requirements.csv) · [Как читать](README.md)

Проверяющий, владелец, временная выдача дела и срок исполнения. Внешняя отправка только через очередь событий.

Сценариев с этим основным модулем — 40. Код и тесты привязаны к `b550e71`. Учитывайте обе части приёмки и результат каждой связанной задачи.

### LL39-30-08

[Поиск по названию питомника среди клиентов всего отдела](results/CRM-08.md). Дополнение от владельца к разделу 30, задача CRM-08. Архивные количества сценариев версии 38 выше и оценка исходного кода сохранены.

### LL38-08-01

**Новый клиент в общей очереди** · §08.01 · Основной путь · P1 · M01 / M12

**Расхождение** · Заказы без ответственного видны в списке отдела. Закрепить клиента может главный менеджер или администратор, обычному менеджеру сервер отказывает.

- Код · [`src/deskOrderFilters.js:106`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskOrderFilters.js#L106), [`src/analyticsViews.js:192`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analyticsViews.js#L192)
- Проверки · Смежный · [`test/managerAssignment.test.js:49`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managerAssignment.test.js#L49), [`test/managerClients.test.js:169`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managerClients.test.js#L169)
- Опыт участника · Новый заводчик или владелец оформляет заказ на сайте. Клиенту не нужно самостоятельно выбирать менеджера или повторять заявку на вступление.
- Приёмка · Нажать «Взять клиента себе». За клиентом закрепляется один менеджер. Предлагаем при одновременном выборе второму сотруднику сразу показать, кто уже взял клиента.
- AC-08-01 · Добавить проверку CJM · [CRM-03](../plans/2026-12-28-ll-crm.md#crm-03)

### LL38-08-06

**Клиент не отвечает, а согласование обязательно** · §08.06 · Основной путь · P1 · M01 / M12

**Частично** · Можно отметить неудачный звонок. Срок следующего контакта менеджеру недоступен. Баллы возвращаются при отмене сотрудником, у покупателя действия отмены нет.

- Код · [`src/managerClients.js:199`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/managerClients.js#L199), [`src/analyticsViews.js:187`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analyticsViews.js#L187), [`src/orderFlow.js:104`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/orderFlow.js#L104)
- Проверки · Смежный · [`test/managerClients.test.js:98`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managerClients.test.js#L98), [`test/checkout.test.js:260`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L260)
- Опыт участника · Заказ остаётся на сайте. Автоматической отмены нет. Покупатель может отменить заказ сам до подтверждения и вернуть списанные баллы.
- Приёмка · Записать попытку и назначить следующий контакт. При ответе согласовать заказ. Если клиент не ответил и заказ ещё открыт, менеджер решает, отменять ли его.
- AC-08-06 · Добавить проверку CJM · [CRM-07](../plans/2026-12-28-ll-crm.md#crm-07)

### LL38-24-01

**Новая заявка в общей очереди** · §24.01 · Основной путь · P1 · M12

**Не найдено** · Регистрация сразу создаёт кабинет. На модерацию поступают отзывы и помёты, очереди вступления и закрепления проверяющего нет.

- Код · [`src/routes/auth.js:222`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/auth.js#L222), [`src/routes/admin/moderation.js:12`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/admin/moderation.js#L12)
- Проверки · Нет · —
- Опыт участника · В списке видны время ожидания, город и тип клиента. Менеджер нажимает «Взять заявку» и открывает анкету.
- Приёмка · Предлагаем показывать, кто уже начал проверку. Если один сотрудник успел раньше, второму видны актуальное состояние и имя проверяющего.
- AC-24-01 · Добавить проверку CJM · [CRM-01](../plans/2026-12-28-ll-crm.md#crm-01)

### LL38-24-02

**Вступает заводчик** · §24.02 · Основной путь · P1 · M12

**Частично** · Анкета сохраняет сведения заводчика, архив фильтруется по подтверждённому номеру и роли покупателя. Нет рабочего экрана проверки заявки с совпадениями.

- Код · [`src/routes/auth.js:63`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/auth.js#L63), [`src/phones.js:48`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/phones.js#L48)
- Проверки · Смежный · [`test/authSecurity.test.js:127`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/authSecurity.test.js#L127), [`test/authSecurity.test.js:232`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/authSecurity.test.js#L232)
- Опыт участника · Проверить имя, подтверждённый телефон, город, породы и название питомника или ссылку на страницу. Сравнить с возможными совпадениями в базе.
- Приёмка · Если покупатель уже однозначно подтверждён по розничному архиву, повторная проверка права на вход не нужна. При неоднозначности не раскрываем чужие покупки.
- AC-24-02 · Добавить проверку CJM · [CRM-01](../plans/2026-12-28-ll-crm.md#crm-01)

### LL38-24-03

**Владелец без приглашения** · §24.03 · Основной путь · P1 · M12

**Расхождение** · Реферальный код даёт бонус за регистрацию. Он не одноразовый, отдельной анкеты владельца и проверки связи с питомником нет.

- Код · [`src/routes/auth.js:56`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/auth.js#L56), [`src/routes/auth.js:76`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/auth.js#L76), [`src/db/accounts-and-orders.sql:8`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/db/accounts-and-orders.sql#L8)
- Проверки · Смежный · [`test/club.test.js:73`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/club.test.js#L73)
- Опыт участника · Уточнить, у какого заводчика или в каком питомнике взяли питомца. Сверить сведения о щенке или котёнке.
- Приёмка · По действующей одноразовой ссылке достаточно подтверждения телефона по СМС. Такую семью не отправляем в очередь заявок.
- AC-24-03 · Добавить проверку CJM · [CRM-01](../plans/2026-12-28-ll-crm.md#crm-01)

### LL38-24-04

**Нужны сведения** · §24.04 · Основной путь · P1 · M12

**Расхождение** · После регистрации доступна обычная витрина с оформлением. Нет состояния ожидания сведений, скрытия цен и разделения вопроса и служебной записи.

- Код · [`src/routes/auth.js:222`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/auth.js#L222), [`src/routes/shop.js:38`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/shop.js#L38), [`src/routes/checkout.js:33`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/checkout.js#L33)
- Проверки · Смежный · [`test/club.test.js:40`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/club.test.js#L40), [`test/shopProductOffers.test.js:20`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/shopProductOffers.test.js#L20)
- Опыт участника · Выбрать «Уточнить», написать понятный вопрос, отметить причину и назначить следующий контакт. Например, уточнить ссылку на питомник.
- Приёмка · Сохраняем заявку, корзину и исполнителя. До решения цены скрыты. В кабинете клиента виден вопрос менеджера. Внутренняя заметка остаётся в отделе.
- AC-24-04 · Добавить проверку CJM · [CRM-02](../plans/2026-12-28-ll-crm.md#crm-02)

### LL38-24-05

**Пришёл ответ** · §24.05 · Основной путь · P1 · M12

**Не найдено** · Обращения в питомник ведутся отдельно. Переписки о вступлении и возврата ответа в работу проверяющему не найдено.

- Код · [`src/routes/account.js:62`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/account.js#L62), [`src/breeding.js:121`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/breeding.js#L121)
- Проверки · Нет · —
- Опыт участника · Открыть ту же заявку, увидеть новые сведения и предыдущую переписку. Если вопрос решён, завершить проверку.
- Приёмка · Предлагаем поднять ответ в списке дел и снять связанное напоминание после решения. Повторно заполнять анкету и создавать ещё одну заявку не требуется.
- AC-24-05 · Добавить проверку CJM · [CRM-02](../plans/2026-12-28-ll-crm.md#crm-02)

### LL38-24-06

**Одобрение** · §24.06 · Основной путь · P1 · M12

**Расхождение** · Кабинет и оформление открываются без выбора группы и решения проверяющего. Отправки уведомления об одобрении нет.

- Код · [`src/routes/auth.js:228`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/auth.js#L228), [`src/routes/checkout.js:33`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/checkout.js#L33), [`src/smsTemplates.js:6`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/smsTemplates.js#L6)
- Проверки · Смежный · [`test/club.test.js:40`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/club.test.js#L40), [`test/shopProductOffers.test.js:20`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/shopProductOffers.test.js#L20)
- Опыт участника · Выбрать группу и подтвердить вступление. Проверяющий видит результат и канал уведомления.
- Приёмка · Открываем цены, акции и оформление для этой группы. Отправляем одно уведомление в подключённый Telegram или одно короткое СМС, если Telegram не подключён.
- AC-24-06 · Добавить проверку CJM · [CRM-02](../plans/2026-12-28-ll-crm.md#crm-02)

### LL38-24-07

**Вступление не подтверждено** · §24.07 · Основной путь · P1 · M12

**Расхождение** · Для доступа к оформлению проверяется вход. Этапа отказа с причиной, исправлением анкеты и эскалацией спорного телефона нет.

- Код · [`src/routes/checkout.js:33`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/checkout.js#L33), [`src/http/access.js:46`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/http/access.js#L46)
- Проверки · Смежный · [`test/authSecurity.test.js:232`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/authSecurity.test.js#L232)
- Опыт участника · Предлагаем дать клиенту понятную причину и следующий шаг. Если достаточно уточнения, оставить возможность ответить в той же заявке.
- Приёмка · Пока нет одобрения, оформление недоступно. Заметку только для отдела отделяем от текста, который увидит клиент. При спорной привязке телефона предлагаем привлечь главного менеджера.
- AC-24-07 · Добавить проверку CJM · [CRM-02](../plans/2026-12-28-ll-crm.md#crm-02)

### LL38-25-01

**Проверил заявку, заказа ещё нет** · §25.01 · Основной путь · P0 · M12

**Частично** · Свободный профиль сайта без заказов исключён из списка отдела. Отдельного решения по заявке и проверяющего в системе нет.

- Код · [`src/department.js:20`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/department.js#L20), [`src/managerClients.js:33`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/managerClients.js#L33)
- Проверки · Смежный · [`test/managerClients.test.js:169`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managerClients.test.js#L169)
- Опыт участника · Менеджер видит принятое решение. После одобрения заявка закрыта. Проверяющий может позже взять первый заказ в общей очереди наравне с коллегами.
- Приёмка · Клиент выбирает товары самостоятельно. До первого заказа он не попадает автоматически в клиентскую базу проверяющего. Для связи предлагаем контакт отдела.
- AC-25-01 · Добавить проверку CJM · [CRM-01](../plans/2026-12-28-ll-crm.md#crm-01)

### LL38-25-02

**Новый клиент оформил заказ** · §25.02 · Основной путь · P0 · M12

**Расхождение** · Назначение на уровне клиента защищено от устаревшей формы. Обычный менеджер не может взять свободного клиента из списка заказов.

- Код · [`src/deskOrderFilters.js:106`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskOrderFilters.js#L106), [`src/analyticsViews.js:192`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analyticsViews.js#L192), [`src/analyticsViews.js:205`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analyticsViews.js#L205)
- Проверки · Смежный · [`test/managerAssignment.test.js:49`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managerAssignment.test.js#L49), [`test/managerAssignment.test.js:95`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managerAssignment.test.js#L95)
- Опыт участника · У нового заводчика и владельца первый заказ попадает в общую очередь. «Взять клиента себе» закрепляет клиента вместе с заказом за одним менеджером.
- Приёмка · Когда открыто несколько заказов нового клиента, предлагаем закреплять их вместе. Повторное нажатие другого сотрудника не меняет ответственного.
- AC-25-02 · Добавить проверку CJM · [CRM-03](../plans/2026-12-28-ll-crm.md#crm-03)

### LL38-25-03

**Прежний клиент без ответственного** · §25.03 · Основной путь · P0 · M12

**Расхождение** · Свободный архив можно выбрать при оформлении. Назначение по номеру допускается для обеих рабочих ролей, отдельного этапа распределения главным нет.

- Код · [`src/deskData.js:85`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskData.js#L85), [`src/deskData.js:554`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskData.js#L554), [`src/deskData.js:616`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskData.js#L616), [`public/deskForm.js:690`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/deskForm.js#L690)
- Проверки · Смежный · [`test/leadOrders.test.js:474`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/leadOrders.test.js#L474)
- Опыт участника · Заказ подтверждённого архивного заводчика сначала получает главный менеджер. Он выбирает ответственного. Самостоятельно взять этот заказ из общей очереди нельзя.
- Приёмка · Назначенный менеджер видит заказ как повторную покупку. Если условия не менялись и нет вопросов, достаточно проверить и подтвердить.
- AC-25-03 · Добавить проверку CJM · [CRM-03](../plans/2026-12-28-ll-crm.md#crm-03)

### LL38-25-04

**Ответственный уже есть** · §25.04 · Основной путь · P0 · M12

**Частично** · Разделены автор, ответственный и менеджер 1С. Личная очередь включает все три основания. Нет отдельного исполнителя и закрытия клиентской правки при взятии.

- Код · [`src/deskData.js:220`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskData.js#L220), [`src/deskView.js:489`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskView.js#L489), [`src/deskData.js:745`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskData.js#L745)
- Проверки · Смежный · [`test/leadOrders.test.js:388`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/leadOrders.test.js#L388), [`test/leadOrders.test.js:183`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/leadOrders.test.js#L183)
- Опыт участника · Заказы поступают ответственному. Правки клиента закрывает кнопка «Взять в работу». Оформление у коллеги не меняет ответственного.
- Приёмка · В карточке различаем ответственного за клиента, исполнителя текущего дела, автора заказа и менеджера документа 1С.
- AC-25-04 · Добавить проверку CJM · [CRM-03](../plans/2026-12-28-ll-crm.md#crm-03)

### LL38-25-05

**Постоянная передача** · §25.05 · Основной путь · P0 · M12

**Расхождение** · Главный и администратор меняют ответственного с сохранением последней задачи, срока и запрета связи. Самому ответственному передача запрещена, причина не принимается.

- Код · [`src/analyticsViews.js:192`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analyticsViews.js#L192), [`src/analyticsViews.js:219`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analyticsViews.js#L219)
- Проверки · Прямой · другое правило · [`test/managerAssignment.test.js:49`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managerAssignment.test.js#L49), [`test/managerAssignment.test.js:95`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managerAssignment.test.js#L95), [`test/managerAssignment.test.js:118`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managerAssignment.test.js#L118)
- Опыт участника · Главный менеджер и администратор могут передать клиента. Сам ответственный также может это сделать, указав причину и выбрав сотрудника.
- Приёмка · К новому ответственному переходят клиент, открытые заказы и задачи. Сохраняем сроки, историю, прежнего ответственного и запрет на связь.
- AC-25-05 · Заменить старое ожидание · [CRM-04](../plans/2026-12-28-ll-crm.md#crm-04)

### LL38-25-06

**Начался отпуск** · §25.06 · Основной путь · P0 · M12

**Не найдено** · При снятии рабочей роли контакты передаются администратору. Режима отпуска и временной очереди открытых дел нет.

- Код · [`src/staffRoles.js:78`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/staffRoles.js#L78), [`src/deskData.js:220`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskData.js#L220)
- Проверки · Нет · —
- Опыт участника · Открытые заявки, обещанные звонки и заказы отсутствующего сотрудника, включая новые поступления, возвращаются в общую очередь.
- Приёмка · Сохраняем постоянного ответственного, сроки и заметки. Сотрудник, взявший дело на время отпуска, становится исполнителем этого дела.
- AC-25-06 · Добавить проверку CJM · [CRM-04](../plans/2026-12-28-ll-crm.md#crm-04)

### LL38-25-07

**Возвращение из отпуска** · §25.07 · Основной путь · P0 · M12

**Не найдено** · Смена ответственного создаёт постоянную запись. Не найдены срок замещения, восстановление проверяющего и автоматический возврат дел.

- Код · [`src/staffRoles.js:78`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/staffRoles.js#L78), [`src/analyticsViews.js:217`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analyticsViews.js#L217)
- Проверки · Нет · —
- Опыт участника · Когда отпуск закончился, все незавершённые дела, в том числе уже взятые коллегами, возвращаются постоянному менеджеру.
- Приёмка · Завершённые действия остаются в истории с именами исполнителей. Заказы, обещанные звонки и заявки сохраняют сроки. Для заявки до назначения клиента восстанавливается проверяющий.
- AC-25-07 · Добавить проверку CJM · [CRM-04](../plans/2026-12-28-ll-crm.md#crm-04)

### LL38-26-01

**Начало работы** · §26.01 · Основной путь · P2 · M12 / M14

**Частично** · Ссылка на заказ сохраняется при входе. Обычный вход ведёт в заказы, выбора стартовой страницы у сотрудника нет.

- Код · [`src/routes/auth.js:108`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/auth.js#L108), [`src/views.js:76`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/views.js#L76)
- Проверки · Смежный · [`test/managerTelegram.test.js:112`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managerTelegram.test.js#L112), [`test/staffLogin.test.js:42`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/staffLogin.test.js#L42)
- Опыт участника · Выбрать стартовую страницу в личных настройках. Варианты в макете — «Мой день», «Общая очередь», «Заказы», «Заявки», «Клиенты» и «Повторы».
- Приёмка · Выбор действует только для этого сотрудника. Сохраняем выбор. По прямой ссылке сразу открываем нужный заказ.
- AC-26-01 · Добавить проверку CJM · [CRM-07](../plans/2026-12-28-ll-crm.md#crm-07)

### LL38-26-02

**Что делать первым** · §26.02 · Основной путь · P2 · M12 / M14

**Расхождение** · Рабочий список по умолчанию показывает свежие заказы. Контакты с наступившим сроком собраны только у администратора, плана сотрудника по времени нет.

- Код · [`src/deskOrderFilters.js:15`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskOrderFilters.js#L15), [`src/analyticsViews.js:118`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analyticsViews.js#L118), [`src/analyticsViews.js:168`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analyticsViews.js#L168)
- Проверки · Смежный · [`test/managerClients.test.js:51`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managerClients.test.js#L51), [`test/desk.test.js:315`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/desk.test.js#L315), [`test/checkout.test.js:121`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/checkout.test.js#L121)
- Опыт участника · Сначала видны просроченные обещания клиентам. Затем идут дела на сегодня по времени. Заказы и заявки без исполнителя видны в общей очереди.
- Приёмка · Каждая строка ведёт к нужному заказу, заявке или карточке. Показываем ближайшее действие и срок. Если один заказ виден в двух разделах, его не нужно выполнять дважды.
- AC-26-02 · Добавить проверку CJM · [CRM-07](../plans/2026-12-28-ll-crm.md#crm-07)

### LL38-26-03

**Клиент просит перезвонить** · §26.03 · Основной путь · P2 · M12 / M14

**Расхождение** · В карточке можно записать результат разговора. Сервер отклоняет дату следующего контакта от менеджера, заказа в записи разговора нет.

- Код · [`src/managerClients.js:199`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/managerClients.js#L199), [`src/analyticsViews.js:187`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analyticsViews.js#L187)
- Проверки · Прямой · другое правило · [`test/managerClients.test.js:98`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managerClients.test.js#L98)
- Опыт участника · В карточке выбрать «Запланировать», указать, например, «Согласовать замену», дату и время следующего звонка. Записать результат прошлой попытки.
- Приёмка · В плане появляется звонок со ссылкой на текущий заказ. Согласование остаётся открытым. Само напоминание не подтверждает заказ и не отправляет его в 1С.
- AC-26-03 · Заменить старое ожидание · [CRM-07](../plans/2026-12-28-ll-crm.md#crm-07)

### LL38-26-04

**Задача без звонка** · §26.04 · Основной путь · P2 · M12 / M14

**Расхождение** · Рабочим ролям запрещено создавать задачи. У администратора учитывается последнее действие по клиенту, запрос отмены с проверкой оплаты решает администратор.

- Код · [`src/analyticsViews.js:187`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analyticsViews.js#L187), [`src/analyticsViews.js:93`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analyticsViews.js#L93), [`src/deskData.js:829`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskData.js#L829)
- Проверки · Смежный · [`test/managerClients.test.js:98`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managerClients.test.js#L98), [`test/leadOrders.test.js:211`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/leadOrders.test.js#L211)
- Опыт участника · Самостоятельно создать дело по заказу или клиенту. Например, проверить наличие товара до 14 часов или подготовить подборку товаров к пятнице.
- Приёмка · У каждой задачи свой срок. Закрытие одной не снимает другие. Заметки остаются в отделе. Главный менеджер одобряет возврат и проверяет спорную часть. По каждой задержанной выплате напоминаем ему и ответственному.
- AC-26-04 · Добавить проверку CJM · [CRM-07](../plans/2026-12-28-ll-crm.md#crm-07)

### LL38-26-05

**После выполнения** · §26.05 · Основной путь · P2 · M12 / M14

**Частично** · Результаты и заметки остаются в истории. Передача сохраняет последнюю дату, но перенос с причиной и завершение отдельного дела не реализованы.

- Код · [`src/analyticsViews.js:219`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analyticsViews.js#L219), [`src/managerClients.js:303`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/managerClients.js#L303)
- Проверки · Смежный · [`test/managerAssignment.test.js:95`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managerAssignment.test.js#L95), [`test/managerClients.test.js:98`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managerClients.test.js#L98)
- Опыт участника · Отметить результат, завершить дело или перенести с указанием причины. Если нужен ещё один шаг, назначить его отдельно.
- Приёмка · История показывает, кто работал, что сделал и о чём договорились. При смене исполнителя открытый вопрос и срок остаются видны.
- AC-26-05 · Добавить проверку CJM · [CRM-07](../plans/2026-12-28-ll-crm.md#crm-07)

### LL38-26-06

**Напоминания сотруднику** · §26.06 · Основной путь · P2 · M12 / M14

**Не найдено** · Telegram сотрудника принимает уведомления о новых заказах. Настройки опережения и переноса напоминаний по делам нет.

- Код · [`src/views.js:416`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/views.js#L416), [`src/notify.js:14`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/notify.js#L14)
- Проверки · Нет · —
- Опыт участника · В личных настройках выбрать, когда Telegram должен напомнить о запланированном звонке или задаче. Например, за 15 минут до срока.
- Приёмка · При переносе дела предлагаем переносить и напоминание. После завершения старое напоминание снимаем. После смены исполнителя напоминание получает тот, кто сейчас выполняет дело.
- AC-26-06 · Добавить проверку CJM · [CRM-07](../plans/2026-12-28-ll-crm.md#crm-07)

### LL38-26-07

**Задержка в общей очереди** · §26.07 · Основной путь · P2 · M12 / M14

**Не найдено** · Фильтр свободных заказов и назначенная вручную дата контакта не рассчитывают срок первой реакции. Нет рабочих минут и предупреждения главному.

- Код · [`src/deskOrderFilters.js:106`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskOrderFilters.js#L106), [`src/analyticsViews.js:102`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analyticsViews.js#L102)
- Проверки · Нет · —
- Опыт участника · Заказы и заявки имеют разные сроки реакции. Предлагаем считать рабочее время от поступления до первого содержательного действия с клиентом или заказом.
- Приёмка · Если срок истёк, показать просрочку главному менеджеру, даже когда заявка или заказ ещё никем не взяты. Не менять автоматически владельца клиента и не отменять заказ.
- AC-26-07 · Добавить проверку CJM · [CRM-06](../plans/2026-12-28-ll-crm.md#crm-06)

### LL38-27-03

**Нет ответа или не хватает товара** · §27.03 · Основной путь · P1 · M05 / M12 / M14

**Расхождение** · Сотрудник может уточнить дату и тариф. Менеджер не может назначить повторный звонок, автоматическая розница не ждёт решения клиента о дефиците.

- Код · [`src/deskView.js:280`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskView.js#L280), [`src/onec/queue.js:41`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/onec/queue.js#L41), [`src/analyticsViews.js:187`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analyticsViews.js#L187)
- Проверки · Смежный · [`test/desk.test.js:315`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/desk.test.js#L315), [`test/exchange.test.js:659`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/exchange.test.js#L659), [`test/managerClients.test.js:98`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managerClients.test.js#L98)
- Опыт участника · Сохранить попытку и назначить следующую. Если нужно десять мешков, а в наличии шесть, договориться о сроке всей партии и записать дату.
- Приёмка · Пока заказ не согласован, в 1С его не отправляем. Не уменьшаем количество без решения клиента. Когда цена доставки неизвестна, менеджер указывает согласованную стоимость до подтверждения.
- AC-27-03 · Добавить проверку CJM · [CRM-07](../plans/2026-12-28-ll-crm.md#crm-07)

### LL38-27-07

**Возникла проблема** · §27.07 · Основной путь · P1 · M05 / M12 / M14

**Расхождение** · Доступен запрос отмены администратору. Главный не может разрешить его. Нет расчёта возврата по строкам, задач по выдаче или согласования повторного выезда.

- Код · [`src/deskData.js:822`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskData.js#L822), [`src/deskData.js:829`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskData.js#L829), [`src/deskView.js:335`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskView.js#L335)
- Проверки · Смежный · [`test/leadOrders.test.js:211`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/leadOrders.test.js#L211), [`test/desk.test.js:385`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/desk.test.js#L385)
- Опыт участника · При возврате выбрать товар, количество и причину. Передать расчёт главному. При замене, сбое оплаты или доставки ставим задачу. Если заказ ждёт в пункте, через три дня уточнить дату самовывоза, без каналов связи — через день.
- Приёмка · После выезда согласовать с клиентом плату и записать причину. Для самовывоза проверить выдачу на складе отправки и уточнить получателя. За новый выезд выставить согласованную разницу. Можно разрешить его до доплаты. Закрыть проблему, узнав итог.
- AC-27-07 · Добавить проверку CJM · [CRM-07](../plans/2026-12-28-ll-crm.md#crm-07)

### LL38-29-02

**Рабочие минуты** · §29.02 · Основной путь · P0 · M12 / M14

**Не найдено** · Московская дата используется для фильтра доставки. Настраиваемого графика работы отдела и расчёта сроков реакции в рабочих минутах нет.

- Код · [`src/deskOrderFilters.js:110`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskOrderFilters.js#L110), [`src/analytics.js:11`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analytics.js#L11)
- Проверки · Нет · —
- Опыт участника · В примере рабочие дни с понедельника по пятницу, с 09:00 до 18:00 МСК. На заказ 30 минут, на заявку 60 минут. Все четыре значения можно менять.
- Приёмка · Заявка в пятницу в 17:50 использует десять минут в пятницу и ещё пятьдесят в понедельник. Срок наступит в понедельник в 09:50. Выходные не считаем.
- AC-29-02 · Добавить проверку CJM · [CRM-06](../plans/2026-12-28-ll-crm.md#crm-06)

### LL38-29-04

**Видимость задач и заметок** · §29.04 · Основной путь · P0 · M12 / M14

**Расхождение** · Карточка клиента коллеги доступна через поиск и прямую ссылку. Ограничена форма ввода, но история заметок отдела выводится без проверки ответственного или временного дела.

- Код · [`src/managerClients.js:74`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/managerClients.js#L74), [`src/managerClients.js:87`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/managerClients.js#L87), [`src/managerClients.js:303`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/managerClients.js#L303), [`src/department.js:18`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/department.js#L18)
- Проверки · Смежный · [`test/managerClients.test.js:73`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managerClients.test.js#L73), [`test/managerClients.test.js:98`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managerClients.test.js#L98)
- Опыт участника · Рабочие записи видны ответственному, главному менеджеру и администратору. Временный исполнитель получает доступ только по взятому делу.
- Приёмка · В общей очереди предлагаем краткое описание без истории личных разговоров. После возврата дела временному исполнителю больше не нужны чужие заметки.
- AC-29-04 · Добавить проверку CJM · [CRM-05](../plans/2026-12-28-ll-crm.md#crm-05)

### LL38-32-05

**Договорённости с клиентом** · §32.05 · Основной путь · P1 · M13

**Частично** · История разговора отделена от текстов 1С. Нет постоянного поля договорённостей, которое видно при оформлении, повторе и правке.

- Код · [`src/managerClients.js:206`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/managerClients.js#L206), [`src/managerClients.js:306`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/managerClients.js#L306), [`src/deskData.js:36`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskData.js#L36)
- Проверки · Смежный · [`test/managerClients.test.js:98`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managerClients.test.js#L98), [`test/desk.test.js:841`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/desk.test.js#L841)
- Опыт участника · «Звонить после 15:00 МСК. Не менять вкус корма». Эти указания видны в карточке, при создании, повторе и редактировании заказа.
- Приёмка · Записи остаются у сотрудников. В клиентский профиль, уведомления, комментарии к заказу и 1С их автоматически не передаём. Оговорённое время не заменяет разрешение на связь.
- AC-32-05 · Добавить проверку CJM · [CRM-05](../plans/2026-12-28-ll-crm.md#crm-05)

### LL38-32-06

**Единая история** · §32.06 · Основной путь · P1 · M13

**Частично** · Контакты, заказы и история правок заказа показываются отдельно. Нет общей ленты с фильтрами, задачами, изменениями профиля и условий.

- Код · [`src/managerClients.js:303`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/managerClients.js#L303), [`src/managerClients.js:312`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/managerClients.js#L312), [`src/deskView.js:394`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskView.js#L394)
- Проверки · Смежный · [`test/managerClients.test.js:124`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managerClients.test.js#L124), [`test/deskEdit.test.js:420`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deskEdit.test.js#L420)
- Опыт участника · Можно просмотреть все события или включить один из пяти фильтров. Доступны заказы, разговоры, задачи, изменения профиля и условия. Из событий заказа можно открыть его состав.
- Приёмка · Ручные изменения сопровождаются именем сотрудника и временем. В событиях профиля можно сверить прежнее и новое значение. Возврат относим к заказам.
- AC-32-06 · Добавить проверку CJM · [CRM-05](../plans/2026-12-28-ll-crm.md#crm-05)

### LL38-32-07

**Запись разговора и доступ** · §32.07 · Основной путь · P0 · M13

**Расхождение** · Результат и заметка доступны для записи, срок отклоняется. История выводится и для открытой карточки коллеги, доступа только по временному делу нет.

- Код · [`src/managerClients.js:302`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/managerClients.js#L302), [`src/managerClients.js:303`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/managerClients.js#L303), [`src/analyticsViews.js:187`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analyticsViews.js#L187)
- Проверки · Смежный · [`test/managerClients.test.js:98`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managerClients.test.js#L98), [`test/managerClients.test.js:73`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managerClients.test.js#L73)
- Опыт участника · Сотрудник указывает канал, результат, договорённость и при необходимости следующий контакт. Если указано время контакта, в плане появляется задача.
- Приёмка · Рабочие заметки видны ответственному, главному менеджеру и администратору. У временного исполнителя доступ только к его делу. Сотрудник без доступа видит, кто ведёт клиента.
- AC-32-07 · Добавить проверку CJM · [CRM-05](../plans/2026-12-28-ll-crm.md#crm-05)

### LL38-45-01

**Заявка поступила вечером** · §45.01 · Рабочий вариант · P1 · M12

**Не найдено** · После регистрации открывается кабинет. Нет даты и состояния заявки на вступление, очереди ответов и расчёта первого срока с учётом праздников.

- Код · [`src/routes/auth.js:228`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/auth.js#L228), [`src/routes/account.js:62`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/account.js#L62)
- Проверки · Нет · —
- Опыт участника · В кабинете видны дата и статус. Можно ответить на вопрос, собрать корзину или вернуться позже.
- Приёмка · Пн–пт с 09:00 до 18:00 МСК, за вычетом праздников. На первую реакцию по заявке 60 рабочих минут. Если она пришла в пятницу в 17:50, срок в понедельник в 09:50.
- AC-45-01 · Добавить проверку CJM · [CRM-06](../plans/2026-12-28-ll-crm.md#crm-06)

### LL38-45-02

**Заказ ещё не взяли** · §45.02 · Рабочий вариант · P1 · M12

**Расхождение** · Заказ отображается как «Новый». Покупатель может повторить его, но не изменить до взятия. Срок содержательной реакции не отслеживается.

- Код · [`src/orderStatus.js:4`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/orderStatus.js#L4), [`src/checkout.js:455`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L455), [`src/routes/checkout.js:50`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/checkout.js#L50)
- Проверки · Смежный · [`test/customerStages.test.js:13`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/customerStages.test.js#L13)
- Опыт участника · Покупатель видит номер заказа и «Заказ согласовывается». До взятия доступны правки. Время звонка ему не обещаем.
- Приёмка · На первую реакцию по заказу даём 30 рабочих минут. Засчитываем проверку с результатом, уточнение или попытку связи. Открытие карточки срок не останавливает.
- AC-45-02 · Добавить проверку CJM · [CRM-06](../plans/2026-12-28-ll-crm.md#crm-06)

### LL38-45-03

**Нужны уточнения** · §45.03 · Рабочий вариант · P1 · M12

**Не найдено** · В кабинете нет вопроса проверяющего по вступлению. Обращения в питомник не запускают отсчёт, паузу и возобновление срока проверки.

- Код · [`src/routes/account.js:62`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/account.js#L62), [`src/breeding.js:121`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/breeding.js#L121)
- Проверки · Нет · —
- Опыт участника · В кабинете показан вопрос и кнопка «Ответить». В уведомлении — приглашение открыть заявку без деталей проверки.
- Приёмка · На решение даём 8 рабочих часов. Пока ждём клиента, отсчёт приостановлен. После ответа у проверяющего до часа на реакцию в пределах оставшегося времени.
- AC-45-03 · Добавить проверку CJM · [CRM-06](../plans/2026-12-28-ll-crm.md#crm-06)

### LL38-45-04

**Одобрение или отказ** · §45.04 · Рабочий вариант · P1 · M12

**Расхождение** · Вход и доступ к витрине следуют сразу за регистрацией. Решения по вступлению, отправки по приоритету каналов и задачи при их отсутствии нет.

- Код · [`src/routes/auth.js:222`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/auth.js#L222), [`src/routes/shop.js:38`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/shop.js#L38), [`src/smsTemplates.js:6`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/smsTemplates.js#L6)
- Проверки · Смежный · [`test/club.test.js:40`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/club.test.js#L40), [`test/shopProductOffers.test.js:20`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/shopProductOffers.test.js#L20)
- Опыт участника · После одобрения открываются цены. При отказе видны причина и возможность исправить данные. Внутренние заметки остаются в отделе.
- Приёмка · Об одобрении пишем в Telegram, иначе одно СМС. Для уточнения и отказа используем Telegram, иначе email. Без каналов оставляем статус в кабинете и задачу менеджеру.
- AC-45-04 · Добавить проверку CJM · [CRM-02](../plans/2026-12-28-ll-crm.md#crm-02)

### LL38-45-05

**Решение задерживается** · §45.05 · Рабочий вариант · P1 · M12

**Не найдено** · Есть дата контакта в административном отчёте и запись результата у менеджера. Передачи просроченной проверки главному и назначения нового времени звонка не найдено.

- Код · [`src/analyticsViews.js:102`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analyticsViews.js#L102), [`src/managerClients.js:199`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/managerClients.js#L199)
- Проверки · Нет · —
- Опыт участника · Видны текущая заявка и связь с отделом. Подавать заново не требуется. Если нет ответа на звонок, заказ сохраняется.
- Приёмка · При истечении любого срока показываем дело главному. Он назначает исполнителя. После неудачного контакта менеджер выбирает следующую дату. Автоотмены нет.
- AC-45-05 · Добавить проверку CJM · [CRM-06](../plans/2026-12-28-ll-crm.md#crm-06)

### LL38-46-01

**Первый заказ и ответ на заявку** · §46.01 · Рабочий вариант · P0 · M12

**Расхождение** · Сайт сообщает о возможном контакте. Рабочий телефон и чат ответственного не выводятся. Рядовому менеджеру запрещено взять свободного клиента из заказа.

- Код · [`src/managerClients.js:188`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/managerClients.js#L188), [`src/analyticsViews.js:192`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analyticsViews.js#L192), [`src/checkout.js:450`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/checkout.js#L450)
- Проверки · Смежный · [`test/managerAssignment.test.js:49`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managerAssignment.test.js#L49), [`test/managerClients.test.js:169`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managerClients.test.js#L169)
- Опыт участника · Клиент может задать вопрос до первого заказа. После закрепления в карточке появляются рабочий телефон и чат менеджера.
- Приёмка · До закрепления отвечает отдел. Взятие первого заказа нового клиента закрепляет за сотрудником все его свободные заказы. Сохраняем автора проверки заявки.
- AC-46-01 · Добавить проверку CJM · [CRM-01](../plans/2026-12-28-ll-crm.md#crm-01)

### LL38-46-02

**Клиента ищут по части номера** · §46.02 · Рабочий вариант · P0 · M12

**Расхождение** · Поиск по имени и части телефона скрывает адрес и историю свободного архива. Сервер допускает назначение архивного клиента при заказе обычным менеджером.

- Код · [`src/deskData.js:71`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskData.js#L71), [`src/deskData.js:554`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskData.js#L554), [`src/deskData.js:616`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskData.js#L616), [`public/deskForm.js:690`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/public/deskForm.js#L690)
- Проверки · Смежный · [`test/leadOrders.test.js:474`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/leadOrders.test.js#L474), [`test/leadOrders.test.js:528`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/leadOrders.test.js#L528)
- Опыт участника · Покупателю не нужно регистрироваться заново. При нескольких совпадениях сотрудник уточняет, кто оформляет покупку.
- Приёмка · Поиск по имени и части телефона включает архив. До назначения скрываем адреса и историю. Архивного без ответственного назначает главный, даже при заказе по телефону.
- AC-46-02 · Добавить проверку CJM · [CRM-03](../plans/2026-12-28-ll-crm.md#crm-03)

### LL38-46-03

**Покупку оформляет сотрудник** · §46.03 · Рабочий вариант · P0 · M12

**Расхождение** · Назначение нового клиента откатывается при неудачном создании. Раздельного выбора подтверждения нет, в розничном режиме с автообменом заказ сразу идёт в очередь.

- Код · [`src/deskForm.js:389`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskForm.js#L389), [`src/deskData.js:706`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskData.js#L706), [`src/onec/intake.js:60`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/onec/intake.js#L60)
- Проверки · Прямой · другое правило · [`test/leadOrders.test.js:312`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/leadOrders.test.js#L312), [`test/exchange.test.js:636`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/exchange.test.js#L636)
- Опыт участника · Если покупатель всё согласовал, повторно сообщать те же данные не требуется. До подтверждения заказ остаётся на сайте.
- Приёмка · «Создать» сохраняет заказ. «Создать и подтвердить» фиксирует согласование и ставит в очередь 1С. Нового свободного клиента закрепляем только после создания.
- AC-46-03 · Заменить старое ожидание · [CRM-03](../plans/2026-12-28-ll-crm.md#crm-03)

### LL38-46-04

**Временный исполнитель** · §46.04 · Рабочий вариант · P0 · M12

**Не найдено** · Доступ к карточкам даётся сотрудникам отдела, а снятие роли меняет постоянное назначение. Отпуск, временный доступ по делу и возврат дел отсутствуют.

- Код · [`src/department.js:18`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/department.js#L18), [`src/staffRoles.js:78`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/staffRoles.js#L78)
- Проверки · Нет · —
- Опыт участника · Клиент продолжает обсуждение в том же заказе. Когда основной сотрудник вернётся, ему будут известны все договорённости.
- Приёмка · На период отсутствия открытые дела идут в общую очередь. Доступ даём по взятому делу. При возврате передаём незавершённое обратно, оставляем сроки и авторство.
- AC-46-04 · Добавить проверку CJM · [CRM-04](../plans/2026-12-28-ll-crm.md#crm-04)

### LL38-46-05

**Нужно исправить ошибочное действие** · §46.05 · Рабочий вариант · P0 · M12

**Частично** · Защищены повторная запись контакта и создание заказа. Главный может принять результаты сверки 1С. Нет общей процедуры исправления действий с указанием основания.

- Код · [`src/analyticsViews.js:205`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/analyticsViews.js#L205), [`src/deskData.js:694`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskData.js#L694), [`src/deskReconcile.js:108`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskReconcile.js#L108)
- Проверки · Смежный · [`test/managerClients.test.js:98`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/managerClients.test.js#L98), [`test/desk.test.js:179`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/desk.test.js#L179), [`test/deskReconcile.test.js:50`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deskReconcile.test.js#L50)
- Опыт участника · Сотрудник сообщает подтверждённый результат. Покупатель не получает чужие заметки и сообщения от нескольких менеджеров.
- Приёмка · Два нажатия не создают два дела. Главный проверяет спорную правку, фиксирует автора и основание исправления. Постоянная передача требует отдельного действия.
- AC-46-05 · Добавить проверку CJM · [CRM-05](../plans/2026-12-28-ll-crm.md#crm-05)
