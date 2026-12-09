// 只跑 init（不轮询）：确认协议能拿到授权链接与 flow_id，用来手工验登录。
// 用法：node tools/login-probe.mjs [zai_cn|global]
import { startLogin } from "../lib/login.mjs"

const provider = process.argv[2] || "zai_cn"
try {
  const flow = await startLogin({ provider })
  console.log("flow_id:", flow.flowId)
  console.log("authorize_url:", flow.url)
  console.log("expires_at:", new Date(flow.expiresAt).toISOString())
  console.log("poll_interval_ms:", flow.pollMs)
} catch (e) {
  console.error("init 失败:", e?.message ?? e)
  process.exitCode = 1
}
