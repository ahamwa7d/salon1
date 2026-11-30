import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { homedir } from 'node:os'
import { buildPayload, findByName, loadCredentials, credentialsPath } from './upload-workflow.mjs'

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
