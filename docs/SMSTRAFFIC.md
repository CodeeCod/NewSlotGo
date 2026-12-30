# SMS Traffic integration

SlotGo integrates SMS Traffic through HTTP API v2 (JSON + API Key).

## Account modes

- Platform account: configured by Superadmin. Access to the shared account is controlled by the `smstraffic` tariff option.
- Organization account: the owner stores their own API Key and sender name. It is billed by SMS Traffic directly and remains available when the SlotGo platform account is disabled.
- Disabled: the organization explicitly disables SMS Traffic.

API keys are encrypted with the existing AES-256-GCM secret storage. API credentials are never returned by settings endpoints.

## API methods

- `GET /v2/account` — account balance.
- `POST /v2/send` — send one SMS with `restrictiveId` and `trackingData`.
- `POST /v2/statuses/list` — delivery status polling (background worker).
- Automatic JSON status callback is available after SMS Traffic enables it for the account. SlotGo receives it at `/api/smstraffic/webhook`; callback rows are matched by exact account login and recipient phone, using trackingData when supplied and cross-checking the provider message ID when it is already known; otherwise the provider message ID is used. This also reconciles `unknown` sends and recovers a missing provider message ID. An update is applied only when exactly one outbox row matches. Numeric callback IDs are accepted only when JavaScript can represent them safely. The callback accepts both `error_code` and `err_code` because the provider documentation uses both spellings.

The primary and backup HTTP nodes are `api.smstraffic.ru` and `api2.smstraffic.ru`. Every request has a bounded 15-second timeout (configurable internally for tests, hard-capped at 60 seconds). A timeout, connection/network failure, HTTP 408/425, or HTTP 5xx on the primary node triggers one failover attempt to the backup node. This applies to GET and POST; SMS submission carries the same stable `restrictiveId` on both nodes, so a retry is deduplicated by SMS Traffic. The backup is attempted only once; a second transient failure is returned to the durable worker for reconciliation/retry rather than causing an unbounded request loop. HTTP 4xx responses are not failed over. HTTP 429 is treated as an account quota signal and is never replayed against the backup node. For queued notification sends, 429 is rescheduled on the same durable outbox item after the provider's `Retry-After` delay. Polling also honors `Retry-After` before the next status request. Both delta-seconds and HTTP-date forms are supported and bounded to one hour.

## Notification routing

Owners can select GreenSMS or SMS Traffic as the active SMS provider, or inherit the platform-wide provider selection. Booking-created, booking-changed, cancellation and reminder notifications continue to use the existing SlotGo message templates. SMS Traffic notifications are queued separately from GreenSMS so disabling one provider does not disable the other. The SMS Traffic worker sends queued messages, stores provider IDs and polls delivery statuses; the callback can update them earlier. A valid provider `delivery_date` from callback or `deliveryDate`/`delivery_date` from polling is stored as the confirmed delivery time and displayed separately in the owner's history. Reconciliation matches a provider message ID and, when supplied, cross-checks trackingData. If the provider ID is absent or has no match, trackingData may recover a unique `unknown` outbox row. Duplicate matches are ignored rather than risking cross-recipient updates. Once a row reaches a terminal delivery state (`delivered` or `undelivered`), later polling and duplicate callbacks cannot move it back to a pending or different terminal state. If a send response is ambiguous, the worker also queries statuses by the original `trackingData` and reconciles the provider message ID without resending the SMS. Polling is throttled and honors the provider's `Retry-After` value after HTTP 429, including HTTP-date values.

## SMS encoding and segment calculation

Before submission SlotGo calculates the encoded SMS length using the GSM 03.38 alphabet. GSM-7 basic-table characters consume one septet; extension-table characters (for example `^`, `{`, `}`, `\\`, `[`, `]`, `~`, `|`, and `€`) consume two. A message containing any character outside GSM-7 (including Cyrillic, emoji and most typographic punctuation) is counted as UCS-2 using UTF-16 code units; a supplementary Unicode character such as an emoji consumes two units.

The limits are 160 septets / 70 UCS-2 units for one SMS, and 153 septets / 67 UCS-2 units per concatenated part. Segment packing keeps extension-table pairs and Unicode surrogate pairs together at boundaries. The calculated encoding, unit count and number of parts are used to reject messages exceeding the provider's 10-part limit before the API request. This check is applied both when a notification enters the outbox and immediately before sending, including synchronous OTP sends. The API request continues to set `maxParts: 10`.

## Delivery safety

Messages whose calculated encoded length exceeds the provider's 10-part limit are rejected before entering the outbox, preventing permanently invalid messages from becoming ambiguous `unknown` deliveries. A per-recipient error in `destinations[]` is a failed submission even if the overall response has `success: true`. Explicit per-recipient rejection is stored as `undelivered`; definitive API 4xx failures are stored as `failed`. Ambiguous send outcomes are stored as `unknown` and must not be blindly resubmitted. If the process stops while a row is `sending`, rows older than the two-minute send lease are recovered as `unknown` and reconciled by `trackingData`; they are never automatically resent. HTTP 429 is retried only by the durable notification worker after the provider's `Retry-After` delay; a synchronous OTP submission records it as `failed`. SMS Traffic's `restrictiveId` deduplicates requests for one hour. SlotGo preserves short safe idempotency keys and hashes longer or unsafe keys to a fixed 36-character value, avoiding collisions caused by truncating different long keys to the same prefix.

## Idempotency for notifications and OTP

Each outbox event has a deterministic key scoped by organization and event type. SlotGo hashes the caller-provided key and prefixes it with the normalized event type, so an OTP key cannot collide with a booking, reminder, or other notification key. The original caller key is not stored as the unique database key. Existing pre-upgrade notification rows are checked by their legacy event key before a new namespaced row is inserted, preserving deduplication across deployment.

SlotGo stores a SHA-256 fingerprint of the logical request (event type, normalized recipient, message, sender and account scope). Repeating the same event key with the same payload is treated as an already-accepted enqueue; reusing it with a different phone number or message is rejected. The database unique index on `(account,event_key)` is the final concurrency guard, while the worker claims queued rows with a conditional status update so two workers cannot send the same row simultaneously. The background sender runs four parallel lanes per application instance (configurable in the worker entry point, bounded to 1–10); each lane drains available work. Claiming is performed by a conditional SQLite update from `queued` to `sending`, so separate processes/instances compete safely for distinct rows. A process-local cycle guard prevents overlapping timer ticks from multiplying the configured concurrency. Status polling uses a separate per-row lease token with a 60-second expiry; only the lease holder can apply a polling result, and expired leases are reclaimable after a crash. Callback updates remain independently accepted while a poll lease is active, and terminal states are not overwritten.

OTP submissions use the same namespaced outbox and payload fingerprint. Repeating an OTP key with the same payload returns the previously accepted provider message ID without contacting SMS Traffic again. Reusing the key with different content returns HTTP 409. A concurrent request while the first is still sending, or an earlier attempt whose outcome is `unknown`, also returns HTTP 409 and is never blindly resent. Unknown OTP outcomes remain available for callback/polling reconciliation. Existing OTP rows created before namespacing are checked by their normalized tracking data during the compatibility period.

## Callback enablement

Automatic JSON status delivery must be enabled by SMS Traffic support. Save a random secret of at least 32 characters in **Superadmin → SMS Traffic → Настройки → Webhook статусов доставки**. SlotGo stores it encrypted in its database, not in environment variables. Copy the protected callback URL from the interface and share it with SMS Traffic support through the approved private channel. The endpoint also accepts the same secret in the `X-SMSTRAFFIC-SECRET` header. Requests without a valid secret are rejected; if no secret is configured, the callback returns HTTP 503 and status polling remains the fallback. Changing the secret invalidates the previous URL. The documented callback sample contains both `error_code` and `err_code`; parsing accepts both. Each callback must include `phone_number` and `channel: sms`.

## Setup checklist

1. Request an API Key from SMS Traffic support with account, balance, send and status permissions.
2. Save a random callback secret of at least 32 characters in Superadmin → SMS Traffic → Настройки and ask support to enable JSON delivery callbacks using the secret callback URL. Confirm that SMS Traffic preserves the query string when calling the URL.
3. Confirm approved sender name and destination country/operator rules.
4. Test using an organization-owned account before enabling the global account.


The outbox stores the provider-confirmed delivery timestamp separately from the last status update time. Existing databases are upgraded additively with a nullable `delivered_at` column; messages without a provider delivery date show no delivery time rather than an inferred timestamp.

## Управление интеграцией в интерфейсе SlotGo

### Superadmin

Откройте **Superadmin → SMS Traffic**. В панели доступны:

- глобальный выключатель всей интеграции SMS Traffic (блокирует отправку через общий и собственные аккаунты организаций, сохраняя их настройки и ключи);
- глобальный переключатель «SMS Traffic включён» в **Superadmin → Тарифы и опции → SMS через SMS Traffic**, который управляет доступностью общего аккаунта и системной опции `smstraffic`;
- API Key и имя отправителя;
- настройка секрета JSON callback в веб-интерфейсе с хранением в зашифрованном виде и копированием защищённого URL;
- проверка API Key при сохранении (запрос баланса через `GET /v2/account`);
- отдельная кнопка проверки текущего баланса;
- разделы «Обзор», «Сервисы → SMS» (обзор, платные тестовые операции, история и настройки), «Расходы», «Журнал», «Надёжность доставки» и «Настройки»;
- баланс общего аккаунта и состояние глобального модуля;
- агрегированная статистика за 7, 30 или 90 дней по дням, статусам и источнику аккаунта;
- общий журнал последних 500 SMS с поиском по номеру, ID провайдера, организации, тексту и фильтрами по статусу/источнику;
- диагностика очереди: queued, sending, accepted, unknown, зависшие отправки, длительное ожидание статуса и задачи с Retry-After;
- тестовая платная отправка SMS из панели Superadmin с записью результата в общий журнал.

API Key вводится как `login/secret`. При сохранении нового ключа SlotGo проверяет доступ к аккаунту и сохраняет ключ в зашифрованном виде. Если поле ключа оставить пустым, сохранённый ключ не меняется. Секрет не возвращается клиенту и не отображается повторно. Отключение общего аккаунта через переключатель в **Superadmin → Тарифы и опции → SMS через SMS Traffic** скрывает системную опцию из доступных тарифов, но не удаляет её и не меняет сохранённые назначения тарифов, настройки, API-ключи или историю. После повторного включения опция снова отображается, а доступ к общему аккаунту определяется сохранённым тарифом. Собственные аккаунты SMS Traffic организаций этой настройкой не затрагиваются. Отдельный глобальный выключатель модуля SMS Traffic блокирует отправку через все аккаунты SMS Traffic.

Опция `smstraffic` является защищённой системной опцией: удалить её нельзя, а глобальная доступность управляется переключателем **«SMS Traffic включён»** в редакторе опции **Superadmin → Тарифы и опции → SMS через SMS Traffic**. Раздел **Superadmin → SMS Traffic** содержит только настройки API Key, отправителя, callback и отдельный выключатель всего модуля. Включённая опция применяется только к тем тарифам, которым она назначена. При отключении общего аккаунта она автоматически скрывается из публичного списка тарифов; назначение опции в тарифах сохраняется. Статистика расходов в панели является статистикой количества операций SlotGo, сгруппированной по статусу и источнику; это не финансовая сверка с биллингом SMS Traffic и не сумма денежных списаний.

### Кабинет владельца

Откройте **Кабинет владельца → Уведомления → SMS через SMS Traffic**. Владелец может:

1. Выбрать основной SMS-провайдер: системный выбор SlotGo, GreenSMS или SMS Traffic.
2. Выбрать источник SMS Traffic: общий аккаунт SlotGo, собственный аккаунт организации или отключить SMS Traffic.
3. Для собственного аккаунта указать API Key в формате `login/secret` и имя отправителя. Новый ключ проверяется через API провайдера до сохранения.
4. Отправить платное тестовое SMS, если выбранный источник доступен.
5. Просмотреть последние 100 операций SMS Traffic, включая получателя, ID провайдера, статус, причину ошибки и подтверждённое провайдером время доставки.

Поле API Key можно оставить пустым, чтобы сохранить ранее подключённый ключ. Ключ хранится зашифрованным и не возвращается в ответах API. При выборе собственного аккаунта расходы за сообщения выставляет SMS Traffic непосредственно владельцу аккаунта. Использование общего аккаунта SlotGo требует, чтобы системная опция была глобально включена и назначена тарифу организации. Отключение общего аккаунта скрывает эту опцию из тарифов, но не влияет на собственные аккаунты SMS Traffic. Собственный аккаунт SMS Traffic также не зависит от переключателя общего аккаунта, но блокируется глобальным выключателем модуля SMS Traffic Superadmin.

Выбор SMS Traffic в качестве основного провайдера не меняет шаблоны сообщений: используются действующие шаблоны SlotGo и существующие сценарии уведомлений. Email клиента не требуется для отправки SMS.

### Настройка callback в веб-интерфейсе SlotGo

Секрет callback не задаётся в `.env` и не требует переменных окружения Amvera.

1. Откройте **Superadmin → SMS Traffic → Настройки → Webhook статусов доставки**.
2. Укажите случайный секрет длиной не менее 32 символов и нажмите **Сохранить секрет callback**.
3. Скопируйте защищённый URL callback из этого раздела и передайте его поддержке SMS Traffic по согласованному приватному каналу.
4. Попросите поддержку подтвердить, что callback сохраняет query-параметр `token` при вызове URL.
5. Проверьте получение callback тестовым сообщением.

Секрет хранится в базе SlotGo в зашифрованном виде. При смене секрета старый URL перестаёт работать. Альтернативно провайдер может передавать тот же секрет в заголовке `X-SMSTRAFFIC-SECRET`. При отсутствии секрета callback отвечает HTTP 503; при неверном секрете — HTTP 401. Polling статусов остаётся резервным механизмом. Секрет callback общий для endpoint приложения и не заменяет API Key аккаунта SMS Traffic.

### Проверка работоспособности и устранение проблем

- **API Key не сохраняется:** проверьте формат `login/secret`, доступность аккаунта и права на чтение баланса. SlotGo проверяет ключ до сохранения.
- **Общий аккаунт недоступен владельцу:** проверьте глобальный выключатель модуля, переключатель «SMS Traffic включён» в «Тарифы и опции», сохранённый API Key и наличие `smstraffic` в назначенном тарифе. При выключенном общем аккаунте системная опция скрыта из тарифов автоматически.
- **Собственный аккаунт не работает:** убедитесь, что глобальный модуль включён, владелец выбрал режим «Мой аккаунт SMS Traffic», сохранил свой API Key и имя отправителя.
- **Тестовое SMS принято, но ещё не доставлено:** статус `accepted` означает принятие провайдером, а не доставку. Дождитесь callback или фонового polling; подтверждённая дата доставки появится отдельно.
- **Callback возвращает 401:** проверьте точное совпадение секрета в URL/заголовке.
- **Callback возвращает 503:** проверьте, что секрет callback сохранён в настройках SMS Traffic.
- **Callback не приходит:** проверьте, что SMS Traffic включил JSON callback для нужного аккаунта и не удаляет query-параметр. До исправления callback статусы обновляются через polling.
- **HTTP 429:** это ограничение API/аккаунта. SlotGo учитывает `Retry-After` для фоновой очереди и polling; запрос не переключается на резервный узел.



### Структура панели Superadmin

Панель SMS Traffic использует ту же навигационную модель, что и GreenSMS, но показывает только возможности SMS Traffic:

- **Обзор** — баланс общего аккаунта, состояние глобального модуля и краткие показатели сообщений.
- **Сервисы → SMS** — отдельные вкладки «Обзор», «Операции», «История» и «Настройки». Операции включают реальную платную тестовую отправку с общего аккаунта.
- **Расходы** — период 7/30/90 дней, ежедневная динамика, статусы и распределение по общему/организационным аккаунтам.
- **Журнал** — последние 500 операций, поиск и фильтры.
- **Надёжность доставки** — очередь, зависшие отправки, сообщения без статуса и отложенные повторы.
- **Настройки** — отдельный выключатель всего модуля SMS Traffic, настройки общего аккаунта, API Key, отправитель и callback. Переключатель общего аккаунта находится в редакторе системной опции раздела «Тарифы и опции».

Важно: доступный API SMS Traffic не предоставляет подтверждённую стоимость каждой SMS в данных истории, поэтому экран «Расходы» отображает операционную статистику, а не выдуманные денежные суммы. Финансовая сверка появится только при наличии официальной выгрузки/endpoint провайдера с ценами и валютой.
