import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (name) => readFile(path.join(root, name), 'utf8')

test('install.html creates the Sheet, Drive folder and private relay after Google consent', async () => {
  const html = await read('install.html')
  assert.match(html, /accounts\.google\.com\/gsi\/client/)
  assert.match(html, /initTokenClient/)
  assert.match(html, /drive\.file/)
  assert.match(html, /auth\/spreadsheets/)
  assert.match(html, /auth\/script\.projects/)
  assert.match(html, /auth\/script\.deployments/)
  assert.match(html, /sheets\.googleapis\.com\/v4\/spreadsheets/)
  assert.match(html, /drive\/v3\/files/)
  assert.match(html, /script\.googleapis\.com\/v1/)
  assert.match(html, /\/deployments/)
  assert.match(html, /relay\/ClientRelay\.gs/)
  assert.match(html, /__SHEET_ID__/)
  assert.match(html, /__CLIENT_KEY__/)
  assert.match(html, /__INSTALLER_ORIGIN__/)
  assert.match(html, /authorizeRelayPopup/)
  assert.match(html, /salon-relay-authorized/)
  assert.match(html, /action=authorize/)
  assert.match(html, /relaySelfTest/)
  assert.match(html, /Installer readiness check/)
  assert.match(html, /google_sheet_id:\s*state\.google_sheet_id/)
  assert.match(html, /google_drive_folder_id:\s*state\.google_drive_folder_id/)
  assert.match(html, /google_relay_url:\s*state\.google_relay_url/)
  assert.match(html, /google_relay_key:\s*state\.google_relay_key/)
  // The seller must not be added to the client's Sheet, and no master key is
  // ever shipped in the public installer page.
  assert.doesNotMatch(html, /GOOGLE_RELAY_EMAIL/)
  assert.doesNotMatch(html, /emailAddress:\s*relayEmail/)
  assert.doesNotMatch(html, /Yousef_h@live\.com/)
  assert.doesNotMatch(html, /GOOGLE_RELAY_KEY/)
  assert.doesNotMatch(html, /MASTER_KEY/)
  assert.doesNotMatch(html, /google_sheet_url:\s*state\.google_sheet_url/)
  // The success screen must state the privacy guarantee and offer OAuth revoke
  // links for the three providers.
  assert.match(html, /github\.com\/settings\/applications/)
  assert.match(html, /supabase\.com\/dashboard\/account\/apps/)
  assert.match(html, /myaccount\.google\.com\/permissions/)
  assert.match(html, /لا يحتفظ مزوّد الخدمة بأي وصول/)
})

test('install.html never asks for a Google password', async () => {
  const html = await read('install.html')
  assert.doesNotMatch(html, /google[_-]?password/i)
  assert.doesNotMatch(html, /gmail[_-]?password/i)
  assert.match(html, /كلمة مرور لوحة الإدارة/)
})

test('the shared relay opens the Sheet by id and upserts records', async () => {
  const code = await read('relay/Code.gs')
  assert.match(code, /RELAY_MASTER_KEY/)
  assert.match(code, /PropertiesService\.getScriptProperties/)
  assert.match(code, /Utilities\.computeHmacSha256Signature/)
  assert.match(code, /safeEqual_/)
  assert.match(code, /isWriteAuthorized_/)
  assert.doesNotMatch(code, /salon_relay_[A-Za-z0-9]{20,}/)
  assert.match(code, /SpreadsheetApp\.openById/)
  assert.doesNotMatch(code, /getActiveSpreadsheet/)
  assert.match(code, /function doPost/)
  assert.match(code, /whoami/)
  assert.match(code, /upsert_/)
  assert.match(code, /writeBooking_/)
  assert.match(code, /writeExpense_/)
  assert.match(code, /writeTest_/)
})

test('the per-client relay is keyed, private and supports the one-time Allow page', async () => {
  const code = await read('relay/ClientRelay.gs')
  assert.match(code, /__SHEET_ID__/)
  assert.match(code, /__CLIENT_KEY__/)
  assert.match(code, /__INSTALLER_ORIGIN__/)
  assert.match(code, /SpreadsheetApp\.openById/)
  assert.match(code, /safeEqual_/)
  assert.match(code, /CLIENT_KEY/)
  assert.match(code, /action[\s\S]*authorize/)
  assert.match(code, /postMessage/)
  assert.match(code, /salon-relay-authorized/)
  assert.match(code, /whoami/)
  assert.match(code, /function doPost/)
  assert.doesNotMatch(code, /RELAY_MASTER_KEY/)
  assert.doesNotMatch(code, /getActiveSpreadsheet/)
  assert.doesNotMatch(code, /salon_relay_[A-Za-z0-9]{20,}/)
})

test('the repository never contains a real relay master key', async () => {
  const codes = [await read('relay/Code.gs'), await read('relay/ClientRelay.gs')]
  for (const code of codes) {
    assert.doesNotMatch(code, /salon_relay_[A-Za-z0-9]{20,}/)
  }
  const wf = JSON.parse(await read('salon-full-auto-installer.json'))
  const vars = wf.nodes.find((node) => node.name === 'Config Variables')
  const relayKey = vars.parameters.assignments.assignments.find((item) => item.name === 'google_relay_key')
  assert.ok(relayKey, 'relay key assignment exists')
  assert.match(relayKey.value, /^YOUR_/, 'the repository only carries a placeholder')
})

test('the installer workflow saves the Google settings into the new project', async () => {
  const wf = JSON.parse(await read('salon-full-auto-installer.json'))
  const prepare = wf.nodes.find((node) => node.name === '12. Prepare Config & Keys')
  const rows = wf.nodes.find((node) => node.name === '12b. Prepare Google Settings')
  const save = wf.nodes.find((node) => node.name === '12c. Save Google Settings')
  const gate = wf.nodes.find((node) => node.name === 'Has Google Settings?')

  assert.ok(prepare, 'config preparation node')
  assert.match(prepare.parameters.jsCode, /googleSheetUrl/)
  assert.match(prepare.parameters.jsCode, /google_drive_folder_id/)
  assert.match(prepare.parameters.jsCode, /google_sheet_id/)
  // The per-client URL/key arrive from the browser and win over the shared
  // fallback relay.
  assert.match(prepare.parameters.jsCode, /body\.google_relay_url/)
  assert.match(prepare.parameters.jsCode, /body\.google_relay_key/)
  assert.match(prepare.parameters.jsCode, /clientRelayValid/)
  assert.match(prepare.parameters.jsCode, /\?key=/)
  // Manual/legacy installs can still use the shared signed relay.
  assert.match(prepare.parameters.jsCode, /google_relay_url/)
  assert.match(prepare.parameters.jsCode, /google_relay_key/)
  assert.match(prepare.parameters.jsCode, /hmacSha256Hex_/)
  assert.match(prepare.parameters.jsCode, /&sig=/)
  assert.doesNotMatch(prepare.parameters.jsCode, /&key=/)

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
