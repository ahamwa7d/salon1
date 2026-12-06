/**
 * Per-client Salon Sheet Relay
 * ---------------------------------------------------------------------------
 * Deployed automatically by install.html inside the client's own Google
 * account. The seller's Google account is never added to the Sheet, so the
 * seller cannot read or write it.
 *
 * install.html replaces __SHEET_ID__, __CLIENT_KEY__ and __INSTALLER_ORIGIN__
 * before uploading this file to the client's Apps Script project.
 *
 * Web app URL: https://script.google.com/macros/s/<deployment>/exec?key=<key>
 */

var SHEET_ID = '__SHEET_ID__'
var CLIENT_KEY = '__CLIENT_KEY__'
var INSTALLER_ORIGIN = '__INSTALLER_ORIGIN__'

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

function safeEqual_(a, b) {
  a = String(a || '')
  b = String(b || '')
  if (a.length !== b.length) return false
  var diff = 0
  for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

function doGet(e) {
  var params = (e && e.parameter) || {}
  if (String(params.action || '').trim() === 'authorize') {
    if (!safeEqual_(String(params.key || ''), CLIENT_KEY)) {
      return json_({ ok: false, error: 'unauthorized' })
    }
    // Touching the Sheet is what triggers Google's one-time script
    // authorization prompt. After the manager presses Allow, this page posts
    // a message to install.html so the installer knows the relay is ready.
    SpreadsheetApp.openById(SHEET_ID)
    return authorizePage_()
  }
  return json_({ ok: true, service: 'salon-client-relay' })
}

function authorizePage_() {
  var origin = String(INSTALLER_ORIGIN || '')
  if (!/^https?:\/\/[A-Za-z0-9.:-]+$/.test(origin)) origin = '*'
  var message = '{"type":"salon-relay-authorized"}'
  var script = '(function(){' +
    'function notify(w){try{if(w){w.postMessage(' + message + ',"' + origin + '");}}catch(e){}}' +
    'notify(window.opener);' +
    'try{notify(window.top.opener);}catch(e){}' +
    'try{notify(window.parent.opener);}catch(e){}' +
    'function leave(){try{window.close();}catch(e){}' +
    'try{if(window.top&&window.top!==window){window.top.close();}}catch(e){}}' +
    'var button=document.getElementById("close-relay");' +
    'if(button){button.onclick=leave;}' +
    'setTimeout(leave,2500);' +
    '})();'
  var html = '<!doctype html><html><head><meta charset="utf-8">' +
    '<title>Salon relay</title>' +
    '<style>body{font-family:system-ui,Arial,sans-serif;padding:32px;text-align:center;color:#111827}' +
    'button{margin-top:18px;padding:12px 22px;border:0;border-radius:10px;background:#db2777;color:#fff;font-size:16px;cursor:pointer}</style>' +
    '</head><body><h2>تم تفعيل مزامنة Google ✓</h2>' +
    '<p>يمكنك إغلاق هذه النافذة والعودة إلى صفحة التثبيت.</p>' +
    '<button id="close-relay" type="button">إغلاق والعودة</button>' +
    '<script>' + script + '</script></body></html>'
  return HtmlService.createHtmlOutput(html)
}

/** Used once by install.html through the Apps Script API to grant Sheet access. */
function authorize() {
  SpreadsheetApp.openById(SHEET_ID)
  return true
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
    if (!safeEqual_(String(params.key || ''), CLIENT_KEY)) {
      return json_({ ok: false, error: 'unauthorized' })
    }

    var data = parseBody_(e)
    var action = String(data.action || '').trim()
    if (action === 'ping' || action === 'authorize') {
      SpreadsheetApp.openById(SHEET_ID)
      return json_({ ok: true, sheet: true })
    }
    if (action === 'whoami') {
      return json_({ ok: true, sheet_id: SHEET_ID, service: 'salon-client-relay' })
    }

    var ss = SpreadsheetApp.openById(SHEET_ID)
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
