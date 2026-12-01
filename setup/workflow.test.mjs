import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

async function workflow() {
  return JSON.parse(await readFile(path.join(root, 'salon-full-auto-installer.json'), 'utf8'))
}

test('the n8n workflow carries a real google_client_id into every new site', async () => {
  const wf = await workflow()
  const vars = wf.nodes.find((node) => node.name === 'Config Variables')
  assert.ok(vars, 'Config Variables node exists')
  const assignment = vars.parameters.assignments.assignments.find((item) => item.name === 'google_client_id')
  assert.ok(assignment, 'google_client_id assignment exists')
  // A public OAuth client id, never the YOUR_… placeholder and never a secret.
  assert.match(assignment.value, /^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/)
  assert.doesNotMatch(assignment.value, /^YOUR_/)
  assert.doesNotMatch(assignment.value, /service_role|secret/i)
})

test('the config step writes GOOGLE_CLIENT_ID from the workflow variable', async () => {
  const wf = await workflow()
  const prepare = wf.nodes.find((node) => node.name === '12. Prepare Config & Keys')
  assert.ok(prepare, 'config preparation node exists')
  const code = prepare.parameters.jsCode
  assert.match(code, /google_client_id/)
  assert.match(code, /GOOGLE_CLIENT_ID/)
  assert.match(code, /window\.APP_CONFIG/)
})

test('install.html posts the salon slug to the n8n webhook', async () => {
  const html = await readFile(path.join(root, 'install.html'), 'utf8')
  assert.match(html, /N8N_WEBHOOK_URL/)
  assert.match(html, /salon_slug/)
  assert.match(html, /fetch\(N8N_WEBHOOK_URL/)
})

test('an unknown licence still reaches the invalid-licence responder', async () => {
  const wf = await workflow()
  const check = wf.nodes.find((node) => node.name === 'Check License Key')
  assert.equal(check.alwaysOutputData, true, 'an empty lookup must still emit one item')
  const invalid = wf.nodes.find((node) => node.name === 'Respond Invalid License')
  assert.equal(invalid.parameters.responseCode, 403)
  assert.match(invalid.parameters.responseBody, /success: false/)
  const gate = wf.nodes.find((node) => node.name === 'Is License Valid?')
  assert.match(gate.parameters.conditions.conditions[0].leftValue, /\$json\.id/)
})

test('install.html and the workflow share the Supabase OAuth client id', async () => {
  const html = await readFile(path.join(root, 'install.html'), 'utf8')
  const match = html.match(/SUPABASE_CLIENT_ID = "([^"]+)"/)
  assert.ok(match, 'SUPABASE_CLIENT_ID constant exists')
  assert.match(match[1], /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)
  const wf = await workflow()
  const vars = wf.nodes.find((node) => node.name === 'Config Variables')
  const assignment = vars.parameters.assignments.assignments.find((item) => item.name === 'supabase_client_id')
  assert.equal(assignment.value, match[1])
  assert.doesNotMatch(assignment.value, /^YOUR_/)
})

test('install.html accepts an optional custom domain and shows DNS records', async () => {
  const html = await readFile(path.join(root, 'install.html'), 'utf8')
  assert.match(html, /id="custom_domain"/)
  assert.match(html, /id="dns-box"/)
  assert.match(html, /185\.199\.108\.153/)
  assert.match(html, /custom_domain: state\.custom_domain\.trim\(\)/)
})

test('the installer sets the GitHub Pages CNAME when a domain is supplied', async () => {
  const wf = await workflow()
  const gate = wf.nodes.find((node) => node.name === 'Has Custom Domain?')
  const domain = wf.nodes.find((node) => node.name === '15b. Set Custom Domain')
  assert.ok(gate, 'domain gate node exists')
  assert.ok(domain, 'custom-domain node exists')
  assert.equal(domain.parameters.method, 'PATCH')
  assert.match(domain.parameters.url, /\/pages'/)
  assert.match(domain.parameters.jsonBody, /cname:/)
  assert.equal(wf.connections['15. Enable GitHub Pages'].main[0][0].node, 'Has Custom Domain?')
  assert.equal(wf.connections['Has Custom Domain?'].main[0][0].node, '15b. Set Custom Domain')
  assert.equal(wf.connections['Has Custom Domain?'].main[1][0].node, '16. Check WhatsApp Number')
})

test('the sales banner and buy page stay on the seller host only', async () => {
  const home = await readFile(path.join(root, 'index.html'), 'utf8')
  const buy = await readFile(path.join(root, 'buy.html'), 'utf8')
  assert.match(home, /includes\(location\.hostname\)/)
  assert.match(home, /wa\.me\/97333999819/)
  assert.match(buy, /location\.replace\('index\.html'\)/)
  assert.match(buy, /33999819/)
  assert.match(buy, /id="company_website"/)
})
