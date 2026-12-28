# IAM-08 · Семья и питомцы разных заводчиков

[План](../../plans/2026-12-28-ll-iam.md#iam-08) · [Волна 1](../../iam.md) · [Реестр](../progress.csv)

28 декабря 2026 · Codex · `integration/ll-v2` · проверка кода `iam_review`, браузера `iam_browser`. Вход от **IAM-07**. База [f9db08f](https://github.com/golybevstanislavmol-commits/breeders-platform/commit/f9db08fa860c764320a17b2b68eb55e21488bb33), интеграция [ca50e87](https://github.com/golybevstanislavmol-commits/breeders-platform/commit/ca50e87c39b49475f6a5bf61bf5e9517f16012f8). Зависимости IAM включены в тот же коммит. Контракт CJM 38. Статус «На проверке» для пользовательской приёмки.

## Граница задачи

Разделить связь питомца и получателя бонуса. Оспаривание разрешает главный, историю и второго получателя не раскрывать.

[`src/services/v2/invitation.js`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/src/services/v2/invitation.js) · [`src/routes/v2Invitation.js`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/src/routes/v2Invitation.js) · [`src/site.js`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/src/site.js) · [`src/photos.js`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/src/photos.js)

До исправления контакты входа подставлялись в сайт питомника, а приватная страница оставалась доступной после отказа.

## Результаты на синтетических данных

Для каждого критерия указаны условие и проверенное поведение на границе IAM. Повторные запросы проходят через приложение с изолированной PostgreSQL. Проверки старой версии, контроль очередей и ограничения других модулей приведены [в общем протоколе](../../iam.md).

| Требование | Условие и результат | Проверка |
| --- | --- | --- |
| [LL38-04-06](../IAM.md#ll38-04-06) · AC-04-06 | Один клиент связан с несколькими питомцами. Условия для себя и питомника выбираются раздельно. После отзыва роли закрываются черновики и скрытые фото. | [v2Invitation.test.js L141](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2Invitation.test.js#L141) |
| [LL38-15-01](../IAM.md#ll38-15-01) · AC-15-01 | У двух питомцев разных заводчиков один получатель потенциального вознаграждения. Начисления принадлежат дальнейшим модулям. | [v2Invitation.test.js L15](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2Invitation.test.js#L15), [v2Invitation.test.js L141](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2Invitation.test.js#L141) |
| [LL38-44-03](../IAM.md#ll38-44-03) · AC-44-03 | Заявленное название питомника сохраняется отдельно. Связь для программы возникает при подтверждении конкретного заводчика. | [v2Invitation.test.js L141](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2Invitation.test.js#L141) |
| [LL38-44-04](../IAM.md#ll38-44-04) · AC-44-04 | Другой заводчик видит принятие своего приглашения. Первый остаётся получателем. Состав, оплата семьи и информация о другом получателе не передаются. | [v2Invitation.test.js L141](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2Invitation.test.js#L141) |
| [LL38-44-05](../IAM.md#ll38-44-05) · AC-44-05 | Главный менеджер разрешает спор с основанием. Обычному менеджеру отказано. История решения сохраняется. Финансовые корректировки отложены до ведения начислений. | [v2Invitation.test.js L141](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2Invitation.test.js#L141) |

**Ограничение.** Учитывается право на вознаграждение. Финансового события пока нет. Привязка сама по себе не повод начислять баллы. Для неопубликованного питомника допускается нейтральная подпись.

## Как повторить

После [подготовки локального окружения](../../specs/verification.md) выполнить следующую команду. Для общей проверки запустить четыре файла из протокола волны. Закрытые операции не должны создавать заказы, перемещения баллов, исходящие запросы или второе решение по одной версии.

```sh
node --test --test-concurrency=1 test/v2Invitation.test.js test/v2Iam.test.js
```

[Передача следующей задачи](../handoff.md) · [откат и границы стенда](../../iam.md)
