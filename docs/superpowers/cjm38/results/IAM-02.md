# IAM-02 · СМС и восстановление

[План](../../plans/2026-12-28-ll-iam.md#iam-02) · [Волна 1](../../iam.md) · [Реестр](../progress.csv)

28 декабря 2026 · Codex · `integration/ll-v2` · проверка кода `iam_review`, браузера `iam_browser`. Вход от **IAM-01**. База [f9db08f](https://github.com/golybevstanislavmol-commits/breeders-platform/commit/f9db08fa860c764320a17b2b68eb55e21488bb33), интеграция [ca50e87](https://github.com/golybevstanislavmol-commits/breeders-platform/commit/ca50e87c39b49475f6a5bf61bf5e9517f16012f8). Зависимости IAM включены в тот же коммит. Контракт CJM 38. Статус «На проверке» для пользовательской приёмки.

## Граница задачи

Проверить одноразовость и срок кода, повторную выдачу, смену номера и отзыв сессии. Не связывать архив только по получателю.

[`src/routes/v2Identity.js`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/src/routes/v2Identity.js) · [`src/services/v2/identityOtp.js`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/src/services/v2/identityOtp.js) · [`src/services/v2/identity.js`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/src/services/v2/identity.js) · [`src/db/v2-identity.sql`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/src/db/v2-identity.sql) · [`src/routes/auth.js`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/src/routes/auth.js)

До добавления модуля отсутствовал изолированный маршрут. При повторном ревью проверка профиля с новым номером обнаружила недостаточную привязку подтверждения.

## Результаты на синтетических данных

Для каждого критерия указаны условие и проверенное поведение на границе IAM. Повторные запросы проходят через приложение с изолированной PostgreSQL. Проверки старой версии, контроль очередей и ограничения других модулей приведены [в общем протоколе](../../iam.md).

| Требование | Условие и результат | Проверка |
| --- | --- | --- |
| [LL38-02-01](../IAM.md#ll38-02-01) · AC-02-01 | После подтверждения синтетического телефона конкурирующие завершения регистрации создают один кабинет. До ввода кода ответы нейтральны. | [v2Identity.test.js L69](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2Identity.test.js#L69), [v2Identity.test.js L330](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2Identity.test.js#L330) |
| [LL38-03-02](../IAM.md#ll38-03-02) · AC-03-02 | После правильного кода существующий кабинет требует пароль. Смена телефона или версии доступа делает старое подтверждение непригодным. | [v2Identity.test.js L90](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2Identity.test.js#L90), [v2Identity.test.js L250](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2Identity.test.js#L250) |
| [LL38-03-05](../IAM.md#ll38-03-05) · AC-03-05 | Сброс пароля возможен по подтверждённому номеру входа. Другой сеанс теряет доступ. Входной номер может отличаться от основного для подачи заявки. | [v2Identity.test.js L143](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2Identity.test.js#L143) |
| [LL38-43-01](../IAM.md#ll38-43-01) · AC-43-01 | Повторная выдача отменяет старый код. Проверены пять минут, пять ошибок, пауза 15 минут, повторная отправка и исправление номера. | [v2Identity.test.js L100](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2Identity.test.js#L100) |
| [LL38-43-02](../IAM.md#ll38-43-02) · AC-43-02 | Смена требует подтверждения старого и нового номеров. При утрате старого проверяется прежний дополнительный канал у главного менеджера. Другие сеансы закрываются. | [v2Identity.test.js L126](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2Identity.test.js#L126), [v2Identity.test.js L228](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2Identity.test.js#L228) |
| [LL38-43-03](../IAM.md#ll38-43-03) · AC-43-03 | Спор о владельце блокирует прежний вход до решения. Новый участник не наследует данные старого кабинета. | [v2Identity.test.js L156](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/ca50e87c39b49475f6a5bf61bf5e9517f16012f8/test/v2Identity.test.js#L156) |

**Ограничение.** Тестовый транспорт. Код виден только администратору стенда. Для реальной доставки нужны отдельные разрешение, адаптер и проверка провайдера.

## Как повторить

После [подготовки локального окружения](../../specs/verification.md) выполнить следующую команду. Для общей проверки запустить четыре файла из протокола волны. Закрытые операции не должны создавать заказы, перемещения баллов, исходящие запросы или второе решение по одной версии.

```sh
node --test --test-concurrency=1 test/v2Identity.test.js
```

[Передача следующей задачи](../handoff.md) · [откат и границы стенда](../../iam.md)
