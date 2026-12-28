# Backend / frontend map SlotGo (dev)

Актуальная карта модулей и основных API-контуров ветки dev. Она описывает приложение целиком, а не отдельную линию GreenSMS. Точные схемы запросов и проверку маршрутов следует сверять с исходниками server/routes.ts и соответствующим серверным модулем.

## 1. Публичный сайт и авторизация

| Контур | Клиент | Сервер / назначение |
|---|---|---|
| Публичные настройки и тарифы | Site.tsx, Landing.tsx, Rates.tsx | GET /api/site, GET /api/plans |
| Вход суперадминистратора | main.tsx, Admin.tsx | /api/platform/*, /api/admin/* |
| Регистрация/вход владельца, Yandex ID | Owner.tsx | server/owners.ts, server/recovery.ts, OAuth callbacks |
| Подтверждение email и восстановление | Owner.tsx, почтовая ссылка | server/owners.ts, server/recovery.ts |
| Кабинет сотрудника | Workspace.tsx | /api/staff/*, server/workspace.ts |

## 2. Рабочее пространство владельца

| Функция | Клиент | Серверный модуль / API-контур |
|---|---|---|
| Календарь, создание, перенос и отмена записи | App.tsx | server/owners.ts, /api/private/calendar, /api/private/visits* |
| Статус посещения | Clients.tsx | server/owners.ts, переходы arrived → completed и no_show |
| Услуги, прайс, исполнители | Services.tsx | server/owners.ts, тарифные проверки |
| Сотрудники, приглашения, пароли, аватары | Owner.tsx, Workspace.tsx | server/workspace.ts, server/owners.ts |
| Филиалы и рабочие ресурсы | Workspace.tsx | server/workspace.ts |
| Онлайн-запись, slug и QR | Booking.tsx, QrDesigner.tsx | server/owners.ts, /api/book/:slug* |
| Отчёты и QR-аналитика | Workspace.tsx | server/owners.ts, /api/private/report, /api/private/qr-analytics |

## 3. CRM и лояльность

| Функция | Клиент | Серверный модуль / API-контур |
|---|---|---|
| Карточки клиентов, поиск и пагинация | Clients.tsx | server/client-crm.ts, /api/private/clients* |
| Заметки, предпочтения, история записей | Clients.tsx | server/client-crm.ts, события client_events |
| Категории, метки и сегменты | Clients.tsx | server/client-crm.ts |
| Хронология каналов и статусы доставки | Clients.tsx | server/client-interactions.ts и интеграционные callback/worker |
| Импорт и экспорт CSV/XLSX | Clients.tsx | server/client-crm-transfer.ts |
| OTP и клиентская история | публичная форма / клиентская история | server/client-otp.ts, server/sms-provider.ts |
| Баллы, уровни, скидки, промокоды, абонементы и сертификаты | Loyalty.tsx, Booking.tsx | server/client-loyalty.ts |
| Жизненный цикл посещения | Clients.tsx | server/owners.ts; серверная проверка времени, последовательности, конечных статусов и идемпотентности |
| Аналитика клиентов и кампаний | отчёты | аналитические маршруты в server/owners.ts и CRM-модулях; определения показателей в docs/REPORTS.md |

Все CRM API должны проверять CRM entitlement и ограничивать выборки ID организации из серверной сессии. Номер телефона — ключ клиентской карточки внутри организации; email не является обязательным полем. Платежи клиентов компаний в CRM не входят.

## 4. Тарифы, баланс и платежи SlotGo

| Функция | Клиент | Сервер |
|---|---|---|
| Тарифы и опции | Rates.tsx, Admin.tsx | server/plans.ts |
| Баланс, история, смена тарифа | Owner.tsx | server/billing.ts, server/owners.ts |
| YooKassa: пополнение баланса организации | YooKassaTopup.tsx, YooKassaAdmin.tsx | server/yookassa.ts, webhook + API verification |
| CEO и SEO | Ceo.tsx | server/ceo.ts, SEO resources и Яндекс Вебмастер/Метрика |

YooKassa принимает платежи организации за услуги платформы SlotGo. Это не checkout для конечных клиентов организаций.

## 5. Уведомления и внешние интеграции

| Интеграция | UI | Серверные модули |
|---|---|---|
| GreenSMS (SMS, Viber, WhatsApp, HLR, звонки, аналитика, расходы) | GreenSmsSettings.tsx, Admin.tsx | server/greensms*.ts, notification-outbox.ts |
| SMTP / Haskimail | Admin.tsx | server/mail.ts, server/haskimail-request.ts |
| Telegram | Owner.tsx, Workspace.tsx, Admin.tsx | server/telegram.ts |
| MAX | MaxOwnerSettings.tsx, MaxAdminSettings.tsx | server/max.ts, server/max-delivery.ts |
| Web Push | PushSettings.tsx | server/push.ts |
| Шаблоны сообщений | MessageTemplates.tsx | server/message-templates.ts |

Callback/webhook handlers и фоновые workers не являются пользовательскими формами. Их результаты отображаются в журналах, статусах и диагностических панелях соответствующих интеграций.

## 6. Диагностика, хранение и безопасность

- server/diagnostics*.ts и client/src/Diagnostics.tsx — сетевые проверки и история диагностики.
- server/secret-storage.ts — шифрование секретов; ключ приложения должен храниться на постоянном томе.
- server/storage.ts — SQLite и базовые таблицы.
- server/middleware/* — безопасность, rate limiting и логирование.
- server/static.ts — статические ресурсы и публичная справка.
- client/src/Help.tsx — интерактивная справка; Markdown-гайды публикуются из client/public/docs/.

## 7. Тестовое покрытие

Основные тесты сгруппированы по функциональным областям:
- tests/client-crm*.test.ts, tests/client-analytics.test.ts, tests/client-loyalty.test.ts;
- tests/booking-reliability.test.ts, tests/plans-entitlements.test.ts;
- tests/greensms*.test.ts, tests/haskimail*.test.ts;
- tests/max*.test.ts, tests/telegram.test.ts, tests/push.test.ts;
- tests/yookassa.test.ts, tests/yandex-profile.test.ts;
- tests/e2e/frontend.test.ts, tests/help-docs.test.ts.

## 8. Правила актуализации карты

Для каждого нового API-контура укажите: роль/владельца данных, клиентский экран либо причину отсутствия экрана, тарифное право, tenant isolation, тест и соответствующую пользовательскую документацию. При изменениях синхронизируйте README.md, FLOWS.md, CHANGELOG.md и этот файл.