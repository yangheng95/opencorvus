# OpenCorvus Harness 第四十一轮隔离工作树 Astra 实机深度审计与源码优化方案（Slices EY–FB · Waves 195–196）

## 1. Recall（原始要求、硬约束与全仓调查基线）

- **用户原始要求**：继续在新 worktree（工作树）指挥 Astra 实机测试 OpenCorvus Harness 中的破碎感、矛盾感和任何历史债，并根据调查直接对源码进行优化。
- **隔离审计与基线同步**：
  - 隔离工作树：`D:\myhexin-local\opencorvus-wt-r41-ey-fb`（四切片实机只读审计起点为 `7fbe23d6eb694a18d56e2c7c625ba10324001b4d`，全部四切片结束时 `git status --short` 严格为空；方案落盘与实施前已同步检出至最新 `origin/main` 基线 `e44357080` 并对 `7fbe23d6e..e44357080` 全部重叠文件完成代码对账）。
  - 主交付工作区：`D:\myhexin-local\opencorvus`（分支 `main`，保留全部并发兄弟任务未提交改动；最终全部提交与推送严格从主工作目录按精确路径/精确 hunk 执行）。
  - 专用端口：`19811`–`19814`（审计服务端）/ `19821`–`19824`（严格流式模拟模型服务），复验专用端口 `19815` / `19825`（审计后核实 0 残留监听）。
- **四切片只读 Astra 实机审计总览（委托反馈摘要）**：
  - **严格流式 Large Language Model（LLM，大语言模型）协议**：**438 / 438** 次流式请求（`nonStreamingCount = 0`），覆盖 `EY`（147）、`EZ`（29）、`FA`（139）、`FB`（123）。
  - **可见桌面截图与高分辨率视觉复核**：共采集 **241** 张原始 Portable Network Graphics（PNG，便携式网络图形）截图（`FA` 124 张 + `FB` 117 张），Astra 审阅 120 张、主 agent 复核 14 张代表性高危缺陷原图；**0** 个未捕获 `pageerror`。
  - **分切片实机计量**：
    - `EY`（端口 `19811`/`19821`）：495+ Hypertext Transfer Protocol（HTTP，超文本传输协议）请求、11 帧 Server-Sent Events（SSE，服务端推送事件）、30 次 Structured Query Language（SQL，结构化查询语言）探针、`PRAGMA integrity_check = ok`、`foreign_key_check = 0`、1 次中途中止冷重启恢复、147/147 严格流式，确认 12 项缺陷（`EY-01`–`EY-12`，含 5 P1 / 5 P2 / 2 P3）。
    - `EZ`（端口 `19812`/`19822`）：234 次 HTTP、51 次 Command-Line Interface（CLI，命令行界面）调用、28 次 JavaScript Software Development Kit（JS SDK，JavaScript 软件开发工具包）调用、33 帧 Agent Client Protocol（ACP，代理客户端协议）JavaScript Object Notation Remote Procedure Call（JSON-RPC）通信、48 次 Model Context Protocol（MCP，模型上下文协议）操作、29/29 严格流式，确认 14 项缺陷（`EZ-01`–`EZ-14`，含 2 P1 / 7 P2 / 5 P3）。
    - `FA`（端口 `19813`/`19823`）：Windows Node.js 有头 Chromium（`headless: false`，`deviceScaleFactor: 1`），124 张原图、覆盖 `1440×900` / `1280×800` / `1024×700`、Light/Dark、`en-US`/`zh-CN`、19/19 设置页及离线重连，139/139 严格流式，确认 10 项全 `[CLEAN / ZERO-i18n]` 缺陷（`FA-01`–`FA-10`，含 3 High / 5 Medium / 2 Low）。
    - `FB`（端口 `19814`/`19824`）：Windows Node.js 有头 Chromium（`headless: false`，`deviceScaleFactor: 1`），117 张原图、8 类流式交互产物、123/123 严格流式，确认 8 项缺陷（`FB-01`–`FB-08`，含 3 High / 4 Medium / 1 Low）。
- **硬约束**：
  - 单一事实来源与单一当前实现；禁止 fallback（后备路径）、旧协议兼容层、影子状态、合成消息与非流式 LLM 调用。
  - 严格遵守主工作目录脏文件隔离栅栏：不触碰主工作区并发兄弟未提交文件（含 `en-US.json`、`zh-CN.json`、`server/error-handler.ts`、`server/routes/squad-route-operations.ts`、`packages/sdk/openapi.json`、`select-control.css`、`usage.01-overview.css`、`usage.04-activity.css`、`usage-charts.tsx`、`messages.06-artifact-shell.css`、`file/replace-plan.ts` 等），保持 `api:routes-check` 与 `docs:check` 全绿。
  - 仅新增聚焦的行为正向契约测试；严禁纯负向断言、静态字符串/哈希校验及任何 User Interface（UI，用户界面）自动化测试（Document Object Model [DOM，文档对象模型]、组件渲染、Playwright 断言、快照或像素差异）；全部 UI 改动均使用 Windows Node.js 有头 Chromium（`headless: false`）在独立端口 `19815`/`19825` 实机截图并高分辨率人工视觉复核。

## 2. 全量 44 项缺陷在 `e44357080` 基线与脏文件栅栏下的最终分诊

### 2.1 在 `7fbe23d6e..e44357080` 中已部分收口并确认剩余缺口（3 项）

- **`EY-08`（部分）**：`c5a72dcb1` 已在 `panel/capability.ts` 补齐 `fork_session` 字段校验；剩余 `create_task.request_id` 去空白对齐及 `fork_session` 同时传入 `messageID` + `throughMessageID` 的 400 结构化拒绝纳入本轮 Wave 195。
- **`EY-09`（部分）**：`3cca172d7` 已支持 `DTSTART;VALUE=DATE-TIME`；剩余 `0000` 年份偏移、`RDATE`/`EXDATE` 夏令时间隙跳过校验及 `EXDATE;VALUE=DATE` 失效纳入本轮 Wave 195 与 `EY-02` 一并根治。
- **`EZ-05`（部分）**：`30f363311` 已加载 `.git/info/exclude`；剩余非 Git 目录下 `createIgnoreMatcher` 提前短路导致忽略 `.ignore`/`.rgignore` 纳入本轮 Wave 195。

### 2.2 Wave 195 — 后端、协议、工具链与 SDK `[CLEAN]` 根因修复（24 项，含 7/7 全部 P1）

| 编号 | 级别 / 类别 | 现象与根因 | 单一事实来源优化方案 | 触及文件 |
|---|---|---|---|---|
| **EY-01** | P1 · Bug / 隔离越权 | `GET /channel/message/:platform/:requestID` 允许以 `?projectID=` 越权读取其他项目及已删除项目的原始 base64 入站载荷，且 `z.coerce.number()` 放行空串、`1e1`、`0x10` | 在 `ChannelIngress.inspect` 强制校验 `projectID` 必须等于当前项目 `Instance.project.id`（越界返回 404 不泄露），并用严格十进制整数校验替换松散数值强转 | `packages/opencorvus/src/channel/ingress/inspection.ts`, `packages/opencorvus/src/channel/ingress/schema.ts` |
| **EY-02 & EY-09** | P1 + P2 · DoS / 数据损坏 | `RRULE:FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30` 同步阻塞事件循环 20.3s；`DTSTART:0000...` 静默偏移为 `1900`；`RDATE`/`EXDATE` 跳过夏令时间隙校验；`EXDATE;VALUE=DATE` 无法排除非零点触发 | 在 `scheduler/recurrence.ts` 静态拒绝不可能的 `BYMONTH×BYMONTHDAY` 组合，将 `rule.after()`/`mixedWeekdays()`/亚日循环界定在 400 年格里高利周期与迭代上限内，拒绝 `< 100` 年份，对 `RDATE`/`EXDATE` 统一传 `tzid` 做夏令时校验并明确拒绝与日期时间 `DTSTART` 不匹配的 `EXDATE;VALUE=DATE` | `packages/opencorvus/src/scheduler/recurrence.ts` |
| **EY-03** | P1 · 矛盾 / 割裂 | `PATCH /global/config` 与 `PATCH /config` 拒收所有携带 `?access_token=...` 的真实钉钉（DingTalk）Webhook URL，与 `channel-config` 及 `dingtalk.ts` 矛盾 | 删除 `config/model-reference-validation.ts` 中平行重复的通道 URL 校验循环，将元数据主机拦截统一收口至 `@opencorvus-ai/channel-config` 的 `httpEndpointDiagnostic()` 单一事实来源 | `packages/opencorvus/src/config/model-reference-validation.ts`, `packages/channel-config/src/resolve.ts` |
| **EY-04** | P1 · Bug | 并发 `POST /gateway/control/message`（及 `/panel/message`）命中活跃会话时抛出未映射 `BusyError` 返回 HTTP 500 `UnknownError` | 统一 `session/prompt/admission.ts` 复用 `@/session/message-mutations` 单一 `BusyError`，并在 `control/message.ts` 将并发忙碌映射为已在 `error-handler.ts:192` 注册的 HTTP 409 `PublicSessionExecutionBusyError` | `packages/opencorvus/src/session/prompt/admission.ts`, `packages/opencorvus/src/control/message.ts` |
| **EY-05** | P1 · Bug / 安全 | `POST /channel/attachment` 拼接未净化 `path.extname(filename)` 导致 `?`/`*`/NUL/260 字符后缀触发 HTTP 500，并在 Windows 写入隐藏 NTFS Alternate Data Stream（ADS，备用数据流）`:hiddenstream` | 在 `channel/attachment.ts` 的 `suffix()` 对扩展名实施 `/^\.[A-Za-z0-9]{1,16}$/` 白名单（否则按 MIME 回退）并在 `ChannelAttachment.Input.shape.filename` 拦截控制字符、NUL 与冒号 | `packages/opencorvus/src/channel/attachment.ts` |
| **EY-06** | P2 · Bug | `validateChannelDestination()` 在传入 `reply_to` 时跳过 `thread` 校验，且完全未校验 Discord `channel` | 同时校验 `input.thread` 与可选 `input.reply_to`，并在 `case "discord":` 增加雪花 ID 校验 `parseDiscordChannelId(input.channel)` | `packages/channel-config/src/address.ts` |
| **EY-07** | P2 · Bug | `POST /channel/delivery`（`kind: "mirror"`）允许为已物理墓碑删除的会话/任务入队投递 | 在 `channel/ingress/delivery.ts` 查询条件补齐 `sessionNotDeletedSql(SessionTable.id)` | `packages/opencorvus/src/channel/ingress/delivery.ts` |
| **EY-08** | P2 · Bug | `POST /gateway/control/action` 传入带首尾空白的 `create_task.request_id` 或同时传入 `fork_session` 的 `messageID` + `throughMessageID` 触发未捕获 HTTP 500 | 在 `panel/capability.ts` 裁剪并校验 `create_task.request_id` 与 `fork_session` 互斥边界，并在 `session/fork-session.ts` 抛出结构化 HTTP 400 错误 | `packages/opencorvus/src/panel/capability.ts`, `packages/opencorvus/src/session/fork-session.ts` |
| **EY-10** | P2 · 矛盾 | `/channel/message`、`/gateway/channel/:platform/message` 与 `/task/:taskID/session/:sessionID/operator-steer` 未调用 `resolveIdempotentRequestID`，放行冲突幂等头 | 在三条路由统一调用 `resolveIdempotentRequestID(c, input.request_id)` 对齐幂等头与正文键冲突校验（`continuous-goal` 正文 schema 可选化涉及 `openapi.json` 另行同步） | `packages/opencorvus/src/server/routes/channel.ts`, `packages/opencorvus/src/server/routes/gateway.ts`, `packages/opencorvus/src/server/routes/orchestrator-control.ts` |
| **EY-11** | P3 · 矛盾 | `PATCH /mailbox/:messageID` 对已终态删除的邮箱项返回 `200 { changed: false }` | 在 `engine/mailbox.ts` 的 `acknowledgeMailboxItem()` 检测 `state?.deletedAt !== undefined` 时抛出 `MailboxItemNotFoundError`（HTTP 404） | `packages/opencorvus/src/engine/mailbox.ts` |
| **EY-12** | P3 · 历史债 / Bug | 删除项目后残留不可达的 `channel_delivery` 行；`/gateway/control/action` 前置原始 JSON 克隆旁路绕过媒体类型与重复键校验 | 在 `project/delete.ts` 的 `deleteProjectRows()` 联动清理 `ChannelDeliveryTable` 与 `ChannelDeliveryRejectionTable`；移除 `server/routes/gateway.ts` 中多余的原始 JSON 预读中间件，交由已验证路由统一校验 | `packages/opencorvus/src/project/delete.ts`, `packages/opencorvus/src/server/routes/gateway.ts` |
| **EZ-01** | P1 · Bug | 磁盘上删除已挂载 Skill 后，`/skill/mounts`、`/expert-squad/capabilities` 报错，`/expert-squad/catalog` 返回 HTTP 500 `UnknownError`，且 `PATCH /skill/mount (override: null)` 清理也被自锁阻断 | `skill/mounts.ts` 的 `setOverride` 仅校验补丁后的候选配置，`mountDefaultSkillToSquad` 允许 `override: null` 不依赖磁盘现存文件即可清理；`expert-squad/prompt-profile-resolver/skills.ts` 统一抛出类型化 `SkillMountReferenceError` 取代裸 `Error` | `packages/opencorvus/src/skill/mounts.ts`, `packages/opencorvus/src/expert-squad/prompt-profile-resolver/skills.ts` |
| **EZ-02** | P1 · Bug / 安全对齐 | `POST /skill/import-file` 未拦截 Unix 符号链接 ZIP 条目（返回 200），控制字符崩溃 HTTP 500，写入 Windows 保留名 `CON.txt` 破坏后续读取 | 在 `util/bounded-zip.ts` 抽取单一共享 ZIP 条目安全校验器（Unix 模式防符号链接/特殊设备、拦截 ASCII 控制字符、经 `classifyEntryBasename` 拒绝 Windows 保留名），供 Skill 与 Expert Squad 导入器共同复用 | `packages/opencorvus/src/util/bounded-zip.ts`, `packages/opencorvus/src/skill/manager-bundles.ts`, `packages/opencorvus/src/expert-squad/package-archive-input.ts` |
| **EZ-03** | P2 · Bug | `POST /file/upload` 在 `targetDir` 含 NUL 字节时崩溃 HTTP 500 `UnknownError` | 在 `file/index.ts` 进入 `isPathAllowed` 前执行统一路径/NUL 字节校验，返回结构化 HTTP 400 `UploadInvalidTargetError` | `packages/opencorvus/src/file/index.ts` |
| **EZ-04** | P2 · 矛盾 | `DELETE /global/providers/:id` 允许删除被 `paused` 定时任务绑定的服务商，导致凭据残留且任务永久无法恢复 | 在 `provider/removal.ts` 统一 `blockingActiveAutomationsForProviderRemoval` 与 `anotherScopeStillUsesProvider` 口径，对所有未墓碑删除的定时任务（含 `active` 与 `paused`）均阻断删除 | `packages/opencorvus/src/provider/removal.ts` |
| **EZ-05 & EZ-12** | P2 + P3 · 矛盾 / Bug | 非 Git 目录下的 `.ignore`/`.rgignore` 被 `GET /file` 忽略；`GET /file` 列出的越界符号链接/联接点无法通过 `DELETE /file/item` 删除 | `file/paths.ts` 仅将 `.gitignore` 与 `<gitDir>/info/exclude` 门控在 `Project.isGitRepo(...)` 下，始终加载 `.ignore`/`.rgignore`；`action === "delete"` 校验父目录边界与路径语法后先 `lstat`，允许直接解除末端越界符号链接 | `packages/opencorvus/src/file/paths.ts` |
| **EZ-06 & EZ-07** | P2 + P2 · 矛盾 / 历史债 | `POST /expert-squad/release-payload` 与 `POST /api/v1/notes` 未纳入 `PROJECT_REGISTRATION_ROUTE_KEYS`，导致未注册项目卸载失败或写笔记 404（同时存在死条目 `POST /skill/import-folder` 与漏列 `oauth/cancel`） | 在 `server/project-route-context.ts` 将 `POST /expert-squad/release-payload` 与 `POST /api/v1/notes` 纳入 `PROJECT_REGISTRATION_ROUTE_KEYS`（将持久化模式收窄至 `PATCH`/`DELETE /api/v1/notes/:id`），删除死条目并补齐 `oauth/cancel` | `packages/opencorvus/src/server/project-route-context.ts` |
| **EZ-08** | P2 · 割裂 | JS SDK `routeAcceptsOptionalProjectDirectory` 漏列 21 条在 OpenAPI 声明 `?directory=` 的全局路由，导致非 ASCII `x-opencorvus-directory` 被静默丢弃 | 同步补齐全部 21 条带可选 `?directory=` 的全局路由至 `@opencorvus-ai/transport-protocol` 与 `@opencorvus-ai/sdk` 的 `route-policy.ts` | `packages/transport-protocol/src/route-policy.ts`, `packages/sdk/js/src/route-policy.ts` |
| **EZ-10** | P3 · Bug | Expert Squad 目录游标接受尾随垃圾字符（`<cursor>!!!`）与越界偏移量 `999999` | 在 `expert-squad/catalog-cursor.ts` 强制 `/^[A-Za-z0-9_-]+$/` 严格 base64url、规范重编码一致性校验及 `offset < totalCount` 边界 | `packages/opencorvus/src/expert-squad/catalog-cursor.ts` |
| **EZ-11** | P3 · Bug | Multica 集成硬编码 `os.homedir()`，忽略 `OPENCORVUS_HOME` 隔离 | 在 `expert-squad/multica/operations.ts` 优先解析 `OPENCORVUS_HOME` / 环境隔离主目录 | `packages/opencorvus/src/expert-squad/multica/operations.ts` |
| **EZ-13** | P3 · 割裂 | 只读 CLI `debug` 子命令（`config`/`skill`/`file`/`ripgrep`）以完整 `"runtime"` 启动全部后台服务导致 10s+ 延迟 | 将 4 组只读 `debug` 子命令切至 `"identity"`（`{ persistRegistration: false }`）对齐 `debug/snapshot.ts` 与 `cli/cmd/config.ts` | `packages/opencorvus/src/cli/cmd/debug/config.ts`, `skill.ts`, `file.ts`, `ripgrep.ts` |
| **EZ-14** | P3 · 校验缺口 | `POST /config/proxy/test` 接受未知顶层字段 | 为 `NetworkProxyTestRequest` 增加 `.strict()` | `packages/opencorvus/src/server/routes/config.ts` |

### 2.3 Wave 196 — Overlay 桌面界面 `[CLEAN / ZERO-i18n]` 根因修复（15 项，含 6/6 全部 High 级界面缺陷）

| 编号 | 级别 / 类别 | 现象与根因 | 零 i18n 冲突单一事实来源方案 | 触及文件 |
|---|---|---|---|---|
| **FA-01** | High · Bug / 矛盾 | 后端离线时点击 `ConnectionBanner -> Set up`，因 `NetworkPanel` 懒加载分块请求离线后端而崩溃显示"Could not display this settings page"，彻底锁死服务器地址配置入口 | 在 `ConfigPanels.tsx` 静态导入 `NetworkPanel`，保证离线恢复入口始终内嵌可用 | `packages/overlay/src/components/ConfigPanels.tsx` |
| **FA-02** | High · Bug / A11y | 展开后的 Mailbox 卡片虽预留了两列操作位，但未悬停时 `.mailbox-item__actions` 仍为 `opacity: 0; pointer-events: none`，不可见且无法直接点击 | 在 `mailbox.css` 将 `.mailbox-item[data-expanded] .mailbox-item__actions` 与 `.mailbox-item:focus-within .mailbox-item__actions` 纳入可见可点击状态 | `packages/overlay/src/styles/surfaces/mailbox.css` |
| **FA-03** | High · 矛盾 / A11y | 新建 Mission 弹窗禁用提交按钮但将唯一前提提示置于滚动表单最底部折线外（且 disabled 按钮 `title` 不可达） | 在 `MissionCreateDialog.tsx` 将 `prerequisiteMessage()` 固定渲染在紧邻底栏的非滚动状态位，保证视口折线内始终清晰可见 | `packages/overlay/src/components/MissionCreateDialog.tsx`, `packages/overlay/src/styles/surfaces/mission-board.02-create-dialog.css`（如洁净） |
| **FA-04** | Medium · Bug / 矛盾 | 离线态 Missions Board 仍启用主操作 `+ Create Mission`；离线态 Mailbox 仍启用搜索切换钮 | 在 `MissionBoard.tsx` 对 `+ Create Mission` 叠加 `|| backendOffline()` 禁用门控，在 `MailboxPanel.tsx` 对 `mailbox-search-toggle` 叠加 `!appStore.connected` 禁用门控 | `packages/overlay/src/components/MissionBoard.tsx`, `packages/overlay/src/components/MailboxPanel.tsx` |
| **FA-05** | Medium · 割裂 / A11y | Memory & Context 项目选择器把碰撞后缀 `<bdi aria-hidden="true">` 漂浮在输入框外，且下拉项对非碰撞项目暴露全黑原始绝对路径 | 在 `ProjectMemorySection.tsx` 与 `settings.03-memory-knowledge.css` 统一使用 `projectNameWithDirectoryHint` 与 `projectDirectoryLabel`，移除外部 `<bdi>`（`select-control.css` 当前在主工作区脏列表内，本次不改） | `packages/overlay/src/components/settings/ProjectMemorySection.tsx`, `packages/overlay/src/styles/surfaces/settings.03-memory-knowledge.css` |
| **FA-07** | Medium · 排版割裂 | MCP Connections 把导航按钮塞入 `SettingsGroup.description` 且 `.s-section-head` 居中对齐，挤压说明文案并在半空悬停操作按钮 | 在 `McpServers.tsx` 将 `.mcp-assignment-navigation` 移入 `SettingsGroup` 子内容区顶部独立条，并在 `settings.01-primitives.css` 将 `.s-section-head` 对齐至 `flex-start` | `packages/overlay/src/components/settings/McpServers.tsx`, `packages/overlay/src/styles/surfaces/settings.01-primitives.css` |
| **FA-08** | Medium · 矛盾 | 关闭态 `ComboboxControl` 按 `Escape` 回退修改文本时未调用 `preventDefault()`/`stopPropagation()`，导致整个 Settings 弹层被连带关闭 | 在 `ComboboxControl.tsx` 回退已修改输入文本时消费 `Escape` 事件（`preventDefault` + `stopPropagation`），避免穿透关闭外层设置对话框 | `packages/overlay/src/components/ui/ComboboxControl.tsx` |
| **FA-09** | Low · 信息冗余 | Mailbox 系统事件卡片重复展示同一任务标题 3 次（第 440 行漏掉第 464 行已有的 `taskTitle !== subject` 守卫） | 在 `MailboxPanel.tsx:440` 增加 `item().taskTitle && item().taskTitle !== item().subject` 守卫 | `packages/overlay/src/components/MailboxPanel.tsx` |
| **FA-10** | Low · 遮挡 | 侧栏展开时底部浮动 Status HUD 遮挡 Missions Board 底部卡片操作与看板横向滚动条 | 在 `mission-board.01-board.css` 为 `.mission-board__lanes` 预留底部状态条净空内边距 | `packages/overlay/src/styles/surfaces/mission-board.01-board.css` |
| **FB-01** | High · Bug | `1024×700 @ 125%` 下 `.chat-input` 第 323 行重复声明 `min-height: 0` 覆盖第 314 行 `min-height: var(--chat-composer-min-height)`，导致输入框塌缩且底栏直接画在浮动 Status HUD 上 | 在 `composer.01-input.css` 移除矛盾的 `min-height: 0` 覆写并将 `.chat-input` 设为 `flex: 0 0 auto`，使外层 `.chat-composer-stack` 干净滚动 | `packages/overlay/src/styles/surfaces/composer.01-input.css` |
| **FB-02** | High · Bug | 无显式 `width`/`height` 的纯 `viewBox` SVG（`960×540`）在 `ImagePreviewHost` 灯箱被 Chromium 退化为 `267×150 px` 邮票尺寸 | 在 `image-preview-model.tsx` 解析 SVG 根元素 `viewBox` 作为固有尺寸单一真源（同步修复尺寸徽章与 100%/自适应缩放） | `packages/overlay/src/components/image-preview-model.tsx` |
| **FB-03** | High · 矛盾 | 紧凑单栏右侧停靠栏模式下 `Expand panel / Restore panel width` 按钮仍可见且点击 0px 无变化；缩放变更未同步重算停靠栏宽度 | 在 `layout.ts` 暴露响应式 `rightDockCompactSingle`，在 `right-dock/views.tsx` 于紧凑单栏态隐藏无效的 `[data-ui="right-dock-expand"]`，并在 `overlay-state.tsx` 缩放变更时同步调用 `renderRightDockWidth()` 与 `renderRsiDockWidth()` | `packages/overlay/src/app/layout.ts`, `packages/overlay/src/components/right-dock/views.tsx`, `packages/overlay/src/app/overlay-state.tsx` |
| **FB-04** | Medium · 割裂 | Markdown 文件编辑器同时展示两个图标相同的目录大纲按钮（`Document outline` 与 `Contents`），且从顶栏点击会强切 `preview -> split`，在 `1024×700 @ 125%` 挤压正文仅剩 1.5 行 | 收口为单一顶栏大纲按钮，在 `preview` 模式下直接滚动预览标题不强切分栏，并移除 `FileEditorPane.tsx` 中重复的 `Contents` 按钮行 | `packages/overlay/src/components/FileEditorPane.tsx`, `packages/overlay/src/components/FileEditorPane.preview-navigation.ts`, `packages/overlay/src/components/FileEditorPane.header.tsx` |
| **FB-05** | Medium · 布局挤压 | 仅有 2 个变更文件时，Git Review 仍展示 18 行筛选与状态头（含 `Deleted 0`），占满 84% 高度 | 在 `file-changes-model.tsx` 与 `FileChangesView.tsx` 仅在变更条目数 `> 4`（或存在激活筛选）时展开完整筛选栏，并隐藏计数为 0 的状态筛选胶囊 | `packages/overlay/src/components/file-changes-model.tsx`, `packages/overlay/src/components/FileChangesView.tsx` |
| **FB-06** | Medium · Bug | Cytoscape Network Artifact 在自上而下 `breadthfirst` 布局中把根节点标签画在出边路径正中且边标签背景未完全不透明，箭头直接穿透文字 | 在 `NetworkArtifact.tsx` 将无入边 `breadthfirst` 根节点标签置于节点上方（`text-valign: "top"`），并为边标签设置全不透明背景与内边距隔离 | `packages/overlay/src/components/interactive-artifact/NetworkArtifact.tsx` |

### 2.4 明确顺延项（5 项，零冲突留待并发兄弟提交落定或上游升级）

- **`EZ-09`（P2）**：`server/routes/squad-route-operations.ts` 当前处于主工作区并发兄弟未提交修改清单内。
- **`FA-06`（Medium）**：`usage.01-overview.css`、`usage.04-activity.css` 与 `usage-charts.tsx` 均处于主工作区并发兄弟未提交修改清单内。
- **`FB-07`（Medium）**：`file/replace-plan.ts` 处于并发修改区域。
- **`FB-08a`（Low）**：第三方依赖 `mermaid@11.16.1` 内部 `positionEdgeLabel` 首次测量控制台噪音（二次布局已自愈，留待 Mermaid 上游升级）。
- **`FB-08b`（Low）**：`messages.06-artifact-shell.css` 涉及跨产物样式规范调整与兄弟并发文件。

## 3. 验证与交付计划

1. **后端与纯逻辑正向契约测试**：
   - `packages/opencorvus/test/round41-worktree-slices-ey-ez-remediation.test.ts`（覆盖 Wave 195 全部 24 项真实运行路径正向契约）。
   - `packages/overlay/test/round41-fa-fb-contracts.test.ts`（仅纯 TypeScript 逻辑，覆盖 SVG `viewBox` 尺寸解析、目录消歧、网络图节点标签位置与精简筛选阈值；零 DOM/UI 自动化测试）。
2. **静态门禁与构建**：`packages/opencorvus` 与 `packages/overlay` `typecheck`、`check:i18n`、`check:css-tokens`、`check:module-topology`、`check:architecture-index`、`check:control-lease-owners`、`api:routes-check`、`docs:check` 及 `packages/overlay build`。
3. **可见有头 Chromium 实机视觉复核（端口 `19815` / `19825`）**：复用 `%TEMP%\oc-r41-fa` 与 `%TEMP%\oc-r41-fb` 实机夹具，通过 Windows Node.js Playwright（`headless: false`，`deviceScaleFactor: 1`）逐项捕获修复后界面原图并人工高分辨率逐图审阅。
4. **交付闭环**：回填交付台账，洁净合入 `D:\myhexin-local\opencorvus` 复跑测试与门禁，按 Wave 195 / Wave 196 / Spec 精确提交、`git fetch && git merge origin/main` 经完整 `.husky/pre-push` 推送至 `origin/main`，最后清理临时工作树 `D:\myhexin-local\opencorvus-wt-r41-ey-fb` 与 `%TEMP%\oc-r41-*`。

## 4. 交付与验证台账

- **主分支提交记录（从主工作目录 `D:\myhexin-local\opencorvus` 精确路径提交，零混入并发兄弟未提交改动）**：
  - **Wave 195（后端、协议、工具链与 SDK）**：`ed3a57b9b` — `fix(opencorvus,channel-config,sdk): remediate Round 41 Wave 195 Astra findings (EY-01..EY-12, EZ-01..EZ-08, EZ-10..EZ-13)`（35 文件，`+721/-139`）。
    - 与主线 `e44357080..d4945fb85` 增量对账结论：`EY-01` 严格十进制查询解析（`channel/ingress/schema.ts`）、`EZ-03` 上传路径校验（`file/index.ts`）、`EZ-14` `NetworkProxyTestRequest.strict()`（`server/routes/config.ts`）、`EY-09` 全量 `VALUE=DATE` 拒绝（`scheduler/recurrence.ts`）与 `EZ-07` `/api/v1/notes` 统一 `PersistedProjectContext` 已在主线收敛，均保留主线单一事实来源并在正向测试中共同验收；本提交落地其余全部 20+ 项净增后端/协议/SDK 根因修复及 `openapi.json` `create_task.request_id` 长度约束同步。
  - **Wave 196（Overlay 桌面界面零 i18n 冲突优化）**：`c5a39ae18` — `fix(overlay): remediate Round 41 Wave 196 desktop UI Astra findings (FA-01..FA-05, FA-07..FA-08, FA-10, FB-01..FB-06)`（25 文件，`+314/-106`）。
    - 其中 `FA-09`（Mailbox `taskTitle !== subject` 守卫）已在主线 `d4945fb85` 合入，本提交保留并落地全部其余 14 项净增界面修复（含在实机有头复核中发现并根治的 `ProjectMemorySection.tsx` 缺失字典键 `task.project.unknown` 替换及 `NetworkArtifact.tsx` 基于布局后邻居几何位置的 `syncNodeLabelPlacement` 顶层标签自动上置）。
- **正向契约测试与静态门禁实测结果**：
  - `packages/opencorvus/test/round41-worktree-slices-ey-ez-remediation.test.ts`：**11 / 11 通过**（53 `expect()`，含 `EY-01` 跨项目 `?projectID=` 404 隔离、`EY-02`/`EY-09` 不可能日期规则 `< 50ms` 拒收与 `< 100` 年份及 DST 间隙校验、`EY-03` 钉钉 `?access_token` 放行与元数据主机 `169.254.169.254` 拦截、`EY-04` 统一 `BusyError`、`EY-05` 附件扩展名白名单消除 Windows NTFS ADS、`EY-06` `thread`/`reply_to` 与 Discord 雪花校验、`EY-08` `create_task.request_id` 空白 400、`EY-10` 冲突 `Idempotency-Key` 400、`EY-12` 项目删除清理 `channel_delivery`、`EZ-01` 磁盘缺失已挂载 Skill 仍可 `override: null` 恢复、`EZ-02` 共享 `bounded-zip` 拦截符号链接/控制字符/Windows 保留名、`EZ-03`/`EZ-05`/`EZ-12` 非 Git `.ignore` 与末端越界符号链接解除、`EZ-06`/`EZ-08`/`EZ-10` 路由注册策略/21 条可选目录路由/严格游标校验、`EZ-14` 未知字段 400）。
  - `packages/overlay/test/round41-fa-fb-contracts.test.ts` + `review-viewed.test.ts` + `round9-wave120-af-contracts.test.ts`：**18 / 18 通过**（75 `expect()`，纯 TypeScript 契约，零 DOM/UI 自动化测试）。
  - 静态门禁全绿（隔离工作树 + 主工作区双验）：
    - `check:module-topology`：**通过**（2,171 模块，13,148 静态边，0 静态循环，0 服务端循环）
    - `check:control-lease-owners`：**通过**（21 owners，23 acquire sites）
    - `packages/overlay check:i18n`：**通过**（2 locales，6,109 top-level keys）
    - `packages/overlay check:css-tokens`：**通过**（15,941 引用，296 全局 token 无环，138 样式表与 999 TS/TSX 达标）
    - `typecheck`：**通过**（`packages/opencorvus`、`packages/overlay`、`packages/channel-config`、`packages/transport-protocol`、`packages/sdk/js` 全 0 错误）
    - `packages/overlay build` + `check:renderer-surface`：**通过**（1 assignment，1 declared global）
    - 隔离工作树纯净基线 `api:routes-check`（73 文件 14 流）与 `docs:check`（487 ops，29 groups）：**均通过**。
- **可见有头 Chromium 高分辨率人工视觉复核台账（Windows Node.js Playwright，`headless: false`，`deviceScaleFactor: 1`，专用端口 `19815`，0 `pageerror`，0 非预期控制台错误）**：
  - `v-fa01-offline-network.png`（`FA-01`）：后端停止离线态下点击 `ConnectionBanner -> Set up` 完整渲染 `Network` 设置页（Server URL / Username / Password / Save / Proxy），无 ErrorBoundary 崩溃。
  - `v-fa02-fa09-mailbox-expanded.png`（`FA-02` + `FA-09`）：展开态 Mailbox 卡片无悬停时操作按钮 `opacity: 1; pointer-events: auto` 直接可见可点，且任务标题去重无 3 次重复。
  - `v-fa03-mission-create-footer.png`（`FA-03`）：`1024×700 @ 125%` 新建 Mission 弹窗非滚动底栏固定展示 `"Select a work type to load compatible expert squads."`，清晰位于视口折线内。
  - `v-fa04-offline-missions.png` / `v-fa04-offline-mailbox.png`（`FA-04`）：离线态 `+ Create Mission` 与 `mailbox-search-toggle` 均明确禁用（`disabled: true`）。
  - `v-fa05-memory-picker.png`（`FA-05`）：Memory & Context 项目选择器输入框内展示 `core · east`、零外部漂浮 `<bdi>`，下拉项呈现精简灰色父路径，修复后 0 `MissingI18nKeyError`。
  - `v-fa07-mcp-header.png`（`FA-07`）：`1024×700 @ 125%` MCP Connections 顶栏 `flex-start` 对齐不挤压文案，`Open Code assignments` / `Open Work assignments` 独立整行呈现于正文顶部。
  - `v-fa08-combobox-escape.png`（`FA-08`）：编辑项目选择器为 `core · eastXYZ` 后按一次 `Escape`，列表关闭并回退至 `core · east`，Settings 弹层保持开启。
  - `v-fa10-missions-board-bottom.png`（`FA-10`）：Missions Board 滚至底部时末张卡片操作钮与底边完全位于浮动 Status HUD 上方，零遮挡。
  - `v-fb01-composer-1024-125.png`（`FB-01`）：`1024×700 @ 125%` 下 `.chat-input` 保持 `flex-shrink: 0` 与 `min-height`（实测 `138px`），与底部浮动 Status HUD 零重叠。
  - `v-fb02-svg-lightbox-960x540.png`（`FB-02`）：无显式宽高纯 `viewBox` SVG（`diagram.svg`）在 `ImagePreviewHost` 灯箱完整显示 `960 × 540 px` 与 `100%` 缩放，全尺寸锐利渲染。
  - `v-fb03-compact-single-pane.png`（`FB-03`）：`1280×800 @ 125%` 紧凑单栏右停靠栏彻底隐藏无效 `[data-ui="right-dock-expand"]` 按钮，仅在双栏宽屏显示。
  - `v-fb04-md-outline-open.png`（`FB-04`）：`1024×700 @ 125%` `notes.md` 消除工具栏重复 `Contents` 按钮，单顶栏大纲按钮直接于 `Preview` 模式展开分层目录而不强切 `Split`。
  - `v-fb05-review-2files.png`（`FB-05`）：2 文件 Git Review 隐藏搜索筛选栏与 `Deleted 0` 胶囊（仅示 `All 3 | Modified 2 | Added 1`），`1440×900` 视口直接呈现代码差异 hunk。
  - `v-fb06-network-labels.png`（`FB-06`）：Cytoscape `Service Dependency Graph (Network)` 中 `Stream Router` 根节点标签位于蓝圆正上方、全部 5 条边标签位于不透明白色胶囊内、全部 5 个底层节点标签位于圆下，零箭头穿字。
- **隔离清理**：主分支推送通过全部 `.husky/pre-push` 钩子并核验祖先链后，清理临时工作树 `D:\myhexin-local\opencorvus-wt-r41-ey-fb` 及临时夹具 `%TEMP%\oc-r41-{ey,ez,fa,fb}`，确认 `19811`–`19815` / `19821`–`19825` 零残留监听且主工作目录保留全部兄弟未提交改动。
