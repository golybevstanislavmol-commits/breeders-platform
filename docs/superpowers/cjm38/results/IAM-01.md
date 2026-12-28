# IAM-01 · Входные маршруты

[План](../../plans/2026-12-28-ll-iam.md#iam-01) · [Волна 1](../../iam.md) · [Реестр](../progress.csv)

28 декабря 2026 · Codex · `integration/ll-v2` · проверка кода `iam_review`, браузера `iam_browser`. Вход от **ISO-05**. База [f9db08f](https://github.com/golybevstanislavmol-commits/breeders-platform/commit/f9db08fa860c764320a17b2b68eb55e21488bb33), интеграция [ca50e87](https://github.com/golybevstanislavmol-commits/breeders-platform/commit/ca50e87c39b49475f6a5bf61bf5e9517f16012f8). Зависимости IAM включены в тот же коммит. Контракт CJM 38. Статус «На проверке» для пользовательской приёмки.

## Граница задачи

Дать выбор заявки, приглашения и входа. Сохранить безопасную цель, проверить прямой URL, подсказки и отсутствие данных каталога в HTML.

[`src/routes/v2.js`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/src/routes/v2.js) · [`src/clubViews.js`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/src/clubViews.js) · [`src/http/clubAccess.js`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/src/http/clubAccess.js) · [`src/http/pages.js`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/src/http/pages.js) · [`src/siteViews.js`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/src/siteViews.js) · [`public/club.css`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/public/club.css)

В старой версии отсутствовали самостоятельные входные пути. До исправления ссылка регистрации из формы входа давала 403, а для акции не было обработчика.

## Результаты на синтетических данных

Для каждого критерия указаны условие и проверенное поведение на границе IAM. Повторные запросы проходят через приложение с изолированной PostgreSQL. Проверки старой версии, контроль очередей и ограничения других модулей приведены [в общем протоколе](../../iam.md).

| Требование | Условие и результат | Проверка |
| --- | --- | --- |
| [LL38-01-01](../IAM.md#ll38-01-01) · AC-01-01 | Гость открывает главную. Доступны вход, два пути вступления, прежние покупки и помощь. Вход в магазин закрыт. | [v2Iam.test.js L11](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2Iam.test.js#L11) |
| [LL38-01-02](../IAM.md#ll38-01-02) · AC-01-02 | Гость открывает правила или задаёт вопрос. Разъяснение условий не создаёт членство или заявку. | [v2Iam.test.js L11](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2Iam.test.js#L11) |
| [LL38-01-03](../IAM.md#ll38-01-03) · AC-01-03 | Переход к товару либо акции до входа. Допустим только внутренний числовой адрес. Условия акции проверяются заново. Просроченное предложение скрыто, повторный вход ведёт в каталог. | [v2Iam.test.js L11](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2Iam.test.js#L11), [v2Iam.test.js L138](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2Iam.test.js#L138) |
| [LL38-01-04](../IAM.md#ll38-01-04) · AC-01-04 | Страница семьи предлагает приглашение и самостоятельную заявку. На странице обращения в питомник есть отдельная ссылка в клуб. Создание членства через общий запрос недоступно. | [v2Iam.test.js L11](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2Iam.test.js#L11) |

**Ограничение.** Временная проверка акций по существующим предложениям заводчика. Для владельца список акций пуст до реализации правил групп. Сценарий публичной анкеты питомника проверен по коду и раздельным маршрутам, полноценный публичный домен закрыт.

## Как повторить

После [подготовки локального окружения](../../specs/verification.md) выполнить следующую команду. Для общей проверки запустить четыре файла из протокола волны. Закрытые операции не должны создавать заказы, перемещения баллов, исходящие запросы или второе решение по одной версии.

```sh
node --test --test-concurrency=1 test/v2Iam.test.js
```

[Передача следующей задачи](../handoff.md) · [откат и границы стенда](../../iam.md)
