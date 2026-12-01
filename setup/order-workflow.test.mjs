import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { applyEvolutionConfig, webhookUrl } from './upload-order-workflow.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

async function template() {
  return JSON.parse(await readFile(path.join(root, 'salon-order-notify.json'), 'utf8'))
}

test('the order workflow sends a WhatsApp notification before replying', async () => {
  const wf = await template()
  assert.equal(wf.name, 'Salon Order Notify')
  const names = wf.nodes.map((node) => node.name)
  assert.deepEqual(names, ['Order Webhook', 'Config Variables', 'Build Invoice Message', 'Notify Seller', 'Order Received'])
  assert.equal(wf.connections['Order Webhook'].main[0][0].node, 'Config Variables')
  assert.equal(wf.connections['Notify Seller'].main[0][0].node, 'Order Received')
  assert.equal(wf.nodes.find((node) => node.name === 'Order Webhook').parameters.path, 'salon-order')
  const code = wf.nodes.find((node) => node.name === 'Build Invoice Message').parameters.jsCode
  assert.match(code, /source !== 'buy-page'/)
  assert.match(code, /honeypot/)
})

test('the repository template keeps Evolution values as placeholders', async () => {
  const wf = await template()
  const vars = wf.nodes.find((node) => node.name === 'Config Variables').parameters.assignments.assignments
  for (const item of vars) assert.match(String(item.value), /YOUR[_-]/)
})

test('applyEvolutionConfig fills the Evolution values without leaking them to git', async () => {
  const wf = await template()
  applyEvolutionConfig(wf, {
    baseUrl: 'https://evo.example.com/',
    instance: '33999819',
    apiKey: 'secret-key',
    owner: '+973 3399 9819'
  })
  const vars = Object.fromEntries(
    wf.nodes.find((node) => node.name === 'Config Variables').parameters.assignments.assignments
      .map((item) => [item.name, item.value])
  )
  assert.equal(vars.evo_api_url, 'https://evo.example.com')
  assert.equal(vars.evo_instance, '33999819')
  assert.equal(vars.evo_apikey, 'secret-key')
  assert.equal(vars.seller_whatsapp, '97333999819')
})

test('webhookUrl is stable and trims trailing slashes', () => {
  assert.equal(webhookUrl('https://n8n.example.com/'), 'https://n8n.example.com/webhook/salon-order')
  assert.equal(webhookUrl('https://n8n.example.com', 'salon-order'), 'https://n8n.example.com/webhook/salon-order')
})
