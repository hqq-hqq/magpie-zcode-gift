#!/usr/bin/env node
// gateB — Phase 0 硬门禁 (b): attestation 前提链预检（只读，永不提交 claim）。
//
// 凭据来源同 gateA（tools/gate-credentials.mjs，优先级 ~/.zcode → plugin-auth zcode/zcode#N
// → zcode-switch）。只读路径：GET /api/v1/marketing/touch（与 tools/probe-marketing.mjs 相同）
// 验证版本/平台头被接受；GET /api/v1/client/configs 读 captcha 配置；再查本机 Chrome/Edge。
//
// 明确边界: X-Aliyun-Captcha-Verify-Param / -Region 是否被 claim 端点接受，
// 只有真实 POST /api/v1/zcode-plan/billing/claim 能回答（0 vs 3007）。
// 本脚本永不 POST，只判定“前提是否齐备”。
//
// 禁止: 不绕过验证码；不 import lib/captcha.mjs（其模块级 process.exit(2) 会杀掉本脚本，F2）；
// 不打印任何 token / jwt / access / refresh / device。
//
// 退出码: 0=READY, 1=BLOCKED, 2=UNTESTABLE
import { existsSync } from "node:fs"
import { join } from "node:path"
import { resolveAccounts, buildHeaders } from "./gate-credentials.mjs"
import { appVersion } from "../lib/zcode.mjs"

function help() {
  const lines = [
    "gateB — Phase 0 硬门禁 (b): attestation 前提链预检（只读，永不提交 claim）",
    "",
    "用法: node tools/gateB-attestation.mjs [--no-net] [--json] [--help]",
    "",
    "默认: 用第一个成功凭据执行两次只读 GET（marketing/touch 与 client/configs），",
    "      并检查本机 Chrome/Edge。绝不 POST claim，不绕过验证码。",
    "凭据优先级: ~/.zcode/v2/credentials.json → plugin-auth zcode → zcode#N → zcode-switch",
    "  --no-net    跳过网络检查（只看凭据与 Chrome）",
    "  --json      机器可读输出",
    "  --help      显示本帮助",
    "",
    "判据: READY   = 凭据 + Chrome + client/configs code 0 + marketing code 0",
    "      BLOCKED = 缺前提（无 Chrome → attestation 无法执行，3007 必现；",
    "                或 configs 取不到/code!=0；或 marketing code!=0）",
    "      UNTESTABLE = 无可用登录凭据或 --no-net",
    "",
    "不可实测项: attestation 是否被 claim 端点接受 —— 只有真实 POST 能回答；",
    "Phase 0 用一次人工盯守的真实 claim 实测（0 vs 3007）。",
    "",
    "退出码: 0=READY, 1=BLOCKED, 2=UNTESTABLE",
  ]
  for (const l of lines) console.log(l)
}

function findChrome() {
  const candidates = []
  const add = (p) => { if (p) candidates.push(p) }
  add(process.env.ZCODE_GIFT_CHROME)
  add(process.env.CHROME_PATH)
  if (process.platform === "win32") {
    const pf = process.env.ProgramFiles || "C:/Program Files"
    const pf86 = process.env["ProgramFiles(x86)"] || "C:/Program Files (x86)"
    const local = process.env.LOCALAPPDATA || ""
    add(join(pf, "Google", "Chrome", "Application", "chrome.exe"))
    add(join(pf86, "Google", "Chrome", "Application", "chrome.exe"))
    add(join(local, "Google", "Chrome", "Application", "chrome.exe"))
    add(join(pf86, "Microsoft", "Edge", "Application", "msedge.exe"))
    add(join(pf, "Microsoft", "Edge", "Application", "msedge.exe"))
  } else if (process.platform === "darwin") {
    add("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
    add("/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge")
  } else {
    add("/usr/bin/google-chrome")
    add("/usr/bin/chromium")
    add("/usr/bin/chromium-browser")
    add("/usr/bin/microsoft-edge")
  }
  for (const p of candidates) {
    try { if (existsSync(p)) return p } catch {}
  }
  return null
}

async function getJson(url, h) {
  try {
    const r = await fetch(url, { headers: h, signal: AbortSignal.timeout(15000) })
    const text = await r.text()
    let body = null
    try { body = JSON.parse(text) } catch {}
    return {
      ok: true,
      status: r.status,
      bytes: text.length,
      code: body && typeof body.code === "number" ? body.code : null,
      body,
    }
  } catch (e) {
    return { ok: false, reason: String((e && e.message) || e) }
  }
}

async function main() {
  const argv = process.argv.slice(2)
  if (argv.includes("--help") || argv.includes("-h")) { help(); return 0 }
  const asJson = argv.includes("--json")
  const net = !argv.includes("--no-net")

  const { accounts, notes } = resolveAccounts()
  const chrome = findChrome()
  const av = appVersion()

  let chosen = null
  let cfgView = null
  const attempts = []
  let mkView = null

  if (net && accounts.length > 0) {
    for (const a of accounts.slice(0, 3)) {
      const r = await getJson("https://zcode.z.ai/api/v1/client/configs", buildHeaders(a, av))
      const cap = r.ok && r.body && r.body.data
        ? (r.body.data.configs && r.body.data.configs.captcha) || r.body.data.captcha || null
        : null
      const row = {
        source: a.source,
        kind: a.kind,
        ok: r.ok,
        reason: r.reason,
        status: r.status,
        code: r.code,
        captchaEnabled: cap && typeof cap.enabled === "boolean" ? cap.enabled : undefined,
        hasSceneId: !!(cap && typeof cap.sceneId === "string" && cap.sceneId.length > 0),
        region: cap && typeof cap.region === "string" ? cap.region : "",
      }
      attempts.push(row)
      if (r.ok && r.code === 0) { chosen = a; cfgView = row; break }
    }
    if (chosen) {
      const r = await getJson("https://zcode.z.ai/api/v1/marketing/touch?seq=0", buildHeaders(chosen, av))
      mkView = {
        ok: r.ok,
        reason: r.reason,
        status: r.status,
        bytes: r.bytes,
        code: r.code,
        deliveries: r.body && r.body.data && Array.isArray(r.body.data.deliveries) ? r.body.data.deliveries.length : null,
      }
    }
  }

  const problems = []
  let exit = 0
  let verdict = "READY"
  if (accounts.length === 0) {
    verdict = "UNTESTABLE"
    exit = 2
    problems.push("无可用登录凭据（credentials.json 与 plugin-auth zcode 均未取到）")
  } else if (!net) {
    verdict = "UNTESTABLE"
    exit = 2
    problems.push("--no-net：网络项未检查（凭据与 Chrome 已查）")
  } else {
    if (!chrome) problems.push("未找到 Chrome/Edge（attestation 无法执行 → 3007 必现）")
    if (!chosen) problems.push("GET /api/v1/client/configs 未从任何凭据拿到 code 0")
    if (!mkView || !mkView.ok) problems.push("GET /api/v1/marketing/touch?seq=0 失败: " + (mkView ? mkView.reason : "未执行"))
    else if (mkView.code !== 0) problems.push("marketing/touch code=" + String(mkView.code) + "（版本/平台头可能被拒）")
    if (problems.length) { verdict = "BLOCKED"; exit = 1 }
  }

  const out = {
    gate: "B",
    verdict,
    exit,
    account: chosen ? { source: chosen.source, kind: chosen.kind } : null,
    accountsAvailable: accounts.length,
    notes,
    appVersion: av,
    chrome,
    configs: cfgView,
    configAttempts: attempts,
    marketing: mkView,
    problems,
    untestable: "attestation 是否被 /billing/claim 接受：只有真实 POST 能回答，本脚本永不 POST；Phase 0 单次人工盯守实测（0 vs 3007）",
  }

  if (asJson) {
    console.log(JSON.stringify(out, null, 2))
  } else {
    console.log("gateB verdict: " + verdict + " (exit " + exit + ")")
    console.log("凭据: " + accounts.length + " 个（不含 token）" + (chosen ? "，使用 " + chosen.source + "/" + chosen.kind : ""))
    for (const n of notes) console.log("  note: " + n)
    console.log("appVersion: " + av)
    console.log("chrome: " + (chrome || "not found"))
    if (cfgView) console.log("client/configs: HTTP " + String(cfgView.status) + " code=" + String(cfgView.code) + " captcha.enabled=" + String(cfgView.captchaEnabled) + " sceneId=" + cfgView.hasSceneId + " region=" + (cfgView.region || "-"))
    for (const a of attempts) {
      if (cfgView && a.source === cfgView.source && a.kind === cfgView.kind) continue
      console.log("configs attempt: " + a.source + "/" + a.kind + " HTTP " + String(a.status) + " code=" + String(a.code) + (a.reason ? " reason=" + a.reason : ""))
    }
    if (mkView) console.log("marketing/touch seq=0: HTTP " + String(mkView.status) + " code=" + String(mkView.code) + " deliveries=" + String(mkView.deliveries))
    for (const p of problems) console.log("problem: " + p)
    console.log("untestable: " + out.untestable)
  }
  return exit
}

main().then((code) => { process.exitCode = code }).catch((e) => {
  console.error("gateB error: " + String((e && e.stack) || e))
  process.exitCode = 2
})
