# IAM-05 · Подача и продолжение заявки

[План](../../plans/2026-12-28-ll-iam.md#iam-05) · [Волна 1](../../iam.md) · [Реестр](../progress.csv)

28 декабря 2026 · Codex · `integration/ll-v2` · проверка кода `iam_review`, браузера `iam_browser`. Вход от **IAM-04**. База [f9db08f](https://github.com/golybevstanislavmol-commits/breeders-platform/commit/f9db08fa860c764320a17b2b68eb55e21488bb33), интеграция [ca50e87](https://github.com/golybevstanislavmol-commits/breeders-platform/commit/ca50e87c39b49475f6a5bf61bf5e9517f16012f8). Зависимости IAM включены в тот же коммит. Контракт CJM 38. Статус «На проверке» для пользовательской приёмки.

## Граница задачи

Разделить анкеты. Повторное открытие возвращает ту же заявку с корзиной и причиной уточнения. Оценить две одновременные отправки.

[`src/routes/v2Applications.js`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/src/routes/v2Applications.js) · [`src/services/v2/applications.js`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/src/services/v2/applications.js) · [`src/db/v2-iam.sql`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/src/db/v2-iam.sql)

Первый прогон не проходил проверку срока и возврата к карточке. Второй номер входа ошибочно требовал статуса основного.

## Результаты на синтетических данных

Для каждого критерия указаны условие и проверенное поведение на границе IAM. Повторные запросы проходят через приложение с изолированной PostgreSQL. Проверки старой версии, контроль очередей и ограничения других модулей приведены [в общем протоколе](../../iam.md).

| Требование | Условие и результат | Проверка |
| --- | --- | --- |
| [LL38-02-02](../IAM.md#ll38-02-02) · AC-02-02 | Анкета заводчика требует имя, город, породы и питомник либо допустимую ссылку. Опасная схема URL даёт 422. Непроверенный номер даёт 403. | [v2Iam.test.js L68](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2Iam.test.js#L68) |
| [LL38-02-03](../IAM.md#ll38-02-03) · AC-02-03 | Новый владелец указывает сведения о питомце и заводчике. Пропуск вида животного блокирует запись. Свободный текст не назначает получателя вознаграждения. | [v2Iam.test.js L68](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2Iam.test.js#L68) |
| [LL38-02-04](../IAM.md#ll38-02-04) · AC-02-04 | Повторные отправки сохраняют одну общую заявку. До взятия реквизиты скрыты. Взятие не закрепляет покупателя за менеджером продаж. | [v2Iam.test.js L68](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2Iam.test.js#L68) |
| [LL38-02-05](../IAM.md#ll38-02-05) · AC-02-05 | Менеджер запрашивает уточнение. Клиент исправляет город, возвращается к выбранному товару. Сохраняются прежний проверяющий, история и номер заявки. | [v2Iam.test.js L88](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2Iam.test.js#L88) |
| [LL38-02-06](../IAM.md#ll38-02-06) · AC-02-06 | Два рабочих часа от пятницы 17:00 заканчиваются в понедельник 10:00 МСК при графике 9–18. Просрочку видит главный. Дело отсутствующего принимает замена. | [v2Iam.test.js L88](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2Iam.test.js#L88), [v2Iam.test.js L171](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2Iam.test.js#L171) |
| [LL38-04-04](../IAM.md#ll38-04-04) · AC-04-04 | Владелец с анкетой на уточнении принимает действующее приглашение. Роль переходит в одобренную, вопрос закрывается, повторного членства нет. | [v2Iam.test.js L68](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2Iam.test.js#L68), [v2Invitation.test.js L200](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2Invitation.test.js#L200) |
| [LL38-43-04](../IAM.md#ll38-43-04) · AC-43-04 | Одновременные отправки оставляют одну анкету. После отказа повторная подача сохраняет прежнее решение отдельной записью. | [v2Iam.test.js L68](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2Iam.test.js#L68) |

**Ограничение.** Рабочие дни и часы задаются для новых заявок и дополнений. Нет придуманного срока по умолчанию. Календарь отпусков и возврат незавершённых дел реализуются в CRM. Проверка замещения использует тестовую запись отсутствия.

## Как повторить

После [подготовки локального окружения](../../specs/verification.md) выполнить следующую команду. Для общей проверки запустить четыре файла из протокола волны. Закрытые операции не должны создавать заказы, перемещения баллов, исходящие запросы или второе решение по одной версии.

```sh
node --test --test-concurrency=1 test/v2Iam.test.js
```

[Передача следующей задачи](../handoff.md) · [откат и границы стенда](../../iam.md)
