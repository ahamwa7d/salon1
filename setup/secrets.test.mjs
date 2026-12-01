import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { scanRepository } from './secrets-scan.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function allFiles(dir, files = []) {
  for (const entry of readdirSync(dir)) {
    if (['node_modules', '.git', 'backups', 'exports', 'clients', 'coverage', 'dist'].includes(entry)) continue
    const full = path.join(dir, entry)
    const stat = statSync(full)
    if (stat.isDirectory()) allFiles(full, files)
    else if (stat.size <= 2 * 1024 * 1024 && entry !== 'config.js') files.push(full)
  }
  return files
}

test('no credentials or activation codes leak into the public repository', () => {
  const findings = scanRepository(root)
  const report = findings.map((item) => item.file + ' -> ' + item.label)
  assert.deepEqual(report, [], 'leaked secrets:\n' + report.join('\n'))
})

test('git ignores local credentials, backups and the live connection file', () => {
  const ignore = readFileSync(path.join(root, '.gitignore'), 'utf8')
  for (const rule of ['config.js', 'backups/', 'opencode.json', '.credentials/', '*.credentials.json']) {
    assert.ok(ignore.includes(rule), '.gitignore must contain ' + rule)
  }
})

const LOCAL_SECRETS = [
  {
    label: 'Google OAuth',
    file: path.join(os.homedir(), '.config', 'salon', 'google.json'),
    pattern: /^GOCSPX-[A-Za-z0-9_-]{20,}$/
  },
  {
    label: 'Supabase OAuth',
    file: path.join(os.homedir(), '.config', 'salon', 'supabase-oauth.json'),
    pattern: /^[A-Za-z0-9_-]{30,}$/
  }
]

test('local OAuth secrets stay outside the repository', () => {
  for (const item of LOCAL_SECRETS) {
    if (!existsSync(item.file)) continue // machine without the secret file (CI or another computer)
    const saved = JSON.parse(readFileSync(item.file, 'utf8'))
    assert.match(saved.clientSecret || '', item.pattern, item.label + ' secret format')
    const inside = item.file.toLowerCase().startsWith(root.toLowerCase() + path.sep)
    assert.equal(inside, false, item.label + ' secret file must live outside the repo')
    const hits = []
    for (const file of allFiles(root)) {
      let text = ''
      try {
        text = readFileSync(file, 'utf8')
      } catch {
        continue
      }
      if (text.includes(saved.clientSecret)) hits.push(path.relative(root, file))
    }
    assert.deepEqual(hits, [], item.label + ' client secret was found in: ' + hits.join(', '))
  }
})
