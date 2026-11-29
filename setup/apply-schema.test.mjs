import test from 'node:test'
import assert from 'node:assert/strict'
import { projectRef, normalizeToken, restoreRpcAvailable, localProjectRef } from './apply-schema.mjs'

test('projectRef accepts a ref, a project URL and a dashboard URL', () => {
  assert.equal(projectRef('lbhzplpucqbzxzjjgfbv'), 'lbhzplpucqbzxzjjgfbv')
  assert.equal(projectRef('https://lbhzplpucqbzxzjjgfbv.supabase.co'), 'lbhzplpucqbzxzjjgfbv')
  assert.equal(projectRef('https://lbhzplpucqbzxzjjgfbv.supabase.co/'), 'lbhzplpucqbzxzjjgfbv')
  assert.equal(projectRef('https://supabase.com/dashboard/project/lbhzplpucqbzxzjjgfbv/sql/new'), 'lbhzplpucqbzxzjjgfbv')
  assert.equal(projectRef(''), '')
  assert.equal(projectRef('not-a-ref'), '')
})

test('normalizeToken only accepts personal access tokens', () => {
  assert.equal(normalizeToken('sbp_abc123'), 'sbp_abc123')
  assert.equal(normalizeToken('  sbp_abc123  '), 'sbp_abc123')
  assert.equal(normalizeToken('anon-key'), '')
  assert.equal(normalizeToken(undefined), '')
})

test('restoreRpcAvailable distinguishes a missing RPC from a protected one', () => {
  assert.equal(restoreRpcAvailable({ status: 404, data: { code: 'PGRST202' } }), false)
  assert.equal(restoreRpcAvailable(null), false)
  assert.equal(restoreRpcAvailable({ status: 401, data: { code: '42501' } }), true)
  assert.equal(restoreRpcAvailable({ status: 400, data: { message: 'not_admin' } }), true)
  assert.equal(restoreRpcAvailable({ status: 200, data: { services: 0 } }), true)
})

test('localProjectRef finds the project the deployment already uses', () => {
  assert.equal(localProjectRef(`window.APP_CONFIG = {
  SUPABASE_URL: "https://lbhzplpucqbzxzjjgfbv.supabase.co"
}`), 'lbhzplpucqbzxzjjgfbv')
  assert.equal(localProjectRef("window.SB_CONFIG = { url: 'https://lbhzplpucqbzxzjjgfbv.supabase.co' }"), 'lbhzplpucqbzxzjjgfbv')
  assert.equal(localProjectRef('window.APP_CONFIG = { SUPABASE_URL: "%%SUPABASE_URL%%" }'), '')
  assert.equal(localProjectRef(''), '')
})
