import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

// 凭据落在 dataDir()，用 ZCODE_GIFT_DATA 指到临时目录，绝不碰真实 %APPDATA%
const dir = mkdtempSync(join(tmpdir(), "zcode-gift-login-"))
process.env.ZCODE_GIFT_DATA = dir

const login = await import("../lib/login.mjs")

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_")
const jwtFor = (sub) => `${b64({ alg: "none", typ: "JWT" })}.${b64({ sub, exp: 9999999999 })}.sig`

// 最小 Response 替身：lib/login.mjs 只用到 ok/status/text()
const payload = (body) => (typeof body === "string" ? body : JSON.stringify(body))
const reply = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  text: async () => payload(body),
  json: async () => JSON.parse(payload(body)),
})

const calls = []
const mock = (handler) => async (url, init = {}) => {
  calls.push({ url: String(url), init })
  return handler(String(url), init)
}

const INIT_OK = {
  flow_id: "flow-1",
  authorize_url: "https://zcode.z.ai/app/oauth/cli/authorize?client_id=zcode-cli&state=abc",
  poll_interval_sec: 2,
  expires_at: Math.floor(Date.now() / 1000) + 600,
}

describe("登录：init", () => {
  test("拿到 flow_id 与补好 redirect_uri 的授权链接", async () => {
    calls.length = 0
    const flow = await login.startLogin({ fetchImpl: mock(() => reply(200, INIT_OK)) })
    expect(flow.flowId).toBe("flow-1")
    expect(flow.pollMs).toBe(2000)
    expect(flow.device).toMatch(/^[0-9a-f-]{36}$/)
    expect(flow.state).toMatch(/^[0-9a-f]{64}$/)
    // redirect_uri 指向登录页，登录页里再带 zcode:// 回调
    const pageUrl = new URL(flow.url).searchParams.get("redirect_uri")
    expect(pageUrl).toContain("/app/oauth/login")
    const page = new URL(pageUrl)
    expect(page.searchParams.get("redirect")).toBe("zcode://oauth/callback")
    expect(page.searchParams.get("provider")).toBe("zai_cn")
    expect(page.searchParams.get("app_version")).toBeTruthy()
    // 上游要求 Bearer state + device 头
    expect(calls[0].init.headers.Authorization).toBe(`Bearer ${flow.state}`)
    expect(calls[0].init.headers.device).toBe(flow.device)
    expect(JSON.parse(calls[0].init.body)).toEqual({ provider: "zai_cn" })
  })

  test("上游真实响应是 {code,msg,data} 包一层，也能取到 flow_id", async () => {
    const wrapped = { code: 0, msg: "", data: { ...INIT_OK, poll_token: "pt" } }
    const flow = await login.startLogin({ fetchImpl: mock(() => reply(200, wrapped)) })
    expect(flow.flowId).toBe("flow-1")
    expect(new URL(flow.url).searchParams.get("redirect_uri")).toContain("/app/oauth/login")
  })

  test("code 非 0 时按失败处理", async () => {
    await expect(login.startLogin({ fetchImpl: mock(() => reply(200, { code: 1001, msg: "bad provider" })) }))
      .rejects.toThrow(/bad provider/)
  })

  test("init 失败要报出上游原因", async () => {
    await expect(login.startLogin({ fetchImpl: mock(() => reply(400, { msg: "bad provider" })) }))
      .rejects.toThrow(/bad provider/)
  })

  test("init 超时抛 ETIMEDOUT", async () => {
    const boom = mock(() => { throw Object.assign(new Error("timed out"), { name: "TimeoutError" }) })
    await expect(login.startLogin({ fetchImpl: boom })).rejects.toThrow(/timed out after 15000ms/)
  })
})

describe("登录：poll", () => {
  const flow = () => ({ flowId: "flow-1", url: "https://x/y", provider: "zai_cn", device: "dev-1", state: "s".repeat(64), expiresAt: Date.now() + 60_000 })

  test("pending 一直 pending", async () => {
    const out = await login.pollLogin(flow(), { fetchImpl: mock(() => reply(200, { status: "pending" })) })
    expect(out.status).toBe("pending")
  })

  test("408/500 当抖动，仍在 pending", async () => {
    for (const code of [408, 429, 500]) {
      const out = await login.pollLogin(flow(), { fetchImpl: mock(() => reply(code, { msg: "later" })) })
      expect(out.status).toBe("pending")
    }
  })

  test("4xx 直接失败并带原因", async () => {
    const out = await login.pollLogin(flow(), { fetchImpl: mock(() => reply(403, { msg: "denied" })) })
    expect(out.status).toBe("failed")
    expect(out.error).toContain("denied")
  })

  test("ready：验证 jwt 通过后落盘，且对外视图不含 jwt", async () => {
    const jwt = jwtFor("user-1")
    const fetchImpl = mock((url) => {
      if (url.includes("/oauth/cli/poll/")) return reply(200, { status: "ready", got: { token: jwt } })
      if (url.includes("/billing/balance")) return reply(200, { code: 0, data: { plans: [], balances: [] } })
      throw new Error("unexpected url " + url)
    })
    const out = await login.pollLogin(flow(), { fetchImpl })
    expect(out.status).toBe("ready")
    expect(out.account.accountId).toBe("user-1")
    expect(out.account.jwt).toBeUndefined()
    const stored = JSON.parse(readFileSync(join(dir, "zcode-gift", "credentials.json"), "utf8"))
    expect(stored.length).toBe(1)
    expect(stored[0].jwt).toBe(jwt)
    expect(stored[0].provider).toBe("zai_cn")
    expect(login.publicAccounts().every((a) => !("jwt" in a))).toBe(true)
  })

  test("ready 但 jwt 不可用 → 报「登录成功但凭据不可用」且不落盘", async () => {
    const jwt = jwtFor("user-2")
    const before = login.loadCredentials().length
    const fetchImpl = mock((url) => {
      if (url.includes("/oauth/cli/poll/")) return reply(200, { status: "ready", got: { token: jwt } })
      return reply(401, { code: 1001, msg: "token invalid" })
    })
    const out = await login.pollLogin(flow(), { fetchImpl })
    expect(out.status).toBe("failed")
    expect(out.error).toContain("登录成功但凭据不可用")
    expect(login.loadCredentials().length).toBe(before)
  })

  test("failed 状态透传上游 msg", async () => {
    const out = await login.pollLogin(flow(), { fetchImpl: mock(() => reply(200, { status: "failed", msg: "user cancelled" })) })
    expect(out.status).toBe("failed")
    expect(out.error).toBe("user cancelled")
  })

  test("过期不再请求上游", async () => {
    let hit = 0
    const out = await login.pollLogin({ ...flow(), expiresAt: Date.now() - 1 }, { fetchImpl: mock(() => { hit++; return reply(200, { status: "pending" }) }) })
    expect(out.status).toBe("failed")
    expect(hit).toBe(0)
  })
})

describe("凭据存储", () => {
  test("同 accountId 覆盖而不是追加，且 device 不同也覆盖", () => {
    login.saveCredential({ accountId: "u-1", device: "d-1", jwt: jwtFor("u-1"), site: "zcode", provider: "zai_cn" })
    login.saveCredential({ accountId: "u-1", device: "d-2", jwt: jwtFor("u-1"), site: "zcode", provider: "zai_cn", name: "新名字" })
    const all = login.loadCredentials().filter((a) => a.accountId === "u-1")
    expect(all.length).toBe(1)
    expect(all[0].device).toBe("d-2")
    expect(all[0].name).toBe("新名字")
  })

  test("删除按 accountId", () => {
    login.saveCredential({ accountId: "u-9", device: "d-9", jwt: jwtFor("u-9"), site: "zcode", provider: "zai_cn" })
    expect(login.loadCredentials().some((a) => a.accountId === "u-9")).toBe(true)
    login.removeCredential("u-9")
    expect(login.loadCredentials().some((a) => a.accountId === "u-9")).toBe(false)
  })
})

describe("账号链集成", () => {
  test("插件账号排在最前面，同一账号只在链里出现一次", async () => {
    const { writeFileSync } = await import("node:fs")
    const magDir = mkdtempSync(join(tmpdir(), "zcode-gift-magpie-"))
    process.env.ZCODE_GIFT_MAGPIE_DIR = magDir
    writeFileSync(join(magDir, "plugin-auth.json"), JSON.stringify({
      zcode: { accountId: "zcode#user-1", refresh: JSON.stringify({ jwt: jwtFor("user-1"), device: "d-mag", site: "zai" }) },
      "zcode#user-3": { accountId: "zcode#user-3", refresh: JSON.stringify({ jwt: jwtFor("user-3"), device: "d-mag3", site: "zai" }) },
    }))
    login.saveCredential({ accountId: "user-1", device: "d-1", jwt: jwtFor("user-1"), site: "zcode", provider: "zai_cn" })
    login.saveCredential({ accountId: "user-2", device: "d-2", jwt: jwtFor("user-2"), site: "zcode", provider: "zai_cn" })

    const runner = await import("../runner.mjs")
    const list = runner.allAccounts()
    // 插件账号在前
    expect(list[0].source).toBe("plugin-login")
    expect(list.slice(0, 2).every((a) => a.source === "plugin-login")).toBe(true)
    // user-1 在插件与供应商里都有：只保留插件那条
    const one = list.filter((a) => parseSub(a.jwt) === "user-1")
    expect(one.length).toBe(1)
    expect(one[0].source).toBe("plugin-login")
    // 供应商独有的账号仍然在
    expect(list.some((a) => a.source === "magpie-zcode")).toBe(true)
  })
})

const parseSub = (jwt) => {
  try { return JSON.parse(Buffer.from(String(jwt).split(".")[1], "base64").toString("utf8")).sub } catch { return null }
}
