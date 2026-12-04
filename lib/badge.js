// 完成事件、回执与未读数同一次写盘。每个轮次只有一个可续领的桌面投递记录。
import { randomUUID } from 'node:crypto'
import {
  closeSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { configDir } from './runtime-config.js'

const SESSION_ID = /^[A-Za-z0-9_-]{1,128}$/
const LEASE_MS = 45_000
const HISTORY = 200
const MAX_PENDING = 512
const sleepCell = new Int32Array(new SharedArrayBuffer(4))

export function badgePath() {
  return join(configDir(), 'badge.json')
}

function validId(id) {
  return typeof id === 'string' && SESSION_ID.test(id) && !(id in Object.prototype)
}

function pending(item) {
  return item.status === 'pending' || item.status === 'claimed'
}

function bounded(value, limit) {
  return typeof value === 'string' ? value.slice(0, limit) : ''
}

function readState(file) {
  let raw
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error
  }
  const sessions = {}
  for (const [key, n] of Object.entries(raw?.sessions ?? {})) {
    if (validId(key) && Number.isSafeInteger(n) && n > 0) sessions[key] = n
  }
  // 桌面壳直接读 count。侧栏合计和逐会话未读独立保存，聚焦后仍可逐条查看。
  const count = Number.isSafeInteger(raw?.count) && raw.count > 0 ? raw.count : 0
  const total = Object.values(sessions).reduce((sum, n) => sum + n, 0)
  const unreadCount = Math.max(total, Number.isSafeInteger(raw?.unreadCount) ? raw.unreadCount : count)
  const taskbarSessions = {}
  // 老文件只有一部分角标时无法判断归属，等下一次聚焦统一清除。
  const attribution = raw?.taskbarSessions ?? (count >= total ? sessions : {})
  for (const [id, n] of Object.entries(attribution)) {
    if (Object.hasOwn(sessions, id) && Number.isSafeInteger(n) && n > 0) {
      taskbarSessions[id] = Math.min(sessions[id], n)
    }
  }
  return {
    count, unreadCount, taskbarSessions,
    at: Number.isFinite(raw?.at) ? raw.at : 0,
    lastReason: bounded(raw?.lastReason, 32),
    epoch: Number.isSafeInteger(raw?.epoch) ? raw.epoch : 0,
    sessions,
    completions: Array.isArray(raw?.completions) ? raw.completions.filter(i => validId(i?.sessionId) && typeof i.turnId === 'string') : [],
    lastTurns: raw?.lastTurns && typeof raw.lastTurns === 'object' ? raw.lastTurns : {},
  }
}

// desktop / web profile 可以共用 DSH_HOME。先独占，再重读并提交，避免另一进程覆盖新轮次。
function lock(file) {
  const deadline = Date.now() + 1500
  for (;;) {
    try {
      const fd = openSync(file, 'wx')
      try { writeFileSync(fd, String(process.pid)) } finally { closeSync(fd) }
      return
    } catch (err) {
      if (!['EEXIST', 'EPERM', 'EACCES', 'EBUSY'].includes(err.code)) throw err
      try {
        if (Date.now() - statSync(file).mtimeMs > 1000) {
          const pid = Number(readFileSync(file, 'utf8'))
          if (Number.isInteger(pid) && pid > 0) {
            try { process.kill(pid, 0) } catch (probe) { if (probe.code === 'ESRCH') unlinkSync(file) }
          } else if (Date.now() - statSync(file).mtimeMs > 60_000) unlinkSync(file)
        }
      } catch (probe) {
        if (!['ENOENT', 'EPERM', 'EACCES', 'EBUSY'].includes(probe.code)) throw probe
      }
      if (Date.now() >= deadline) throw new Error('通知状态正由另一个进程写入')
      Atomics.wait(sleepCell, 0, 0, 8)
    }
  }
}

function countUp(state, reason, id, at) {
  state.count++
  state.unreadCount++
  if (validId(id)) {
    state.sessions[id] = (state.sessions[id] ?? 0) + 1
    state.taskbarSessions[id] = (state.taskbarSessions[id] ?? 0) + 1
  }
  state.at = at
  state.lastReason = bounded(reason, 32)
}

function clearSession(state, id, keep = 0) {
  const previous = state.sessions[id] ?? 0
  const remaining = Math.min(previous, keep)
  state.unreadCount -= previous - remaining
  const onTaskbar = state.taskbarSessions[id] ?? 0
  const keepOnTaskbar = Math.min(onTaskbar, remaining)
  state.count = Math.min(state.unreadCount, Math.max(0, state.count - (onTaskbar - keepOnTaskbar)))
  if (keepOnTaskbar) state.taskbarSessions[id] = keepOnTaskbar
  else delete state.taskbarSessions[id]
  if (remaining > 0) state.sessions[id] = remaining
  else delete state.sessions[id]
}

function finish(item, status, now, error = '') {
  item.status = status
  item.updatedAt = now
  item.error = bounded(error, 250)
  delete item.title
  delete item.text
  delete item.duration
  delete item.timestamp
  delete item.expires
}

function prune(items) {
  let history = 0
  return items.slice().reverse().filter(item => pending(item) || ++history <= HISTORY).reverse()
}

export function createBadgeStore({ logger, now = Date.now } = {}) {
  const file = badgePath()
  const waiters = new Set()
  const wake = () => { for (const done of [...waiters]) done() }

  // 返回 undefined 表示无改动；成功落盘后才返回新的结果、唤醒领取者。
  function change(fn) {
    mkdirSync(dirname(file), { recursive: true })
    const guard = file + '.lock'
    lock(guard)
    try {
      const state = readState(file)
      const result = fn(state)
      if (result === undefined) return undefined
      state.epoch++
      const tmp = file + '.' + process.pid + '.tmp'
      writeFileSync(tmp, JSON.stringify(state) + '\n', 'utf8')
      renameSync(tmp, file)
      return result
    } catch (error) {
      logger?.warn?.('notify: 无法更新通知状态 ' + error.message)
      throw error
    } finally { unlinkSync(guard) }
  }

  function claim(canNotify) {
    return change(s => {
      const time = now()
      let next
      let suppressed = false
      for (const item of s.completions) {
        if (item.status !== 'pending' && !(item.status === 'claimed' && item.expires <= time)) continue
        if (canNotify(item.sessionId)) { next = item; break }
        finish(item, 'suppressed', time, '投递前通知开关已关闭')
        suppressed = true
      }
      if (suppressed) s.completions = prune(s.completions)
      if (!next) return suppressed ? [] : undefined
      next.status = 'claimed'
      next.lease = randomUUID()
      next.expires = time + LEASE_MS
      const { sessionId, turnId, title, reason, text, lease } = next
      return [{ sessionId, turnId, title, reason, text, lease }]
    }) ?? []
  }

  function clear(id) {
    if (id !== undefined && !validId(id)) throw new TypeError('无效会话编号')
    let unchanged = 0
    const changed = change(s => {
      const relevant = s.completions.filter(i => id === undefined || i.sessionId === id)
      unchanged = s.unreadCount
      const unread = id === undefined ? s.unreadCount : s.sessions[id]
      if (!unread && !relevant.some(item => item.unread || pending(item))) return
      if (id === undefined) {
        s.count = 0
        s.taskbarSessions = {}
        s.unreadCount = 0
        s.sessions = {}
        s.lastReason = ''
      } else clearSession(s, id)
      for (const item of relevant) {
        item.unread = false
        if (pending(item)) finish(item, 'viewed', now())
      }
      s.completions = prune(s.completions)
      return s.unreadCount
    })
    return changed ?? unchanged
  }

  return {
    /**
     * 记一条轮次完成。
     * @param {object} event - { sessionId, turnId, title, reason, text, duration, timestamp }
     * @param {boolean} countUnread - 是否累加未读数（badge.enabled）。
     * @param {boolean} queuePopup - 是否写入待弹窗队列（badge.popup）；关掉只记账，不留待投递记录。
     */
    complete(event, countUnread = true, queuePopup = true) {
      const { sessionId, reason } = event
      const turnId = String(event.turnId ?? '')
      if (!validId(sessionId) || !turnId || turnId.length > 160) throw new Error('无效的会话或轮次编号')
      const accepted = change(s => {
        if (s.completions.some(i => i.sessionId === sessionId && i.turnId === turnId)) return
        // DSH 正式轮号单调增加。保留每会话水位，使旧事件在诊断历史轮转后仍可去重。
        const sequence = /^(\d+)$|^time-(\d+)$/.exec(turnId)
        if (sequence) {
          const key = sequence[1] ? 'turn' : 'time'
          const n = Number(sequence[1] ?? sequence[2])
          const last = s.lastTurns[sessionId] ?? {}
          if (Number.isSafeInteger(n)) {
            if (last[key] !== undefined && n <= last[key]) return
            s.lastTurns[sessionId] = { ...last, [key]: n }
          }
        }
        const at = now()
        if (countUnread) countUp(s, reason, sessionId, at)
        // 弹窗关掉：数字照涨，但不留 pending 记录，桌面壳轮询时拿不到东西可弹。
        if (!queuePopup) return true
        const item = { sessionId, turnId, at, reason: bounded(reason, 80), status: 'pending', unread: !!countUnread }
        if (s.completions.filter(pending).length >= MAX_PENDING) {
          finish(item, 'failed', at, '待发送队列已满')
          logger?.warn?.('notify: 待发送队列已满 ' + sessionId + '/' + turnId)
        } else {
          item.title = bounded(event.title, 200)
          item.text = bounded(event.text, 4000)
          item.duration = bounded(event.duration, 80)
          item.timestamp = bounded(event.timestamp, 80)
        }
        s.completions.push(item)
        s.completions = prune(s.completions)
        return true
      })
      if (accepted) wake()
      return accepted === true
    },

    async claim(waitMs = 15_000, signal, canNotify = () => true) {
      if (signal?.aborted) return []
      const first = claim(canNotify)
      if (first.length || waitMs <= 0 || waiters.size >= 32) return first
      await new Promise(resolve => {
        const done = () => {
          clearTimeout(timer)
          waiters.delete(done)
          signal?.removeEventListener('abort', done)
          resolve()
        }
        const timer = setTimeout(done, Math.min(waitMs, 20_000))
        waiters.add(done)
        signal?.addEventListener('abort', done, { once: true })
      })
      return signal?.aborted ? [] : claim(canNotify)
    },

    result({ sessionId, turnId, lease, status, error }, onCompletionResult) {
      if (!['viewed', 'submitted', 'failed'].includes(status) || typeof lease !== 'string' || !lease) return false
      let already = false
      let event
      const accepted = change(s => {
        const idx = s.completions.findIndex(i => i.sessionId === sessionId && i.turnId === turnId)
        const item = s.completions[idx]
        if (!item || item.lease !== lease) return
        if (item.status !== 'claimed') { already = item.status === status; return }
        if (status !== 'viewed') {
          const { title, reason, text, duration, timestamp } = item
          event = { sessionId, turnId, title, reason, text, duration, timestamp }
        }
        finish(item, status, now(), error)
        if (status === 'viewed') {
          const later = s.completions.slice(idx + 1).filter(i => i.sessionId === sessionId && i.unread).length
          clearSession(s, sessionId, later)
          for (const earlier of s.completions.slice(0, idx + 1)) {
            if (earlier.sessionId !== sessionId) continue
            earlier.unread = false
            if (pending(earlier)) finish(earlier, 'viewed', now())
          }
        }
        s.completions = prune(s.completions)
        return true
      })
      if (accepted && event) {
        try { onCompletionResult?.(event, status) } catch (error) { logger?.warn?.('notify: 附加通道失败 ' + error.message) }
      }
      return accepted === true || already
    },

    findByLease(lease) {
      return readState(file).completions.find(item => item.lease === lease)
    },
    takeActivation(body) {
      if (!body || typeof body.lease !== 'string' || !body.lease) return false
      return change(state => {
        const item = state.completions.find(row => row.sessionId === body.sessionId &&
          row.turnId === body.turnId && row.lease === body.lease)
        if (!item || item.activated || item.status === 'failed') return
        item.activated = true
        return true
      }) === true
    },
    recentCompletions() {
      return readState(file).completions.slice(-50).reverse().map(({ sessionId, turnId, at, reason, status, error }) =>
        ({ sessionId, turnId, at, reason, status, error: error || undefined }))
    },
    bump(reason, id) {
      return change(s => { countUp(s, reason, id, now()); return s.unreadCount })
    },
    clear,
    clearCount() {
      change(s => {
        const total = Object.values(s.sessions).reduce((sum, n) => sum + n, 0)
        if (!s.count && s.unreadCount === total) return
        s.count = 0
        s.taskbarSessions = {}
        s.unreadCount = total
        s.lastReason = ''
        return true
      })
      return 0
    },
    clearAll: () => clear(),
    snapshot() {
      const { unreadCount, at, lastReason, epoch, sessions } = readState(file)
      return { count: unreadCount, at, lastReason, epoch, sessions }
    },
    path: () => file,
  }
}
