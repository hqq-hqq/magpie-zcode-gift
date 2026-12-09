// 常驻 sidecar：本地 HTTP API + 定时驱动 runner + 页面快照投喂。
// 由 index.mjs 在插件加载时拉起（wb-plus 模式）；页面本身不能联网，
// 靠本服务把快照写进 page/data.js 供页面读取。
import { createServer } from "node:http"
import { writeFileSync, existsSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { loadConfig, saveConfig, clearRecords, dataDir, loadSnapshot, writeSnapshot } from "./lib/store.mjs"
import { tick } from "./runner.mjs"
import { appVersion } from "./lib/zcode.mjs"
import { pollLogin, publicAccounts, removeCredential, startLogin } from "./lib/login.mjs"
import { VERSION_SOURCES } from "./lib/version.mjs"

const here = dirname(fileURLToPath(import.meta.url))
const PORT = Number(process.env.ZCODE_GIFT_PORT) || 3455

let running = false
// 看门狗：tick 可能挂住（Chrome/CDP 不返回、上游不响应）。running 永久为真之后，
// 每次「立即领取」都会立刻带着旧结果返回、再也不会真正跑一轮，所以按时间自愈。
let runningSince = 0
const STALL_MS = 20 * 60_000
// 面板请求回执：面板点一次按钮就带一个 id，快照里出现同一个 id 才算被处理。
// tick 结束时会整块重写快照（config 来自它启动时读的配置），所以回执要记在内存里，
// tick 收尾后再补写一次，否则刚受理的 id 会被旧快照覆盖、按钮看起来永远没反应。
let lastRequestAck = null
let lastTickAt = 0
let lastResult = null
// 插件独立登录：进行中的设备授权流程 + 最近一次结果（投喂给面板渲染状态）
const loginFlows = new Map()
let loginLast = null
// 面板可见性信号：page-target / page-seen 每次刷新它。
// 已收工账号的余量刷新跟随它；未收工账号的领取探测不受影响。
let lastPageSeen = 0
const PANEL_TTL = 12 * 60_000
const panelActive = () => Date.now() - lastPageSeen < PANEL_TTL

const cadence = (cfg) => Math.max(1, Number(cfg.intervalMin) || 10) * 60_000

const pageDataFile = () => join(here, "page", "data.js")

// 把快照投喂给页面（沙箱页面唯一的数据入口）
const feedPage = async () => {
  const snap = (await import("./lib/store.mjs")).loadSnapshot()
  const body = `window.__ZG__ = ${JSON.stringify({ port: PORT, updated: Date.now(), snapshot: snap, login: { accounts: publicAccounts(), last: loginLast } })};\n`
  try { writeFileSync(pageDataFile(), body) } catch (e) { console.error("[zcode-gift] data.js:", e.message) }
}

const drive = async ({ force = false, panelActive: panelActiveOverride } = {}) => {
  if (running && runningSince && Date.now() - runningSince > STALL_MS) {
    console.error("[zcode-gift] tick 已运行", Math.round((Date.now() - runningSince) / 60_000), "分钟，看门狗重置 running")
    running = false
    runningSince = 0
  }
  if (running) return lastResult
  running = true
  runningSince = Date.now()
  try {
    lastResult = await tick({ force, panelActive: panelActiveOverride ?? panelActive() })
    lastTickAt = Date.now()
    await feedPage()
  } catch (e) {
    console.error("[zcode-gift] tick:", e?.message ?? e)
  } finally {
    running = false
    runningSince = 0
  }
  return lastResult
}

// 记录面板请求 id：内存（状态接口）+ 配置（跨进程重启）+ 现有快照（页面立即可见）
const markRequest = (id) => {
  lastRequestAck = id
  try {
    const cfg = loadConfig()
    if (cfg.lastRequest !== id) saveConfig({ ...cfg, lastRequest: id })
  } catch (e) {
    console.error("[zcode-gift] saveConfig(lastRequest):", e?.message ?? e)
  }
  try {
    const snap = loadSnapshot()
    if (snap?.config && snap.config.lastRequest !== id) {
      snap.config.lastRequest = id
      writeSnapshot(snap)
    }
  } catch (e) {
    console.error("[zcode-gift] writeSnapshot(lastRequest):", e?.message ?? e)
  }
}

const json = (res, code, value) => {
  const body = JSON.stringify(value)
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8" })
  res.end(body)
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`)
  // 只听本机回环；API 调用方需带标记头（页面不联网，不受影响）
  if (req.socket.remoteAddress && !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress)) {
    return json(res, 403, { error: "local only" })
  }
  try {
    if (url.pathname === "/api/status") {
      const { loadSnapshot } = await import("./lib/store.mjs")
      return json(res, 200, { ok: true, port: PORT, av: appVersion(), lastTickAt, running, pageSeenAt: lastPageSeen || null, pageActive: panelActive(), lastRequest: lastRequestAck, snapshot: loadSnapshot(), login: { accounts: publicAccounts(), last: loginLast } })
    }
    if (url.pathname === "/api/config" && req.method === "POST") {
      lastPageSeen = Date.now() // 面板上保存设置：人显然在看
      let body = ""
      for await (const chunk of req) body += chunk
      const patch = JSON.parse(body || "{}")
      const cfg = loadConfig()
      const next = { ...cfg }
      if (typeof patch.enabled === "boolean") next.enabled = patch.enabled
      if (Number.isFinite(Number(patch.intervalMin))) next.intervalMin = Math.min(180, Math.max(1, Number(patch.intervalMin)))
      if (patch.unitStyle === "zh" || patch.unitStyle === "si") next.unitStyle = patch.unitStyle
      if (VERSION_SOURCES.includes(patch.versionSource)) next.versionSource = patch.versionSource
      if (typeof patch.claimClientAccount === "boolean") next.claimClientAccount = patch.claimClientAccount
      if (patch.__clearRecords) { clearRecords() }
      if (typeof patch.id === "string") next.lastRequest = patch.id
      saveConfig(next)
      if (patch.__clearRecords) clearRecords()
      await drive() // 立即按新配置跑一轮：刷新快照（enabled/nextRun）并开始/停止领取
      return json(res, 200, { ok: true, config: next })
    }
    if (url.pathname === "/api/run" && req.method === "POST") {
      lastPageSeen = Date.now() // 面板上点「立即领取」：人显然在看，收工账号也全量探测
      // 先回执请求 id 再起 tick：一轮 tick 要跑验证码/多个账号，不能把按钮的反馈压在它上面。
      let body = ""
      for await (const chunk of req) body += chunk
      let patch = {}
      try { patch = JSON.parse(body || "{}") } catch { patch = {} }
      const reqId = typeof patch.id === "string" && patch.id ? patch.id : null
      if (reqId) markRequest(reqId)
      // tick 在后台跑：请求已经拿到受理回执，页面靠快照 config.lastRequest 确认跑过。
      // tick 收尾会整块重写快照，所以结束后再把回执补写一次并喂页面。
      drive({ force: true, panelActive: true })
        .catch(() => {})
        .finally(() => { if (reqId) markRequest(reqId); feedPage().catch(() => {}) })
      return json(res, 200, { ok: true, id: reqId, accepted: true, running })
    }
    if (url.pathname === "/api/records/clear" && req.method === "POST") {
      clearRecords()
      await feedPage()
      return json(res, 200, { ok: true })
    }
    if (url.pathname === "/api/login/start" && req.method === "POST") {
      let body = ""
      for await (const chunk of req) body += chunk
      let provider = "zai_cn"
      try { provider = JSON.parse(body || "{}").provider || "zai_cn" } catch {}
      try {
        const flow = await startLogin({ provider })
        loginFlows.set(flow.flowId, flow)
        loginLast = { flowId: flow.flowId, status: "pending", url: flow.url, expiresAt: flow.expiresAt, at: Date.now() }
        await feedPage()
        return json(res, 200, { ok: true, flowId: flow.flowId, url: flow.url, expiresAt: flow.expiresAt })
      } catch (e) {
        loginLast = { status: "failed", error: e?.message ?? String(e), at: Date.now() }
        await feedPage()
        return json(res, 200, { ok: false, error: e?.message ?? String(e) })
      }
    }
    if (url.pathname === "/api/login/poll" && req.method === "POST") {
      let body = ""
      for await (const chunk of req) body += chunk
      let flowId = ""
      try { flowId = String(JSON.parse(body || "{}").flowId || "") } catch {}
      const flow = loginFlows.get(flowId)
      if (!flow) {
        loginLast = { flowId, status: "failed", error: "登录流程不存在或已过期，请重新发起", at: Date.now() }
        await feedPage()
        return json(res, 200, { status: "failed", error: loginLast.error })
      }
      let out
      try {
        out = await pollLogin(flow)
      } catch (e) {
        out = { status: "failed", error: e?.message ?? String(e) }
      }
      if (out.status !== "pending") loginFlows.delete(flowId)
      loginLast = { flowId, url: flow.url, at: Date.now(), ...out }
      await feedPage()
      return json(res, 200, out)
    }
    if (url.pathname === "/api/login/accounts" && req.method === "GET") {
      return json(res, 200, { ok: true, accounts: publicAccounts() })
    }
    if (url.pathname === "/api/login/remove" && req.method === "POST") {
      let body = ""
      for await (const chunk of req) body += chunk
      let accountId = ""
      try { accountId = String(JSON.parse(body || "{}").accountId || "") } catch {}
      if (!accountId) return json(res, 400, { ok: false, error: "缺少 accountId" })
      removeCredential(accountId)
      await feedPage()
      return json(res, 200, { ok: true, accounts: publicAccounts() })
    }
    if (url.pathname === "/api/page-target" && req.method === "POST") {
      // 插件每次被 magpie 加载都会叫醒本服务：只标记「面板在看」。
      // 切到面板的立即补刷由面板的 wake 信号（/api/page-seen wake:true）负责，
      // 这里不补刷——心跳也会经此路由，避免每次心跳多出一轮 tick。
      lastPageSeen = Date.now()
      await feedPage()
      return json(res, 200, { ok: true })
    }
    if (url.pathname === "/api/page-seen" && req.method === "POST") {
      // 面板切回本页的唤醒信号（board.js 的 rAF 可见性检测发出）：
      // wake=true → 补一轮让余量立刻是新的（45 秒防抖，防反复切换打爆接口）；
      // wake=false → 保活心跳，仅维持「面板在看」。
      // 都只影响余量刷新——领取任务由 interval 按 intervalMin 独立轮询。
      let body = ""
      for await (const chunk of req) body += chunk
      const patch = JSON.parse(body || "{}")
      lastPageSeen = Date.now()
      if (typeof patch.id === "string" && patch.id) {
        lastRequestAck = patch.id
        const cfg = loadConfig()
        if (cfg.lastRequest !== patch.id) {
          saveConfig({ ...cfg, lastRequest: patch.id })
          // 快照同步：页面靠快照 config.lastRequest 确认请求已被处理并清理它，
          // 心跳不触发 drive，必须在这里把 id 补进快照
          const snap = loadSnapshot()
          if (snap?.config) {
            snap.config.lastRequest = patch.id
            writeSnapshot(snap)
          }
        }
      }
      await feedPage()
      if (patch.wake && (!lastTickAt || Date.now() - lastTickAt > 45_000)) await drive({ panelActive: true })
      return json(res, 200, { ok: true })
    }
    return json(res, 404, { error: "no route" })
  } catch (e) {
    return json(res, 500, { error: String(e?.message ?? e) })
  }
})

// 本文件只会被当作 sidecar 主入口运行（index.mjs spawn 它）：直接起服务。
server.listen(PORT, "127.0.0.1", async () => {
  console.log(`[zcode-gift] sidecar on http://127.0.0.1:${PORT}`)
  await drive()
  setInterval(() => {
    const cfg = loadConfig()
    // 领取任务按 intervalMin 独立轮询，与面板是否可见无关；
    // panelActive 只影响「已收工账号」的余量刷新（见 runner.tick）。
    if (Date.now() >= lastTickAt + cadence(cfg)) drive({ panelActive: panelActive() })
    else feedPage()
  }, 30_000)
})

export { server, drive, feedPage }
