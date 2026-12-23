import type { Express } from 'express'
import type Database from 'better-sqlite3'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { Request, Response } from 'express'

type TelegramConfig = {
  token?: string
  username?: string
  webhookSecret?: string
  publicUrl?: string
}
type TelegramUpdate = {
  message?: {
    text?: string
    chat?: { id?: number; type?: string }
    from?: { id?: number; username?: string; first_name?: string }
  }
}
type SendMessage = (chatId: number, text: string) => Promise<void>
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const safeEqual = (left: string, right: string) => {
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  return a.length === b.length && timingSafeEqual(a, b)
}

export function createTelegramClientService(
  db: InstanceType<typeof Database>,
  config: TelegramConfig,
  sendMessage: SendMessage,
) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS telegram_client_link_tokens(
      token_hash TEXT PRIMARY KEY,
      account INTEGER NOT NULL,
      phone TEXT NOT NULL,
      appointment_id INTEGER NOT NULL,
      expires INTEGER NOT NULL,
      created INTEGER NOT NULL,
      used_at INTEGER,
      used_chat_id TEXT
    );
    CREATE INDEX IF NOT EXISTS telegram_client_link_tokens_expiry
      ON telegram_client_link_tokens(expires);
    CREATE TABLE IF NOT EXISTS telegram_client_links(
      account INTEGER NOT NULL,
      phone TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      username TEXT,
      first_name TEXT,
      consent_at INTEGER NOT NULL,
      created INTEGER NOT NULL,
      updated INTEGER NOT NULL,
      PRIMARY KEY(account, phone),
      UNIQUE(account, chat_id)
    );
    CREATE INDEX IF NOT EXISTS telegram_client_links_chat
      ON telegram_client_links(chat_id);
  `)

  function issueLink(account: number, phone: string, appointmentId: number, now = Date.now()) {
    if (!config.username || !/^[A-Za-z0-9_]{5,32}$/.test(config.username)) return null
    if (!Number.isSafeInteger(account) || account <= 0 ||
        !Number.isSafeInteger(appointmentId) || appointmentId <= 0 ||
        !/^\+?[0-9 ()-]{10,22}$/.test(phone) ||
        !/^\d{10,15}$/.test(phone.replace(/\D/g, ''))) return null

    const token = randomBytes(32).toString('base64url')
    const expires = now + 15 * 60_000
    db.transaction(() => {
      db.prepare('DELETE FROM telegram_client_link_tokens WHERE account=? AND phone=? AND used_at IS NULL')
        .run(account, phone)
      db.prepare(`INSERT INTO telegram_client_link_tokens
        (token_hash,account,phone,appointment_id,expires,created)
        VALUES(?,?,?,?,?,?)`).run(hash(token), account, phone, appointmentId, expires, now)
    }).immediate()
    return {
      url: 'https://t.me/' + config.username + '?start=' + token,
      expiresAt: expires,
    }
  }

  async function handleUpdate(update: TelegramUpdate, now = Date.now()) {
    const message = update.message
    const chatId = message?.chat?.id
    const fromId = message?.from?.id
    const text = message?.text?.trim() || ''
    if (!Number.isSafeInteger(chatId) || !Number.isSafeInteger(fromId) || fromId !== chatId || message?.chat?.type && message.chat.type !== 'private' || !text.startsWith('/')) return

    if (/^\/(?:stop|unsubscribe)(?:@\w+)?(?:\s|$)/i.test(text)) {
      db.prepare('DELETE FROM telegram_client_links WHERE chat_id=?').run(String(chatId))
      await sendMessage(chatId!, 'Уведомления SlotGo отключены. Вы можете подключить их снова по ссылке после записи.')
      return
    }

    const start = text.match(/^\/start(?:@\w+)?(?:\s+([A-Za-z0-9_-]{40,64}))?$/i)
    if (start?.[1]) {
      const tokenHash = hash(start[1])
      const token = db.prepare(`SELECT token_hash,account,phone,appointment_id,expires,used_at,used_chat_id
        FROM telegram_client_link_tokens WHERE token_hash=?`).get(tokenHash) as {
          token_hash: string; account: number; phone: string; appointment_id: number
          expires: number; used_at: number | null; used_chat_id: string | null
        } | undefined

      if (!token || token.expires < now) {
        await sendMessage(chatId!, 'Ссылка подключения устарела. Откройте страницу записи SlotGo и запросите новую ссылку.')
        return
      }
      if (token.used_at !== null) {
        if (token.used_chat_id === String(chatId)) {
          await sendMessage(chatId!, 'Telegram уже подключён. Вы будете получать уведомления о записях этой организации. Для отключения отправьте /stop.')
        } else {
          await sendMessage(chatId!, 'Эта ссылка уже использована. Запросите новую ссылку на странице записи.')
        }
        return
      }

      const appointment = db.prepare('SELECT details FROM appointments WHERE id=? AND account=?')
        .get(token.appointment_id, token.account) as { details: string } | undefined
      let appointmentPhone = ''
      try { appointmentPhone = appointment ? String(JSON.parse(appointment.details).phone || '') : '' } catch {}
      if (!appointment || appointmentPhone.replace(/\D/g, '') !== token.phone.replace(/\D/g, '')) {
        await sendMessage(chatId!, 'Не удалось подтвердить запись. Запросите новую ссылку на странице записи.')
        return
      }

      const result = db.transaction(() => {
        const current = db.prepare('SELECT used_at,used_chat_id,expires FROM telegram_client_link_tokens WHERE token_hash=?')
          .get(tokenHash) as { used_at: number | null; used_chat_id: string | null; expires: number } | undefined
        if (!current || current.expires < now || current.used_at !== null) return false
        db.prepare('DELETE FROM telegram_client_links WHERE account=? AND chat_id=?')
          .run(token.account, String(chatId))
        db.prepare(`INSERT INTO telegram_client_links
          (account,phone,chat_id,username,first_name,consent_at,created,updated)
          VALUES(?,?,?,?,?,?,?,?)
          ON CONFLICT(account,phone) DO UPDATE SET
            chat_id=excluded.chat_id,username=excluded.username,first_name=excluded.first_name,
            consent_at=excluded.consent_at,updated=excluded.updated`)
          .run(token.account, token.phone, String(chatId), message?.from?.username || null,
            message?.from?.first_name || null, now, now, now)
        db.prepare('UPDATE telegram_client_link_tokens SET used_at=?,used_chat_id=? WHERE token_hash=?')
          .run(now, String(chatId), tokenHash)
        return true
      }).immediate()

      if (!result) {
        await sendMessage(chatId!, 'Ссылка уже использована или устарела. Запросите новую на странице записи.')
        return
      }
      await sendMessage(chatId!, 'Готово! Telegram подключён для уведомлений о записях этой организации. Подключение добровольное; отключить уведомления можно командой /stop.')
      return
    }

    await sendMessage(chatId!, 'Чтобы подключить уведомления SlotGo, откройте ссылку подключения на странице вашей записи. Команда /stop отключает уведомления.')
  }

  return { issueLink, handleUpdate }
}

export function telegramRoutes(
  app: Express,
  db: InstanceType<typeof Database>,
  audit: (event: string, detail?: string) => void,
  config: TelegramConfig = {
    token: process.env.TELEGRAM_BOT_TOKEN,
    username: process.env.TELEGRAM_BOT_USERNAME,
    webhookSecret: process.env.TELEGRAM_WEBHOOK_SECRET,
    publicUrl: process.env.SITE_URL,
  },
) {
  const sendMessage: SendMessage = async (chatId, text) => {
    if (!config.token) throw new Error('Telegram bot is not configured')
    const response = await fetch('https://api.telegram.org/bot' + config.token + '/sendMessage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text }),
      signal: AbortSignal.timeout(8_000),
    })
    if (!response.ok) throw new Error('Telegram API request failed')
    const payload = await response.json() as { ok?: boolean }
    if (!payload.ok) throw new Error('Telegram API rejected the message')
  }
  const service = createTelegramClientService(db, config, sendMessage)

  app.post('/api/telegram/webhook', async (req: Request, res: Response) => {
    if (!config.token || !config.webhookSecret) {
      res.status(503).json({ error: 'Telegram bot is not configured.' })
      return
    }
    const supplied = req.get('X-Telegram-Bot-Api-Secret-Token') || ''
    if (!safeEqual(supplied, config.webhookSecret)) {
      res.sendStatus(401)
      return
    }
    try {
      await service.handleUpdate(req.body as TelegramUpdate)
      res.sendStatus(200)
    } catch {
      audit('Ошибка обработки Telegram webhook')
      res.sendStatus(503)
    }
  })

  return service
}
