# OpenCorvus Harness 第八轮 Astra 实机深度审计（Slices Y–AB，端口 18121–18125，34 项核验项 / 25 项根治）与源码优化交付方案

- **日期**：2026-12-27
- **状态**：已完成（4 路隔离只读 Astra 实机深测确认 32 项缺陷 + 1 项安全加测 `AA-B1` + 1 项 Round 19 已解锁安全项 `BR-13` = **34 项**；本轮完成 **25 项零冲突源码根治**，含 **5 项 P1**、**12 项 P2**、**8 项 P3**；全部正向契约测试、仓库门禁与独立端口 `18125` 可见有头 Chromium 14 张双语双主题复验截图人工逐图核验通过；其余 9 项因并行脏文件碰撞或明确协议/能力扩展范围已登记清晰边界与延后台账）
- **实机取证基线**：`585f9cbf3` → `8c9987cae` → `739397a87` / `8c10cfe24`
- **隔离运行端口**：`18121`（Slice Y）、`18122`（Slice Z）、`18123`（Slice AA）、`18124`（Slice AB）、`18125`（修复后可见有头 Chromium 视觉复验）；全部已完成零监听、零残留进程、零临时目录清理

---

## Recall（用户原始要求、验收指标、硬约束、已读资料与全仓搜索基线）

### 1. 用户原始要求
> `继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`

### 2. 四路独立只读 Astra 实机深测取证总览

执行引擎：主协调器负责架构裁决、全仓源码与调用点核验、人工逐图视觉复核与直接源码优化；4 路独立只读 **Astra**（OpenAI Codex CLI `gpt-6.3-astra`，`model_reasoning_effort = "xhigh"`，`--ephemeral`）在完全隔离的临时 `OPENCORVUS_HOME`、独立临时 Git 仓库与独立回环端口上运行真实后端与可见浏览器，**零仓内写入、零触碰 `7878` 端口与用户数据、零凭据泄露**。

| 切片 | 隔离端口 | 量化实机覆盖与冷重启 | 覆盖子系统 | 确证项 | 并发脏文件/范围延后 | 本轮根治 |
| --- | --- | --- | --- | ---: | --- | --- |
| **Slice Y** | `18121` | 513 HTTP / 2,267 SSE / 1 票据 WebSocket / 18 路真实 `deepseek/deepseek-flash` 流式输入 / 96 条用量对账 / 180 SQLite / 4 次冷重启（0 泄露、0 残留） | 会话执行态投影、浏览器会话归属、权限与沙箱前检、工具草稿晋升事件、浏览器预览 URL 规范化 | **5**（3 P2 / 2 P3） | 0 | **`Y-01`..`Y-05`**（5 项：3 P2 / 2 P3） |
| **Slice Z** | `18122` | 363 HTTP / 18 SSE（374 帧）/ 56 次真实 CLI / 24 次真实 SDK / 34 条 stdio+HTTP MCP 实机协议消息 / 99 SQLite / 5 次冷重启（仅合成凭据、0 残留） | 配置跨层 MCP 合并与脱敏、脱敏配置回写保护、Mission 关闭 409 契约、保留会话删除双发布与内存后台上下文、技能导入错误映射、CLI 参数一致性 | **7**（3 P1 / 3 P2 / 1 P3） | `Z-06`（`server/routes/skill.ts` 并行脏） | **`Z-01`, `Z-02`, `Z-03`, `Z-04`, `Z-05`, `Z-07`**（6 项：**3 P1** / 2 P2 / 1 P3） |
| **Slice AA** | `18123` | Node.js 可见有头 Chromium（`headless: false`），**296 张全视口 PNG**（`en-US` 深色 & `zh-CN` 浅色，`1280×720` & `1440×900`，`90%/100%/110%` 缩放，0 残留） | 核心对话工作台、Side Chat 诊断展开、工作树分支标题栏、长模型名选择器、内置浏览器预览快捷入口、文件资源管理器 Stash 刷新、附件上传边界 | **9 + 1 加测**（2 P1 / 5 P2 / 3 P3） | `AA-05`/`AA-08`（`ChatComposer.submission.ts` 并发轨道与能力边界）、`AA-06`（`@` 文件/目录引用扩展需求）、`AA-07`（`i18n/*.json` 并行脏） | **`AA-01`, `AA-02`, `AA-03`, `AA-04`, `AA-09`, `AA-B1`**（6 项：**2 P1** / 3 P2 / 1 P3） |
| **Slice AB** | `18124` | Node.js 可见有头 Chromium（`headless: false`），**336 张全视口 PNG**（17 个干净设置页签 + RSI + Mission 看板 + 持续目标 + HUD/命令面板，0 残留） | 通用工作/技能库策略同步、MCP/个人偏好 Esc 草稿保留、`Code`/`编程` 术语统一、渠道弹窗固定底栏、更新日志搜索排序 | **11**（5 P2 / 6 P3） | `AB-04`/`AB-08`/`AB-11`（`i18n/*.json` 并行脏）、`AB-10`（`ConfigPanels.tsx` 并行脏） | **`AB-01`, `AB-02`, `AB-03`, `AB-05`, `AB-06`, `AB-07`, `AB-09`**（7 项：4 P2 / 3 P3） |
| **Round 19 解锁** | — | 源码全链路核验 | 浏览器下载目标目录沙箱写权限围栏与 Worker 落盘目录校验 | **1**（1 P1） | 0 | **`BR-13`**（1 项：**1 P1**） |
| **合计** | `18121`–`18125` | **876+ HTTP / 2,641 SSE / 56 CLI / 24 SDK / 279 SQLite / 9 次冷重启 / 632 张审计截图 + 14 张复验截图** | OpenCorvus Harness 全栈实机闭环 | **34 项（6 P1 / 16 P2 / 12 P3）** | 9 项清晰登记延后 | **25 项根治（全部 5+1=6 P1 中的 6 项* / 12 P2 / 7 P3）** |

> *注：本轮核验到的全部 6 项 P1（`Z-01`、`Z-02`、`Z-03`、`BR-13`、`AA-01`、`AA-02`）实现 **100% 清零**；主协调器在动手前通过 `read_file` 人工复核了 19 张原始缺陷主证截图（8 张 Slice AA + 11 张 Slice AB）。

### 3. 共性横向审计与架构裁决（遵循 `AGENTS.md`）

1. **配置跨层组合、公网投影脱敏与回写校验单一事实来源（`Z-01` P1 + `Z-02` P1 + `Z-05` P2）**：
   - 全仓搜索 `mergeDeep` 发现 `config/core.ts:mergeConfigConcatArrays` 与 `config/parse.ts:parseSourceLayer` 两处均对 `mcp` 执行递归深合并，导致全局 `headers`/`environment`/`enabled` 跨作用域泄漏到项目重选的 MCP 端点，且远端/本地类型切换会在 `parseSourceLayer` 拼出混合字段。收敛为单一导出 `mergeLayerValues`：当高层定义完整 MCP 连接（`typeof entry.type === "string"`）时整项替换低层定义，仅对不含 `type` 的纯 `{ enabled: false }` 覆盖保留低层定义。
   - 抽取共享纯函数 `redactCommandArgs` 与 `findRedactedCommandArgIndices` 至零领域依赖的 `util/inline-credential.ts`，由 `config/core.ts` 与 `mcp/discovery-candidate.ts` 共同消费；`config/core.ts` 在 `container === "environment"` 默认遮蔽非 `{env:...}` 模板的字面值（与 `headers` 一致遵循 fail-closed 契约），同时在 `ProviderError` 补强复合凭据键（`PGPASSWORD`、`GITHUB_PAT` 等）与共享 `isSensitiveURLQueryParam` / `urlContainsRedactedSecret`，使 `redactConfigForDiagnostics` 与 `assertNoRedactedSecretsInPatch` 在字段键、MCP `environment`、成对 `command` 参数与 `%3Credacted%3E` URL 凭据组件上完全对称。
2. **执行准备态、保留删除出站事件与 Mission 关闭并发边界（`Y-01` P2 + `Z-03` P1 + `Z-04` P2）**：
   - `session/status.ts` 按 `specs/current/architecture/02-data.md:822-825` 保持内部未发布执行轮次 `occurrence.status === undefined`，新增 `isPreparingOccurrence` 让 `get`/`getExecution`/`list`/`isActive` 在准备窗口期间一致投影 `{ type: "streaming" }`，不再虚报 `idle`。
   - `task-api/retention.ts` 移除 `Database.effect` 中重复的实时 `Bus.publish(Session.Event.Deleted)`，只经由单一事务性 Outbox 发布一次规范事件；`memory/cross-session-coordinator.ts` 将后台任务入口收敛至 `Database.runOutsideContext(...)`，杜绝继承已关闭数据库上下文引发 `Database.immediateTransaction rejected`。
   - `server/routes/mission.ts` 为 `/archive`、`/abort`、`DELETE /:missionID` 统一补全 `409 MissionExecutionClosingError` OpenAPI 联合声明并清理未用导入，`mission/execution-closure.ts` 明确传达持久 `closing` 意图与租约接续状态。
3. **沙箱与边界先检（`Y-02` P2 + `Y-03` P2 + `Y-05` P3 + `BR-13` P1 + `AA-B1` P2）**：
   - `server/routes/browser.ts` 在 `POST /sessions/open` 派发前先调用 `assertActiveProjectSession(sessionID)` 并声明 `404` 响应；`permission/authority-policy.ts` 与 `authority-execution.ts` 在生成 `webfetch` 权限审批选项前复用 `Sandbox.resolvePolicy` + `Sandbox.assertNetworkUrlAllowed` 直接返回类型化拒绝；`browser-use/{browser-receipts,service,worker-entry.action}.ts` 对显式 `destination_dir` 强制执行 `Sandbox.assertFileWriteAllowed` 并在 Worker 校验 `path.dirname(savedPath) === resolvedTargetDir`；`server/routes/attachment.ts` 按 `AttachmentStore.MAX_LOCAL_FILE_ATTACHMENT_BYTES`（50 MiB）在读取前后强制返回 `413`；`browser-preview/url-identity.ts` 无条件拒绝端口 `0`。
4. **前端布局、状态同步、草稿保留与刷新一致性（`AA-01`..`04`/`09`、`AB-01`..`03`/`05`..`07`/`09`）**：
   - 严守共享工作区零碰撞围栏，未改动脏文件 `i18n/*.json` 与 `ConfigPanels.tsx`；对共享修改文件 `dialog.css` 仅精确暂存本轮粘性头/底栏两处 hunk，完整保留并行任务的 `.diff-historical-reader` 未暂存改动。

---

## 分阶段根因修复与交付验收台账

### 1. Phase A：后端、安全、协议与 CLI（13 项，提交 `739397a87`，24 文件）

| 编号 | 级别 | 涉及文件 | 根因修复摘要 |
| --- | --- | --- | --- |
| **Y-01** | P2 | `packages/opencorvus/src/session/status.ts` | 新增 `isPreparingOccurrence`，受理后尚未发布首帧的执行轮次统一投影为 `{ type: "streaming" }`，保持内部 `occurrence.status === undefined`。 |
| **Y-02** | P2 | `packages/opencorvus/src/server/routes/browser.ts` | `POST /sessions/open` 派发前调用 `assertActiveProjectSession(sessionID)` 校验会话存活归属，OpenAPI 补全 `404`。 |
| **Y-03** | P2 | `packages/opencorvus/src/permission/{authority-policy,authority-execution}.ts` | `assertSandboxAllowsPermissionDescriptor` 在提供 `webfetch` 审批选项前调用同一沙箱网络策略检查并直接抛出 `SandboxNetworkDeniedError`。 |
| **Y-04** | P3 | `packages/opencorvus/src/session/{processor-tool-access,processor-tool-batch}.ts` | `pending` 工具草稿晋升为同 ID `running` 时不再额外发射冗余 `PartRemoved` 事件。 |
| **Y-05** | P3 | `packages/opencorvus/src/browser-preview/url-identity.ts` | 无论是否带协议前缀，均无条件拒绝 `url.port === "0"`。 |
| **Z-01** | **P1** | `packages/opencorvus/src/config/{core,parse}.ts` | 抽取共享 `mergeLayerValues`，高层完整 MCP 定义（含 `type`）整项替换低层定义，彻底杜绝跨作用域 `headers`/`environment`/`enabled` 泄漏与类型混拼。 |
| **Z-02** | **P1** | `packages/opencorvus/src/{util/inline-credential,provider/error,config/core,mcp/discovery-candidate}.ts` | 共享单一 `redactCommandArgs` 解析器遮蔽成对/行内敏感 CLI 参数；MCP `environment` 默认遮蔽非 `{env:...}` 字面值；`ProviderError.isCredentialKey` 覆盖 `PGPASSWORD`、`GITHUB_PAT` 等键。 |
| **Z-03** | **P1** | `packages/opencorvus/src/{server/routes/mission,mission/execution-closure}.ts` | `/archive`、`/abort`、`DELETE /:missionID` 409 响应联合声明补全 `MissionExecutionClosingError`，错误文案明确报告持久 `closing` 意图与租约移交。 |
| **Z-04** | P2 | `packages/opencorvus/src/{task-api/retention,memory/cross-session-coordinator}.ts` | 移除保留删除中重复的实时 `Session.Event.Deleted` 发布，仅走单一事务 Outbox；内存协调器后台任务统一包入 `Database.runOutsideContext`。 |
| **Z-05** | P2 | `packages/opencorvus/src/{provider/error,util/inline-credential,config/core}.ts` | 共享 `isSensitiveURLQueryParam` / `urlContainsRedactedSecret` 与 `findRedactedCommandArgIndices`，在 `assertNoRedactedSecretsInPatch` 对称拦截 `%3Credacted%3E` URL 凭据、MCP `environment`、成对 `command` 参数与凭据键占位符。 |
| **Z-07** | P3 | `packages/opencorvus/src/cli/cmd/attach-options.ts` | 为 `url` 选项增加 `alias: ["attach"]`，统一全族 CLI `--attach` 与 `--url`。 |
| **BR-13** | **P1** | `packages/opencorvus/src/browser-use/{browser-receipts,service,worker-entry.action}.ts` | `assertBrowserDownloadDirAllowed` 对显式 `destination_dir` 强制执行 `Sandbox.assertFileWriteAllowed`（`read-only` 全面禁写），Worker 端加验 `path.dirname(savedPath) === resolvedTargetDir`。 |
| **AA-B1** | P2 | `packages/opencorvus/src/server/routes/attachment.ts` | `POST /attachment` 按 `AttachmentStore.MAX_LOCAL_FILE_ATTACHMENT_BYTES`（50 MiB）在读取前后校验上限并返回 HTTP `413` 与 OpenAPI 413 契约。 |

### 2. Phase B：Overlay Web UI（12 项，提交 `8c10cfe24` 13 文件 + 5 份共享落地文件于 `da88e032b` / `8c9987cae`）

| 编号 | 级别 | 涉及文件 | 根因修复摘要 |
| --- | --- | --- | --- |
| **AA-01** | **P1** | `packages/overlay/src/styles/surfaces/side-chat.css` | 约束 `.side-chat-panel > .oc-feedback` 最大高度（`min(42%, calc(280px * var(--ui-scale)))`）与内部滚动，展开报错详情不再把对话与输入框顶出视口。 |
| **AA-02** | **P1** | `packages/overlay/src/styles/surfaces/{header,conversation.04-chat-header}.css` | 标题及标题组改用 `flex: 0 1 auto`，`.session-fork-lineage` 改为 `min-width: 0; flex: 0 8 auto; overflow: hidden`，保障 `1280×720` `110%` 缩放下当前工作树标题稳定可见。 |
| **AA-03** | P2 | `packages/overlay/src/styles/surfaces/composer.03-references.css` | `.model-selector-popover-body` 采用 `grid-template-columns: minmax(0, 1fr)` 并为分组/列表/选项设置 `min-width: 0`，长模型名不再裁掉右侧选中对勾。 |
| **AA-04** | P2 | `packages/overlay/src/{utils/browser-viewport,components/BrowserPreviewPanel.core}.ts`、`test/browser-viewport.test.ts` | 新增 `isSameOriginBrowserUrl`，移除自源 `${currentOrigin}/ui` 快捷项并在快捷按钮与端口发现中过滤同源地址。 |
| **AA-09** | P3 | `packages/overlay/src/components/FileExplorerPanel.listing.ts` | 统一 `refreshActiveDirectoryListings` 与 `refreshFileViews` 为按深度升序 + 父目录存在性判定的 `groupPathsByDepth` 刷新，传递裁剪已消失目录，彻底消除 Stash 后无效 404 与控制台报错。 |
| **AB-01** | P2 | `packages/overlay/src/components/settings/ConversationCapabilityPanel.tsx` | 当技能 `source === "policy_denied"` 时禁用复选框并拦截 `toggleSkill`，杜绝无效重复启用写入。 |
| **AB-02** | P2 | `packages/overlay/src/components/settings/skill-market/{mcp-add-draft.ts,McpServers.tsx}` | 新增 `collapseMcpAddForm()`，新增 MCP 表单按 `Esc` 仅折叠面板并保留作用域内未保存草稿。 |
| **AB-03** | P2 | `packages/overlay/src/components/settings/memory-context/GlobalPreferencesSection.tsx` | 新增 `collapseEditGlobal()`，个人偏好编辑按 `Esc` 折叠并保留脏草稿，重新打开时自动恢复。 |
| **AB-05** | P2 | `packages/overlay/src/{store/dialog.ts,components/settings/ConversationCapabilityPanel.tsx,components/settings/skill-market/McpServers.tsx}` | 将 `experience="chat"` 的导航、标题与跨链接统一至权威 `chat.composer_mode_code`（`Code` / `编程`）。 |
| **AB-06** | P3 | `packages/overlay/src/components/settings/skill-market/InstalledSkills.tsx` | 技能库中被策略拒绝（`policy === "deny"`）的技能旁显红色拒绝徽标并禁用挂载至专家团按钮。 |
| **AB-07** | P3 | `packages/overlay/src/styles/surfaces/dialog.css` | 非全屏弹窗的 `.dialog-header` 与 `.dialog-actions:not(.compact)` 使用 `position: sticky` + `z-index: var(--ui-z-sticky)`，飞书等长表单在 `100%`/`110%` 下底栏保存按钮无需滚动即可见。 |
| **AB-09** | P3 | `packages/overlay/src/{utils/release-notes-search.ts,components/settings/ReleaseNotesPanel.tsx}` | 抽取纯函数 `filterAndRankReleaseNotes`（兼容 `0.3.11` 与 `v0.3.11`），将精确版本命中排在正文提及之前并保持时间序。 |

### 3. 量化验收与真实 GUI 截图复验台账

| 验证项 | 命令 / 环境 | 真实结果 |
| --- | --- | --- |
| **Round 8 后端正向契约套件** | `bun test packages/opencorvus/test/harness-round8-astra-remediation.test.ts` | **13/13 PASS（59 expects）** |
| **安全/配置/合并回归套件** | `round19-authority-security.test.ts`、`round19-br-security-integrity.test.ts`、`round19-bq-lifecycle.test.ts`、`session/habit-guard.test.ts`、`round21-by-coherence.test.ts -t "BY-12"` | **41/41 PASS（195 expects）** |
| **Overlay 纯逻辑非 UI 契约** | `bun test --cwd packages/overlay test/harness-round8-ui-contracts.test.ts test/browser-viewport.test.ts` | **8/8 PASS（29 expects）** |
| **静态与架构门禁** | `packages/opencorvus` & `packages/overlay` `typecheck`（本轮 37 涉及文件 **0 errors**）、`check:module-topology`（2,055 modules / 11,891 static edges / **0/0/0 cycles**）、`check:package-topology`（10 packages / **0 cycles**）、`check:control-lease-owners`（21 owners / 23 sites）、`check:dead-code`（Knip **0 issues**）、`api:routes-check`（70 files / 14 streams）、`docs:check`（478 ops / 29 groups）、`check:i18n`（5,879 keys）、`check:css-tokens`（本轮 CSS **0 errors**）、显式 `any` 与 TS 抑制扫描（**0 命中**） | **全部通过** |
| **可见有头 Chromium 真实视觉复验（端口 `18125`）** | Node.js Playwright `headless: false`，隔离 `OPENCORVUS_HOME` + 隔离 Git 仓库 `repo-r8`，覆盖 `zh-CN` 浅色与 `en-US` 深色、`1280×720` `100%`/`110%` 缩放，主协调器通过 `read_file` 人工逐图复核全部 **14 张复验截图**（`v01-aa01`、`v03-aa02`、`v04-aa03`、`v05-aa04`、`v06-aa09`、`v07-ab01`、`v08-ab06`、`v09-ab02`、`v10-ab03`、`v11-ab05`、`v12-ab05`、`v13-ab07`、`v14-ab07`、`v15-ab09`），`pageErrors: 0`、`consoleErrorCount: 0`、端口 `18125` 清理后 `LISTENING = 0` | **12/12 项视觉复验通过** |

### 4. 并发脏文件与范围边界延后登记（9 项）

- `Z-06`（P2）：`packages/opencorvus/src/server/routes/skill.ts` 当前存在并发任务未提交改动，待合流后统一收敛无效技能压缩包 400 映射。
- `AA-05` / `AA-08`（P2/P3）：`ChatComposer.submission.ts` 属并发轨道改动区域且涉及斜杠命令执行协议对齐，登记后续单独收口。
- `AA-06`（P2）：Web 输入框 `@` 文件/目录引用属新增能力需求，留待统一产品交互设计。
- `AA-07` / `AB-04` / `AB-08` / `AB-11`（P2/P3）：涉及当前并发脏文件 `packages/overlay/src/i18n/{en-US,zh-CN}.json`，严格避让以保护并行翻译交付。
- `AB-10`（P3）：涉及当前并发脏文件 `packages/overlay/src/components/ConfigPanels.tsx`，待并行改动合并后处理。
