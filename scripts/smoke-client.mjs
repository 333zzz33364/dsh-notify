// dsh-notify 浏览器半端的无头自测：不开浏览器，用最小 stub 跑一遍 lib/client.js。
// 覆盖：模块自注册 → factory 返回 { inject, apply } → apply 注册两个插槽
//       → 未读徽章首帧渲染（0 不画 / 有数画 / 超上限画 99+ / digits=false 不画 / 标题前缀）。
// 跑法：node scripts/smoke-client.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'lib', 'client.js'), 'utf8')

let passed = 0
const failed = []
async function test(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`ok   ${name}`)
  } catch (error) {
    failed.push(name)
    console.error(`FAIL ${name}\n     ${error?.stack ?? error}`)
  }
}

// ---- React 最小实现：够跑函数组件 + hooks，不跑真实调度 ----
function createReactRuntime() {
  const rt = { hooks: [], index: 0, effects: [], stores: [] }
  rt.reset = () => { rt.index = 0; rt.effects = [] }
  const React = {
    createElement(type, props, ...children) {
      return { type, props: props ?? {}, children: children.flat(2).filter(c => c !== null && c !== undefined && c !== false) }
    },
    useState(init) {
      const i = rt.index++
      if (!(i in rt.hooks)) {
        const store = { value: typeof init === 'function' ? init() : init }
        store.set = next => { store.value = typeof next === 'function' ? next(store.value) : next }
        rt.hooks[i] = store
        rt.stores.push(store)
      }
      return [rt.hooks[i].value, rt.hooks[i].set]
    },
    useRef(init) {
      const i = rt.index++
      if (!(i in rt.hooks)) rt.hooks[i] = { current: init }
      return rt.hooks[i]
    },
    useCallback(fn) { rt.index += 1; return fn },
    useMemo(fn) { rt.index += 1; return fn() },
    useEffect(fn) { rt.index += 1; rt.effects.push(fn) },
    Fragment: 'fragment',
  }
  return { React, rt }
}

/** 造一个够 client.js 用的浏览器沙箱，返回捕获到的模块条目与运行时。 */
function loadClient({ badge = { count: 0, max: 99, digits: true, enabled: true }, config = null } = {}) {
  const { React, rt } = createReactRuntime()
  const calls = { badge: 0, clear: 0, saved: [] }
  const overlay = { badge: { enabled: true, digits: true, popup: true, max: 99 } }
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    MutationObserver: undefined,
    fetch: async (url, init) => {
      const path = String(url)
      if (path.endsWith('/badge/clear')) {
        calls.clear += 1
        calls.clearBody = JSON.parse(init.body)
        return { ok: true, json: async () => ({ ok: true, count: 0, epoch: 0 }) }
      }
      if (path.endsWith('/config')) {
        if (init && init.method === 'POST') calls.saved.push(JSON.parse(init.body))
        return {
          ok: true,
          json: async () => ({
            ok: true,
            config: config ?? {},
            overlay: config ?? overlay,
            file: 'C:\\Users\\x\\.dsh\\dsh-notify\\ui-config.json',
            gatewayStyle: {},
          }),
        }
      }
      if (path.endsWith('/status')) {
        return { ok: true, json: async () => ({ ok: true, gateways: [], recentCompletions: [] }) }
      }
      if (path.endsWith('/sessions')) {
        return { ok: true, json: async () => ({ ok: true, sessions: [] }) }
      }
      calls.badge += 1
      return { ok: true, json: async () => ({ ok: true, ...badge }) }
    },
  }
  sandbox.window = {
    addEventListener: () => {},
    removeEventListener: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
    setTimeout: () => 0,
    clearTimeout: () => {},
    localStorage: { getItem: () => null, setItem: () => {} },
    __ModuleLoader__: { load: entry => { sandbox.__entry = entry } },
  }
  sandbox.document = {
    title: 'DeepSeek Harness',
    visibilityState: 'visible',
    head: { appendChild: () => {} },
    createElement: () => ({ setAttribute: () => {}, remove: () => {}, textContent: '' }),
    querySelector: () => null,
    hasFocus: () => true,
    addEventListener: () => {},
    removeEventListener: () => {},
  }
  vm.runInNewContext(source, sandbox, { filename: 'lib/client.js' })
  const entry = sandbox.__entry
  const plugin = entry.factory(name => {
    if (name === 'react') return React
    throw new Error(`unexpected require: ${name}`)
  })
  return { plugin, entry, sandbox, rt, calls }
}

/** 在这个沙箱里注册一遍插槽，取回未读徽章组件（闭包绑的是这个沙箱的 fetch）。 */
const componentCache = new WeakMap()
function badgeComponentOf(loaded) {
  if (componentCache.has(loaded.plugin)) return componentCache.get(loaded.plugin)
  const list = []
  const slots = {
    inject: (name, factory) => factory(),
    register: (meta, component) => { list.push({ meta, component }); return { meta } },
  }
  loaded.plugin.apply({ slots, get: name => (name === 'slots' ? slots : undefined), effect: fn => fn() })
  // 注册的是「组件工厂」（() => h(未读徽章)），真组件是它返回的 vnode.type。
  const factory = list.find(item => item.meta.id === 'dsh-notify-badge').component
  const component = factory().type
  componentCache.set(loaded.plugin, component)
  return component
}

/** 跑一帧：渲染 → 执行 effects（让轮询的 setState 落地）→ 冲掉微任务。 */
async function frame(loaded, Component) {
  const { rt } = loaded
  rt.reset()
  const vnode = Component()
  for (const fn of rt.effects) fn()
  for (let i = 0; i < 8; i += 1) await Promise.resolve()
  return vnode
}

// ── 测试 ────────────────────────────────────────────────────────────────────
const base = loadClient()

await test('client：自注册 id 与包名一致，factory 返回 { inject, apply }', async () => {
  assert.equal(base.entry.id, 'dsh-notify')
  assert.equal(base.plugin.inject.join(','), 'slots')
  assert.equal(typeof base.plugin.apply, 'function')
})

await test('client：apply 注册设置页、总数徽章、会话行数字三个插槽', async () => {
  const registered = []
  const slots = {
    injected: [],
    inject(name, factory) { this.injected.push(name); factory() },
    register(meta, component) { registered.push({ meta, component }); return { meta } },
  }
  base.plugin.apply({ slots, get: name => (name === 'slots' ? slots : undefined), effect: fn => fn() })
  assert.deepEqual(slots.injected, ['settings.section', 'sidebar.toggle.badge', 'sidebar.session.row.trailing'])
  assert.equal(registered[0].meta.id, 'dsh-notify')
  assert.equal(registered[0].meta.label, '14. 任务通知')
  assert.equal(registered[1].meta.id, 'dsh-notify-badge')
  assert.equal(registered[2].meta.id, 'dsh-notify-row-badge')
})

await test('client：会话行数字只画自己那一行，没数的行不画', async () => {
  const loaded = loadClient({
    badge: {
      count: 3,
      max: 99,
      digits: true,
      enabled: true,
      sessions: { 'session-a': 2, 'session-01234567-1234-1234-1234-123456789abc': 1 },
    },
  })
  const list = []
  const slots = {
    inject: (name, factory) => factory(),
    register: (meta, component) => { list.push({ meta, component }); return { meta } },
  }
  loaded.plugin.apply({ slots, get: n => (n === 'slots' ? slots : undefined), effect: fn => fn() })
  const rowFactory = list.find(item => item.meta.id === 'dsh-notify-row-badge').component
  // 注册的是 (props) => h(会话行数字, {sessionId})，真组件在 vnode.type 上
  const rowOf = sessionId => {
    const Comp = rowFactory({ sessionId }).type
    return () => Comp({ sessionId })
  }
  await frame(loaded, rowOf('session-a')) // 先订阅 + 拉一次 /badge
  const a = await frame(loaded, rowOf('session-a'))
  assert.equal(a.type, 'span')
  assert.equal(a.props['data-dn-rowchip'], '')
  assert.equal(a.children.join(''), '2')

  const id = '01234567-1234-1234-1234-123456789abc'
  const bare = await frame(loaded, rowOf(id))
  assert.equal(bare.children.join(''), '1')
  bare.props.onClick({ preventDefault() {}, stopPropagation() {} })
  await Promise.resolve()
  assert.deepEqual(loaded.calls.clearBody, { sessionId: 'session-' + id })
  const c = await frame(loaded, rowOf('session-c'))
  assert.equal(c, null, '没数的会话不画')

  const noId = await frame(loaded, () => {
    const Comp = rowFactory({}).type
    return Comp({})
  })
  assert.equal(noId, null, '拿不到 sessionId 就不画')
})

await test('client：未读数 0 不画，有数画「5」并给标题加前缀', async () => {
  const zero = loadClient({ badge: { count: 0, max: 99, digits: true, enabled: true } })
  const zeroComp = badgeComponentOf(zero)
  await frame(zero, zeroComp)
  const empty = await frame(zero, zeroComp)
  assert.equal(empty, null, '0 不占位置')

  const five = loadClient({ badge: { count: 5, max: 99, digits: true, enabled: true } })
  const fiveComp = badgeComponentOf(five)
  await frame(five, fiveComp)
  const drawn = await frame(five, fiveComp)
  assert.equal(drawn.type, 'button')
  assert.equal(drawn.props['data-dn-chip'], '')
  assert.equal(drawn.children.join(''), '5')
  assert.equal(five.sandbox.document.title, '(5) DeepSeek Harness')
})

await test('client：超过上限画 99+，digits=false 只记账不画', async () => {
  const over = loadClient({ badge: { count: 120, max: 99, digits: true, enabled: true } })
  const overComp = badgeComponentOf(over)
  await frame(over, overComp)
  const many = await frame(over, overComp)
  assert.equal(many.children.join(''), '99+')
  assert.equal(over.sandbox.document.title, '(99+) DeepSeek Harness')

  const off = loadClient({ badge: { count: 5, max: 99, digits: false, enabled: true } })
  const offComp = badgeComponentOf(off)
  await frame(off, offComp)
  const quiet = await frame(off, offComp)
  assert.equal(quiet, null, 'digits=false 不画')
  assert.equal(off.sandbox.document.title, 'DeepSeek Harness', '标题也不加前缀')
})

// Exercise the same desktop lifecycle that the plugin registers with Cordis.
async function desktopCase({ focus = true, visibility = 'visible', active = 'session-a', panel = null, denied = false, error = false, refused = false, staleLease = false, restoredByHost = false, windowsToast = false } = {}) {
  const loaded = loadClient()
  const { window, document } = loaded.sandbox
  const snapshot = { byId: {} }
  const state = { active, panel, focus, closed: false }
  const calls = { posted: [], cleared: [], taskbarClears: 0, opened: [], activated: [], toasts: [], aborted: false }
  const timers = []
  const unmount = []
  const events = new EventTarget()
  const sessionUpdates = new EventTarget()
  const store = getSnapshot => ({
    getSnapshot, subscribe(fn) {
      sessionUpdates.addEventListener('change', fn)
      return () => sessionUpdates.removeEventListener('change', fn)
    },
  })
  const sessionList = store(() => {
    for (const id of ['session-a', 'session-b']) snapshot.byId[id] = { id, retainedBy: { mainView: +(id === state.active) } }
    return snapshot
  })
  const services = {
    slots: { inject() {} },
    sessions: { list: sessionList },
    layout: { panelInfo: store(() => ({ activePanelId: state.panel })) },
    uiWorkspace: { openSession(id) {
      calls.opened.push(id)
      if (!refused) { state.active = id; state.panel = null; sessionUpdates.dispatchEvent(new Event('change')) }
    } },
  }
  const restore = () => {
    state.focus = true
    document.visibilityState = 'visible'
    events.dispatchEvent(new Event('focus'))
  }
  Object.assign(window, {
    location: { protocol: 'dsh-app:', hostname: 'app' }, top: window,
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    focus() { if (!restoredByHost) restore() },
    Notification: class {
      static permission = denied ? 'denied' : 'granted'
      constructor(title, options) {
        this.title = title; this.options = options; calls.toasts.push(this)
        queueMicrotask(() => error ? this.onerror?.() : this.onshow?.())
      }
      close() { this.onclose?.() }
    },
  })
  document.visibilityState = visibility
  document.addEventListener = events.addEventListener.bind(events)
  document.removeEventListener = events.removeEventListener.bind(events)
  document.hasFocus = () => state.focus
  loaded.sandbox.AbortController = AbortController
  const unread = { 'session-a': 1, 'session-b': 1 }
  const item = { sessionId: 'session-b', turnId: 'turn-2', title: '第二个会话', reason: 'completed', lease: 'lease-1' }
  let delivered = false
  let clicked = false
  let shows = 0
  let resolveResult
  const result = new Promise(resolve => { resolveResult = resolve })
  loaded.sandbox.fetch = async (url, init) => {
    const json = data => ({ ok: true, json: async () => data })
    if (url.endsWith('/claim')) {
      if (!delivered) { delivered = true; return json({ items: [item], windowsToast }) }
      return new Promise((_, reject) => {
        init.signal.addEventListener('abort', () => { calls.aborted = true; reject(init.signal.reason) }, { once: true })
      })
    }
    if (url.endsWith('/clicks')) return json({ clicks: clicked ? [item] : [] })
    if (url.endsWith('/click-read')) { clicked = false; return json({ ok: true }) }
    if (url.endsWith('/show')) {
      shows++
      return error ? { ok: false, status: 502 } : json({ status: 'submitted' })
    }
    if (url.endsWith('/activate')) {
      calls.activated.push(JSON.parse(init.body))
      return json({ ok: true })
    }
    if (url.endsWith('/result')) {
      const body = JSON.parse(init.body)
      calls.posted.push(body)
      resolveResult(body)
      return staleLease ? { ok: false, status: 409 } : json({ ok: true })
    }
    if (url.endsWith('/badge/clear')) {
      const body = JSON.parse(init.body)
      if ('sessionId' in body) {
        calls.cleared.push(body.sessionId)
        delete unread[body.sessionId]
      } else {
        assert.deepEqual(body, {}, '前台窗口只清任务栏，不能向服务端发 all:true')
        calls.taskbarClears++
      }
      return json({ ok: true })
    }
    if (url.endsWith('/badge')) return json({ count: Object.keys(unread).length, sessions: { ...unread } })
    throw Error('unexpected request ' + url)
  }
  const scope = {
    get: key => services[key],
    inject(keys, callback) { assert.ok(keys.every(key => services[key])); callback(this) },
    effect(fn) { unmount.push(fn()) },
  }
  loaded.plugin.apply(scope)
  const body = await Promise.race([result, new Promise((_, reject) => {
    timers.push(setTimeout(() => reject(Error('missing receipt')), 500))
  })]).finally(() => timers.forEach(clearTimeout))
  await new Promise(resolve => setTimeout(resolve, 10))
  return { state, calls, body, restore, events, document, shows: () => shows,
    clickWindowsToast() { clicked = true; restore() },
    dispose: () => unmount.reverse().forEach(stop => stop?.()) }
}

await test('client：Windows 服务回执、前台静默、失败回报和点击原会话', async () => {
  for (const [view, status, count] of [
    [{ active: 'session-b' }, 'viewed', 0],
    [{ error: true }, 'failed', 1],
    [{ focus: false, denied: true }, 'submitted', 1],
  ]) {
    const app = await desktopCase({ windowsToast: true, ...view })
    try {
      assert.equal(app.body.status, status)
      assert.equal(app.shows(), count)
      assert.equal(app.calls.toasts.length, 0)
      if (status === 'submitted') {
        app.clickWindowsToast()
        await new Promise(resolve => setTimeout(resolve, 15))
        assert.deepEqual(app.calls.opened, ['session-b'])
      }
    } finally { app.dispose() }
  }
})

await test('client：当前对话前台静默，只清自己，卸载取消长轮询', async () => {
  const app = await desktopCase({ active: 'session-b' })
  try {
    assert.equal(app.body.status, 'viewed')
    assert.equal(app.calls.toasts.length, 0)
    assert.deepEqual(app.calls.cleared, ['session-b'])
  } finally { app.dispose() }
  assert.equal(app.calls.aborted, true)
})

await test('client：其他前台会话仍收到系统提醒，点开导航目标后清目标', async () => {
  const app = await desktopCase()
  try {
    assert.equal(app.body.status, 'submitted')
    assert.equal(app.body.lease, 'lease-1')
    assert.deepEqual(app.calls.cleared, ['session-a'])
    app.calls.toasts[0].onclick()
    await new Promise(resolve => setTimeout(resolve, 10))
    assert.deepEqual(app.calls.opened, ['session-b'])
    assert.deepEqual(app.calls.activated, [], '窗口已聚焦，无需调用宿主')
    assert.deepEqual(app.calls.cleared, ['session-a', 'session-b'])
  } finally { app.dispose() }
})

await test('client：最小化或打开设置时同一会话也要提醒，切换失败不清目标', async () => {
  for (const view of [{ focus: false, active: 'session-b' }, { panel: 'settings', active: 'session-b' }]) {
    const app = await desktopCase(view)
    try { assert.equal(app.body.status, 'submitted'); assert.deepEqual(app.calls.cleared, []) }
    finally { app.dispose() }
  }
  const refused = await desktopCase({ panel: 'settings', refused: true })
  try {
    refused.calls.toasts[0].onclick()
    await new Promise(resolve => setTimeout(resolve, 10))
    assert.deepEqual(refused.calls.cleared, [])
  } finally { refused.dispose() }
})

await test('client：点击后仍在后台才请求宿主唤醒，实际恢复焦点后仅清目标', async () => {
  const app = await desktopCase({ focus: false, restoredByHost: true })
  try {
    app.calls.toasts[0].onclick()
    await new Promise(resolve => setTimeout(resolve, 10))
    assert.deepEqual(app.calls.activated, [{ sessionId: 'session-b', turnId: 'turn-2', lease: 'lease-1' }])
    assert.deepEqual(app.calls.opened, ['session-b'])
    assert.deepEqual(app.calls.cleared, [], '宿主收到唤醒请求时，窗口还未进入前台')
    app.restore()
    await new Promise(resolve => setTimeout(resolve, 10))
    assert.deepEqual(app.calls.cleared, ['session-b'])
  } finally { app.dispose() }
})

await test('client：设置页切回只清任务栏，隐藏和未聚焦时保留提醒', async () => {
  const app = await desktopCase({ panel: 'settings', visibility: 'hidden' })
  try {
    assert.equal(app.calls.taskbarClears, 0, '隐藏窗口挂载不消费任务栏提醒')
    app.state.focus = false
    app.document.visibilityState = 'visible'
    app.events.dispatchEvent(new Event('visibilitychange'))
    assert.equal(app.calls.taskbarClears, 0, '窗口可见但未聚焦')
    app.restore()
    app.events.dispatchEvent(new Event('visibilitychange'))
    assert.equal(app.calls.taskbarClears, 1, '同一次切回只发一次')
    app.events.dispatchEvent(new Event('blur'))
    app.restore()
    assert.equal(app.calls.taskbarClears, 2, '再次切回时清除新一批提醒')
    assert.deepEqual(app.calls.cleared, [], '设置页没有看任何一条会话')
  } finally { app.dispose() }
  app.events.dispatchEvent(new Event('blur'))
  app.restore()
  assert.equal(app.calls.taskbarClears, 2, '卸载后不再清角标')

  const foreground = await desktopCase({ panel: 'settings' })
  try {
    assert.equal(foreground.calls.taskbarClears, 1, '前台挂载会处理已有任务栏数字')
    assert.deepEqual(foreground.calls.cleared, [])
  } finally { foreground.dispose() }
})

await test('client：已处理租约返回 409 后立即继续领取', async () => {
  const app = await desktopCase({ staleLease: true })
  app.dispose()
  assert.equal(app.calls.aborted, true, '已进入下一次长轮询')
})

await test('client：拒绝权限及异步系统错误回传失败', async () => {
  for (const view of [{ denied: true }, { error: true }]) {
    const app = await desktopCase(view)
    try { assert.equal(app.body.status, 'failed'); assert.ok(app.body.error) }
    finally { app.dispose() }
  }
})

await test('client：设置页是标签式，能切标签，未读数字里有弹窗开关', async () => {
  const loaded = loadClient({
    config: {
      enabled: true,
      sessionDefault: true,
      turnEnd: { reasons: ['completed'], quietDuringTurn: true, reportPending: true, sources: ['user'], includeText: false },
      confirmation: {
        approval: true, askUserQuestion: 'on', smartApproval: true, smartApprovalWaitMs: 1000,
        timeoutMs: 600000, includeQuestion: true,
      },
      rootOnly: true,
      badge: { enabled: true, digits: true, popup: true, max: 99 },
      sapi: { enabled: false, template: '任务通知：{{title}}', voice: 'auto', queue: 'merge' },
      escalation: { sapi: true },
    },
  })
  const list = []
  const slots = {
    inject: (name, factory) => factory(),
    register: (meta, component) => { list.push({ meta, component }); return { meta } },
  }
  loaded.plugin.apply({ slots, get: n => (n === 'slots' ? slots : undefined), effect: fn => fn() })
  const Panel = list.find(item => item.meta.id === 'dsh-notify').component().type

  const loading = await frame(loaded, Panel)
  assert.equal(loading.children.length, 1, '还没拿到配置时只显示一行提示')

  const 段标题 = (page) => page.children
    .filter(child => child && typeof child.type === 'function' && child.type.name === '段')
    .map(child => child.props.title)

  const page = await frame(loaded, Panel)
  assert.equal(page.props['data-dn-page'], '')

  const bar = page.children[0]
  assert.equal(bar.type.name, '标签栏')
  const barNode = bar.type(bar.props)
  assert.equal(barNode.props['data-dn-tabs'], '')
  assert.deepEqual(
    barNode.children.map(item => item.children.join('')),
    ['开关', '未读数字', '提醒时机', '语音', '通知外观', '记录与测试'],
  )
  assert.equal(barNode.children[0].props['data-active'], '', '默认停在「开关」')
  assert.deepEqual(段标题(page), ['通知开关', '范围'], '「开关」标签只留这两段')

  bar.props.onPick('数字')
  const numbers = await frame(loaded, Panel)
  assert.deepEqual(段标题(numbers), ['未读数字'], '切到「数字」只显示未读数字一段')
  const 段元素 = (page) => page.children
    .filter(child => child && typeof child.type === 'function' && child.type.name === '段')
  const numberSection = 段元素(numbers)[0]
  assert.equal(numberSection.props.title, '未读数字')
  // 行() 是直接调用，返回的是 div[data-dn-row]；标题在 .children[0].children[0] 里
  const rows = numberSection.props.children
    .filter(child => child && child.type === 'div' && child.props && child.props['data-dn-row'] !== undefined)
    .map(child => (child.children?.[0]?.children?.[0]?.children ?? []).join(''))
  assert.ok(rows.includes('任务完成时弹窗'), '未读数字里有独立的弹窗开关：' + rows.join(' / '))
  assert.ok(rows.includes('在界面上画出来') && rows.includes('任务完成时累加数字'), '数字与弹窗是两个开关')

  bar.props.onPick('提醒')
  const remind = await frame(loaded, Panel)
  assert.deepEqual(段标题(remind), ['什么时候提醒', '要你动手的时候'])
})

console.log('')
if (failed.length > 0) {
  console.error(`FAILED ${failed.length} 项: ${failed.join(', ')}`)
  process.exit(1)
}
console.log(`PASS: ${passed} 项浏览器半端自测通过`)
