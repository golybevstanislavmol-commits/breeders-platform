# Как устроено приложение

[К документации](../README.md) · [Все маршруты](routes.md) · [План выпуска](release.md)

Проект собран как модульный монолит. Один процесс обслуживает HTTP и запускает фоновые задачи. У модулей общая база. Корзина, заказ, баллы и адрес могут обновляться в одной транзакции. Сохранение документа в 1С имеет отдельный жизненный цикл через очередь.

```mermaid
flowchart TD
  Start[server.js] --> App[app.js и HTTP]
  Start --> Migrate[db.js и bootstrap.js]
  Start --> Jobs[jobs.js]
  App --> Routes[Маршруты и проверки доступа]
  Routes --> Club[Клуб и питомники]
  Routes --> Shop[Магазин и кабинет]
  Routes --> Desk[Менеджер и администратор]
  Shop --> Place[Оформление заказа]
  Desk --> Flow[Статусы и баллы]
  Flow --> Queue[Очередь ut_orders]
  Jobs --> Queue
  Jobs --> Import[Импорт каталога и аналитика]
  Queue --> UT[1С УТ]
  Import --> UT
  Import --> Feed[XML и S3]
  Club --> PG[(PostgreSQL)]
  Place --> PG
  Flow --> PG
  Import --> PG
  Queue --> PG
```

## Точка входа

1. [server.js](../src/server.js) создаёт приложение, выполняет `migrate()` и `ensureAdmin()`, открывает порт и запускает задачи. В тестах можно собрать HTTP-приложение через `createApp()` отдельно, без запуска сервера и миграций.
2. [app.js](../src/app.js) обрабатывает основной домен и поддомены питомников, формы и статику. Фотографии каталога выдаются до чтения сессии. Затем идут сессия PostgreSQL, проверка источника запроса, загрузка пользователя, маршруты и общий обработчик ошибок.
3. [routes/index.js](../src/routes/index.js) и [routes/admin/index.js](../src/routes/admin/index.js) задают порядок подключения разделов. Общие проверки `auth` и `admin` лежат в [http/access.js](../src/http/access.js). Доступ к конкретному заказу, питомнику или контакту проверяет его обработчик. У менеджера дополнительно проверяются роль, версия сеанса и назначение.
4. [jobs.js](../src/jobs.js) собирает планировщики и разовые задания. Список условий и интервалов есть в [эксплуатации](operations.md). Перед запуском второго экземпляра нужно проверить повторную обработку задач.

## Куда вносить изменения

Все короткие пути в таблице отсчитываются от `src/`.

| Зона | Обработчики | Данные и правила | Интерфейс |
|---|---|---|---|
| Вход, профиль, приглашения | `routes/public.js`, `routes/auth.js`, `routes/account.js`, `routes/club.js` | `input.js`, `authSecurity.js`, `password.js`, `http/origin.js`, `http/access.js`, `phones.js`, `points.js`, `bootstrap.js` | `views.js`, `http/pages.js` |
| Сайт питомника | `site.js`, `breeding.js` | `kennelData.js`, `calendar.js`, `photos.js` | `siteViews.js`, `breedingViews.js` |
| Telegram и уведомления | `tgapp.js`, `telegram.js` | `notify.js`, настройки в `users` | `public/tg.js` и `public/tgstart.js` от корня репозитория |
| Каталог и поиск | `routes/shop.js`, `routes/admin/products.js`, `desk.js` | `services/productSearch.js`, `services/storefront.js`, `feed.js`, `catalog.js`, `search.js`, `cities.js`, `warehouseLabel.js` | `shopViews.js` |
| Фото товаров | `app.js` | `catalogImages.js`, `catalogStorage.js` | `shopViews.js`, `public/shop.js` от корня |
| Корзина и покупка | `routes/cart.js`, `routes/checkout.js` | `services/cart.js`, `services/addresses.js`, `services/checkoutConfig.js`, `services/placeOrder.js`, `money.js` | `checkout.js` |
| Работа сотрудника | `manager.js`, `desk.js`, `routes/admin/orders.js` | `deskData.js`, `orderFlow.js`, `points.js` | `deskForm.js`, `adminViews.js` |
| Администрирование клуба | `routes/admin/users.js`, `transfer.js`, `moderation.js`, `loyalty.js`, `export.js` в той же папке | `http/admin.js`, `points.js` | `adminViews.js` |
| Тексты СМС | `routes/admin/sms.js` | `smsTemplates.js`, `phones.js`, `authSecurity.js`, общая проверка `public/smsText.js` | `public/smsEditor.js`, `public/smsEditor.css` |
| [Логистика](delivery.md) | `delivery/routes.js` | `delivery/config.js`, `delivery/geo.js`, `delivery/engine.js`, `delivery/ticket.js`, `delivery/runs.js` | `delivery/adminView.js`, `public/deliveryAdmin.js`, `public/deliveryMap.js`, `public/deliveryCheckout.js` |
| Аналитика и задачи | `analyticsViews.js`, `manager.js` | `analytics.js`, `productInsights.js`, `onec/archive.js` | `analyticsViews.js` |
| Интеграция УТ | `routes/admin/onec.js`, `onec/directory.js`, `onec/exchangeAdmin.js` | [Карта файлов 1С](onec.md) | Симулятор, таблицы и журнал в `/admin/onec` |
| База и настройки | `db.js`, `config.js` | `db/transaction.js`, [схема и миграции](data.md) | Проверки в `scripts/check-release.js` |

## Правила изменения проекта

- Новый маршрут подключайте в модуле своего раздела. Узкие адреса регистрируйте до параметризованных. Например, `/manager/orders` должен обрабатываться раньше `/manager/:key`. Сверяйте порядок и роли по [карте](routes.md).
- В маршруте оставляйте разбор HTTP, проверку прав, вызов операции и ответ. Общие бизнес-правила выносите в сервисы с явными аргументами. Например, `placeOrder` получает данные формы и пользователя без `req` и `res`. `orderFlow.change` обслуживает и рабочее место, и список заказов администратора.
- Для группы записей используйте `inTx` и передавайте один `db` во все вложенные запросы. Внешние вызовы после записи должны переживать обрыв и повтор. На границе с 1С проверяйте идентификатор ранее созданного документа.
- Для HTML используйте `html` из `html.js`. Функция `raw` пропускает строку без экранирования. Для новых скриптов и стилей учитывайте версию URL в шаблоне и правила `public/sw.js`.
- Для правок схемы задайте явный порядок в `db.js`, проверьте новую и уже заполненную базу. Для новых настроек обновите [справочник](operations.md) и проверку параметров.
- При изменении раздела обновляйте его документ, сценарии приёмки и тесты. Пересоберите карту маршрутов командой `npm run routes`.

## Что пока связано напрямую

`site.js`, `breeding.js`, `desk.js` и `analyticsViews.js` регистрируют обработчики и содержат часть запросов или разметки. `checkout.js` совмещает разбор формы, расчёт доставки и представление. `views.js` и `adminViews.js` остаются общими шаблонами. В `onec/audit.js` рабочий GET-клиент соседствует с диагностикой. Дальнейшее разделение разумно вести по одному пользовательскому сценарию с тестами на границах. Перенос файлов сам по себе не устраняет [риски выпуска](release.md).
