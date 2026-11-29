#!/usr/bin/env node
/*
 * Read-only readiness check for the Google Drive backup/restore feature.
 *
 *   npm run verify:backup
 *
 * It reads the local config.js (never prints the anon key), then checks that
 *   - the Supabase project answers,
 *   - admin_restore_backup is deployed (not PGRST202),
 *   - a Google OAuth client id is configured,
 *   - the built site actually contains the backup UI and restore call.
 *
 * It sends no writes, no Google request and no secret. Exit code 1 when a
 * blocking check fails, so it can be used before a demo.
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readFile } from 'node:fs/promises'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')

const PLACEHOLDER = /%%|YOUR-|example\.com/i

/** Extract the public connection values from a generated config.js. */
export function parseConfig(source) {
  // config.js starts with commented examples; strip comments first so the
  // placeholders in the header are never mistaken for real values.
  const text = String(source || '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
  const pick = (key, alt) => {
    const patterns = [
      new RegExp(key + '\\s*:\\s*[\'"]([^\'"]+)[\'"]'),
      alt ? new RegExp(alt + '\\s*:\\s*[\'"]([^\'"]+)[\'"]') : null
    ].filter(Boolean)
    for (const re of patterns) {
      const m = text.match(re)
      if (m) return m[1].trim()
    }
    return ''
  }
  return {
    url: pick('SUPABASE_URL', 'url'),
    anonKey: pick('SUPABASE_ANON_KEY', 'anonKey'),
    googleClientId: pick('GOOGLE_CLIENT_ID')
  }
}

/** A Web OAuth client id: <project-number>-<random>.apps.googleusercontent.com */
export function googleClientIdLooksValid(id) {
  const value = String(id || '').trim()
  return /^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/i.test(value) && !PLACEHOLDER.test(value)
}

/** Same rule as setup/apply-schema.mjs: PGRST202 means the RPC is missing. */
export function rpcDeployed(status, body) {
  const code = body && typeof body === 'object' ? body.code : ''
  return !(status === 404 && code === 'PGRST202')
}

async function rpc(url, anonKey, fn, payload) {
  const res = await fetch(url + '/rest/v1/rpc/' + fn, {
    method: 'POST',
    headers: { apikey: anonKey, Authorization: 'Bearer ' + anonKey, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload || {})
  })
  const text = await res.text()
  let body
  try { body = JSON.parse(text) } catch { body = text }
  return { status: res.status, body }
}

export async function checkBackup({ config, readFile: read = readFile, rootDir = root, fetchRpc = rpc } = {}) {
  const results = []
  const add = (ok, label, detail) => results.push({ ok, label, detail: detail || '' })

  add(Boolean(config.url), 'config.js يحمل SUPABASE_URL', config.url || 'غير موجود')
  add(Boolean(config.anonKey), 'config.js يحمل SUPABASE_ANON_KEY', config.anonKey ? 'موجود' : 'غير موجود')
  add(googleClientIdLooksValid(config.googleClientId), 'GOOGLE_CLIENT_ID صالح',
    config.googleClientId ? config.googleClientId.slice(0, 18) + '…' : 'غير موجود')

  if (config.url && config.anonKey) {
    try {
      const info = await fetchRpc(config.url, config.anonKey, 'public_info', {})
      add(info.status === 200, 'الاتصال بـ Supabase وpublic_info', 'HTTP ' + info.status)
    } catch (error) {
      add(false, 'الاتصال بـ Supabase', error && error.message)
    }
    try {
      const restore = await fetchRpc(config.url, config.anonKey, 'admin_restore_backup', { p_payload: {} })
      add(rpcDeployed(restore.status, restore.body), 'دالة admin_restore_backup منشورة',
        'HTTP ' + restore.status + (restore.status === 404 ? ' — طبّق schema.sql على هذا المشروع' : ' (محمية كما هو متوقع)'))
    } catch (error) {
      add(false, 'دالة admin_restore_backup', error && error.message)
    }
  }

  const readText = async (file) => {
    try { return await read(path.join(rootDir, file), 'utf8') } catch { return '' }
  }
  const html = await readText('index.html')
  const app = await readText('js/app.min.js')
  const hasBackupTab = /adminTab\s*===\s*'backup'/.test(html) && html.includes("t('admin_backup')")
  add(hasBackupTab, 'واجهة النسخ الاحتياطي في index.html', html ? '' : 'index.html مفقود')
  add(/admin_restore_backup/.test(app) && /drive\.file/.test(app), 'كود النسخ/الاستعادة في js/app.min.js', app ? '' : 'الملف مفقود')

  return results
}

async function main() {
  console.log('\n=== فحص جاهزية النسخ الاحتياطي (قراءة فقط) ===\n')

  let source = ''
  try {
    source = await readFile(path.join(root, 'config.js'), 'utf8')
  } catch {
    console.log('❌ لا يوجد config.js محلي. انسخ config.example.js إلى config.js واملأه أولًا.\n')
    process.exitCode = 1
    return
  }

  const config = parseConfig(source)
  const results = await checkBackup({ config })

  for (const item of results) {
    console.log((item.ok ? '✅ ' : '❌ ') + item.label + (item.detail ? '  — ' + item.detail : ''))
  }

  const failed = results.filter((item) => !item.ok)
  console.log('')
  if (failed.length) {
    console.log('النتيجة: ' + failed.length + ' فحصًا يحتاج إصلاحًا قبل التجربة اليدوية.')
    process.exitCode = 1
  } else {
    console.log('النتيجة: كل الفحوصات ناجحة. الموقع جاهز للتجربة اليدوية.')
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
