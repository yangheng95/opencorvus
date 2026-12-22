# `v0.3.6`（`263393934`）第十轮多项目隔离、快速打开与富媒体文档预览、上下文压缩与会话回退、深色主题全设置页及窄屏响应式端到端验证方案

## Recall

- **用户原始要求**：「再次进行一次测试」（第 10 轮深度端到端真实 OpenAI 与可见桌面端 GUI 验证）。
- **验证基线**：
  - 当前 `HEAD`：`263393934`（`fix(overlay,storage,notifications): harden multi-OS storage, notification, and privacy permissions`），已包含第 1–9 轮全部缺陷修复（Bugs #25–#41）及刚刚落地的跨操作系统存储权限、原生通知传输与隐私权限检测加固。
  - `263393934` 对应 4 个定向单元测试文件已全部实跑通过（`multi-os-storage-permissions.test.ts`、`computer-health-contract.test.ts`、`notification-host-transports.test.ts`、`runtime-directories.test.ts`：`15 pass / 0 fail / 376 expect() calls`）。
- **验收指标**：
  1. 重新构建 `packages/overlay` 使 `/ui` 运行最新 `263393934` 产物，并在完全隔离环境（独立 `OPENCORVUS_HOME`、独立端口 `127.0.0.1:15858`、**同时挂载 2 个独立 Git 项目 `gui-e2e-r10-alpha` 与 `gui-e2e-r10-beta`**、真实 `openai/gpt-6.1-sol` 模型）中以 Node.js Playwright 可见桌面窗口（`headless: false`，`1440×900` 及 `960×800`）覆盖前 9 轮未端到端覆盖的 6 大核心功能面。
  2. 全流程实现 **0 Console Error（控制台错误）、0 Page Error（页面未捕获异常）、0 预期外 HTTP（Hypertext Transfer Protocol，超文本传输协议）4xx/5xx 失败响应**。
  3. 逐张人工视觉复核全部关键节点可见桌面截图，发现任何前端、后端、跨项目隔离、文档预览、上下文压缩、回退恢复或响应式布局缺陷立即深挖根因、修复并重新实测验证。
  4. 验证完成后关闭隔离服务进程，回填实测证据、运行仓库治理检查，仅提交本轮变更并自动推送至 `origin/main`。
- **硬约束**：
  - 遵守 `AGENTS.md`：禁止 UI（User Interface，用户界面）自动化测试框架、禁止无头模式替代可见桌面视觉复核、禁止凭据进入日志/规格/提交、禁止 `--no-verify`/rebase/force push、禁止触碰宿主常驻服务。
  - 隔离真实 Provider 验收同步复制 `auth.json`（剥离 `refresh` 令牌）与 `models.json`，并在启动验证前确认 Provider 连通、目标模型投影与实际请求模型一致。
- **已读资料与全仓搜索结果**：
  - 已审查 `263393934` 新增与修改文件及 4 个安全/契约测试文件。
  - 已审查前端组件与后端路由：`packages/overlay/src/components/{CommandPalette,QuickOpenDialog,LogViewer}.tsx`、`packages/overlay/src/components/settings/BrowserComputerPanel.tsx`、`packages/opencorvus/src/server/routes/session/{index,messages,lifecycle,execution}.ts`。
- **委托记录**：无（未委托子代理）。

## 测试范围与 6 阶段计划

### 阶段 1：`CommandPalette`（`Ctrl+K`）深色主题切换 + `263393934` `Browser & Desktop` 与剩余设置页深色主题全审
- 通过 `Ctrl+K` 打开命令面板将主题切换为 **Dark（深色）**，验证界面切换流畅且对比度清晰。
- 依次打开并视觉复核此前未在深色主题下覆盖的设置页：`Browser & Desktop`（重点验证 `263393934` 原生驱动健康度 `GET /computer/health` 与降级/就绪提示）、`Chat`、`Work`、`Mission Skills`、`Network`、`Channel`、`About`。

### 阶段 2：双项目并行隔离（`gui-e2e-r10-alpha` vs `gui-e2e-r10-beta`）实测
- 在同一隔离服务端同时接入两个拥有不同配置的项目：Alpha（`permission_mode: "full_access"`）与 Beta（`permission_mode: "ask"`）。
- 分别向 Alpha 与 Beta 发送真实 OpenAI 编码/分析对话，随后在侧栏与 `Ctrl+K` 命令面板间反复跨项目切换，验证文件树、权限模式、会话归属与上下文零串味。

### 阶段 3：`QuickOpenDialog`（`Ctrl+P` 文件/`@` 符号/`:` 行号跳转）与富媒体文档预览（Markdown 大纲、CSV 表格、HTML 预览、ZIP 归档预览）
- 让真实 OpenAI 在 Alpha 工作区一次生成 4 类真实交付文件：`docs/architecture-brief.md`（多级标题、代码块、表格）、`reports/metrics.csv`、`reports/dashboard.html`、`dist/release-bundle.zip`（合法 ZIP 归档含多个条目）。
- 使用 `Ctrl+P` 模糊搜索打开 `architecture-brief.md`，测试 `@` 符号跳转与 `:` 行号跳转，核验 `FileEditorPane` Markdown 预览 + `MarkdownOutline` + `DocumentFind`。
- 依次在右侧停靠栏打开 `metrics.csv`（`WorkspaceTablePreview`）、`dashboard.html`（`WorkspaceHtmlPreview`）与 `release-bundle.zip`（`ZipPreview`），逐张深色主题视觉复核。

### 阶段 4：真实上下文压缩（`POST /session/:id/summarize`）与压缩后多轮续聊
- 对 Alpha 多轮真实会话触发 `POST /session/:id/summarize`（使用真实 OpenAI `openai/gpt-6.1-sol` 生成结构化摘要），核验界面渲染压缩摘要后继续追问前期上下文细节，确认压缩后模型记忆连贯且零错误。

### 阶段 5：真实会话回退（`POST /session/:id/rewind`）与磁盘文件物理回滚验证
- 让真实 OpenAI 修改 `src/calc.ts`（新增 `tempExperiment` 函数）并确认磁盘文件已写入。
- 调用 `POST /session/:id/rewind` 回退至修改前消息，验证界面移除后续消息且磁盘 `src/calc.ts` 同步回滚恢复至修改前状态（`tempExperiment` 不再存在），并验证在回退后的干净状态上可继续新回合。

### 阶段 6：`LogViewer` 实时日志诊断 + 窄屏桌面端（`960×800`）响应式工具栏折叠与深色布局审计
- 通过命令面板打开 `LogViewer` 诊断弹窗，验证服务端日志实时加载、级别过滤与搜索筛选。
- 将可见桌面窗口缩放至 `960×800`（同时展开右侧停靠栏），检验底部输入框工具栏响应式折叠菜单（`icons` / `overflow` 断点）、顶栏与侧栏布局，排查任何裁切、文字重叠或横向溢出缺陷。

## 实测结果与修复记录

### 一、各阶段真实运行与人工视觉复核结果

1. **基线加固提交 `263393934` 回归验证**：
   - 实跑 4 组多操作系统存储权限、通知传输与健康度契约单测（`multi-os-storage-permissions.test.ts`、`computer-health-contract.test.ts`、`notification-host-transports.test.ts`、`runtime-directories.test.ts`）：**15 pass / 0 fail / 376 expect() calls**。
   - 隔离双项目服务端（`127.0.0.1:15858`，独立 `OPENCORVUS_HOME`，挂载 `gui-e2e-r10-alpha` 与 `gui-e2e-r10-beta` 两个 Git 仓库）启动前预检确认 OpenAI 连通、`openai/gpt-6.1-sol` 投影完整、双项目权限隔离（Alpha `full_access` / Beta `ask`）且 `/computer/health` 返回 `overall: "ok"`。
2. **阶段 1（`Ctrl+K` 深色主题切换 + 剩余 7 个设置页全审）**：
   - `Ctrl+K` 命令面板成功切换至深色主题（`data-theme="dark"`，`rgb(12, 12, 13)`）。
   - 逐页人工复核 `Browser & Desktop`（可见 `Native driver health` 与驱动诊断）、`Chat`、`Work`、`Mission Skills`、`Network`、`Channel`、`About` 全部 7 个设置页，深色对比度与排布均清晰无异常。
3. **阶段 2（双项目并行隔离实测）**：
   - 分别在 `gui-e2e-r10-alpha`（`full_access`）与 `gui-e2e-r10-beta`（`ask`）完成真实 `openai/gpt-6.1-sol` 对话回合（`R10_ALPHA_ISOLATED_OK`、`R10_BETA_ISOLATED_OK`），跨项目高频来回切换后权限模式、会话列表与文件树完全隔离、零串味。
4. **阶段 3（`Ctrl+P` 快速打开 + 4 类富媒体文档预览）**：
   - 真实 OpenAI 一次性在 Alpha 仓库创建 `docs/architecture-brief.md`、`reports/metrics.csv`、`reports/dashboard.html`、`dist/release-bundle.zip`。
   - 逐一人工视觉复核 Markdown 预览 + `MarkdownOutline`（`H1 Alpha Architecture`、`H2 Overview`、`H2 Data Flow`、`H2 Benchmarks` 及阅读字数统计）、CSV `WorkspaceTablePreview`（5 行数据）、HTML `WorkspaceHtmlPreview` iframe（`Alpha Telemetry Summary`）与 ZIP `ZipPreview`（`387 bytes`，展开 `View ZIP members` 后完整列出 `README.txt` 102 bytes 与 `manifest.json` 93 bytes）。
   - 该阶段暴露 **Bug #44**（已根因修复并复测通过，见下文）。
5. **阶段 4（真实上下文压缩 `POST /session/:id/summarize` + 续聊）**：
   - 对 Alpha 多轮真实会话触发 `POST /session/ses_hnZeRZ7wOymzFV3I4ao5/summarize` 返回 `200 true`，界面正确渲染 `Compaction handoff >`；随后在禁读文件条件下追问前期创建的 4 份交付件文件名，真实 OpenAI 准确完整回忆全部 4 个路径并以 `R10_COMPACT_FOLLOWUP_OK` 结束。
6. **阶段 5（真实会话回退 `POST /session/:id/rewind` + 磁盘物理回滚）**：
   - 真实 OpenAI 向 `src/calc.ts` 写入 `tempExperiment()`（`R10_TEMP_MARKER`）；`POST /session/.../rewind` 预览（`applyFiles: false`）返回 `200`（`checkpointCount: 1`，`affectedFiles` 命中 `src/calc.ts`）；执行回退并分支（`applyFiles: true, forkConversation: true`）返回 `200`（`filesReverted: true`，生成新分支会话 `ses_-zULTDwMJzzPW600d7WL`，顶部显示 `Forked from Read '...'` 胶囊）。
   - 验证磁盘 `src/calc.ts` 中 `R10_TEMP_MARKER` 已被物理回滚清除，且 `bun test` 通过（`1 pass / 0 fail`）。
7. **阶段 6（`LogViewer` 实时日志诊断 + 窄屏 `960×800` 深色布局审计）**：
   - 通过 `Ctrl+K` 执行 `Open Logs` 打开 `Logs` 诊断弹窗，人工复核确认实时结构化服务端日志（`GET /work-ledger`、`GET /continuous-goal/chat/...`、`runtime.memory.metrics`）、级别筛选（`DEBUG`）、关键词搜索与可展开 `> Details` 全部正常。
   - 该阶段暴露 **Bug #42**（`Settings -> General` 出现误报红条）与 **Bug #43**（`960×800` 收起侧栏时发现气泡遮挡 `FloatingStatusHud`），均已根因修复并复测通过。

### 二、发现与修复的 3 个缺陷（Bugs #42–#44）

1. **Bug #42（P1）：`loadMeta(..., { awaitVcs: false })` 被新请求取代时将 `AbortError` 泄漏至 `appStore.projectLoadIssues`**
   - **现象**：跨项目或并发刷新后打开 `Settings -> General`，健康 Git 项目持续出现红条 `"The project's folder and version control information could not be loaded."`（服务端仅记录旧请求被取消的 `499`，随后新请求 `200 OK`）。
   - **根因**：`packages/overlay/src/services/meta.ts` 中 `read.completion` 在 `!isCurrent()` 时正确吞掉过期的中止异常，但 `read.pathCompletion` 直接暴露了原始 `pathRead`（其在 `!isCurrent()` 时仍 `throw cause`）。`init.ts` 与 `config.ts` 调用 `loadMeta(..., { awaitVcs: false })` 并在 `Promise.allSettled` 中捕获到被取代的 `AbortError`，进而写入 `appStore.projectLoadIssues`。
   - **修复**：在 `packages/overlay/src/services/meta.ts` 中使 `read.pathCompletion` 统一按 `if (!isCurrent()) return; throw cause` 收敛过期中止，同时在 `awaitVcs: true` 分支挂载 `void read.pathCompletion.catch(() => undefined)` 避免未处理 Promise 拒绝；在 `packages/overlay/test/meta-project-scope.test.ts` 新增正向契约测试覆盖被取代中止静默收敛与当前真实失败照常抛错。
2. **Bug #43（P1）：窄屏（`960×800`）侧栏收起时左下角发现气泡遮挡 `FloatingStatusHud`**
   - **现象**：窗口缩至 `960×800` 且右侧停靠栏展开时，左侧栏自动收起（`#leftActivityShell[data-collapsed="true"]`），`.discovery-bubble-host`（`Local auth & models 8 ×`）下沉至 `bottom: var(--ui-gap-lg)` 并直接覆盖在底部的 `FloatingStatusHud`（`Goal · turns/steps`）之上。
   - **根因**：`packages/overlay/src/styles/surfaces/conn-banner.css` 仅将收起态气泡贴近左下角，未在“侧栏收起且气泡挂载”的对聊/全局 Dock 场景为底部输入栏与状态栏预留底部避让空间。
   - **修复**：在 `packages/overlay/src/styles/surfaces/conn-banner.css` 中，将收起态气泡锚定在 `bottom: var(--ui-gap-sm)`，并仅当 `body:has(#leftActivityShell[data-collapsed="true"]):has(.discovery-bubble-host)` 成立时为非首页 `#solidChatComposer` 预留 `padding-block-end: calc(44px * var(--ui-scale))`（并抬升 `.oc-global-dock-layer` 至 `bottom: calc(52px * var(--ui-scale))`）；侧栏展开或关闭气泡后自动归零。实测 `960×800` 对话态下 `FloatingStatusHud` 与气泡垂直净距 **17px**、0 重叠、0 横向溢出；`1440×900` 侧栏展开态气泡保持完全落在 `256px` 左侧栏投影内。
3. **Bug #44（P1）：`QuickOpenDialog`（`Ctrl+P`）聚焦已打开文件标签被反向同步 effect 回滚覆盖，且二进制文件误提供 `:line` 跳转**
   - **现象**：当右侧停靠栏当前处于其他文件标签（如 `metrics.csv` 或 `release-bundle.zip`）时，通过 `Ctrl+P` 选择已打开的 `docs/architecture-brief.md` 后停靠栏停留在原文件标签不切换，导致紧接着输入 `@Data` 符号搜索返回 0 项；此外对二进制 `.zip` 文件输入 `:5` 仍提示 `"Go to line 5 in release-bundle.zip"`。
   - **根因**：
     1. `packages/overlay/src/app/overlay-state.tsx` 中 `rightDockActiveTab` 到 `activeFileTabID` 的同步 `createEffect` 未用 `on(rightDockActiveTab, ...)` / `untrack(activeFileTabID)` 隔离，反而追踪了 `activeFileTabID()`。当 `openFileEditor` 聚焦已打开标签时，`batch()` 内先写 `activeFileTabID` 再递增 `fileEditorRevealRevision`，SolidJS 按写入顺序先执行该反向同步 effect，读到尚未切换的旧 `rightDockActiveTab()` 后立即调用 `selectFileTab(旧标签)` 将 `activeFileTabID` 覆盖回旧标签，随后 `fileEditorRevealRevision` effect 再把旧标签重新打开。
     2. `packages/overlay/src/components/QuickOpenDialog.tsx` 的 `activeTextFile` 未校验 `fileTabDraftText(current.id) !== undefined`（且目录比对未使用 `projectDirectoryKey`），致使二进制文件仍进入 `:line` 跳转路径。
   - **修复**：抽出单一事实来源 `packages/overlay/src/services/right-dock-file-sync.ts`（`bindRightDockFileTabSync`），通过 `on(rightDockActiveTab, ...)` + `untrack(activeFileTabID)` 彻底消除回滚竞态并由 `overlay-state.tsx` 直接复用；更新 `QuickOpenDialog.tsx` 使用 `projectDirectoryKey` 与 `fileTabDraftText(current.id) !== undefined` 守卫文本文件范围；在 `packages/overlay/test/file-workbench-multi-tab.test.ts` 新增响应式多标签聚焦/切换正向单测并加入 `packages/overlay/script/run-unit-tests.ts` 的 `REACTIVE_SERVICE_TESTS`。

### 三、最终验证门禁与复测证据

- **单元测试（`bun run --cwd packages/overlay script/run-unit-tests.ts`）**：
  - `test/meta-project-scope.test.ts`：**14 pass / 0 fail / 35 expect() calls**
  - `test/file-workbench-multi-tab.test.ts`：**6 pass / 0 fail / 45 expect() calls**
  - `test/quick-open-query.test.ts`：**4 pass / 0 fail / 14 expect() calls**
  - `test/right-dock-store.test.ts`：**10 pass / 0 fail / 71 expect() calls**
- **静态与构建检查**：
  - `bun run --cwd packages/overlay check:i18n`：**ok (2 locales, 5380 top-level keys)**
  - `bun run --cwd packages/overlay check:css-tokens`：**pass**
  - `bun run --cwd packages/overlay typecheck`：**0 errors**
  - `bun run --cwd packages/overlay build`：**✓ built（`main-BdS3JmZ_.js`）+ renderer public surface check passed**
- **可见桌面端 GUI 修复复测（`headless: false`，新产物 `main-BdS3JmZ_.js`，全程 0 Console Error / 0 Page Error / 0 HTTP >= 400）**：
  - Bug #42：高频 Alpha ↔ Beta 切换后 `Settings -> General` 0 红条错误（人工复核 `r10-15-bug42-general-clean.png`）。
  - Bug #44：二进制 `release-bundle.zip` 下 `@` / `:5` 均正确提示先打开文本文件；`Ctrl+P` 切回已打开的 `architecture-brief.md` 立即切换右侧停靠栏，随后 `@Data` 命中 `H2 Data Flow L14` 并可跳转，`:5` 正确匹配 `architecture-brief.md`（人工复核 `r10-16-bug44-quickopen-symbols.png`）。
  - `ZipPreview` 成员展开与 `LogViewer` 弹窗：完整验证（人工复核 `r10-16b-zip-members-expanded.png`、`r10-17-log-viewer-open.png`）。
  - Bug #43：`960×800` 对话态下 `Local auth & models 8 ×` 与 `FloatingStatusHud` 垂直净距 17px、0 重叠、0 横向溢出，`1440×900` 侧栏展开态气泡位于左侧栏投影内（人工复核 `r10-18b-bug43-conv-960px.png`、`r10-19b-bug43-conv-1440px.png`）。
- **收尾**：已停止隔离服务端后台任务，确认无残留测试进程。
