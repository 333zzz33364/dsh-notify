import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { apply } from '../lib/index.js'

const home = mkdtempSync(join(tmpdir(), 'dsh-notify-integration-'))
const oldHome = process.env.DSH_HOME
const oldEntry = process.argv[1]
const cleanups = []
const listeners = []
const calls = []
const native = []
let nativeAccept = true
let route
const server = createServer((req, res) => {
  if (req.url === '/completion') {
    let buffer = ''
    req.setEncoding('utf8')
    req.on('data', chunk => { buffer += chunk })
    req.on('end', () => {
      native.push(JSON.parse(buffer))
      res.end(JSON.stringify({ submitted: nativeAccept }))
    })
    return
  }
  if (req.url === '/extra' || req.url === '/old-toast') {
    calls.push(req.url)
    req.resume()
    res.end('{}')
    return
  }
  if (req.url === '/style' || req.url === '/health') {
    res.end('{}')
    return
  }
  route(req, res)
})
try {
  process.env.DSH_HOME = home
  process.argv[1] = 'C:\\DSH\\node_modules\\@deepseek-ai\\dsh-desktop-host\\lib\\index.js'
  mkdirSync(join(home, 'dsh-notify'))
  const overlay = join(home, 'dsh-notify', 'ui-config.json')
  const config = { turnEnd: { requireTools: true, cooldownMs: 10000, minIntervalMs: 60000 },
    badge: { enabled: true, banner: false }, sapi: { enabled: false } }
  writeFileSync(overlay, JSON.stringify(config))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + server.address().port
  const webServer = { register(def) { route = def.handler; return () => {} } }
  const ctx = {
    webServer, logger: { warn: console.warn }, get: name => name === 'webServer' ? webServer : undefined,
    on(name, fn) { if (name === 'session/event') listeners.push(fn); return () => {} },
    effect(fn) { cleanups.push(fn()) }, inject(names, fn) { fn(ctx) },
    timeout(fn, ms) { const handle = setTimeout(fn, ms); return () => clearTimeout(handle) },
  }
  apply(ctx, { http: { channels: [
    { id: 'desktop-toast', url: base + '/old-toast', body: { title: '{{title}}' } },
    { id: 'other', url: base + '/extra', body: { title: '{{title}}' } },
  ] } })
  async function request(path, body) {
    const res = await fetch(base + '/api/dsh-notify' + path, body === undefined ? {} : {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    })
    assert.equal(res.status, 200)
    return res.json()
  }
  function end(id, turn) {
    for (const event of [
      { type: 'user/message', data: { source: { kind: 'user' } } },
      { type: 'turn/start', data: { turn } },
      { type: 'turn/end', data: { turn, reason: { kind: 'completed' } } },
    ]) for (const listener of listeners) listener({ id }, { time: Date.now(), ...event })
  }
  const claim = () => request('/completions/claim', { waitMs: 0 })
  const ack = (item, status) => request('/completions/result', { ...item, status })
  end('session-a', 1)
  end('session-b', 1)
  end('session-b', 1)
  const claimed = []
  while (claimed.length < 2) {
    const batch = (await claim()).items
    assert.ok(batch.length)
    claimed.push(...batch)
  }
  assert.equal(claimed.length, 2)
  await ack(claimed.find(item => item.sessionId === 'session-a'), 'viewed')
  await ack(claimed.find(item => item.sessionId === 'session-b'), 'submitted')
  await request('/badge/clear', {})
  assert.deepEqual((await request('/badge')).sessions, { 'session-b': 1 })
  assert.equal((await claim()).items.length, 0)
  assert.deepEqual(calls, [])

  config.turnEnd.extraChannels = true
  config.badge.enabled = false
  const updated = await request('/config', config)
  assert.equal(updated.overlay.badge.banner, false, '旧壳禁止另弹汇总通知')
  assert.equal(updated.overlay.turnEnd.extraChannels, true)
  end('session-b', 2)
  const [item] = (await claim()).items
  assert.equal(item.turnId, '2')
  if (process.platform === 'win32') {
    const show = () => request('/completions/show', item)
    assert.equal((await show()).status, 'submitted')
    assert.equal(native[0].lease, item.lease)
    assert.match(native[0].tag, /^[a-f0-9]{16}$/)
    assert.ok(native[0].message.includes('任务完成'))
    nativeAccept = false
    await assert.rejects(show)
    assert.equal(native[0].tag, native[1].tag, '重试复用同一个 Windows 通知标识')
    const stale = await fetch(base + '/api/dsh-notify/completions/show', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...item, turnId: 'stale' }),
    })
    assert.equal(stale.status, 409)
    assert.equal(native.length, 2, '错误轮次不能触发投递')
    const dir = join(home, 'dsh-notify', 'toast-clicks')
    mkdirSync(dir)
    writeFileSync(join(dir, item.lease), '')
    const clicks = await request('/completions/clicks', {})
    assert.deepEqual(clicks.clicks, [{ sessionId: item.sessionId, turnId: item.turnId, lease: item.lease }])
    await request('/completions/click-read', { lease: item.lease })
    assert.deepEqual((await request('/completions/clicks', {})).clicks, [])
  }
  await ack(item, 'submitted')
  await ack(item, 'submitted')
  end('session-a', 2)
  const [seen] = (await claim()).items
  await ack(seen, 'viewed')
  assert.deepEqual((await request('/badge')).sessions, { 'session-b': 1 })
  for (const done of cleanups.splice(0).reverse()) await done?.()
  assert.deepEqual(calls, ['/extra'])
  console.log('PASS 插件真实入口、旧配置、纯文字和重复完成、前后台分流、独立角标、兼容旧桌面壳、附加通道回执幂等')
} finally {
  for (const done of cleanups.reverse()) await done?.()
  if (server.listening) { const closed = once(server, 'close'); server.close(); server.closeAllConnections(); await closed }
  process.argv[1] = oldEntry
  if (oldHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = oldHome
  rmSync(home, { recursive: true, force: true })
}
