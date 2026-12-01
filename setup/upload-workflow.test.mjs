import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { homedir } from 'node:os'
import { buildPayload, findByName, loadCredentials, credentialsPath, isPlaceholderValue, mergeLiveConfig } from './upload-workflow.mjs'

test('buildPayload keeps only fields the n8n public API accepts', () => {
  const payload = buildPayload({
    name: 'Salon Complete 1-Click OAuth Auto Installer',
    nodes: [{ name: 'Webhook Trigger' }],
    connections: { a: {} },
    settings: { executionOrder: 'v1' },
    active: false,
    versionId: 'abc',
    pinData: { x: 1 }
  })
  assert.deepEqual(Object.keys(payload).sort(), ['connections', 'name', 'nodes', 'settings'])
  assert.equal(payload.active, undefined)
  assert.equal(payload.versionId, undefined)
  assert.equal(payload.pinData, undefined)
  assert.equal(payload.nodes.length, 1)
})

test('findByName matches the installer workflow exactly', () => {
  const list = [{ id: '1', name: 'Other' }, { id: '2', name: 'Salon Complete 1-Click OAuth Auto Installer' }]
  assert.equal(findByName(list).id, '2')
  assert.equal(findByName([]), null)
  assert.equal(findByName(undefined), null)
})

test('loadCredentials prefers N8N_URL and N8N_API_KEY from the environment', async () => {
  const creds = await loadCredentials({
    N8N_URL: 'https://n8n.example.com/',
    N8N_API_KEY: '  eyJtest  '
  })
  assert.equal(creds.url, 'https://n8n.example.com')
  assert.equal(creds.key, 'eyJtest')
  assert.equal(creds.source, 'environment')
})

test('credentialsPath lives outside the repository', () => {
  const file = credentialsPath()
  assert.ok(file.endsWith(path.join('.config', 'salon', 'n8n.json')), file)
  assert.ok(file.startsWith(homedir()), file)
  assert.equal(file.startsWith(path.join(process.cwd(), '')), false)
})

test('isPlaceholderValue recognises template values, not real settings', () => {
  for (const value of ['', 'YOUR_GITHUB_CLIENT_ID', 'https://YOUR-PROJECT.supabase.co', '%%SECRET%%', 'your-domain.com']) {
    assert.equal(isPlaceholderValue(value), true, value)
  }
  for (const value of ['Ov23lilAW97tLXvvMobS', 'https://abc.supabase.co', '33999819', 'n8n.awj-bh.cloud']) {
    assert.equal(isPlaceholderValue(value), false, value)
  }
})

test('mergeLiveConfig keeps live secrets when the repo has placeholders', () => {
  const local = {
    nodes: [{
      name: 'Config Variables',
      parameters: { assignments: { assignments: [
        { name: 'github_client_id', value: 'YOUR_GITHUB_CLIENT_ID' },
        { name: 'master_supabase_url', value: 'https://YOUR-PROJECT.supabase.co' },
        { name: 'template_repo', value: 'salon1' }
      ] } }
    }]
  }
  const live = {
    nodes: [{
      name: 'Config Variables',
      parameters: { assignments: { assignments: [
        { name: 'github_client_id', value: 'Ov23real' },
        { name: 'master_supabase_url', value: 'https://real.supabase.co' },
        { name: 'template_repo', value: 'ignored-template' }
      ] } }
    }]
  }
  mergeLiveConfig(local, live)
  const values = Object.fromEntries(local.nodes[0].parameters.assignments.assignments.map((item) => [item.name, item.value]))
  assert.equal(values.github_client_id, 'Ov23real')
  assert.equal(values.master_supabase_url, 'https://real.supabase.co')
  assert.equal(values.template_repo, 'salon1')
})
