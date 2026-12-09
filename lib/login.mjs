// 插件独立登录：走 ZCode CLI 的 OAuth 设备授权流程（当前支持 zai_cn）。
// 账号存 <dataDir>/credentials.json，与 magpie 的 plugin-auth.json 完全独立，
// 领取逻辑只读账号链，不关心账号来自哪一侧。
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { randomBytes, randomUUID } from "node:crypto"
import { join } from "node:path"
import { dataDir } from "./store.mjs"
import { appVersion, balance, jwtSubject } from "./zcode.mjs"

const ORIGIN = "https://zcode.z.ai"
const TIMEOUT_MS = 15_000
const PROVIDERS = ["zai_cn", "global"]

// 与 lib/zcode.mjs 的 fetchT 同一套写法：15s 硬超时 + 可注入 fetchImpl（单测用）
const fetchT = async (url, init = {}) => {
  const { tag = "login request", signal, fetchImpl = fetch, ...rest } = init
  try {
    return await fetchImpl(url, { ...rest, signal: signal ?? AbortSignal.timeout(TIMEOUT_MS) })
  } catch (e) {
    const name = e?.name ?? ""
    if (name === "TimeoutError" || name === "AbortError") {
      throw Object.assign(new Error(`${tag} timed out after ${TIMEOUT_MS}ms`), { code: "ETIMEDOUT", tag })
    }
    throw e
  }
}

const bodyOf = async (res) => {
  const text = await res.text().catch(() => "")
  try { return JSON.parse(text) } catch { return null }
}

const subOf = (jwt) => {
  try { return jwtSubject(jwt) ?? null } catch { return null }
}

export const credentialsFile = () => join(dataDir(), "credentials.json")

export const loadCredentials = () => {
  try {
    const all = JSON.parse(readFileSync(credentialsFile(), "utf8"))
    if (!Array.isArray(all)) return []
    return all.filter((a) => a && typeof a.jwt === "string" && a.jwt)
  } catch { return [] }
}

const persist = (all) => {
  mkdirSync(dataDir(), { recursive: true })
  const file = credentialsFile()
  writeFileSync(file, JSON.stringify(all, null, 1) + "\n", { mode: 0o600 })
  // Windows 上 chmod 只影响只读位，失败不影响功能
  try { chmodSync(file, 0o600) } catch {}
  return all
}

// 同 accountId 或同 device 视为同一账号：覆盖，不追加
export const saveCredential = (entry) => {
  const all = loadCredentials()
  const i = all.findIndex((a) => (entry.accountId && a.accountId === entry.accountId) || (entry.device && a.device === entry.device))
  if (i >= 0) all[i] = { ...all[i], ...entry }
  else all.push(entry)
  return persist(all)
}

export const removeCredential = (accountId) => persist(loadCredentials().filter((a) => a.accountId !== accountId))

// 出口一律过这个脱敏视图：面板和接口都不该看到 jwt
export const publicAccount = (a) => ({
  accountId: a.accountId,
  uid: a.uid ?? null,
  device: a.device,
  site: a.site ?? "zcode",
  provider: a.provider ?? "zai_cn",
  source: "plugin-login",
  name: a.name || `插件独立登录 · ${a.accountId}`,
  tail: typeof a.jwt === "string" ? a.jwt.slice(-6) : "",
  addedAt: a.addedAt ?? null,
})
export const publicAccounts = () => loadCredentials().map(publicAccount)

// authorize_url 需要补上回跳页（ZCode 桌面端是同一条链路的 redirect_uri）
const withRedirect = (authorizeUrl, provider) => {
  const page = new URL(`${ORIGIN}/app/oauth/login`)
  page.searchParams.set("redirect", "zcode://oauth/callback")
  page.searchParams.set("app_version", appVersion())
  page.searchParams.set("provider", provider)
  const u = new URL(authorizeUrl)
  u.searchParams.set("redirect_uri", page.toString())
  return u.toString()
}

// 第一步：申请设备授权，产出给用户打开的链接
export const startLogin = async ({ provider = "zai_cn", fetchImpl = fetch } = {}) => {
  if (!PROVIDERS.includes(provider)) throw new Error(`不支持的登录渠道：${provider}`)
  const state = randomBytes(32).toString("hex")
  const device = randomUUID()
  const res = await fetchT(`${ORIGIN}/api/v1/oauth/cli/init`, {
    tag: "login init",
    fetchImpl,
    method: "POST",
    headers: {
      Authorization: `Bearer ${state}`,
      "Content-Type": "application/json",
      device,
      "X-ZCode-App-Version": appVersion(),
    },
    body: JSON.stringify({ provider }),
  })
  const payload = await bodyOf(res)
  if (!res.ok) throw new Error(`login init HTTP ${res.status}：${payload?.msg || payload?.error || "无响应体"}`)
  if (payload?.code !== undefined && payload.code !== 0) throw new Error(`login init code ${payload.code}：${payload.msg ?? ""}`)
  // 上游统一包了一层 { code, msg, data }
  const body = payload?.data ?? payload
  const flowId = body?.flow_id ?? body?.flowId
  const authorizeUrl = body?.authorize_url ?? body?.authorizeUrl
  if (!flowId || !authorizeUrl) throw new Error("login init 响应缺少 flow_id / authorize_url")
  const pollSec = Number(body?.poll_interval_sec ?? body?.pollIntervalSec ?? 2)
  const expires = Number(body?.expires_at ?? body?.expiresAt)
  return {
    flowId,
    url: withRedirect(authorizeUrl, provider),
    provider,
    device,
    state,
    expiresAt: expires > 0 ? expires * 1000 : Date.now() + 5 * 60_000,
    pollMs: Math.max(1, pollSec) * 1000,
  }
}

// 第二步：轮询；ready 时拿 token 当 jwt 验证可用并落盘。pending 可反复调用。
export const pollLogin = async (flow, { fetchImpl = fetch } = {}) => {
  if (!flow?.flowId) return { status: "failed", error: "登录流程不存在，请重新发起" }
  if (flow.expiresAt && Date.now() > flow.expiresAt) return { status: "failed", error: "登录链接已过期，请重新发起" }
  let res
  try {
    res = await fetchT(`${ORIGIN}/api/v1/oauth/cli/poll/${encodeURIComponent(flow.flowId)}`, {
      tag: "login poll",
      fetchImpl,
      headers: { Authorization: `Bearer ${flow.state}`, device: flow.device, "X-ZCode-App-Version": appVersion() },
    })
  } catch (e) {
    return { status: "pending", note: e?.message ?? String(e) } // 网络抖动不算失败，面板继续轮询
  }
  const payload = await bodyOf(res)
  if (!res.ok) {
    if (res.status === 408 || res.status === 429 || res.status >= 500) return { status: "pending" }
    return { status: "failed", error: `上游拒绝（HTTP ${res.status}）${payload?.msg ? "：" + payload.msg : ""}` }
  }
  const body = payload?.data ?? payload
  if (payload?.code !== undefined && payload.code !== 0) {
    return { status: "failed", error: `上游 code ${payload.code}：${payload.msg ?? ""}` }
  }
  const state = String(body?.status ?? "").toLowerCase()
  if (state === "pending" || state === "authorization_pending" || state === "") return { status: "pending" }
  if (state === "failed" || state === "error" || state === "denied") return { status: "failed", error: body?.msg || body?.error || "授权失败" }
  if (state !== "ready" && state !== "ok" && state !== "success") return { status: "pending" }

  const got = body?.got ?? body?.data ?? {}
  const raw = got?.token ?? got?.jwt ?? body?.token
  const jwt = Array.isArray(raw) ? raw[0] : raw
  if (typeof jwt !== "string" || !jwt) return { status: "failed", error: "上游返回 ready 但没有 token" }

  try {
    await balance(jwt, flow.device, { fetchImpl })
  } catch (e) {
    return { status: "failed", error: `登录成功但凭据不可用：${e?.message ?? e}` }
  }

  const accountId = String(got?.accountId ?? got?.account_id ?? subOf(jwt) ?? `dev:${flow.device.slice(0, 8)}`)
  const uid = subOf(jwt)
  const all = saveCredential({
    site: "zcode",
    provider: flow.provider,
    device: flow.device,
    jwt,
    accountId,
    uid,
    name: got?.name ?? null,
    addedAt: new Date().toISOString(),
  })
  const saved = all.find((a) => a.accountId === accountId) ?? all[all.length - 1]
  return { status: "ready", account: publicAccount(saved) }
}
