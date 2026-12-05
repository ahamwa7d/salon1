import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// Directories that never ship to GitHub Pages and may hold private data.
const SKIP_DIRS = new Set([
  'node_modules', '.git', 'backups', 'exports', 'clients', 'coverage', 'dist'
])
// config.js is the per-deployment connection file; it is git-ignored and only
// ever contains the public Supabase URL/anon key plus the public Google client id.
const SKIP_FILES = new Set(['config.js'])
const MAX_BYTES = 2 * 1024 * 1024

/**
 * Credentials that must never reach a public file.
 * The label is used in reports instead of the matched value.
 */
export const SECRET_PATTERNS = [
  ['Google OAuth client secret', /GOCSPX-[A-Za-z0-9_-]{20,}/],
  ['GitHub token', /gh[pousr]_[A-Za-z0-9]{30,}/],
  ['GitHub fine-grained token', /github_pat_[A-Za-z0-9_]{30,}/],
  ['Supabase secret key', /sb_secret_[A-Za-z0-9_-]{25,}/],
  ['Google API key', /AIza[0-9A-Za-z_-]{35}/],
  ['private key block', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['JWT with a long payload', /eyJ[A-Za-z0-9_-]{30,}\.eyJ[A-Za-z0-9_-]{30,}\./],
  ['relay master key', /salon_relay_[A-Za-z0-9]{20,}/],
  ['activation code', /\bAWJ-SLN-[A-F0-9]{6}\b/]
]

function walk(dir, files = []) {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue
    const full = path.join(dir, entry)
    const stat = statSync(full)
    if (stat.isDirectory()) {
      walk(full, files)
    } else if (stat.size <= MAX_BYTES && !SKIP_FILES.has(entry)) {
      files.push(full)
    }
  }
  return files
}

/**
 * Scan a repository working tree for leaked credentials and unused activation
 * codes. Returns `[{ file, label }]`, where `file` is relative to `root`.
 */
export function scanRepository(root) {
  const findings = []
  for (const file of walk(root)) {
    let text = ''
    try {
      text = readFileSync(file, 'utf8')
    } catch {
      continue
    }
    if (!text) continue
    for (const [label, pattern] of SECRET_PATTERNS) {
      if (pattern.test(text)) findings.push({ file: path.relative(root, file), label })
    }
  }
  return findings
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (invokedDirectly) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const findings = scanRepository(root)
  if (findings.length) {
    console.error('✖ تم إيقاف العملية: وُجدت أسرار أو أكواد تفعيل في ملفات عامة.')
    for (const item of findings) console.error('  - ' + item.file + ' -> ' + item.label)
    console.error('انقل القيمة إلى ~/.config/salon/ ثم أعد المحاولة.')
    process.exit(1)
  }
  console.log('✅ لا توجد أسرار أو أكواد تفعيل في الملفات العامة.')
}
