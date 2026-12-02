import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const storage = require('../src/storage.js')

const jsonResponse = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
  text: async () => JSON.stringify(body)
})

test('splitVat handles inclusive, exclusive and zero rates', () => {
  assert.deepEqual(storage.splitVat(110, { vat_rate: '10', vat_inclusive: 'true' }), {
    subtotal: 100, vat: 10, total: 110
  })
  assert.deepEqual(storage.splitVat(100, { vat_rate: '10', vat_inclusive: 'false' }), {
    subtotal: 100, vat: 10, total: 110
  })
  assert.deepEqual(storage.splitVat(75, { vat_rate: '0', vat_inclusive: 'true' }), {
    subtotal: 75, vat: 0, total: 75
  })
})

test('appointmentToSheet maps a booking row to the Apps Script columns', () => {
  const record = storage.appointmentToSheet({
    invoice_no: '000123',
    created_at: '2026-12-01T10:00:00.000Z',
    appointment_date: '2026-12-02T12:30:00.000Z',
    client_name: 'نورة',
    client_phone: '30000000',
    total_price: 11,
    status: 'pending',
    services: { name_ar: 'أظافر', name_en: 'Nails' },
    staff: { name: 'سارة' }
  }, { vat_rate: '10', vat_inclusive: 'true', vat_number: 'VAT-1' })

  assert.equal(record.kind, 'appointment')
  assert.equal(record.invoice_no, '000123')
  assert.equal(record.service_ar, 'أظافر')
  assert.equal(record.service_en, 'Nails')
  assert.equal(record.staff, 'سارة')
  assert.equal(record.subtotal, 10)
  assert.equal(record.vat, 1)
  assert.equal(record.total, 11)
  assert.equal(record.vat_rate, 10)
  assert.equal(record.vat_number, 'VAT-1')
  assert.equal(record.created_at, '2026-12-01 13:00')
})

test('expenseToSheet maps an expense row and rounds money', () => {
  const record = storage.expenseToSheet({
    id: 'exp-1',
    created_at: '2026-12-01T10:00:00.000Z',
    spent_at: '2026-12-01T09:00:00.000Z',
    title: 'مستلزمات',
    amount: 5.5555,
    vat_amount: 0.5055,
    method: 'cash',
    created_by: 'admin',
    vendor_name: 'المورد',
    staff: { name: 'سارة' }
  })
  assert.equal(record.kind, 'expense')
  assert.equal(record.id, 'exp-1')
  assert.equal(record.amount, 5.556)
  assert.equal(record.vat_amount, 0.505)
  assert.equal(record.net_amount, 5.051)
  assert.equal(record.staff, 'سارة')
  assert.equal(record.spent_at, '2026-12-01 12:00')
})

test('isSheetWebAppUrl only accepts deployed Apps Script endpoints', () => {
  assert.equal(storage.isSheetWebAppUrl('https://script.google.com/macros/s/AKfycb123/exec'), true)
  assert.equal(storage.isSheetWebAppUrl('https://script.google.com/macros/s/AKfycb123/exec?x=1'), true)
  assert.equal(storage.isSheetWebAppUrl('https://example.com/exec'), false)
  assert.equal(storage.isSheetWebAppUrl('http://script.google.com/macros/s/AKfycb123/exec'), false)
  assert.equal(storage.isSheetWebAppUrl(''), false)
})

test('the outbox dedupes, caps and keeps failed records for a retry', async () => {
  const outbox = storage.createOutbox(storage.memoryStorage(), 'test', 2)

  outbox.enqueue({ kind: 'appointment', key: '000001', payload: { invoice_no: '000001', status: 'pending' } })
  outbox.enqueue({ kind: 'appointment', key: '000001', payload: { invoice_no: '000001', status: 'completed' } })
  outbox.enqueue({ kind: 'expense', key: 'exp-1', payload: { id: 'exp-1' } })
  outbox.enqueue({ kind: 'expense', key: 'exp-2', payload: { id: 'exp-2' } })

  assert.equal(outbox.size(), 2)
  assert.equal(outbox.list()[0].key, 'exp-1', 'oldest record is dropped when the cap is reached')
  assert.equal(outbox.list()[1].key, 'exp-2')
  assert.equal(outbox.list()[1].tries, 0)

  const failed = await outbox.flush(async (entry) => ({ ok: entry.key === 'exp-1' }))
  assert.equal(failed.sent, 1)
  assert.equal(failed.failed, 1)
  assert.equal(outbox.size(), 1)
  assert.equal(outbox.list()[0].key, 'exp-2')
  assert.equal(outbox.list()[0].tries, 1)

  const retried = await outbox.flush(async () => ({ ok: true }))
  assert.equal(retried.sent, 1)
  assert.equal(outbox.size(), 0)
})

test('sendSheetRecord posts JSON as text/plain and reports the result', async () => {
  let seen = null
  const result = await storage.sendSheetRecord(
    'https://script.google.com/macros/s/AKfycb123/exec',
    { invoice_no: '000001' },
    {
      fetchImpl: async (url, options) => {
        seen = { url, options }
        return jsonResponse({ ok: true, invoice: '000001' })
      }
    }
  )
  assert.equal(result.ok, true)
  assert.equal(result.status, 200)
  assert.equal(seen.options.method, 'POST')
  assert.match(seen.options.headers['Content-Type'], /^text\/plain/)
  assert.deepEqual(JSON.parse(seen.options.body), { invoice_no: '000001' })
})

test('sendSheetRecord never throws on network, HTTP or rejected payloads', async () => {
  const base = { fetchImpl: async () => { throw new Error('offline') } }
  assert.deepEqual(await storage.sendSheetRecord('https://script.google.com/macros/s/x/exec', {}, base), {
    ok: false, error: 'offline'
  })

  const rejected = await storage.sendSheetRecord('https://script.google.com/macros/s/x/exec', {}, {
    fetchImpl: async () => jsonResponse({ ok: false, error: 'bad_row' })
  })
  assert.deepEqual(rejected, { ok: false, status: 200, error: 'bad_row' })

  const httpFail = await storage.sendSheetRecord('https://script.google.com/macros/s/x/exec', {}, {
    fetchImpl: async () => jsonResponse({ message: 'no' }, 500)
  })
  assert.equal(httpFail.ok, false)
  assert.equal(httpFail.error, 'http_500')

  const invalid = await storage.sendSheetRecord('https://example.com/exec', {})
  assert.equal(invalid.skipped, true)
  assert.equal(invalid.error, 'invalid_sheet_url')
})

test('ensureDriveFolder reuses an existing folder or creates one', async () => {
  const existing = await storage.ensureDriveFolder({
    token: 't',
    name: 'Salon Branding',
    fetchImpl: async () => jsonResponse({ files: [{ id: 'folder-1', webViewLink: 'https://drive/folder-1' }] })
  })
  assert.deepEqual(existing, { ok: true, id: 'folder-1', url: 'https://drive/folder-1' })

  const calls = []
  const created = await storage.ensureDriveFolder({
    token: 't',
    name: 'Salon Branding',
    fetchImpl: async (url, options) => {
      calls.push({ url, options })
      if (!options.method || options.method === 'GET') return jsonResponse({ files: [] })
      return jsonResponse({ id: 'folder-2', webViewLink: 'https://drive/folder-2' })
    }
  })
  assert.equal(created.id, 'folder-2')
  assert.equal(calls.length, 2)
  assert.equal(calls[1].options.method, 'POST')
  assert.deepEqual(JSON.parse(calls[1].options.body), {
    name: 'Salon Branding',
    mimeType: 'application/vnd.google-apps.folder'
  })
})

test('uploadFileToDrive uploads multipart and returns a displayable URL', async () => {
  const calls = []
  const result = await storage.uploadFileToDrive({
    token: 't',
    name: 'logo.png',
    folderId: 'folder-1',
    file: new Blob(['image-bytes'], { type: 'image/png' }),
    fetchImpl: async (url, options) => {
      calls.push({ url, options })
      if (url.startsWith('https://www.googleapis.com/upload/')) {
        return jsonResponse({ id: 'file-1', webViewLink: 'https://drive/file-1' })
      }
      return jsonResponse({ id: 'perm-1' })
    }
  })

  assert.equal(result.ok, true)
  assert.equal(result.id, 'file-1')
  assert.equal(result.url, 'https://drive.google.com/thumbnail?id=file-1&sz=w2000')
  assert.equal(calls.length, 2)
  assert.match(calls[0].options.headers['Content-Type'], /^multipart\/related; boundary=/)
  assert.match(calls[1].url, /\/permissions/)
  assert.deepEqual(JSON.parse(calls[1].options.body), {
    role: 'reader', type: 'anyone', allowFileDiscovery: false
  })
})
