# IAM-03 · Существующие профили и переключение

[План](../../plans/2026-12-28-ll-iam.md#iam-03) · [Волна 1](../../iam.md) · [Реестр](../progress.csv)

28 декабря 2026 · Codex · `integration/ll-v2` · проверка кода `iam_review`, браузера `iam_browser`. Вход от **IAM-02**. База [f9db08f](https://github.com/golybevstanislavmol-commits/breeders-platform/commit/f9db08fa860c764320a17b2b68eb55e21488bb33), интеграция [ca50e87](https://github.com/golybevstanislavmol-commits/breeders-platform/commit/ca50e87c39b49475f6a5bf61bf5e9517f16012f8). Зависимости IAM включены в тот же коммит. Контракт CJM 38. Статус «На проверке» для пользовательской приёмки.

## Граница задачи

Сопоставить старые роли без автоматического повышения. Отделить активную группу от полномочий сотрудника, корзины по группам и версии сессии. Прямой POST с чужой группой запрещён.

[`src/services/v2/iam.js`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/src/services/v2/iam.js) · [`src/http/clubAccess.js`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/src/http/clubAccess.js) · [`src/services/v2/iamShop.js`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/src/services/v2/iamShop.js) · [`src/db/v2-iam.sql`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/src/db/v2-iam.sql) · [`src/db/v2-shop.sql`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/src/db/v2-shop.sql)

До исправления повторный POST анкеты мог вернуть предыдущую группу. Стала обязательной сверка контекста корзины с текущим сеансом.

## Результаты на синтетических данных

Для каждого критерия указаны условие и проверенное поведение на границе IAM. Повторные запросы проходят через приложение с изолированной PostgreSQL. Проверки старой версии, контроль очередей и ограничения других модулей приведены [в общем протоколе](../../iam.md).

| Требование | Условие и результат | Проверка |
| --- | --- | --- |
| [LL38-43-05](../IAM.md#ll38-43-05) · AC-43-05 | Две группы и два клиента с одинаковой ролью имеют независимые корзины. После смены роли или входа в другую сессию прежние формы отклоняются. | [v2Iam.test.js L49](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2Iam.test.js#L49), [v2IamShop.test.js L74](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2IamShop.test.js#L74), [v2IamShop.test.js L113](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2IamShop.test.js#L113), [v2IamShop.test.js L167](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2IamShop.test.js#L167) |

**Ограничение.** Доступ определяется членством и активной ролью. Решения по конкретным объектам менеджера продолжит CRM. Само наличие старого поля role не подтверждает покупку.

## Как повторить

После [подготовки локального окружения](../../specs/verification.md) выполнить следующую команду. Для общей проверки запустить четыре файла из протокола волны. Закрытые операции не должны создавать заказы, перемещения баллов, исходящие запросы или второе решение по одной версии.

```sh
node --test --test-concurrency=1 test/v2Iam.test.js test/v2IamShop.test.js
```

[Передача следующей задачи](../handoff.md) · [откат и границы стенда](../../iam.md)
