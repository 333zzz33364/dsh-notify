/**
 * dsh-notify —— 浏览器半端：设置里的「任务通知」一页
 * ============================================================================
 * 约定（抄 dsh-bili-subagent / dsh-meme 的做法）：
 *   · client bundle 不是 ESM，是自注册脚本：
 *       window.__ModuleLoader__.load({ id: '<包名>', factory: (require) => ({ inject, apply }) })
 *     id 必须等于 package.json 的 name，否则加载器报 "loaded without registering"。
 *   · 进「设置」靠 settings.section 插槽：
 *       slots.inject('settings.section', () => slots.register({ name: 'settings.section', id, order, label }, () => h(Panel)))
 *   · 真正的读写走宿主 /api/dsh-notify/*（lib/settings-api.js）：
 *     改的是 $DSH_HOME/dsh-notify/ui-config.json 这层覆盖，不用重启就能生效。
 * ============================================================================
 */
window.__ModuleLoader__.load({
  id: 'dsh-notify',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement

    const API = '/api/dsh-notify'

    const asJson = async (res) => {
      if (res.ok) return res.json()
      const why = res.status === 401 ? '（未登录 / 没权限）' : res.status === 403 ? '（被宿主拦了）' : ''
      const error = new Error('HTTP ' + res.status + why)
      error.status = res.status
      throw error
    }
    const jget = async (p) => asJson(await fetch(API + p, { credentials: 'same-origin' }))
    const jpost = async (p, body, signal) => asJson(await fetch(API + p, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body || {}),
      signal,
    }))

    const CSS = `
[data-dn-page]{display:flex;flex-direction:column;gap:14px;padding:2px 2px 8px;max-width:640px;}
/* 标签栏：一行排开，窄了就横向滚动，选中那条压一条蓝线 */
[data-dn-tabs]{display:flex;align-items:stretch;gap:2px;overflow-x:auto;scrollbar-width:none;
  border-bottom:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.18));}
[data-dn-tabs]::-webkit-scrollbar{display:none;}
[data-dn-tab]{flex:none;padding:7px 11px 6px;border:0;border-bottom:2px solid transparent;
  background:none;color:var(--dsw-alias-label-tertiary,#9aa0a6);font:600 12px/1.4 inherit;
  letter-spacing:.02em;cursor:pointer;white-space:nowrap;margin-bottom:-1px;}
[data-dn-tab]:hover{color:inherit;}
[data-dn-tab][data-active]{color:#3b82f6;border-bottom-color:#3b82f6;}
[data-dn-tab]:focus-visible{outline:2px solid #3b82f6;outline-offset:-2px;border-radius:4px;}
[data-dn-sec]{display:flex;flex-direction:column;gap:8px;}
[data-dn-sech]{display:flex;align-items:center;gap:6px;width:100%;box-sizing:border-box;padding:6px 2px;
  border:0;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.18));
  background:none;color:inherit;font:inherit;cursor:pointer;text-align:left;}
[data-dn-sech]:hover [data-dn-sectl]{color:#3b82f6;}
[data-dn-caret]{font-size:10px;width:10px;line-height:1;color:var(--dsw-alias-label-tertiary,#9aa0a6);}
[data-dn-sectl]{font-size:12px;font-weight:600;letter-spacing:.02em;}
[data-dn-secbody]{display:flex;flex-direction:column;gap:10px;padding:2px 0;}
[data-dn-h]{font-size:11px;font-weight:600;letter-spacing:.04em;color:var(--dsw-alias-label-tertiary,#9aa0a6);}
[data-dn-row]{display:flex;align-items:center;gap:10px;}
[data-dn-grow]{flex:1;min-width:0;}
[data-dn-label]{font-size:13px;}
[data-dn-note]{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary,#9aa0a6);}
[data-dn-sub]{margin-left:14px;padding-left:12px;border-left:2px solid var(--dsw-alias-border-l2,rgba(255,255,255,.1));
  display:flex;flex-direction:column;gap:10px;}
[data-dn-input]{width:100%;box-sizing:border-box;padding:7px 9px;border-radius:8px;font-size:12px;
  border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.14));
  background:var(--dsw-alias-bg-overlay,rgba(128,128,128,.12));color:inherit;font-family:inherit;}
[data-dn-input]:focus{outline:none;border-color:#3b82f6;}
[data-dn-num]{width:88px;text-align:center;}
select[data-dn-input]{width:auto;min-width:150px;max-width:230px;flex:0 0 auto;}
[data-dn-sw]{flex:none;width:38px;height:22px;border-radius:11px;border:0;cursor:pointer;position:relative;
  background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.35));transition:background .15s;padding:0;}
[data-dn-sw][data-on]{background:#3b82f6;}
[data-dn-sw] i{position:absolute;top:3px;left:3px;width:16px;height:16px;border-radius:50%;background:#fff;
  transition:left .15s;display:block;}
[data-dn-sw][data-on] i{left:19px;}
[data-dn-sw][disabled]{opacity:.45;cursor:default;}
[data-dn-btn]{padding:6px 12px;border-radius:8px;font-size:12px;cursor:pointer;font-family:inherit;
  border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.16));
  background:var(--dsw-alias-bg-overlay,rgba(128,128,128,.12));color:inherit;}
[data-dn-btn]:hover{border-color:#3b82f6;}
[data-dn-btn][disabled]{opacity:.5;cursor:default;}
[data-dn-btn][data-primary]{background:#3b82f6;border-color:#3b82f6;color:#fff;}
[data-dn-msg]{font-size:12px;line-height:18px;padding:7px 10px;border-radius:8px;}
[data-dn-msg][data-kind="ok"]{background:rgba(34,197,94,.14);color:#16a34a;}
[data-dn-msg][data-kind="err"]{background:rgba(239,68,68,.14);color:#dc2626;}
[data-dn-code]{font-family:ui-monospace,Consolas,monospace;font-size:11px;line-height:1.6;
  white-space:pre-wrap;word-break:break-all;padding:7px 9px;border-radius:7px;background:rgba(127,127,127,.10);}
/* 未读数字：挂在侧栏开关旁边的那个小圆 */
[data-dn-chip]{flex:none;display:inline-flex;align-items:center;justify-content:center;
  min-width:16px;height:16px;padding:0 4px;box-sizing:border-box;border:0;border-radius:9px;
  background:#e5484d;color:#fff;font:700 10px/16px inherit;font-variant-numeric:tabular-nums;
  letter-spacing:0;cursor:pointer;box-shadow:0 0 0 1px rgba(0,0,0,.10);
  animation:dn-chip-pop .26s ease-out;}
[data-dn-chip]:hover{background:#d13b40;}
[data-dn-chip]:focus-visible{outline:2px solid #3b82f6;outline-offset:1px;}
/* 未读数字：会话行右侧那个小数字（比侧栏那个再小一号，交给行自己排版） */
[data-dn-rowchip]{flex:none;display:inline-flex;align-items:center;justify-content:center;
  min-width:15px;height:15px;padding:0 4px;margin-right:2px;box-sizing:border-box;border-radius:8px;
  background:#e5484d;color:#fff;font:700 10px/15px inherit;font-variant-numeric:tabular-nums;
  letter-spacing:0;cursor:pointer;user-select:none;box-shadow:0 0 0 1px rgba(0,0,0,.10);}
[data-dn-rowchip]:hover{background:#d13b40;}
@keyframes dn-chip-pop{0%{transform:scale(.55);opacity:.35}60%{transform:scale(1.14)}100%{transform:scale(1);opacity:1}}
`

    /** 事件原因 → 中文（顺序即界面顺序）。 */
    const REASONS = [
      ['completed', '任务完成'],
      ['error', '任务出错'],
      ['blocked', '任务被阻塞'],
      ['max-tokens', '超出 token 上限'],
      ['aborted', '任务被中止'],
    ]

    /** 设置页的标签页：[key, 显示名]。顺序即界面顺序。 */
    const TABS = [
      ['开关', '开关'],
      ['数字', '未读数字'],
      ['提醒', '提醒时机'],
      ['语音', '语音'],
      ['外观', '通知外观'],
      ['状态', '记录与测试'],
    ]

    /** 一行标签。窄了横向滚动；选中的压一条蓝线。 */
    function 标签栏({ active, onPick }) {
      return h('div', { 'data-dn-tabs': '', role: 'tablist' },
        TABS.map(([key, label]) => h('button', {
          key,
          'data-dn-tab': '',
          'data-active': key === active ? '' : undefined,
          'aria-selected': key === active,
          role: 'tab',
          type: 'button',
          onClick: () => onPick(key),
        }, label)))
    }

    /** 网关探测结果 → 人话。 */
    function 网关文案(probe) {
      if (probe === 'online') return '在线'
      if (probe === 'offline') return '没在跑'
      if (probe === 'remote') return '远端（不探）'
      if (probe === 'bad-url') return '地址不对'
      if (typeof probe === 'string' && probe.startsWith('http-')) return '返回 ' + probe.slice(5)
      return String(probe)
    }

    function 开关({ on, onChange, disabled }) {
      return h('button', {
        'data-dn-sw': '',
        'data-on': on ? '' : undefined,
        disabled: disabled ? true : undefined,
        onClick: () => { if (!disabled) onChange(!on) },
        type: 'button',
      }, h('i'))
    }

    function 行({ label, note, children }) {
      return h('div', { 'data-dn-row': '' },
        h('div', { 'data-dn-grow': '' },
          h('div', { 'data-dn-label': '' }, label),
          note ? h('div', { 'data-dn-note': '' }, note) : null),
        children)
    }

    /**
     * 一段可折叠的小节。展开状态记在 localStorage 里（key 用标题），下次进来还是上次的样子。
     * 改成标签页之后默认全展开 —— 标签已经分流过一次，进来再看到一片折起来的标题没有意义。
     * bare：标签名已经说明了这块是什么，就不再重复一个小节标题。
     */
    function 段({ title, children, bare }) {
      const key = 'dsh-notify-open:v2:' + title
      const [open, setOpen] = React.useState(() => {
        try {
          const saved = window.localStorage.getItem(key)
          return saved === null ? true : saved === '1'
        } catch {
          return true
        }
      })
      const 折 = () => {
        const next = !open
        setOpen(next)
        try { window.localStorage.setItem(key, next ? '1' : '0') } catch {}
      }
      if (bare) return h('div', { 'data-dn-sec': '' }, h('div', { 'data-dn-secbody': '' }, children))
      return h('div', { 'data-dn-sec': '' },
        h('button', {
          'data-dn-sech': '', type: 'button', onClick: 折, title: open ? '收起来' : '展开',
        },
          h('span', { 'data-dn-caret': '' }, open ? '▼' : '▶'),
          h('span', { 'data-dn-sectl': '' }, title)),
        open ? h('div', { 'data-dn-secbody': '' }, children) : null)
    }

    // ── 未读数字 ──────────────────────────────────────────────────────────
    // 宿主那头（lib/badge.js）只管记账，画不画由这里决定：
    //   · 侧栏开关旁的小圆点（sidebar.toggle.badge 插槽，桌面壳的更新提示也占这个位置）
    //   · 会话行右侧的数字（sidebar.session.row.trailing 插槽，哪个会话跑完没看就亮在那一行）
    //   · 窗口标题前缀 (4)，任务栏悬停和窗口标题栏都看得见
    // 桌面端在前台查看该会话时自动标成已读，点数字可手动标记。
    const BADGE_POLL_MS = 3000

    /** 3 / 「99+」；count 为 0 时给空串。 */
    function 数字文本(count, max) {
      if (!(count > 0)) return ''
      const limit = Number.isFinite(max) && max > 0 ? Math.floor(max) : 99
      return count > limit ? limit + '+' : String(count)
    }

    /** 标题前缀：(4) DeepSeek Harness —— 先剥掉旧前缀再贴，避免叠成 ((4))。 */
    function 写标题(text) {
      const base = document.title.replace(/^\(\d+\+?\)\s*/, '')
      const next = text === '' ? base : '(' + text + ') ' + base
      if (document.title !== next) document.title = next
    }

    /**
     * 只拉一次 /badge，所有订阅者共用 —— 会话行几十行各开一个定时器会把接口打爆。
     * 快照字段：count（总数）/ sessions（每个会话各几轮没看）/ max / digits / enabled。
     */
    const 徽章库 = (() => {
      const 空 = { count: 0, max: 99, digits: true, enabled: true, sessions: {} }
      let 快照 = 空
      const 订阅者 = new Set()
      let 定时器 = null
      let 在飞 = false

      function 广播() {
        for (const fn of 订阅者) {
          try { fn(快照) } catch {}
        }
      }

      async function 拉() {
        if (在飞) return
        在飞 = true
        try {
          const data = await jget('/badge')
          快照 = {
            count: Number.isFinite(data.count) ? data.count : 0,
            max: Number.isFinite(data.max) ? data.max : 99,
            digits: data.digits !== false,
            enabled: data.enabled !== false,
            sessions: data.sessions !== null && typeof data.sessions === 'object' ? data.sessions : {},
          }
          广播()
        } catch {}
        在飞 = false
      }

      /** 清：不带 id = 全清（总数 + 所有会话）；带 id = 只清那一个会话。 */
      async function 清(sessionId) {
        try {
          await jpost('/badge/clear', sessionId === undefined ? { all: true } : { sessionId })
        } catch { return }
        await 拉()
      }

      function 订(fn) {
        订阅者.add(fn)
        fn(快照)
        if (订阅者.size === 1) {
          void 拉()
          定时器 = window.setInterval(() => {
            if (document.visibilityState === 'hidden') return
            void 拉()
          }, BADGE_POLL_MS)
        }
        return () => {
          订阅者.delete(fn)
          if (订阅者.size === 0 && 定时器 !== null) {
            window.clearInterval(定时器)
            定时器 = null
          }
        }
      }

      return { 订, 清, 拉 }
    })()

    /** 订阅未读快照（侧栏总数与每一行共用同一份轮询）。 */
    function use徽章() {
      const [snap, setSnap] = React.useState({ count: 0, max: 99, digits: true, enabled: true, sessions: {} })
      React.useEffect(() => 徽章库.订(setSnap), [])
      return snap
    }

    /** 侧栏开关旁的总数：点一下全清。 */
    function 未读徽章() {
      const state = use徽章()
      const 前缀 = React.useRef('')

      const text = 数字文本(state.count, state.max)
      const 该画 = state.enabled && state.digits

      React.useEffect(() => {
        前缀.current = 该画 ? text : ''
        写标题(前缀.current)
      }, [text, 该画])

      // 标题会被别处（会话标题之类）整个重写：盯着 <title>，改回来。
      React.useEffect(() => {
        const titleEl = document.querySelector('title')
        if (!titleEl || typeof MutationObserver !== 'function') return
        const 守 = new MutationObserver(() => { 写标题(前缀.current) })
        守.observe(titleEl, { childList: true, subtree: true, characterData: true })
        return () => 守.disconnect()
      }, [])

      if (!该画 || text === '') return null
      // key 跟着数字走：数一变就重建这个元素，弹出动画才会重放一次
      return h('button', {
        key: text,
        'data-dn-chip': '',
        type: 'button',
        title: state.count + ' 轮任务跑完了你还没看，点一下全清',
        'aria-label': '未读任务 ' + text,
        onClick: () => { void 徽章库.清() },
      }, text)
    }

    /**
     * 会话行右侧的数字：只画这一行那个会话的未读，别的会话不亮。
     * 插槽只给 sessionId（DSH 的 sidebar.session.row.trailing 声明），拿不到就不画。
     */
    function 会话行数字(props) {
      const sessionId = props?.sessionId
      const state = use徽章()
      if (typeof sessionId !== 'string' || sessionId === '') return null
      if (!state.enabled || !state.digits) return null
      const unreadId = Object.hasOwn(state.sessions, sessionId) ? sessionId
        : Object.keys(state.sessions).find(id => sessionKey(id) === sessionKey(sessionId))
      const n = state.sessions[unreadId] ?? 0
      if (!(n > 0)) return null
      return h('span', {
        'data-dn-rowchip': '',
        title: '这个会话有 ' + n + ' 轮跑完了你还没看，点一下清掉',
        onClick: (e) => {
          // 别让点击冒泡到行（那会把当前会话切走），只清这个数
          e.preventDefault()
          e.stopPropagation()
          void 徽章库.清(unreadId)
        },
      }, 数字文本(n, state.max))
    }

    function sessionKey(id) {
      return typeof id === 'string' ? id.replace(/^session-(?=[0-9a-f]{8}-)/i, '') : ''
    }

    function desktopCompletions(ctx) {
      const controller = new AbortController()
      const { signal } = controller
      const receipts = new Map()
      const notifications = new Set()
      const subscriptions = []
      let badges = {}
      let clearing = ''
      let refreshTimer
      let windowsToast = false
      let readingClicks = false

      const sessionRows = () => Object.values(ctx.get('sessions')?.list.getSnapshot().byId || {})
      function visibleSession() {
        if (document.visibilityState !== 'visible' || !document.hasFocus()) return ''
        if (ctx.get('layout')?.panelInfo.getSnapshot().activePanelId !== null) return ''
        return sessionKey(sessionRows().find(row => row.retainedBy?.mainView > 0)?.id)
      }

      // Focus and navigation may arrive in the same task when a toast is clicked.
      function scheduleRead() {
        clearTimeout(refreshTimer)
        refreshTimer = setTimeout(async () => {
          const visible = visibleSession()
          const target = visible && Object.keys(badges).find(id => sessionKey(id) === visible && badges[id] > 0)
          if (!target || clearing === target || signal.aborted) return
          clearing = target
          try { await 徽章库.清(target) } finally { if (clearing === target) clearing = '' }
        }, 0)
      }

      // 任务栏只关心是否回到了 DSH。具体会话是否已读仍由 scheduleRead 单独判断。
      let windowWasActive = false
      function syncWindowFocus(event) {
        const active = event?.type !== 'blur' && document.visibilityState === 'visible' && document.hasFocus()
        if (active && !windowWasActive) {
          void readClicks()
          void jpost('/badge/clear', {}, signal).catch(error => {
            if (!signal.aborted) console.warn('[dsh-notify] 清除任务栏提醒失败', error)
          })
        }
        windowWasActive = active
        if (active) scheduleRead()
      }

      const refs = [ctx.get('sessions').list, ctx.get('layout').panelInfo]
      for (const source of refs) subscriptions.push(source.subscribe(scheduleRead))
      subscriptions.push(徽章库.订(state => { badges = state.sessions; scheduleRead() }))
      window.addEventListener('focus', syncWindowFocus)
      window.addEventListener('blur', syncWindowFocus)
      document.addEventListener('visibilitychange', syncWindowFocus)
      syncWindowFocus()

      async function openTarget(item) {
        const target = sessionRows().find(row => sessionKey(row.id) === sessionKey(item.sessionId))?.id || item.sessionId
        ctx.get('uiWorkspace').openSession(target)
        window.focus()
        if (document.visibilityState !== 'visible' || !document.hasFocus()) {
          await jpost('/completions/activate', {
            sessionId: item.sessionId, turnId: item.turnId, lease: item.lease,
          }, signal)
        }
        // The OS can restore asynchronously; only the focus/view observer marks a session as read.
        scheduleRead()
      }

      async function readClicks() {
        if (!windowsToast || readingClicks || signal.aborted) return
        readingClicks = true
        try {
          const { clicks } = await jpost('/completions/clicks', {}, signal)
          for (const item of clicks) {
            if (signal.aborted) return
            await openTarget(item)
            await jpost('/completions/click-read', { lease: item.lease }, signal)
          }
        } catch (error) {
          if (!signal.aborted) console.warn('[dsh-notify] 读取通知点击失败', error)
        } finally { readingClicks = false }
      }

      async function show(item) {
        if (visibleSession() === sessionKey(item.sessionId)) return { status: 'viewed' }
        if (windowsToast) {
          const { status } = await jpost('/completions/show', {
            sessionId: item.sessionId, turnId: item.turnId, lease: item.lease,
          }, signal)
          if (status !== 'submitted') throw new Error('本机弹窗服务未确认提交')
          return { status }
        }
        const Native = window.Notification
        if (!Native) throw new Error('桌面通知 API 不可用')
        const permission = Native.permission === 'default' ? await Native.requestPermission() : Native.permission
        if (signal.aborted) throw signal.reason
        if (permission !== 'granted') throw new Error('桌面通知权限为 ' + permission)
        if (visibleSession() === sessionKey(item.sessionId)) return { status: 'viewed' }
        const label = REASONS.find(([code]) => code === item.reason)?.[1] || item.reason || '本轮结束'
        const toast = new Native(item.title || 'DeepSeek Harness', {
          body: [label, item.text].filter(Boolean).join('\n'),
          tag: JSON.stringify([item.sessionId, item.turnId]),
        })
        notifications.add(toast)
        toast.onclick = () => {
          void openTarget(item).catch(error => {
            if (!signal.aborted) console.warn('[dsh-notify] 无法打开通知对应会话', error)
          })
          toast.close()
        }
        toast.onclose = () => notifications.delete(toast)
        return new Promise((resolve, reject) => {
          const stop = () => finish(new Error('桌面通知组件已卸载'))
          const timer = setTimeout(() => finish(new Error('系统未返回通知提交结果')), 5000)
          function finish(error) {
            clearTimeout(timer)
            signal.removeEventListener('abort', stop)
            toast.onshow = null
            toast.onerror = null
            if (error) {
              toast.close()
              notifications.delete(toast)
              reject(error)
            } else resolve({ status: 'submitted' })
          }
          toast.onshow = () => finish()
          toast.onerror = () => finish(new Error('系统未接受桌面通知'))
          signal.addEventListener('abort', stop, { once: true })
        })
      }

      // Keep receipts across a failed HTTP acknowledgement. A re-leased turn reuses
      // its local result and notification tag instead of producing another popup.
      async function consume(item) {
        const key = JSON.stringify([item.sessionId, item.turnId])
        let receipt = receipts.get(key)
        if (!receipt) {
          try { receipt = await show(item) }
          catch (error) { receipt = { status: 'failed', error: String(error?.message || error) } }
          if (signal.aborted) return
          receipts.set(key, receipt)
        }
        try {
          await jpost('/completions/result', {
            sessionId: item.sessionId, turnId: item.turnId, lease: item.lease, ...receipt,
          }, signal)
        } catch (error) {
          if (error.status !== 409) throw error
          // 过期租约或之前的已读操作已结清这一轮，服务端拥有最终结果。
        }
        receipts.delete(key)
        void 徽章库.拉()
      }

      function pause(ms) {
        return new Promise(resolve => {
          function resume() {
            clearTimeout(timer)
            signal.removeEventListener('abort', resume)
            resolve()
          }
          const timer = setTimeout(resume, ms)
          signal.addEventListener('abort', resume, { once: true })
        })
      }
      async function run() {
        let delay = 500
        while (!signal.aborted) {
          try {
            const batch = await jpost('/completions/claim', {}, signal)
            if (signal.aborted) return
            const { items } = batch
            windowsToast = batch.windowsToast === true
            await readClicks()
            if (!Array.isArray(items)) throw new Error('无效的完成通知响应')
            const results = await Promise.allSettled(items.map(consume))
            const failed = results.find(result => result.status === 'rejected')
            if (failed) throw failed.reason
            delay = 500
          } catch (error) {
            if (signal.aborted) return
            console.warn('[dsh-notify] 完成通知通道', error)
            await pause(delay)
            delay = Math.min(delay * 2, 10000)
          }
        }
      }
      void run()
      return () => {
        controller.abort()
        clearTimeout(refreshTimer)
        window.removeEventListener('focus', syncWindowFocus)
        window.removeEventListener('blur', syncWindowFocus)
        document.removeEventListener('visibilitychange', syncWindowFocus)
        subscriptions.forEach(stop => stop())
        notifications.forEach(toast => toast.close())
        notifications.clear()
      }
    }

    function Panel() {
      const [cfg, setCfg] = React.useState(null)
      const [gateways, setGateways] = React.useState([])
      const [recent, setRecent] = React.useState([])
      const [err, setErr] = React.useState('')
      const [msg, setMsg] = React.useState('')
      const [busy, setBusy] = React.useState(false)
      const [file, setFile] = React.useState('')
      const [sessions, setSessions] = React.useState([])
      const [sesMsg, setSesMsg] = React.useState('')
      // 通知样式：应用名和图标不在插件里生效，要转给本机 toast 网关改开始菜单快捷方式
      const [styleName, setStyleName] = React.useState('')
      const [styleIcon, setStyleIcon] = React.useState('')
      const [styleMsg, setStyleMsg] = React.useState('')
      const 选图 = React.useRef(null)
      const 定时 = React.useRef(null)
      // 当前配置的最新副本：改() 基于它算下一个值，不依赖闭包里那份可能过期的 cfg
      const 现值 = React.useRef(null)
      // 还没落盘的那一份（切走页面时补发，见下面的卸载清理）
      const 待存 = React.useRef(null)
      // 标签页：默认停在「开关」，选过的记住
      const [标签, set标签] = React.useState(() => {
        try {
          const saved = window.localStorage.getItem('dsh-notify-tab')
          return TABS.some(([key]) => key === saved) ? saved : TABS[0][0]
        } catch {
          return TABS[0][0]
        }
      })
      const 换标签 = (name) => {
        set标签(name)
        try { window.localStorage.setItem('dsh-notify-tab', name) } catch {}
      }

      React.useEffect(() => {
        let alive = true
        jget('/config').then((r) => {
          if (!alive) return
          现值.current = r.config
          setCfg(r.config)
          setFile(r.file || '')
          // 样式以网关实际生效的为准；网关问不到才退回覆盖层里记的那份
          if (r.gatewayStyle && typeof r.gatewayStyle === 'object') {
            setStyleName(String(r.gatewayStyle.appName || ''))
            setStyleIcon(String(r.gatewayStyle.icon || ''))
          } else if (r.config && r.config.style) {
            setStyleName(String(r.config.style.appName || ''))
            setStyleIcon(String(r.config.style.icon || ''))
          }
        }).catch((e) => { if (alive) setErr(String(e.message || e)) })
        // 网关是不是还活着，单独问一次（它是个本机常驻进程，最容易悄悄没了）
        jget('/status').then((r) => {
          if (!alive) return
          if (Array.isArray(r.gateways)) setGateways(r.gateways)
          if (Array.isArray(r.recentCompletions)) setRecent(r.recentCompletions)
        }).catch(() => {})
        // 会话列表（按对话管理通知）
        jget('/sessions').then((r) => {
          if (alive && Array.isArray(r.sessions)) setSessions(r.sessions)
        }).catch(() => {})
        return () => {
          alive = false
          // 切走页面时，还没发出去的那次修改要补发——不然点了开关就走等于没点
          const pending = 待存.current
          if (定时.current) clearTimeout(定时.current)
          定时.current = null
          待存.current = null
          if (pending) jpost('/config', pending).catch(() => {})
        }
      }, [])

      /** 记下改后的值并落盘；immediate=true 时立刻发（开关用），否则 debounce（输入框用）。 */
      function 改(patch, immediate) {
        const base = 现值.current || cfg
        if (!base) return
        const next = JSON.parse(JSON.stringify(base))
        for (const [key, value] of Object.entries(patch)) {
          if (key.includes('.')) {
            const [group, sub] = key.split('.')
            next[group] ??= {}
            next[group][sub] = value
          } else {
            next[key] = value
          }
        }
        现值.current = next
        setCfg(next)
        待存.current = next
        if (定时.current) clearTimeout(定时.current)
        const send = () => {
          定时.current = null
          jpost('/config', next)
            .then((r) => {
              待存.current = null
              setMsg('已保存')
              setErr('')
              if (r && r.config) {
                现值.current = r.config
                setCfg(r.config)
              }
            })
            .catch((e) => setErr('保存失败：' + String(e.message || e)))
        }
        if (immediate) {
          send()
          return
        }
        定时.current = setTimeout(send, 400)
      }

      async function 立即存(next) {
        setBusy(true)
        try {
          const r = await jpost('/config', next)
          现值.current = r.config
          setCfg(r.config)
          setMsg('已保存')
          setErr('')
        } catch (e) {
          setErr('保存失败：' + String(e.message || e))
        } finally {
          setBusy(false)
        }
      }

      async function 试一下() {
        setBusy(true)
        setErr('')
        setMsg('')
        try {
          const r = await jpost('/test', {})
          if (Array.isArray(r.gateways)) setGateways(r.gateways)
          if (!r.ok) setErr(r.error || '没发出去')
          else if (r.warning) setErr(r.warning)
          else setMsg('测试已排入 ' + r.lanes + ' 条通道')
        } catch (e) {
          setErr('发送失败：' + String(e.message || e))
        } finally {
          setBusy(false)
        }
      }

      async function 查网关() {
        setBusy(true)
        try {
          const r = await jget('/status')
          if (Array.isArray(r.gateways)) setGateways(r.gateways)
          if (Array.isArray(r.recentCompletions)) setRecent(r.recentCompletions)
          setMsg('通知状态已刷新')
          setErr('')
        } catch (e) {
          setErr('查不了：' + String(e.message || e))
        } finally {
          setBusy(false)
        }
      }

      /** 把样式交给网关：改名 / 换图标都会重建通知头部那个开始菜单快捷方式。 */
      async function 存样式(payload, 成功文案) {
        setBusy(true)
        setStyleMsg('')
        try {
          const r = await jpost('/style', payload)
          const gw = r.gateway && typeof r.gateway === 'object' ? r.gateway : null
          if (gw) {
            if (typeof gw.appName === 'string') setStyleName(gw.appName)
            if (typeof gw.icon === 'string') setStyleIcon(gw.icon)
          }
          if (!r.ok) setStyleMsg(r.error || '没改成')
          else setStyleMsg(成功文案 || '样式已更新')
        } catch (e) {
          setStyleMsg('失败：' + String(e.message || e))
        } finally {
          setBusy(false)
        }
      }

      /** 选一张本地图片当图标：浏览器读成 base64 交给网关落盘（网页拿不到真实路径）。 */
      function 选图标文件(e) {
        const file = e.target.files && e.target.files[0]
        e.target.value = ''
        if (!file) return
        if (file.size > 8 * 1024 * 1024) {
          setStyleMsg('图太大了，选 8 MB 以内的')
          return
        }
        const reader = new FileReader()
        reader.onload = () => {
          const dataUrl = String(reader.result || '')
          const comma = dataUrl.indexOf(',')
          if (comma < 0) {
            setStyleMsg('这张图读不出来')
            return
          }
          存样式({ iconBase64: dataUrl.slice(comma + 1), iconName: file.name }, '图标换好了：' + file.name)
        }
        reader.onerror = () => setStyleMsg('读文件失败')
        reader.readAsDataURL(file)
      }

      async function 恢复默认() {        setBusy(true)
        try {
          const r = await jpost('/reset', {})
          现值.current = r.config
          待存.current = null
          setCfg(r.config)
          setMsg('已回到插件默认配置')
          setErr('')
        } catch (e) {
          setErr('恢复失败：' + String(e.message || e))
        } finally {
          setBusy(false)
        }
      }

      async function 刷新会话() {
        try {
          const r = await jget('/sessions')
          if (Array.isArray(r.sessions)) setSessions(r.sessions)
          setSesMsg('列表已刷新')
        } catch (e) {
          setSesMsg('读不到列表：' + String(e.message || e))
        }
      }

      async function 切会话(id, on) {
        try {
          const r = await jpost('/sessions', { id, enabled: on })
          if (Array.isArray(r.sessions)) setSessions(r.sessions)
          setSesMsg('已保存')
        } catch (e) {
          setSesMsg('保存失败：' + String(e.message || e))
        }
      }

      /** 时间戳 → 「10-29 03:04」。 */
      function 时间(at) {
        if (!at) return ''
        const d = new Date(at)
        const p = (n) => String(n).padStart(2, '0')
        return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
      }

      if (err && !cfg) {
        return h('div', { 'data-dn-page': '' },
          h('div', { 'data-dn-msg': '', 'data-kind': 'err' }, err),
          h('div', { 'data-dn-note': '' }, '宿主那半边可能没起来：确认 DSH 重启过，且这个插件加载成功。'))
      }
      if (!cfg) return h('div', { 'data-dn-page': '' }, h('div', { 'data-dn-note': '' }, '读配置中…'))

      const turnEnd = cfg.turnEnd || {}
      const conf = cfg.confirmation || {}
      const sapi = cfg.sapi || {}
      const esc = cfg.escalation || {}
      const badge = cfg.badge || {}
      const reasons = Array.isArray(turnEnd.reasons) ? turnEnd.reasons : []

      return h('div', { 'data-dn-page': '' },

        h(标签栏, { active: 标签, onPick: 换标签 }),

        msg ? h('div', { 'data-dn-msg': '', 'data-kind': 'ok' }, msg) : null,
        err ? h('div', { 'data-dn-msg': '', 'data-kind': 'err' }, err) : null,

        标签 === '开关' ? h(段, {
          title: '通知开关',
          defaultOpen: true,
          children: [
            行({
              label: '总开关',
              note: '关掉以后一条通知都不发（「试一试」还能用来测链路）',
              children: 开关({ on: cfg.enabled !== false, onChange: (v) => 改({ enabled: v }, true) }),
            }),
            行({
              label: '新对话默认通知',
              note: '每个对话可以单独关；这里管的是没单独设过的那些',
              children: 开关({ on: cfg.sessionDefault !== false, onChange: (v) => 改({ sessionDefault: v }, true) }),
            }),
            h('div', { 'data-dn-sub': '' },
              行({
                label: '按对话管理',
                note: '最近 30 个对话。标「单独改过」的不再跟默认走',
                children: h('button', {
                  'data-dn-btn': '', type: 'button', onClick: 刷新会话,
                }, '刷新列表'),
              }),
              sessions.length === 0
                ? h('div', { 'data-dn-note': '' }, '还没有列表；点一下「刷新列表」。')
                : sessions.map((s) => 行({
                  key: s.id,
                  label: s.title + (s.busy ? ' · 正在跑' : ''),
                  note: 时间(s.at) + '　' + s.id.slice(0, 22) + '…' + (s.overridden ? '　· 单独改过' : ''),
                  children: 开关({
                    on: s.enabled !== false,
                    onChange: (v) => 切会话(s.id, v),
                  }),
                })),
              sesMsg ? h('div', { 'data-dn-note': '' }, sesMsg) : null),
          ],
        }) : null,

        标签 === '数字' ? h(段, {
          title: '未读数字',
          bare: true,
          children: [
            行({
              label: '任务完成时累加数字',
              note: '数记在 $DSH_HOME/dsh-notify/badge.json；关掉就一条都不记',
              children: 开关({ on: badge.enabled !== false, onChange: (v) => 改({ 'badge.enabled': v }, true) }),
            }),
            行({
              label: '在界面上画出来',
              note: '关掉只记账、不占位置：侧栏的小圆点和标题前面的数字都没了',
              children: 开关({ on: badge.digits !== false, onChange: (v) => 改({ 'badge.digits': v }, true) }),
            }),
            行({
              label: '任务完成时弹窗',
              note: '关掉仍记账、仍画数字，只是不弹系统通知；需要人工确认的通知不受影响',
              children: 开关({ on: badge.popup !== false, onChange: (v) => 改({ 'badge.popup': v }, true) }),
            }),
            行({
              label: '同时发送到其他已配置通道',
              note: '额外推送使用已配置的通道。桌面弹窗由总开关、会话开关和「任务完成时弹窗」共同控制，语音可单独开关。',
              children: 开关({ on: (turnEnd.extraChannels ?? badge.banner) !== false, onChange: (v) => 改({ 'turnEnd.extraChannels': v }, true) }),
            }),
            行({
              label: '数字上限',
              note: '超过就显示成「上限+」',
              children: h('input', {
                'data-dn-input': '',
                'data-dn-num': '',
                type: 'number',
                min: 1,
                max: 999,
                value: String(badge.max ?? 99),
                onChange: (e) => 改({ 'badge.max': Math.min(999, Math.max(1, Number(e.target.value) || 99)) }, false),
              }),
            }),
            h('div', { 'data-dn-note': '' },
              '查看对话时自动清除这条对话的未读。侧栏和标题显示剩余总数；点总数可手动全部标成已读。'),
          ],
        }) : null,

        标签 === '外观' ? h(段, {
          title: '网关通知样式',
          bare: true,
          children: [
            h('div', { 'data-dn-label': '' }, '通知头部显示的名字'),
            h('div', { 'data-dn-row': '' },
              h('input', {
                'data-dn-input': '',
                value: styleName,
                maxLength: 40,
                placeholder: 'DeepSeek Harness 通知',
                onChange: (e) => setStyleName(e.target.value),
              }),
              h('button', {
                'data-dn-btn': '', type: 'button', disabled: busy,
                onClick: () => 存样式({ appName: styleName }, '名字改好了'),
              }, '存名字')),
            h('div', { 'data-dn-note': '' },
              '就是通知左上角那一行。改完立刻生效；要是通知里还显示旧名字，重启一次资源管理器。'),
            h('div', { 'data-dn-label': '' }, '图标'),
            h('div', { 'data-dn-row': '' },
              h('button', {
                'data-dn-btn': '', type: 'button', disabled: busy,
                onClick: () => { if (选图.current) 选图.current.click() },
              }, '选一张图'),
              h('button', {
                'data-dn-btn': '', type: 'button', disabled: busy,
                onClick: () => 存样式({ resetIcon: true }, '图标换回默认的了'),
              }, '恢复默认'),
              h('button', {
                'data-dn-btn': '', type: 'button', disabled: busy,
                onClick: 试一下,
              }, '试一条')),
            h('input', {
              type: 'file',
              accept: 'image/png,image/jpeg,image/bmp,image/x-icon',
              ref: 选图,
              style: { display: 'none' },
              onChange: 选图标文件,
            }),
            h('div', { 'data-dn-note': '' }, styleIcon ? '当前图标：' + styleIcon : '当前图标：网关默认'),
            styleMsg
              ? h('div', {
                'data-dn-msg': '',
                'data-kind': styleMsg.startsWith('失败') || styleMsg === '没改成' ? 'err' : 'ok',
              }, styleMsg)
              : null,
            h('div', { 'data-dn-note': '' },
              '选的图会存一份到 工具\\通知\\custom-icon.*，通知头部的图标自动转成 .ico；'
              + '「试一条」按当前配置真发一条，看得见效果。'),
          ],
        }) : null,

        标签 === '语音' ? h(段, {
          title: '语音',
          bare: true,
          children: [
            行({
              label: '念一遍',
              note: '用 Windows 自带语音把通知念出来，不用看屏幕',
              children: 开关({ on: sapi.enabled === true, onChange: (v) => 改({ 'sapi.enabled': v }, true) }),
            }),
            h('div', { 'data-dn-sub': '' },
              行({
                label: '念的内容',
                note: '可用变量：{title} 会话标题、{reason} 状态、{duration} 用时',
                children: null,
              }),
              h('input', {
                'data-dn-input': '',
                value: sapi.template || '',
                onChange: (e) => 改({ 'sapi.template': e.target.value }),
                disabled: sapi.enabled !== true,
              }),
              行({
                label: '音色',
                note: 'auto = 自动挑中文语音',
                children: h('input', {
                  'data-dn-input': '',
                  style: { width: '150px' },
                  value: sapi.voice || 'auto',
                  onChange: (e) => 改({ 'sapi.voice': e.target.value }),
                  disabled: sapi.enabled !== true,
                }),
              }),
              行({
                label: '同时来两条时',
                children: h('select', {
                  'data-dn-input': '',
                  value: sapi.queue || 'merge',
                  onChange: (e) => 改({ 'sapi.queue': e.target.value }),
                  disabled: sapi.enabled !== true,
                },
                  h('option', { value: 'merge' }, '只念最新那条'),
                  h('option', { value: 'drop' }, '剩下的丢掉')),
              })),
          ],
        }) : null,

        标签 === '提醒' ? h(段, {
          title: '什么时候提醒',
          defaultOpen: false,
          children: [
            ...REASONS.map(([code, label]) => 行({
              label,
              children: 开关({
                on: reasons.includes(code),
                onChange: (v) => 改({
                  'turnEnd.reasons': v
                    ? [...new Set([...reasons, code])]
                    : reasons.filter((item) => item !== code),
                }, true),
              }),
            })),
            h('div', { 'data-dn-sub': '' },
              h('div', { 'data-dn-note': '' }, '每轮结束立即处理；打开这条会话时静默，切走后显示 Windows 通知。'),
              行({
                label: '干活时别打扰',
                note: '「等太久没回应」那种升级提醒，这一轮还在跑就先攒着，收尾一起说。首次提醒不受影响',
                children: 开关({ on: turnEnd.quietDuringTurn !== false, onChange: (v) => 改({ 'turnEnd.quietDuringTurn': v }, true) }),
              }),
              行({
                label: '收尾时报一下攒了几次',
                note: '跑的过程中攒下的待确认，结束时附在那条通知里，例如「期间有 3 次待确认」',
                children: 开关({ on: turnEnd.reportPending !== false, onChange: (v) => 改({ 'turnEnd.reportPending': v }, true) }),
              }),
              行({
                label: '只提醒你发起的',
                note: '只接收用户和 QQ 发起的轮次，过滤其他已知来源',
                children: 开关({
                  on: Array.isArray(turnEnd.sources) && turnEnd.sources.length > 0,
                  onChange: (v) => 改({ 'turnEnd.sources': v ? ['user', 'qq'] : [] }, true),
                }),
              }),
              行({
                label: '带上最近一句回复',
                note: '默认不带：通知里只会有标题和状态，不会有正文',
                children: 开关({ on: turnEnd.includeText === true, onChange: (v) => 改({ 'turnEnd.includeText': v }, true) }),
              })),
          ],
        }) : null,

        标签 === '提醒' ? h(段, {
          title: '要你动手的时候',
          defaultOpen: false,
          children: [
            行({
              label: '审批弹窗',
              note: '要用工具、要放开沙箱这类等你点头的时刻',
              children: 开关({ on: conf.approval === true, onChange: (v) => 改({ 'confirmation.approval': v }, true) }),
            }),
            行({
              label: '自动放行就别吵',
              note: '机器自己批掉的不提醒，只有真挂在那儿等你点的才提醒',
              children: 开关({ on: conf.smartApproval !== false, onChange: (v) => 改({ 'confirmation.smartApproval': v }, true) }),
            }),
            行({
              label: '等几秒算「真在等人」',
              note: '审批弹出来这么久还没被决定，就当它是真的卡住了。设 0 等于关掉上面那条',
              children: h('input', {
                'data-dn-input': '',
                'data-dn-num': '',
                type: 'number',
                min: 0,
                max: 60,
                value: Number(((conf.smartApprovalWaitMs ?? 1000) / 1000).toFixed(1)),
                onChange: (e) => 改({ 'confirmation.smartApprovalWaitMs': Math.max(0, Number(e.target.value) || 0) * 1000 }),
              }),
            }),
            行({
              label: '我提问时',
              children: h('select', {
                'data-dn-input': '',
                value: conf.askUserQuestion || 'auto',
                onChange: (e) => 改({ 'confirmation.askUserQuestion': e.target.value }),
              },
                h('option', { value: 'auto' }, '自动（有网页界面才提醒）'),
                h('option', { value: 'on' }, '总是提醒'),
                h('option', { value: 'off' }, '不提醒')),
            }),
            行({
              label: '等多久没回应再吼一次（分钟）',
              note: '填 0 就关掉这个升级提醒',
              children: h('input', {
                'data-dn-input': '',
                'data-dn-num': '',
                type: 'number',
                min: 0,
                max: 1440,
                value: Math.round((conf.timeoutMs ?? 600000) / 60000),
                onChange: (e) => 改({ 'confirmation.timeoutMs': Math.max(0, Number(e.target.value) || 0) * 60000 }),
              }),
            }),
            行({
              label: '升级时也念一遍',
              children: 开关({ on: esc.sapi === true, onChange: (v) => 改({ 'escalation.sapi': v }, true) }),
            }),
            行({
              label: '提问里带上问题摘要',
              note: '截到 120 字以内，不含选项细节',
              children: 开关({ on: conf.includeQuestion === true, onChange: (v) => 改({ 'confirmation.includeQuestion': v }, true) }),
            }),
          ],
        }) : null,

        标签 === '开关' ? h(段, {
          title: '范围',
          defaultOpen: false,
          children: [
            行({
              label: '只提醒主会话',
              note: '关掉的话，子代理跑完也会提醒（一般不用开）',
              children: 开关({ on: cfg.rootOnly === true, onChange: (v) => 改({ rootOnly: v }, true) }),
            }),
          ],
        }) : null,

        标签 === '状态' ? h(段, {
          title: '通知记录与测试',
          defaultOpen: false,
          children: [
            h('div', { 'data-dn-row': '' },
              h('button', { 'data-dn-btn': '', 'data-primary': '', disabled: busy, onClick: 试一下, type: 'button' }, '测试网关与语音'),
              h('button', { 'data-dn-btn': '', disabled: busy, onClick: 查网关, type: 'button' }, '刷新状态'),
              h('button', { 'data-dn-btn': '', disabled: busy, onClick: 恢复默认, type: 'button' }, '恢复默认')),
            h('div', {
              'data-dn-msg': '',
              'data-kind': gateways.some((g) => g.probe === 'offline') ? 'err' : 'ok',
            }, gateways.length === 0
              ? '未配置本机推送网关'
              : gateways.map((g) => g.id + '：' + 网关文案(g.probe)).join('　')),
            h('div', { 'data-dn-note': '' },
              '此测试使用已配置的推送通道和语音。桌面完成提醒由 Windows 显示，实际处理结果见下方记录。'),
            h('div', { 'data-dn-label': '' }, '最近完成的轮次'),
            recent.length === 0 ? h('div', { 'data-dn-note': '' }, '暂无完成记录')
              : recent.map(item => h('div', { key: JSON.stringify([item.sessionId, item.turnId]), 'data-dn-code': '' },
                [时间(item.at), ({ submitted: '已提交系统通知', viewed: '正在查看，静默', failed: '发送失败',
                  pending: '等待桌面接收', claimed: '桌面正在处理', suppressed: '已按设置静默' })[item.status] || item.status,
                item.sessionId, item.turnId, item.error].filter(Boolean).join(' · '))),
          ],
        }) : null,

        标签 === '状态' ? h(段, {
          title: '存在哪',
          defaultOpen: false,
          children: [
            h('div', { 'data-dn-code': '' }, file || '(未知)'),
            h('div', { 'data-dn-note': '' },
              '这一页写的是覆盖层，改完立刻生效；想改通道（推到手机 / 换 webhook 地址）还得去 profile 的 cordis.patch.yml，那要重启。'),
          ],
        }) : null,
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        if (window.location?.protocol === 'dsh-app:' && window.location.hostname === 'app'
          && window.top === window) {
          ctx.inject(['sessions', 'layout', 'uiWorkspace'], scope => {
            scope.effect(() => desktopCompletions(scope), 'dsh-notify: 桌面完成通知')
          })
        }
        const style = document.createElement('style')
        style.setAttribute('data-plugin-css', 'dsh-notify')
        style.textContent = CSS
        document.head.appendChild(style)
        ctx.effect(() => () => style.remove(), 'dsh-notify: 设置页样式')

        const slots = (typeof ctx.get === 'function' ? ctx.get('slots') : undefined) || ctx.slots
        if (!slots || typeof slots.inject !== 'function') return
        slots.inject('settings.section', () => slots.register(
          // 编号按 工具\工具说明.txt 的清单走：7 号空着不回收，新工具往后排，所以是 14。
          // order 也往后排（39 是 10 号，36 留给空着的 7 号），不去顶空号。
          { name: 'settings.section', id: 'dsh-notify', order: 40, label: '14. 任务通知' },
          () => h(Panel),
        ))

        // 未读数字：挂在侧栏开关旁边（桌面壳的更新提示也占这个位置，两者并排）。
        slots.inject('sidebar.toggle.badge', () => slots.register(
          { name: 'sidebar.toggle.badge', id: 'dsh-notify-badge' },
          () => h(未读徽章),
        ))

        // 未读数字（按会话）：会话行右侧，哪个会话跑完了没看就亮在那一行。
        // trailing 的位置在时间标签之后、置顶标记之前；slot 只把 sessionId 传进来。
        slots.inject('sidebar.session.row.trailing', () => slots.register(
          { name: 'sidebar.session.row.trailing', id: 'dsh-notify-row-badge', order: 60 },
          (props) => h(会话行数字, { sessionId: props?.sessionId }),
        ))
      },
    }
  },
})
