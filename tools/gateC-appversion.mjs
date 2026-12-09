#!/usr/bin/env node
// gateC — Phase 0 硬门禁 (c): X-ZCode-App-Version 实值与 1004 风险（默认不联网）。
//
// 复现官方 @magpie-community/opencode-zcode-auth v0.1.76 的 appVersion()
// （index.mjs:1726-1765，FALLBACK_APP_VERSION = "4.0.0"）：
//   installedAppVersion = ~/.zcode/v2/runtime/provider/<plat>/<ver> 里最高的 semver
//   appVersion = ZCODE_APP_VERSION（合法 semver 直取）> max(installed, "4.0.0")
//
// 同时算本插件（FireLv 0.3.1 lib/zcode.mjs:14-25/47-55）真正发出的版本：
//   max(本地目录, ZCODE_GIFT_APP_VERSION, "3.17.2")，--remote 再与 GitHub tags 取大。
//
// 判据: X-ZCode-App-Version 低于 4.0.0 时服务端按版本门槛过滤活动投递
// （空 deliveries，code 0，无报错）；1004 = ineligible（账号资格），不是版本号。
//
// 退出码: 0=PASS（实发 >= 4.0.0）, 1=WARN（实发 < 4.0.0，营销空投递风险）
import { readdirSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { isAbsolute, join } from "node:path"

const OFFICIAL_FALLBACK = "4.0.0" // index.mjs:1726
const FIRELV_FALLBACK = "3.17.2"  // lib/zcode.mjs:24

function help() {
  const lines = [
    "gateC — Phase 0 硬门禁 (c): X-ZCode-App-Version 实值与 1004 风险",
    "",
    "用法: node tools/gateC-appversion.mjs [--remote] [--json] [--help]",
    "",
    "默认（dry）: 只读本机目录，不联网。输出官方 appVersion() 复现值、",
    "             本插件实发版本、以及是否会因版本过低被营销门槛过滤。",
    "  --remote    再 GET api.github.com/repos/zai-org/ZCode/tags 取最新 tag（只读）",
    "  --json      机器可读输出",
    "  --help      显示本帮助",
    "",
    "判据: PASS=实发版本 >= 4.0.0；WARN=实发 < 4.0.0（回退 3.17.2 → 空投递风险）",
    "说明: 1004=ineligible（账号资格），版本过低不会产生 1004，只产生空 deliveries。",
    "",
    "退出码: 0=PASS, 1=WARN",
  ]
  for (const l of lines) console.log(l)
}

function isSemver(v) {
  if (typeof v !== "string") return false
  const parts = v.split(".")
  if (parts.length !== 3) return false
  return parts.every((p) => p.length > 0 && p.split("").every((ch) => ch >= "0" && ch <= "9"))
}

function cmp(a, b) {
  const x = a.split(".").map(Number)
  const y = b.split(".").map(Number)
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]
}

function maxVer(list) {
  const vs = list.filter(isSemver)
  if (vs.length === 0) return ""
  return vs.slice().sort(cmp)[vs.length - 1]
}

function dataIn() {
  try {
    const j = JSON.parse(readFileSync(join(homedir(), ".zcode", "v2", "setting.json"), "utf8"))
    const d = j && typeof j.dataBaseDir === "string" ? j.dataBaseDir.trim() : ""
    if (d && isAbsolute(d)) return d
  } catch {}
  return homedir()
}

function scanInstalled(root) {
  const out = { root, plats: [], versions: [], max: "", error: "" }
  try {
    for (const plat of readdirSync(root)) {
      let names = []
      try { names = readdirSync(join(root, plat)) } catch { continue }
      const vs = names.filter(isSemver)
      if (vs.length) out.plats.push(plat)
      for (const v of vs) if (!out.versions.includes(v)) out.versions.push(v)
    }
  } catch (e) {
    out.error = String((e && e.message) || e)
  }
  out.versions.sort(cmp)
  out.max = out.versions.length ? out.versions[out.versions.length - 1] : ""
  return out
}

function officialAppVersion(instMax, env) {
  const forced = (env.ZCODE_APP_VERSION || "").trim()
  if (isSemver(forced)) return forced
  return instMax && cmp(instMax, OFFICIAL_FALLBACK) > 0 ? instMax : OFFICIAL_FALLBACK
}

function fireLvAppVersion(instMax, env, remoteMax) {
  return maxVer([instMax, (env.ZCODE_GIFT_APP_VERSION || "").trim(), FIRELV_FALLBACK, remoteMax])
}

async function remoteLatest() {
  try {
    const r = await fetch("https://api.github.com/repos/zai-org/ZCode/tags?per_page=10", {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "zcode-gift-gateC" },
      signal: AbortSignal.timeout(15000),
    })
    const text = await r.text()
    let body = null
    try { body = JSON.parse(text) } catch {}
    if (!Array.isArray(body)) return { ok: false, reason: "HTTP " + r.status + " 非数组响应" }
    const names = body.map((t) => (t && t.name ? String(t.name) : ""))
    const versions = names.map((n) => (n.startsWith("v") ? n.slice(1) : n)).filter(isSemver)
    const latest = maxVer(versions)
    return latest ? { ok: true, status: r.status, latest } : { ok: false, reason: "HTTP " + r.status + " 无 semver tag" }
  } catch (e) {
    return { ok: false, reason: String((e && e.message) || e) }
  }
}

async function main() {
  const argv = process.argv.slice(2)
  if (argv.includes("--help") || argv.includes("-h")) { help(); return 0 }
  const asJson = argv.includes("--json")
  const remote = argv.includes("--remote")

  const root = join(dataIn(), ".zcode", "v2", "runtime", "provider")
  const installed = scanInstalled(root)
  const official = officialAppVersion(installed.max, process.env)
  const remoteResult = remote ? await remoteLatest() : null
  const remoteMax = remoteResult && remoteResult.ok ? remoteResult.latest : ""
  const firelv = fireLvAppVersion(installed.max, process.env, remoteMax)

  const warn = cmp(firelv, OFFICIAL_FALLBACK) < 0
  const verdict = warn ? "WARN" : "PASS"
  const exit = warn ? 1 : 0
  const out = {
    gate: "C",
    verdict,
    exit,
    installed,
    official,
    firelv,
    remote: remoteResult,
    officialFallback: OFFICIAL_FALLBACK,
    firelvFallback: FIRELV_FALLBACK,
    note: warn
      ? "实发版本 < 4.0.0：服务端按版本门槛过滤营销投递（空 deliveries，code 0），先设 ZCODE_GIFT_APP_VERSION 或 config.versionSource=github/mirror 再进 Phase 0"
      : "实发版本 >= 4.0.0：版本头不会把活动/礼包投递过滤成空；1004 仍只表示账号资格（ineligible），与版本无关",
  }

  if (asJson) {
    console.log(JSON.stringify(out, null, 2))
  } else {
    console.log("gateC verdict: " + verdict + " (exit " + exit + ")")
    console.log("installed: root=" + root + " plats=" + (installed.plats.join(",") || "-") + " versions=" + (installed.versions.join(",") || "-") + (installed.error ? " error=" + installed.error : ""))
    console.log("official appVersion(): " + official + "  (FALLBACK " + OFFICIAL_FALLBACK + ")")
    console.log("fireLv appVersion(): " + firelv + "  (FALLBACK " + FIRELV_FALLBACK + ")")
    if (remote) {
      console.log("remote tags: " + (remoteResult && remoteResult.ok ? "latest=" + remoteResult.latest + " (HTTP " + remoteResult.status + ")" : "未取到 — " + (remoteResult ? remoteResult.reason : "未执行")))
    }
    console.log("X-ZCode-App-Version 将发送: " + firelv)
    console.log("note: " + out.note)
  }
  return exit
}

main().then((code) => { process.exitCode = code }).catch((e) => {
  console.error("gateC error: " + String((e && e.stack) || e))
  process.exitCode = 2
})
