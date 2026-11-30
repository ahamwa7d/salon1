#!/usr/bin/env node
/*
 * Read-only readiness check for the n8n installer workflow.
 *
 *   npm run verify:workflow
 *
 * Uses the same credentials as `npm run deploy:workflow` (N8N_URL/N8N_API_KEY
 * or ~/.config/salon/n8n.json). It never prints a secret: it only reports
 * which Config Variables are still placeholders, whether the Supabase OAuth
 * node has its Basic Auth credential attached, and whether the webhook is live.
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadCredentials } from './upload-workflow.mjs'

export const WORKFLOW_NAME = 'Salon Complete 1-Click OAuth Auto Installer'

/** Values the workflow cannot run without. */
export const REQUIRED = [
  'master_supabase_url',
  'master_service_role_key',
  'github_client_id',
  'github_client_secret',
  'evo_instance',
  'evo_apikey'
]

/** Nice to have: empty organization_id means "first organization". */
export const OPTIONAL = ['organization_id', 'google_client_id']

export function isPlaceholder(value) {
  const text = String(value == null ? '' : value).trim()
  if (!text) return true
  return text.includes('YOUR_') || /^%%/.test(text) || /PLACEHOLDER/i.test(text)
}

export function googleClientIdLooksValid(id) {
  return /^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/i.test(String(id || '').trim())
}

/** Turn the Config Variables node into a plain name → value map. */
export function readAssignments(nodes) {
  const node = (nodes || []).find((n) => n.name === 'Config Variables')
  const list = node && node.parameters && node.parameters.assignments
    ? node.parameters.assignments.assignments
    : []
  const values = {}
  for (const item of list) values[item.name] = item.value
  return values
}

/** Summarise one worklow without exposing secret values. */
export function inspectWorkflow(workflow) {
  const values = readAssignments(workflow.nodes)
  const missing = REQUIRED.filter((name) => isPlaceholder(values[name]))
  const optional = OPTIONAL.filter((name) => isPlaceholder(values[name]))
  const supabaseNode = (workflow.nodes || []).find((n) => n.name === '4. Supabase Exchange Token')
  const webhook = (workflow.nodes || []).find((n) => n.type === 'n8n-nodes-base.webhook')
  return {
    id: workflow.id,
    name: workflow.name,
    active: Boolean(workflow.active),
    missing,
    optional,
    googleClientId: googleClientIdLooksValid(values.google_client_id),
    organizationId: isPlaceholder(values.organization_id) ? '' : String(values.organization_id),
    supabaseOAuthCredential: Boolean(supabaseNode && supabaseNode.credentials && Object.keys(supabaseNode.credentials).length),
    webhookPath: webhook && webhook.parameters ? String(webhook.parameters.path || '') : ''
  }
}

async function main() {
  console.log('\n=== فحص جاهزية Workflow التهيئة ===\n')
  const { url, key, source } = await loadCredentials()
  console.log('  n8n: ' + url + '  (الاعتماد من: ' + source + ')\n')

  const headers = { 'X-N8N-API-KEY': key, Accept: 'application/json' }
  const call = async (route) => {
    const res = await fetch(url + route, { headers })
    const text = await res.text()
    if (!res.ok) throw new Error(route + ' -> ' + res.status + ' ' + String(text).slice(0, 160))
    return JSON.parse(text)
  }

  const list = await call('/api/v1/workflows?limit=100')
  const found = (list.data || []).find((w) => w.name === WORKFLOW_NAME)
  if (!found) throw new Error('لم أجد workflow باسم «' + WORKFLOW_NAME + '». شغّل npm run deploy:workflow أولًا.')

  const full = await call('/api/v1/workflows/' + found.id)
  const info = inspectWorkflow(full)

  console.log('  الورك فلو: ' + info.name + '  (' + info.id + ')')
  console.log('  العقد: ' + (full.nodes || []).length)
  console.log('  الحالة: ' + (info.active ? '✅ مفعّل' : '⏸️ غير مفعّل'))
  console.log('  Webhook: /webhook/' + (info.webhookPath || '(غير محدد)'))
  console.log('')

  console.log('  القيم المطلوبة:')
  for (const name of REQUIRED) {
    console.log('    ' + (info.missing.includes(name) ? '❌' : '✅') + ' ' + name)
  }

  console.log('\n  قيم اختيارية/توضيحية:')
  for (const name of OPTIONAL) {
    let note = info.optional.includes(name) ? 'فارغ' : 'موجود'
    if (name === 'organization_id' && !info.organizationId) note = 'فارغ — سيُختار أول تنظيم تلقائيًا'
    if (name === 'google_client_id') note = info.googleClientId ? '✅ صالح' : '❌ غير صالح'
    console.log('    ' + (info.optional.includes(name) && name !== 'organization_id' ? '⚠️ ' : '✅ ') + name + ': ' + note)
  }

  console.log('\n  اعتماد Supabase OAuth (HTTP Basic Auth على العقدة 4): ' +
    (info.supabaseOAuthCredential ? '✅ مربوط' : '❌ غير مربوط — أضفه من واجهة n8n'))
  console.log('  ملاحظة: supabase_client_id/secret في Config Variables للتوثيق فقط؛ العقدة 4 تستخدم الاعتماد.')

  const problems = info.missing.length + (info.supabaseOAuthCredential ? 0 : 1) + (info.googleClientId ? 0 : 1)
  console.log('')
  if (problems) {
    console.log('  النتيجة: ' + problems + ' عنصرًا ناقصًا قبل تشغيل التهيئة الحقيقي.')
    process.exitCode = 1
  } else if (!info.active) {
    console.log('  النتيجة: كل القيم موجودة. فعّل الورك فلو من واجهة n8n ليعمل الـ webhook.')
  } else {
    console.log('  النتيجة: الورك فلو جاهز ومفعّل.')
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
