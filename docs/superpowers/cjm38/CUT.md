# CUT · Совместная проверка и откат

[Начало](../README.md) · [План](../plans/2026-12-28-ll-cut.md) · [Все требования](requirements.csv) · [Как читать](README.md)

Протокол контрольной сборки, доказательство восстановления и перечень разрешений.

Сценариев с этим основным модулем — 1. Код и тесты привязаны к `b550e71`. Учитывайте обе части приёмки и результат каждой связанной задачи.

### LL38-61-05

**Ошибка в новой настройке** · §61.05 · Рабочий вариант · P1 · M12 / M15

**Частично** · Акцию можно приостановить, действующий заказ сохраняет расчёт. Версия защищает запись от конфликта, но не восстанавливает прошлые правила и не формирует очередь исправлений.

- Код · [`src/routes/admin/productOffers.js:234`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/admin/productOffers.js#L234), [`src/routes/admin/productOffers.js:256`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/routes/admin/productOffers.js#L256), [`src/deskEdit.js:233`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/src/deskEdit.js#L233)
- Проверки · Смежный · [`test/adminProductOffers.test.js:6`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/adminProductOffers.test.js#L6), [`test/deskProductOffers.test.js:64`](https://github.com/golybevstanislavmol-commits/breeders-platform/blob/b550e710af310a0d8d9039a30b4a6790d82426f5/test/deskProductOffers.test.js#L64)
- Опыт участника · У действующего заказа сохраняются номер и расчёт. Если меняется обещанное клиенту условие, менеджер сообщает и согласует решение.
- Приёмка · Отключаем ошибочную версию для новых заказов и возвращаем последнюю проверенную. Затронутые покупки сверяем по списку, исправления фиксируем отдельно.
- AC-61-05 · Добавить проверку CJM · [CUT-01](../plans/2026-12-28-ll-cut.md#cut-01)
