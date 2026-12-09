#!/usr/bin/env node
// gateA — Phase 0 硬门禁 (a): ZCode captcha 配置实值（只读，不提交 claim）。
//
// 凭据来源按优先级（见 tools/gate-credentials.mjs）：
//   ~/.zcode/v2/credentials.json → magpie plugin-auth.json 的 zcode / zcode#N
//   → ~/.zcode-switch/accounts/*.json
// 默认只读本地；--remote 用第一个可用凭据 GET /api/v1/client/configs 读服务端实值。
// 脱敏：绝不打印 access / refresh / jwt / device，只打印来源、类型、布尔值。
//
// 判据: PASS = 读到 captcha.enabled 布尔值（true 表示 claim 需要 attestation，转 gateB；
//        false 表示无需验证码）；UNTESTABLE = 读不到（本地无字段且 --remote 失败）。
// 退出码: 0=PASS, 2=UNTESTABLE
import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { isAbsolute, join } from "node:path"
import { resolveAccounts, buildHeaders } from "./gate-credentials.mjs"
import { appVersion } from "../lib/zcode.mjs"

function help() {
  const lines = [
    "gateA — Phase 0 硬门禁 (a): ZCode captcha 配置实值（只读，不提交 claim）",
    "",
    "用法: node tools/gateA-captcha.mjs [--remote] [--json] [--help]",
    "",
    "默认（dry）: 读本机 credentials.json 的 config 扫描 captcha 对象，并列出可用凭据来源",
    "             （只打印 source/kind，不打印任何 token）。不联网。",
    "  --remote    用第一个成功凭据 GET /api/v1/client/configs（只读）读 captcha.enabled 实值",
    "              凭据优先级: ~/.zcode/v2/credentials.json → plugin-auth zcode → zcode#N → zcode-switch",
    "  --json      机器可读输出",
    "  --help      显示本帮助",
    "",
    "判据: PASS=读到 enabled 布尔值（true→需要 attestation，转 gateB；false→无需验证码）",
    "      UNTESTABLE=credentials.json 无字段，且 --remote 也没从任何凭据读到",
    "",
    "退出码: 0=PASS, 2=UNTESTABLE",
  ]
  for (const l of lines) console.log(l)
}

function dataIn() {
  try {
    const j = JSON.parse(readFileSync(join(homedir(), ".zcode", "v2", "setting.json"), "utf8"))
    const d = j && typeof j.dataBaseDir === "string" ? j.dataBaseDir.trim() : ""
    if (d && isAbsolute(d)) return d
  } catch {}
  return homedir()
}

function collectCaptcha(node, path, depth, out) {
  if (!node || typeof node !== "object" || Array.isArray(node) || depth > 4) return
  for (const key of Object.keys(node)) {
    const val = node[key]
    if (key === "captcha" && val && typeof val === "object" && !Array.isArray(val)) {
      out.push({
        at: path.concat(key).join("."),
        enabled: typeof val.enabled === "boolean" ? val.enabled : undefined,
        hasSceneId: typeof val.sceneId === "string" && val.sceneId.length > 0,
        region: typeof val.region === "string" ? val.region : typeof val.Region === "string" ? val.Region : "",
      })
    }
    collectCaptcha(val, path.concat(key), depth + 1, out)
  }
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

async function remoteCaptcha(accounts, av) {
  const attempts = []
  let winner = null
  for (const a of accounts.slice(0, 6)) {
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
      enabled: cap && typeof cap.enabled === "boolean" ? cap.enabled : undefined,
      hasSceneId: !!(cap && typeof cap.sceneId === "string" && cap.sceneId.length > 0),
      region: cap && typeof cap.region === "string" ? cap.region : "",
    }
    attempts.push(row)
    if (r.ok && r.code === 0) { winner = row; break }
  }
  return { attempts, winner }
}

async function main() {
  const argv = process.argv.slice(2)
  if (argv.includes("--help") || argv.includes("-h")) { help(); return 0 }
  const asJson = argv.includes("--json")
  const remote = argv.includes("--remote")

  const credFile = join(dataIn(), ".zcode", "v2", "credentials.json")
  const local = { file: credFile, exists: existsSync(credFile), parsed: false, hits: [], error: "" }
  if (local.exists) {
    try {
      const j = JSON.parse(readFileSync(credFile, "utf8"))
      local.parsed = true
      collectCaptcha(j, [], 0, local.hits)
    } catch (e) {
      local.error = String((e && e.message) || e)
    }
  }

  const { accounts, notes } = resolveAccounts()
  const sources = accounts.map((a) => ({ source: a.source, kind: a.kind }))
  const remoteResult = remote ? await remoteCaptcha(accounts, appVersion()) : null

  const localValues = [...new Set(local.hits.map((h) => h.enabled).filter((v) => typeof v === "boolean"))]
  const conflict = localValues.length > 1
  let enabled = localValues.length === 1 ? localValues[0] : undefined
  if (enabled === undefined && remoteResult && remoteResult.winner && typeof remoteResult.winner.enabled === "boolean") {
    enabled = remoteResult.winner.enabled
  }

  const pass = typeof enabled === "boolean"
  const exit = pass ? 0 : 2
  const out = {
    gate: "A",
    verdict: pass ? "PASS" : "UNTESTABLE",
    exit,
    credentials: local,
    sources,
    notes,
    remote: remoteResult,
    captchaEnabled: pass ? enabled : null,
    meaning: pass
      ? (enabled ? "captcha 开启：claim 需要 attestation（继续 gateB）" : "captcha 关闭：claim 不需要 attestation")
      : "未读到布尔值：本地无字段，且 --remote 未从任何凭据拿到 code 0 + captcha 对象",
  }

  if (asJson) {
    console.log(JSON.stringify(out, null, 2))
  } else {
    console.log("gateA verdict: " + out.verdict + " (exit " + exit + ")")
    console.log("credentials.json: " + local.file + " exists=" + local.exists + " parsed=" + local.parsed)
    if (local.error) console.log("  parse error: " + local.error)
    if (local.hits.length === 0) console.log("  captcha 对象: 未找到")
    for (const h of local.hits) {
      console.log("  captcha at " + h.at + ": enabled=" + String(h.enabled) + " sceneId=" + h.hasSceneId + " region=" + (h.region || "-"))
    }
    if (conflict) console.log("  注意: 多处 captcha.enabled 不一致")
    console.log("凭据来源（不含 token）: " + (sources.length === 0 ? "无" : sources.map((s) => s.source + "/" + s.kind).join(", ")))
    for (const n of notes) console.log("  note: " + n)
    if (remote) {
      const rr = remoteResult
      if (rr && rr.attempts.length === 0) console.log("remote: 无可用凭据，未发起请求")
      if (rr) {
        for (const a of rr.attempts) {
          console.log("remote:" + a.source + "/" + a.kind + " HTTP " + String(a.status) + " code=" + String(a.code) + " enabled=" + String(a.enabled) + " sceneId=" + a.hasSceneId + " region=" + (a.region || "-"))
        }
        if (rr.winner) console.log("remote winner: " + rr.winner.source + "/" + rr.winner.kind)
      }
    }
    console.log("captcha.enabled: " + (out.captchaEnabled === null ? "unknown" : String(out.captchaEnabled)))
    console.log("meaning: " + out.meaning)
  }
  return exit
}

main().then((code) => { process.exitCode = code }).catch((e) => {
  console.error("gateA error: " + String((e && e.stack) || e))
  process.exitCode = 2
})
