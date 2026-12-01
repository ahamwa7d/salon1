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
  console.log('')
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isMain) {
  main().catch((error) => {
    console.error('\n❌ ' + (error && error.message ? error.message : error))
    process.exitCode = 1
  })
}
