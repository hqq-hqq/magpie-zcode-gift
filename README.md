# zcode-gift — ZCode 礼包助手（本地 magpie 插件）

多账号额度卡片（各套餐总量/余量）、礼包定时轮询与自动领取、领取记录面板。
**本地插件，不上 npm、不进社区 registry；通过 GitHub 安装。**
本仓库是 [FireLv/magpie-zcode-gift](https://github.com/FireLv/magpie-zcode-gift) v0.3.0 的增强 fork（当前 v0.3.2）：0.3.1 修复了上游 issue #1 的 sidecar 挂死/面板无响应问题，变更见文末。

## 功能

- **账号来源（两种，可同时用）**：
  1. **插件独立登录**（0.3.2 起）：面板里点「登录 ZCode 账号」，走 ZCode CLI 的 OAuth 设备授权，
     浏览器里确认后账号存到本插件自己的 `credentials.json`。账号链里排在**最前面**，与供应商账号按账号 id 去重。
  2. **magpie 的 `zcode` 供应商登录态**（`plugin-auth.json` 的 `zcode` / `zcode#*`）：只要 magpie 里登录过就能直接用。
  本插件**不注册供应商**——早期版本注册过一个 `zcode-gift` 供应商，已移除；
  若 magpie 的插件卡片上仍显示旧记录，属残留，删掉即可（不影响礼包任务）。
- **额度卡片**：按套餐显示一次性礼包的「余量 / 总量」（万·亿 或 B/M）、周期套餐的用量与重置时间，
  待生效/已过期单独标注，有可领礼包时卡片给出提示行。顶部「当前持有礼包 / 当前持有总量」
  按 balance 实际持有统计，兼容 `ZCODE GLOBAL BUILD` 这类无 kind 后缀的计划。
- **领取面板（侧栏 › ZCode 礼包）**：账号数、已领取礼包数与总量、成功/失败数、下次执行时间；
  领取记录支持「今天 / 24 小时 / 最近 7 天 / 最近 30 天 / 全部 / 自定义」筛选，默认只看各账号的领取成功记录，
  按时间范围统计成功总次数与每个账号次数；记录超过 20 条自动分页，表格隔行变色。
  失败说明中文化（如 F001 → 「疑似攻击请求，风险策略不通过（F001）」）；执行间隔（分钟）、单位显示、版本号来源设置。
- **版本号来源**：服务端按请求头 `X-ZCode-App-Version` 过滤活动投递，低于门槛直接返回空
  `deliveries`（code 0、HTTP 200，没有报错）。插件每次请求都取当前最高版本，来源可选：
  `local` 只读本机已装版本 / `github` 直连 GitHub tags / `mirror` 国内加速站。
  远端版本与本地取较大者，取不到时静默回退本地。
- **领取任务**：sidecar 常驻进程按间隔轮询全部已登录账号（默认 10 分钟，可 1–180 分钟），
  有可领礼包即自动领取——人机验证通过隐藏有头 Chrome 走阿里云无痕通道（headless 会被拒）。
  **任务开关默认禁用**，在面板里启用后才会执行。

## 安装

从 GitHub 安装：

```sh
magpie plugin add github:hqq-hqq/magpie-zcode-gift
```

> 上游原版：`magpie plugin add github:FireLv/magpie-zcode-gift`（无本 fork 的修复）。

更新：

```sh
magpie plugin update
```

本地开发时也可以直接装目录：`magpie plugin add <项目路径>`。

### Linux（无桌面 / 服务器）

Linux 下没有系统 Chrome 时，装一份 Chrome for Testing（无需 sudo）即可，插件会自动发现：

```bash
VER=$(curl -s https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions.json | grep -oE '[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+' | head -1)
curl -sL -o /tmp/cft.zip "https://storage.googleapis.com/chrome-for-testing-public/$VER/linux64/chrome-linux64.zip"
mkdir -p ~/chrome-cft && (cd ~/chrome-cft && unzip -qo /tmp/cft.zip)
```

无 `DISPLAY` 时插件会自动拉起 Xvfb（`Xvfb` 在 PATH，或用 `ZCODE_XVFB_PATH` 指定）。也可手动指定：

```bash
export ZCODE_CHROME_PATH=$HOME/chrome-cft/chrome-linux64/chrome
export ZCODE_XVFB_PATH=/path/to/Xvfb   # 例如 conda 装的 xorg-x11-server-xvfb-cos7-x86_64
```

Linux 下 Chrome 以 `--no-sandbox` 启动（仅本机自用场景）。

账号可以两种方式给：在面板「登录账号」区直接登录（插件自己的凭据，存 `credentials.json`），
或者沿用 magpie 里已有的 `zcode` 供应商登录态。两边的账号会合成一条账号链，重复的只留插件登录那条。
面板在侧栏 **ZCode 礼包**；领取任务默认禁用，面板中「启用任务」后才运行。

装好后两件事：

1. **版本号来源选 `github`**（面板设置里）：服务端按 `X-ZCode-App-Version` 过滤投递，低于门槛（当前 4.0.0）会表现为「无可领礼包」而不是报错。
2. **确认本机有 Chrome 或 Edge**：人机验证走隐藏有头 Chrome 的阿里云无痕通道，headless 会被服务端拒绝（F001）。

## 数据

- 配置与记录：`%APPDATA%\zcode-gift\`（config.json / records.json / snapshot.json）
- 插件登录的账号：`%APPDATA%\zcode-gift\credentials.json`（权限尽量收到 0600；面板与接口只返回脱敏视图，不回传 jwt）
- 页面快照：插件目录 `page/data.js`（sidecar 投喂，页面唯一数据来源）

## 版本号来源（config.versionSource）

| 值 | 取值方式 | 说明 |
|---|---|---|
| `local` | 只读 `~/.zcode/v2/runtime/provider/<plat>/<ver>/` | 不联网；只能用本机已装过的版本 |
| `github` | `api.github.com/repos/zai-org/ZCode/tags`（默认） | 匿名限流 60 次/小时，10 分钟一轮只占 6 次 |
| `mirror` | 加速站依次尝试：`gh-proxy.com` → `gh.ddlc.top` | GitHub 直连不通时用；2026-11-04 实测可用 |

远端结果 60 秒节流刷新一次，失败保留上次成功的值（只记 `error`，不倒退），
版本比较取「远端 / 本地」较大者。面板顶部会显示当前生效版本与来源。

## 刷新策略（0.2.1 起）

| 场景 | 行为 |
|---|---|
| 切到本面板 | 立即补刷一轮（45 秒防抖） |
| 停留在本面板 | 每 `intervalMin` 分钟一轮（领取 + 余量） |
| 切走 / magpie 最小化 | 面板停止读数据；**已收工账号**的余量刷新也暂停并标注「余量暂停更新」 |
| 当天已领到的账号 | **不再探测（marketing/preview）、不再领取**，直到次日；balance 只剩余量显示用途 |
| 「立即领取」按钮 | 手动强制全量探测（收工账号也跑） |

领取任务本身与面板可见性无关：只要 `enabled`，未收工账号始终按 `intervalMin` 轮询。
balance 接口同时服务「余量显示」和「领取时的已持有判断」——已收工账号不再需要后者，
它的 balance 才可能被暂停。

## 边界与风险

- 领取接口需要阿里云人机验证 attestation；无痕通过依赖本机 Chrome（`--headless` 会被 F001 拒绝）。
- preview 接口有突发限速（429 + retry-after: 1s），runner 已做单次重试；请勿把间隔调到 1 分钟以下高频跑。
- magpie 上游明确不在官方插件里做自动领取；本插件为本地自用，风险自负。

## v0.3.3 变更（2026-12-09）

- **Linux 支持**：`CHROME_CANDIDATES` 增加 Linux 路径并自动发现 `~/chrome-cft/chrome-linux64/chrome`；无 `DISPLAY` 时自动拉起 Xvfb（`ZCODE_XVFB_PATH` 可指定）；Linux 下 Chrome 以 `--no-sandbox --disable-dev-shm-usage --disable-gpu` 启动。无桌面服务器实测 attestation 通过（阿里云无痕 param 正常返回）。

## v0.3.2 变更（2026-12-09）

**新增：插件独立登录**

- `lib/login.mjs`：ZCode CLI OAuth 设备授权（init → 浏览器确认 → poll → 用 token 调 balance 验证 → 落盘）。
  上游请求同样是 15s 超时；`fetchImpl` 可注入，单测全 mock 不联网。
- 账号存 `%APPDATA%\zcode-gift\credentials.json`，与 magpie 的 `plugin-auth.json` 互不影响；
  同 accountId / 同 device 覆盖，不追加。
- `runner.allAccounts()` 账号链最前面接插件账号，并按账号 id 去重（插件登录优先）。
- 面板新增「登录账号」区：按钮发起登录 → 自动打开系统浏览器（打不开就把链接显示在面板）→ 每 3 秒轮询直到成功/失败，列表可删除。
- server 新增 `/api/login/start`、`/api/login/poll`、`/api/login/accounts`、`/api/login/remove`。
- 任务开关仍然默认关闭：登录功能与领取任务解耦，关着也能登录、看账号。
- `lib/zcode.mjs` 的 `fetchT`/`balance` 支持注入 `fetchImpl`（只为可测，行为不变）。

## v0.3.2 变更（2026-12-09）

- **插件独立登录**：不依赖 magpie 的 zcode 登录态，面板「登录账号」走 ZCode CLI 的 OAuth 设备授权流程（浏览器完成授权后自动落盘）；支持多个插件账号、按账号删除，与 magpie 登录态账号自动去重。

## v0.3.1 变更（2026-12-09）

**修复（对应 issue #1「sidecar 挂死 / 面板无响应」）**

- 上游五个 fetch（preview/balance/claim/reportActivation/marketing）统一 15s `AbortSignal.timeout`，超时抛 `ETIMEDOUT` 而不是永久挂起（`lib/zcode.mjs`）。
- 找不到 Chrome/Edge 时不再 `process.exit(2)` 杀死 sidecar：`lib/captcha.mjs` 抛 `NO_CHROME`，runner 记 `status="skipped"` 并提示去 App 手动领取。
- `server.mjs` 的 `drive()` 增加 `runningSince` + 20 分钟卡死看门狗，finally 必清 running 标记。
- 面板「立即领取」改为先回 `200 {ok,id}` 再后台执行，`lastRequest` 全链路回填，按钮不再"没反应"。
- detached sidecar 的 stdout/stderr 落盘 `<dataDir>/sidecar.log`，错误可见。
- `lib/captcha.mjs` 的 client/configs 请求接 15s 超时（`timedFetch`）。

**版本头**

- `X-ZCode-App-Version` 走官方链：环境变量 `ZCODE_GIFT_APP_VERSION` → `~/.zcode/v2/runtime/provider` 已装版本 → 取大 → FALLBACK。低于服务端门槛（当前 4.0.0）时营销投递会被过滤成空列表（表现为"无可领礼包"而非报错），建议显式设置 `ZCODE_GIFT_APP_VERSION=4.0.0`。

**实测记录（2026-12-09）**

- `captcha.enabled=true`（region=cn）时，隐藏有头 Chrome + CDP 生成的阿里云 attestation 被 `/billing/claim` 接受（HTTP 200 code=0，非 3007）。自动领取链路端到端可用。

**tools/ 诊断脚本**（全部只读，除 claim-once 外不发任何写请求）

- `gate-credentials.mjs`：枚举凭据链（~/.zcode/v2 → plugin-auth.json 的 zcode/zcode#N → ~/.zcode-switch），token 不落盘不打印。
- `gateA-captcha.mjs`（`--remote` 联网）：captcha.enabled/sceneId/region 实值。
- `gateB-attestation.mjs`：凭据 + Chrome 探测 + 只读 GET（configs/marketing），READY/BLOCKED/UNTESTABLE。
- `gateC-appversion.mjs`：复现官方 appVersion() 并对比本插件实发版本。
- `balance-check.mjs`：只读拉一次 balance 打印持有计划。
- `claim-once.mjs`：**真实单次 claim POST 调试工具**（带 attestation，领真名额），仅在人工盯守下使用；日常领取请走插件任务开关。
- `login-probe.mjs`：只跑一次登录 init（不轮询），打印 `flow_id` 与授权链接，用于手工验登录协议。
