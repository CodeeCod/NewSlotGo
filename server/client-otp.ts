import { createHash, randomBytes, randomInt, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto'
import { normalizePhone } from '../shared/phone'
import { sql } from './storage'
import { sendSms } from './sms-provider'
import { getSmsProviderId } from './sms-provider-settings'\nimport { recordClientInteraction } from './client-interactions'

export type ClientOtpPurpose = 'booking' | 'client_history'
const OTP_TTL_MS = 5 * 60_000
const OTP_RESEND_MS = 60_000
const OTP_HOURLY_LIMIT = 5
const OTP_MAX_ATTEMPTS = 5
const hashToken = (token: string) => createHash('sha256').update(token).digest('hex')
const hashCode = (code: string, salt: string) => scryptSync(code, salt, 32).toString('hex')

sql.exec(`
  CREATE TABLE IF NOT EXISTS client_crm_settings(
    account INTEGER PRIMARY KEY,
    sms_verification_enabled INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS client_otp_challenges(
    id TEXT PRIMARY KEY,
    account INTEGER NOT NULL,
    phone TEXT NOT NULL,
    purpose TEXT NOT NULL CHECK(purpose IN ('booking','client_history')),
    code_hash TEXT NOT NULL,
    salt TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('sending','accepted','failed','unknown','consumed')),
    attempts INTEGER NOT NULL DEFAULT 0,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    provider_id TEXT,
    provider_message_id TEXT,
    provider_cost_minor INTEGER,
    provider_cost_currency TEXT,
    error TEXT,
    consumed_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS client_otp_rate_idx ON client_otp_challenges(account,phone,purpose,created_at);
  CREATE TABLE IF NOT EXISTS client_otp_ip_events(id INTEGER PRIMARY KEY AUTOINCREMENT,ip_hash TEXT NOT NULL,created_at INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS client_otp_ip_rate_idx ON client_otp_ip_events(ip_hash,created_at);
  CREATE TABLE IF NOT EXISTS client_phone_verifications(
    token_hash TEXT PRIMARY KEY,
    account INTEGER NOT NULL,
    phone TEXT NOT NULL,
    purpose TEXT NOT NULL CHECK(purpose='booking'),
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS client_history_sessions(
    token_hash TEXT PRIMARY KEY,
    account INTEGER NOT NULL,
    phone TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS client_history_sessions_account_idx ON client_history_sessions(account,phone,expires_at);
`)

export function getClientCrmSettings(account: number) {
  const row = sql.prepare('SELECT sms_verification_enabled AS smsVerificationEnabled,updated_at AS updatedAt FROM client_crm_settings WHERE account=?').get(account) as { smsVerificationEnabled: number; updatedAt: number } | undefined
  return { smsVerificationEnabled: row?.smsVerificationEnabled === 1, updatedAt: row?.updatedAt ?? 0 }
}

export function setClientSmsVerification(account: number, enabled: boolean) {
  const now = Date.now()
  sql.prepare('INSERT INTO client_crm_settings(account,sms_verification_enabled,updated_at) VALUES(?,?,?) ON CONFLICT(account) DO UPDATE SET sms_verification_enabled=excluded.sms_verification_enabled,updated_at=excluded.updated_at')
    .run(account, +enabled, now)
  return { smsVerificationEnabled: enabled, updatedAt: now }
}

export async function requestClientOtp(account: number, phoneInput: string, purpose: ClientOtpPurpose, sourceIp = '') {
  const phone = normalizePhone(phoneInput)
  if (!phone) throw Object.assign(new Error('Укажите корректный номер телефона.'), { httpStatus: 400 })
  const now = Date.now()
  const id = randomUUID()
  const code = String(randomInt(100000, 1_000_000))
  const salt = randomBytes(16).toString('hex')
  const ipHash = sourceIp ? hashToken(sourceIp.slice(0, 120)) : ''
  const reservation = sql.transaction(() => {
    sql.prepare('DELETE FROM client_otp_challenges WHERE expires_at<? AND status IN (\'failed\',\'consumed\')').run(now - 24 * 60 * 60_000)
    sql.prepare('DELETE FROM client_otp_ip_events WHERE created_at<?').run(now - 48 * 60 * 60_000)
    if (ipHash) {
      const ipCount = sql.prepare('SELECT COUNT(*) AS count FROM client_otp_ip_events WHERE ip_hash=? AND created_at>?').get(ipHash, now - 60 * 60_000) as { count: number }
      if (ipCount.count >= 20) return 'ip_limit' as const
    }
    const recent = sql.prepare('SELECT created_at FROM client_otp_challenges WHERE account=? AND phone=? AND purpose=? ORDER BY created_at DESC LIMIT 1')
      .get(account, phone, purpose) as { created_at: number } | undefined
    if (recent && now - recent.created_at < OTP_RESEND_MS) return 'wait' as const
    const count = sql.prepare('SELECT COUNT(*) AS count FROM client_otp_challenges WHERE account=? AND phone=? AND purpose=? AND created_at>?')
      .get(account, phone, purpose, now - 60 * 60_000) as { count: number }
    if (count.count >= OTP_HOURLY_LIMIT) return 'limit' as const
    sql.prepare(`INSERT INTO client_otp_challenges(id,account,phone,purpose,code_hash,salt,status,attempts,expires_at,created_at)
      VALUES(?,?,?,?,?,?,'sending',0,?,?)`)
      .run(id, account, phone, purpose, hashCode(code, salt), salt, now + OTP_TTL_MS, now)
    if (ipHash) sql.prepare('INSERT INTO client_otp_ip_events(ip_hash,created_at) VALUES(?,?)').run(ipHash, now)
    return 'created' as const
  }).immediate()
  if (reservation === 'ip_limit') throw Object.assign(new Error('Слишком много запросов SMS-кода с этого подключения. Попробуйте позже.'), { httpStatus: 429 })
  if (reservation === 'wait') throw Object.assign(new Error('Повторно запросить код можно через минуту.'), { httpStatus: 429 })
  if (reservation === 'limit') throw Object.assign(new Error('Превышен лимит SMS-кодов. Попробуйте позже.'), { httpStatus: 429 })
  const providerId = getSmsProviderId(account)
  const message = purpose === 'booking'
    ? 'SlotGo: код подтверждения телефона ' + code + '. Действует 5 минут. Никому не сообщайте код.'
    : 'SlotGo: код доступа к истории записей ' + code + '. Действует 5 минут. Никому не сообщайте код.'
  try {
    const result = await sendSms({ providerId, account, recipient: phone, message, idempotencyKey: 'otp-' + id })
    sql.prepare("UPDATE client_otp_challenges SET status='accepted',provider_id=?,provider_message_id=?,provider_cost_minor=?,provider_cost_currency=? WHERE id=? AND status='sending'")
      .run(result.providerId, result.providerMessageId, result.cost?.amountMinor ?? null, result.cost?.currency ?? null, id)
    recordClientInteraction({ account, phone, eventType: purpose === 'booking' ? 'phone_verification_sms' : 'client_history_otp', channel: 'sms', direction: 'outbound', status: 'accepted', summary: purpose === 'booking' ? 'Отправлен SMS-код подтверждения телефона' : 'Отправлен SMS-код доступа к истории', provider: result.providerId, providerEventId: result.providerMessageId, metadata: { attempt: 1 } })\n    return { challengeId: id, expiresInSeconds: OTP_TTL_MS / 1000, resendAfterSeconds: OTP_RESEND_MS / 1000 }
  } catch (error) {
    const details = error as Error & { httpStatus?: number }
    sql.prepare('UPDATE client_otp_challenges SET status=?,error=? WHERE id=? AND status=\'sending\'')
      .run(details.httpStatus ? 'failed' : 'unknown', (error instanceof Error ? error.message : 'SMS delivery failed').slice(0, 240), id)
    throw error
  }
}

export function verifyClientOtp(account: number, phoneInput: string, purpose: ClientOtpPurpose, challengeId: string, codeInput: string) {
  const phone = normalizePhone(phoneInput)
  if (!phone || !/^[0-9a-f-]{36}$/i.test(challengeId) || !/^\d{6}$/.test(codeInput)) {
    throw Object.assign(new Error('Проверьте номер, код и идентификатор подтверждения.'), { httpStatus: 400 })
  }
  const now = Date.now()
  const row = sql.prepare('SELECT * FROM client_otp_challenges WHERE id=? AND account=? AND phone=? AND purpose=?')
    .get(challengeId, account, phone, purpose) as { id: string; code_hash: string; salt: string; status: string; attempts: number; expires_at: number; consumed_at: number | null } | undefined
  if (!row || row.status !== 'accepted' || row.consumed_at || row.expires_at <= now || row.attempts >= OTP_MAX_ATTEMPTS) {
    throw Object.assign(new Error('Код недействителен или срок его действия истёк. Запросите новый код.'), { httpStatus: 410 })
  }
  const matches = timingSafeEqual(Buffer.from(hashCode(codeInput, row.salt), 'hex'), Buffer.from(row.code_hash, 'hex'))
  const updated = sql.prepare("UPDATE client_otp_challenges SET attempts=attempts+1 WHERE id=? AND status='accepted' AND consumed_at IS NULL AND attempts<?")
    .run(challengeId, OTP_MAX_ATTEMPTS)
  if (!updated.changes) throw Object.assign(new Error('Код уже использован. Запросите новый код.'), { httpStatus: 410 })
  if (!matches) throw Object.assign(new Error('Неверный код подтверждения.'), { httpStatus: 400 })
  const token = randomBytes(32).toString('base64url')
  const tokenHash = hashToken(token)
  const consumed = sql.prepare("UPDATE client_otp_challenges SET status='consumed',consumed_at=? WHERE id=? AND status='accepted' AND consumed_at IS NULL")
    .run(now, challengeId)
  if (!consumed.changes) throw Object.assign(new Error('Код уже использован. Запросите новый код.'), { httpStatus: 410 })
  if (purpose === 'booking') {
    sql.prepare('INSERT INTO client_phone_verifications(token_hash,account,phone,purpose,expires_at,created_at) VALUES(?,?,?,\'booking\',?,?)')
      .run(tokenHash, account, phone, now + 10 * 60_000, now)
    return { ok: true, verificationToken: token, expiresInSeconds: 600 }
  }
  sql.prepare('INSERT INTO client_history_sessions(token_hash,account,phone,expires_at,created_at,last_used_at) VALUES(?,?,?,?,?,?)')
    .run(tokenHash, account, phone, now + 30 * 24 * 60 * 60_000, now, now)
  return { ok: true, sessionToken: token, expiresInSeconds: 30 * 24 * 60 * 60 }
}

export function consumeClientPhoneVerification(account: number, phoneInput: string, token: string) {
  const phone = normalizePhone(phoneInput)
  if (!phone || typeof token !== 'string' || token.length < 32 || token.length > 128) return false
  const result = sql.prepare("DELETE FROM client_phone_verifications WHERE token_hash=? AND account=? AND phone=? AND purpose='booking' AND expires_at>?")
    .run(hashToken(token), account, phone, Date.now())
  return result.changes === 1
}

export function getClientHistorySession(account: number, token: string) {
  if (typeof token !== 'string' || token.length < 32 || token.length > 128) return null
  const hash = hashToken(token), now = Date.now()
  const row = sql.prepare('SELECT phone FROM client_history_sessions WHERE token_hash=? AND account=? AND expires_at>?')
    .get(hash, account, now) as { phone: string } | undefined
  if (!row) return null
  sql.prepare('UPDATE client_history_sessions SET last_used_at=? WHERE token_hash=? AND account=?').run(now, hash, account)
  return row.phone
}
