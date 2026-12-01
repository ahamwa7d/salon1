import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { homedir } from 'node:os'
import { buildPayload, findByName, loadCredentials, credentialsPath, supabaseOAuthPath, isPlaceholderValue, mergeLiveConfig, attachSupabaseCredential, preserveLiveCredentials, ensureBasicAuthCredential, oauthFingerprint } from './upload-workflow.mjs'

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

test('attachSupabaseCredential links Basic Auth to the token exchange node', () => {
  const wf = { nodes: [{ name: '4. Supabase Exchange Token', type: 'n8n-nodes-base.httpRequest' }] }
  const ok = attachSupabaseCredential(wf, { id: 'abc123', name: 'Supabase OAuth' })
  assert.equal(ok, true)
  assert.deepEqual(wf.nodes[0].credentials, { httpBasicAuth: { id: 'abc123', name: 'Supabase OAuth' } })
  assert.equal(attachSupabaseCredential({ nodes: [] }, { id: 'x', name: 'y' }), false)
})

test('preserveLiveCredentials keeps credential links the repository does not carry', () => {
  const local = {
    nodes: [
      { name: '4. Supabase Exchange Token' },
      { name: '5. Get Supabase Org ID' }
    ]
  }
  const live = {
    nodes: [
      { name: '4. Supabase Exchange Token', credentials: { httpBasicAuth: { id: 'live1', name: 'Live' } } },
      { name: '5. Get Supabase Org ID' }
    ]
  }
  preserveLiveCredentials(local, live)
  assert.deepEqual(local.nodes[0].credentials, { httpBasicAuth: { id: 'live1', name: 'Live' } })
  assert.equal(local.nodes[1].credentials, undefined)
})

test('the Supabase OAuth credentials file lives outside the repository', () => {
  const file = supabaseOAuthPath()
  assert.ok(file.endsWith(path.join('.config', 'salon', 'supabase-oauth.json')), file)
  assert.ok(file.startsWith(homedir()), file)
  assert.equal(file.startsWith(path.join(process.cwd(), '')), false)
})

function fakeN8n(initial = []) {
  let seq = initial.length
  const store = new Map(initial.map((item) => [item.id, { ...item }]))
  const calls = []
  const call = async (method, route, body) => {
    calls.push({ method, route, body })
    if (method === 'GET' && route.startsWith('/api/v1/credentials?')) {
      return { data: [...store.values()].map(({ id, name, type }) => ({ id, name, type })) }
    }
    if (method === 'GET' && route.startsWith('/api/v1/credentials/')) {
      const id = decodeURIComponent(route.split('/').pop())
      if (!store.has(id)) throw new Error('404')
      const item = store.get(id)
      return { id: item.id, name: item.name, type: item.type }
    }
    if (method === 'POST' && route === '/api/v1/credentials') {
      const id = 'cred' + (++seq)
      store.set(id, { id, name: body.name, type: body.type, data: body.data })
      return { id, name: body.name, type: body.type }
    }
    if (method === 'DELETE' && route.startsWith('/api/v1/credentials/')) {
      store.delete(decodeURIComponent(route.split('/').pop()))
      return {}
    }
    throw new Error('unexpected ' + method + ' ' + route)
  }
  return { call, calls, store }
}

test('ensureBasicAuthCredential creates the Basic Auth credential once', async () => {
  const n8n = fakeN8n()
  const oauth = { clientId: 'cid', clientSecret: 'csecret' }
  const result = await ensureBasicAuthCredential(n8n.call, oauth)
  assert.equal(result.id, 'cred1')
  assert.equal(result.fingerprint, oauthFingerprint(oauth))
  const post = n8n.calls.find((item) => item.method === 'POST')
  assert.deepEqual(post.body.data, { user: 'cid', password: 'csecret' })
  assert.equal(post.body.type, 'httpBasicAuth')
  assert.equal(JSON.stringify(post.body.name).includes('csecret'), false)
})

test('ensureBasicAuthCredential reuses a credential for the same secret', async () => {
  const oauth = { clientId: 'cid', clientSecret: 'csecret', credentialId: 'cred1', credentialFingerprint: oauthFingerprint({ clientId: 'cid', clientSecret: 'csecret' }) }
  const n8n = fakeN8n([{ id: 'cred1', name: 'Supabase OAuth — Salon Provisioner', type: 'httpBasicAuth' }])
  const result = await ensureBasicAuthCredential(n8n.call, oauth)
  assert.equal(result.id, 'cred1')
  assert.equal(n8n.calls.some((item) => item.method === 'POST'), false)
})

test('ensureBasicAuthCredential replaces a credential after the secret changes', async () => {
  const old = oauthFingerprint({ clientId: 'cid', clientSecret: 'old' })
  const oauth = { clientId: 'cid', clientSecret: 'new', credentialId: 'cred1', credentialFingerprint: old }
  const n8n = fakeN8n([{ id: 'cred1', name: 'Supabase OAuth — Salon Provisioner', type: 'httpBasicAuth' }])
  const result = await ensureBasicAuthCredential(n8n.call, oauth)
  assert.notEqual(result.id, 'cred1')
  assert.equal(result.staleId, 'cred1')
  const post = n8n.calls.find((item) => item.method === 'POST')
  assert.equal(post.body.data.password, 'new')
})

test('ensureBasicAuthCredential adopts an existing credential by name', async () => {
  const n8n = fakeN8n([{ id: 'cred9', name: 'Supabase OAuth — Salon Provisioner', type: 'httpBasicAuth' }])
  const result = await ensureBasicAuthCredential(n8n.call, { clientId: 'cid', clientSecret: 'csecret' })
  assert.equal(result.id, 'cred9')
  assert.equal(n8n.calls.some((item) => item.method === 'POST'), false)
})
