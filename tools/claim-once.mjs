// claim-once.mjs — 单次真实领取探测：判定 attestation 是否被 /billing/claim 接受（0 vs 3007）
// 用法：node tools/claim-once.mjs [--plan <planId>] [--account 0]
// 安全：只做一次 claim POST；不打印 token/device；不写记录文件
import { resolveAccounts } from "./gate-credentials.mjs"
import { captchaConfig, attestation } from "../lib/captcha.mjs"
import { preview, balance, claim } from "../lib/zcode.mjs"

const arg = (name, def) => { const i = process.argv.indexOf("--" + name); return i >= 0 ? process.argv[i + 1] : def }

const { accounts, notes } = resolveAccounts()
for (const n of notes) console.log("note:", n)
let a = accounts.find((x) => x.kind === "jwt")
if (a && arg("account", "0") !== "0") { a = accounts[Number(arg("account", "0"))] }
if (!a) { a = accounts[0] }
if (!a) { console.log("FAIL: no account #" + idx); process.exit(1) }
console.log("account:", a.source, a.kind)

const jwt = a.token
const device = a.device || undefined

let cfg
try { cfg = await captchaConfig() }
catch (e) { console.log("captchaConfig throw:", e.message); process.exit(2) }
console.log("captcha:", JSON.stringify({ enabled: cfg.enabled, region: cfg.region, prefix: cfg.prefix, sceneId: cfg.sceneId ? String(cfg.sceneId).slice(0, 12) + "…" : null }))

const [listed, view] = await Promise.all([
  preview(jwt, device).catch((e) => { console.log("preview fail:", e.message); return [] }),
  balance(jwt, device).catch((e) => { console.log("balance fail:", e.message); return {} }),
])
const fresh = (Array.isArray(listed) ? listed : []).filter((p) => typeof p?.plan_id === "string" && p.plan_id.trim())
const wanted = new Map()
for (const p of fresh) wanted.set(p.plan_id, p.entitlements?.[0]?.grant_units ?? null)
for (const d of view.activities ?? []) for (const planId of d.plans ?? []) if (!wanted.has(planId)) wanted.set(planId, null)
const held = new Set((view.plans ?? []).map((p) => p.plan))
console.log("candidates:", [...wanted.keys()].join(", ") || "(none)")

const pick = arg("plan", "")
const planId = pick || [...wanted.keys()].find((id) => !held.has(id))
if (!planId) { console.log("FAIL: no claimable plan"); process.exit(1) }
console.log("plan (forced):", planId)
console.log("claiming plan:", planId)

let att = null
if (cfg.enabled) {
  console.log("attestation: hidden Chrome 已拉起，请在浏览器窗口完成阿里云验证码（窗口保留约 5 分钟）")
  att = await attestation(cfg)
  console.log("attestation: got param", att?.param ? "(" + String(att.param).slice(0, 24) + "…)" : "EMPTY")
} else {
  console.log("attestation: captcha disabled, claim without attestation")
}

const r = await claim(jwt, device, planId, att)
console.log("RESULT code=" + r.code + " msg=" + r.msg + " http=" + r.http)
process.exit(0)
