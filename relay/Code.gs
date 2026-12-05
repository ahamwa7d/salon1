/**
 * Salon Sheet Relay
 * ---------------------------------------------------------------------------
 * One shared Apps Script Web App for every client. It receives a record from
 * the salon app (browser) or from a Supabase trigger and writes it into the
 * client's own Google Sheet. The Sheet is shared with this script's account by
 * install.html, so no per-client Apps Script deployment is needed.
 *
 * Security model
 * --------------
 * - The master key is NOT stored in this file. Put it in
 *   Project Settings -> Script properties as RELAY_MASTER_KEY.
 * - n8n builds a per-Sheet URL:
 *       ?sheet=<spreadsheet id>&sig=<HMAC-SHA256(sheet id, master key)>
 *   The signature only works for that one Sheet, so a client cannot write to
 *   another client's Sheet even if they copy their own URL.
 * - The master key itself is accepted only for admin actions (whoami/claim).
 *
 * Deploy once:
 *   1. Project Settings -> Script properties -> add RELAY_MASTER_KEY.
 *   2. Deploy > New deployment > Web app.
 *      Execute as: Me   |   Who has access: Anyone
 *   3. Copy the /exec URL into n8n Config Variables as google_relay_url.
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

function doGet() {
  return json_({ ok: true, service: 'salon-sheet-relay' })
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

    if (action === 'whoami' || action === 'claim') {
      if (!safeEqual_(String(params.key || '').trim(), master)) {
        return json_({ ok: false, error: 'unauthorized' })
      }
      if (action === 'whoami') {
        return json_({ ok: true, email: Session.getEffectiveUser().getEmail() })
      }
      return json_(claim_(data))
    }

    if (!isWriteAuthorized_(params, data, master)) {
      return json_({ ok: false, error: 'unauthorized' })
    }

    var sheetId = String(params.sheet || data.sheet_id || '').trim()
    if (!/^[A-Za-z0-9_-]{20,}$/.test(sheetId)) {
      return json_({ ok: false, error: 'invalid_sheet' })
    }
    var ss = SpreadsheetApp.openById(sheetId)

    if (String(data.kind || '') === 'test') {
      return json_(writeTest_(ss, data))
    }
    if (String(data.kind || '') === 'expense') {
      return json_(writeExpense_(ss, data))
    }
    return json_(writeBooking_(ss, data))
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

/**
 * Fallback used only if install.html cannot read the relay email. The Sheet is
 * briefly shared as "anyone with the link can edit"; the relay adds itself as
 * an editor and then makes the file private again.
 */
function claim_(data) {
  var sheetId = String(data.sheet_id || data.sheet || '').trim()
  if (!sheetId) return { ok: false, error: 'missing_sheet' }
  var me = Session.getEffectiveUser().getEmail()
  var file = DriveApp.getFileById(sheetId)
  file.addEditor(me)
  try {
    file.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE)
  } catch (_err) {
    // The owner (install.html) also removes the temporary link permission.
  }
  return { ok: true, email: me }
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

function writeBooking_(ss, data) {
  var sh = ensureSheet_(ss, BOOKINGS_SHEET, BOOKING_HEADERS)
  var row = [
    data.invoice_no || '', data.created_at || '', data.appointment_date || '',
    data.client_name || '', data.client_phone || '', data.service_ar || '',
    data.service_en || '', data.staff || '', data.subtotal || 0,
    data.vat || 0, data.total || 0, data.vat_number || '',
    data.status || '', data.payment_proof || '', data.notes || ''
  ]
  var invoice = String(data.invoice_no || '')
  upsert_(sh, invoice, row)
  return { ok: true, invoice: invoice }
}

function writeExpense_(ss, data) {
  var sh = ensureSheet_(ss, EXPENSES_SHEET, EXPENSE_HEADERS)
  var row = [
    data.id || '', data.created_at || '', data.spent_at || '',
    data.title || '', data.amount || 0, data.method || '',
    data.staff || '', data.created_by || '', data.notes || '',
    data.vendor_name || '', data.vendor_vat_no || '', data.invoice_no || '',
    data.net_amount || 0, data.vat_amount || 0
  ]
  upsert_(sh, data.id, row)
  return { ok: true, expense: String(data.id || '') }
}

function writeTest_(ss, data) {
  var sh = ensureSheet_(ss, TEST_SHEET, TEST_HEADERS)
  sh.appendRow([
    data.checked_at || new Date().toISOString(),
    data.ok === false ? 'FAILED' : 'OK',
    data.message || ''
  ])
  return { ok: true, test: true }
}
