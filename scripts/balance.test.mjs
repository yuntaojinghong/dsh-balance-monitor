// 在独立进程中用假凭据和内存响应测试余额工具，不请求网络。
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const src = readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8')
const stub = src.replace("import { defineTool } from '@deepseek-ai/dsh-tools';", 'const defineTool = tool => tool')
assert.notEqual(stub, src, '插件入口已变化，请更新测试桩')
const { apply } = process.env.DSH_REAL_TOOLS === '1'
  ? await import('../lib/index.js')
  : await import('data:text/javascript;base64,' + Buffer.from(stub).toString('base64'))
const noop = () => {}
let tool, beforeStep
const routes = new Map()
await apply({
  get: k => k === 'credentials' ? { resolve: async () => ({ value: 'offline_test' }) } : undefined,
  webServer: { register: route => routes.set(route.path, route.handler) }, tools: { register: t => { tool = t } },
  interval: noop, effect: noop, on: (name, handler) => { if (name === "agent/pre-step") beforeStep = handler },
})

test('11 余额字段缺失或损坏时不能报告充足', async () => {
  const results = []
  for (const amount of ['0', '22', undefined, 'unknown', '12abc']) {
    globalThis.fetch = async () => new Response(JSON.stringify({
      is_available: true, balance_infos: [{ currency: 'CNY', total_balance: amount }],
    }))
    const reply = await tool.execute({ ask_if_low: false }, {})
    results.push(reply.ok ? reply.action : 'error')
  }
  assert.deepEqual(results, ['low', 'ok', 'error', 'error', 'error'])
})

test('自动检查失败后保留上次成功时间，卡片不再显示旧的充足状态', async () => {
  const get = async path => {
    let body
    await routes.get('/balance-api/' + path)({ method: 'GET' }, {
      writeHead: noop, end: text => { body = JSON.parse(text) },
    })
    return body
  }
  globalThis.fetch = async () => Response.json({ balance_infos: [{ currency: 'USD', total_balance: '12.34' }] })
  assert.equal((await get('check')).balance, 12.34)
  const first = await get('state')
  assert.ok(first.lastSuccessAt)
  globalThis.fetch = async () => Response.json({ balance_infos: [{ total_balance: null }] })
  assert.equal(await beforeStep({}, () => 'continue'), 'continue')
  const second = await get('state')
  assert.equal(second.last.ok, false)
  assert.equal(second.last.reason, 'INVALID_BALANCE')
  assert.equal(second.lastSuccessAt, first.lastSuccessAt)
  assert.equal(second.historyCount, first.historyCount)
})
