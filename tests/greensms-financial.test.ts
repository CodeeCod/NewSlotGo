import test from 'node:test'
import assert from 'node:assert/strict'

test('GreenSMS financial analytics aggregates all services, time buckets and provider statement without double counting', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const directory = await mkdtemp(join(tmpdir(), 'slotgo-greensms-finance-'))
  const previousDb = process.env.SLOTGO_DB
  const previousKey = process.env.SLOTGO_KEY_FILE
  process.env.SLOTGO_DB = join(directory, 'finance.sqlite')
  process.env.SLOTGO_KEY_FILE = join(directory, 'slotgo-key')
  try {
    const storage = await import('../server/storage')
    await import('../server/greensms')
    await import('../server/greensms-reconciliation')
    const finance = await import('../server/greensms-financial')
    const db = storage.sql
    // Keep the 24-hour sample window inside one calendar month, including on Jan 1.
    const reportDate = new Date()
    reportDate.setUTCMonth(reportDate.getUTCMonth() - 1)
    reportDate.setUTCDate(15)
    reportDate.setUTCHours(12, 0, 0, 0)
    const now = reportDate.getTime()
    const insertOutbox = db.prepare(`INSERT INTO greensms_outbox(
      account,account_scope,recipient,message,sender,event_type,event_key,secret_snapshot,status,
      attempts,next_attempt,created_at,updated_at,channel,provider_cost_minor,provider_cost_currency
    ) VALUES(1,'platform','79990000000','private','SlotGo','created',?,'secret',?,0,0,?,?,?, ?, ?)`)
    insertOutbox.run('sms-ok','delivered',now-86400000,now-86400000,'sms',120,'RUB')
    insertOutbox.run('viber-fail','undelivered',now-86400000,now-86400000,'viber',null,null)
    insertOutbox.run('wa-pending','accepted',now,now,'whatsapp',null,null)
    db.prepare(`INSERT INTO greensms_call_requests(kind,phone_secret,phone_masked,status,provider_cost_minor,provider_cost_currency,created_at,updated_at)
      VALUES('call_password','encrypted','79••••••00','completed',250,'RUB',?,?)`).run(now,now)
    db.prepare(`INSERT INTO greensms_hlr_requests(phone_secret,phone_masked,status,provider_cost_minor,provider_cost_currency,created_at,updated_at)
      VALUES('encrypted','79••••••00','completed',300,'RUB',?,?)`).run(now,now)
    const requestId = 'matched-request'
    db.prepare('UPDATE greensms_outbox SET provider_request_id=? WHERE event_key=?').run(requestId,'sms-ok')
    db.prepare(`INSERT INTO greensms_provider_operations(operation_id,occurred_at,direction,amount_minor,currency,request_id,description,imported_at)
      VALUES('statement-1',?,'debit',120,'RUB',?,'{}',?)`).run(now-86400000,requestId,now)
    db.prepare(`INSERT INTO greensms_provider_operations(operation_id,occurred_at,direction,amount_minor,currency,request_id,description,imported_at)
      VALUES('statement-2',?,'debit',990,'RUB',NULL,?,?)`).run(now,'{"source":"greensms_sms_detail"}',now)

    const result = finance.getGreenSmsFinancialAnalytics(30,now)
    assert.equal(result.summary.operations,5)
    assert.equal(result.summary.successful,3)
    assert.equal(result.summary.failed,1)
    assert.equal(result.summary.pendingOrOther,1)
    assert.equal(result.summary.confirmedCosts.find((row:any)=>row.currency==='RUB').amountMinor,670)
    assert.equal(result.byService.find((row:any)=>row.service==='hlr').operations,1)
    assert.equal(result.daily.length >= 2,true)
    assert.equal(new Set(result.monthly.map((row:any)=>row.period)).size,1)
    assert.equal(result.providerStatement.importedOperations,2)
    assert.equal(result.providerStatement.groups.find((row:any)=>row.source==='SMS → Детализация').amountMinor,990)
    const exported = finance.exportGreenSmsFinancialAnalytics(30,now)
    assert.match(exported.filename,/greensms-financial-report-\d{4}-\d{2}-\d{2}\.csv/)
    assert.match(exported.content,/Детализация GreenSMS/)
    assert.equal(exported.content.includes('79990000000'),false)
    const invalid = finance.getGreenSmsFinancialAnalytics(30,now)
    assert.equal(invalid.summary.confirmedCosts.length,1)
    const handlers: Record<string, (req: any, res: any) => void> = {}
    finance.registerGreenSmsFinancialRoutes({
      get(path: string, handler: (req: any, res: any) => void) { handlers[path] = handler },
    } as any)
    const invoke = (path: string, days: string) => {
      let status = 200
      let body: any
      const res = {
        status(value: number) { status = value; return this },
        json(value: unknown) { body = value; return this },
      }
      handlers[path]({ query: { days } }, res)
      return { status, body }
    }
    assert.equal(invoke('/api/admin/greensms/financial-analytics', '14').status, 400)
    assert.equal(invoke('/api/admin/greensms/financial-analytics', '30').body.summary.operations, 5)
    assert.match(invoke('/api/admin/greensms/financial-analytics/export', '30').body.content, /Детализация GreenSMS/)
  } finally {
    if (previousDb === undefined) delete process.env.SLOTGO_DB
    else process.env.SLOTGO_DB = previousDb
    if (previousKey === undefined) delete process.env.SLOTGO_KEY_FILE
    else process.env.SLOTGO_KEY_FILE = previousKey
    await rm(directory, { recursive: true, force: true })
  }
})
