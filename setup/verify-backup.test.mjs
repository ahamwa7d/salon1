import test from 'node:test'
import assert from 'node:assert/strict'
import { parseConfig, googleClientIdLooksValid, rpcDeployed, checkBackup } from './verify-backup.mjs'

const ID = '890879430770-as41nbt8u12q320vpoc01e2tc3qcrlgi.apps.googleusercontent.com'

test('parseConfig reads the APP_CONFIG shape written by the installer', () => {
  const config = parseConfig(`window.APP_CONFIG = {
  SUPABASE_URL: "https://qsxzoeqcvxiqabfipbwf.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_abc",
  SALON_NAME: "صالون",
  GOOGLE_CLIENT_ID: "${ID}"
};`)
  assert.equal(config.url, 'https://qsxzoeqcvxiqabfipbwf.supabase.co')
  assert.equal(config.anonKey, 'sb_publishable_abc')
  assert.equal(config.googleClientId, ID)
})

test('parseConfig also reads the legacy SB_CONFIG shape', () => {
  const config = parseConfig(`window.SB_CONFIG = {
  url: 'https://qsxzoeqcvxiqabfipbwf.supabase.co',
  anonKey: 'sb_publishable_abc'
}`)
  assert.equal(config.url, 'https://qsxzoeqcvxiqabfipbwf.supabase.co')
  assert.equal(config.anonKey, 'sb_publishable_abc')
  assert.equal(config.googleClientId, '')
})

test('parseConfig ignores the commented examples in the header', () => {
  const config = parseConfig(`//   SUPABASE_URL: "https://<project-ref>.supabase.co",
//   GOOGLE_CLIENT_ID: "<oauth client id>.apps.googleusercontent.com"
window.APP_CONFIG = {
  SUPABASE_URL: "https://qsxzoeqcvxiqabfipbwf.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_abc",
  GOOGLE_CLIENT_ID: "${ID}"
};`)
  assert.equal(config.url, 'https://qsxzoeqcvxiqabfipbwf.supabase.co')
  assert.equal(config.googleClientId, ID)
})

test('googleClientIdLooksValid rejects placeholders and malformed ids', () => {
  assert.equal(googleClientIdLooksValid(ID), true)
  assert.equal(googleClientIdLooksValid(''), false)
  assert.equal(googleClientIdLooksValid('%%GOOGLE_CLIENT_ID%%'), false)
  assert.equal(googleClientIdLooksValid('890879430770-abc'), false)
  assert.equal(googleClientIdLooksValid('YOUR_GOOGLE_CLIENT_ID'), false)
})

test('rpcDeployed treats PGRST202 as missing and anything else as deployed', () => {
  assert.equal(rpcDeployed(404, { code: 'PGRST202' }), false)
  assert.equal(rpcDeployed(401, { code: '42501' }), true)
  assert.equal(rpcDeployed(400, { message: 'not_admin' }), true)
  assert.equal(rpcDeployed(200, { services: 0 }), true)
})

test('checkBackup passes when config, RPC and built files are all present', async () => {
  const files = {
    'index.html': `<button :class="{ 'nav-btn-active': adminTab === 'backup' }" x-text="t('admin_backup')"></button>`,
    'js/app.min.js': 'admin_restore_backup drive.file'
  }
  const results = await checkBackup({
    config: { url: 'https://x.supabase.co', anonKey: 'sb_publishable_abc', googleClientId: ID },
    readFile: async (file) => {
      const key = file.replace(/\\/g, '/').split('/').slice(-2).join('/')
      const found = Object.entries(files).find(([name]) => key.endsWith(name))
      if (!found) throw new Error('ENOENT')
      return found[1]
    },
    fetchRpc: async (_url, _key, fn) => (fn === 'admin_restore_backup'
      ? { status: 401, body: { code: '42501' } }
      : { status: 200, body: [{}] })
  })
  assert.equal(results.every((item) => item.ok), true, JSON.stringify(results))
})

test('checkBackup fails when the restore RPC is missing', async () => {
  const results = await checkBackup({
    config: { url: 'https://x.supabase.co', anonKey: 'sb_publishable_abc', googleClientId: ID },
    readFile: async () => 'admin_restore_backup drive.file النسخ الاحتياطي',
    fetchRpc: async (_url, _key, fn) => (fn === 'admin_restore_backup'
      ? { status: 404, body: { code: 'PGRST202' } }
      : { status: 200, body: [{}] })
  })
  const rpc = results.find((item) => item.label.includes('admin_restore_backup'))
  assert.ok(rpc, 'RPC check is reported')
  assert.equal(rpc.ok, false)
})
