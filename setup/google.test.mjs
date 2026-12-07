import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (name) => readFile(path.join(root, name), 'utf8')

test('install.html creates the Sheet and shares it with the shared relay', async () => {
  const html = await read('install.html')
  assert.match(html, /accounts\.google\.com\/gsi\/client/)
  assert.match(html, /initTokenClient/)
  assert.match(html, /drive\.file/)
  assert.match(html, /auth\/spreadsheets/)
  // The browser must not create Apps Script projects or deployments anymore.
  assert.doesNotMatch(html, /script\.googleapis\.com/)
  assert.doesNotMatch(html, /auth\/script\.(projects|deployments)/)
  assert.doesNotMatch(html, /relay\/ClientRelay\.gs/)
  assert.doesNotMatch(html, /__SHEET_ID__/)
  assert.doesNotMatch(html, /appsScriptCall/)
  // It creates the Sheet/folder in the client's account.
  assert.match(html, /sheets\.googleapis\.com\/v4\/spreadsheets/)
  assert.match(html, /drive\/v3\/files/)
  // It shares the Sheet with the relay owner via Drive permissions.create.
  assert.match(html, /permissions\?/)
  assert.match(html, /role:\s*'writer'/)
  assert.match(html, /emailAddress:\s*GOOGLE_RELAY_EMAIL/)
  // Relay configuration is explicit and never a per-client script.
  assert.match(html, /const GOOGLE_RELAY_URL = "https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec"/)
  assert.match(html, /const GOOGLE_RELAY_KEY = "YOUR_RELAY_MASTER_KEY"/)
  assert.match(html, /const GOOGLE_RELAY_EMAIL = "Yousef_h@live\.com"/)
  // The real key can arrive in a private link and is stripped from the URL.
  assert.match(html, /relay_key/)
  assert.match(html, /sessionStorage\.setItem\('salon_relay_key'/)
  assert.match(html, /function relayKeyValue\(\)/)
  // The test URL carries both the Sheet id and the master key.
  assert.match(html, /GOOGLE_RELAY_URL \+ '\?sheet=' \+ encodeURIComponent\(id\) \+ '&key='/)
  assert.match(html, /relaySelfTest/)
  assert.match(html, /Installer readiness check/)
  assert.match(html, /Connection test/)
  // The status goes back from "linking" to "linked" in the same click.
  assert.match(html, /جارٍ الربط…/)
  assert.match(html, /تم الربط ✓/)
  assert.match(html, /state\.google_relay_authorized = '1'/)
  assert.match(html, /google_sheet_id:\s*state\.google_sheet_id/)
  assert.match(html, /google_drive_folder_id:\s*state\.google_drive_folder_id/)
  assert.match(html, /google_relay_url:\s*GOOGLE_RELAY_URL/)
  assert.match(html, /google_relay_key:\s*relayKeyValue\(\)/)
  assert.match(html, /google_relay_email:\s*GOOGLE_RELAY_EMAIL/)
  assert.match(html, /google_relay_mode:\s*'shared'/)
  // The success screen still explains access and offers revoke links.
  assert.match(html, /github\.com\/settings\/applications/)
  assert.match(html, /supabase\.com\/dashboard\/account\/apps/)
  assert.match(html, /myaccount\.google\.com\/permissions/)
  assert.match(html, /صلاحية كتابة/)
  // Clicking the Google card with an incomplete form must point at the field.
  assert.match(html, /function firstMissingField\(\)/)
  assert.match(html, /function focusField\(id\)/)
  assert.match(html, /flash\(missing\.message, 'error'\)/)
  assert.match(html, /el\.focus\(\{ preventScroll: true \}\)/)
})

test('install.html never asks for a Google password', async () => {
  const html = await read('install.html')
  assert.doesNotMatch(html, /google[_-]?password/i)
  assert.doesNotMatch(html, /gmail[_-]?password/i)
  assert.match(html, /كلمة مرور لوحة الإدارة/)
})

test('the shared relay opens the Sheet by id, answers health checks and upserts records', async () => {
  const code = await read('relay/Code.gs')
  assert.match(code, /RELAY_MASTER_KEY/)
  assert.match(code, /PropertiesService\.getScriptProperties/)
  assert.match(code, /Utilities\.computeHmacSha256Signature/)
  assert.match(code, /safeEqual_/)
  assert.match(code, /isWriteAuthorized_/)
  assert.doesNotMatch(code, /salon_relay_[A-Za-z0-9]{20,}/)
  assert.match(code, /SpreadsheetApp\.openById/)
  assert.doesNotMatch(code, /getActiveSpreadsheet/)
  assert.match(code, /function doGet/)
  assert.match(code, /function doPost/)
  assert.match(code, /action === 'ping'/)
  assert.match(code, /sheetAccessible_/)
  assert.match(code, /validSheetId_/)
  assert.match(code, /whoami/)
  assert.match(code, /upsert_/)
  assert.match(code, /writeBooking_/)
  assert.match(code, /writeExpense_/)
  assert.match(code, /writeTest_/)
  assert.match(code, /stamp_/)
  assert.match(code, /number_/)
  assert.match(code, /Bookings/)
  assert.match(code, /Expenses/)
  assert.match(code, /Connection test/)
})

test('the repository never contains a real relay master key', async () => {
  const code = await read('relay/Code.gs')
  assert.doesNotMatch(code, /salon_relay_[A-Za-z0-9]{20,}/)
  const html = await read('install.html')
  assert.match(html, /YOUR_RELAY_MASTER_KEY/)
  assert.doesNotMatch(html, /const GOOGLE_RELAY_KEY = "[A-Za-z0-9_-]{24,}"/)

  const wf = JSON.parse(await read('salon-full-auto-installer.json'))
  const vars = wf.nodes.find((node) => node.name === 'Config Variables')
  const relayKey = vars.parameters.assignments.assignments.find((item) => item.name === 'google_relay_key')
  assert.ok(relayKey, 'relay key assignment exists')
  assert.match(relayKey.value, /^YOUR_/, 'the repository only carries a placeholder')
})

test('the installer workflow signs a per-Sheet relay URL for the new project', async () => {
  const wf = JSON.parse(await read('salon-full-auto-installer.json'))
  const prepare = wf.nodes.find((node) => node.name === '12. Prepare Config & Keys')
  const rows = wf.nodes.find((node) => node.name === '12b. Prepare Google Settings')
  const save = wf.nodes.find((node) => node.name === '12c. Save Google Settings')
  const gate = wf.nodes.find((node) => node.name === 'Has Google Settings?')

  assert.ok(prepare, 'config preparation node')
  assert.match(prepare.parameters.jsCode, /googleSheetUrl/)
  assert.match(prepare.parameters.jsCode, /google_drive_folder_id/)
  assert.match(prepare.parameters.jsCode, /google_sheet_id/)
  // The shared relay URL/key arrive from the browser and are signed per Sheet.
  assert.match(prepare.parameters.jsCode, /body\.google_relay_url/)
  assert.match(prepare.parameters.jsCode, /body\.google_relay_key/)
  assert.match(prepare.parameters.jsCode, /hmacSha256Hex_/)
  assert.match(prepare.parameters.jsCode, /&sig=/)
  assert.match(prepare.parameters.jsCode, /\?sheet=/)
  // The deployed URL must never contain the master key.
  assert.doesNotMatch(prepare.parameters.jsCode, /&key=/)
  assert.doesNotMatch(prepare.parameters.jsCode, /clientRelayValid/)

  const vars = wf.nodes.find((node) => node.name === 'Config Variables')
  const relayKey = vars.parameters.assignments.assignments.find((item) => item.name === 'google_relay_key')
  assert.ok(relayKey, 'relay key assignment exists')
  assert.match(relayKey.value, /^YOUR_/, 'the repository only carries a placeholder')

  assert.ok(rows, 'google rows node')
  assert.match(rows.parameters.jsCode, /google_sheet_url/)
  assert.match(rows.parameters.jsCode, /google_drive_folder_id/)

  assert.ok(save, 'google save node')
  assert.equal(save.parameters.method, 'POST')
  assert.match(save.parameters.url, /\/rest\/v1\/settings/)
  const prefer = save.parameters.headerParameters.parameters.find((item) => item.name === 'Prefer')
  assert.match(prefer.value, /merge-duplicates/)

  assert.ok(gate, 'google gate node')
  assert.equal(wf.connections['12. Prepare Config & Keys'].main[0][0].node, '12b. Prepare Google Settings')
  assert.equal(wf.connections['12b. Prepare Google Settings'].main[0][0].node, 'Has Google Settings?')
  assert.equal(wf.connections['Has Google Settings?'].main[0][0].node, '12c. Save Google Settings')
  assert.equal(wf.connections['Has Google Settings?'].main[1][0].node, '13. Create Admin User in Auth')
})

test('the success response returns the Google Sheet and Drive links', async () => {
  const wf = JSON.parse(await read('salon-full-auto-installer.json'))
  const respond = wf.nodes.find((node) => node.name === '19. Respond with Live URLs')
  assert.ok(respond)
  assert.match(respond.parameters.responseBody, /google_sheet_link/)
  assert.match(respond.parameters.responseBody, /google_folder_link/)
})
