#!/usr/bin/env node
/*
 * Upload salon-full-auto-installer.json to the n8n instance.
 *
 *   npm run deploy:workflow
 *
 * Credentials are read from N8N_URL + N8N_API_KEY, or from the local file
 * ~/.config/salon/n8n.json (never committed):
 *
 *   { "n8n": { "baseUrl": "https://n8n.example.com", "apiKey": "eyJ…" } }
 *
 * The workflow is matched by name: the existing one is updated (after writing a
 * rollback copy under backups/, which is git-ignored) or a new one is created.
 * The API key is never printed.
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const WORKFLOW_NAME = 'Salon Complete 1-Click OAuth Auto Installer'

/** Only the fields the n8n public API accepts on create/update. */
export function buildPayload(workflow) {
  return {
    name: workflow.name || WORKFLOW_NAME,
    nodes: workflow.nodes || [],
    connections: workflow.connections || {},
    settings: workflow.settings || {}
  }
}

/** A value the repository template contains instead of a real setting. */
export function isPlaceholderValue(value) {
  const text = String(value == null ? '' : value).trim()
  return text === '' || /^YOUR[_-]/i.test(text) || /^%%/.test(text) || /YOUR[_-][A-Z]/i.test(text)
}

function configAssignments(workflow) {
  const node = (workflow && workflow.nodes || []).find((item) => item.name === 'Config Variables')
  return node && node.parameters && node.parameters.assignments
    ? node.parameters.assignments.assignments
    : null
}

/**
 * The committed workflow contains placeholders for secrets. When deploying
 * over an existing workflow, keep the real values already stored in n8n so an
 * upload never blanks out the live credentials.
 */
export function mergeLiveConfig(local, live) {
  const localItems = configAssignments(local)
  const liveItems = configAssignments(live)
  if (!localItems || !liveItems) return local
  const liveValues = new Map(liveItems.map((item) => [item.name, String(item.value == null ? '' : item.value)]))
  for (const item of localItems) {
    const liveValue = liveValues.get(item.name)
    if (isPlaceholderValue(item.value) && liveValue && !isPlaceholderValue(liveValue)) {
      item.value = liveValue
    }
  }
  return local
}

export function credentialsPath() {
  return path.join(homedir(), '.config', 'salon', 'n8n.json')
}

/** Supabase OAuth app credentials (seller-side only, outside the repository). */
export function supabaseOAuthPath() {
  return path.join(homedir(), '.config', 'salon', 'supabase-oauth.json')
}

export async function readSupabaseOAuth() {
  try {
    const saved = JSON.parse(await readFile(supabaseOAuthPath(), 'utf8'))
    return saved && saved.clientId && saved.clientSecret ? saved : null
  } catch {
    return null
  }
}

/**
 * n8n stores the Basic Auth header encrypted in its own database. The public
 * API cannot update a credential in place, so reuse the saved one when it still
 * exists and otherwise create it once.
 */
export function oauthFingerprint(oauth) {
  return createHash('sha256')
    .update(String(oauth.clientId) + ':' + String(oauth.clientSecret))
    .digest('hex')
    .slice(0, 12)
}

export async function ensureBasicAuthCredential(call, oauth) {
  const name = String(oauth.credentialName || 'Supabase OAuth — Salon Provisioner')
  const fingerprint = oauthFingerprint(oauth)
  const savedFingerprint = String(oauth.credentialFingerprint || oauth.fingerprint || '')
  let staleId = ''

  if (oauth.credentialId) {
    try {
      const existing = await call('GET', '/api/v1/credentials/' + encodeURIComponent(oauth.credentialId))
      if (existing && existing.id) {
        // Same secret (or an older deploy that did not record a fingerprint): reuse.
        if (!savedFingerprint || savedFingerprint === fingerprint) {
          return { id: String(existing.id), name: String(existing.name || name), fingerprint }
        }
        staleId = String(existing.id) // the stored secret is from an older client
      }
    } catch { /* deleted in n8n: fall through */ }
  }

  if (!staleId) {
    const list = await call('GET', '/api/v1/credentials?limit=200')
    const found = ((list && list.data) || []).find((item) => item && item.name === name && item.type === 'httpBasicAuth')
    if (found) {
      if (!savedFingerprint) return { id: String(found.id), name: String(found.name), fingerprint }
      staleId = String(found.id)
    }
  }

  const created = await call('POST', '/api/v1/credentials', {
    name,
    type: 'httpBasicAuth',
    data: { user: String(oauth.clientId), password: String(oauth.clientSecret) }
  })
  return { id: String(created.id), name: String(created.name || name), fingerprint, staleId }
}

/** Remember which credential (and which secret version) is live in n8n. */
export async function rememberCredential(credential) {
  try {
    const file = supabaseOAuthPath()
    const saved = JSON.parse(await readFile(file, 'utf8'))
    saved.credentialId = credential.id
    saved.credentialFingerprint = credential.fingerprint
    await writeFile(file, JSON.stringify(saved, null, 2) + '\n', 'utf8')
  } catch { /* rotation still works; it just recreates next time */ }
}

/** Attach the Basic Auth credential the Supabase token exchange expects. */
export function attachSupabaseCredential(workflow, credential) {
  const node = ((workflow && workflow.nodes) || []).find((item) => item.name === '4. Supabase Exchange Token')
  if (!node) return false
  node.credentials = { httpBasicAuth: { id: String(credential.id), name: String(credential.name) } }
  return true
}

/** Keep credential links a live workflow already has when the repo omits them. */
export function preserveLiveCredentials(local, live) {
  const liveNodes = new Map(((live && live.nodes) || []).map((node) => [node.name, node]))
  for (const node of (local && local.nodes) || []) {
    const liveNode = liveNodes.get(node.name)
    if (!node.credentials && liveNode && liveNode.credentials) node.credentials = liveNode.credentials
  }
  return local
}

/** Environment wins; otherwise the per-user credentials file. */
export async function loadCredentials(env = process.env) {
  const url = String(env.N8N_URL || '').trim().replace(/\/+$/, '')
  const key = String(env.N8N_API_KEY || '').trim()
  if (url && key) return { url, key, source: 'environment' }
  try {
    const saved = JSON.parse(await readFile(credentialsPath(), 'utf8'))
    const n8n = saved.n8n || {}
    if (n8n.baseUrl && n8n.apiKey) {
      return { url: String(n8n.baseUrl).replace(/\/+$/, ''), key: String(n8n.apiKey), source: credentialsPath() }
    }
  } catch { /* no saved credentials */ }
  throw new Error('لم أجد بيانات اعتماد n8n. عيّن N8N_URL وN8N_API_KEY أو أنشئ ' + credentialsPath())
}

export function findByName(workflows, name = WORKFLOW_NAME) {
  return (workflows || []).find((w) => w.name === name) || null
}

async function main() {
  const { url, key, source } = await loadCredentials()
  console.log('\n=== رفع workflow إلى n8n ===\n')
  console.log('  n8n: ' + url + '  (الاعتماد من: ' + source + ')')

  const local = JSON.parse(await readFile(path.join(root, 'salon-full-auto-installer.json'), 'utf8'))
  console.log('  الملف المحلي: ' + (local.nodes || []).length + ' عقدة')

  const headers = { 'X-N8N-API-KEY': key, 'Content-Type': 'application/json', Accept: 'application/json' }
  const call = async (method, route, body) => {
    const res = await fetch(url + route, { method, headers, body: body ? JSON.stringify(body) : undefined })
    const text = await res.text()
    let data
    try { data = JSON.parse(text) } catch { data = text }
    if (!res.ok) throw new Error(method + ' ' + route + ' -> ' + res.status + ' ' + String(text).slice(0, 200))
    return data
  }

  const list = await call('GET', '/api/v1/workflows?limit=100')
  const existing = findByName(list.data)
  let full = null
  if (existing) {
    full = await call('GET', '/api/v1/workflows/' + existing.id)
    const dir = path.join(root, 'backups')
    await mkdir(dir, { recursive: true })
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const backup = path.join(dir, 'n8n-' + existing.id + '-' + stamp + '.json')
    await writeFile(backup, JSON.stringify(full, null, 2))
    console.log('  نسخة احتياطية: ' + path.relative(root, backup))
    const before = JSON.stringify(local)
    mergeLiveConfig(local, full)
    if (JSON.stringify(local) !== before) console.log('  تم الحفاظ على القيم الحقيقية من n8n بدل placeholders الملف.')
    preserveLiveCredentials(local, full)
  }

  const oauth = await readSupabaseOAuth()
  let oauthCredential = null
  if (oauth) {
    oauthCredential = await ensureBasicAuthCredential(call, oauth)
    if (attachSupabaseCredential(local, oauthCredential)) {
      console.log('  Supabase OAuth: ✅ HTTP Basic Auth مربوط (' + oauthCredential.name + ')')
    }
  }

  const payload = buildPayload(local)
  console.log('  عدد العقد للرفع: ' + payload.nodes.length)

  const saved = existing
    ? await call('PUT', '/api/v1/workflows/' + existing.id, payload)
    : await call('POST', '/api/v1/workflows', payload)

  const verify = await call('GET', '/api/v1/workflows/' + saved.id)
  const vars = (verify.nodes || []).find((n) => n.name === 'Config Variables')
  const assignments = vars && vars.parameters && vars.parameters.assignments
    ? vars.parameters.assignments.assignments
    : []
  const gid = assignments.find((a) => a.name === 'google_client_id')

  console.log('  ✅ ' + (existing ? 'حُدّث' : 'أُنشئ') + ': ' + verify.id + ' — ' + verify.nodes.length + ' عقدة')
  console.log('  google_client_id: ' + (gid ? gid.value : '❌ مفقود'))
  console.log('  مفعّل: ' + (verify.active ? 'نعم' : 'لا (فعّله من واجهة n8n بعد تعبئة Config Variables)'))

  if (oauthCredential) {
    await rememberCredential(oauthCredential)
    if (oauthCredential.staleId && oauthCredential.staleId !== oauthCredential.id) {
      try {
        await call('DELETE', '/api/v1/credentials/' + encodeURIComponent(oauthCredential.staleId))
        console.log('  تم حذف اعتماد Supabase OAuth القديم بعد استبداله.')
      } catch { /* the old credential is already gone */ }
    }
  }
  console.log('')
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isMain) {
  main().catch((error) => {
    console.error('\n❌ ' + (error && error.message ? error.message : error))
    process.exitCode = 1
  })
}
