# Backend / frontend route inventory

This inventory maps the Express HTTP routes registered by `server/*.ts` to the user-facing client, or records why a separate screen is intentionally not required. It is scoped to the `GreenSMS` development line and should be updated whenever routes or user-visible workflows change.

## Platform, authentication and administration

| Backend route | Frontend / handling | Coverage |
|---|---|---|
| `GET /api/health` | Amvera health probe | Infrastructure-only; no user screen |
| `GET /api/site`, `GET /api/plans` | `client/src/Site.tsx`, `Landing.tsx`, `Rates.tsx` | Public site settings and published plans |
| `POST /api/platform/status`, `POST /api/platform/access` | `client/src/main.tsx`, `Admin.tsx` | Admin-entry readiness and login / initial request |
| `GET /api/admin/data`, `POST /api/admin/manage` | `client/src/Admin.tsx` | Organization directory, account status, access controls and audit log |
| `POST /api/admin/logout`, `POST /api/admin/impersonate`, `POST /api/admin/impersonation/exit` | `Admin.tsx`, `App.tsx` | Admin session, impersonation start and exit |
| `GET /api/admin/billing/:account`, `POST /api/admin/billing/topup` | `Admin.tsx` | Organization billing ledger and manual top-up |
| `POST /api/admin/pricing`, `POST /api/admin/subscription` | `Rates.tsx`, `Admin.tsx` | Plan/options management and organization plan assignment |
| `POST /api/admin/org/:account/services`, `POST /api/admin/org/:account/team` | `Services.tsx`, `Admin.tsx` | Superadmin organization services and team maintenance |
| `GET /api/admin/ceo`, `POST /api/admin/ceo/settings` | `Ceo.tsx` | Platform CEO dashboard and SEO settings |
| `POST /api/admin/ceo/webmaster/settings`, `GET /api/admin/ceo/webmaster/authorize`, `POST /api/admin/ceo/webmaster/connect-code`, `GET /api/admin/ceo/webmaster/hosts`, `POST /api/admin/ceo/webmaster/select`, `GET /api/admin/ceo/webmaster/data`, `POST /api/admin/ceo/webmaster/disconnect` | `Ceo.tsx` | OAuth setup, authorization, site selection, SEO report and disconnect |
| `POST /api/admin/ceo/webmaster/connect` | No separate UI | Legacy direct-token compatibility endpoint. The supported UI uses the authorization-code flow (`authorize` + `connect-code`), so a form accepting a ready-made access token is deliberately not exposed. |
| `GET /robots.txt`, `GET /sitemap.xml` | Search-engine crawlers | Public SEO resources; not an administrative workflow |

## Owner account and workspace

| Backend route | Frontend / handling | Coverage |
|---|---|---|
| `POST /api/account/:action`, `POST /api/account/yandex-register` | `Owner.tsx` | Owner registration, login and Yandex ID registration |
| `GET /api/account/email/verify`, `POST /api/account/email/resend` | Email link and `Owner.tsx` | Email verification and resend |
| `POST /api/account/password/request`, `POST /api/account/password/reset` | `Owner.tsx` | Owner password recovery |
| `GET /api/private/me` | `App.tsx` | Restore authenticated owner profile and workspace |
| `POST /api/private/logout`, `POST /api/private/profile`, `POST /api/private/password`, `POST /api/private/delete-account` | `Owner.tsx` | Logout, profile, password and account deletion |
| `GET /api/private/legal-details`, `POST /api/private/legal-details` | `Owner.tsx` | Organization legal and banking details |
| `GET /api/private/billing`, `POST /api/private/plan` | `Owner.tsx` | Wallet, operation history and plan change |
| `GET /api/private/page`, `POST /api/private/page`, `PUT /api/private/page`, `GET /api/private/page/check` | `Booking.tsx` | Online booking activation, slug availability and slug update |
| `GET /api/private/visits`, `GET /api/private/calendar`, `POST /api/private/visits` | `App.tsx` | Owner calendar, visit list and create/update/cancel actions |
| `POST /api/private/services`, `POST /api/private/team` | `Services.tsx`, `Owner.tsx` | Service catalog and employee/post management |
| `POST /api/private/team/:staff/password`, `POST /api/private/team/:staff/avatar` | `Owner.tsx` | Staff password reset by owner and staff avatar upload |
| `GET /api/private/directory`, `POST /api/private/access` | `Workspace.tsx`, `Owner.tsx` | Employee cabinet invitation, status and revocation |
| `POST /api/private/branches` | `Workspace.tsx` | Branch creation, editing and archive/restore |
| `GET /api/private/load` | `App.tsx` | Calendar/workspace bootstrap data |
| `GET /api/private/report`, `GET /api/private/qr-analytics` | `Workspace.tsx` | Booking reports, QR source analytics and CSV export |
| `GET /api/private/telegram-notifications`, `POST /api/private/telegram-notifications`, `GET /api/private/telegram-team`, `POST /api/private/telegram-team`, `POST /api/private/telegram-team/link` | `Owner.tsx` | Organization and owner Telegram notification settings/link |
| `GET/POST /api/private/greensms`, `POST /api/private/greensms/test`, `POST /api/private/greensms/test-send`, `POST /api/private/greensms/test-channel-send`, `POST /api/private/greensms/consent`, `GET/POST /api/private/greensms/channels`, `GET /api/private/greensms/account-info`, `GET /api/private/greensms/messages`, `GET /api/private/greensms/analytics`, `GET /api/private/greensms/advanced-analytics`, `GET /api/private/greensms/costs`, `GET/POST /api/private/greensms/cost-settings`, `GET /api/private/greensms/reliability` | `GreenSmsSettings.tsx`, `Owner.tsx` | Account mode, channel routing, consent, SMS/Viber/WhatsApp tests, account overview, message journal, analytics, costs, budget and queue reliability. Visibility/actions are plan-gated by the server. |
| `GET /api/push/key`, `GET/POST/DELETE /api/push/subscription`, `POST /api/push/test` | `PushSettings.tsx`, mounted in owner settings and staff portal | Device-specific Web Push enablement, status, test and disable |
| `GET /api/staff/agenda`, `POST /api/staff/avatar`, `POST /api/staff/login`, `POST /api/staff/logout` | `Workspace.tsx` | Staff sign-in, personal agenda, avatar and logout |
| `POST /api/staff/password/request`, `POST /api/staff/password/reset` | `Workspace.tsx` | Staff password recovery |
| `GET/POST /api/staff/telegram`, `POST /api/staff/telegram/link` | `Workspace.tsx` | Staff Telegram notification preferences and account linking |

## Public booking and attribution

| Backend route | Frontend / handling | Coverage |
|---|---|---|
| `GET /api/book/:slug`, `GET /api/book/:slug/times`, `POST /api/book/:slug` | `Booking.tsx` | Public booking page, available slots and idempotent booking submission |
| `POST /api/book/:slug/analytics` | `Booking.tsx` | Background booking-start attribution event; no separate screen is needed |
| `GET /api/visits`, `POST /api/visits` | `App.tsx` | Demo-mode calendar data only; authenticated organizations use private workspace routes |

## Superadmin integrations and diagnostics

| Backend route | Frontend / handling | Coverage |
|---|---|---|
| `GET /api/admin/mail-provider`, `POST /api/admin/mail-provider` | `Admin.tsx` | Explicit SMTP / Haskimail provider selection |
| `GET /api/admin/mail`, `POST /api/admin/mail/:action` | `Admin.tsx` | SMTP configuration, verify, test, disable and disconnect |
| `GET /api/admin/haskimail`, `POST /api/admin/haskimail/:action`, `GET /api/admin/haskimail/events` | `Admin.tsx` | Haskimail API configuration, test, disable/disconnect and delivery-event journal |
| `GET /api/admin/telegram`, `POST /api/admin/telegram/save`, `POST /api/admin/telegram/verify`, `GET /api/admin/telegram/webhook-info`, `POST /api/admin/telegram/disconnect`, `GET /api/admin/telegram/queue-status`, `GET /api/admin/telegram/logs` | `Admin.tsx` | Bot configuration, verification, webhook diagnostics, queue and event journal |
| `GET /api/admin/push`, `POST /api/admin/push/generate`, `POST /api/admin/push/subject` | `Admin.tsx` | VAPID key generation and Web Push contact configuration |
| `GET/POST /api/admin/greensms`, `POST /api/admin/greensms/test`, `POST /api/admin/greensms/test-send`, `POST /api/admin/greensms/test-channel-send`, `GET /api/admin/greensms/account-info`, `GET/POST /api/admin/greensms/channels`, `GET /api/admin/greensms/messages`, `POST /api/admin/greensms/messages/:id/resolve`, `GET /api/admin/greensms/analytics`, `GET /api/admin/greensms/advanced-analytics`, `GET /api/admin/greensms/costs`, `GET /api/admin/greensms/reconciliation`, `POST /api/admin/greensms/reconciliation/import`, `GET /api/admin/greensms/reliability`, `GET /api/admin/greensms/hlr`, `POST /api/admin/greensms/hlr/check`, `POST /api/admin/greensms/hlr/:id/status`, `GET /api/admin/greensms/calls`, `POST /api/admin/greensms/calls/password`, `POST /api/admin/greensms/calls/incoming`, `POST /api/admin/greensms/calls/:id/status` | `GreenSmsSettings.tsx`, `Admin.tsx` | Platform GreenSMS account, independent service workspaces, tests, account overview, message journal/manual resolution, analytics, costs/reconciliation, HLR, Call Password and incoming-call operations. |
| `GET /api/admin/diagnostics/targets`, `POST /api/admin/diagnostics/targets`, `POST /api/admin/diagnostics/targets/remove`, `POST /api/admin/diagnostics/run`, `GET /api/admin/diagnostics/history` | `Diagnostics.tsx` | Diagnostics target management, execution and history |

## Intentionally non-UI endpoints and internals

- `POST /api/greensms/webhook`, `POST /api/webhooks/haskimail`, `POST /api/telegram/webhook`: provider callbacks. Their destination URLs and relevant connection/health state are shown in the corresponding integration panels; incoming payload handlers are not forms for an end user.
- `GET /api/auth/yandex/start`, `GET /api/auth/yandex/callback`, `POST /api/auth/yandex/delete/start`: OAuth navigation/callback and identity-proof flow. They are intentionally handled as redirects/callbacks rather than editable data screens.
- `GET /api/health`: infrastructure health check.
- `GET /robots.txt` and `GET /sitemap.xml`: crawler-facing resources.
- `POST /api/book/:slug/analytics`: silent attribution event.
- Queue workers, retry timers, encryption/key management, database migrations, provider polling and notification delivery are server-side mechanisms. Their actionable outcomes are surfaced through integration journals, reliability panels or diagnostics where applicable; they do not need independent settings screens.

## Audit rules

For each new or changed route, verify: (1) intended actor/role and plan entitlement; (2) a visible UI action or a documented non-UI reason; (3) loading, empty and error states; (4) successful response reflected in the UI; (5) no secret, full phone number or cross-organization data leakage. Keep this inventory, `README.md`, `FLOWS.md` and `CHANGELOG.md` in sync.
