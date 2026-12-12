# 工作区环境浮层与全站弹出层即时响应重构及 0.2.0beta 正式发布方案

## Recall

- **用户原始要求**：
  - `这个组件打开卡顿感太明显了，举一反三。做完后可以发版`（附截图展示对话页右上角工具栏点击 `🎛️` 打开的 `ProjectRuntimeStatusPanel` 工作区环境浮层：包含项目名、Git 分支与工作区状态、`WORKSPACE -> Worktree`、`TOOLS -> Explorer`）。
- **硬约束**：
  - 遵守 `AGENTS.md` 与 `RELEASE.md` 全部规范：先完成全仓根因与同类机制横向排查并落盘方案再修改；单一事实源，同步更新 `specs/current/architecture/07-panel.md`、`specs/README.md` 与根目录唯一更新日志 `CHANGELOG.md`。
  - 严禁新增、修改或运行任何 UI（User Interface，用户界面）自动化测试；所有界面响应速度与视觉效果必须通过真实本地服务与可见 GUI（Graphical User Interface，图形用户界面）浏览器（`headless: false`，Node.js Playwright）交互、实测帧耗时与人工逐张复核截图验证。
  - 严格保护工作区中并行任务与用户的未提交改动（`packages/opencorvus/src/session/inbox*.ts`、`test/session/session-inbox*.test.ts`、`specs/current/architecture/03-control.md`、`specs/records/2026-12/2026-12-12-sol-loop-reliability.md` 及既有未暂存删除项），禁止回退、清理或混入提交。
  - 完成响应重构、全套门禁检查、范围提交与推送后，按 `RELEASE.md` 唯一权威流水线 `.github/workflows/build.yml` 执行 `0.2.0beta`（SemVer `0.2.0-beta`）完整发布与发布后 GitHub Release（版本发布页）、桌面更新清单、官网（`opencorvus.com`）及已发布产物的端到端核验。
- **已读核心代码与资料**：
  - `packages/overlay/src/components/TaskDirBar.tsx`、`ProjectDeliveries.tsx`、`ComposerModelSelector.tsx`、`FloatingStatusHud.tsx`、`ContinuousGoalControl.tsx`、`ComposerReferenceSelector.tsx`、`ChatComposer.tsx`、`RightDock.tsx`、`ConfigDialogHost.tsx`、`App.tsx`、`ui/Popover.tsx`、`ui/DropdownMenu.tsx`、`ui/Dialog.tsx`、`ui/Section.tsx`。
  - `packages/overlay/src/services/meta.ts`、`worktree.ts`、`config-load.ts`、`command-menu-surface.tsx`、`native-surface-occlusion.ts`。
  - `packages/overlay/src/styles/surfaces/conversation.css`、`workspace.css`、`dialog.css`、`cmdk.css`、`primitives/popover.css`、`primitives/dropdown-menu.css`、`tokens/design-language.css`。
  - `packages/opencorvus/src/project/vcs.ts`、`worktree/index.ts`、`server/routes/app.ts`、`server/routes/project.ts`。
  - `specs/current/architecture/07-panel.md`、`RELEASE.md`、`specs/records/2026-12/2026-12-12-release-0.2.0beta.md`、`packages/overlay/test/config-load-ownership.test.ts`。

## 根因分析与举一反三横向排查

### 一、直接目标组件 `ProjectRuntimeStatusPanel`（`TaskDirBar.tsx` + `conversation.css`）六重叠加卡顿根因

1. **打开/关闭瞬间触发整条虚拟化对话流与输入区全量同步重排（最严重主线程阻塞源）**：
   - `conversation.css:3112` 定义了全仓唯一一条 `body:has(.project-runtime-status-panel) #conversationBody` 规则，在浮层挂载瞬间将 `--conversation-environment-content-clearance` 从 `0px` 突变为 `316px`（`--ui-runtime-environment-chat-clearance`）。
   - 该变量直接改变 `.chat-scroll` 左右内边距（`conversation.css:33, 50, 58`）、`#solidChatComposer` 网格列宽（`conversation.css:94-96`）与 `.conversation-scroll-bottom` 坐标，迫使整屏所有 Markdown 段落、代码块、表格与工具卡片在点击同一帧发生同步折行重排，并级联触发 Virtua 虚拟列表全部挂载项的 `ResizeObserver` 重新测量风暴。
2. **200ms 非合成层 `clip-path` 遮罩擦除动画覆盖了 GPU 浮层动画**：
   - `conversation.css:3102-3127` 在 `.project-runtime-status-panel:not([data-closed])` 上用 `200ms`（`--ui-duration-slow`）的 `clip-path: inset(0 0 0 100%) -> inset(0)` 覆盖了 `.oc-popover` 标准合成层动画。不仅与 `corner-shape: squircle` + `box-shadow` 叠加产生逐帧遮罩重绘，而且前 ~70ms 左侧主体内容被裁切不可见，体感点击迟滞。
3. **60/120Hz `autoUpdateAnimationFrame` 逐帧强制同步布局读取**：
   - `TaskDirBar.tsx:2042` 是全仓唯一启用 `autoUpdateAnimationFrame` 的浮层，每帧 `requestAnimationFrame` 强制调用 `getBoundingClientRect()`。其历史背景（`07-panel.md:5633-5635`）是为了跟随右侧停靠栏的宽度过渡动画，但 `.right-dock` 早已移除宽度过渡（`workspace.css:906`：`Zero layout-reflow width transitions`）且打开右侧停靠栏本来就会关闭环境浮层（`TaskDirBar.tsx:1421-1425`）。逐帧布局读取在浮层内部异步更新时直接引发强制同步回流（Layout Thrashing）。
4. **关闭即销毁已确认缓存 + 打开期间二次撑高跳动（Mid-open Layout Shift）**：
   - `TaskDirBar.tsx:1433` 在每次关闭浮层时调用 `clearWorktreeProjection()` 清空 `worktrees`；且 `fileInformationScope`（第 425 行）仅在 `runtimePanelOpen()` 为真时才激活，同时 `filesHaveInformation()`（第 459 行）要求 `!fileInformation.loading`。
   - 导致**每次点击打开**时：第 0 帧同时并发打出 `/path`、`/vcs`、`/project/current/worktrees`、`/file` 四个请求（Windows 上派生 `git.exe` 需 80–250ms），第 0 帧 `Worktree` 显示 `"正在加载工作树…"` 且底部的 **`TOOLS -> Explorer` 整块缺失**；80–250ms 后请求陆续返回，`TOOLS -> Explorer` 突然插入将浮层高度猛然撑大 ~90px，造成强烈的分段卡顿与跳动感。
5. **浮层关闭期间常驻执行 `O(Cards × Parts)` 响应式扫描**：
   - `TaskDirBar.tsx:205, 327-413` 常驻挂载于聊天顶栏，即使 `runtimePanelOpen()` 为 `false`，`deliveryCount`（调用 `currentConversationDeliveries()` 遍历全量 `cardTreeStore.cards` 与每条 `card.parts`）、`resolveCurrentChangeGroups()`、`subagentRecords` 与 `taskScopeShortcuts` 仍在每次流式输出或卡片更新时重复求值。
6. **分支子菜单（`master >`）冷等待与 Tauri 桌面原生菜单窗口首次冷启动**：
   - 点击 `master >` 时串行等待 `loadVcsBranches()`（派生 `git for-each-ref` 子进程）完成后才打开菜单；而在 Tauri 桌面端首次调用 `openCommandMenuSurface()` 时才现场冷创建 `WebviewWindow("native-menu.html")`（Windows WebView2 冷启动约 300–1,000ms）。

### 二、举一反三：全站同类弹出层与交互面横向排查结论

1. **全局弹出层原语（`Popover` / `DropdownMenu` / `ContextMenu` / `Menubar` / `Select`，`popover.css`）**：
   - 当前入场时长 `120ms`（`--ui-duration-base`）且带固定向下偏移 `translateY(4px)`（对 `placement="top-*"` 与 `bottom-*` 方向不一致，未使用 Kobalte `--kb-popper-content-transform-origin` 原点）；退场态 `[data-closed]` 未声明 `pointer-events: none`，退场动画 80ms 期间仍会拦截底层按钮点击。
2. **输入区模型选择器 `ComposerModelSelector.tsx` + `config-load.ts`（高频第二大浮层）**：
   - `open()` 在调用 `disclosure.openIt()` **之前**同步触发 `readProviderInfo()`（立即 `setProviderLoading(true)` 并发起 `provider` + `provider/auth` 请求）。
   - 更关键的是：`loadProviderInfo()`（`config-load.ts:254-261, 293-300`）每次返回即使目录与凭据数据完全未变，也无条件用新对象引用覆盖 `appStore.providerCatalog` / `providerAuth` 并递增 `providerAuthRefreshRevision + 1`，导致已打开的模型浮层在 100ms 后**整表销毁重建数百个 `<ListboxItem>` 节点**，同时连带触发 `getProviderAccountUsage` 重新拉取额度。
3. **输入区底部状态停靠栏浮层 `FloatingStatusHud.tsx`（活动、用量、上下文诊断三枚浮层）**：
   - 每次点击药丸切换展开（第 237–245 行）无论 `sessionContext()` 是否已对齐当前 `contextRefreshTarget` 且刚刚完成读取，都会无条件重复请求 `/session/:id/context`。

## 实施方案

### 阶段 1：工作区环境浮层与全站弹出层即时响应重构

1. **零重排纯悬浮环境浮层（`conversation.css`、`design-language.css`、`07-panel.md`）**：
   - 删除 `body:has(.project-runtime-status-panel) #conversationBody`、`--conversation-environment-content-clearance`、`--ui-runtime-environment-chat-clearance` 与 `project-runtime-panel-enter` `clip-path` 动画；`.project-runtime-status-panel` 在全视口宽度统一作为纯合成层浮动 `Popover` 呈现，打开/关闭对 `#conversationBody`、`#chatScroll`、虚拟列表与 `#solidChatComposer` 产生 **0 布局回流**。
   - 移除 `TaskDirBar.tsx` 上的 `autoUpdateAnimationFrame`。
   - 同步更新 `specs/current/architecture/07-panel.md` 第 5633–5653、5708–5715 行公开架构描述。
2. **环境浮层按作用域保留已确认投影 + 空闲/悬停预热 + 关闭态 `O(1)` 短路（`TaskDirBar.tsx`）**：
   - `worktrees`、`fileInformation` 与 `vcsBranches` 按当前 `(authority.revision, selectionEpoch, directory)` 作用域保留已确认快照（仅在项目目录、连接权威、会话选择代次变化或非 Git 仓库时清空，不在浮层关闭时清空）；后台重验期间保留上一次已确认的 `filesHaveInformation` 与 `worktrees` 列表，彻底消除二次打开时的 `"加载中"` 闪烁与 `TOOLS -> Explorer` 半途撑高跳动。
   - 在项目目录就绪后的浏览器空闲帧（`requestIdleCallback` / `setTimeout`）以及鼠标移入/聚焦 `🎛️` 触发按钮时静默预热根目录文件存在性与 Worktree 列表，使**首次点击**同样以最终稳定高度瞬时展开。
   - 在环境浮层打开期间静默预热当前分支列表；若当前 `(directory, branch, commit)` 已有最新分支快照，点击 `master >` 立即打开菜单并在后台按需校验，未命中时保持原有可取消读取契约。
   - 将 `deliveryCount`、`changeGroupsRequestKey`、`subagentRecords`、`taskScopeShortcuts` 等仅面板内部消费的计算在 `!runtimePanelOpen() && !gitActionOpen()` 时 `O(1)` 短路，消除流式对话期间的后台全树遍历。
3. **Tauri 原生命令菜单后台预热（`command-menu-surface.tsx` + `App.tsx`）**：
   - 在 `command-menu-surface.tsx` 导出幂等的 `prewarmCommandMenuSurface()`（仅 `getHostTransport().kind === "tauri"` 时在后台空闲态预热隐藏的 `ensureSurfaceWindow()`），并在 `App.tsx` 连接就绪后空闲触发，消除桌面端首次点击分支/目录原生菜单的冷创建卡顿。
4. **全站弹出层合成动画提速与模型选择器/HUD 无抖动打开（`popover.css`、`ComposerModelSelector.tsx`、`config-load.ts`、`FloatingStatusHud.tsx`）**：
   - `popover.css`：为 `.oc-popover` / `.oc-menu` / `.oc-select-content` 绑定 `transform-origin: var(--kb-popper-content-transform-origin, center)`，入场采用 `var(--ui-duration-fast)`（`80ms`）+ `var(--ui-timing-spring)` 的轻量 `opacity` + `scale(0.98 -> 1)` GPU 合成动画；`[data-closed]` 增加 `pointer-events: none` 防止退场残影拦截点击。
   - `ComposerModelSelector.tsx` + `config-load.ts`：`open()` 先同步调用 `disclosure.openIt()` 完成首帧绘制，再通过 `requestAnimationFrame` 异步刷新服务商目录（若 10 秒内已成功刷新且无 `providerLoadIssues` 则跳过重复请求）；`config-load.ts` 在写入 `providerCatalog` / `providerAuth` 前比对结构快照，内容未变时复用原引用且不虚增 `providerAuthRefreshRevision`，彻底消除模型列表半途整表重建与额度接口重复请求（同时保持 `config-load-ownership.test.ts` 全部所有权契约 100% 一致）。
   - `FloatingStatusHud.tsx`：当 `sessionContext()` 已对齐当前 `contextRefreshTarget`、会话非运行态且距上次完成不足 5 秒时，展开药丸直接使用最新内存诊断快照而不重复请求。

### 阶段 2：本机门禁与可见 GUI 响应实测验收

- 运行 `check:css-tokens`、`check:i18n`、`config-load-ownership.test.ts`、`project-configuration-ownership.test.ts`、`check-release-notes.ts 0.2.0-beta`、`overlay build`、全仓 `typecheck`、`docs:check`、`check:architecture-index`、`check:package-topology`、`check:module-topology`、`secret-scan`。
- 在可见 Chromium（`headless: false`）中加载带多轮富文本对话与 Git 仓库的真实会话，实测点击 `🎛️` 环境浮层、`master >` 分支菜单、`...` 更多菜单、`选择模型` 浮层及底部 HUD 诊断浮层的首帧挂载耗时（验证 `#conversationBody` 宽度在浮层开关前后 0px 抖动、浮层高度 0px 二次跳变），并截图人工逐张复核。

#### 阶段 1–2 实测结果与证据

1. **后端 Git / VCS 并行化与单测证据**：
   - `packages/opencorvus/src/util/git-source-paths.ts` 并行化双路 `git ls-files` 并按唯一有序祖先目录与 64 并发有界 `lstat` 扫描；`packages/opencorvus/src/project/vcs.ts` 将 `hasConfiguredRemote` 并入首轮 `Promise.all`，消除无上游本地分支（如 `master`）的额外串行 `git remote` 进程等待。
   - 4 组后端核心契约单测（`git-source-consumers.test.ts` 6/6、`git-source-stage.test.ts` 13/13、`vcs-info-contract.test.ts` 2/2、`vcs-read-identity.test.ts` 9/9）共 `30 pass, 0 fail`。
2. **前端门禁与所有权单测证据**：
   - `check:css-tokens`（`11,901 references`, `275 global tokens`, `57 stylesheets`, `462 TS/TSX files`）、`check:i18n`（`2 locales, 3776 keys`）、`config-load-ownership.test.ts` + `project-configuration-ownership.test.ts`（`38 pass, 0 fail`，含未变更目录快照保持引用身份与 `providerAuthRefreshRevision` 稳定的新增正向契约测试）、`overlay build`（含 `check:renderer-surface`）全部通过。
3. **可见 GUI（`headless: false`，`1440×900`，控制台错误 `0`）实测指标与双主题视觉复核**：
   - 首次点击 `🎛️` 工作区环境浮层：`mountMs = 19.6ms`，双帧完成绘制 `twoFramePaintMs = 37.9ms`；`composerShiftPx = 0`、`composerWidthDeltaPx = 0`、`bubbleShiftPx = 0`（对话流与输入区零回流）；`hasWorktreeImmediate = true`、`hasExplorerImmediate = true`，首帧高度 `424px`（`433px × 0.98` 入场缩放）至稳定态 `433px`，内容高度二次跳变 `0px`。
   - 点击 `master >` 分支子菜单：`branchPopupOneFrameMs = 7.9ms`（`mountedInOneFrame = true`，直接命中已预热分支快照展开 `master` / `feat/audit-pipeline`）。
   - 逐张人工审阅 `popover-instant-env-light.png`、`popover-instant-branch-light.png`、`popover-instant-env-dark.png`、`popover-instant-model-dark.png`、`popover-instant-hud-dark.png`：浅色与深色主题排版、圆角、阴影层次与信息对齐均清晰干净。

### 阶段 3：`0.2.0beta`（`0.2.0-beta`）完整发布与线上端到端核验

1. 更新 `CHANGELOG.md`（`0.2.0beta - 2026-12-12` 双语 `调整` / `Changed`），范围提交并同步推送到 `origin/main`。
2. 核验 `origin/main` 最新提交的 GitHub Actions `CI`（`test.yml`）全绿及 `darwin-x64` Rust 编译缓存可用状态。
3. 派发唯一权威发布工作流：`gh workflow run build.yml --repo yangheng95/opencorvus --ref main -f version=0.2.0-beta -f expected_source_sha=<VERIFIED_SHA>`，使用定时唤醒监控 5 平台 GUI 安装包、5 平台 CLI 归档、GitHub Release `v0.2.0-beta` 公开、`desktop-update-beta/latest.json` 更新及 `deploy-opencorvus-com.yml` 官网部署全流程收敛。
4. 核验公开 GitHub Release `v0.2.0-beta` 资产完整性、`desktop-update-beta/latest.json`、官网 `https://opencorvus.com/changelog/0.2.0-beta/` 与 `/zh-cn/changelog/0.2.0-beta/` 可见页面，以及已发布 Windows 产物的 `SHA256SUMS` 与 `--version` 实测，回填完整发布证据并提交推送。

#### 阶段 3 正式发布与线上核验记录

- **发布源码与权威流水线**：
  - 提交 `7df450158` 合入主线后，针对精确远端主线提交 `2b488c03a55aaf381bc144cf6806a24bbd584fc8` 派发 `.github/workflows/build.yml`（Run ID：`48978139491`，`2026-12-12T13:10:15Z` -> `13:49:35Z`，总耗时 `39m20s`，低于 60 分钟上限，23 个作业一次通过、0 失败）。
  - 子工作流 `deploy-opencorvus-com.yml`（Run ID：`48981251429`，`2026-12-12T13:43:11Z` -> `13:49:14Z`，耗时 `6m03s`）一次通过。
- **线上交付物逐项核验**：
  - **GitHub Release `v0.2.0-beta`**：`https://github.com/yangheng95/opencorvus/releases/tag/v0.2.0-beta` 已公开（`isDraft: false`、`isPrerelease: true`、`publishedAt: 2026-12-12T13:43:04Z`），独立资产共 29 项（含 Windows NSIS/MSI、macOS ARM64/x64 DMG 与更新归档、Linux x64/ARM64 DEB/RPM/AppImage、5 平台便携式 CLI 归档及 x64 baseline 归档、`latest.json`、`LICENSE`、`THIRD_PARTY_NOTICES.md`、`SHA256SUMS`），可见浏览器截图人工复核正文与 `CHANGELOG.md` 完全一致。
  - **桌面更新清单 `latest.json`**：版本为 `0.2.0-beta`，完整覆盖 `linux-x86_64`、`linux-aarch64`、`darwin-x86_64`、`darwin-aarch64`、`windows-x86_64` 五个平台签名与安装包地址。
  - **官网 `opencorvus.com` 可见浏览器回读与截图复核**：`https://opencorvus.com/zh-cn/changelog/0.2.0-beta/`（标题 `0.2.0beta · 更新日志 · OpenCorvus`）与 `https://opencorvus.com/changelog/0.2.0-beta/`（标题 `0.2.0beta · Release notes · OpenCorvus`）均已上线并完整展示本轮零布局回流环境浮层及全部 `0.2.0beta` 中英文更新日志。
  - **已发布 Windows 产物抽验**：从公开 Release 下载 `opencorvus-windows-x64.tar.gz` 与 `SHA256SUMS`，实测 SHA256 `3cc81f84749b34020201d38f2ae547baeb2d4c30efe0c563c049e0d66c08443d` 与 `SHA256SUMS` 完全一致；解压执行 `opencorvus.exe --version` 输出 `0.2.0-beta`。
