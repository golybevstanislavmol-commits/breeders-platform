# IAM-06 · Права ожидающего и одобренного

[План](../../plans/2026-12-28-ll-iam.md#iam-06) · [Волна 1](../../iam.md) · [Реестр](../progress.csv)

28 декабря 2026 · Codex · `integration/ll-v2` · проверка кода `iam_review`, браузера `iam_browser`. Вход от **IAM-05**. База [f9db08f](https://github.com/golybevstanislavmol-commits/breeders-platform/commit/f9db08fa860c764320a17b2b68eb55e21488bb33), интеграция [ca50e87](https://github.com/golybevstanislavmol-commits/breeders-platform/commit/ca50e87c39b49475f6a5bf61bf5e9517f16012f8). Зависимости IAM включены в тот же коммит. Контракт CJM 38. Статус «На проверке» для пользовательской приёмки.

## Граница задачи

Цены и операции выдавать по активной группе. Проверить прямые GET, POST, старую сессию после отказа и смену роли в двух вкладках.

[`src/routes/v2Shop.js`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/src/routes/v2Shop.js) · [`src/services/v2/iamShop.js`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/src/services/v2/iamShop.js) · [`src/v2ShopViews.js`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/src/v2ShopViews.js) · [`public/iamShop.js`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/public/iamShop.js) · [`public/iamShop.css`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/public/iamShop.css) · [`src/services/v2/membership.js`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/src/services/v2/membership.js)

До доработки проверка выявила свободный текст с ценой в карточке и старые формы, пригодные для другой сессии.

## Результаты на синтетических данных

Для каждого критерия указаны условие и проверенное поведение на границе IAM. Повторные запросы проходят через приложение с изолированной PostgreSQL. Проверки старой версии, контроль очередей и ограничения других модулей приведены [в общем протоколе](../../iam.md).

| Требование | Условие и результат | Проверка |
| --- | --- | --- |
| [LL38-02-07](../IAM.md#ll38-02-07) · AC-02-07 | Два одновременных решения дают один успех, один конфликт и одну запись уведомления. Чат имеет приоритет, иначе выбран канал СМС. | [v2Iam.test.js L118](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2Iam.test.js#L118), [v2IamShop.test.js L92](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2IamShop.test.js#L92) |
| [LL38-02-08](../IAM.md#ll38-02-08) · AC-02-08 | При отказе видна причина для клиента, внутренняя запись закрыта. Старые формы не меняют корзину. Исправление открывает новую проверку той же заявки. | [v2Iam.test.js L118](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2Iam.test.js#L118), [v2IamShop.test.js L156](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2IamShop.test.js#L156) |
| [LL38-05-01](../IAM.md#ll38-05-01) · AC-05-01 | Ожидающий открывает карточку, фильтры, подсказки, пагинацию и корзину. В ответах нет цены, скидки или расчёта баллов. | [v2IamShop.test.js L45](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2IamShop.test.js#L45) |
| [LL38-05-04](../IAM.md#ll38-05-04) · AC-05-04 | После одобрения и возвращения кабинет открывает доступ к каталогу. Повторное решение не создаёт новое сообщение. | [v2Iam.test.js L118](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2Iam.test.js#L118) |
| [LL38-05-05](../IAM.md#ll38-05-05) · AC-05-05 | Открытая вкладка получает новую версию доступа. После одобрения видны цены и прежняя фасовка с сохранённым количеством. | [v2Iam.test.js L118](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2Iam.test.js#L118), [v2IamShop.test.js L92](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2IamShop.test.js#L92) |
| [LL38-33-01](../IAM.md#ll38-33-01) · AC-33-01 | Гость не получает витрину. На проверке видны товары без цен. Одобренный владелец без своей цены видит предложение уточнить её, цена другой группы закрыта. | [v2Iam.test.js L118](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2Iam.test.js#L118), [v2IamShop.test.js L45](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2IamShop.test.js#L45) |
| [LL38-43-05](../IAM.md#ll38-43-05) · AC-43-05 | Две группы и два клиента с одинаковой ролью имеют независимые корзины. После смены роли или входа в другую сессию прежние формы отклоняются. | [v2Iam.test.js L49](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2Iam.test.js#L49), [v2IamShop.test.js L74](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2IamShop.test.js#L74), [v2IamShop.test.js L113](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2IamShop.test.js#L113), [v2IamShop.test.js L167](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2IamShop.test.js#L167) |

**Ограничение.** Магазин использует демонстрационные данные. Выбор уведомления сохраняется локально. Отправка заказа, реальная рассылка и списание баллов не включены.

## Как повторить

После [подготовки локального окружения](../../specs/verification.md) выполнить следующую команду. Для общей проверки запустить четыре файла из протокола волны. Закрытые операции не должны создавать заказы, перемещения баллов, исходящие запросы или второе решение по одной версии.

```sh
node --test --test-concurrency=1 test/v2IamShop.test.js test/v2Iam.test.js
```

[Передача следующей задачи](../handoff.md) · [откат и границы стенда](../../iam.md)
