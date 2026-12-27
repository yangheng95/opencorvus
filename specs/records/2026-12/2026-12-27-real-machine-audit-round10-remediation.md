# Round 10 实机深度审计与源码优化记录（Slices AK–AN）

> 日期：2026-12-27
> 状态：已完成（7 项确认缺陷已完成源码根治、聚焦正向单测、全套静态/拓扑/死代码门禁与中文浅色 + 英文深色 11 张可见有头 Chromium 实机验收，提交 `3cd8e469e`；`R10-04` 已通过源码与列宽算术取证归档为上游 Windows PowerShell 5.1 `PSReadLine 2.0.0` 外部限制）
> 审计来源：Astra（`gpt-6.3-astra`，`xhigh`，对源码仓库严格只读，隔离端口 `17880`，真实 DeepSeek V4.1 Flash 推理，224 张原分辨率可见浏览器截图）
> 关联前序记录：[Round 9 实机审计与源码优化记录](2026-12-27-real-machine-audit-round9-remediation.md)

## Recall

### 1. 用户原始要求
- 继续指挥 Astra 实机测试 OpenCorvus Harness 中的破碎感、矛盾感与历史债，并根据调查与裁决直接对源码进行根治优化。

### 2. 验收指标与硬约束
- 遵循仓库根 `AGENTS.md`：
  - 先核验源码、证据截图与共享工作区冲突，再落盘方案并修改源码。
  - 修复真实根因、保持单一事实来源（Single Source of Truth），禁止 fallback（后备路径）、旧协议兼容层、影子状态、显式 `any` 或 TypeScript（TS）抑制注释；不以伪补丁遮蔽上游外部缺陷。
  - 涉及跨面权限投影（`R10-01`）与命令错误契约（`R10-08`）必须完成横向审计，覆盖全部调用点与消费端。
  - 所有产品界面保持中英双语（`zh-CN` / `en-US`）完整国际化（Internationalization，i18n）一致性；对多方共改的 i18n 文件按精确增量提交，不混入无关工作区改动。
  - 非 UI（User Interface，用户界面）修复与状态迁移逻辑提供聚焦的正向契约单元测试，禁止新增、修改或运行任何 UI/DOM（Document Object Model，文档对象模型）自动化测试。
  - UI 验收必须启动隔离服务端，以 Node.js Playwright 打开可见有头 Chromium（`headless: false`）覆盖中文浅色（`1440×900`）与英文深色（`1280×720`），并人工逐张核查截图。
  - 严禁触碰无关脏文件，禁用 `--no-verify`、`git reset`、`git clean`、`git rebase` 与 `git push --force`，完成后拉取合并并自动推送至 `origin/main`。

### 3. 已读资料与实机审计证据
- Astra Round 10 完整审计报告（覆盖 Slices AK–AN：Settings 记忆/用量/网络/日志、专家团/技能/MCP/通道、文件树 CRUD/外部冲突 Compare/HTML 预览/`diagram@1`+`code@1` 产物、自定义斜杠命令/`/compact`/检查点回退/终端 PTY/浏览器预览/断线冷重启，224 张原分辨率 PNG 截图，164 条链接全部验证，端口 `17880` 0 监听残留）。
- 已人工复核 Astra 原始缺陷截图：`archify-off-plus.png`（`R10-01`）、`term-wide-confirm.png`（`R10-04`）、`en-browser.png`（`R10-07`）、`new-compact-error.png`（`R10-08`）。
- 已读取源码与测试：
  - `packages/overlay/src/app/expert-catalog.ts`、`packages/overlay/src/app/OverlayRoot.tsx`、`packages/overlay/src/app/overlay-state.tsx`、`packages/overlay/src/services/composer-expert-squad-catalog.ts`、`packages/overlay/src/services/expert-squad.ts`、`packages/overlay/src/services/expert-squad-scope.ts`、`packages/overlay/src/services/conversation-capability.ts`、`packages/overlay/src/components/settings/ConversationCapabilityPanel.tsx`、`packages/overlay/src/components/ChatComposer.controller.tsx`
  - `packages/overlay/src/components/settings/skill-market/mcp-add-draft.ts`、`McpServers.tsx`、`mcp-controller.ts`、`PanelFeedback.tsx`、`scope.ts`
  - `packages/overlay/src/utils/document-review.ts`、`packages/overlay/src/components/FileEditorPane.persistence.ts`、`FileEditorPane.comparison.tsx`、`DiffView.hunks.tsx`
  - `packages/overlay/src/components/ui/ArmedConfirmButton.tsx`、`components/settings/memory-context/GlobalPreferencesSection.tsx`、`ProjectMemorySection.tsx`
  - `packages/overlay/src/services/browser-preview.ts`、`packages/overlay/src/components/BrowserPreviewPanel.stage.tsx`、`BrowserPreviewPanel.tsx`
  - `packages/overlay/src/components/ChatComposer.submission.ts`、`ChatComposer.tsx`、`packages/overlay/src/services/composer-command.ts`、`packages/overlay/src/services/conversation-session.ts`
  - `packages/overlay/src/components/terminal/pane-state.ts`、`pane-session.ts`、`packages/overlay/src/services/pty.ts`、`packages/opencorvus/src/pty/host.ts` 及 `node_modules/@xterm/xterm/lib/xterm.js`

### 4. 横向审计与共享工作区零碰撞核验
- **R10-01 横向审计**：
  - `packages/overlay/src/app/expert-catalog.ts:99` 硬编码 `loadConversationCapability(scope.directory, "chat", authority)`，导致 Work（`productPillar === "work"`）普通对话读取的是 Code（`"chat"`）的技能禁用配置，而非 `/work/capability`。
  - 同时 `updateConversationCapability(...)` 成功后未触发 `markExpertSquadCatalogStale()`；实机复测还暴露出若把失效调用放在 `ConversationCapabilityPanel` 组件内 `if (!owns()) return` 之后，当用户在 1.45 秒 `PATCH /work/capability` 返回前点击“返回应用”导致组件卸载时，目录失效仍会被跳过。因此必须在单一事实来源服务层 `services/conversation-capability.ts` 的 `updateConversationCapability(...)` 中按 `if (isApiAuthorityCurrent(authority)) markExpertSquadCatalogStale()` 触发失效，保证任意调用方与快速退出设置页场景下均即时同步。
- **R10-08 横向审计**：
  - 全仓检索 `chat.compact.unavailable` 与 `chat.compact.model_required` 发现 4 处均抛出普通 `Error`（`ChatComposer.submission.ts:289`、`OverlayRoot.tsx:453`、`conversation-session.ts:410,413`），致使 `ChatComposer.tsx:238` 未识别为 `ComposerCommandError` 而落入通用 `Send failed` 折叠详情。由于 `formatComposerCommandError`（`composer-command.ts:331-335`）对 `code: "unavailable"` 忽略 `rawMessage` 而对 `code: "failed"` 原文透出 `rawMessage`，4 处统一改为 `new ComposerCommandError({ code: "failed", command: "compact", message: t(...) })`。
  - 实机复测同时发现 `ChatComposer.submission.ts:154` 的 `localCommand()` 仅在 `props.onCompactConversation` 存在时才将 `/compact` 识别为本地命令，导致空对话且尚未选择模型时按 Enter 或点发送按钮会被 `!modelAvailable()` 静默拦截。移除该多余前提条件后，空对话输入 `/compact` 无论是否已选模型均能立即给出精确前置提示。
- **R10-04 根因取证**：
  - 检查 `@xterm/xterm` 源码确认 `windowsPty` 仅按 `backend === "conpty" && buildNumber >= 21376` 决策（当前已传 `{ backend: "conpty", buildNumber: 22621 }`，与 Windows build `26300` 走完全相同分支，reflow 与滚动回拉保护均已启用）。
  - 核对截图 `term-wide-confirm.png`：窄栏 48 列下 111 字符提示符折为 3 行，末行光标列 `111 % 48 = 15`，宽栏扩展后 Windows PowerShell 5.1 内置 `PSReadLine 2.0.0` 未随 `WINDOW_BUFFER_SIZE_EVENT` 重算 `_initialX`，首条输入从第 0 行第 15 列（`PS C:\Users\h>`）开始覆盖绘制；回车后的第二条命令重新读取光标列即完全正常。属于上游 Windows PowerShell 5.1 `PSReadLine 2.0.0` + ConPTY 缺陷，且 `pane-session.ts` 存在并行未提交改动；严禁向用户 PTY 注入伪按键补丁，如实归档为上游外部限制。
- **共享工作区零碰撞检查**：
  - 本轮全部 13 个源码修改文件与 1 个新增单元测试文件均为 `clean`（零并行冲突）。
  - `packages/overlay/src/i18n/en-US.json` 与 `zh-CN.json` 存在并行任务的无关改动，Commit 1（`3cd8e469e`）仅对 `HEAD` 精确增量暂存 `browser_preview.web.self_origin_body` 单行词条，完整保留他人工作区改动。

## 缺陷裁决与本轮实施范围

| 编号 | 优先级 | 类别 | 问题摘要 | 本轮处置与文件边界 |
|---|---|---|---|---|
| **R10-01** | P2 | 矛盾感（AL） | Work 读取 Code 的技能启用/禁用配置，且设置页切换后选择器不即时刷新 | **已源码根治（`3cd8e469e`）**：`app/expert-catalog.ts`、`services/composer-expert-squad-catalog.ts`、`services/conversation-capability.ts` |
| **R10-02** | P2 | 破碎感（AL） | 新增 MCP 表单切换 Remote / Local 类型时静默清空未保存的请求头或环境变量行 | **已源码根治（`3cd8e469e`）**：`components/settings/skill-market/mcp-add-draft.ts` |
| **R10-03** | P2 | 破碎感（AM） | 文件冲突 Compare 切换至 `Base → Draft` 或 `Base → Disk` 后返回，已标记 Keep 的 hunk 决策丢失 | **已源码根治（`3cd8e469e`）**：`utils/document-review.ts`、`components/FileEditorPane.persistence.ts` |
| **R10-04** | P2 | 运行故障（AN） | Windows PowerShell 5.1 窄栏折行提示符展开后的首条命令覆盖路径中部 | **已证上游外部限制（不加伪绕行）**：已通过 `@xterm/xterm` 源码与列宽算术（`111 % 48 = 15`）证实为 Windows PowerShell 5.1 `PSReadLine 2.0.0` + ConPTY 未重算 `_initialX` 缺陷 |
| **R10-05** | P3 | 破碎感（AK） | 在记忆条目 / 全局偏好删除二次确认（armed）状态按 Escape 直接关闭整个设置弹窗 | **已源码根治（共享基础组件，`3cd8e469e`）**：`components/ui/ArmedConfirmButton.tsx` |
| **R10-06** | P3 | 矛盾感（AL） | Remote 提交报 `Invalid header name` 后切至 Local 表单，旧远程报错提示仍残留 | **已源码根治（`3cd8e469e`）**：`components/settings/skill-market/McpServers.tsx` |
| **R10-07** | P3 | 矛盾感（AN） | 浏览器预览拒绝嵌入 OpenCorvus 自身源（`self-origin`）时，正文误指责“网站通过安全响应头禁止嵌入” | **已源码根治（`3cd8e469e`）**：`services/browser-preview.ts`、`components/BrowserPreviewPanel.stage.tsx`、`i18n/en-US.json`、`i18n/zh-CN.json` |
| **R10-08** | P3 | 破碎感（AN） | 新对话输入 `/compact` 仅显示通用“发送失败”，将前置条件藏在折叠详情中，且未选模型时会被静默拦截 | **已源码根治（全 4 处调用点 + 本地命令识别，`3cd8e469e`）**：`components/ChatComposer.submission.ts`、`app/OverlayRoot.tsx`、`services/conversation-session.ts` |

## 详细设计

### 1. R10-01：按实际产品支柱加载能力目录并在服务层写回后即时失效刷新
- `packages/overlay/src/app/expert-catalog.ts`：在 `refreshExpertSquads` 中依据 `composerIntent().productPillar === "work" ? "work" : "chat"` 调用 `loadConversationCapability(scope.directory, capabilityExperience, authority)`。
- `packages/overlay/src/services/composer-expert-squad-catalog.ts`：`createComposerReferenceCatalogSnapshotFromSettled` 参数 `chatCapability` 类型扩展为 `PromiseSettledResult<ConversationCapabilitySettings>`，复用同一套 `explicit_disabled` / `policy_denied` / `incompatible` 过滤规则投影当前产品支柱的可用技能。
- `packages/overlay/src/services/conversation-capability.ts`：在 `updateConversationCapability(...)` 收到服务端写回响应后按 `if (isApiAuthorityCurrent(authority)) markExpertSquadCatalogStale()` 触发目录刷新，不受设置页组件卸载中断，使 Work / Code 输入框 `+` 目录立即刷新而无需重新加载页面。

### 2. R10-02 & R10-06：MCP 表单按类型独立保留属性草稿并清理跨类型提交报错
- `packages/overlay/src/components/settings/skill-market/mcp-add-draft.ts`：
  - `McpForm` 增加可选字段 `retainedProperties?: Partial<Record<"remote" | "local", readonly McpProperty[]>>`。
  - 抽出纯函数 `updateMcpFormField(form, field, value)`：当 `field === "type"` 且类型发生切换时，将当前 `form.properties` 存入 `retainedProperties[form.type]`，并将 `properties` 恢复为 `retainedProperties[nextType] ?? []`；Remote 请求头与 Local 环境变量互不覆盖、互不丢失，同时保持 `McpForm.properties` 与 `buildMcpSubmission` 既有契约完全兼容。
- `packages/overlay/src/components/settings/skill-market/McpServers.tsx`：
  - 在类型 `SelectField` 的 `onChange` 中同步清理 `origin === "mcp-add"` 的提交错误通知（`if (notice()?.origin === "mcp-add") setNotice(undefined)`），防止远程校验错误跨类型污染本地命令表单。

### 3. R10-03：文件冲突 Compare 跨模式保留未失效的 Keep 审阅决策
- `packages/overlay/src/utils/document-review.ts`：
  - 新增纯函数 `sameReviewBasis` 与 `restoreModeReview(retained, current)`：校验 `retained` 与 `current` 拥有完全相同的 `{ session, file, authority, loadGeneration, resourceID, baselineRevision, diskRevision, draftRevision, mode }` 以及相同的 `data.before` / `data.after` 且均无降级 `reason` 时，按精确 `{ left, right }` 区间匹配恢复 `kept` hunk 集合。
- `packages/overlay/src/components/FileEditorPane.persistence.ts`：
  - 将单一 `progress` 升级为按 `ComparisonMode` 索引的 `progressByMode`（`Partial<Record<ComparisonMode, DocumentReview>>`）。
  - `review` 通过 `restoreModeReview(progressByMode()[current.mode], current)` 计算，使切换至 `Base → Draft`、`Base → Disk` 后返回 `Disk → Draft` 完整保留已标记 Keep 的 hunk；`changeMode(mode)` 不再清空已保留记录；执行 `replace` 修改草稿后仅更新当前模式并清除其余模式旧快照；`retireComparison()` 清空全部记录。

### 4. R10-05：`ArmedConfirmButton` 处于确认态时按 Escape 就地解除确认
- `packages/overlay/src/components/ui/ArmedConfirmButton.tsx`：
  - 新增 `onKeyDown`：当 `confirm.armed() && !event.defaultPrevented && isPlainEscapeKey(event)` 时调用 `event.preventDefault(); event.stopPropagation(); confirm.disarm()`，保持焦点留在原按钮且不冒泡关闭外层 `ConfigDialogHost` 设置弹窗；非确认态下仍正常向上冒泡并转发外部 `onKeyDown`。一次修复覆盖记忆条目、个人偏好与模型提供商全部 6 处二次确认删除按钮。

### 5. R10-07：Browser Preview 明确区分 `self-origin` 同源限制文案
- `packages/overlay/src/services/browser-preview.ts`：新增纯函数 `webCardReasonMessageKey(blockReason)`，分别映射 `"unreachable"` → `"browser_preview.web.unreachable_body"`、`"self-origin"` → `"browser_preview.web.self_origin_body"`、其余 → `"browser_preview.web.blocked_body"`。
- `packages/overlay/src/components/BrowserPreviewPanel.stage.tsx`：接入 `webCardReasonMessageKey(probe().blockReason)`。
- `packages/overlay/src/i18n/en-US.json` & `zh-CN.json`：对称补齐 `browser_preview.web.self_origin_body`。

### 6. R10-08：`/compact` 前置条件缺失统一抛出 `ComposerCommandError` 且不受模型门禁静默拦截
- 在 `ChatComposer.submission.ts`、`OverlayRoot.tsx` 与 `services/conversation-session.ts` 全部 4 处统一抛出 `new ComposerCommandError({ code: "failed", command: "compact", message: t(...) })`，使 `ChatComposer.tsx` 直接以“命令未能执行 / Command could not run”为标题并将可执行指引原文展示在正文，不再落入通用“发送失败”折叠详情。
- 在 `ChatComposer.submission.ts` 的 `localCommand()` 中移除对 `props.onCompactConversation` 的冗余前提约束，使空对话输入 `/compact` 即使尚未选择模型也能即时触发前置条件提示。

## 验证与验收台账

### 单元测试与静态门禁（全部 Exit 0）
- 聚焦正向契约单元测试：`bun --cwd packages/overlay test test/round10-coherence.test.ts test/round9-wave120-af-contracts.test.ts` — **17/17 PASS**（新增 `packages/overlay/test/round10-coherence.test.ts` 5 项测试 / 18 个断言，回归 `round9-wave120-af-contracts.test.ts` 12 项测试 / 35 个断言）。
- 前端静态与构建门禁：
  - `bun --cwd packages/overlay typecheck` — **PASS**（0 errors）
  - `bun --cwd packages/overlay check:i18n` — **PASS**（`2 locales, 5939 top-level keys`）
  - `bun --cwd packages/overlay check:css-tokens` — **PASS**
  - `bun --cwd packages/overlay build`（`build:vite` + `check:renderer-surface`） — **PASS**（`main-CDtwDZ9X.js`，`1 assignment, 1 declared global`）
- 仓库拓扑与死代码门禁：
  - `bun run check:module-topology` — **PASS**（`0` static / `0` dynamic cycles）
  - `bun run check:package-topology` — **PASS**（`0` cycles）
  - `bun run check:dead-code`（Knip） — **PASS**（`0` dead files / unused exports）
  - `bun run check:architecture-index` — 索引更新后核验通过

### 真实可见 GUI 验收台账（隔离端口 `17881`，全部 11 张截图已人工逐张核查）
- 隔离环境预检：`homeIsolated: true`、`directoryMatch: true`、`providerCount: 231`，`pageErrors: []`，验收结束后端口 `17880` 与 `17881` 均 `0` 监听残留。
- 运行器：Node.js Playwright 1.65.2，可见有头 Chromium（`headless: false`），覆盖 `zh-CN` 浅色（`1440×900`）与 `en-US` 深色（`1280×720`）。

| 验收项 | 状态 | 实机证据与人工截图核查结论 |
|---|---|---|
| R10-01 Work 技能选择器遵循 Work 禁用配置并即时同步 | **PASS** | `01-r10-01-work-skill-disabled-en-dark.png`（英文深色 `1280×720`）：Work 设置页禁用 `archify` 显示 `Explicitly disabled` 后无需刷新页面返回对话，Work 模式下打开 `+` 搜索 `archify` 立即不出现可选项（`hasArchifyInPicker: false`） |
| R10-02 MCP 切换 Remote/Local 保留未保存请求头与环境变量 | **PASS** | `03-r10-02-mcp-headers-preserved-en-dark.png`、`04-r10-02-mcp-env-preserved-en-dark.png`（英文深色 `1280×720`）：`Remote → Local → Remote → Local` 往返后，Remote 请求头（`bad header:` / `r10-header-val`）与 Local 环境变量（`ORION_REGION` / `ap-east`）各自完整独立保留 |
| R10-03 Compare 切至 Base → Draft / Base → Disk 返回后保留 Keep | **PASS** | `07-r10-03-compare-keep-preserved-zh-light.png`（中文浅色 `1440×900`）：`Disk → Draft` 点击“保留我的此块”后，先后往返 `基线 → 草稿` 与 `基线 → 磁盘` 返回 `磁盘 → 草稿`，持续保持 `待决定 0 处` 且“已保留我的此块”保持禁用态 |
| R10-05 记忆/偏好删除确认态按 Escape 就地取消不退出设置 | **PASS** | `05-r10-05-armed-before-esc-zh-light.png`、`06-r10-05-disarmed-in-place-zh-light.png`（中文浅色 `1440×900`）：`Orion R10 Escape Guard` 删除按钮进入红色对勾确认态后按 Escape，设置页保持打开、条目完整保留、按钮回退为垃圾桶并保留焦点环 |
| R10-06 MCP 远程报错切换至 Local 表单后清除旧通知 | **PASS** | `02-r10-06-mcp-remote-error-en-dark.png`、`04-r10-02-mcp-env-preserved-en-dark.png`（英文深色 `1280×720`）：Remote 提交触发 `MCP action failed.` 后切换类型为 Local，旧错误提示立即清除（`noticeClearedOnLocalSwitch: true`） |
| R10-07 Browser Preview 对同源服务地址显示 `self-origin` 真实原因 | **PASS** | `08-r10-07-browser-self-origin-zh-light.png`（中文浅色）、`09-r10-07-browser-self-origin-en-dark.png`（英文深色）：`data-reason="self-origin"`，中英双语均明确说明“不内嵌自身服务地址 / does not embed its own server origin”，不再误指责网站安全响应头 |
| R10-08 空对话执行 `/compact` 直接展示前置条件提示而非发送失败 | **PASS** | `10-r10-08-compact-empty-zh-light.png`（中文浅色）、`11-r10-08-compact-empty-en-dark.png`（英文深色）：标题直接显示“命令未能执行 / Command could not run”，正文直接展示“请在已打开的活跃对话中使用 /compact 压缩上下文。 / Open an active conversation to run /compact.”，无通用“发送失败”与折叠详情 |
| R10-04 Windows PowerShell 5.1 窄栏折行展开首条命令覆盖 | **已证上游外部限制** | 已通过 `@xterm/xterm` 源码与列宽算术（`111 % 48 = 15`）取证，属 PowerShell 5.1 `PSReadLine 2.0.0` + ConPTY 未随 resize 重算 `_initialX` 的上游行为；遵循架构约束不注入 PTY 伪按键补丁 |

## 交付提交

- **源码与单测提交（Commit 1）**：`3cd8e469e` — `fix(overlay): remediate Round 10 coherence defects across capability, MCP, compare, confirm, preview, and compact`（16 个文件，`+271 / -24`，含精确单行双语 i18n 增量）
