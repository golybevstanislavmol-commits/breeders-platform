# IAM-04 · Архив и гостевая покупка

[План](../../plans/2026-12-28-ll-iam.md#iam-04) · [Волна 1](../../iam.md) · [Реестр](../progress.csv)

28 декабря 2026 · Codex · `integration/ll-v2` · проверка кода `iam_review`, браузера `iam_browser`. Вход от **IAM-03**. База [f9db08f](https://github.com/golybevstanislavmol-commits/breeders-platform/commit/f9db08fa860c764320a17b2b68eb55e21488bb33), интеграция [ca50e87](https://github.com/golybevstanislavmol-commits/breeders-platform/commit/ca50e87c39b49475f6a5bf61bf5e9517f16012f8). Зависимости IAM включены в тот же коммит. Контракт CJM 38. Статус «На проверке» для пользовательской приёмки.

## Граница задачи

Ввести отдельное решение для однозначного покупателя и очередь на сомнение. Два совпадения не открывают ни одной карточки.

[`src/services/v2/identity.js`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/src/services/v2/identity.js) · [`src/routes/v2Identity.js`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/src/routes/v2Identity.js) · [`src/services/v2/iam.js`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/src/services/v2/iam.js)

Архивное подтверждение и восстановление прежнего кабинета проверены раздельно. До исправления старый покупатель с подтверждённым основным номером не получал ожидаемую роль.

## Результаты на синтетических данных

Для каждого критерия указаны условие и проверенное поведение на границе IAM. Повторные запросы проходят через приложение с изолированной PostgreSQL. Проверки старой версии, контроль очередей и ограничения других модулей приведены [в общем протоколе](../../iam.md).

| Требование | Условие и результат | Проверка |
| --- | --- | --- |
| [LL38-03-03](../IAM.md#ll38-03-03) · AC-03-03 | Для подтверждённого покупателя есть действующая архивная покупка. Открывается роль заводчика. При неоднозначности, служебном контакте или получателе права не выдаются. | [v2Identity.test.js L184](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2Identity.test.js#L184), [v2Identity.test.js L263](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2Identity.test.js#L263) |
| [LL38-03-04](../IAM.md#ll38-03-04) · AC-03-04 | Независимое подтверждение гостевого заказа сохраняет единственную запись клиента и менеджера. Без основания остаётся ручная проверка. | [v2Identity.test.js L204](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2Identity.test.js#L204) |

**Ограничение.** Данные синтетические. Не проводился перенос рабочей базы. Назначение свободного архивного клиента передано главному через обращение. Полный путь назначения относится к CRM.

## Как повторить

После [подготовки локального окружения](../../specs/verification.md) выполнить следующую команду. Для общей проверки запустить четыре файла из протокола волны. Закрытые операции не должны создавать заказы, перемещения баллов, исходящие запросы или второе решение по одной версии.

```sh
node --test --test-concurrency=1 test/v2Identity.test.js test/v2Iam.test.js
```

[Передача следующей задачи](../handoff.md) · [откат и границы стенда](../../iam.md)
