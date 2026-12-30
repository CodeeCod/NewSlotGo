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

Automatic JSON status delivery must be enabled by SMS Traffic support. Set `SLOTGO_SMSTRAFFIC_WEBHOOK_SECRET` in the Amvera environment to a random value of at least 32 characters, then configure the provider with `https://<your-domain>/api/smstraffic/webhook?token=<secret>`. The endpoint also accepts the same secret in the `X-SMSTRAFFIC-SECRET` header. Requests without a valid secret are rejected; if the secret is not configured, the callback returns HTTP 503 and status polling remains the fallback. Never publish the secret. Share it only through SMS Traffic's private, approved support channel when registering the callback URL. The documented callback sample contains both `error_code` in the field table and `err_code` in its JSON example; callback parsing accepts both. Each callback must include the documented `phone_number` and `channel: sms` fields.

## Setup checklist

1. Request an API Key from SMS Traffic support with account, balance, send and status permissions.
2. Configure `SLOTGO_SMSTRAFFIC_WEBHOOK_SECRET` in Amvera and ask support to enable JSON delivery callbacks using the secret callback URL. Confirm that SMS Traffic preserves the query string when calling the URL.
3. Confirm approved sender name and destination country/operator rules.
4. Test using an organization-owned account before enabling the global account.


The outbox stores the provider-confirmed delivery timestamp separately from the last status update time. Existing databases are upgraded additively with a nullable `delivered_at` column; messages without a provider delivery date show no delivery time rather than an inferred timestamp.
