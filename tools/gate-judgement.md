# Phase 0 三项硬门禁判据表（dry-run）

> 脚本：tools/gateA-captcha.mjs / tools/gateB-attestation.mjs / tools/gateC-appversion.mjs
> 约束：全部只读；gateB 永不 POST /api/v1/zcode-plan/billing/claim；不绕过验证码；不打印 jwt/token/device。
> 退出码：0=PASS/READY，1=FAIL/BLOCKED/WARN，2=UNTESTABLE（不可判定，按替代证据处理）。
> 依据：官方 v0.1.76 index.mjs:1726-1765（FALLBACK_APP_VERSION="4.0.0"、installedAppVersion/appVersion）；
> 官方 claimOne 结果码（claimed 0 / done 1003 / captcha 3007 / ineligible 1004 / 其余 failed，3002/429 限流）；
> FireLv 0.3.1 lib/zcode.mjs:14-55/129-140、lib/captcha.mjs、tools/probe-marketing.mjs。

## 判据表

| 门禁 | 实测项 | PASS 规则 | FAIL/BLOCKED 规则 | 不可实测项与替代证据 |
|---|---|---|---|---|
| gateA | captcha.enabled 实值（本地 credentials.json + 凭据链） | 读到布尔值（exit 0）：false → 无需验证码，claim 直接走；true → 需要 attestation，转 gateB | 无失败分支：读不到布尔值即 UNTESTABLE（exit 2），不是 FAIL | 本机 ~/.zcode 不存在时走 plugin-auth.json 的 zcode / zcode#N（type=oauth 先 access 再 refresh.jwt）与 zcode-switch；仍读不到时以官方 claimNeedsCaptcha(c) 逻辑（configs.captcha 为 null → false）与面板记录为替代证据 |
| gateB | attestation 前提链：账号 + Chrome + client/configs + marketing 头 | READY（exit 0）：有登录账号、找到 Chrome/Edge、client/configs code 0、marketing/touch code 0（版本/平台头被接受） | BLOCKED（exit 1）：无 Chrome（attestation 无法执行 → 3007 必现）；client/configs 取不到或 code≠0；marketing code≠0 | attestation 是否被 /billing/claim 接受：不可实测，只有真实 POST 能回答（0 vs 3007）。替代证据：FireLv issue #1 的 3007 记录、官方 3007 边界；Phase 0 用一次人工盯守的真实 claim 实测 |
| gateC | X-ZCode-App-Version 实值（官方复现 + 本插件实发） | PASS（exit 0）：本插件实发版本 ≥ 4.0.0（官方 FALLBACK_APP_VERSION，index.mjs:1726） | WARN（exit 1）：实发版本 < 4.0.0（回退 3.17.2）→ 营销投递被版本门槛过滤成空 deliveries（#678），不是报错 | 1004 是否由版本触发：不可实测且不需要实测 —— 1004=ineligible（账号资格：已领/无资格），版本过低只产生空投递/无 plan，不产生 1004。替代证据：官方 claimOne 结果码表、FireLv lib/reasons.mjs |

## 实测结论（2026-12-09，本机）

- `~/.zcode` 完全不存在：credentials.json 缺失，gateA 改走 magpie `plugin-auth.json` 的 `zcode` 条目（type=oauth，access + refresh.jwt）。
- gateC：本机 FireLv 实发版本 3.17.2 < 官方 FALLBACK 4.0.0，服务端按版本门槛把活动投递过滤成空 deliveries（code 0，无报错）。**必须先设 ZCODE_GIFT_APP_VERSION（≥4.0.0）或 config.versionSource=github/mirror，再谈领取**，否则会把“空投递”误判成“无礼包”。
- claim 端点是否接受 attestation（X-Aliyun-Captcha-Verify-Param/Region）仍不可实测，只能靠 Phase 0 一次人工盯守的真实 claim（0 vs 3007）。

## 运行

    node tools/gateA-captcha.mjs              # 本地 credentials.json（dry）
    node tools/gateA-captcha.mjs --remote     # 服务端 /api/v1/client/configs（只读 GET）
    node tools/gateB-attestation.mjs          # 前提链预检（只读 GET，不 POST）
    node tools/gateB-attestation.mjs --no-net # 只看账号与 Chrome
    node tools/gateC-appversion.mjs           # 本地版本探测（不联网）
    node tools/gateC-appversion.mjs --remote  # 再取 GitHub tags

（三个脚本都支持 --json；--help 打印用法。）

## 与 Phase 0 的关系

- gateA PASS(enabled=false) → claim 不需要 attestation，Phase 0 直接验证 claim POST 的 0/1003。
- gateA PASS(enabled=true) 且 gateB READY → Phase 0 用一次人工盯守的 claim 验证 attestation（0 或 3007）。
- gateC WARN → 先设 ZCODE_GIFT_APP_VERSION 或 config.versionSource=github/mirror，再进 Phase 0，避免把“空投递”误判成“无礼包”。
- 三个门禁都 UNTESTABLE 时，Phase 0 不可开工：先补账号/客户端/Chrome，或用官方插件在 ZCode 客户端里手动确认一次。

## 注意事项

- gateB 不得 import lib/captcha.mjs：该模块在加载期调用 resolveChrome()，Chrome 缺失会 process.exit(2)（F2 缺陷），会把 gateB 自身杀掉；脚本自带 Chrome 查找，不触发该路径。
- gateA 的 PASS 只表示“值可判定”，enabled=true 不是失败；真正的分支由 gateB 决定。
- 所有 fetch 都带 AbortSignal.timeout(15000) 且不重试（claim 不幂等；GET 失败按 BLOCKED/UNTESTABLE 处理）。
- 判据表本身是人工阅读的判断规则，不引入打分表或额外校验机制。
