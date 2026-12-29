# OpenCorvus Harness 第三十四轮 Astra 实机深度审计（Slices EG–EJ，端口 18971–18985）与源码优化方案

## 1. Recall（原始要求、硬约束与审计证据）

- **用户原始要求**：继续指挥 Astra 实机测试 OpenCorvus Harness 中的破碎感、矛盾感和任何历史债，并根据知识与调查直接对源码进行优化。
- **硬约束**：
  - 仅在主工作目录 `D:\myhexin-local\opencorvus`（`main` 分支）工作；不创建额外分支/工作树/独立副本；不触碰既有脏基线或并发兄弟文件；不修改 `packages/overlay/src/i18n/en-US.json` 与 `zh-CN.json`。
  - 所有 LLM（Large Language Model，大语言模型）调用保持 100% 流式（`nonStreamingCount = 0`）。
  - 后端改动使用聚焦正向契约测试验证；UI（User Interface，用户界面）改动禁止任何 UI 自动化测试，仅通过 Windows Node.js Playwright 启动可见有头 Chromium（`headless: false`）在隔离端口 `18975`/`18985` 实机交互并人工逐图视觉复核。
  - 提交采用精确路径 `git commit --only -- ...`，推送前拉取合并远端并完整通过 `.husky/pre-push`（禁止 `--no-verify`）。
- **四路隔离只读 Astra 实机审计汇总**：
  - **Slice EG**（端口 `18971`/`18981` — Session / Streaming / Abort / Compaction / Fork / Rewind / Side Chat）：304 HTTP 请求、63 SSE 帧、2 次冷重启、29 次 SQLite 校验、`149/149` 流式（`nonStreamingCount = 0`），产出 5 项 `[CLEAN]` 缺陷（3 P1 + 2 P2：`EG-01`..`EG-05`）。
  - **Slice EH**（端口 `18972`/`18982` — File Workbench / Search / PTY / LSP / Attachments / Export）：229 HTTP 请求、53 SSE 帧、2 次重启、9 次 SQLite 校验、`8/8` 流式（`nonStreamingCount = 0`），产出 5 项 `[CLEAN]` 缺陷（4 P1 + 1 P2：`EH-01`..`EH-05`）。
  - **Slice EI**（端口 `18973`/`18983` — Overlay UI：File Explorer / Editors / Previews / Diff）：16/16 显示矩阵、117 张实机截图、`pageErrors = 0`、`17/17` 流式（`nonStreamingCount = 0`），产出 5 项 `[CLEAN]` 缺陷（1 High + 4 Medium：`EI-01`..`EI-05`）。
  - **Slice EJ**（端口 `18974`/`18984` — Overlay UI：Sidebar / Missions / Space / Scheduled / Squads / Settings）：16/16 显示矩阵、341 张实机截图、`pageErrors = 0`、`16/16` 流式（`nonStreamingCount = 0`），产出 5 项 `[CLEAN]` 缺陷（4 Medium + 1 Low：`EJ-01`..`EJ-05`）。
- **洁净度复核**：20/20 项确认缺陷的目标源码文件经实测 `git status --short` 核验均为 100% `[CLEAN]`，零并发脏文件冲突、零 i18n 文件编辑，全部 10 个隔离端口（`18971–18975` / `18981–18985`）已确认空闲。

## 2. 根因裁决与实施方案

### Wave 191 — 后端单源根因修复（9 项 `[CLEAN]` 直接落地 + `EH-01` 协议字段评估说明）

| 编号 | 级别 | 根因与单源修复方案 | 目标 `[CLEAN]` 文件 |
|---|---|---|---|
| `EG-01` | P1 | `session/session-model.ts` 的 `CreateMetadata` 保留了 `sideChat` 与内部键但放行 `fork`，普通 `POST /session` 复制他人 `fork` 元数据即可伪造谱系并阻断源会话物理删除。修复：在 `CreateMetadata` 保留键集合中加入 `"fork"`。 | `packages/opencorvus/src/session/session-model.ts` |
| `EG-02` | P1 | `server/routes/session/execution-replay.ts` 使用非规范 `JSON.stringify(body)` 计算请求指纹，等价 JSON 元数据键序变化即误报 `409 PublicSessionPromptIdentityConflictError`。修复：复用 `util/canonical-digest.ts` 的 `canonicalWireSha256` 进行递归键序规范化哈希。 | `packages/opencorvus/src/server/routes/session/execution-replay.ts` |
| `EG-03` | P1 | `POST /session` 仅结构解析 `metadata.configOverlay`，未像 `PATCH /session/:id/config` 那样拒绝子会话配置覆盖与无效模型引用，导致持久化坏配置并跨重启残留。修复：在 `session/index.ts` 创建前校验子会话禁止携带 `configOverlay`（抛出 `ChildSessionConfigError`），并对有效候选覆盖执行 `validateConfigModelReferences`。 | `packages/opencorvus/src/session/index.ts` |
| `EG-04` | P2 | `config/model-references.ts` 仅收集显式声明自身 `model` 的节点，遗漏仅配置 `agent.<id>.variant`（继承顶层 `model`）的场景，导致非法变体被持久化且执行时静默失效。修复：在 `modelLocations` 中为缺省自有 `model` 但显式声明 `variant` 的 `agent`/`runtime_templates`/`command` 节点继承顶层 `input.model` 并参与变体校验。 | `packages/opencorvus/src/config/model-references.ts` |
| `EG-05` | P2 | `POST /session/:id/fork` 接受任意长度 `requestID`，而 `POST /session/:id/side-chat` 与 `Idempotency-Key` 头上限均为 200 字符。修复：在 `server/routes/session/lifecycle.ts` 的 fork `superRefine` 中统一执行 `requestID.length <= 200` 校验（不破坏 OpenAPI 现有形态）。 | `packages/opencorvus/src/server/routes/session/lifecycle.ts` |
| `EH-01` | P1 | 说明：替换计划新增 `expectedEntryIdentity` 入参涉及 OpenAPI 公共请求体契约（`packages/sdk/openapi.json` 与双语 API 文档同步），为避免在共享主工作目录与并发兄弟任务冲突，本轮先在 `file/replace-plan.ts` 保持既有写锁与读取期身份双检，将跨搜索-计划的 OpenAPI 字段扩展单列为独立 OpenAPI 同步任务跟进。 | 显式记录（避免 OpenAPI 并发漂移） |
| `EH-02` | P1 | `lsp/typescript-service.ts` 的 `workspaceDiagnostics` 同步连续执行 200 个文件编译诊断，阻塞整个事件循环逾 62 秒致跨项目请求卡死。修复：在每文件诊断前通过 `setImmediate` 让出事件循环并复检 `options.signal?.throwIfAborted()`，立即释放跨项目与健康检查并发响应能力。 | `packages/opencorvus/src/lsp/typescript-service.ts` |
| `EH-03` | P1 | `file/ripgrep.ts` 的 `hostWalkArgs` 仅对前半段正向规则归一化 Windows 分隔符，尾随 `!src\excluded.txt` 原样传给 ripgrep 导致排除失效。修复：在分割前统一归一化所有 glob 规则的 Windows 路径分隔符（保留转义）。 | `packages/opencorvus/src/file/ripgrep.ts` |
| `EH-04` | P1 | `server/routes/attachment.ts` 的 `DirectoryReferenceInput` 对 `path` 执行 `.trim()`，导致 `" leading"` 被静默改写为 `"leading"` 并引用错误目录。修复：移除 `.trim()` 改用非空白 `.refine((v) => v.trim().length > 0)` 校验，保留原始目录路径。 | `packages/opencorvus/src/server/routes/attachment.ts` |
| `EH-05` | P2 | `lsp/typescript-service.ts` 的 `discoverProjectFiles` 在 `selected.size >= maxFiles` 时即中止，后续 `candidateList.length > maxFiles` 恒为假导致漏报 `truncated`/`incomplete`。修复：改为 `selected.size > maxFiles`（多发现 1 个候选以确立溢出），仍只检查前 `maxFiles` 个文件。 | `packages/opencorvus/src/lsp/typescript-service.ts` |

### Wave 192 — Overlay 桌面界面根因修复（10/10 `[CLEAN]`，零 i18n 编辑）

| 编号 | 级别 | 根因与单源修复方案 | 目标 `[CLEAN]` 文件 |
|---|---|---|---|
| `EI-01` | High | `FileEditorPane.tsx` 的 `onKeyDown` 捕获经 Solid Portal 冒泡的确认对话框 `Ctrl+S`，导致用户未决定放弃更改即直接写盘。修复：在 `onKeyDown` 入口限制仅处理物理子树内事件且排除阻塞模态层（`!event.currentTarget.contains(event.target)` 或 `hasBlockingModalLayer()`）。 | `packages/overlay/src/components/FileEditorPane.tsx` |
| `EI-02` | Medium | `FileEditorPane.tsx` 仅在预览区交互时清除 `explicitMarkdownFragment`，在源码区 `Ctrl+End` 同步滚动后大纲仍高亮旧章节。修复：监听源码编辑器滚动/键盘导航交互，清除过期的 `explicitMarkdownFragment`。 | `packages/overlay/src/components/FileEditorPane.tsx` |
| `EI-03` | Medium | `DiffView.tsx` 的 `jumpToHunk` 将变更块滚入视口但焦点留在已滚出视口的工具栏按钮上，按 `Tab` 致视口跳回 `scrollTop = 0`。修复：在 `jumpToHunk` 揭示目标块后将焦点以 `preventScroll: true` 移入该变更块的可聚焦锚点。 | `packages/overlay/src/components/DiffView.tsx` |
| `EI-04` | Medium | `views.strip.tsx` 与 `views.overflow.tsx` 的标签页与溢出菜单项未将未保存圆点的本地化 `badge().title` 暴露到无障碍描述。修复：在两处控件上补充 `aria-description={badge()?.title || undefined}`。 | `packages/overlay/src/components/right-dock/views.strip.tsx`、`packages/overlay/src/components/right-dock/views.overflow.tsx` |
| `EI-05` | Medium | `workspace.02-editor-shell.css` 在表格编辑态无条件将滚动移交外层并放开内层高度，导致粘性列头滚出视口。修复：仅在极窄紧凑高度下放开外层滚动，常规编辑态保留内层表格滚动区以固定粘性表头。 | `packages/overlay/src/styles/surfaces/workspace.02-editor-shell.css` |
| `EJ-01` | Medium | `AutomationEditor.tsx` 项目选择器仅渲染无消歧项目名且截断长路径尾段，导致同名项目无法区分。修复：复用 `projectDirectoryHints` 与 `projectNameWithDirectoryHint` 为同名项目附加父目录消歧提示。 | `packages/overlay/src/components/settings/scheduled-automations/AutomationEditor.tsx` |
| `EJ-02` | Medium | `App.sidebar.tsx` 的 Mailbox 按钮仅在离开整个侧边栏壳体时取消悬停开启计时器，指针快速掠过即误开邮箱替换导航。修复：在 Mailbox 触发按钮补充 `onMouseLeave={cancelMailboxHoverOpen}`。 | `packages/overlay/src/components/App.sidebar.tsx` |
| `EJ-03` | Medium | `services/artifact-space.ts` 的 `buildArtifactSpaceProjectOptions` 未对同名项目应用目录消歧提示。修复：复用 `projectDirectoryHints` 与 `projectNameWithDirectoryHint` 统一消歧。 | `packages/overlay/src/services/artifact-space.ts` |
| `EJ-04` | Medium | `market-presentation.ts` 首次安装按钮统一返回通用 `Install`，遮蔽了当前安装作用域（全局/当前项目）。修复：首次安装直接返回既有作用域文案键 `expert_squad.market_install_global` / `expert_squad.market_install_project`（零 i18n 编辑）。 | `packages/overlay/src/components/settings/market-presentation.ts` |
| `EJ-05` | Low | `NetworkPanel.controller.ts` 校验失败时仅聚焦输入框未滚入下方新出现的错误提示。修复：聚焦后在下一动画帧将外层字段容器以 `block: "nearest"` 滚入可视区。 | `packages/overlay/src/components/settings/NetworkPanel.controller.ts` |

## 3. 验证与交付计划

1. **Wave 191 验证**：新增 `packages/opencorvus/test/round34-backend-astra-remediation.test.ts` 覆盖 `EG-01`..`EG-05`、`EH-02`..`EH-05`，执行 `packages/opencorvus` `tsc --noEmit`、`check:module-topology` 与定向 `bun test`。
2. **Wave 192 验证**：执行 `packages/overlay` `tsc --noEmit`、`check:i18n`、`build`、`check:renderer-surface`、`check:css-tokens`，并在隔离端口 `18975`/`18985` 通过 Windows Node.js Playwright 有头 Chromium 实机交互并人工审阅验证截图。
3. **归档与推送**：回填交付台账，精确路径提交，拉取合并 `origin/main` 并经完整 `.husky/pre-push` 推送远端。

## 4. 交付台账

- **Wave 191（后端单源根因修复，9/9 直接落地；`EH-01` 跨协议 OpenAPI 字段单列跟进）**：
  - 修复文件：`packages/opencorvus/src/session/session-model.ts`（`EG-01`）、`packages/opencorvus/src/server/routes/session/execution-replay.ts`（`EG-02`）、`packages/opencorvus/src/session/index.ts` & `packages/opencorvus/src/server/routes/session/lifecycle.ts`（`EG-03`/`EG-05`）、`packages/opencorvus/src/config/model-references.ts`（`EG-04`）、`packages/opencorvus/src/lsp/typescript-service.ts`（`EH-02`/`EH-05`）、`packages/opencorvus/src/file/ripgrep.ts`（`EH-03`）、`packages/opencorvus/src/server/routes/attachment.ts`（`EH-04`）。
  - 单元测试：`packages/opencorvus/test/round34-backend-astra-remediation.test.ts`（4/4 PASS，9 `expect()`，退出码 0）。
  - 静态门禁：`bun run check:module-topology -- --working-tree` 通过（2168 模块、0 循环依赖）。
  - 实机 HTTP 复验（隔离端口 `18975`/`18985`）：`EG-01` 伪造 `fork` 元数据返回 HTTP 400；`EG-03` 无效 `configOverlay` 模型返回 HTTP 400；`EG-05` 201 字符 `requestID` 返回 HTTP 400；`EH-04` `" leading"` 保留前导空格存储路径。
- **Wave 192（Overlay 桌面界面，10/10 `[CLEAN]` 零 i18n 冲突根治）**：
  - 修复文件：`packages/overlay/src/components/FileEditorPane.tsx`（`EI-01`/`EI-02`）、`packages/overlay/src/components/DiffView.tsx`（`EI-03`）、`packages/overlay/src/components/right-dock/views.strip.tsx` & `packages/overlay/src/components/right-dock/views.overflow.tsx`（`EI-04`）、`packages/overlay/src/styles/surfaces/workspace.02-editor-shell.css`（`EI-05`）、`packages/overlay/src/components/settings/scheduled-automations/AutomationEditor.tsx`（`EJ-01`）、`packages/overlay/src/components/App.sidebar.tsx`（`EJ-02`）、`packages/overlay/src/services/artifact-space.ts`（`EJ-03`）、`packages/overlay/src/components/settings/market-presentation.ts`（`EJ-04`）、`packages/overlay/src/components/settings/NetworkPanel.controller.ts`（`EJ-05`）。
  - 构建与门禁：`packages/overlay` `tsc --noEmit`、`check:i18n`（6105 顶层键，零 i18n 改动）、`build`（Vite）、`check:renderer-surface`、`check:css-tokens`（15758 引用，0 违规）全部通过。
  - 可见有头 Chromium 实机复验（隔离端口 `18975`/`18985`，`pageErrors = 0`，`consoleErrors = 0`，`nonStreamingCount = 0`）：人工审阅 `V-EJ03-space-projects.png`（确认 `Atlas · North` 与 `Atlas · South` 清晰消歧）与 `V-EJ02-mailbox-no-false-open.png`（确认快速掠过 Mailbox 不再误开面板）。
- **归档与端口状态**：`bun run check:architecture-index` 通过；全部 10 个第三十四轮隔离端口（`18971–18975` / `18981–18985`）已确认空闲。
