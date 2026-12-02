/**
 * Salon storage layer.
 *
 * Two external stores carry the salon's real records and files:
 *   - Google Sheets (Apps Script Web App)  -> bookings & expenses (durable archive)
 *   - Google Drive (drive.file scope)      -> logos, hero/about images, backups
 *
 * Supabase stays the light organisational layer: settings, staff, services,
 * roles, licences and references to the external files (never Base64 images).
 *
 * This file is browser-safe and also exported for the Node test suite:
 * run `npm run build:js` to emit js/storage.min.js.
 */
(function (root, factory) {
  const api = factory()
  if (typeof module === 'object' && module.exports) module.exports = api
  if (root) root.SalonStorage = api
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict'

  const OUTBOX_LIMIT = 100
  const SHEET_TIMEOUT_MS = 12000
  const DRIVE_TIMEOUT_MS = 45000

  const SHEET_RECORD_KIND = {
    appointment: 'appointment',
    expense: 'expense'
  }

  function round3(value) {
    return Math.round((Number(value) || 0) * 1000) / 1000
  }

  function pad2(value) {
    return String(value).padStart(2, '0')
  }

  function errMessage(error) {
    if (!error) return 'unknown_error'
    if (typeof error === 'string') return error
    return String(error.message || error.error || error.type || 'unknown_error')
  }

  // Bahrain wall-clock "YYYY-MM-DD HH:MM", matching the Apps Script columns.
  function salonStamp(value) {
    const date = value ? new Date(value) : new Date()
    if (isNaN(date.getTime())) return ''
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Bahrain',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hour12: false
    }).formatToParts(date).reduce((acc, part) => {
      acc[part.type] = part.value
      return acc
    }, {})
    return parts.year + '-' + parts.month + '-' + parts.day + ' ' +
      (parts.hour === '24' ? '00' : parts.hour) + ':' + parts.minute
  }

  function splitVat(gross, settings) {
    const rate = Math.max(0, Number(settings && settings.vat_rate) || 0) / 100
    const inclusive = String(settings && settings.vat_inclusive) !== 'false'
    const total = round3(gross)
    if (!rate) return { subtotal: total, vat: 0, total }
    if (inclusive) {
      const subtotal = round3(total / (1 + rate))
      return { subtotal, vat: round3(total - subtotal), total }
    }
    const vat = round3(total * rate)
    return { subtotal: total, vat, total: round3(total + vat) }
  }

  function appointmentToSheet(row, settings) {
    if (!row) return null
    const service = row.services || {}
    const staff = row.staff || {}
    const split = splitVat(row.total_price, settings || {})
    return {
      kind: 'appointment',
      invoice_no: String(row.invoice_no || ''),
      created_at: salonStamp(row.created_at),
      appointment_date: salonStamp(row.appointment_date),
      client_name: String(row.client_name || ''),
      client_phone: String(row.client_phone || ''),
      service_ar: String(row.service_name_ar || service.name_ar || ''),
      service_en: String(row.service_name_en || service.name_en || ''),
      staff: String(row.staff_name || staff.name || ''),
      subtotal: split.subtotal,
      vat: split.vat,
      total: split.total,
      vat_rate: Number((settings && settings.vat_rate) || 0),
      vat_number: String((settings && settings.vat_number) || ''),
      status: String(row.status || 'pending'),
      payment_proof: String(row.payment_proof || ''),
      notes: String(row.notes || '')
    }
  }

  function expenseToSheet(row) {
    if (!row) return null
    const staff = row.staff || {}
    const amount = round3(row.amount)
    const vat = round3(row.vat_amount)
    return {
      kind: 'expense',
      id: String(row.id || ''),
      created_at: salonStamp(row.created_at),
      spent_at: salonStamp(row.spent_at),
      title: String(row.title || ''),
      amount,
      method: String(row.method || ''),
      staff: String(row.staff_name || staff.name || ''),
      created_by: String(row.created_by || ''),
      notes: String(row.notes || ''),
      vendor_name: String(row.vendor_name || ''),
      vendor_vat_no: String(row.vendor_vat_no || ''),
      invoice_no: String(row.invoice_no || ''),
      net_amount: round3(amount - vat),
      vat_amount: vat
    }
  }

  function toSheetRecord(kind, row, settings) {
    if (kind === SHEET_RECORD_KIND.expense) return expenseToSheet(row)
    return appointmentToSheet(row, settings)
  }

  function recordKey(kind, record) {
    if (!record) return ''
    if (kind === SHEET_RECORD_KIND.expense) return String(record.id || '')
    return String(record.invoice_no || record.id || '')
  }

  function isSheetWebAppUrl(url) {
    return /^https:\/\/script\.google\.com\/macros\/s\/[^/]+\/exec([?#].*)?$/i.test(String(url || '').trim())
  }

  function memoryStorage() {
    const map = new Map()
    return {
      getItem: (key) => (map.has(key) ? map.get(key) : null),
      setItem: (key, value) => { map.set(key, String(value)) },
      removeItem: (key) => { map.delete(key) }
    }
  }

  /**
   * Small persistent outbox. A failed external sync keeps the record here so a
   * later page load can retry it. The Apps Script Web App upserts by
   * invoice_no/id, so a retry can never create a duplicate row.
   */
  function createOutbox(storage, key, limit) {
    const store = storage || memoryStorage()
    const storageKey = String(key || 'salon_sheet_outbox')
    const max = Math.max(1, Number(limit) || OUTBOX_LIMIT)

    function read() {
      try {
        const raw = store.getItem(storageKey)
        const list = raw ? JSON.parse(raw) : []
        return Array.isArray(list) ? list : []
      } catch (_e) {
        return []
      }
    }

    function write(list) {
      try {
        store.setItem(storageKey, JSON.stringify(list.slice(-max)))
      } catch (_e) { /* private mode / quota */ }
      return list
    }

    return {
      key: storageKey,
      list: read,
      size() { return read().length },
      enqueue(item) {
        if (!item || !item.payload) return read()
        const list = read()
        const entry = {
          kind: String(item.kind || ''),
          key: String(item.key || ''),
          payload: item.payload,
          tries: 0,
          at: new Date().toISOString()
        }
        const next = list.filter((row) => !(row.kind === entry.kind && row.key === entry.key))
        next.push(entry)
        return write(next)
      },
      remove(kind, record) {
        return write(read().filter((row) => !(row.kind === kind && row.key === record)))
      },
      clear() { return write([]) },
      /**
       * Send every queued record with the given async sender.
       * Returns `{ sent, failed, remaining, errors }`; never throws.
       */
      async flush(sender) {
        const pending = read()
        const keep = []
        const errors = []
        let sent = 0
        for (const entry of pending) {
          try {
            const result = await sender(entry)
            if (result && result.ok) {
              sent += 1
            } else {
              keep.push({ ...entry, tries: (Number(entry.tries) || 0) + 1 })
              errors.push(errMessage(result && result.error))
            }
          } catch (error) {
            keep.push({ ...entry, tries: (Number(entry.tries) || 0) + 1 })
            errors.push(errMessage(error))
          }
        }
        write(keep)
        return { sent, failed: keep.length, remaining: keep.length, errors }
      }
    }
  }

  /**
   * Post one JSON record to the Apps Script Web App.
   * text/plain keeps the request "simple" so the browser never sends a CORS
   * preflight that Apps Script cannot answer.
   */
  async function sendSheetRecord(url, record, options) {
    const opts = options || {}
    const endpoint = String(url || '').trim()
    if (!isSheetWebAppUrl(endpoint)) {
      return { ok: false, skipped: true, error: 'invalid_sheet_url' }
    }
    const fetchImpl = opts.fetchImpl || (typeof fetch === 'function' ? fetch : null)
    if (!fetchImpl) return { ok: false, error: 'fetch_unavailable' }

    const controller = typeof AbortController === 'function' ? new AbortController() : null
    const timer = controller ? setTimeout(() => controller.abort(), opts.timeoutMs || SHEET_TIMEOUT_MS) : null
    try {
      const res = await fetchImpl(endpoint, {
        method: 'POST',
        mode: 'cors',
        redirect: 'follow',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(record || {}),
        signal: controller ? controller.signal : undefined
      })
      const text = await res.text()
      let data = null
      try { data = text ? JSON.parse(text) : null } catch (_e) { data = null }
      if (!res.ok) return { ok: false, status: res.status, error: 'http_' + res.status, body: text.slice(0, 200) }
      if (data && data.ok === false) return { ok: false, status: res.status, error: String(data.error || 'sheet_rejected') }
      return { ok: true, status: res.status, data }
    } catch (error) {
      const name = String((error && error.name) || '')
      return { ok: false, error: name === 'AbortError' ? 'timeout' : errMessage(error) }
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  function driveImageUrl(fileId) {
    const id = String(fileId || '').trim()
    return id ? 'https://drive.google.com/thumbnail?id=' + encodeURIComponent(id) + '&sz=w2000' : ''
  }

  async function driveFetch(url, options, fetchImpl, timeoutMs) {
    const controller = typeof AbortController === 'function' ? new AbortController() : null
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs || DRIVE_TIMEOUT_MS) : null
    try {
      return await (fetchImpl || fetch)(url, Object.assign({}, options || {}, {
        signal: controller ? controller.signal : undefined
      }))
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  async function ensureDriveFolder(options) {
    const opts = options || {}
    const token = String(opts.token || '')
    const name = String(opts.name || 'Salon').trim() || 'Salon'
    const fetchImpl = opts.fetchImpl || fetch
    const parentId = String(opts.parentId || '').trim()
    if (!token) return { ok: false, error: 'auth' }

    const query = "name = '" + name.replace(/'/g, "\\'") + "' and mimeType = 'application/vnd.google-apps.folder'" +
      " and trashed = false" + (parentId ? " and '" + parentId + "' in parents" : '')
    const listUrl = 'https://www.googleapis.com/drive/v3/files?q=' + encodeURIComponent(query) +
      '&fields=' + encodeURIComponent('files(id,name,webViewLink)') + '&pageSize=1&spaces=drive'
    try {
      const found = await driveFetch(listUrl, { headers: { Authorization: 'Bearer ' + token } }, fetchImpl)
      if (found.ok) {
        const data = await found.json()
        const file = (data && data.files && data.files[0]) || null
        if (file && file.id) return { ok: true, id: file.id, url: file.webViewLink || '' }
      }
      const body = {
        name,
        mimeType: 'application/vnd.google-apps.folder',
        parents: parentId ? [parentId] : undefined
      }
      const created = await driveFetch('https://www.googleapis.com/drive/v3/files?fields=' +
        encodeURIComponent('id,name,webViewLink'),
      {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      }, fetchImpl)
      if (!created.ok) return { ok: false, status: created.status, error: created.status === 401 ? 'auth' : 'drive_' + created.status }
      const data = await created.json()
      return data && data.id ? { ok: true, id: data.id, url: data.webViewLink || '' } : { ok: false, error: 'drive_create' }
    } catch (error) {
      return { ok: false, error: errMessage(error) }
    }
  }

  function safeFileName(name, fallback) {
    const raw = String(name || '').trim() || fallback || 'file'
    return raw.replace(/[\\/:*?"<>|]+/g, '-').slice(0, 180)
  }

  /**
   * Upload an image to the manager's Drive and make it link-readable so the
   * public site can display it. Returns `{ id, url, webViewLink }`.
   */
  async function uploadFileToDrive(options) {
    const opts = options || {}
    const token = String(opts.token || '')
    const file = opts.file
    const fetchImpl = opts.fetchImpl || fetch
    if (!token) return { ok: false, error: 'auth' }
    if (!file) return { ok: false, error: 'missing_file' }

    const boundary = 'salon_' + Date.now().toString(36) + Math.random().toString(36).slice(2)
    const metadata = {
      name: safeFileName(opts.name || file.name, 'salon-image'),
      mimeType: String(file.type || 'application/octet-stream'),
      parents: opts.folderId ? [String(opts.folderId)] : undefined
    }
    let body
    try {
      body = new Blob([
        '--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n',
        JSON.stringify(metadata),
        '\r\n--' + boundary + '\r\nContent-Type: ' + metadata.mimeType + '\r\n\r\n',
        file,
        '\r\n--' + boundary + '--\r\n'
      ])
    } catch (_e) {
      return { ok: false, error: 'file_unavailable' }
    }

    const uploadUrl = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=' +
      encodeURIComponent('id,name,mimeType,webViewLink,webContentLink')
    try {
      const res = await driveFetch(uploadUrl, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + token,
          'Content-Type': 'multipart/related; boundary=' + boundary
        },
        body
      }, fetchImpl)
      if (!res.ok) return { ok: false, status: res.status, error: res.status === 401 ? 'auth' : 'drive_' + res.status }
      const data = await res.json()
      if (!data || !data.id) return { ok: false, error: 'drive_upload' }

      // drive.file files are private by default; a link-readable copy is needed
      // because the logo appears on the public booking page.
      try {
        await driveFetch('https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(data.id) +
          '/permissions?fields=' + encodeURIComponent('id'), {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
          body: JSON.stringify({ role: 'reader', type: 'anyone', allowFileDiscovery: false })
        }, fetchImpl)
      } catch (_e) { /* keep the file id even if the permission call fails */ }

      return {
        ok: true,
        id: data.id,
        url: driveImageUrl(data.id),
        webViewLink: data.webViewLink || ('https://drive.google.com/file/d/' + data.id + '/view')
      }
    } catch (error) {
      return { ok: false, error: errMessage(error) }
    }
  }

  return {
    OUTBOX_LIMIT,
    SHEET_RECORD_KIND,
    round3,
    salonStamp,
    splitVat,
    appointmentToSheet,
    expenseToSheet,
    toSheetRecord,
    recordKey,
    isSheetWebAppUrl,
    createOutbox,
    memoryStorage,
    sendSheetRecord,
    driveImageUrl,
    ensureDriveFolder,
    uploadFileToDrive
  }
})
