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
