# OpenCorvus 右侧栏（Right Dock）对标 SOTA 深度分析与完整重构方案

> 日期：2026-12-18
> 范围：
> - `packages/opencorvus`（`src/system-terminal/profile.ts`、`src/server/project-route-context.ts`、`src/file/ripgrep.ts`、`src/server/routes/file.ts`、`test/server/file-find-options.test.ts`、`test/server/pty-project-identity.test.ts` 及同步生成的 OpenAPI / SDK / API 文档）
> - `packages/overlay`（`src/store/right-dock.ts`、`src/services/pty.ts`、`src/services/workspace-search.ts`、`src/services/file-workbench.ts`、`src/components/RightDock.tsx`、`src/components/TerminalPanel.tsx`、`src/components/WorkspaceSearchPanel.tsx`、`src/components/ChangesPanel.tsx`、`src/components/FileEditorPane.tsx`、`src/components/ChatHeaderRightDockToggle.tsx`、`src/components/CommandPalette.tsx`、`src/components/App.tsx`、`src/main.tsx`、`src/styles/surfaces/{workspace,inspector}.css`、`src/i18n/{en-US,zh-CN}.json` 及正向单元测试）

## Recall

- **用户原始要求**：
  - `分析现在的opencorvus的右侧栏相比于sota缺乏了那些feature，有哪些不成熟的地方，给出完整成熟的重构方案并实施。`
- **验收指标**：
  1. **补齐 SOTA（State of the Art，当前业界最先进水平）级核心工作台能力**：
     - 集成实时交互终端（Integrated PTY Terminal）：对接后端既有 `/pty` 与 `/terminal/profiles` 与前端 `@xterm/xterm`，支持多终端标签、Shell Profile 选择、实时输入/输出 SSE（Server-Sent Events，服务端推送事件）流、自适应行列尺寸、终端内搜索、清屏、重启、主题色板实时同步与退出态反馈；无项目配置时自动发现本机 Shell，且在无可执行模型时仍可通过项目身份准入正常启动。
     - 全项目全文搜索面板（Workspace Full-Text Search）：扩展后端 `GET /find` 支持 `limit`、`caseSensitive`、`fixedStrings`、`glob`，前端提供防抖搜索、大小写/正则/文件过滤切换、按文件分组折叠结果、匹配高亮与点击精准跳转编辑器行号/列号。
     - 审阅面板（Review / Diff）补齐 Git 工作区实时变更视图：对接后端已有但未接入的 `GET /vcs/diff`（支持 Working Tree / Branch），与既有对话工具变更视图无缝切换。
     - 文件编辑器多文件快速切换与脏状态联动：在保留 `selectedFileTarget` 单一草稿所有权与全部未保存/重命名原子锁契约的前提下，提供最近打开文件快速切换器，并将未保存状态实时同步到右侧栏标签的脏状态圆点。
  2. **重构右侧栏标签与容器交互至 SOTA 水准**：
     - 单一事实源状态管理：升级 `store/right-dock.ts` 收敛开关、专注展开、标签列表、固定（Pin）、拖拽重排、关闭撤销栈（Reopen Closed Tab）与菜单状态，彻底消除 `main.tsx` 中 `centerWorkbenchPanels` 将主对话与右侧工具混排的遗留耦合。
     - 专注展开 / 还原模式（Expand / Restore）：右侧栏任意面板均可一键全工作区宽屏展开/还原（不卸载主对话 DOM），并支持双击分割线在默认宽度与宽屏 50/50 预设间切换。
     - 专业标签交互：完整标签右键菜单（固定/取消固定、关闭、关闭其他、关闭右侧、关闭全部、重新打开已关闭标签）、鼠标中键关闭、指针拖拽重排、溢出菜单角标计数 + 单项内联关闭、标签实时状态徽标（变更文件数、未保存圆点、终端运行状态、交付物数量、活跃子代理数、目标验收进度）。
     - 成熟信息架构与键盘效率：分组工具目录（Workspace / Inspect & Review / Task Context）、`+` 菜单已打开项改为聚焦跳转而非禁用灰掉、带简介与快捷键的空态启动页、顶栏触发按钮活跃状态指示点、全套工作台快捷键与命令面板（Command Palette）全覆盖。
     - 合理的生命周期收敛：同项目切换会话保留已固定标签与项目级工作台工具（Terminal / Explorer / Search / File），只收敛上一会话专属的临时产物与子代理上下文。
  3. **质量与验收门槛**：
     - 新增非 UI（User Interface，用户界面）后端与前端正向单元测试并全部通过；
     - 同步 OpenAPI / SDK / 双语 API 文档，`api:routes-check`、`docs:check`、`check:architecture-index`、`check:i18n`、`check:css-tokens`、`typecheck`、`build` 全通过；
     - 隔离服务 + Node.js Playwright 真实可见桌面浏览器 GUI（Graphical User Interface，图形用户界面）全链路交互验证与人工逐张看图复核（覆盖亮色/暗色主题与 `en-US` / `zh-CN` 双语，控制台 0 报错）。
- **硬约束**：
  - 严格遵守 `AGENTS.md`：根因修复、单一事实源、无平行 fallback、全量双语国际化、全量设计 Token、禁止新增或运行任何 UI 自动化测试、保留工作区无关改动、完成后独立提交并自动拉取合并推送。
- **已读资料与全仓搜索结果**：
  - 已详读 `specs/current/architecture/07-panel.md`、`specs/records/2026-12/2026-12-18-unified-right-dock-opener.md`、`specs/records/2026-12/2026-12-18-harness-ux-checklist-and-sol61-audit.md`。
  - 已逐行审计 `packages/overlay/src/components/{RightDock,App,ChatHeaderRightDockToggle,CommandPalette,FileEditorPane,FileExplorerPanel,ChangesPanel,FileChangesView,BrowserPreviewPanel,ProjectDeliveries,ScreenshotBrowserPanel,SubagentConversationPanel,SideChatPanel,Board,TaskDirBar}.tsx`、`packages/overlay/src/store/{right-dock,settings}.ts`、`packages/overlay/src/services/{file-workbench,right-dock-artifact,diff,pane,host-transport}.ts`、`packages/overlay/src/styles/{surfaces/workspace,surfaces/inspector,tokens/design-language}.css`、`packages/overlay/src/main.tsx`。
  - 已核对后端 `packages/opencorvus/src/server/routes/{app,pty,terminal,file}.ts`、`packages/opencorvus/src/server/project-route-context.ts`、`packages/opencorvus/src/pty/{index,host}.ts`、`packages/opencorvus/src/system-terminal/profile.ts`、`packages/opencorvus/src/file/ripgrep.ts`、`packages/opencorvus/src/project/vcs.ts`。

---

## 一、现状与 SOTA 对标差距分析

对比当前业界 SOTA AI Agent 工作台（Cursor / Windsurf / VS Code 辅助侧栏、Codex Desktop、Claude Artifacts / OpenAI Canvas、Devin、Replit Agent Workbench、Zed），OpenCorvus 右侧栏存在以下三大类共 14 项关键短板与不成熟设计：

### 1. 缺失的核心 SOTA 能力（3 项高价值缺口）

| 能力域 | SOTA 标杆 | OpenCorvus 现状与代码证据 |
| --- | --- | --- |
| **集成交互终端（Integrated PTY Terminal）** | 支持多标签真实终端、Shell Profile 选择、自适应尺寸、输出搜索、清屏与重启 | 后端已有完整 `/pty`（SSE 流+输入+Resize）与 `/terminal/profiles`，前端已装 `@xterm/xterm@6.0.0` + `fit`/`search` 插件，但右侧栏**完全无终端面板**；且 `/pty` 未纳入 `PROJECT_IDENTITY_ROUTE_KEYS`，`TerminalProfile.list()` 无配置时直接报错而非使用内置 `setupDefaultProfile()` |
| **全项目内容搜索（Workspace Search）** | Ripgrep 驱动的全文检索，支持大小写/正则/Glob、按文件分组与点击跳行 | `FileExplorerPanel` 只有按文件名搜索（`/find/file`），无内容搜索；后端 `GET /find` 硬编码 `limit: 10` 且无选项参数 |
| **Git 工作区实时 Diff 审查** | Review 面板同时支持对话改动与 Git 工作区/分支真实 Diff | 后端已有 `GET /vcs/diff?mode=git\|branch`（零前端调用者）；`ChangesPanel.tsx` 仅显示会话工具改动，工作区手动或终端改动完全不可见 |

### 2. 不成熟的标签栏与容器交互（7 项体验痛点）

1. **无标签右键菜单**：不支持固定/取消固定、关闭其他、关闭右侧、关闭全部、重新打开已关闭标签。
2. **无中键关闭、无固定标签（Pin）、无拖拽重排**：溢出算法机械倒序保留，多标签并行操作时排序失控。
3. **无专注展开 / 最大化模式与分割线快捷预设**：最大宽度被写死在 `--ui-right-dock-max-width: 960px`，宽屏看代码/Diff/终端/网页局促，双击分割线无响应。
4. **标签缺少实时状态徽标（Live Badges）**：无法一眼区分文件是否未保存、Diff 有几个文件、终端是否在运行、子 Agent 活跃数与交付物数。
5. **溢出菜单（`...`）缺少计数角标与快捷关闭**：看不出隐藏了几个标签，也无法直接关闭隐藏标签。
6. **`+` 菜单与空态启动页信息架构粗糙**：`addMenuGroups()` 硬编码数组切片且无分组标题，已打开的单例工具直接 `disabled` 灰掉（无法借此跳转聚焦）；空态页只有无说明的纯按钮列表。
7. **键盘快捷键与命令面板覆盖薄弱**：缺少右侧栏显隐、快速唤起终端/搜索/文件树、切标签、关闭当前标签的快捷键；`CommandPalette` 仅收录了 `workspace:files` 1 项右侧栏工具。

### 3. 架构与生命周期技术债（4 项结构问题）

1. **状态碎片化耦合在 4186 行的 `main.tsx` 中**：`centerWorkbenchPanels` 把左侧主对话 `conversation` 与右侧工具标签混在一个数组里，多处硬编码过滤；`store/right-dock.ts` 仅有 13 行开关信号。
2. **切会话粗暴清空工作台**：`resetCenterWorkbenchToPrimaryPanel` 每次切换会话都强制关闭右侧栏并丢弃用户正在使用的终端/文件树/搜索面板。
3. **无关闭历史恢复（Reopen Closed Tab）**：误关文档、网页、交互 Artifact 或终端后无法一键恢复。
4. **单文件槽位无最近文件切换**：点开新文件会立即覆盖当前视图，缺少轻量多文件往返切换入口（且不破坏既有单一草稿原子锁契约）。

---

## 二、成熟重构方案

### 模块 1：后端终端与全文搜索能力收口（`packages/opencorvus`）

1. **零配置默认 Shell Profile 解析（`src/system-terminal/profile.ts`）**：
   - `registry()` 在项目配置未显式声明 `terminal.profiles` 时，直接使用同文件已有的 `setupDefaultProfile()` 动态构建当前平台可用 Shell 列表（Windows：Windows PowerShell / PowerShell / Command Prompt / Git Bash；Unix：Bash / Zsh / Fish），既保留用户自定义配置优先权，又实现免配置开箱即用。
2. **项目身份级路由准入（`src/server/project-route-context.ts`）**：
   - 将 `GET /terminal/profiles`、`POST /terminal/open`、`GET /pty`、`POST /pty` 及 `GET/PUT/DELETE /pty/:ptyID`、`GET /pty/:ptyID/output`、`POST /pty/:ptyID/input` 纳入 `identity` 作用域，免模型启动即可使用集成终端。
3. **增强全项目全文搜索接口（`src/file/ripgrep.ts` + `src/server/routes/file.ts`）**：
   - `Ripgrep.searchHost` 新增可选 `caseSensitive?: boolean`（默认 `false`，使用 `--ignore-case`）、`fixedStrings?: boolean`（为 `true` 时使用 `--fixed-strings`）；
   - `GET /find` 查询参数扩展为：`pattern`（必填）、`limit`（可选整数 `1..500`，默认 `100`）、`caseSensitive`（`"true" | "false"`）、`fixedStrings`（`"true" | "false"`）、`glob`（可选字符串，逗号分隔多 glob）；
   - 同步重新生成 OpenAPI、JS SDK 与双语 API 参考文档。

### 模块 2：Right Dock 单一事实源状态机（`packages/overlay/src/store/right-dock.ts`）

将 `store/right-dock.ts` 重构为完整的单一事实源（删除 `main.tsx` 中 `centerWorkbenchPanels`、`selectedCenterWorkbenchTabID`、`rightDockAddMenuOpen`、`rightDockOverflowMenuOpen` 及 `removeCenterWorkbenchTabs` 等并行碎片）：

- 面板类型扩展为 13 种：`explorer` | `search` | `terminal` | `diff` | `browser` | `deliveries` | `screenshots` | `requirements` | `goals` | `file` | `artifact` | `subagent` | `side-chat`。
- 标签数据结构 `RightDockTab`：`{ id, panel, pinned?, taskPreview?, initialUrl?, profileID?, title? }`。
- 完整纯函数操作：
  - 打开/聚焦（单例面板去重聚焦；`browser` / `terminal` / `artifact` 原生多实例）；
  - 固定/取消固定（固定标签始终聚集在列表最左侧并受溢出与批量关闭保护）；
  - 拖拽重排（严格区分固定区与普通区边界，保证顺序稳定）；
  - 批量关闭（关闭其他、关闭右侧、关闭全部，均自动跳过固定标签，并在文件标签存在未保存草稿时通过异步关闭回调走标准确认流程）；
  - 关闭撤销栈 `closedHistory`（最多 20 条，支持一键恢复最近关闭的面板/网页/文件/Artifact）；
  - 专注展开态 `rightDockExpanded`（铺满 `.workspace-main`，保留对话挂载，支持 `Esc` / 按钮 / 命令面板还原）；
  - 生命周期收敛 `reconcileRightDockForContextChange(scope: "same-project" | "project-changed")`：同项目切换会话保留已固定标签与工作区工具（`explorer` / `search` / `terminal` / `file` / 非任务预览 `browser`），仅清理上一会话专属的 `artifact` / `subagent` / `taskPreview`；跨项目切换按新项目清理旧项目绑定终端与文件上下文。

### 模块 3：新增 SOTA 级原生面板与已有面板升级

1. **集成实时终端面板（`src/services/pty.ts` + `src/components/TerminalPanel.tsx`）**：
   - 封装 `/terminal/profiles`、`/pty`（list/create/update/delete/input）与 `/pty/:id/output`（经 `HostTransport.openStream` 消费 `PtyOutputStreamEvent` SSE 流与 cursor 重放）；
   - 顶部工具栏：Shell Profile 切换/新建、工作目录与进程状态徽标（运行中/已退出）、搜索框开关（`@xterm/addon-search`）、清屏、重启会话、复制选区；
   - 主体挂载全高 `@xterm/xterm`，跟随 `observeAppliedTheme` 同步亮/暗色主题调色板、`ResizeObserver` + `FitAddon` 自适应行列并防抖 `PUT /pty/:id` 同步后端 PTY 尺寸；
   - 运行态通过回调/信号实时反馈至 Right Dock 标签徽标。
2. **全项目全文搜索面板（`src/services/workspace-search.ts` + `src/components/WorkspaceSearchPanel.tsx`）**：
   - 调用增强版 `GET /find`，支持 180ms 防抖与 Enter 即搜、AbortController 取消并发旧请求；
   - 搜索选项栏：区分大小写（`Aa`）、正则表达式（`.*`）、可折叠文件过滤（包含/排除 Glob）；
   - 按文件分组的结果列表（支持分组折叠/全部展开收起、文件图标、命中数徽标、精确 submatch 高亮片段），点击行调用 `openFileEditor(path, { directory }, { startLine, endLine, startColumn })` 直开右侧编辑器精准定位。
3. **审阅面板接入 Git 工作区 Diff（`src/services/diff.ts` + `src/components/ChangesPanel.tsx`）**：
   - 新增 `loadVcsDiffChangeGroups(mode, directory, authority)` 调用 `GET /vcs/diff?mode=git|branch`，将统一补丁无损解析为 `before` / `after`（或诚实标记二进制/截断补丁），产出标准 `ChangeGroup`；
   - `ChangesPanel` 顶部增加干净的 `SegmentedControl` 切换「会话变更（Session）」「Git 工作区（Working Tree）」「分支差异（Branch）」及手动刷新按钮，并复用全部 `FileChangesView` + `DiffPreviewPanel` 审查体验。
4. **文件编辑器最近文件快速切换（`src/services/file-workbench.ts` + `src/components/FileEditorPane.tsx`）**：
   - 在 `file-workbench.ts` 新增纯导航的 `recentFileTargets` 信号（最多保留当前项目最近 12 个打开过的项目/源码文件，在文件重命名或删除时同步更新/剔除）；
   - 在 `FileEditorPane` 头部增加紧凑的最近文件下拉切换按钮（当存在 ≥ 2 个最近文件时显示），并导出 `hasUnsavedFileChanges` 响应信号驱动右侧栏 `file` 标签的未保存圆点。

### 模块 4：Right Dock 外壳、快捷入口、快捷键与命令面板全量升级

1. **`RightDock.tsx` 与 `workspace.css`**：
   - 分组工具目录（Workspace / Inspect & Review / Task Context），用于 `+` 下拉菜单与空态卡片启动页；
   - `+` 菜单对已打开单例工具显示勾选/活跃指示点并支持直接聚焦，不再禁用灰掉；
   - 每个标签支持：动态图标 + 动态标题 + 实时状态徽标/状态点 + 固定图钉指示 + 右键菜单（固定/取消固定、展开/还原、关闭、关闭其他、关闭右侧、关闭全部、重新打开已关闭标签）+ 中键关闭 + 拖拽重排；
   - 溢出菜单按钮显示隐藏标签数角标，菜单项支持点击切换与内联关闭按钮；
   - 头部新增「展开 / 还原（Expand / Restore）」按钮（`.workspace-main[data-right-dock-expanded="true"]` 隐藏左侧对话翼并让右侧栏全宽展示）；
   - 双击 `#rightDockResizer` 在默认宽度与 50/50 宽屏间切换。
2. **`ChatHeaderRightDockToggle.tsx`**：
   - 当右侧栏折叠但存在打开标签、运行中终端或未保存文件草稿时，显示状态圆点与包含快捷键的清晰提示。
3. **全局快捷键与 `CommandPalette.tsx`**：
   - 全局快捷键：`Ctrl/Cmd + Shift + B`（切换右侧栏显隐）、`Ctrl + \``（打开/切换终端）、`Ctrl/Cmd + Shift + F`（打开全项目搜索并聚焦输入框）、`Ctrl/Cmd + Shift + E`（打开/聚焦文件树）、`Ctrl/Cmd + Shift + W`（右侧栏打开时关闭当前右侧标签）、`Alt + [` / `Alt + ]`（切换上一/下一右侧标签）；
   - `CommandPalette` 补全全部右侧栏面板与控制命令（切换显隐、专注展开/还原、打开终端/搜索/文件树/审阅/浏览器/交付物/截图/需求/目标/侧边对话、重新打开关闭标签）。

---

## 三、验证计划

1. **后端单元测试与契约检查**：
   - `bun test packages/opencorvus/test/server/file-find-options.test.ts packages/opencorvus/test/server/pty-project-identity.test.ts`
   - 同步 OpenAPI / SDK / API 文档并运行 `bun run api:routes-check`、`bun run docs:check`、`bun run check:architecture-index`、`bun run --cwd packages/opencorvus typecheck`
2. **前端单元测试与静态检查**：
   - `bun run --cwd packages/overlay test:unit test/right-dock-store.test.ts test/workspace-search-service.test.ts test/pty-service.test.ts test/right-dock-artifact.test.ts test/file-workbench-mutation.test.ts test/file-workbench-revision.test.ts test/workspace-file-identity.test.ts`
   - `bun run --cwd packages/overlay typecheck`、`check:i18n`、`check:css-tokens`、`build`
3. **隔离服务 + Node.js Playwright 真实可见桌面浏览器 GUI 视觉与交互验收**：
   - 覆盖场景：空态分组启动页、多终端实时命令执行与搜索/清屏/重启、全项目 Ripgrep 搜索（含大小写/正则/Glob）及点击精准跳行、Review 面板 Git 工作区实时 Diff 切换、标签右键菜单（固定/关闭其他/撤销关闭）、专注展开与还原、多文件最近切换器与脏状态圆点、溢出菜单角标、`Ctrl+K` 命令面板与快捷键、亮色 + 暗色主题、`en-US` + `zh-CN` 双语，人工逐张查看全部截图并确认 0 控制台错误。

---

## 四、实施与验收记录

### 1. 已落地改动清单

- **后端（`packages/opencorvus`）**：
  - `src/system-terminal/profile.ts`：`registry()` 在项目配置未显式声明 `terminal.profiles` 且未显式声明 `default_profile_id` 时，回落使用内置 `setupDefaultProfile()` 动态解析本机可用 Shell 列表；显式配置未知 `default_profile_id` 时继续严格报错。
  - `src/server/project-route-context.ts`：将 `/terminal/profiles`、`/terminal/open` 与 `/pty` 全链路（含 `/pty/:ptyID`、`/pty/:ptyID/output`、`/pty/:ptyID/input`）纳入 `identity` 作用域，免模型启动即可运行集成终端。
  - `src/bus/index.ts`、`src/pty/host.ts`、`src/pty/index.ts`：在真实端到端测试中发现长期存活的 PTY 子进程退出回调会继承已关闭的 HTTP 请求实例租约从而触发未捕获异常；已根治为在请求实例与数据库上下文之外派生 PTY 子进程、在创建期捕获持久 `{ projectID, directory }` 归属并显式传递给 `Bus.publishOwned(Event.Exited, payload, projectOwner)`。
  - `src/file/ripgrep.ts` 与 `src/server/routes/file.ts`：扩展 `Ripgrep.searchHost` 支持 `caseSensitive` / `fixedStrings`，扩展 `GET /find` 支持可选 `limit`（`1..500`，缺省保持 `10`）、`caseSensitive`、`fixedStrings`、`glob`，并同步更新 OpenAPI、JS SDK 与中英 API 参考文档。
- **前端（`packages/overlay`）**：
  - `src/store/right-dock.ts`：重写为 Right Dock 单一事实源状态机，覆盖 13 种面板、固定标签左区约束、分区内拖拽重排、批量关闭（跳过固定标签）、20 条关闭历史撤销栈、专注展开态与同/跨项目上下文收敛；彻底移除 `src/main.tsx` 中 `centerWorkbenchPanels` 等遗留混排状态。
  - `src/services/pty.ts` + `src/components/TerminalPanel.tsx`：新增集成交互终端面板（多实例、Shell Profile 切换、SSE 实时输出、ResizeObserver + FitAddon 自适应尺寸、亮/暗主题调色板同步、终端内高亮搜索与命中计数、清屏、重启、标签实时状态圆点）。
  - `src/services/workspace-search.ts` + `src/components/WorkspaceSearchPanel.tsx`：新增全项目全文搜索面板（Ripgrep 驱动、防抖+取消并发、`Aa`/`.*`/Glob 过滤、按文件折叠分组、UTF-8 字节偏移精确高亮中文与 Emoji、点击直开编辑器定位行/列）。
  - `src/services/diff.ts` + `src/components/ChangesPanel.tsx`：接入 `GET /vcs/diff?mode=git|branch`，提供「会话变更 / Git 工作区 / 分支对比」三段切换、手动刷新、独立加载态与 412 `VcsPrerequisiteError` 诚实提示。
  - `src/services/file-workbench.ts` + `src/components/FileEditorPane.tsx`：新增当前项目最近 12 个打开文件快速切换器（随重命名/删除同步更新）与 `hasUnsavedFileChanges` 脏状态联动。
  - `src/components/RightDock.tsx`、`src/components/ChatHeaderRightDockToggle.tsx`、`src/components/CommandPalette.tsx`、`src/components/App.tsx`、`src/main.tsx`、`src/styles/surfaces/{workspace,changes,inspector}.css`、`src/i18n/{en-US,zh-CN}.json`：实现分组工具目录与空态启动页、不禁用已打开单例的 `+` 菜单、独立受控右键菜单（避免嵌套 Kobalte `DomCollectionProvider` 干扰 `<TabList>` 选区）、中键关闭、拖拽重排、`[··· N]` 内联溢出胶囊与单项关闭、专注展开/还原、双击分割线预设切换、顶栏折叠态活跃/未保存指示点、全局快捷键与命令面板全覆盖。

### 2. 验证结果

- **后端单元测试与契约检查**：
  - `bun test --cwd packages/opencorvus --timeout=0 test/server/pty-project-identity.test.ts test/server/file-find-options.test.ts test/terminal-profile-preservation.test.ts test/project-route-context.test.ts test/server/file-read-identity.test.ts test/file/ripgrep-protocol.test.ts`：**45 pass, 0 fail**（含新增 `PTY spawned under Project identity exits cleanly after its creating request lease closes` 回归测试）。
  - `bun run --cwd packages/opencorvus typecheck`：通过（0 errors）。
  - `bun run --cwd packages/sdk/js build` + `bun run docs:api` + `bun run api:routes-check` + `bun run docs:check` + `bun run check:architecture-index`：全部通过（392 ops, 27 groups；37 route files；20 architecture docs）。
- **前端单元测试与静态检查**：
  - `bun run --cwd packages/overlay test:unit test/right-dock-store.test.ts test/pty-service.test.ts test/workspace-search-service.test.ts test/diff-vcs-working-tree.test.ts test/right-dock-artifact.test.ts test/file-workbench-mutation.test.ts test/file-workbench-revision.test.ts test/workspace-file-identity.test.ts`：**全部 8 组测试全数通过**（含新增 13 个正向单元测试用例）。
  - `bun run --cwd packages/overlay typecheck`、`check:i18n`（4310 keys x 2 locales）、`check:css-tokens`（12928 refs, 284 tokens）、`build`（含 `check:renderer-surface`）：全部通过。
- **真实可见桌面浏览器 GUI 视觉与交互验收**：
  - 使用隔离 `OPENCORVUS_HOME` 与临时 Git 仓库启动真实服务（`X-Opencorvus-Overlay-Ui-Source: directory`），以 Node.js Playwright 启动可见 Chromium（`1480x920 @2x`）完成亮色 `en-US` 与暗色 `zh-CN` 双轮全链路实测与 15 张截图人工逐张复核：
    - 控制台错误 `0`、页面异常 `0`、HTTP 5xx `0`、无服务端意外退出；
    - 实测中发现并已当场根治 4 类真问题：（1）PTY 跨请求租约退出导致服务端崩溃；（2）`<ContextMenu.Root>` 嵌套在 `<TabList>` 内导致 `<Tab>` 无法点击切换；（3）`.xterm-viewport` 默认 `#000` 底部 10px 黑条及亮色 ANSI `white` 低对比度；（4）Git Diff 加载期与“工作区干净”空态同时出现、溢出角标遮挡 `···` 图标、根目录搜索分组计数未右对齐。复测截图已逐张人工确认全部修复到位。

---

## 五、增量整合：真多文件标签、项目级布局持久化、跨面板联动与全词搜索

在 `3b2b523de` 与 `9f660c966` 基础上增量整合以下能力，保持 `store/right-dock.ts` 单一事实源并避免任何双源与重挂载缺陷：

### 1. 增量改动清单
- **后端全词匹配（`packages/opencorvus` + `packages/sdk` + API 文档）**：
  - `src/file/ripgrep.ts` 与 `src/server/routes/file.ts`：为 `Ripgrep.searchHost` 和 `GET /find` 新增可选 `wholeWord`（`--word-regexp`）参数；同步刷新 OpenAPI、JS SDK 与中英双语 API 参考文档，并扩充 `test/server/file-find-options.test.ts`。
- **真多文件编辑标签工作集与面包屑头部（`packages/overlay`）**：
  - `src/services/file-workbench.ts`：升级为多文件标签注册表（`openFileTabs`、`activeFileTabID`、`fileTabByID`、`activateFileTab`、`closeFileTab`、`fileTabIsDirty`），规范路径去重，切换文件不阻塞未保存修改，保留 `recentFileTargets` 与全部既有公开契约；跨所有打开标签同步处理重命名/移动/删除。
  - `src/components/FileEditorPane.tsx`：支持 `tabID` / `target` / `revealRevision` / `onQuoteInChat` 多实例挂载与独立 `createUniqueId()` 弹窗标识，升级为交互式可点击目录面包屑 + 最近文件切换 + 紧凑动作栏 + 次级菜单（「引用到对话」等）。
  - `src/main.tsx` 与 `src/components/RightDock.tsx`：实现 `file:<uuid>` 多文件标签与 `store/right-dock.ts` 同步及独立脏点标识；将 `terminal`、`browser`、`file`、`artifact` 四组动态 `<For>` 全部改为按原始字符串 `tab.id` 键控，根治固定/重排标签时意外卸载存活 PTY 终端与编辑器的缺陷。
- **项目级布局持久化与跨面板联动（`packages/overlay`）**：
  - `src/services/right-dock-persistence.ts` + `src/store/right-dock.ts`（`restoreRightDockLayout` / `setRightDockTabPinned`）+ `src/main.tsx`：按 `serverUrl + projectDirectory` 在 `localStorage` 持久化并恢复右侧栏开关、专注展开、固定标签与可恢复面板/文件/终端/网页标签。
  - `src/services/pty.ts`（`quoteDirectoryForShell`）+ `src/components/TerminalPanel.tsx` + `src/components/FileExplorerPanel.tsx`：支持文件树文件夹/背景右键「在终端中打开」（跨 PowerShell / Command Prompt / POSIX 安全转义切换目录）以及终端工具栏一键「发送到对话」。
  - `src/services/workspace-search.ts` + `src/components/WorkspaceSearchPanel.tsx`：新增 `ab` 全词匹配切换按钮与命中行一键「引用到对话」。
  - 同步补齐 `en-US.json` / `zh-CN.json` 双语词条、设计 Token 样式及正向单元测试（`file-workbench-multi-tab.test.ts`、`right-dock-persistence.test.ts`，并扩充 `pty-service.test.ts`、`right-dock-store.test.ts`）。

### 2. 增量验证结果
- **后端**：`file-find-options.test.ts` + `pty-project-identity.test.ts`（4 pass / 0 fail, 61 assertions）、`api:routes-check`（37 files）、`docs:check`（392 ops, 27 groups）、`check:architecture-index`（20 docs）、`check:sdk-imports`、`packages/opencorvus typecheck` 全通过。
- **前端**：`check:i18n`（2 locales, 4319 keys）、`check:css-tokens`（12957 references across 2 documents）、`typecheck`、13 个单元测试套件（**121 pass, 0 fail**）、`vite build` + `check:renderer-surface` 全通过。
- **真实可见桌面浏览器 GUI 验收（Node.js Playwright `headless: false`，`1480×920 @2x`）**：
  - 实测捕获并修复 `hydratedRightDockKey` / `restoringRightDockLayout` 非信号导致持久化保存 `createEffect` 未订阅的真实缺陷，以及 `projectDirectoryKey("")` 哨兵值未拦截空目录的边界缺陷。
  - 复测 `0` 控制台错误、`0` 页面异常；人工逐张核验 7 张截图确认：文件树右键「在终端中打开」自动切换 `src` 目录并运行 `echo RIGHT_DOCK_INTEGRATED_OK`、终端「发送到对话」、固定存活 PTY 终端不卸载、搜索 `ab` 全词匹配（命中从 `4` 精准收敛为 `3`）+「引用到对话」、`src/alpha.ts`（脏点）与 `src/beta.ts` 真多文件并存 + 交互式路径面包屑、专注展开双列 Git Diff 展示全部 6 个标签，以及刷新后 `zh-CN` 暗色主题完整恢复 6 个标签（含 1 个固定终端与 2 个项目文件）。
