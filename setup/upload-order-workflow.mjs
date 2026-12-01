#!/usr/bin/env node
/*
 * Upload and activate the "Salon Order Notify" workflow.
 *
 *   npm run deploy:order-workflow
 *   npm run deploy:order-workflow -- --test
 *
 * The committed template (salon-order-notify.json) contains placeholders only.
 * Evolution values are read at deploy time from ~/.config/salon/n8n.json
 * (section "evolution") and are never written back to the repository.
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const WORKFLOW_NAME = 'Salon Order Notify'
const WEBHOOK_PATH = 'salon-order'

export function applyEvolutionConfig(workflow, evolution) {
  const node = (workflow.nodes || []).find((item) => item.name === 'Config Variables')
  if (!node || !node.parameters || !node.parameters.assignments) return workflow
  const wanted = {
    evo_api_url: String(evolution.baseUrl || '').replace(/\/+$/, ''),
    evo_instance: String(evolution.instance || ''),
    evo_apikey: String(evolution.apiKey || ''),
    seller_whatsapp: String(evolution.owner || evolution.sellerNumber || '').replace(/\D/g, '')
  }
  for (const item of node.parameters.assignments.assignments) {
    if (Object.prototype.hasOwnProperty.call(wanted, item.name) && wanted[item.name]) item.value = wanted[item.name]
  }
  return workflow
}

export function webhookUrl(baseUrl, webhookPath = WEBHOOK_PATH) {
  return String(baseUrl).replace(/\/+$/, '') + '/webhook/' + webhookPath
}

async function loadSettings(env = process.env) {
  const file = path.join(homedir(), '.config', 'salon', 'n8n.json')
  const saved = JSON.parse(await readFile(file, 'utf8'))
  const n8n = saved.n8n || {}
  const evolution = saved.evolution || {}
  const envUrl = String(env.N8N_URL || '').replace(/\/+$/, '')
  const envKey = String(env.N8N_API_KEY || '')
  // A key in the environment without its URL is usually stale; require both.
  const useEnv = Boolean(envUrl && envKey)
  const url = useEnv ? envUrl : String(n8n.baseUrl || '').replace(/\/+$/, '')
  const key = useEnv ? envKey : String(n8n.apiKey || '')
  if (!url || !key) throw new Error('N8N credentials are missing in ' + file)
  if (env.ORDER_SELLER_WHATSAPP) evolution.owner = env.ORDER_SELLER_WHATSAPP
  return { url, key, evolution, file }
}

async function main() {
  const { url, key, evolution, file } = await loadSettings()
  const headers = { 'X-N8N-API-KEY': key, 'Content-Type': 'application/json', Accept: 'application/json' }
  const call = async (method, route, body) => {
    const res = await fetch(url + route, { method, headers, body: body ? JSON.stringify(body) : undefined })
    const text = await res.text()
    let data
    try { data = JSON.parse(text) } catch { data = text }
    if (!res.ok) throw new Error(method + ' ' + route + ' -> ' + res.status + ' ' + String(text).slice(0, 240))
    return data
  }

  console.log('\n=== رفع workflow إشعار الطلبات ===\n')
  const local = JSON.parse(await readFile(path.join(root, 'salon-order-notify.json'), 'utf8'))
  applyEvolutionConfig(local, evolution)
  console.log('  الإعدادات من: ' + file + ' (لا تُرفع للمستودع)')

  const list = await call('GET', '/api/v1/workflows?limit=100')
  const existing = (list.data || []).find((item) => item.name === WORKFLOW_NAME)

  if (existing) {
    const full = await call('GET', '/api/v1/workflows/' + existing.id)
    const dir = path.join(root, 'backups')
    await mkdir(dir, { recursive: true })
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    await writeFile(path.join(dir, 'n8n-order-' + existing.id + '-' + stamp + '.json'), JSON.stringify(full, null, 2))
  }

  const payload = { name: WORKFLOW_NAME, nodes: local.nodes, connections: local.connections, settings: local.settings }
  const saved = existing
    ? await call('PUT', '/api/v1/workflows/' + existing.id, payload)
    : await call('POST', '/api/v1/workflows', payload)

  try {
    await call('POST', '/api/v1/workflows/' + saved.id + '/activate')
  } catch (error) {
    // Older n8n versions expose activation as a PATCH on the workflow.
    await call('PATCH', '/api/v1/workflows/' + saved.id, { active: true })
  }

  const verify = await call('GET', '/api/v1/workflows/' + saved.id)
  console.log('  ✅ ' + (existing ? 'حُدّث' : 'أُنشئ') + ': ' + verify.id + ' — ' + verify.nodes.length + ' عقدة')
  console.log('  مفعّل: ' + (verify.active ? 'نعم' : 'لا'))
  console.log('  Webhook: ' + webhookUrl(url))

  if (process.argv.includes('--test')) {
    const testOrder = {
      source: 'buy-page',
      order_id: 'AWJ-ORD-TEST-' + Date.now().toString().slice(-6),
      created_at: new Date().toISOString(),
      customer: { name: 'اختبار النظام', email: 'test@example.com', phone: '30000000', area: 'المنامة' },
      phone_full: '+97330000000',
      items: [{ name: 'نظام إدارة الصالونات — السنة الأولى', quantity: 1, unit_price: 150 }],
      totals: { net: 136.364, vat: 13.636, gross: 150, currency: 'BHD' },
      payment: { method: 'Benefit Pay', number: '33999819', account: 'متجر اوج', status: 'pending_confirmation' }
    }
    const res = await fetch(webhookUrl(url), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(testOrder)
    })
    const text = await res.text()
    console.log('  اختبار Webhook: HTTP ' + res.status + ' ' + text.slice(0, 300))
    if (!res.ok) process.exitCode = 1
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
