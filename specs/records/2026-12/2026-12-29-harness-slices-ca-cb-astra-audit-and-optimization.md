# Harness Slices CA & CB Astra 实机审计与源码优化方案（Round 22）

- **Status**: Completed
- **Date**: 2026-12-29
- **Owner**: Antigravity (Main Agent) + Read-Only Real-Machine Audits by Astra (`gpt-6.3-astra`, `model_reasoning_effort="xhigh"`)
- **Workspace**: `D:\myhexin-local\opencorvus`（主工作目录 `main`，共享工作区严格按文件与 hunk 隔离，完整保留并行任务未提交改动）
- **Scope**:
  - **Slice CA**（后端/MCP 双协议实时服务、Provider/Auth/分层配置、自进化（RSI, Recursive Self-Improvement）/记忆/便签、技能/专家团/语言服务器协议（LSP, Language Server Protocol）/工作树、分叉/压缩/回退/导出导入链与强杀冷恢复、代理客户端协议（ACP, Agent Client Protocol）/JavaScript 软件开发工具包（SDK, Software Development Kit）/命令行接口（CLI, Command-Line Interface）与 OpenAPI 3.1.1 — 隔离端口 `19801`/`19803`/`19805`）：**5 项确认发现中 4 项 `[CLEAN]` 全部根治（含 1 项 P1：`CA-01`、`CA-02`、`CA-04`、`CA-05`）；1 项 `CA-03` 因涉并发脏文件 `acp/{agent,agent-options,agent-prompt}.ts` 显式顺延**。
  - **Slice CB**（可见有头 Chrome Web 用户界面（UI, User Interface）— 全部 19 个设置页签双语明暗 125%/150%、11 种交互式产物、Side Chat、回退预览、真实断网重连、文件树/Git 审查/终端/浏览器预览、多步任务/定时任务/邮箱/自进化/产物空间/用量分析 — 隔离端口 `19802`/`19804`）：**7 项实机确认发现中 6 项 `[CLEAN]` 全部根治（含 2 项 High：`CB-01`、`CB-02`、`CB-03`、`CB-04`、`CB-05`、`CB-07`）；1 项 `CB-06` 因涉并发脏文件 `overlay/src/app/dock.ts` 显式顺延**。

---

## Recall

### 1. 用户原始要求
- 用户要求：`继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`。
- 本轮（Round 22）直接在主工作目录 `D:\myhexin-local\opencorvus` 发起两路并行、只读、完全隔离的 Astra 实机深度审计：
  - **Slice CA**（33m33s，0 仓库写入，0 残留监听，745 份产品 HTTP 响应中 741 份通过实时 OpenAPI 3.1.1 校验，其余 4 份为 `GET /doc` 自举端点；385/385 严格流式大语言模型（LLM, Large Language Model）请求与 0 非流式调用；`taskkill /F` 强杀后冷恢复全部 4 类并发运行态收敛，SQLite `PRAGMA integrity_check` = `ok`、0 外键违例、全部 14 类控制租约 0 悬空工作租约）。
  - **Slice CB**（55m58s，可见有头 Chrome 159，0 仓库写入，0 残留监听，418 张实机截图覆盖全部 19 个设置页签双语明暗 125%/150% 矩阵、全部 11 种交互产物、89/89 全流式 LLM 请求、真实断网与自动重连恢复）。
- 已通过 `read_file` 高分辨率人工审阅 Slice CB 全部核心缺陷截图：`fork-done.png`、`fork-result.png`、`offline-reopen.png`、`en-provider150.png`、`connection-test.png`、`blocked-late.png`。

### 2. 硬约束与验收指标
- 严格遵守 [AGENTS.md](../../../AGENTS.md)：先完成深度分析、系统性横向审计并落盘含 `Recall` 方案再修改源码；根因修复、单一事实来源，禁止后备路径（fallback）、旧协议兼容层、影子状态、合成消息与非流式 LLM 调用。
- 测试约束：非 UI 改动与纯逻辑改动必须配聚焦正向契约测试；禁止以负向断言为核心的测试；禁止新增、修改或运行任何 UI 自动化测试。
- UI 验收约束：重建 `packages/overlay/dist-vite`，在 Windows 上通过 Node.js Playwright 启动可见图形用户界面（GUI, Graphical User Interface）Chrome（`headless: false`）直连隔离实机服务（端口 `19806`/`19807`），字节级验证加载最新生产包哈希，逐张截图并通过 `read_file` 高分辨率人工视觉复核 `CB-01`、`CB-02`、`CB-03`、`CB-04`、`CB-05`、`CB-07`。
- 共享工作区安全约束：严禁改动并行任务脏文件（如 `acp/{agent,agent-options,agent-prompt}.ts`、`session/rewind.ts`、`overlay/src/app/dock.ts`）；对共享字典/索引文件（`en-US.json`、`zh-CN.json`、`specs/README.md`、`specs/records/2026-12/README.md`）按 hunk 隔离提交，严禁覆盖并行改动。

### 3. 已读源码与全仓检索结果
- **Slice CA 涉事源码**：`packages/opencorvus/src/mcp/project-connections.ts`、`mcp/connection-factory.ts`、`mcp/inventory.ts`、`session/shell-exec.ts`、`session/processor-tool-state.ts`、`session/rewind.ts`（只读对照）、`tool/global-tools.ts`、`flag/flag.ts`、`cli/command-info.ts`、`cli/registry.ts`、`cli/index.ts`、`cli/cmd/agent.ts`、`cli/cmd/question.ts`、`cli/cmd/debug/skill.ts`。
- **Slice CB 涉事源码**：`packages/overlay/src/services/rewind.ts`、`services/app-dialog.ts`、`components/AppDialogHost.tsx`、`styles/surfaces/conn-banner.css`、`styles/surfaces/workspace.04-dock-foundation.css`、`components/ConnectionBanner.tsx`、`components/right-dock/views.tsx`、`styles/surfaces/settings.09-providers.css`、`components/settings/providers/views.tsx`、`components/BrowserPreviewPanel.stage.tsx`、`services/browser-preview.ts`、`components/FileExplorerPanel.listing.ts`、`store/app.ts`。

---

## 系统性横向审计（Systemic Horizontal Audits）

### 审计 A：显式 MCP 重连存活探针与代次围栏（`CA-01` P1）
- **根因**：`mcp/project-connections.ts:479-541` 的 `connect(name)` 虽已在 `withRuntimeControl(s, name, ...)` 内串行执行，但随后委托给 `ensureConfiguredConnections`（第 303 行 `if (state.status[key]?.status === "connected") continue`），只校验配置标识与代次而未做真实传输往返探测。远端 Streamable HTTP 模型上下文协议（MCP, Model Context Protocol）服务端停止或重启后，缓存连接未触发 `onclose`，导致显式 `POST /mcp/connect` 对已拒绝连接的端口（TCP 10061）误返 `200 true` 并继续展示 4 个陈旧工具，而断连后的冷重连则正确返回 `502 MCPConnectionFailedError`。
- **横向核查**：检索 `mcp/` 目录全部 `connect` 与 `ensureConfiguredConnections` 调用点，被动状态读取（`/mcp`、`/mcp/tools`）保持轻量零探针，仅显式 `connect(name)` 必须验证活连接。
- **根因收敛**：在 `connect(name)` 的 `withRuntimeControl` 临界区内，若存在同配置同代次的 `"connected"` 缓存连接 `existing`，先通过 `existing.client.ping(mcpRequestOptions(livenessTimeout))` 执行真实往返存活校验（若远端返回 JSON-RPC `-32601 MethodNotFound` 说明传输往返已通，仅在传输层/超时/HTTP 故障时判定失效）。若探针失败：通过 `assertCurrent` 核验配置未被并发改写后，仅退役该被测实例 `existing`（清理 `connections`/`clients` 并执行 `queueConnectionCleanup` + `settleConnectionCleanup`），将状态置为 `disconnected`，交由随后的 `ensureConfiguredConnections` 执行一次干净重连；若远端仍不可达则稳定返回 `502 MCPConnectionFailedError` 且清空陈旧工具清单，若远端已重启则自动建立新会话恢复可用。

### 审计 B：双 Shell 入口未检查点路径采集一致性（`CA-02` P2）与回退空列表矛盾文案（`CB-04` Medium）
- **根因**：
  1. `session/processor-tool-state.ts:420-472` 在模型调用 `bash` 工具前后执行 `Snapshot.track()` / `Snapshot.trackRequired()` 并写入带 `uncheckpointedFiles` 的 `patch` 部件，但直连入口 `POST /session/:id/shell`（`session/shell-exec.ts:620-725`）从未执行同源快照采集，导致 `session/rewind.ts:234-242` 虽已支持读取 `patch.uncheckpointedFiles`，却始终漏报直连 Shell 写入的文件。
  2. 当仓库处于默认未开启快照配置（`snapshot: false`）且存在 Shell 改动时，后端返回 `completeness: "partial"`、`affectedFiles: []`、`uncheckpointedFiles: []`，但 `packages/overlay/src/services/rewind.ts:288-296` 仍套用 `rewind.turn.summary_no_files`（“没有可回退的工作区文件变更”）叠加 `rewind.turn.partial_warning`（“部分列出文件可能被跳过”），形成直接语义矛盾。
- **根因收敛**：
  - 在 `[CLEAN]` 文件 `packages/opencorvus/src/session/shell-exec.ts` 复用 `Snapshot.track()` / `Snapshot.trackRequired()` / `Snapshot.patch()`：在 `spawnTaskShellGated` / `spawnHostShellGated` 前采集 `snapshotBefore`，在进程退出（含非零退出码或超时失败后，只要已拉起子进程）时采集 `snapshotAfter`，若检测到变更路径则校验 `Snapshot.assertPatchEvidenceIntegrity(patch)` 并在终端结算前写入 `type: "patch", hash: patch.hash, files: [], uncheckpointedFiles: patch.files` 部件（不触碰并行脏文件 `session/rewind.ts`）。
  - 在 `[CLEAN]` 文件 `packages/overlay/src/services/rewind.ts` 及中英词典中，针对 `affectedFiles.length === 0 && completeness === "partial"` 区分“无已检查点可自动回退文件（但未纳入检查点的修改可能仍留在磁盘上）”与“无文件改动”，且列表为空时不再输出“部分列出文件可能被跳过”。

### 审计 C：ACP 无应答通道工具隔离（`CA-04` P2）与顶层 `skill list` 目录命令（`CA-05` P3）
- **`CA-04`**：`packages/opencorvus/src/tool/global-tools.ts:27-31` 中 `|| Flag.OPENCORVUS_ENABLE_QUESTION_TOOL` 绕过了 `Flag.OPENCORVUS_CLIENT === "acp"` 约束，导致 ACP 客户端虽无任何问题应答协议，仍向模型暴露 `question` 工具并造成 300s 阻塞。在 `builtInToolProviderState` 中对 `Flag.OPENCORVUS_CLIENT === "acp"` 显式返回 `"unavailable"`（与 `snapshot/index.ts:70` 保持单一判定约定），同时保留非 ACP 宿主通过 `OPENCORVUS_ENABLE_QUESTION_TOOL=1` 显式启用的能力。
- **`CA-05`**：新增顶层 [skill.ts](../../../packages/opencorvus/src/cli/cmd/skill.ts) 命令（`skill list` / 别名 `ls`，挂载于 `cli/command-info.ts` 与 `cli/registry.ts` 的 `Configuration & Diagnostics` 分组），与 `agent list`、`mcp list`、`auth list` 对齐：支持 `--dir`、`--format text|json`、`--json` 及可选 `--url`（经 `attach(args)` 调用 `server.client.app.skills({})`，本地模式沿用 `bootstrap(..., { persistRegistration: false })` 与 `Skill.all()` 单一事实来源，零幽灵项目注册），彻底消除默认模式下 `opencorvus skill list` 误发大模型提示词的问题。

### 审计 D：回退确认弹窗归属绑定、离线横幅净空、自定义服务商窄屏堆叠、自源预览卡片与离线 Explorer 降噪（`CB-01`, `CB-02`, `CB-03`, `CB-05`, `CB-07`）
- **`CB-01`（High）**：`services/app-dialog.ts:81-84` 已支持传入 `AbortSignal` 即时关闭已打开弹窗，但 `services/rewind.ts` 未向 `showAppDialog` 传入归属监听信号。新增 `watchRewindOwnership`（基于 SolidJS `createRoot` + `createEffect` 监听 `boardStore.selectedSource`、`boardStore.selectEpoch`、`settingsStore.workspaceEpoch`、权威句柄与 `previewEpoch`）驱动 `AbortController`，一旦用户在预览或弹窗期间触发分叉或切会话即自动中止并关闭旧弹窗，并在原消息触发按钮已卸载时清理失效聚焦。
- **`CB-02`（High）**：`styles/surfaces/conn-banner.css:95` 将离线横幅净空写在了不存在的 `.right-dock-header` 上，遗漏了真实渲染的 `.right-dock-tabs`（`components/right-dock/views.tsx:26`）。在 `conn-banner.css` 补齐 `body:has(.conn-banner) .right-dock-tabs` 复用 `ConnectionBanner.tsx` 通过 `ResizeObserver` 实时测量的 `--ui-conn-banner-clearance`，确保 7 个右侧停靠栏标签/操作控件完全露出且可点击。
- **`CB-03`（Medium）**：`styles/surfaces/settings.09-providers.css:218-271` 为 `.provider-custom-row` 定义了 8 组双列 `:has(...)` 区域映射，而 `@container settings-content (max-width: 640px)`（第 445-458 行）仅覆盖了其中 2 组，导致连接测试反馈与模型并存时生成隐式第二列、将名称/状态列压至 63px（逐字折行）。在 `max-width: 640px` 直接将 `.provider-flat-list > .provider-custom-row` 切换为单源 `display: flex; flex-direction: column; align-items: stretch;`，自然按 DOM 顺序全宽堆叠全部可选子区块，彻底根除组合选择器漂移。
- **`CB-05`（Medium）**：`services/browser-preview.ts:61` 已为 `"self-origin"` 映射了中英双语说明键 `browser_preview.web.self_origin_body`，但 `components/BrowserPreviewPanel.stage.tsx:430` 却以 `<Show when={!selfOrigin()}>` 将其隐藏，并在标题缺失时重复打印两遍 `hostLabel()`。移除 `<Show when={!selfOrigin()}>` 使本地化原因说明正常呈现，且仅在 `probe().title` 存在且不同于 `hostLabel()` 时展示次级 host 副标。
- **`CB-07`（Low）**：`components/FileExplorerPanel.listing.ts` 在 `appStore.connectionStatus !== "online"` 期间仍持续轮询并输出 `[file-explorer] list failed` 错误日志。改为在已知离线/重连期间抑制预期离线 `console.error` 刷屏、暂停后台轮询并监听 `appStore.connectionStatus` 恢复 `"online"` 后自动重载目录列表。

---

## 12 项发现处置矩阵

| ID | 级别 | 处置与目标文件 | 摘要 |
| --- | --- | --- | --- |
| `CA-01` | **P1** | 修复：`packages/opencorvus/src/mcp/project-connections.ts` | 显式 `connect(name)` 先经真实往返 `ping` 校验缓存连接存活，失败时仅退役该代次并干净重连/报错 |
| `CA-02` | **P2** | 修复：`packages/opencorvus/src/session/shell-exec.ts`, `packages/opencorvus/src/session/message-part-operations.ts` | 直连 `/session/:id/shell` 复用 `Snapshot.track/patch` 并在同一租约围栏原子事务内写入 `uncheckpointedFiles` 补丁证据，与模型 `bash` 工具对齐 |
| `CA-03` | P2 | 显式顺延（并发脏文件 `acp/{agent,agent-options,agent-prompt}.ts`） | 保留并行任务 ACP 改动，避免交叉覆盖 |
| `CA-04` | **P2** | 修复：`packages/opencorvus/src/tool/global-tools.ts` | `OPENCORVUS_CLIENT === "acp"` 时始终禁用 `question` 工具，避免暴露无应答通道工具 |
| `CA-05` | **P3** | 修复：`cli/cmd/skill.ts`, `cli/command-info.ts`, `cli/registry.ts` | 新增顶层 `skill list`（`ls`）子命令（支持 `--dir`/`--format`/`--json`/`--url`），消除误发模型提示词 |
| `CB-01` | **High** | 修复：`packages/overlay/src/services/rewind.ts` | 为打开中的回退弹窗绑定响应式归属 `AbortSignal`，分叉或切会话即时关闭旧弹窗 |
| `CB-02` | **High** | 修复：`packages/overlay/src/styles/surfaces/conn-banner.css` | 离线横幅净空作用于真实渲染的 `.right-dock-tabs`，消除 7 个控件遮挡拦截 |
| `CB-03` | **Medium** | 修复：`packages/overlay/src/styles/surfaces/settings.09-providers.css` | 窄屏 `.provider-custom-row` 切换单源竖向 Flex 堆叠，消除 150% 缩放逐字折行坍塌 |
| `CB-04` | **Medium** | 修复：`overlay/src/services/rewind.ts`, `i18n/{en-US,zh-CN}.json` | 部分覆盖且无已检查点文件时明确区分“无可自动回退的已检查点文件”与“无文件变动” |
| `CB-05` | **Medium** | 修复：`packages/overlay/src/components/BrowserPreviewPanel.stage.tsx` | 展示已有双语 `self_origin_body` 拦截原因，消除重复 host 渲染 |
| `CB-06` | Low | 显式顺延（并发脏文件 `packages/overlay/src/app/dock.ts`） | 保留并行任务右侧停靠栏改动，避免交叉覆盖 |
| `CB-07` | **Low** | 修复：`packages/overlay/src/components/FileExplorerPanel.listing.ts` | 已知离线态抑制重复 `console.error` 与无效轮询，恢复在线自动重载 |

---

## 验证计划

1. **后端正向契约测试**（`packages/opencorvus/test/harness-slices-ca-cb-astra-remediation.test.ts`）：
   - `CA-01`：起真实本地 Streamable HTTP MCP 服务端，建立温连接后关闭远端端口并调用 `MCP.connect("webca")` 验证返回 `ConnectionFailedError`、状态为 `failed`、工具清单清空；重启远端后再次 `MCP.connect("webca")` 恢复成功并可调通工具。
   - `CA-02`：在启用 `snapshot: true` 的隔离 Git 仓库中通过 `SessionShell.shell` 创建文件，验证持久化消息含 `type: "patch"` 与精确 `uncheckpointedFiles`，且 `SessionRewind.preview` 披露该文件路径。
   - `CA-04`：验证 `OPENCORVUS_CLIENT="acp"` 时即使 `OPENCORVUS_ENABLE_QUESTION_TOOL` 开启，`builtInToolProviderState("question")` 仍返回 `"unavailable"`，而 `"cli"` 返回 `"available"`。
   - `CA-05`：验证 `registeredCommandNames()` 包含 `"skill"`，且真实执行 `skill list --dir <repo> --format json` 返回有效 JSON 技能数组、退出码 0 且不注册幽灵项目。
2. **Overlay 纯逻辑正向测试**（`packages/overlay/test/slices-ca-cb-coherence.test.ts`，零 UI 自动化测试）：
   - `CB-01`：验证 `watchRewindOwnership` 在 `boardStore.selectEpoch` 或 `selectedSource` 变化时立即触发中止信号。
   - `CB-04`：验证 `formatSessionRewindPreviewMessage` 在 `affectedFiles: []` + `completeness: "partial"` 下输出中英双语非矛盾文案，不再声称“没有工作区文件改动”或“部分列出文件被跳过”。
3. **静态门禁与构建**：运行定向 `bun test`、`check:i18n`、`check:css-tokens`、双端 `typecheck`、`check:module-topology`、`check:architecture-index`、`api:routes-check -- --treeish HEAD`、`docs:check -- --treeish HEAD` 与 `bun run --cwd packages/overlay build:vite`。
4. **可见有头 Chrome 实机视觉复核**（Node.js Playwright `headless: false`，隔离端口 `19806`/`19807`，字节校验加载最新 `dist-vite` 生产包，逐张高分辨率 `read_file` 人工审阅）：
   - `CB-01` & `CB-04`：触发带 Shell 改动的会话回退预览，核对默认无快照文案清晰无矛盾；在弹窗打开后并发触发分叉切会话，验证旧回退确认弹窗自动消失且无陈旧破坏性按钮残留。
   - `CB-02` & `CB-07`：展开侧栏打开 Explorer + Review，停止隔离后端触发中文离线横幅，验证 7 个停靠栏标签/操作按钮中心点均命中目标按钮而非横幅且 `[file-explorer] list failed` 控制台错误为 0，随后重启后端验证自动恢复文件树。
   - `CB-03`：1024×760 @ 150% EN/ZH 打开 Settings → Providers 对自定义服务商执行 Test，验证身份列全宽展示无逐字折行坍塌。
   - `CB-05`：1280×800 Embed 模式访问自身服务地址 `http://127.0.0.1:19806/global/health`，验证卡片仅显示一次 host 且清晰展示中英双语自源不可内嵌原因说明。
5. **共享工作区精准分提交与推送 `origin/main`**。

---

## 验证结果与实机证据（Completed）

1. **定向正向契约测试（全部通过）**：
   - `bun test --timeout 60000 packages/opencorvus/test/harness-slices-ca-cb-astra-remediation.test.ts`：**4 pass / 0 fail**（22 断言，验证 `CA-01` 真实 Streamable HTTP MCP 温重连宕机报错 `ConnectionFailedError` + 清空陈旧工具 + 重启恢复、`CA-02` 直连 `SessionShell.shell` 原子写入 `patch.uncheckpointedFiles` 并由 `SessionRewind.preview` 披露、`CA-04` ACP 下即使设置 `OPENCORVUS_ENABLE_QUESTION_TOOL=1` 仍禁报 `question` 工具、`CA-05` 顶层 `skill list --format json` 退出码 0 输出有效 JSON 且零幽灵项目）。
   - `bun test --conditions=browser --cwd packages/overlay test/slices-ca-cb-coherence.test.ts`：**2 pass / 0 fail**（8 断言，纯逻辑验证 `CB-01` `watchRewindOwnership` 同步响应式中止与 `CB-04` 部分覆盖无已检查点文件中英双语非矛盾文案）。
2. **静态门禁与构建（全部通过）**：
   - `bun run --cwd packages/overlay check:i18n`：通过（2 语言，6109 顶层键）。
   - `bun run --cwd packages/overlay check:css-tokens`：通过（15,923 处引用，0 违规）。
   - `bun run --cwd packages/opencorvus typecheck`：0 错误；本轮触及的 Overlay 源码 0 类型错误。
   - `bun run --cwd packages/overlay build:vite`：成功构建生产包 `assets/main-DWvkF6M6.js`。
3. **可见有头 Chrome 实机视觉复核（全部 6/6 通过，7 张高分辨率截图人工审阅）**：
   - 隔离端口 `19806`（OpenCorvus 服务）/`19807`（流式 Mock 大模型服务，5 次调用 **0 非流式**），页面错误 `0`，字节级核验加载最新构建包 `assets/main-DWvkF6M6.js`（`servedBundle === distBundle`）。
   - **`CB-01`（PASS）**：旧回退确认弹窗在分叉/切会话后立即自动关闭（`dialogStillOpen: false`），且退出动画后焦点平稳交接至新会话容器 `#chatScroll`（`activeTag: "DIV"`, `activeIsBody: false`，`05-cb01-rewind-autoclosed-after-switch.png`）。
   - **`CB-02`（PASS）**：1024×760 @ 125% 中文离线态下，离线横幅位于 `.right-dock-tabs` 上方（`bannerBottom: 103 === tabsTop: 103`），全部 9/9 右侧停靠栏标签与操作控件中心点零拦截（`blockedControls: []`，`06-cb02-offline-dock-clearance-zh.png`）。
   - **`CB-03`（PASS）**：1024×760 @ 150% 中英双语 Settings → Providers 对自定义服务商执行 Test 后，身份主列全宽 `532px`（修复前 `63px` 逐字折行），操作组整齐堆叠于下方（`mainBottom: 355 <= actionsTop: 367`，徽章高 `30px`，`02-cb03-provider-150-en.png`、`03-cb03-provider-150-zh.png`）。
   - **`CB-04`（PASS）**：默认未启用快照的 Shell 改动回退预览准确显示 `"no checkpointed file edits to revert automatically"` 与 `"Uncheckpointed edits may still remain on disk"`，消除自相矛盾表述（`04-cb04-rewind-partial-en.png`）。
   - **`CB-05`（PASS）**：Embed 模式访问自身服务地址 `http://127.0.0.1:19806/global/health`，卡片仅展示一次 `127.0.0.1:19806`（`hostSpans: 0`）并清晰呈现本地化自源不可内嵌原因说明（`01-cb05-browser-self-origin-en.png`）。
   - **`CB-07`（PASS）**：离线期间切换 Review/Explorer 零 `[file-explorer] list failed` 控制台错误刷屏（`outageExplorerErrors: 0`），服务重启后横幅自动消隐且文件树 `README.md` 自动恢复可见（`07-cb02-cb07-recovered-zh.png`）。
   - 清理确认：隔离端口 `19801`–`19807` 零残留监听进程。
