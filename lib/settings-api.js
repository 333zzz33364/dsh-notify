// dsh-notify 设置页的 HTTP 接口（/api/dsh-notify/*）
// ---------------------------------------------------------------------------
// 浏览器半端（lib/client.js）只做表单，真正的读写都在这里。
//   GET  /config  → 当前生效的可编辑配置 + 是否被覆盖
//   POST /config  → 写覆盖层（$DSH_HOME/dsh-notify/ui-config.json），即时生效
//   POST /reset   → 清掉覆盖层，回到 cordis.patch.yml 里写的配置
//   POST /test    → 按当前配置真发一条测试通知（弹窗 + 语音）
//   GET  /status  → 通道清单、语音可用性、文件路径

import {
  EDITABLE, configPath, readOverlayFile, writeOverlayFile, clearOverlayFile, homeDir,
  clearSessionOverrides, writeSessionOverride,
} from './runtime-config.js'
import { readdirSync, readFileSync, statSync, unlinkSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'

/**
 * 已被归档的会话 id（宿主自己在 workspace.json 里记的）。
 * 归档 = 主人主动收起来的东西，设置页的列表不该再把它们翻出来。
 * @returns {Set<string>}
 */
function archivedSessionIds() {
  try {
    const file = join(homeDir(), 'storages', 'workspace.json')
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    const list = parsed?.global?.archivedSessionIds
    return new Set(Array.isArray(list) ? list.filter(item => typeof item === 'string') : [])
  } catch {
    return new Set()
  }
}

/**
 * 最近用过的会话（给「按对话管理通知」列表用）。
 * 数据源是宿主自己的会话投影缓存：文件名的 id + 里面的标题 + 文件 mtime。
 * 已归档的不列；读不到就返回空表——设置页照常能用，只是列表空着。
 * @param {number} limit - 最多几条。
 * @returns {Array<{ id: string, title: string, cwd: string, at: number }>}
 */
function listRecentSessions(limit = 30) {
  const dir = join(homeDir(), 'storages', 'session_projcache', 'sessions')
  let names
  try {
    names = readdirSync(dir)
  } catch {
    return []
  }
  const archived = archivedSessionIds()
  const rows = []
  for (const name of names) {
    if (!name.startsWith('session-') || !name.endsWith('.json')) continue
    const id = name.slice(0, -'.json'.length)
    if (archived.has(id)) continue
    const file = join(dir, name)
    let at = 0
    try {
      at = statSync(file).mtimeMs
    } catch {
      continue
    }
    let title = ''
    let cwd = ''
    let touched = true
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'))
      const val = parsed?.record?.rows?.title?.val
      if (typeof val === 'string') title = val
      const where = parsed?.record?.identity?.cwd
      if (typeof where === 'string') cwd = where
      // titleInput.count = 用户在会话里说过几次话。0 且没标题的就是空壳
      // （点进去没说一句就走了），侧栏里画不出条目，这里也不该列。
      const count = parsed?.record?.rows?.titleInput?.val?.count
      if (typeof count === 'number') touched = count > 0
    } catch {}
    if (!touched && title.trim() === '') continue
    rows.push({ id, title: title.trim() || '（无标题）', cwd, at })
  }
  rows.sort((a, b) => b.at - a.at)
  return rows.slice(0, Math.max(1, Math.min(200, limit)))
}

/** 回一个 JSON。 */
function sendJson(res, status, value) {
  const body = JSON.stringify(value)
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(body)
}

/** 读请求体（上限 256KB，够用且防呆）。 */
async function readBody(req) {
  if (req.method === 'GET' || req.method === 'HEAD') return {}
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 262_144) throw new Error('请求体过大')
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (text === '') return {}
  return JSON.parse(text)
}

/** 从活配置里摘出可编辑的那几个字段（给表单回填）。 */
function pickEditable(cfg) {
  const out = {}
  for (const path of Object.keys(EDITABLE)) {
    if (path.includes('.')) {
      const [group, key] = path.split('.')
      out[group] ??= {}
      out[group][key] = cfg[group]?.[key]
    } else {
      out[path] = cfg[path]
    }
  }
  return out
}

/**
 * 探一下本机 HTTP 通道还活着没（toast 网关这类常驻进程最容易「悄悄没了」）。
 * 只探 loopback 地址，外网/远端通道一律 skip —— 不能为了让设置页好看去打扰别人。
 */
async function probeGateways(channels) {
  const results = []
  for (const channel of Array.isArray(channels) ? channels : []) {
    const url = typeof channel?.url === 'string' ? channel.url : ''
    const id = typeof channel?.id === 'string' ? channel.id : ''
    if (url === '') continue
    let parsed
    try {
      parsed = new URL(url)
    } catch {
      results.push({ id, url, probe: 'bad-url' })
      continue
    }
    const loopback = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '::1'
    if (!loopback) {
      results.push({ id, url, probe: 'remote' })
      continue
    }
    try {
      const response = await fetch(`${parsed.origin}/health`, { signal: AbortSignal.timeout(1500) })
      results.push({ id, url, probe: response.ok ? 'online' : `http-${response.status}` })
    } catch (error) {
      results.push({ id, url, probe: 'offline', hint: String(error?.message ?? error) })
    }
  }
  return results
}

/**
 * 找出本机 toast 网关的 origin（只认 loopback）。
 * 样式要改的是网关那边的开始菜单快捷方式，插件只负责把值递过去。
 * @param {unknown} channels - cfg.http.channels
 * @returns {string} origin，比如 http://127.0.0.1:9775；没有就空串。
 */
function loopbackOrigin(channels) {
  for (const channel of Array.isArray(channels) ? channels : []) {
    try {
      const parsed = new URL(String(channel?.url ?? ''))
      if (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '::1') {
        return parsed.origin
      }
    } catch {}
  }
  return ''
}

/** 问网关当前生效的样式（名字 / 图标 / AUMID）；问不到返回 null。 */
async function readGatewayStyle(channels) {
  const origin = loopbackOrigin(channels)
  if (origin === '') return null
  try {
    const response = await fetch(`${origin}/style`, { signal: AbortSignal.timeout(1500) })
    if (!response.ok) return null
    const body = await response.json()
    return body && typeof body === 'object' ? body : null
  } catch {
    return null
  }
}

/**
 * 挂上设置页接口。
 * @param {import('@deepseek-ai/cordis').Context} ctx - cordis 上下文。
 * @param {{
 *   cfg: Record<string, any>,
 *   sendTest: (text: string) => number,
 *   getSapi: () => { send: (fields: Record<string, unknown>) => Promise<void> },
 *   allChannels: Map<string, { id: string }>,
 *   logger?: { info?: (m: string) => void, warn?: (m: string) => void },
 * }} deps
 */
export function installSettingsRoutes(ctx, {
  cfg, sendTest, getSapi, allChannels, logger, badge, onCompletionResult,
  sessionEnabled, isBusy, refreshSessions, invalidateSessions,
  desktopHost, activateWindow, saveOverlay = writeOverlayFile, resetOverlay = clearOverlayFile,
}) {
  const info = message => {
    if (typeof logger?.info === 'function') logger.info(message)
  }
  const warn = message => {
    if (typeof logger?.warn === 'function') logger.warn(message)
  }

  // webServer 是可选服务：headless 部署没有它，插件不能因此加载失败。
  // ctx.inject 会在服务就绪时回调，服务消失时自动清理（同 dsh-client-modules 的用法）。
  if (typeof ctx.inject !== 'function') {
    info('notify: 上下文不支持 ctx.inject，设置页接口未挂载')
    return
  }

  const desktopChannel = cfg.http?.channels?.find(channel => channel.id === 'desktop-toast')
  const gateway = desktopHost && process.platform === 'win32' && desktopChannel
    ? loopbackOrigin([desktopChannel]) : ''
  const clickDir = join(homeDir(), 'dsh-notify', 'toast-clicks')
  const validLease = value => typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)

  function clickedItems() {
    let files
    try { files = readdirSync(clickDir) } catch (error) {
      if (error.code === 'ENOENT') return []
      throw error
    }
    const clicks = []
    for (const lease of files.filter(validLease)) {
      const event = badge.findByLease(lease)
      if (event && event.status !== 'failed') {
        clicks.push({ sessionId: event.sessionId, turnId: event.turnId, lease })
      } else {
        try { unlinkSync(join(clickDir, lease)) } catch (error) { if (error.code !== 'ENOENT') throw error }
      }
    }
    return clicks
  }

  async function handle(req, res) {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const path = url.pathname.replace(/^\/api\/dsh-notify/, '') || '/'

    if (req.method === 'GET' && path === '/config') {
      return sendJson(res, 200, {
        ok: true,
        config: pickEditable(cfg),
        overlay: readOverlayFile(),
        file: configPath(),
        gatewayStyle: await readGatewayStyle(cfg.http?.channels),
      })
    }

    if (req.method === 'POST' && path === '/config') {
      const body = await readBody(req)
      const overlay = saveOverlay(body)
      return sendJson(res, 200, { ok: true, config: pickEditable(cfg), overlay, file: configPath() })
    }

    if (req.method === 'POST' && path === '/reset') {
      const overlay = resetOverlay()
      return sendJson(res, 200, { ok: true, config: pickEditable(cfg), overlay, file: configPath() })
    }

    if (req.method === 'POST' && path === '/test') {
      const body = await readBody(req)
      const text = typeof body.text === 'string' && body.text.trim() !== ''
        ? body.text.trim().slice(0, 200)
        : '测试通知：看到这条就说明通知链路是通的'
      const gateways = await probeGateways(cfg.http?.channels)
      const lanes = sendTest(text)
      if (lanes === 0) {
        return sendJson(res, 200, { ok: false, error: '当前没有可用通道：通道列表为空且语音关着', gateways })
      }
      const dead = gateways.filter(item => item.probe === 'offline')
      return sendJson(res, 200, {
        ok: true,
        lanes,
        text,
        gateways,
        warning: dead.length > 0
          ? `本机网关 ${dead.map(item => item.id).join('、')} 没在监听，这条发出去会失败`
          : undefined,
      })
    }

    if (req.method === 'POST' && path.startsWith('/completions/')) {
      // 只有本应用的 JSON 客户端领取通知；网站通过表单发来的请求不能消耗桌面的投递机会。
      if (desktopHost === false) return sendJson(res, 404, { ok: false, error: '当前为非桌面宿主' })
      if (req.headers?.['sec-fetch-site'] === 'cross-site' ||
          String(req.headers?.['content-type'] ?? '').split(';')[0].trim().toLowerCase() !== 'application/json') {
        return sendJson(res, 403, { ok: false, error: '请使用应用内通知客户端' })
      }
    }

    if (req.method === 'POST' && path === '/completions/show') {
      const body = await readBody(req)
      const item = validLease(body?.lease) && badge.findByLease(body.lease)
      if (!gateway || !item || item.status !== 'claimed' || item.expires <= Date.now() ||
          item.sessionId !== body.sessionId || item.turnId !== body.turnId ||
          cfg.enabled === false || cfg.badge?.popup === false || sessionEnabled?.({ id: item.sessionId }) === false) {
        return sendJson(res, 409, { ok: false, error: '当前通知已失效' })
      }
      const tag = createHash('sha256').update(JSON.stringify([item.sessionId, item.turnId])).digest('hex').slice(0, 16)
      const reply = await fetch(gateway + '/completion', {
        method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tag, lease: item.lease, title: item.title || 'DeepSeek Harness',
          message: [item.reason || '本轮结束', item.text].filter(Boolean).join('\n') }),
        signal: AbortSignal.timeout(15000),
      })
      const receipt = await reply.json()
      if (!reply.ok || receipt?.submitted !== true) {
        throw new Error(receipt?.error || '本机弹窗服务未确认提交，HTTP ' + reply.status)
      }
      return sendJson(res, 200, { ok: true, status: 'submitted' })
    }

    if (req.method === 'POST' && path === '/completions/clicks') {
      return sendJson(res, 200, { clicks: gateway ? clickedItems() : [] })
    }
    if (req.method === 'POST' && path === '/completions/click-read') {
      const body = await readBody(req)
      if (!gateway || !validLease(body?.lease)) return sendJson(res, 400, { ok: false })
      try { unlinkSync(join(clickDir, body.lease)) } catch (error) { if (error.code !== 'ENOENT') throw error }
      return sendJson(res, 200, { ok: true })
    }

    if (req.method === 'POST' && path === '/completions/claim') {
      const body = await readBody(req)
      const waitMs = Number.isFinite(body?.waitMs) ? Math.max(0, Math.min(20_000, body.waitMs)) : 15_000
      const disconnect = new AbortController()
      const stop = () => disconnect.abort()
      res.once('close', stop)
      if (res.destroyed) stop()
      try {
        const canNotify = id => cfg.enabled !== false && cfg.badge?.popup !== false && (sessionEnabled?.({ id }) ?? true)
        const items = await badge.claim(waitMs, disconnect.signal, canNotify)
        if (!res.destroyed) return sendJson(res, 200, { ok: true, items, windowsToast: !!gateway })
        return
      } finally { res.off('close', stop) }
    }

    if (req.method === 'POST' && path === '/completions/activate') {
      const body = await readBody(req)
      if (!activateWindow || !badge.takeActivation(body)) {
        return sendJson(res, 409, { ok: false, error: '该通知无法激活窗口' })
      }
      await activateWindow()
      return sendJson(res, 200, { ok: true })
    }

    if (req.method === 'POST' && path === '/completions/result') {
      const body = await readBody(req)
      if (!body || !['viewed', 'submitted', 'failed'].includes(body.status)) {
        return sendJson(res, 400, { ok: false, error: '无效回执' })
      }
      if (!badge.result(body, onCompletionResult)) {
        return sendJson(res, 409, { ok: false, error: '通知已被其他客户端处理或领取' })
      }
      return sendJson(res, 200, { ok: true })
    }

    // 桌面壳和侧栏共用这份快照。
    if (req.method === 'GET' && path === '/badge') {
      const state = typeof badge?.snapshot === 'function'
        ? badge.snapshot()
        : { count: 0, at: 0, lastReason: '', epoch: 0, sessions: {} }
      return sendJson(res, 200, {
        ok: true,
        count: state.count,
        // sessions：每个会话各自的未读数，侧栏会话行上的数字读这里
        sessions: state.sessions ?? {},
        at: state.at,
        lastReason: state.lastReason ?? '',
        epoch: state.epoch ?? 0,
        enabled: cfg.badge?.enabled !== false,
        banner: cfg.badge?.banner !== false,
        // popup：任务完成时弹不弹系统通知（关掉仍记账、仍画数字）
        popup: cfg.badge?.popup !== false,
        // digits：要不要在界面上真画出这个数（关掉就只记账，不占位置）
        digits: cfg.badge?.digits !== false,
        max: cfg.badge?.max ?? 99,
        file: typeof badge?.path === 'function' ? badge.path() : null,
      })
    }

    if (req.method === 'POST' && path === '/badge/clear') {
      // 三种清法，各清各的：
      //   { all: true }      → 全清（点侧栏那个总数）
      //   { sessionId: 'x' } → 只清那个会话（点会话行上的数字）
      //   {}                 → 窗口聚焦，清任务栏角标并保留各会话未读
      const body = await readBody(req)
      const sessionId = typeof body?.sessionId === 'string' && body.sessionId !== '' ? body.sessionId : undefined
      let count = 0
      if (typeof badge?.clear === 'function') {
        if (body?.all === true) count = typeof badge.clearAll === 'function' ? badge.clearAll() : badge.clear()
        else if (sessionId !== undefined) {
          try { count = badge.clear(sessionId) } catch (error) {
            if (!(error instanceof TypeError)) throw error
            return sendJson(res, 400, { ok: false, error: error.message })
          }
        }
        else if (sessionId === undefined && Object.keys(body ?? {}).length === 0) count = badge.clearCount()
        else return sendJson(res, 400, { ok: false, error: '无效清除请求' })
      }
      return sendJson(res, 200, {
        ok: true,
        count,
        sessionId: sessionId ?? null,
        epoch: typeof badge?.snapshot === 'function' ? badge.snapshot().epoch : 0,
      })
    }

    if (req.method === 'GET' && path === '/status') {
      return sendJson(res, 200, {
        ok: true,
        channels: [...allChannels.keys()],
        recentCompletions: badge.recentCompletions(),
        sapi: { enabled: cfg.sapi.enabled === true, template: cfg.sapi.template },
        gateways: await probeGateways(cfg.http?.channels),
        overlayFile: configPath(),
        overlay: readOverlayFile(),
        gatewayStyle: await readGatewayStyle(cfg.http?.channels),
        hasWebLayer: true,
      })
    }

    // --- 通知样式：应用名 / 图标，交给本机 toast 网关去改开始菜单快捷方式 ---
    if (req.method === 'POST' && path === '/style') {
      const body = await readBody(req)
      const origin = loopbackOrigin(cfg.http?.channels)
      if (origin === '') {
        return sendJson(res, 200, {
          ok: false,
          error: '没找到本机 toast 网关通道：样式只能手改 工具\\通知\\style.json 再重启网关',
        })
      }
      let gateway
      try {
        const response = await fetch(`${origin}/style`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            appName: typeof body.appName === 'string' ? body.appName : undefined,
            iconPath: typeof body.iconPath === 'string' ? body.iconPath : undefined,
            iconBase64: typeof body.iconBase64 === 'string' ? body.iconBase64 : undefined,
            iconName: typeof body.iconName === 'string' ? body.iconName : undefined,
          }),
          signal: AbortSignal.timeout(20_000),
        })
        gateway = await response.json().catch(() => null)
      } catch (error) {
        return sendJson(res, 200, {
          ok: false,
          error: '网关没响应：' + String(error?.message ?? error),
        })
      }
      if (gateway && gateway.ok === true) {
        // 记进覆盖层：设置页下次打开还能看到上次用的名字和图标
        const next = readOverlayFile()
        next.style = {
          ...(next.style && typeof next.style === 'object' ? next.style : {}),
          appName: gateway.appName,
          icon: gateway.icon,
        }
        writeOverlayFile(next)
      }
      return sendJson(res, 200, {
        ok: gateway?.ok === true,
        error: gateway?.ok === true ? undefined : (gateway?.note || gateway?.error || '网关没接受这次修改'),
        gateway,
        config: pickEditable(cfg),
        file: configPath(),
      })
    }

    // --- 通知开关：总开关 / 新对话默认 / 按对话管理 ---
    const sessionsPayload = () => {
      const table = typeof refreshSessions === 'function' ? refreshSessions() : {}
      return {
        ok: true,
        enabled: cfg.enabled !== false,
        sessionDefault: cfg.sessionDefault !== false,
        sessions: listRecentSessions(30).map(item => ({
          ...item,
          enabled: typeof sessionEnabled === 'function' ? sessionEnabled({ id: item.id }) : true,
          busy: typeof isBusy === 'function' ? isBusy(item.id) : false,
          overridden: Object.prototype.hasOwnProperty.call(table, item.id),
        })),
        file: configPath(),
      }
    }

    if (req.method === 'GET' && path === '/sessions') {
      return sendJson(res, 200, sessionsPayload())
    }

    if (req.method === 'POST' && path === '/sessions') {
      const body = await readBody(req)
      if (body.clear === true) {
        clearSessionOverrides()
      } else if (typeof body.id === 'string' && body.id !== '') {
        const value = body.enabled === true ? true : body.enabled === false ? false : null
        writeSessionOverride(body.id, value)
      }
      if (typeof invalidateSessions === 'function') invalidateSessions()
      return sendJson(res, 200, sessionsPayload())
    }

    return sendJson(res, 404, { ok: false, error: `unknown ${req.method} ${path}` })
  }

  try {
    ctx.inject(['webServer'], (webCtx) => {
      const webServer = webCtx.webServer
      if (webServer === undefined || typeof webServer.register !== 'function') return
      webCtx.effect(() => webServer.register({
        kind: 'prefix',
        path: '/api/dsh-notify',
        handler: async (req, res) => {
          try {
            await handle(req, res)
          } catch (error) {
            warn(`notify: 设置接口出错 ${error?.message ?? error}`)
            try {
              sendJson(res, 500, { ok: false, error: String(error?.message ?? error) })
            } catch {}
          }
        },
      }), 'notify: /api/dsh-notify 路由')
      info('notify: 设置页接口已挂载 /api/dsh-notify')
    })
  } catch (error) {
    warn(`notify: 设置页接口没挂上：${error?.message ?? error}`)
  }
}
