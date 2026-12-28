# IAM-07 · Погашение ссылки

[План](../../plans/2026-12-28-ll-iam.md#iam-07) · [Волна 1](../../iam.md) · [Реестр](../progress.csv)

28 декабря 2026 · Codex · `integration/ll-v2` · проверка кода `iam_review`, браузера `iam_browser`. Вход от **IAM-06**. База [f9db08f](https://github.com/golybevstanislavmol-commits/breeders-platform/commit/f9db08fa860c764320a17b2b68eb55e21488bb33), интеграция [ca50e87](https://github.com/golybevstanislavmol-commits/breeders-platform/commit/ca50e87c39b49475f6a5bf61bf5e9517f16012f8). Зависимости IAM включены в тот же коммит. Контракт CJM 38. Статус «На проверке» для пользовательской приёмки.

## Граница задачи

Предпросмотр не тратит приглашение. Проверить истечение, отзыв и гонку двух подтверждений с разными сессиями.

[`src/routes/v2Invitation.js`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/src/routes/v2Invitation.js) · [`src/services/v2/invitation.js`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/src/services/v2/invitation.js) · [`src/db/v2-invitation.sql`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/src/db/v2-invitation.sql) · [`src/breedingViews.js`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/src/breedingViews.js)

Сначала первый переход после принятия открывал карточку питомца вместо каталога с нужной фасовкой.

## Результаты на синтетических данных

Для каждого критерия указаны условие и проверенное поведение на границе IAM. Повторные запросы проходят через приложение с изолированной PostgreSQL. Проверки старой версии, контроль очередей и ограничения других модулей приведены [в общем протоколе](../../iam.md).

| Требование | Условие и результат | Проверка |
| --- | --- | --- |
| [LL38-04-01](../IAM.md#ll38-04-01) · AC-04-01 | Заводчик создаёт приглашение из отдельной формы или привязывает малыша. Можно отозвать действующую ссылку до принятия. | [v2Invitation.test.js L70](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2Invitation.test.js#L70) |
| [LL38-04-02](../IAM.md#ll38-04-02) · AC-04-02 | После подтверждения телефона и явного принятия семья видит каталог. Для рекомендованного артикула проверяются связь, группа и доступность. | [v2Invitation.test.js L70](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2Invitation.test.js#L70), [v2Invitation.test.js L200](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2Invitation.test.js#L200) |
| [LL38-04-03](../IAM.md#ll38-04-03) · AC-04-03 | Просроченная, отозванная, подменённая и собственная ссылки не дают права входа. Другой семье не показываются данные принятого приглашения. | [v2Invitation.test.js L116](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2Invitation.test.js#L116) |
| [LL38-44-01](../IAM.md#ll38-44-01) · AC-44-01 | Просмотр в мессенджере не расходует ссылку со сроком 14 дней. Два получателя одновременно подтверждают, только один получает право. | [v2Invitation.test.js L7](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2Invitation.test.js#L7), [v2Invitation.test.js L70](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2Invitation.test.js#L70) |
| [LL38-44-02](../IAM.md#ll38-44-02) · AC-44-02 | Подтверждение другого пользователя и просроченный код не подходят. Успешное принятие привязано к номеру и версии доступа текущего кабинета. | [v2Invitation.test.js L70](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2Invitation.test.js#L70), [v2Invitation.test.js L116](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2Invitation.test.js#L116) |

**Ограничение.** Приглашение передаёт заводчик самостоятельно. Баллы и отгрузка не вызываются этим обработчиком.

## Как повторить

После [подготовки локального окружения](../../specs/verification.md) выполнить следующую команду. Для общей проверки запустить четыре файла из протокола волны. Закрытые операции не должны создавать заказы, перемещения баллов, исходящие запросы или второе решение по одной версии.

```sh
node --test --test-concurrency=1 test/v2Invitation.test.js
```

[Передача следующей задачи](../handoff.md) · [откат и границы стенда](../../iam.md)
