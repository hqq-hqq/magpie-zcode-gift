// ZCode 礼包面板：渲染 sidecar 快照；按钮经 magpie options 中继给后台服务。
const $ = (id) => document.getElementById(id)
const fmt = (n, style = "zh") => {
  const v = Number(n)
  if (!Number.isFinite(v)) return "–"
  if (style === "zh") {
    if (Math.abs(v) >= 1e8) return +(v / 1e8).toFixed(2) + "亿"
    if (Math.abs(v) >= 1e4) return +(v / 1e4).toFixed(1) + "万"
    return String(Math.round(v))
  }
  if (Math.abs(v) >= 1e9) return (v / 1e9).toFixed(2) + "B"
  if (Math.abs(v) >= 1e6) return +(v / 1e6).toFixed(1) + "M"
  if (Math.abs(v) >= 1e3) return Math.round(v / 1e3) + "k"
  return String(Math.round(v))
}
const when = (iso) => {
  if (!iso) return "–"
  const d = new Date(iso)
  if (isNaN(d)) return "–"
  const p = (n) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

const STATUS_TEXT = {
  claimed: "领取成功", done: "已领过", captcha: "需人机验证",
  failed: "失败", skipped: "跳过",
}

let lastSnapshot = null
let recordPeriod = "today"
let recordPage = 1
let recordOnlySuccess = true

let myRequestId = null
let pokeId = null          // 「切回本页」唤醒请求的在途 id
let clearedRequest = null  // 已清理过的无人认领旧请求

// —— 面板可见性 ——
// 沙箱页面不能联网，上行只有 magpie.options.set（触发插件重载，插件加载时
// 通知后台）。magpie 限制页面每秒最多设一次 options，设多了页面会被杀
//（「此页面已停止工作 / a page sets its options once a second at most」）；
// 登录轮询每轮要发两次（提交请求 + 处理完置空），所以统一走 1 秒节流的
// FIFO 队列，保证顺序且不超过速率上限。
let lastSetAt = 0
const setQueue = []
let setPumping = false
const pumpSet = () => {
  if (setPumping) return
  const now = Date.now()
  if (now - lastSetAt < 1000) return setTimeout(pumpSet, 1020 - (now - lastSetAt))
  const p = setQueue.shift()
  if (!p) return
  setPumping = true
  lastSetAt = Date.now()
  try { magpie.options.set(p) } catch {} finally { setPumping = false
    setTimeout(pumpSet, 20)
  }
}
const setOpts = (patch) => { setQueue.push(patch); pumpSet() }
// 用 rAF 判断自己是否真的被渲染：切走 / magpie 最小化时 rAF 停走。
// 切回本页时发一次唤醒（后台补一轮，45 秒防抖）；切走后不发任何东西，
// 也不再读数据——余量刷新随之暂停；领取任务由后台按 intervalMin 独立轮询。
let rafAt = Date.now()
const rafLoop = () => { rafAt = Date.now(); requestAnimationFrame(rafLoop) }
requestAnimationFrame(rafLoop)

let lastVisible = null
let hbAt = 0 // 保活心跳时间

setInterval(() => {
  const isVis = document.visibilityState === "visible" && Date.now() - rafAt < 5_000
  const was = lastVisible
  lastVisible = isVis
  if (!isVis || pokeId || myRequestId) return
  // 切回本页：唤醒后台立即补刷一轮；保持在看：每 5 分钟一次保活心跳，
  // 维持「面板在看」信号（已收工账号的余量刷新跟随它，见 runner.tick）。
  const wake = was !== true
  if (!wake && Date.now() - hbAt < 5 * 60_000) return
  pokeId = "p" + Date.now()
  hbAt = Date.now()
  try { setOpts({ request: { action: "page-seen", id: pokeId, wake } }) } catch { pokeId = null }
}, 3_000)

// 版本号一行：插件自身版本 + 这次请求带的 ZCode 版本（及来源）
function versionLine(v) {
  if (!v) return ""
  const bits = []
  if (v.plugin) bits.push(`插件 ${v.plugin}`)
  if (v.app) {
    if (v.source === "local") bits.push(`ZCode ${v.app}（本地目录）`)
    else if (v.remote) bits.push(`ZCode ${v.app}（远端 ${v.remote}${v.via ? " · " + v.via : ""}）`)
    else bits.push(`ZCode ${v.app}（远端获取失败${v.error ? "：" + v.error : ""}）`)
  }
  return bits.join(" · ")
}

function render(snap) {
  if (!snap) { $("updated").textContent = "后台服务尚未产生数据"; $("version").textContent = ""; return }
  lastSnapshot = snap
  const { config = {}, stats = {}, accounts = [], records = [] } = snap
  const style = config.unitStyle || "zh"

  $("updated").textContent = "更新于 " + when(new Date(snap.updated).toISOString()) +
    " · 后台任务 " + (config.enabled ? "已启用" : "已禁用")
  $("version").textContent = versionLine(snap.version)
  const toggle = $("toggle")
  toggle.textContent = config.enabled ? "禁用任务" : "启用任务"
  toggle.classList.toggle("on", !!config.enabled)

  $("s-accounts").textContent = stats.accounts ?? 0
  $("s-claimed").textContent = stats.claimedCount ?? 0
  $("s-tokens").textContent = fmt(stats.claimedTokens, style)
  $("s-success").textContent = stats.success ?? 0
  $("s-failed").textContent = stats.failed ?? 0
  $("s-next").textContent = stats.enabled ? when(stats.nextRun) : "已禁用"

  if ($("interval").value === "") $("interval").value = config.intervalMin ?? 10
  if (!$("unitStyle").dataset.touched) $("unitStyle").value = style
  if (!$("versionSource").dataset.touched) $("versionSource").value = config.versionSource || "github"

  renderRecords(records, accounts, style)
  try { renderLogin() } catch (e) { console.error(e) }

  const acc = $("accounts")
  if (!accounts.length) acc.textContent = "暂无数据（先在供应商里登录账号）"
  else {
    acc.innerHTML = ""
    for (const a of accounts) {
      const row = document.createElement("div")
      row.className = "account"
      const head = document.createElement("div")
      head.className = "account-head"
      head.innerHTML = `<b>${a.name}</b> <span class="muted">${a.site ?? ""}${a.expired ? " · 登录过期" : ""}${a.stale ? " · 余量暂停更新" : ""}${a.error ? " · " + a.error : ""}</span>`
      row.appendChild(head)
      if (a.plans?.length) {
        const STATUS_ZH = { active: "生效中", expired: "已过期", pending: "待生效", inactive: "未激活" }
        const tbl = document.createElement("table")
        tbl.className = "plans"
        tbl.innerHTML = "<thead><tr><th>礼包</th><th>总量</th><th>已用</th><th>开始</th><th>过期</th><th>状态</th></tr></thead>"
        const tb = document.createElement("tbody")
        for (const p of a.plans) {
          const tr = document.createElement("tr")
          if (p.effective && p.effective > Date.now()) tr.className = "pending"
          const cells = [
            p.name,
            fmt(p.units, style),
            p.used == null ? "–" : fmt(p.used, style),
            p.starts ? when(new Date(p.starts).toISOString()) : "–",
            p.ends ? when(new Date(p.ends).toISOString()) : "–",
            STATUS_ZH[p.status] ?? p.status,
          ]
          for (const c of cells) { const td = document.createElement("td"); td.textContent = c; tr.appendChild(td) }
          tb.appendChild(tr)
        }
        tbl.appendChild(tb)
        row.appendChild(tbl)
      } else {
        const line = document.createElement("div")
        line.className = "muted"
        line.textContent = "无套餐"
        row.appendChild(line)
      }
      // 各模型桶的 token 用量：小卡片（一行 3 个），进度条 + 数字
      if (a.buckets?.length) {
        const usage = document.createElement("div")
        usage.className = "usage"
        for (const b of a.buckets) {
          const total = Number(b.total) || 0
          const used = Number(b.used) || 0
          const pct = total > 0 ? Math.min(100, (used / total) * 100) : 0
          const tone = pct >= 80 ? "danger" : pct >= 50 ? "warn" : ""
          const card = document.createElement("div")
          card.className = "usage-card"
          const head = document.createElement("div")
          head.className = "usage-model"
          head.textContent = b.show || b.plan
          const bar = document.createElement("div")
          bar.className = "usage-bar"
          const fill = document.createElement("div")
          fill.className = "usage-fill " + tone
          fill.style.width = pct.toFixed(1) + "%"
          bar.appendChild(fill)
          const nums = document.createElement("div")
          nums.className = "muted"
          nums.textContent = `已用 ${fmt(used, style)} · 余 ${fmt(b.remaining, style)} / ${fmt(total, style)}`
          const exp = document.createElement("div")
          exp.className = "muted"
          exp.textContent = b.expires ? "有效期至 " + when(new Date(b.expires).toISOString()) : ""
          card.appendChild(head)
          card.appendChild(bar)
          card.appendChild(nums)
          card.appendChild(exp)
          usage.appendChild(card)
        }
        row.appendChild(usage)
      }
      acc.appendChild(row)
    }
  }

  // 请求确认与清理：自己发起的（按钮/唤醒）被后台处理后置空 request；
  // 页面重载后无人认领的旧请求只清理一次——不清的话它会在每次插件加载时
  // 重放（「清空记录」就曾被旧请求反复执行过，把记录清了个干净）。
  const lr = config.lastRequest
  if (lr && (lr === myRequestId || lr === pokeId)) {
    const mine = lr === myRequestId
    myRequestId = null
    pokeId = null
    clearedRequest = lr
    try { setOpts({ request: null }) } catch {}
    if (mine) {
      $("msg").textContent = "已执行"
      setTimeout(() => { $("msg").textContent = "" }, 2500)
    }
  } else if (lr && !myRequestId && !pokeId && lr !== clearedRequest) {
    clearedRequest = lr
    try { setOpts({ request: null }) } catch {}
  }
}

function recordStatusText(r) {
  if (r.status === "failed" && /^captcha (failed|error)|^captcha timed out/i.test(String(r.reason ?? ""))) return "需人机验证"
  return STATUS_TEXT[r.status] ?? r.status
}

function recordUnits(r, accounts) {
  if (r.units != null) return r.units
  const account = accounts.find((a) => a.name === r.account)
  const plan = account?.plans?.find((p) => p.plan === r.plan)
  return plan?.units ?? null
}

function appendPageButton(pager, label, page, disabled, current) {
  const b = document.createElement("button")
  b.type = "button"
  b.textContent = label
  b.dataset.recordPage = String(page)
  if (current) b.setAttribute("aria-current", "page")
  if (disabled) b.disabled = true
  pager.appendChild(b)
}

// 领取记录：时间范围、成功统计、只看成功、分页；数据都来自 sidecar 快照。
function renderRecords(records, accounts, style) {
  const V = window.RecordsView
  const rec = $("records")
  const pager = $("records-pager")
  if (!V || !rec || !pager) return

  const customStart = $("records-start")?.value || ""
  const customEnd = $("records-end")?.value || ""
  const periodRows = V.filterRecords(records, {
    period: recordPeriod,
    onlySuccess: false,
    customStart,
    customEnd,
  })
  const summary = V.summarize(periodRows, accounts)
  const rows = recordOnlySuccess ? periodRows.filter((r) => r.status === "claimed") : periodRows
  const paged = V.paginate(rows, recordPage, V.PAGE_SIZE)
  recordPage = paged.page

  document.querySelectorAll("#record-periods [data-record-period]").forEach((b) => {
    b.setAttribute("aria-selected", String(b.dataset.recordPeriod === recordPeriod))
  })
  const custom = $("records-custom")
  if (custom) custom.hidden = recordPeriod !== "custom"

  const sum = $("records-summary")
  if (sum) {
    sum.replaceChildren()
    const total = document.createElement("span")
    total.className = "total"
    total.textContent = "共成功 " + summary.total + " 次"
    sum.appendChild(total)
    for (const a of summary.accounts) {
      const chip = document.createElement("span")
      chip.className = "chip"
      chip.textContent = a.name + " " + a.count + " 次"
      sum.appendChild(chip)
    }
  }

  if (!rows.length) {
    rec.textContent = records.length ? "当前筛选没有记录" : "暂无记录"
  } else {
    rec.innerHTML = ""
    const table = document.createElement("table")
    table.className = "records-table"
    table.innerHTML = "<thead><tr><th>时间</th><th>账号</th><th>礼包</th><th>数量</th><th>状态</th><th>说明</th></tr></thead>"
    const body = document.createElement("tbody")
    for (const r of paged.rows) {
      const tr = document.createElement("tr")
      tr.className = r.status
      const units = recordUnits(r, accounts)
      const cells = [
        when(r.time),
        r.account ?? "",
        r.plan ?? "",
        units != null ? fmt(units, style) : "–",
        recordStatusText(r),
        V.reasonText(r.reason),
      ]
      for (const c of cells) { const td = document.createElement("td"); td.textContent = c; tr.appendChild(td) }
      body.appendChild(tr)
    }
    table.appendChild(body)
    rec.appendChild(table)
  }

  pager.replaceChildren()
  if (paged.pages <= 1) {
    pager.hidden = true
    return
  }
  pager.hidden = false
  appendPageButton(pager, "上一页", paged.page - 1, paged.page <= 1, false)
  const pages = paged.pages
  const from = Math.max(1, paged.page - 2)
  const to = Math.min(pages, paged.page + 2)
  if (from > 1) {
    appendPageButton(pager, "1", 1, false, paged.page === 1)
    if (from > 2) {
      const span = document.createElement("span")
      span.textContent = "…"
      pager.appendChild(span)
    }
  }
  for (let i = from; i <= to; i++) appendPageButton(pager, String(i), i, false, i === paged.page)
  if (to < pages) {
    if (to < pages - 1) {
      const span = document.createElement("span")
      span.textContent = "…"
      pager.appendChild(span)
    }
    appendPageButton(pager, String(pages), pages, false, paged.page === pages)
  }
  appendPageButton(pager, "下一页", paged.page + 1, paged.page >= pages, false)
  const info = document.createElement("span")
  info.className = "info"
  info.textContent = "第 " + paged.page + " / " + pages + " 页 · 共 " + paged.total + " 条"
  pager.appendChild(info)
}

function readData() {
  if (lastVisible === false) return // 切走：暂停面板数据读取与渲染（领取任务在后台照常）
  const s = document.createElement("script")
  s.src = "data.js?t=" + Date.now()
  s.onload = () => { try { render(window.__ZG__?.snapshot) } catch (e) { console.error(e) } }
  document.head.appendChild(s)
}

// 登录区：数据来自 window.__ZG__.login（sidecar 的 /api/status 透传）
function renderLogin() {
  const info = window.__ZG__?.login ?? {}
  const last = info.last || null
  const msg = $("login-msg")
  const urlBox = $("login-url")
  const list = $("login-accounts")
  if (last) {
    if (last.status === "pending") msg.textContent = "等待授权…请在浏览器里完成登录"
    else if (last.status === "ready") msg.textContent = "登录成功：" + (last.account?.name ?? last.account?.accountId ?? "")
    else if (last.status === "failed") msg.textContent = last.error || "登录失败"
  }
  if (last?.status === "pending" && last.url) {
    urlBox.hidden = false
    urlBox.innerHTML = '若浏览器没有自动打开，请手动访问：<a href="' + last.url + '" target="_blank" rel="noreferrer">打开登录页</a>'
  } else {
    urlBox.hidden = true
  }
  const accounts = info.accounts ?? []
  if (!accounts.length) { list.textContent = "暂无插件账号"; return }
  list.innerHTML = ""
  for (const a of accounts) {
    const row = document.createElement("div")
    row.className = "account"
    const head = document.createElement("div")
    head.className = "account-head"
    head.innerHTML = `<b>${a.name}</b> <span class="muted">${a.accountId}${a.tail ? " · …" + a.tail : ""}</span>`
    const del = document.createElement("button")
    del.type = "button"
    del.dataset.action = "login-remove"
    del.dataset.accountId = a.accountId
    del.textContent = "删除"
    head.appendChild(del)
    row.appendChild(head)
    list.appendChild(row)
  }
}

function send(action, patch) {
  myRequestId = "r" + Date.now()
  const request = { id: myRequestId, action, ...(patch ? { patch } : {}) }
  try {
    setOpts({ request })
    $("msg").textContent = "已提交…"
  } catch (e) { $("msg").textContent = "提交失败：" + e.message }
}

document.addEventListener("click", (e) => {
  const act = e.target?.dataset?.action
  if (!act) return
  if (act === "toggle") send("config", { enabled: !window.__ZG__?.snapshot?.config?.enabled })
  if (act === "run") send("run", {})
  if (act === "clear") send("config", { __clearRecords: true })
  if (act === "login-start") send("login-start", {})
  if (act === "login-remove") send("login-remove", { accountId: e.target?.dataset?.accountId })
  if (act === "save") {
    const intervalMin = Number($("interval").value) || 10
    const patch = { intervalMin, unitStyle: $("unitStyle").value, versionSource: $("versionSource").value }
    $("unitStyle").dataset.touched = "1"
    $("versionSource").dataset.touched = "1"
    send("config", patch)
  }
})

// 侧车把 __clearRecords 也当 config 处理：这里直接映射到清空端点
const origSend = send
// 简化：清空记录走独立标记，由插件转发 /api/records/clear

document.addEventListener("click", (e) => {
  const tab = e.target.closest?.("[data-record-period]")
  if (tab) {
    recordPeriod = tab.dataset.recordPeriod
    recordPage = 1
    if (lastSnapshot) render(lastSnapshot)
    return
  }
  const page = e.target.closest?.("[data-record-page]")
  if (page && !page.disabled) {
    recordPage = Number(page.dataset.recordPage) || 1
    if (lastSnapshot) render(lastSnapshot)
  }
})

document.addEventListener("change", (e) => {
  if (e.target?.id === "records-only-success") {
    recordOnlySuccess = !!e.target.checked
    recordPage = 1
    if (lastSnapshot) render(lastSnapshot)
  }
  if (e.target?.id === "records-start" || e.target?.id === "records-end") {
    recordPage = 1
    if (lastSnapshot) render(lastSnapshot)
  }
})

readData()
setInterval(readData, 5000)
