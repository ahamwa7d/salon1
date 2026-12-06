/**
 * Salon Sheet Relay
 * ---------------------------------------------------------------------------
 * One shared Apps Script Web App for every client. It receives a record from
 * the salon app (browser) or from a Supabase trigger and writes it into the
 * client's own Google Sheet.
 *
 * Flow (install.html):
 *   1. The browser creates the Google Sheet in the client's own account.
 *   2. It creates a Drive folder and writes the Bookings/Expenses/
 *      Connection test headers.
 *   3. It shares the Sheet with the relay account (this script's owner).
 *   4. It POSTs a test row to:
 *          /exec?sheet=<spreadsheet id>&key=<RELAY_MASTER_KEY>
 *      and marks Google ready only when the row is written.
 *
 * Security model
 * --------------
 * - The master key is NOT stored in this file. Put it in
 *   Project Settings -> Script properties as RELAY_MASTER_KEY.
 * - n8n stores a per-Sheet URL:
 *       ?sheet=<spreadsheet id>&sig=<HMAC-SHA256(sheet id, master key)>
 *   The signature only works for that one Sheet, so a client cannot write to
 *   another client's Sheet even if they copy their own URL.
 * - The master key itself is accepted for installer tests and the admin
 *   whoami check. Never publish it in the client's deployed site.
 *
 * Deploy once:
 *   1. Project Settings -> Script properties -> add RELAY_MASTER_KEY.
 *   2. Deploy > New deployment > Web app.
 *      Execute as: Me   |   Who has access: Anyone
 *   3. Copy the /exec URL into install.html (GOOGLE_RELAY_URL) and n8n.
 */

var MASTER_KEY_PROPERTY = 'RELAY_MASTER_KEY'

var BOOKINGS_SHEET = 'Bookings'
var EXPENSES_SHEET = 'Expenses'
var TEST_SHEET = 'Connection test'

var BOOKING_HEADERS = [
  'Invoice', 'Created', 'Appointment', 'Client', 'Phone',
  'Service (AR)', 'Service (EN)', 'Staff', 'Subtotal BHD',
  'VAT BHD', 'Total BHD', 'VAT No.', 'Status', 'Reference', 'Notes'
]

var EXPENSE_HEADERS = [
  'ID', 'Created', 'Expense date', 'Title', 'Amount BHD',
  'Method', 'Staff', 'Added by', 'Notes', 'Supplier',
  'Supplier VAT No.', 'Supplier Invoice No.', 'Net BHD', 'VAT BHD'
]

var TEST_HEADERS = ['Checked at', 'Result', 'Message']

function masterKey_() {
  return String(PropertiesService.getScriptProperties().getProperty(MASTER_KEY_PROPERTY) || '').trim()
}

function safeEqual_(a, b) {
  a = String(a || '')
  b = String(b || '')
  if (a.length !== b.length) return false
  var diff = 0
  for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

function hmacHex_(message, key) {
  var bytes = Utilities.computeHmacSha256Signature(String(message), String(key))
  var hex = ''
  for (var i = 0; i < bytes.length; i++) {
    var b = bytes[i]
    if (b < 0) b += 256
    hex += ('0' + b.toString(16)).slice(-2)
  }
  return hex
}

function isWriteAuthorized_(params, data, master) {
  var providedKey = String(params.key || '').trim()
  if (providedKey && safeEqual_(providedKey, master)) return true
  var sheetId = String(params.sheet || data.sheet_id || '').trim()
  var providedSig = String(params.sig || '').trim()
  if (!sheetId || !providedSig) return false
  return safeEqual_(providedSig, hmacHex_(sheetId, master))
}

function validSheetId_(id) {
  return /^[A-Za-z0-9_-]{20,}$/.test(String(id || '').trim())
}

function sheetAccessible_(sheetId) {
  try {
    SpreadsheetApp.openById(sheetId)
    return true
  } catch (_err) {
    return false
  }
}

function doGet(e) {
  var params = (e && e.parameter) || {}
  var out = { ok: true, service: 'salon-sheet-relay' }
  var sheetId = String(params.sheet || '').trim()
  if (sheetId && validSheetId_(sheetId)) {
    out.sheet = sheetAccessible_(sheetId)
    out.email = Session.getEffectiveUser().getEmail()
  }
  return json_(out)
}

function doPost(e) {
  var lock = LockService.getScriptLock()
  try {
    lock.waitLock(20000)
  } catch (_err) {
    return json_({ ok: false, error: 'busy' })
  }
  try {
    var params = (e && e.parameter) || {}
    var data = parseBody_(e)
    var action = String(data.action || '').trim()
    var master = masterKey_()
    if (!master) return json_({ ok: false, error: 'relay_not_configured' })

    if (action === 'whoami') {
      if (!safeEqual_(String(params.key || '').trim(), master)) {
        return json_({ ok: false, error: 'unauthorized' })
      }
      return json_({ ok: true, email: Session.getEffectiveUser().getEmail() })
    }

    if (!isWriteAuthorized_(params, data, master)) {
      return json_({ ok: false, error: 'unauthorized' })
    }

    var sheetId = String(params.sheet || data.sheet_id || '').trim()
    if (!validSheetId_(sheetId)) {
      return json_({ ok: false, error: 'invalid_sheet' })
    }

    // Lightweight readiness probe used by install.html before the test row.
    if (action === 'ping') {
      return json_({
        ok: true,
        sheet: sheetAccessible_(sheetId),
        email: Session.getEffectiveUser().getEmail()
      })
    }

    var ss = SpreadsheetApp.openById(sheetId)
    var kind = String(data.kind || '').trim()
    if (kind === 'test') return json_(writeTest_(ss, data))
    if (kind === 'expense') return json_(writeExpense_(ss, data))
    if (kind === 'appointment' || kind === 'booking' || !kind) {
      return json_(writeBooking_(ss, data))
    }
    return json_({ ok: false, error: 'invalid_kind', kind: kind })
  } catch (err) {
    return json_({ ok: false, error: String(err) })
  } finally {
    lock.releaseLock()
  }
}

function parseBody_(e) {
  try {
    var raw = e && e.postData && e.postData.contents ? e.postData.contents : '{}'
    var parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch (_err) {
    return {}
  }
}

function json_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON)
}

function ensureSheet_(ss, name, headers) {
  var sh = ss.getSheetByName(name) || ss.insertSheet(name)
  if (sh.getLastRow() === 0) {
    sh.appendRow(headers)
    sh.getRange(1, 1, 1, headers.length)
      .setFontWeight('bold')
      .setBackground('#fce7f3')
    sh.setFrozenRows(1)
  } else {
    // Keep headers current on sheets created by an older version.
    sh.getRange(1, 1, 1, headers.length).setValues([headers])
  }
  return sh
}

function upsert_(sh, key, row) {
  var target = 0
  if (key) {
    var last = sh.getLastRow()
    if (last > 1) {
      var values = sh.getRange(2, 1, last - 1, 1).getValues()
      for (var i = 0; i < values.length; i++) {
        if (String(values[i][0]) === String(key)) { target = i + 2; break }
      }
    }
  }
  if (target) {
    sh.getRange(target, 1, 1, row.length).setValues([row])
  } else {
    sh.appendRow(row)
  }
}

function text_(value, max) {
  return String(value == null ? '' : value).trim().slice(0, max || 500)
}

function number_(value) {
  var n = Number(value)
  return isFinite(n) ? n : 0
}

// Keep every date column in the same Bahrain wall-clock format used by the
// app ("YYYY-MM-DD HH:MM"). Date-only values stay date-only.
function stamp_(value) {
  var tz = 'Asia/Bahrain'
  if (value === null || value === undefined || value === '') return ''
  if (Object.prototype.toString.call(value) === '[object Date]') {
    return Utilities.formatDate(value, tz, 'yyyy-MM-dd HH:mm')
  }
  var raw = String(value).trim()
  if (!raw) return ''
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}$/.test(raw)) return raw.replace('T', ' ')
  var parsed = new Date(raw)
  if (isNaN(parsed.getTime())) return raw.slice(0, 40)
  return Utilities.formatDate(parsed, tz, 'yyyy-MM-dd HH:mm')
}

function writeBooking_(ss, data) {
  var sh = ensureSheet_(ss, BOOKINGS_SHEET, BOOKING_HEADERS)
  var row = [
    text_(data.invoice_no, 80), stamp_(data.created_at), stamp_(data.appointment_date),
    text_(data.client_name, 120), text_(data.client_phone, 40), text_(data.service_ar, 160),
    text_(data.service_en, 160), text_(data.staff, 120), number_(data.subtotal),
    number_(data.vat), number_(data.total), text_(data.vat_number, 40),
    text_(data.status, 40), text_(data.payment_proof, 500), text_(data.notes, 2000)
  ]
  var invoice = text_(data.invoice_no, 80)
  upsert_(sh, invoice, row)
  return { ok: true, sheet: BOOKINGS_SHEET, invoice: invoice }
}

function writeExpense_(ss, data) {
  var sh = ensureSheet_(ss, EXPENSES_SHEET, EXPENSE_HEADERS)
  var row = [
    text_(data.id, 80), stamp_(data.created_at), stamp_(data.spent_at),
    text_(data.title, 160), number_(data.amount), text_(data.method, 40),
    text_(data.staff, 120), text_(data.created_by, 120), text_(data.notes, 2000),
    text_(data.vendor_name, 160), text_(data.vendor_vat_no, 40), text_(data.invoice_no, 80),
    number_(data.net_amount), number_(data.vat_amount)
  ]
  upsert_(sh, data.id, row)
  return { ok: true, sheet: EXPENSES_SHEET, expense: text_(data.id, 80) }
}

function writeTest_(ss, data) {
  var sh = ensureSheet_(ss, TEST_SHEET, TEST_HEADERS)
  sh.appendRow([
    stamp_(data.checked_at) || stamp_(new Date()),
    data.ok === false ? 'FAILED' : 'OK',
    text_(data.message, 500)
  ])
  return { ok: true, sheet: TEST_SHEET, test: true }
}
