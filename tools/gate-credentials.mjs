// tools/gate-credentials.mjs — Phase 0 门禁脚本的凭据解析（只读，绝不打印 token）。
//
// 优先级（captain 指定）：
//   1) ~/.zcode/v2/credentials.json（ZCode 客户端登录；可能加密 → 走 lib/zcode.mjs 的解密链）
//   2) magpie plugin-auth.json 的 zcode（type=oauth → access token 优先，再 refresh.jwt）
//   3) plugin-auth.json 的 zcode#N 多账号
//   4) ~/.zcode-switch/accounts/*.json（lib/zcode.mjs switchAccounts）
//
// 返回 { accounts: [{ source, kind, token, device }], notes: [] }。
// token 只在内存里流转，任何输出都只打印 source / kind。
import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { clientAccount, switchAccounts } from "../lib/zcode.mjs"

const magpieAuthFile = () => {
  const root = process.env.ZCODE_GIFT_MAGPIE_DIR
    || join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "magpie")
  return join(root, "plugin-auth.json")
}

const readJson = (p) => {
  try { return JSON.parse(readFileSync(p, "utf8")) } catch { return null }
}

const pushUnique = (out, seen, account) => {
  if (!account || typeof account.token !== "string" || account.token.length === 0) return
  if (seen.has(account.token)) return
  seen.add(account.token)
  out.push(account)
}

export function resolveAccounts() {
  const out = []
  const seen = new Set()
  const notes = []

  // 1) ZCode 客户端 credentials.json（可能加密，交给插件自己的解密链）
  try {
    const a = clientAccount()
    if (a && a.jwt) {
      pushUnique(out, seen, { source: "zcode-client", kind: "jwt", token: a.jwt, device: a.device || "" })
    } else {
      notes.push("zcode-client: 无可用登录（~/.zcode/v2/credentials.json 缺失或未解密）")
    }
  } catch (e) {
    notes.push("zcode-client: " + String((e && e.message) || e))
  }

  // 2/3) magpie plugin-auth.json 的 zcode / zcode#N
  const store = readJson(magpieAuthFile())
  if (!store) {
    notes.push("magpie: 读不到 plugin-auth.json（" + magpieAuthFile() + "）")
  } else {
    const keys = Object.keys(store).filter((k) => k === "zcode" || k.startsWith("zcode#"))
    keys.sort((a, b) => {
      if (a === "zcode") return -1
      if (b === "zcode") return 1
      return a < b ? -1 : a > b ? 1 : 0
    })
    if (keys.length === 0) notes.push("magpie: plugin-auth.json 里没有 zcode 前缀条目")
    for (const key of keys) {
      const value = store[key] || {}
      let state = {}
      try {
        state = typeof value.refresh === "string" ? JSON.parse(value.refresh) : (value.refresh || {})
      } catch {}
      if (value.type === "oauth" && typeof value.access === "string" && value.access.length > 0) {
        pushUnique(out, seen, { source: "magpie:" + key, kind: "oauth-access", token: value.access, device: state.device || "" })
      }
      if (state && typeof state.jwt === "string" && state.jwt.length > 0) {
        pushUnique(out, seen, { source: "magpie:" + key, kind: "jwt", token: state.jwt, device: state.device || "" })
      }
    }
  }

  // 4) ~/.zcode-switch/accounts/*.json（插件自己的 switchAccounts 实现）
  try {
    const list = switchAccounts()
    for (const a of list) {
      if (!a || !a.jwt) continue
      pushUnique(out, seen, { source: "zcode-switch:" + String(a.name || "-"), kind: "jwt", token: a.jwt, device: a.device || "" })
    }
  } catch (e) {
    notes.push("zcode-switch: " + String((e && e.message) || e))
  }

  return { accounts: out, notes }
}

export function buildHeaders(account, av) {
  return {
    Accept: "application/json",
    "User-Agent": "ZCode/" + av,
    "HTTP-Referer": "https://zcode.z.ai",
    "X-Title": "Z Code@electron",
    "X-ZCode-App-Version": av,
    "X-Platform": "win32-x64",
    "X-Release-Channel": "1",
    "X-Client-Language": "zh",
    "X-Client-Timezone": "Asia/Shanghai",
    "X-Os-Category": "windows",
    "X-Os-Version": "10.0",
    Authorization: "Bearer " + account.token,
    "X-Device-Mid": account.device || "",
    "x-request-id": crypto.randomUUID(),
  }
}
