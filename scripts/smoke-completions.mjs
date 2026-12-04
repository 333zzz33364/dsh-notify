// 在临时 DSH_HOME 中跑真实存储与设置路由；不启动 DSH、不发系统通知。
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { Worker } from 'node:worker_threads'
import { badgePath, createBadgeStore } from '../lib/badge.js'
import { installSettingsRoutes } from '../lib/settings-api.js'

function fixture(t, overrides = {}) {
  const home = mkdtempSync(join(tmpdir(), 'dsh-notify-completions-'))
  const before = process.env.DSH_HOME
  process.env.DSH_HOME = home
  t.after(() => {
    if (before === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = before
    rmSync(home, { recursive: true, force: true })
  })
  let time = 100_000
  const open = () => createBadgeStore({ now: () => time })
  const badge = open()
  const results = []
  let handle
  installSettingsRoutes({
    inject(_services, register) {
      register({
        effect: mount => mount(),
        webServer: { register(route) { handle = route.handler; return () => {} } },
      })
    },
  }, {
    cfg: { sapi: {}, badge: {} }, badge, allChannels: new Map(),
    activateWindow: () => results.push('activated'),
    ...overrides,
    onCompletionResult: (event, status) => results.push({ ...event, status }),
  })
  async function call(path, body, headers = { 'content-type': 'application/json' }) {
    const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : [])
    Object.assign(req, { url: '/api/dsh-notify' + path, method: body ? 'POST' : 'GET', headers })
    const res = new EventEmitter()
    res.setHeader = () => {}
    res.end = raw => { res.data = JSON.parse(raw) }
    await handle(req, res)
    return { code: res.statusCode, ...res.data }
  }
  return { badge, open, call, results, advance: ms => { time += ms } }
}

const event = (sessionId, turnId) => ({ sessionId, turnId, reason: 'completed', title: '标题', text: '消息正文不可写进诊断', duration: '2 秒', timestamp: '12:30' })

test('重启重放、相邻轮次、独立未读开关与无会话旧壳清除', async t => {
  const { badge, open, call } = fixture(t)
  mkdirSync(join(process.env.DSH_HOME, 'dsh-notify'), { recursive: true })
  writeFileSync(badgePath(), JSON.stringify({ count: 0, sessions: { A: 2, B: 1 } }))
  assert.equal(badge.complete(event('A','9'), true), true)
  assert.equal(open().complete(event('A','9'), true), false)
  assert.equal(open().complete(event('A','10'), true), true)
  assert.equal(badge.complete(event('B','1'), false), true)
  assert.deepEqual(badge.snapshot().sessions, { A: 4, B: 1 })
  assert.equal((await call('/badge/clear', {})).count, 0)
  assert.equal((await call('/badge')).count, 5)
  assert.equal((await call('/badge/clear', { sessionId: 'A' })).count, 1)
  assert.deepEqual(badge.snapshot().sessions, { B: 1 })
  const [queued] = (await call('/completions/claim', { waitMs: 0 })).items
  assert.equal(queued.sessionId, 'B')
  assert.equal(queued.text, event('B','1').text)
  assert.equal((await call('/badge/clear', { all: true })).count, 0)
})

test('12 个会话切回后任务栏归零；重启和读旧会话不会消耗别的会话的新提醒', async t => {
  const { badge, open, call } = fixture(t)
  const sessions = Object.fromEntries(Array.from({ length: 12 }, (_, i) => ['session-' + i, 1]))
  mkdirSync(join(process.env.DSH_HOME, 'dsh-notify'), { recursive: true })
  writeFileSync(badgePath(), JSON.stringify({ count: 12, sessions }))
  const taskbar = () => JSON.parse(readFileSync(badgePath(), 'utf8')).count
  await call('/badge/clear', {})
  assert.equal(taskbar(), 0)
  assert.deepEqual(open().snapshot().sessions, sessions)
  assert.equal((await call('/badge')).count, 12)
  const epoch = badge.snapshot().epoch
  await call('/badge/clear', {})
  assert.equal(badge.snapshot().epoch, epoch)
  open().complete(event('session-1', '1'))
  assert.equal(taskbar(), 1)
  await call('/badge/clear', { sessionId: 'session-0' })
  assert.equal(taskbar(), 1)
  assert.equal(badge.snapshot().sessions['session-1'], 2)
  await call('/badge/clear', { sessionId: 'session-1' })
  assert.equal(taskbar(), 0)
  assert.equal(open().snapshot().count, 10)
  await call('/badge/clear', { all: true })
  assert.deepEqual(open().snapshot().sessions, {})
})

test('租约只发给一个客户端；过期重领、回执重试、前台只清看到的轮次', async t => {
  const { badge, call, results, advance } = fixture(t)
  badge.complete(event('A','1'), true)
  const [first] = (await call('/completions/claim', { waitMs: 0 })).items
  assert.deepEqual((await call('/completions/claim', { waitMs: 0 })).items, [])
  advance(46_000)
  const [retried] = (await call('/completions/claim', { waitMs: 0 })).items
  assert.notEqual(first.lease, retried.lease)
  assert.equal((await call('/completions/result', { ...first, status: 'submitted' })).code, 409)
  badge.complete(event('B','2'), true)
  badge.complete(event('A','2'), true)
  assert.equal((await call('/completions/result', { ...retried, status: 'viewed' })).code, 200)
  assert.deepEqual(badge.snapshot().sessions, { A: 1, B: 1 })
  assert.deepEqual(results, [])
  for (const status of ['submitted', 'failed']) {
    const [item] = (await call('/completions/claim', { waitMs: 0 })).items
    const receipt = { ...item, status, error: status === 'failed' ? '系统拒绝通知' : undefined }
    assert.equal((await call('/completions/result', receipt)).code, 200)
    assert.equal((await call('/completions/result', receipt)).code, 200)
    assert.equal(results.at(-1).text, item.text)
    assert.equal(results.at(-1).timestamp, '12:30')
  }
  assert.equal(results.length, 2)
  const { recentCompletions } = await call('/status')
  assert.deepEqual(recentCompletions.map(i => i.status), ['failed','submitted','viewed'])
  assert.equal(recentCompletions[0].error, '系统拒绝通知')
  assert.ok(recentCompletions.every(i => !('text' in i) && !('title' in i) && !('lease' in i)))
})

test('长轮询能被新轮次唤醒，断开连接释放等待并保留下一条', async t => {
  const { badge } = fixture(t)
  const abort = new AbortController()
  const abandoned = badge.claim(20_000, abort.signal)
  abort.abort()
  assert.deepEqual(await abandoned, [])
  const waiting = badge.claim(20_000)
  badge.complete(event('A','1'), true)
  assert.equal((await waiting)[0].turnId, '1')
  assert.deepEqual(await badge.claim(1), [])
})

test('非法会话编号不能意外变成全清请求', async t => {
  const { badge, call } = fixture(t)
  badge.complete(event('A','1'), true)
  const reply = await call('/badge/clear', { sessionId: '__proto__' })
  assert.equal(reply.code, 400)
  assert.equal(badge.snapshot().count, 1)
})

test('网页跨站请求不能抢走待显示的通知', async t => {
  const { badge, call } = fixture(t)
  badge.complete(event('A','1'))
  const blocked = await call('/completions/claim', { waitMs: 0 }, { 'content-type': 'text/plain', 'sec-fetch-site': 'cross-site' })
  assert.equal(blocked.code, 403)
  assert.equal((await call('/completions/claim', { waitMs: 0 })).items.length, 1)
})

test('多个宿主同时写入同一份状态时保留所有会话，重试轮次只记一次', async t => {
  const { badge } = fixture(t)
  const source = new URL('../lib/badge.js', import.meta.url).href
  const script = join(process.env.DSH_HOME, 'worker.mjs')
  writeFileSync(script, [
    'import { workerData } from "node:worker_threads"',
    'import { createBadgeStore } from ' + JSON.stringify(source),
    'const store = createBadgeStore()',
    'for (let n = 1; n <= 12; n++) {',
    '  store.complete({ sessionId: workerData, turnId: String(n), reason: "completed" })',
    '  store.complete({ sessionId: "shared", turnId: String(n), reason: "completed" })',
    '}',
  ].join('\n'))
  await Promise.all(['A','B','C'].map(id => new Promise((resolve, reject) => {
    const worker = new Worker(script, { workerData: id })
    worker.once('error', reject)
    worker.once('exit', code => code === 0 ? resolve() : reject(new Error('worker exit ' + code)))
  })))
  assert.deepEqual(badge.snapshot().sessions, { A: 12, B: 12, C: 12, shared: 12 })
  assert.equal(badge.snapshot().count, 48)
})

test('桌面唤醒只接受对应通知的回执凭据，重复点击只唤醒一次', async t => {
  const { badge, call, results } = fixture(t)
  badge.complete(event('A','1'))
  const [item] = (await call('/completions/claim', { waitMs: 0 })).items
  assert.equal((await call('/completions/activate', { ...item, lease: 'unknown' })).code, 409)
  assert.equal((await call('/completions/activate', item)).code, 200)
  assert.equal((await call('/completions/activate', item)).code, 409)
  assert.deepEqual(results, ['activated'])
})

test('离线时改变开关，领取时跳过已关闭会话，继续投递后续已开启会话', async t => {
  const disabled = new Set()
  const cfg = { sapi: {}, badge: {}, enabled: true }
  const { badge, call, results } = fixture(t, { cfg, sessionEnabled: ({ id }) => !disabled.has(id) })
  badge.complete(event('A', '1'))
  badge.complete(event('B', '1'))
  disabled.add('A')
  const { items } = await call('/completions/claim', { waitMs: 0 })
  assert.deepEqual(items.map(i => i.sessionId), ['B'])
  const [skipped] = badge.recentCompletions().filter(i => i.sessionId === 'A')
  assert.equal(skipped.status, 'suppressed')
  assert.match(skipped.error, /开关已关闭/)
  await call('/completions/result', { ...items[0], status: 'submitted' })

  badge.complete(event('C', '1'))
  cfg.enabled = false
  assert.deepEqual((await call('/completions/claim', { waitMs: 0 })).items, [])
  cfg.enabled = true
  disabled.clear()
  assert.deepEqual((await call('/completions/claim', { waitMs: 0 })).items, [])
  assert.deepEqual(results.map(item => item.sessionId), ['B'])
})
