## 2026-12-26 — GreenSMS, этап 4: статусы и аналитика

- Добавлены защищённые API аналитики за 7, 30 и 90 дней для суперадминистратора и владельца организации.
- Реализованы агрегаты по статусам, событиям, источнику оплаты и ежедневной динамике; процент доставки рассчитывается только по сообщениям с финальным статусом.
- Добавлена изоляция аналитики по account: владелец не получает показатели других организаций.
- В панели суперадминистратора и кабинете владельца добавлены сводные метрики, разбивка по событиям и таблица динамики.
- Добавлены тесты подсчётов, временного периода и изоляции организаций.

## GreenSMS — этап 3: настройки событий и тестовая отправка

- Добавлено независимое управление SMS-событиями организации: новая запись, изменение/перенос, отмена, напоминание за 24 часа и за 2 часа. Для существующих организаций все события включены по умолчанию.
- Сервер проверяет настройки событий перед постановкой задания в очередь; параметры одной организации не влияют на другие.
- Добавлена тестовая отправка реального SMS для суперадминистратора и владельца. Отправка использует строго выбранный аккаунт, проверяет телефон и текст и возвращает идентификатор запроса GreenSMS.
- В интерфейсе явно указано, что тестовое SMS является платным сообщением, а принятие провайдером не гарантирует доставку.
- Добавлены регрессионные проверки управления событиями и отправки тестового SMS.
- Обновлены README.md, FLOWS.md и docs/GREENSMS.md.

## GreenSMS — этап 2: надёжность SMS-уведомлений

- Планировщик напоминаний больше не зависит от узкого десятиминутного окна: после восстановления сервера пропущенное напоминание за 24 часа ставится в очередь, пока до визита остаётся более 3 часов; в последние 2 часа используется соответствующее короткое напоминание, которое не отправляется за 15 минут или менее до визита.
- Просроченные напоминания после начала визита не создаются.
- При переносе или отмене записи ожидающие напоминания переводятся в статус `cancelled`, чтобы клиент не получил устаревшее время визита.
- В журналах суперадминистратора и владельца статус `cancelled` отображается как «Отменено».
- Добавлены проверки восстановления планировщика после пропуска окна, постановки обоих типов напоминаний и снятия ожидающих напоминаний при изменении записи.

## В разработке — гибридная интеграция GreenSMS

- Создана ветка `feature/greensms-hybrid-integration`.
- Добавлен серверный адаптер GreenSMS с Bearer Token авторизацией и проверкой баланса.
- Добавлены отдельные зашифрованные настройки общего аккаунта SlotGo и аккаунтов организаций.
- Добавлены защищённые API маршруты супера администратора и владельца для настройки и проверки подключения.
- Добавлены unit-тесты HTTP-адаптера и документация `docs/GREENSMS.md`.
- Добавлены настройки общего GreenSMS в суперадминистраторе и выбор общего/собственного аккаунта в кабинете владельца.
- Добавлена системная тарифная опция `sms` для управления доступом к GreenSMS.
- Добавлена SQLite-очередь SMS с зашифрованным snapshot токена, идемпотентностью по ключу события и ограниченными повторами только для HTTP 408/429.
- Неоднозначные результаты и прерванные отправки переводятся в `unknown` без автоматического повтора, чтобы не создавать дубли.
- Добавлена отправка SMS при создании публичной записи, создании/изменении/отмене записи владельцем, а также автоматические напоминания за 24 часа и за 2 часа.
- Добавлена периодическая проверка статуса через GreenSMS `GET /sms/status` и журналы отправок для суперадминистратора и владельца.
- Webhook GreenSMS и расширенные каналы WhatsApp/Viber остаются следующими задачами; текущая версия использует polling статусов.

# SlotGo — подробный журнал изменений

## 25 декабря 2026 — исправление переносов строк в письмах

- Исправлено формирование тела писем: вместо буквальных символов `\\n` используются реальные переводы строк.
- Исправлены шаблоны подтверждения email, восстановления пароля, приглашения сотрудника и системных уведомлений.
- Добавлен интеграционный regression test: письмо подтверждения содержит реальные переносы, а URL находится на отдельной строке.


## 25 декабря 2026 — обязательное подтверждение email (ветка `feature/email-verification`)

- Регистрация владельца по email и паролю создаёт аккаунт без активной сессии и отправляет одноразовую ссылку подтверждения сроком на 24 часа.
- Вход владельца и приватные API недоступны до подтверждения email; ссылка после успешного использования становится недействительной.
- Добавлен повторный запрос письма с ограничением частоты 60 секунд и нейтральным ответом, не раскрывающим наличие аккаунта.
- Регистрация через Yandex ID сохраняет подтверждённый статус, поскольку адрес предоставлен OAuth-провайдером.
- Для сотрудников приглашение по email считается подтверждением адреса при первичной активации; до активации парольный вход заблокирован.
- Добавлены интеграционные проверки ожидания подтверждения, блокировки входа, успешного подтверждения и одноразовости ссылки.


**Репозиторий:** [CodeeCod/NewSlotGo](https://github.com/CodeeCod/NewSlotGo)  
**Период истории:** 21–24 декабря 2026 года  
**Срез:** после слияния PR #102  
**Основная ветка:** `main`

> Журнал составлен по истории Pull Requests и коммитов GitHub. Он описывает разработку и отдельно отмечает откаты, заменённые и незавершённые PR. Описание функции не является подтверждением её работоспособности в production: для этого необходимы успешный deploy и проверка действующего окружения.

## 25 декабря 2026 — отображение лимита филиалов в тарифах

- На главной странице в карточке тарифа рядом с опцией «Управление несколькими филиалами» показывается настроенный предел: «до N филиалов».
- При нулевом или отсутствующем лимите отображается «без ограничений».
- Добавлена браузерная E2E-проверка для тарифа с лимитом, тарифа без лимита и старого формата данных без поля `optionLimits.branches`; дополнительно проверяется, что подпись лимита сотрудников не изменилась.
- Проверка выполняется командой `npm run test:e2e` (после production build).


## 25 декабря 2026 — удаление аккаунта владельца

- В кабинете владельца добавлено необратимое удаление организации с подтверждением точного названия и личности.
- Для аккаунтов с паролем используется повторная проверка пароля; для аккаунтов с привязанным Yandex ID — повторный OAuth-вход в тот же provider account с одноразовым ограниченным по времени подтверждением.
- Удаление запрещено в режиме имперсонации; после успешной операции связанные рабочие данные и активные сессии удаляются.
- Добавлены интеграционные тесты на обязательность подтверждения, отказ при неверном названии/пароле, удаление данных организации и отзыв сессии.
- Добавлена отдельная инструкция `docs/ACCOUNT-DELETION.md` и ссылка на неё из README и руководства владельца.
- Дополнительные тесты и документация оформлены отдельным PR после основного PR #115.

## Содержание
1. [Общая сводка](#общая-сводка)
2. [Подробная история по направлениям](#подробная-история-по-направлениям)
3. [Тестирование и качество](#тестирование-и-качество)
4. [Незавершённые и заменённые изменения](#незавершённые-и-заменённые-изменения)
5. [Полный реестр Pull Requests](#полный-реестр-pull-requests)
6. [Состояние main и production](#состояние-main-и-production)

## Общая сводка

На момент создания журнала в репозитории открыто 102 Pull Request (PR #1–#102): 93 влито в `main`, 7 закрыто без слияния, 2 остаются открытыми. Среди закрытых без слияния есть дубли, заменённые реализации и вспомогательные ветки; откат PR #76 был выполнен отдельным PR #77.

За несколько дней SlotGo развился от сервиса онлайн-записи до платформы с публичным бронированием, кабинетами владельца и сотрудника, суперадминистрированием, тарифами и внутренним биллингом, интеграциями Yandex ID, Яндекс Вебмастер и Метрика, Telegram, PWA и Web Push, двумя почтовыми провайдерами, QR-кодами и аналитикой, пользовательской документацией и сетевой диагностикой.

Последнее подтверждённое слияние в этом срезе:
- PR [#102 — Build readable Yandex Webmaster SEO dashboard](https://github.com/CodeeCod/NewSlotGo/pull/102).
- CI: [GitHub Actions run #457](https://github.com/CodeeCod/NewSlotGo/actions/runs/51662130521), успешно.
- Merge commit: `91ee39da00977cd95c4bb4979d03c9c62e17de3c`.

## Подробная история по направлениям

### 1. Безопасность, авторизация и устойчивость приложения
- Добавлены middleware безопасности, структурированное журналирование и ограничение частоты запросов.
- Ужесточены CORS и Content Security Policy, добавлены защитные HTTP-заголовки и HSTS для HTTPS.
- Ограничены попытки входа владельца, сотрудника и суперадминистратора; исправлена обработка Bearer-токенов и ограничен размер JSON-запросов.
- В production клиенту не раскрываются внутренние сообщения серверных ошибок.
- Ссылки восстановления пароля формируются на основе настроенного `SITE_URL`, а не недоверенных заголовков запроса.
- Добавлена SQLite Online Backup-команда `npm run db:backup` с ограниченным хранением последних копий.
- Улучшены политики rate limit и очистка устаревших записей.
- Добавлены проверки изоляции организаций, безопасного восстановления пароля, срока действия и повторного использования reset-токенов.
- Добавлен контролируемый вход суперадминистратора в кабинет владельца (impersonation): баннер режима, возврат, срок действия, отзыв и аудит действий. Режим не распространяется на кабинеты сотрудников.

### 2. Бронирование, календарь и публичная запись
- Операции владельца по созданию, переносу и отмене записи переведены на транзакционную модель SQLite `BEGIN IMMEDIATE`.
- Проверка пересечений и сохранение записи выполняются в одной критической секции, чтобы параллельные запросы не создавали двойные брони.
- Проверяется существование и активность исполнителя; уведомления отправляются после успешного коммита.
- Добавлены тесты конкурентной записи, переноса, отмены, нескольких филиалов и календарных дат на переходах DST.
- Публичная запись получила идемпотентность через `Idempotency-Key`: повтор запроса возвращает прежнюю запись, а повтор ключа с другими данными отклоняется с HTTP 409.
- Уведомления помещаются в устойчивую SQLite outbox; временные сбои доставки обрабатываются повторными попытками с backoff. Проверены восстановление очереди после перезапуска и сохранение писем при ошибках SMTP.
- Исправлено редактирование клиентской ссылки. Добавлены читаемые транслитерированные адреса `/book/:slug`, проверка коллизий и поддержка прежних ссылок-алиасов.
- Исправлена раздача собранных CSS/JS и MIME-типов на вложенных маршрутах публичной записи.
- На мобильных устройствах календарь получил компактный список записей с возвратом к сетке.
- Улучшены карточки записей, отображение времени, клиента, услуги и исполнителя.
- В форме записи добавлена сводка даты, времени, длительности и цены, улучшена доступность выбора времени и автозаполнение имени/телефона.
- В карточке записи владельца показываются ближайшие записи того же клиента по нормализованному телефону; добавлены быстрый звонок и подтверждение отмены.

### 3. Кабинеты владельца и сотрудника
- Редактирование названия организации и имени владельца вынесено из данных организации в отдельный раздел «Настройки».
- Добавлена смена пароля владельца с проверкой текущего пароля, повторным хешированием и отзывом остальных сессий.
- Владелец может установить пароль сотруднику; управление доступом, email, приглашениями и отзывом доступа объединено в форме редактирования сотрудника.
- Приглашение сотрудника можно отправить по email и скопировать для ручной передачи.
- Добавлены аватары владельцев и сотрудников с настраиваемым каталогом хранения.
- Исправлено восстановление сессии сотрудника после перезагрузки страницы.
- В расписании сотрудника показываются необходимые рабочие сведения: клиент, телефон в пределах разрешённого доступа, услуга, цена сохранённой версии услуги, время и филиал.
- Переработан интерфейс кабинета сотрудника: верхняя панель, боковая навигация, недельное расписание, карточки записей, профиль и адаптивная мобильная версия.

### 4. Yandex ID
- Реализован OAuth 2.0 authorization-code flow с одноразовым `state` и ограниченным сроком действия.
- Владельцы могут регистрироваться и входить через Yandex ID; существующий аккаунт может быть связан с подтверждённым email.
- Сотрудник может войти через Yandex ID при наличии активного приглашения и совпадении email.
- OAuth не обходит правила регистрации, блокировки организации и выдачи доступа сотруднику.
- Сохраняются доступные от провайдера сведения профиля: логин, имя, фамилия, пол, телефон, email и портрет — в пределах предоставленных разрешений.
- Портрет используется как аватар владельца; сведения отображаются в кабинете и суперадминистративной карточке, вход и регистрация отражаются в журнале.
- Добавлены интеграционные тесты профиля и изоляции аккаунтов; кнопка входа оформлена в стиле Yandex ID.

### 5. Тарифы, опции и внутренний биллинг
- Ограничения системных опций тарифов проверяются на сервере, а не только скрываются в интерфейсе.
- Добавлены ограничения по календарю/онлайн-записи, услугам, филиалам, отчётам и активным сотрудникам.
- Добавлена серверная проверка прямых API-запросов для недоступных возможностей.
- Виртуальный баланс организации хранится в рублях как целые копейки; ежемесячные начисления фиксируются идемпотентным ledger.
- При недостатке средств может накапливаться задолженность и приостанавливаться публичная онлайн-запись до погашения.
- Смена тарифа владельцем выполняется при достаточном балансе; списание, смена тарифа и запись в журнал биллинга транзакционны.
- Нельзя назначить тариф с лимитом сотрудников ниже фактического количества активных сотрудников; снижение лимита тарифа блокируется, если организации уже превышают новый лимит.
- Онлайн-платежи и автоматическое пополнение в описанных изменениях не реализованы.

### 6. CEO, SEO, Яндекс Вебмастер и Метрика
- Добавлен раздел CEO в панели суперадминистратора со сводными показателями платформы.
- Добавлены SEO-настройки основного HTTPS-адреса, title, description, индексации, canonical, robots.txt и sitemap.xml.
- SEO-метаданные применяются к публичным HTML-страницам; кабинет суперадминистратора исключён из индексации.
- Добавлена интеграция с Яндекс Вебмастером: OAuth, список сайтов, выбор подтверждённого сайта, сводка индексации и поисковые запросы.
- Добавлена Яндекс Метрика с настройкой ID и дополнительных функций счётчика; код устанавливается на публичные страницы, не в кабинет суперадминистратора.
- Для Вебмастера реализован защищённый OAuth authorization-code flow. Client ID, Client Secret и Redirect URI вводятся в интерфейсе суперадминистратора, а не требуют обязательной настройки через Amvera env.
- Client Secret и OAuth-токены хранятся зашифрованными на сервере и не возвращаются браузеру. Интеграция Вебмастера независима от Yandex ID.
- Сырой JSON API Вебмастера заменён человекочитаемым dashboard: ИКС, страницы в поиске и исключённые страницы, категории проблем, популярные запросы с показами/кликами/средней позицией, фильтр периода, примеры исключённых URL, время получения и фактический период.
- Сервер проверяет формат и порядок дат, ограничивает длину периода; интерфейс различает пустые, отсутствующие и недоступные данные.
- Важно: endpoint `search-urls/events/samples` возвращает примеры событий, а не гарантированно полный реестр всех исключённых URL.

### 7. PWA и Web Push
- Добавлены manifest, standalone-режим, фирменная тема, Service Worker и офлайн-страница.
- Реализовано автоматическое обновление статических ресурсов; персональные API-ответы, аватары и приватные данные не помещаются в публичный кэш.
- Добавлены управление VAPID-ключами из панели суперадминистратора, тестовая отправка и диагностика доставки.
- Приватный VAPID-ключ хранится зашифрованным с использованием постоянного ключа приложения.
- Подписки устройств привязываются к владельцу или конкретному сотруднику; Push отправляется владельцу и назначенному сотруднику по событиям бронирования.
- Добавлены проверки текущего устройства и обработки устаревших подписок/ошибок доставки.
- Исправлена CSP-интеграция Метрики: nonce на каждый ответ, разрешённые frame/WebSocket источники без ослабления политики через `unsafe-inline`.
- Изменение обновления подписок было отдельно отменено в PR #57.

### 8. Telegram
- Добавлен Telegram-бот SlotGo и добровольное подключение клиента после записи.
- Клиент может получать подтверждения, уведомления о переносе/отмене и напоминания за 24 и 2 часа.
- Владелец и каждый сотрудник могут привязать собственный Telegram; владелец получает события организации, сотрудник — только назначенные ему записи.
- Настройки уведомлений доступны в соответствующих кабинетах. Команда `/stop` отзывает согласие и очищает ожидающие сообщения.
- Токен бота и webhook secret настраиваются в панели суперадминистратора, хранятся зашифрованно и не возвращаются клиенту.
- Входящие updates сначала сохраняются в SQLite и только после этого подтверждаются Telegram HTTP 200; обработка выполняется фоновым worker с повторными попытками, `update_id` обеспечивает дедупликацию.
- Добавлены ограничения параллельных соединений, обработка очереди при старте и endpoint состояния очередей. Исходящие уведомления используют устойчивую очередь.
- Добавлен журнал Telegram-событий с фильтрами, поиском, автообновлением и ограниченным хранением. Тексты сообщений, телефоны, имена клиентов, chat ID и секреты в журнал не записываются.
- Добавлена диагностика webhook через Telegram Bot API, отображение очередей/ошибок и документация TLS webhook для Amvera.
- Реализованы ролевое меню, `/help`, `/today`, `/tomorrow`, `/next`, `/week`, `/stats` и `/book`.
- Владелец видит данные организации; сотрудник — только свои записи; клиент — только собственные записи с подтверждённой привязкой.
- Команды `/cancel` и `/move` создают ожидающее действие с одноразовым кодом подтверждения и коротким сроком действия; `/no` отменяет действие.
- Перед переносом повторно проверяются актуальность записи, услуга, исполнитель, график и пересечения; после изменения отправляются штатные уведомления и создаются audit-события.
- Добавлены отчёты владельца с фильтрами по периоду, филиалу, сотруднику и услуге, динамикой, разрезами и списком записей; CSV-экспорт использует UTF-8 BOM.
- Telegram-статистика соблюдает те же ролевые ограничения. Суммы отчётов — расчётная стоимость по сохранённой версии прайса, а не подтверждённая фактическая оплата.

### 9. Юридические реквизиты и телефонные номера
- Добавлено хранение реквизитов организации для ООО, ИП и самозанятых, включая банковские и контактные поля.
- Сервер проверяет форматы ИНН, КПП, ОГРН/ОГРНИП, БИК и банковских счетов.
- Суперадминистратор видит реквизиты организации только для просмотра; в аудит записывается факт изменения, но не сами реквизиты.
- Добавлен общий валидатор и нормализация российских телефонов в E.164 (`+7...`).
- Нормализация применяется к публичной записи, кабинету владельца, legacy API и контактным данным организации.

### 10. QR-коды и аналитика источников
- Добавлен конструктор QR-кодов онлайн-записи с шаблонами, цветами, подписью и настройкой разрешения.
- Реализованы предпросмотр, экспорт PNG/SVG и печатный макет A5; добавлен логотип SlotGo.
- Создаются отдельные QR-ссылки организации, филиалов и сотрудников; форма может предварительно выбрать филиал и специалиста.
- Добавлена аналитика открытия QR-ссылки, перехода на запись, начала заполнения и успешного бронирования.
- Источник связывается с созданной записью; отчёт содержит фильтры, конверсию, дневную динамику и CSV.
- Аналитика не сохраняет имя, телефон или IP; сессия представлена хешем. Доступ изолирован по организации и проверяется тарифом reports.
- «Сканирование» в отчёте означает открытие QR-ссылки, а не физическое срабатывание камеры.

### 11. Справочный центр и документация
- Добавлены отдельные руководства владельца и сотрудника на русском языке.
- Создан публичный центр помощи `/help` с переключением ролей и оглавлением; справка связана с лендингом и кабинетами.
- Добавлены Markdown-версии руководств и SVG-схемы интерфейсов.
- Исправлены брендирование и адаптивная вёрстка справки.
- Устранены конфликты глобального CSS, из-за которых содержание накладывалось на текст или страница ограничивалась высотой экрана.
- Добавлены мобильные и desktop E2E-проверки геометрии и отсутствия горизонтальной прокрутки.

### 12. Haskimail и SMTP
- Добавлена отдельная вкладка Haskimail API в панели суперадминистратора.
- Реализован явный выбор активного провайдера: SMTP или Haskimail API. Настройки и секреты провайдеров независимы; автоматического fallback нет.
- API Token Haskimail хранится зашифрованно. Через выбранный провайдер отправляются уведомления, восстановление пароля и приглашения.
- Существующая SQLite outbox сохраняет повторные попытки доставки.
- Добавлена проверка подписи Haskimail webhook, обработка delivered/bounced/complained/opened/clicked/subscriptionchange, идемпотентность и защита от устаревших событий.
- Ключ подписи webhook настраивается отдельно, шифруется и не возвращается клиенту.
- В панели показываются последние письма и статусы.
- Улучшены диагностические ответы API: HTTP status, ErrorCode, безопасное сообщение провайдера и подсказка по исправлению.
- Исправлен статус отказа подписи webhook (403), сохранено исходное значение recipient для расчёта подписи.
- Добавлен просмотр сформированного тестового HTTP-запроса с маскированием токена.

### 13. Системная диагностика и мониторинг
- Добавлен раздел «Диагностика» в панели суперадминистратора.
- Проверяются SlotGo, Haskimail API, Telegram Bot API, Yandex ID и Webmaster; можно добавлять пользовательские URL.
- Доступны одиночный и общий запуск, история до 500 проверок, HTTP/DNS/latency/TLS.
- Добавлена защита от SSRF: только HTTP/HTTPS, блокировка локальных/частных адресов, DNS-проверка и фиксация проверенного IP, запрет редиректов и ограничение времени запроса.
- Добавлены ICMP PING и Traceroute (с fallback на tracepath), ограничение hops и времени выполнения; результаты сохраняются в SQLite.
- Исправлена ошибка `Invalid IP address: undefined`.
- Исправлена ширина таблицы мониторинга и горизонтальная компоновка диагностики.

### 14. Версия сборки, Node.js и Amvera
- В панели суперадминистратора показываются версия SlotGo и короткий Git SHA текущей сборки.
- Метаданные версии формируются на этапе production build; предусмотрен fallback, если Git metadata недоступна.
- В истории присутствует миграция Node.js 26.15.1 и последующее выравнивание runtime-конфигурации на Node.js 24.
- Обновлены `.nvmrc`, `.node-version`, `engines`, конфигурация Amvera и `better-sqlite3`; `@types/node` выровнен на ветку 24.x.
- Конфигурация Amvera использует команду `npm run start:amvera`, порт 5000 и постоянное хранилище `/data`.
- PR #94 (Node 26) был впоследствии заменён PR #95 (Node 24); текущее состояние runtime следует определять по актуальному `main`, а не по промежуточному PR.

## Тестирование и качество

В CI по мере развития добавлялись следующие уровни проверки:
- unit- и integration-тесты серверной логики;
- проверки SQLite-транзакций, миграций, очередей и повторной доставки;
- разграничение доступа владельца, сотрудника, клиента и суперадминистратора;
- тарифные ограничения и изоляция организаций;
- TypeScript typecheck и production build;
- Playwright/Chromium browser E2E;
- интеграционные проверки почтовых провайдеров;
- проверки OAuth, SEO, CSP, PWA, Telegram, Push, QR и мониторинга.

Тесты с эмуляцией внешнего API подтверждают поведение интеграционного кода, но не заменяют проверку реальных credentials, вебхуков, DNS/TLS и production-развёртывания.

## Незавершённые и заменённые изменения

| PR | Название | Итог |
|---:|---|---|
| #18 | P3: idempotent bookings and durable notification delivery | Закрыт без merge; работа вошла через PR #19. |
| #24 | Fix booking page asset URLs at nested routes | Закрыт без merge; исправление продолжено через PR #23. |
| #34 | CI verification: plan entitlements | Вспомогательная CI-ветка для PR #33. |
| #38 | Add owner-only superadmin impersonation | Дублирующая ветка; реализация вошла через PR #37. |
| #47 | Обновить дизайн кабинета сотрудника SlotGo | Заменён рабочей версией PR #46. |
| #49 | Add browser and PWA push notifications | Основа продолжена в PR #50–#56; проверять итог по main. |
| #52 | Fix CSP nonce for Yandex Metrika and improve PWA diagnostics | Исправления вошли через PR #53 и #54. |
| #76 | P0: harden rate limiting and trusted proxy configuration | Впоследствии отменён отдельным PR #77. |
| #94 | Upgrade SlotGo to Node.js 26.15.1 LTS | Последующая конфигурация runtime переведена на Node.js 24 в PR #95. |
| #97 | chore(ci): update GitHub Actions for Node.js 24 | Открыт в момент среза; не считать влитым. |
| #100 | Manage Yandex Webmaster OAuth credentials in CEO interface | Открыт в момент среза; заменён влитым PR #101. |

## Полный реестр Pull Requests

Статусы указаны на момент среза 24 декабря 2026 года. Ссылки ведут на исходные обсуждения, diff, review и проверки CI.

### PR #1–#25
1. [#1 Add API security middleware, rate limiting and structured logging](https://github.com/CodeeCod/NewSlotGo/pull/1) — влито.
2. [#2 Add customizable booking URLs and account session endpoint](https://github.com/CodeeCod/NewSlotGo/pull/2) — влито.
3. [#3 Этап 1: усиление безопасности и резервное копирование](https://github.com/CodeeCod/NewSlotGo/pull/3) — влито.
4. [#4 Stage 2: make owner bookings atomic](https://github.com/CodeeCod/NewSlotGo/pull/4) — влито.
5. [#5 Stage 3: improve mobile calendar usability](https://github.com/CodeeCod/NewSlotGo/pull/5) — влито.
6. [#6 Этап 4: улучшение формы записи](https://github.com/CodeeCod/NewSlotGo/pull/6) — влито.
7. [#7 Stage 5: improve appointment details and client context](https://github.com/CodeeCod/NewSlotGo/pull/7) — влито.
8. [#8 Fix client booking link editing and SEO-friendly URLs](https://github.com/CodeeCod/NewSlotGo/pull/8) — влито.
9. [#9 Harden application security and authentication](https://github.com/CodeeCod/NewSlotGo/pull/9) — влито.
10. [#10 Move organization profile editing into Settings](https://github.com/CodeeCod/NewSlotGo/pull/10) — влито.
11. [#11 test: strengthen booking reliability coverage](https://github.com/CodeeCod/NewSlotGo/pull/11) — влито.
12. [#12 Добавить смену пароля в настройки владельца](https://github.com/CodeeCod/NewSlotGo/pull/12) — влито.
13. [#13 Добавить смену пароля сотрудника владельцем](https://github.com/CodeeCod/NewSlotGo/pull/13) — влито.
14. [#14 Перенести доступ сотрудника в форму редактирования](https://github.com/CodeeCod/NewSlotGo/pull/14) — влито.
15. [#15 test: cover tenant isolation and password reset security](https://github.com/CodeeCod/NewSlotGo/pull/15) — влито.
16. [#16 test: expand frontend browser coverage](https://github.com/CodeeCod/NewSlotGo/pull/16) — влито.
17. [#17 test: strengthen booking reliability guarantees](https://github.com/CodeeCod/NewSlotGo/pull/17) — влито.
18. [#18 P3: idempotent bookings and durable notification delivery](https://github.com/CodeeCod/NewSlotGo/pull/18) — закрыт без merge.
19. [#19 P3: idempotent bookings and durable notification delivery](https://github.com/CodeeCod/NewSlotGo/pull/19) — влито.
20. [#20 Test durable notification outbox recovery and retries](https://github.com/CodeeCod/NewSlotGo/pull/20) — влито.
21. [#21 Add staff avatars to owner and employee кабинеты](https://github.com/CodeeCod/NewSlotGo/pull/21) — влито.
22. [#22 Fix staff invitations: send email and allow copying code](https://github.com/CodeeCod/NewSlotGo/pull/22) — влито.
23. [#23 Fix client booking page static assets](https://github.com/CodeeCod/NewSlotGo/pull/23) — влито.
24. [#24 Fix booking page asset URLs at nested routes](https://github.com/CodeeCod/NewSlotGo/pull/24) — закрыт без merge.
25. [#25 Add Yandex ID sign-in for owners and staff](https://github.com/CodeeCod/NewSlotGo/pull/25) — влито.

### PR #26–#50
26. [#26 docs: обновить README для полноценного SlotGo](https://github.com/CodeeCod/NewSlotGo/pull/26) — влито.
27. [#27 Add SlotGo favicon](https://github.com/CodeeCod/NewSlotGo/pull/27) — влито.
28. [#28 Align SlotGo favicon with purple brand color](https://github.com/CodeeCod/NewSlotGo/pull/28) — влито.
29. [#29 Добавить профиль владельца из Yandex ID и журналирование](https://github.com/CodeeCod/NewSlotGo/pull/29) — влито.
30. [#30 Добавить тесты профиля владельца из Yandex ID](https://github.com/CodeeCod/NewSlotGo/pull/30) — влито.
31. [#31 Style Yandex ID sign-in button](https://github.com/CodeeCod/NewSlotGo/pull/31) — влито.
32. [#32 Fix SlotGo wordmark spacing](https://github.com/CodeeCod/NewSlotGo/pull/32) — влито.
33. [#33 Enforce subscription plan feature limits](https://github.com/CodeeCod/NewSlotGo/pull/33) — влито.
34. [#34 CI verification: plan entitlements](https://github.com/CodeeCod/NewSlotGo/pull/34) — закрыт без merge.
35. [#35 Add CEO dashboard, SEO, Yandex Webmaster and Metrika](https://github.com/CodeeCod/NewSlotGo/pull/35) — влито.
36. [#36 docs: актуализировать README и сценарии FLOWS](https://github.com/CodeeCod/NewSlotGo/pull/36) — влито.
37. [#37 Add audited owner-only superadmin impersonation](https://github.com/CodeeCod/NewSlotGo/pull/37) — влито.
38. [#38 Add owner-only superadmin impersonation](https://github.com/CodeeCod/NewSlotGo/pull/38) — закрыт без merge.
39. [#39 Add virtual ruble balance and subscription billing](https://github.com/CodeeCod/NewSlotGo/pull/39) — влито.
40. [#40 Fix owner cabinet sidebar layout on mobile](https://github.com/CodeeCod/NewSlotGo/pull/40) — влито.
41. [#41 Add balance-checked owner plan changes and tests](https://github.com/CodeeCod/NewSlotGo/pull/41) — влито.
42. [#42 Document owner plan changes and balance billing](https://github.com/CodeeCod/NewSlotGo/pull/42) — влито.
43. [#43 Fix owner plan switching interface](https://github.com/CodeeCod/NewSlotGo/pull/43) — влито.
44. [#44 Fix employee session persistence on page reload](https://github.com/CodeeCod/NewSlotGo/pull/44) — влито.
45. [#45 Показывать телефон клиента и стоимость услуги сотруднику](https://github.com/CodeeCod/NewSlotGo/pull/45) — влито.
46. [#46 Обновить дизайн кабинета сотрудника SlotGo](https://github.com/CodeeCod/NewSlotGo/pull/46) — влито.
47. [#47 Обновить дизайн кабинета сотрудника SlotGo](https://github.com/CodeeCod/NewSlotGo/pull/47) — закрыт без merge.
48. [#48 Add Progressive Web App support](https://github.com/CodeeCod/NewSlotGo/pull/48) — влито.
49. [#49 Add browser and PWA push notifications](https://github.com/CodeeCod/NewSlotGo/pull/49) — закрыт без merge.
50. [#50 Manage Web Push keys from superadmin cabinet](https://github.com/CodeeCod/NewSlotGo/pull/50) — влито.

### PR #51–#75
51. [#51 Diagnose and improve Web Push delivery](https://github.com/CodeeCod/NewSlotGo/pull/51) — влито.
52. [#52 Fix CSP nonce for Yandex Metrika and improve PWA diagnostics](https://github.com/CodeeCod/NewSlotGo/pull/52) — закрыт без merge.
53. [#53 Fix CSP nonce handling and PWA inline script violations](https://github.com/CodeeCod/NewSlotGo/pull/53) — влито.
54. [#54 Allow Yandex Metrica frame and WebSocket in CSP](https://github.com/CodeeCod/NewSlotGo/pull/54) — влито.
55. [#55 Fix test push notification delivery to current device](https://github.com/CodeeCod/NewSlotGo/pull/55) — влито.
56. [#56 Refresh stale browser Push subscriptions](https://github.com/CodeeCod/NewSlotGo/pull/56) — влито.
57. [#57 Revert desktop Push subscription refresh](https://github.com/CodeeCod/NewSlotGo/pull/57) — влито.
58. [#58 docs: актуализировать документацию SlotGo](https://github.com/CodeeCod/NewSlotGo/pull/58) — влито.
59. [#59 Add optional Telegram client notifications and reminders](https://github.com/CodeeCod/NewSlotGo/pull/59) — влито.
60. [#60 Add Telegram webhook diagnostics](https://github.com/CodeeCod/NewSlotGo/pull/60) — влито.
61. [#61 Add detailed Telegram event log](https://github.com/CodeeCod/NewSlotGo/pull/61) — влито.
62. [#62 Make Telegram webhook delivery reliable](https://github.com/CodeeCod/NewSlotGo/pull/62) — влито.
63. [#63 Add Telegram notifications for owners and staff](https://github.com/CodeeCod/NewSlotGo/pull/63) — влито.
64. [#64 Добавить юридические реквизиты организаций](https://github.com/CodeeCod/NewSlotGo/pull/64) — влито.
65. [#65 Normalize and validate phone numbers across SlotGo](https://github.com/CodeeCod/NewSlotGo/pull/65) — влито.
66. [#66 Expand SlotGo Telegram bot commands](https://github.com/CodeeCod/NewSlotGo/pull/66) — влито.
67. [#67 Add confirmed Telegram booking management](https://github.com/CodeeCod/NewSlotGo/pull/67) — влито.
68. [#68 Add Telegram weekly schedule command](https://github.com/CodeeCod/NewSlotGo/pull/68) — влито.
69. [#69 Enforce employee limits across plan changes](https://github.com/CodeeCod/NewSlotGo/pull/69) — влито.
70. [#70 Add Telegram client booking entry point](https://github.com/CodeeCod/NewSlotGo/pull/70) — влито.
71. [#71 Add SlotGo statistics reports and Telegram stats](https://github.com/CodeeCod/NewSlotGo/pull/71) — влито.
72. [#72 Improve Telegram webhook network reliability](https://github.com/CodeeCod/NewSlotGo/pull/72) — влито.
73. [#73 Добавить настройку дизайна QR-кода онлайн-записи](https://github.com/CodeeCod/NewSlotGo/pull/73) — влито.
74. [#74 Добавить QR-коды филиалов и сотрудников с логотипом SlotGo](https://github.com/CodeeCod/NewSlotGo/pull/74) — влито.
75. [#75 Добавить аналитику QR-кодов и источников в отчёты](https://github.com/CodeeCod/NewSlotGo/pull/75) — влито.

### PR #76–#102
76. [#76 P0: harden rate limiting and trusted proxy configuration](https://github.com/CodeeCod/NewSlotGo/pull/76) — влито, затем отменён PR #77.
77. [#77 Revert PR #76: restore site availability](https://github.com/CodeeCod/NewSlotGo/pull/77) — влито.
78. [#78 Redesign Telegram bot menu with native inline controls](https://github.com/CodeeCod/NewSlotGo/pull/78) — влито.
79. [#79 Улучшить диагностику Telegram в кабинете суперадминистратора](https://github.com/CodeeCod/NewSlotGo/pull/79) — влито.
80. [#80 Диагностика TLS для Telegram webhook на Amvera](https://github.com/CodeeCod/NewSlotGo/pull/80) — влито.
81. [#81 Добавить публичную пользовательскую документацию SlotGo](https://github.com/CodeeCod/NewSlotGo/pull/81) — влито.
82. [#82 Исправить логотип и мобильную версию справки SlotGo](https://github.com/CodeeCod/NewSlotGo/pull/82) — влито.
83. [#83 Исправить компоновку справки на мобильных устройствах](https://github.com/CodeeCod/NewSlotGo/pull/83) — влито.
84. [#84 Исправить наложение содержания на текст справки](https://github.com/CodeeCod/NewSlotGo/pull/84) — влито.
85. [#85 Integrate Haskimail API with selectable mail provider](https://github.com/CodeeCod/NewSlotGo/pull/85) — влито.
86. [#86 Complete Haskimail webhook delivery tracking](https://github.com/CodeeCod/NewSlotGo/pull/86) — влито.
87. [#87 Show actionable Haskimail API rejection details](https://github.com/CodeeCod/NewSlotGo/pull/87) — влито.
88. [#88 Diagnose Haskimail webhook signature rejections](https://github.com/CodeeCod/NewSlotGo/pull/88) — влито.
89. [#89 Show redacted Haskimail API test request](https://github.com/CodeeCod/NewSlotGo/pull/89) — влито.
90. [#90 Add superadmin network diagnostics](https://github.com/CodeeCod/NewSlotGo/pull/90) — влито.
91. [#91 Expand diagnostics monitoring table width](https://github.com/CodeeCod/NewSlotGo/pull/91) — влито.
92. [#92 Fix diagnostics horizontal layout](https://github.com/CodeeCod/NewSlotGo/pull/92) — влито.
93. [#93 Fix network diagnostics: DNS, PING and Traceroute](https://github.com/CodeeCod/NewSlotGo/pull/93) — влито.
94. [#94 Upgrade SlotGo to Node.js 26.15.1 LTS](https://github.com/CodeeCod/NewSlotGo/pull/94) — влито; runtime впоследствии переведён на Node 24.
95. [#95 Migrate SlotGo runtime to Node.js 24](https://github.com/CodeeCod/NewSlotGo/pull/95) — влито.
96. [#96 Align TypeScript Node.js definitions with Node 24](https://github.com/CodeeCod/NewSlotGo/pull/96) — влито.
97. [#97 chore(ci): update GitHub Actions for Node.js 24](https://github.com/CodeeCod/NewSlotGo/pull/97) — открыт на момент среза.
98. [#98 Show current build version in superadmin panel](https://github.com/CodeeCod/NewSlotGo/pull/98) — влито.
99. [#99 Add secure OAuth code flow for Yandex Webmaster](https://github.com/CodeeCod/NewSlotGo/pull/99) — влито.
100. [#100 Manage Yandex Webmaster OAuth credentials in CEO interface](https://github.com/CodeeCod/NewSlotGo/pull/100) — открыт на момент среза; заменён PR #101.
101. [#101 Manage Yandex Webmaster OAuth credentials in SEO panel](https://github.com/CodeeCod/NewSlotGo/pull/101) — влито.
102. [#102 Build readable Yandex Webmaster SEO dashboard](https://github.com/CodeeCod/NewSlotGo/pull/102) — влито.

## Состояние main и production

Последнее подтверждённое слияние на момент подготовки журнала:
- PR: [#102 Build readable Yandex Webmaster SEO dashboard](https://github.com/CodeeCod/NewSlotGo/pull/102).
- CI run: [#457](https://github.com/CodeeCod/NewSlotGo/actions/runs/51662130521), результат success.
- Merge commit: `91ee39da00977cd95c4bb4979d03c9c62e17de3c`.

Этот CHANGELOG фиксирует историю GitHub, но не является актом приёмки production. Отдельно необходимо проверять:
1. Какой commit фактически развернут в Amvera и совпадает ли он с `main`.
2. Доступность публичного сайта и клиентской записи после deploy.
3. Реальную работу OAuth credentials с Яндексом.
4. Тестовую отправку и webhook delivery для Haskimail и SMTP.
5. Telegram webhook, Push и фоновые очереди в production.
6. Миграции SQLite и persistent storage `/data` на действующей базе.
7. Реальное применение тарифных ограничений согласно назначенным опциям.

Для точной истории исходного кода, обсуждений, review и логов CI используйте ссылки на PR в реестре выше.
