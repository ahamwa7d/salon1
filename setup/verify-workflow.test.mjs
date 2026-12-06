import test from 'node:test'
import assert from 'node:assert/strict'
import { isPlaceholder, readAssignments, inspectWorkflow, checkMasterProject, REQUIRED } from './verify-workflow.mjs'

const ID = '890879430770-as41nbt8u12q320vpoc01e2tc3qcrlgi.apps.googleusercontent.com'

function workflow(overrides = {}) {
  const values = Object.assign({
    master_supabase_url: 'https://abcdefghijklmnopqrst.supabase.co',
    master_service_role_key: 'eyJhbGciOi-real',
    github_client_id: 'Iv1.abc123',
    github_client_secret: 'ghs_real',
    evo_instance: 'salon-demo',
    evo_apikey: 'evo-real',
    organization_id: '',
    google_client_id: ID,
    google_relay_url: 'https://script.google.com/macros/s/deployment/exec',
    google_relay_key: 'relay-key-real'
  }, overrides)
  return {
    id: 'wf1',
    name: 'Salon Complete 1-Click OAuth Auto Installer',
    active: false,
    nodes: [
      {
        name: 'Config Variables',
        type: 'n8n-nodes-base.set',
        parameters: { assignments: { assignments: Object.entries(values).map(([name, value]) => ({ name, value })) } }
      },
      {
        name: '4. Supabase Exchange Token',
        type: 'n8n-nodes-base.httpRequest',
        parameters: {},
        credentials: { httpBasicAuth: { id: 'c1', name: 'Supabase OAuth' } }
      },
      {
        name: 'Webhook Trigger',
        type: 'n8n-nodes-base.webhook',
        parameters: { path: 'salon-auto-install' }
      }
    ]
  }
}

test('isPlaceholder spots the YOUR_… and empty defaults', () => {
  assert.equal(isPlaceholder('YOUR_MASTER_SERVICE_ROLE_KEY'), true)
  assert.equal(isPlaceholder('https://YOUR_MASTER_PROJECT.supabase.co'), true)
  assert.equal(isPlaceholder(''), true)
  assert.equal(isPlaceholder(undefined), true)
  assert.equal(isPlaceholder('https://real.supabase.co'), false)
  assert.equal(isPlaceholder("={{ 'Sln@' + Math.random() }}"), false)
})

test('readAssignments maps Config Variables to plain values', () => {
  const values = readAssignments(workflow().nodes)
  assert.equal(values.github_client_id, 'Iv1.abc123')
  assert.equal(Object.keys(values).length, 10)
})

test('inspectWorkflow reports a fully configured workflow as ready', () => {
  const info = inspectWorkflow(workflow())
  assert.deepEqual(info.missing, [])
  assert.equal(info.googleClientId, true)
  assert.equal(info.supabaseOAuthCredential, true)
  assert.equal(info.webhookPath, 'salon-auto-install')
  assert.equal(info.active, false)
})

test('inspectWorkflow lists every placeholder that is still missing', () => {
  const info = inspectWorkflow(workflow({
    master_supabase_url: 'https://YOUR_MASTER_PROJECT.supabase.co',
    master_service_role_key: 'YOUR_MASTER_SERVICE_ROLE_KEY',
    evo_apikey: ''
  }))
  assert.deepEqual(info.missing.sort(), ['evo_apikey', 'master_service_role_key', 'master_supabase_url'].sort())
  assert.equal(info.missing.length, 3)
})

test('the shared relay stays optional because per-client relays are the default', () => {
  const info = inspectWorkflow(workflow({
    google_relay_url: 'YOUR_GOOGLE_RELAY_EXEC_URL',
    google_relay_key: 'YOUR_GOOGLE_RELAY_KEY'
  }))
  assert.deepEqual(info.missing, [])
  assert.ok(info.optional.includes('google_relay_url'))
  assert.ok(info.optional.includes('google_relay_key'))
})

test('inspectWorkflow notices a missing Supabase OAuth credential', () => {
  const wf = workflow()
  wf.nodes = wf.nodes.map((n) => (n.name === '4. Supabase Exchange Token' ? { ...n, credentials: undefined } : n))
  const info = inspectWorkflow(wf)
  assert.equal(info.supabaseOAuthCredential, false)
})

test('every required variable is also a real Config Variable name', () => {
  const names = Object.keys(readAssignments(workflow().nodes))
  for (const name of REQUIRED) assert.ok(names.includes(name), name + ' is missing from the fixture')
})

const reply = (status, body) => async () => ({ status, json: async () => body })

test('checkMasterProject accepts a readable licence table', async () => {
  const result = await checkMasterProject({
    url: 'https://master.supabase.co',
    key: 'sb_secret_test',
    fetchImpl: reply(200, [{ license_key: 'TEST-1234', status: 'active' }])
  })
  assert.deepEqual(result, { ok: true, count: 1, activeCount: 1, hasTest: true })
})

test('checkMasterProject flags a readable table without the test licence', async () => {
  const result = await checkMasterProject({
    url: 'https://master.supabase.co',
    key: 'sb_secret_test',
    fetchImpl: reply(200, [{ license_key: 'OTHER', status: 'active' }])
  })
  assert.equal(result.ok, true)
  assert.equal(result.hasTest, false)
  assert.equal(result.activeCount, 1)
})

test('checkMasterProject recognises missing grants and a missing table', async () => {
  const grants = await checkMasterProject({ url: 'https://x.supabase.co', key: 'k', fetchImpl: reply(403, { code: '42501' }) })
  assert.deepEqual(grants, { ok: false, status: 403, reason: 'grants' })
  const table = await checkMasterProject({ url: 'https://x.supabase.co', key: 'k', fetchImpl: reply(404, { code: 'PGRST205' }) })
  assert.deepEqual(table, { ok: false, status: 404, reason: 'table' })
})

test('checkMasterProject reports missing values and network errors', async () => {
  assert.deepEqual(await checkMasterProject({ url: '', key: 'k' }), { ok: false, reason: 'missing' })
  const failed = await checkMasterProject({
    url: 'https://x.supabase.co',
    key: 'k',
    fetchImpl: async () => { throw new Error('offline') }
  })
  assert.deepEqual(failed, { ok: false, reason: 'offline' })
})
