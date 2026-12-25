# Windows 启动即报 `WorkspaceLocationError`（过期 `workspaceTaskID` 持久指针自愈与同项目/删除清理）根因修复方案

## Recall

- **用户原始要求**：用户在 Windows 打开 OpenCorvus `v0.3.11` 桌面端即出现报错（“windows打开就出问题了”），并附真实桌面端截图：顶部红框显示 `Could not open this workspace link` / `WorkspaceLocationError: Task tsk_g00VXMejke00KwIb9xRv is unavailable in the global task index`，左侧栏显示 `Workspace 52bdc2` 等项目，左下角状态为 `v0.3.11 • Online`。
- **验收指标**：
  1. 无显式 URL（Uniform Resource Locator，统一资源定位符）参数冷启动或重连时，若持久化设置中的 `workspaceTaskID` 经 `GET /global/tasks?taskID=...&limit=1` 返回 HTTP 200 且确认已不存在于全局任务索引中，必须自动清理过期的 `workspaceTaskID` / `workspaceDirectory` 持久化指针、记录结构化告警日志并平滑停留在当前项目首页，不得弹出“无法打开此工作区链接”报错，也不得擅自改选其他任务。
  2. 显式携带 `?taskID=<missing>` 的工作区深链接仍必须按既有契约抛出 `WorkspaceLocationError` 并展示 `Could not open this workspace link` 及详情；网络/服务端读取失败或任务水合失败仍可见报错且不得误删用户保存的 `workspaceTaskID`。
  3. 当有效 `workspaceTaskID` 归属与当前启动目录不同的项目时，`restoreInitialWorkspace` 不得提前改写 `settingsStore.directory` 导致 `selectTask` 跳过 `applyDirectory` 或失败后目录未回滚。
  4. 同项目切换至项目首页、Chat/Work 会话或 Mission、删除/归档非当前选中的已保存任务、以及删除项目（含 Windows 路径大小写/分隔符差异或非活动项目）时，均同步清理过期的 `workspaceTaskID` / `workspaceDirectory` / `savedDirectory`。
  5. 通过聚焦非 UI（User Interface，用户界面）正向契约测试、Overlay 构建与类型检查、文档/架构索引检查，并在隔离服务的真实可见 Web UI 页面通过人工查看截图验收。
- **硬约束**：
  - 不操作、不重启、不关闭用户正在使用的 OpenCorvus 窗口与本机 `%LOCALAPPDATA%\OpenCorvus` 用户数据。
  - 保留工作区中现有的 29 个无关未提交修改文件，绝不混入本次提交。
  - 禁止新增、修改或运行任何 UI 自动化测试（含 DOM/组件渲染/Playwright test/文案断言）；UI 验收仅使用隔离服务真实可见 GUI 页面与人工查看截图。
  - 遵循 `specs/current/architecture/05-config.md` 与 `07-panel.md` 单一事实源，同步更新架构规格与索引。
- **已读资料与全仓搜索证据**：
  - 已检查本机只读现场：`%LOCALAPPDATA%\OpenCorvus\config\overlay.jsonc` 持有 `"workspaceTaskID": "tsk_g00VXMejke00KwIb9xRv"` 与 `"workspaceDirectory": "C:\\Users\\hengu\\AppData\\Local\\opencorvus\\data\\projects\\2026\\10\\07\\5bb47c95-ee39-4726-9780-92f13f52bdc2"`；`%LOCALAPPDATA%\OpenCorvus\data\opencorvus.db` 已正常升级至 `PRAGMA user_version = 27`，其中 `engine_task` 行数为 `0`（历史库于 `2026-12-13` OCV2 重建归档至 `legacy-backups`）。
  - 已读代码与历史规格：`packages/overlay/src/services/init.ts`、`workspace-location.ts`、`task.ts`、`workspace.ts`、`workspace/selection.ts`、`workspace/scope.ts`、`workspace/projects.ts`、`conversation-session.ts`、`diagnostics.ts`、`store/settings.ts`、`app/navigation.ts`、`app/work-ledger-actions.ts`、`components/App.tsx`、`main.tsx`、`packages/opencorvus/src/server/routes/orchestrator-reads.ts`、`packages/opencorvus/src/task-api/queries.ts`、`packages/opencorvus/src/engine/store.ts`、`specs/current/architecture/05-config.md`、`07-panel.md`、`specs/records/2026-10/2026-10-19-workspace-location-read-failure.md`、`specs/records/2026-11/2026-11-02-startup-selection.md`。
  - 全仓搜索覆盖 `WorkspaceLocationError`、`workspaceTaskID`、`workspaceDirectory`、`restoreInitialWorkspace`、`restoreInitialWorkspaceLocation`、`applyDirectory`、`leaveUnavailableProject`、`deleteProjectState` 与 `global/tasks` 的全部定义、调用点与现有非 UI 测试。

## 问题深度与影响面分析

### 1. 可观察现象

用户在 Windows 打开桌面端 OpenCorvus `v0.3.11`（无 URL 查询参数，应用已正常连接后端并显示 `Online`）后，主区域顶部立即渲染红色错误横幅：`Could not open this workspace link`，展开 `Details` 显示 `WorkspaceLocationError: Task tsk_g00VXMejke00KwIb9xRv is unavailable in the global task index` 及 6 层调用栈（`restoreTaskSelection` → `restoreInitialWorkspace` → `settleWorkspaceRestore` → `recoverWorkspace` → `initApp` → `main`）。且每次关闭重启都会重复出现。

### 2. 直接触发点与数据/控制流根因

1. **冷启动持久偏好与显式深链接混用同一失败路径且无自愈**：
   - `packages/overlay/src/services/init.ts` 中 `restoreInitialWorkspace`（冷启动/重连，无 URL 定位参数）直接复用显式 URL 链接的 `restoreTaskSelection`。
   - `overlay.jsonc` 位于 `config/` 目录，生命周期独立于 `data/opencorvus.db`。当数据库经历 OCV2 基线重建、任务在其他端/CLI（Command Line Interface，命令行界面）被删除、或更换/重置服务端数据库后，`GET /global/tasks?taskID=<id>&limit=1` 返回 HTTP 200 `{ tasks: [] }`，确证该任务已不存在。
   - 现有代码将其按显式坏链接处理，抛出 `WorkspaceLocationError` 展示“无法打开此工作区链接”，且**从不清理 `overlay.jsonc` 中的失效 `workspaceTaskID`**，导致用户陷入每次启动必报错的死循环。
2. **`restoreInitialWorkspace` 的 `moved` 预改写破坏目录一致性与回滚**：
   - `init.ts` 在调用 `restoreTaskSelection` 之前就通过 `if (moved)` 直接改写 `settingsStore.directory = workspaceDirectory` 并递增 `directoryEpoch`。
   - 一方面，如果 `restoreTaskSelection` 抛出异常，后续回滚代码块不可达，`settingsStore.directory` 被永久污染；另一方面，即使任务存在，由于 `settingsStore.directory` 已被提前改成目标目录，`selectTask` 判断 `taskDirectory !== settingsStore.directory` 为 `false`，反而跳过 `applyDirectory` 导致目标项目的 `config`/`path`/`vcs`/`extensions`/`memory` 未重新加载。
3. **同项目导航与删除路径存在四处 `workspaceTaskID` 泄漏**：
   - `packages/overlay/src/services/workspace/selection.ts` 中 `applyDirectory` 在 `next === curDir` 早返回分支未清理已保存的 `workspaceTaskID` / `workspaceDirectory`。导致用户在当前项目中点击项目首页（`selectWorkLedgerProject`）、或从任务切换至同项目的 Chat/Work 会话（`selectConversationSession`）或 Mission（`openMissionSession`）时，旧 `workspaceTaskID` 继续残留在 `overlay.jsonc` 中（而跨项目切换却会清理，行为分裂）。这也意味着用户即便在当前项目内操作，也无法清除上述启动死循环。
   - `packages/overlay/src/services/task.ts` 中 `reconcileRemovedTaskAfterCommit` 仅在 `activeTaskID() === taskID` 时清理选择；当删除或归档非当前选中但仍记录在 `settingsStore.workspaceTaskID` 中的任务时，失效指针残留。
   - `packages/overlay/src/app/work-ledger-actions.ts` 中 `deleteWorkLedgerProject` 使用原始字符串严格比较 `activeDirectory().trim() === projectDirectory`，在 Windows 路径大小写（如 `OpenCorvus` vs `opencorvus`）或分隔符差异下会失配，且不清理非活动项目在 `savedDirectory` / `workspaceDirectory` / `workspaceTaskID` 中的残留。
   - `packages/overlay/src/services/workspace.ts` 中 `leaveUnavailableProject` 仅检查 `activeDirectory()` 与 `settingsStore.directory`，未检查 `settingsStore.savedDirectory` 与 `settingsStore.workspaceDirectory`。

### 3. 旧路径未根治原因

- `2026-10-19` 与 `2026-11-02` 的改动重点解决显式 URL 失效诊断以及移除从 `global/tasks` 首屏擅自挑取其他活动任务的旧 picker，未区分“显式 URL 链接目标缺失”与“本地持久偏好指向已被清理的旧任务”，也未审计同项目早返回和删除链路对 `workspaceTaskID` 的持久清理。
- 对比而言，已缺失的 `directory` 在启动时早已通过 `isMissingProjectDirectoryError` → `leaveUnavailableProject` 自动清理持久指针并进入可用界面；`workspaceTaskID` 却缺少对等的确定性缺席退休机制。

### 4. 影响面、排除项与风险评估

- **触及模块**：
  - `packages/overlay/src/services/init.ts`
  - `packages/overlay/src/services/workspace/selection.ts`
  - `packages/overlay/src/services/task.ts`
  - `packages/overlay/src/services/workspace.ts`
  - `packages/overlay/src/app/work-ledger-actions.ts`
  - `specs/current/architecture/05-config.md`、`07-panel.md`
  - 新增聚焦非 UI 契约测试 `packages/overlay/test/workspace-startup-restore.test.ts`
- **明确排除项**：
  - 后端 Task/Mission/Session 调度、队列、唤醒、执行轮次、数据库 schema（结构）与持久化设置格式均无异常，不在本次修改范围内。经检查，`opencorvus.db` 已正常迁移至 v27，`GET /global/tasks?taskID=...` 精确查询逻辑本身正确。
- **风险与并发防线**：
  - 清理过期 `workspaceTaskID` 时必须仅在 `GET /global/tasks?taskID=...&limit=1` 返回 HTTP 200 且合法数组 `tasks` 确证缺席时触发；HTTP/网络错误、非法响应或有匹配行但 `directory` 异常的损坏记录均保留原有可见错误且不删偏好。
  - 写入 `saveSettings` 时通过 `prepare.assertCurrent` 校验当前 `ApiAuthority`、`selectionEpoch` 与 `settingsStore.workspaceTaskID === taskID`，防止用户并发点击新任务或切换服务端时被旧清理写覆盖。

## 实施方案

1. **`packages/overlay/src/services/init.ts`**：
   - 抽取 `lookupGlobalTaskDirectory(taskID, authority, selectionEpoch)`，区分 `found`、`absent`、`superseded`，并对非数组响应显式抛错、对匹配行缺失目录抛出 `WorkspaceLocationError`。
   - 保留 `restoreTaskSelection` 供显式 URL `?taskID=...` 与清空任务使用，遇到 `absent` 继续抛出 `WorkspaceLocationError`。
   - 新增 `restoreSavedTaskPreference` 与 `retireUnavailableSavedTaskPreference` 供 `restoreInitialWorkspace` 使用：
     - 删除过时的 `if (moved)` 提前改写 `settingsStore.directory` 分支，跨项目任务由 `selectTask` 内部的 `applyDirectory` 完整切换并加载项目作用域。
     - 当 `lookup.kind === "absent"` 时记录 `AppLog.warn`，在 `authority` + `selectionEpoch` 仍归属当前启动轮次前提下通过 `saveSettings` 退休过期的 `workspaceTaskID` / `workspaceDirectory`（若存在残留任务选择则经 `selectTask("")` 清理），返回 `false` 保持当前项目首页。
2. **`packages/overlay/src/services/workspace/selection.ts`**：
   - 在 `applyDirectory` 的同目录分支中，若 `boardStore.selectedSource?.kind !== "task"` 且存在非空 `workspaceTaskID` 或 `workspaceDirectory`，同步清空这两个字段并在 `options.persist !== false` 时通过 `saveSettings` 持久化。
3. **`packages/overlay/src/services/task.ts`**：
   - 在 `reconcileRemovedTaskAfterCommit` 中，当被归档/删除的 `taskID` 非当前活动任务但等于 `settingsStore.workspaceTaskID.trim()` 时，同步清空并保存 `workspaceTaskID` / `workspaceDirectory`。
4. **`packages/overlay/src/services/workspace.ts` 与 `packages/overlay/src/app/work-ledger-actions.ts`**：
   - `leaveUnavailableProject` 扩展匹配 `settingsStore.savedDirectory` 与 `settingsStore.workspaceDirectory`（统一用 `projectDirectoryKey` 归一化 Windows 路径），按实际命中字段精确清理并保存。
   - `deleteWorkLedgerProject` 直接调用 `leaveUnavailableProject(projectDirectory)`，移除对原始字符串 `===` 的前置过滤。
5. **文档与测试**：
   - 更新 `specs/current/architecture/05-config.md` 与 `07-panel.md`，明确显式链接缺失与冷启动失效持久偏好的不同结算语义，以及同项目切换/删除清理契约。
   - 新增非 UI 服务正向契约测试 `packages/overlay/test/workspace-startup-restore.test.ts`，覆盖：过期持久 `workspaceTaskID` 自动退休且保持首页、显式 `?taskID=...` 链接缺失仍报 `WorkspaceLocationError`、读取失败保留持久指针并报错、跨项目有效 `workspaceTaskID` 完整恢复、同项目 `applyDirectory` 与非活动任务删除及 Windows 路径大小写差异下 `leaveUnavailableProject` 清理。
   - 启动隔离开发服务并通过 Node.js 可见 GUI 浏览器实测冷启动自愈、显式失效链接诊断及侧边栏恢复，人工查看全部截图确认后记录结果并提交推送。

## 验证与交付记录

- **聚焦非 UI 契约测试**（`bun run --cwd packages/overlay script/run-unit-tests.ts ...`，全部 exit 0）：
  - `test/workspace-startup-restore.test.ts`：8 pass / 0 fail（覆盖冷启动过期 `workspaceTaskID` 自愈退休并保首页、显式 `?taskID=...` 缺失抛 `WorkspaceLocationError`、HTTP 500 与非数组响应可见报错且保留保存指针、同项目 `applyDirectory` 清理项目首页与会话视图、删除非活动任务清理、Windows 路径大小写/分隔符下 `leaveUnavailableProject` 清理非活动与活动项目、并发用户新选择抢占不覆盖新设置）。
  - 回归套件：`project-configuration-ownership.test.ts`（22 pass）、`settings-startup-directory.test.ts`（3 pass）、`workspace-directory-recovery.test.ts`（1 pass）、`git-init-current.test.ts`（13 pass）、`archive-state.test.ts`（11 pass）、`settings-save-transaction.test.ts`（12 pass）。
- **静态检查与构建**（全部 exit 0）：
  - `bun run --cwd packages/overlay typecheck`
  - `bun run --cwd packages/overlay check:i18n`（2 locales, 5618 top-level keys）
  - `bun run --cwd packages/overlay build`（`main-iVBxUxxD.js` + `renderer public surface check passed`）
  - `bun run check:architecture-index`（21 current documents indexed, 87 local Markdown targets verified）
  - `bun run docs:check`（474 ops, 28 groups）
  - `bun run api:routes-check`（7 rules, 69 files, 14 streams）
- **真实可见 Web UI 验收**（隔离 `OPENCORVUS_HOME` + 独立端口 `127.0.0.1:52074` + Node.js 有头 Chromium，未触碰用户运行中窗口或 `%LOCALAPPDATA%\OpenCorvus`）：
  - 实测服务返回新构建 `assets/main-iVBxUxxD.js`。
  - 向隔离浏览器 IndexedDB 注入与现场一致的过期 `workspaceTaskID: "tsk_g00VXMejke00KwIb9xRv"` 后冷启动 `/ui`：发送 `GET /global/tasks?taskID=tsk_g00VXMejke00KwIb9xRv&limit=1`（200 `{ tasks: [] }`）后自动退休 `workspaceTaskID` / `workspaceDirectory`，截图确认干净展示 `Let's work on demo-project` 与 `Online`，无红框报错。
  - 二次冷启动 `/ui`：不再发起失效 `taskID` 查询，截图确认保持干净项目首页。
  - 显式访问 `/ui?taskID=tsk_g00VXMejke00KwIb9xRv`：截图确认仍展示 `Could not open this workspace link` 与展开后的 `WorkspaceLocationError` 详情。
  - 点击侧边栏 `demo-project`：截图确认错误横幅清除并回到可输入项目首页。
- **用户本机现场说明**：未改动用户当前运行中的 `v0.3.11` 进程与 `%LOCALAPPDATA%\OpenCorvus\config\overlay.jsonc`。升级包含本次修复的版本后首次打开将自动退休该过期 `workspaceTaskID`；若用户希望在当前已安装 `v0.3.11` 上立刻消除弹窗，只需点击侧边栏其他项目切换一次目录（或在关闭应用后删除 `overlay.jsonc` 中的 `workspaceTaskID`/`workspaceDirectory` 字段）即可。
