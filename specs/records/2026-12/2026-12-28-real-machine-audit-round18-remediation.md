# OpenCorvus Harness Round 18 实机深度审计（Slices BQ–BT）源码优化与复验方案

## Recall

### 用户原始要求
- 「继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化」

### 验收指标与硬约束
1. **单事实来源与根因修复**：禁止 fallback（后备路径）、旧协议兼容层、双读写、影子状态、平行配置、无分析补丁或关键字绕行。
2. **共享工作区零碰撞安全**：只修改本轮所有权清单内且 `git status --short` 确证干净的文件；严禁触碰并发脏文件（特别是 `packages/overlay/src/i18n/en-US.json`、`packages/overlay/src/i18n/zh-CN.json` 等）；严禁 `git reset`、`git clean`、`git rebase`、`git push --force` 或 `--no-verify`。
3. **测试与验收红线**：
   - 仅编写聚焦的**正向**非 UI（User Interface，用户界面）单元测试验证当前正确契约；严禁新增、修改或运行任何 UI/DOM（Document Object Model，文档对象模型）自动化测试、快照或像素差异断言。
   - 全部 6 项修复须通过静态门禁（TypeScript `typecheck`、`check:i18n`、`check:module-topology`、`check:package-topology`、`check:dead-code`、`packages/overlay` 生产构建）。
   - 必须通过独立隔离端口（`17897`）启动真实服务端并在用户可见有头 Chromium GUI（Graphical User Interface，图形用户界面，`headless: false`，Node.js Playwright）上完成双语（简体中文浅色 `1440×900` + 英文深色 `1280×720`）端到端实机复验，且逐张以高分辨率人工查看截图。
4. **文档与交付闭环**：代码与单元测试独立提交（Commit 1），回填完整证据的规格文档与双索引（`specs/README.md`、`specs/records/2026-12/README.md`）独立提交（Commit 2），合入远端最新 `origin/main` 并完整推送。

### 已读资料与全仓搜索证据
- **Astra Round 18 实机只读审计报告**（模型 `gpt-6.3-astra`，隔离端口 `17896`，真实 `DeepSeek V4.1 Flash`，双临时 Git 夹具 `repo-bq` / `repo-br`，耗时 38m30s，产出 220 张原分辨率截图，结束后 `PORT_17896=0`、夹具均洁净处于 `main` 分支、主仓零改动）：
  - 报告：`C:/Users/hengu/.gemini/antigravity/brain/296fc3d2-5485-4602-add9-33a648df48a7/scratch/round18-astra-report.md`
  - 关键复现原图（均已高分辨率逐张人工核验）：`108-hidden.png`（`R18-01`）、`188-enheading.png`（`R18-02`）、`50-delete.png`（`R18-03`）、`174-filter-lost.png`（`R18-04`）、`203-keyboard.png`（`R18-05`）、`211-default-permissions.png`（`R18-06`）。
- **已完整通读并核验调用面的源码与协议**：
  - `packages/overlay/src/components/interactive-artifact/TableArtifact.tsx`
  - `packages/overlay/src/components/WorkspaceTablePreview.tsx`
  - `packages/overlay/src/utils/delimited-text-edit.ts`、`packages/overlay/src/utils/table-navigation.ts`
  - `packages/overlay/src/components/MarkdownWritingToolbar.tsx`、`packages/overlay/src/components/ui/DropdownMenu.tsx`、`packages/overlay/src/components/right-dock/views.add.tsx`、`packages/overlay/src/components/right-dock/controller.ts`
  - `packages/overlay/src/components/ui/editor-core.tsx`、`packages/overlay/src/components/ui/CodeEditor.tsx`、`packages/overlay/src/components/FileEditorPane.body.tsx`、`packages/overlay/src/styles/surfaces/workspace.01-foundation.css`
  - `packages/overlay/src/services/workspace-location.ts`、`packages/overlay/src/services/artifact-space.ts`、`packages/overlay/src/app/navigation.ts`、`packages/overlay/src/app/artifact-space-actions.ts`、`packages/overlay/src/components/ArtifactSpace.gallery.ts`、`packages/overlay/src/components/ArtifactSpace.tsx`、`packages/overlay/src/services/init.ts`、`packages/transport-protocol/src/artifact-space.ts`
  - `packages/overlay/src/utils/top-layer.ts`、`packages/overlay/src/components/interactive-artifact/ArtifactFrame.tsx`、`packages/overlay/src/components/interactive-artifact/PresentationArtifact.tsx`、`packages/overlay/src/components/interactive-artifact/PresentationArtifact.css`、`reveal.js` `keyboard.js` / `overlay.js`
- **全仓搜索确认**：
  - 搜索 `replaceWorkspaceLocation` / `pushWorkspaceLocation` / `workspaceLocationFromSearch` / `pendingArtifactSpaceIntent` 确认了 `workspace-location.ts`、`artifact-space.ts`、`navigation.ts`、`artifact-space-actions.ts`、`ArtifactSpace.gallery.ts`、`init.ts` 全部读写入口，且所有相关测试位于 `artifact-space-model.test.ts`、`round14-coherence.test.ts`、`slices-bi-bj-coherence.test.ts`、`slices-bq-br-coherence.test.ts`、`workspace-space-coherence.test.ts`。
  - 搜索 `CodeEditor` 与 `.center-workbench-view` 确认了右侧停靠栏非活跃标签通过 `.center-workbench-view[data-open="false"]`（`display: none`）保持挂载，Markdown（轻量标记语言）预览通过 `CodeEditor` 的 `hidden` 属性隐藏编辑器，而 `code-editor-theme.ts` 将 CodeMirror（代码编辑器内核）悬浮提示传送门（Portal）挂在 `document.body` 上。
  - 搜索现有 i18n（Internationalization，国际化）字典确认 `artifact.presentation.fullscreen`、`artifact.actions.failure_details`、`common.close` 均已双语就绪，本轮 6 项修复**无需修改任何脏 `i18n/*.json` 文件**。
  - 核验 `git status --short` 确认本轮全部 15 个目标源码/文档文件均为 100% 干净（零并发冲突）。

---

## 一、Round 18 确证缺陷与零碰撞所有权矩阵

| 编号 | 级别 | 切片 | 类别 | 症状摘要 | 拟修改文件（全部 `[CLEAN]`） |
| --- | --- | --- | --- | --- | --- |
| `R18-01` | P2 | BS | 破碎感 | TSV（Tab-Separated Values，制表符分隔值）/CSV（Comma-Separated Values，逗号分隔值）表格在筛选状态下点击 `+ Add row` 追加空白行后被当前筛选隐藏，分母静默递增且可直接保存为空白记录 | `packages/overlay/src/utils/table-navigation.ts`、`packages/overlay/src/components/interactive-artifact/TableArtifact.tsx`、`packages/overlay/src/components/WorkspaceTablePreview.tsx` |
| `R18-02` | P2 | BQ | 运行故障 | Markdown 源码写作工具栏标题下拉框（`H1`–`H6`）选中项后，Kobalte `DropdownMenu` 关闭时的自动焦点回收将焦点从 `.cm-content` 抢回触发按钮 `BUTTON.markdown-writing__heading`，后续打字无法直接替换占位文本 | `packages/overlay/src/components/MarkdownWritingToolbar.tsx` |
| `R18-03` | P2 | BQ | 运行故障 | 非活跃标签页的延迟 TypeScript LSP（Language Server Protocol，语言服务器协议）悬浮提示（`/lsp/hover`）在切页或打开弹窗后仍通过 `document.body` 传送门浮在其他文件或确认对话框之上 | `packages/overlay/src/utils/code-editor-hover.ts`（新增纯函数）、`packages/overlay/src/components/ui/editor-core.tsx` |
| `R18-04` | P3 | BS | 破碎感 | Artifact Space（产物空间）刷新页面后丢失 `pinnedOnly`、`includeArchived`、`includeForkCopies`、`ownerKind`、`sort` 与 `layout`（列表/网格）状态，仅保留 `directory`、`category`、`entryID`、`q` | `packages/overlay/src/services/workspace-location.ts`、`packages/overlay/src/services/artifact-space.ts`、`packages/overlay/src/app/navigation.ts`、`packages/overlay/src/app/artifact-space-actions.ts`、`packages/overlay/src/components/ArtifactSpace.gallery.ts` |
| `R18-05` | P3 | BS | 破碎感 | 展开 `presentation@1` 演示文稿进入应用内弹窗后，焦点停留在原位复用的 `Close` 按钮上，方向键翻页立即失效，必须手动按 `Tab` 或点击幻灯片画布才生效 | `packages/overlay/src/utils/top-layer.ts`、`packages/overlay/src/components/interactive-artifact/PresentationArtifact.tsx` |
| `R18-06` | P2 | BS | 运行故障 | 在演示文稿内按 `F` 触发原生全屏时，Reveal.js 内置 `enterFullscreen()` 未捕获 `requestFullscreen()` 返回的 Promise，权限被拒绝时抛出未捕获页面异常 `TypeError: not granted` 且无界面反馈 | `packages/overlay/src/utils/presentation-fullscreen.ts`（新增纯函数）、`packages/overlay/src/components/interactive-artifact/PresentationArtifact.tsx`、`packages/overlay/src/components/interactive-artifact/PresentationArtifact.css` |

---

## 二、逐项深度根因分析与方案设计

### `R18-01`：筛选/排序/分页状态下表格 `+ Add row` 追加不可见空白记录
- **可观察现象**：在 `data/orders.tsv` 中输入 `pending` 筛选显示 `2 / 6` 行后，连续点击两次 `+ Add row`，计数变为 `2 / 8` 且文件标脏，但新追加的两条空白记录无法匹配 `pending` 而完全不可见，保存时直接落盘为两条空白制表符行。
- **直接触发点**：`TableArtifact.tsx` 中 `[data-ui="table-add-row"]` 点击直接调用 `editor()?.append()`，不清除可能屏蔽空行的筛选/排序视图、不跳转到末页，也不引导编辑新行；`WorkspaceTablePreview.tsx` 中 `editor.append()` 仅调用 `apply(doc, props.owner, { kind: "append" })` 且无返回值。
- **控制流根因**：视图状态（`query`、`tableSorting`、`tablePageIndex`）与文档写入（追加位于 `records.length` 的空记录）脱节；既未把新记录纳入当前可见视口，也未在追加后进入新行首格内联编辑。
- **未适用项排除**：不涉及分隔符解析或 `editDelimitedDocument` 编码错误（`delimited-text-edit.ts` 已正确计算 `index = Math.max(1, records.length)` 并保留行尾符）。
- **根因方案**：
  1. 在 `packages/overlay/src/utils/table-navigation.ts` 新增纯函数 `computeTableAppendRevealState({ nextRowCount, pageSize })`，返回 `{ query: "", tableSorting: [], tablePageIndex: Math.floor((rows - 1) / size) }`，作为新增行视图定位的单一事实来源。
  2. 将 `TableEditor.append()` 契约更新为返回新建记录的 1-based `sourceRecord: number | undefined`；`WorkspaceTablePreview.tsx` 在 `apply` 成功后返回 `Math.max(1, doc.records.length)`。
  3. `TableArtifact.tsx` 点击 `+ Add row` 且 `append()` 成功返回 `appendedRecord` 后，立即调用 `setDisplay(computeTableAppendRevealState({ nextRowCount: appendedRecord, pageSize: pagination().pageSize }))` 清除会隐藏空白行的筛选与排序并翻至新行所在页，随后在微任务中对新行首列调用 `editor()?.begin({ sourceRecord: appendedRecord, column: firstColumn, originalValue: "" })`；由此新行必可见、自动滚入视口并立即进入首格编辑状态，编辑期间 `+ Add row` 自动禁用防连点误增，按 `Escape` 取消编辑、`Ctrl+Z` 完整撤销追加。
- **影响面与风险**：`TableEditor` 仅由 `WorkspaceTablePreview.tsx` 实现并传给 `TableArtifact.tsx`（嵌入式编辑模式）；只读演示表格（非 `embedded`）不显示 `+ Add row`，不受影响。

### `R18-02`：Markdown 标题下拉框选中后被 Kobalte 抢回焦点
- **可观察现象**：在 `docs/architecture.md` 源码模式下点击工具栏标题下拉框选择 `H2`，编辑器插入 `## Text`（或 `## 正文`）并选中占位文本，但焦点立刻被抢回 `BUTTON.markdown-writing__heading`，紧接着输入 `hello` 不会替换占位文本。
- **直接触发点**：`MarkdownWritingToolbar.tsx` 的 `DropdownMenu.Item` 在 `onSelect` 内同步调用 `props.apply({ kind: "heading", level })`，而 `DropdownMenu.Content` 未传入 `onCloseAutoFocus` 阻止 Kobalte 关闭菜单时的默认焦点回收。
- **控制流根因**：Kobalte `DropdownMenu` 关闭时会执行焦点域（FocusScope）退出并把焦点交还给触发器；若未在 `onCloseAutoFocus` 中调用 `event.preventDefault()`，即使 `applyMarkdownEdit` 已调用 `editor.focus()` 仍会被随后的关闭焦点回收覆盖。
- **根因方案**：参照仓库内 `right-dock/views.add.tsx` 与 `terminal/PaneToolbar.tsx` 的统一模式，在 `MarkdownWritingToolbar.tsx` 中用局部变量 `pendingHeading` 记录用户在 `onSelect` 中选中的标题级别；在 `DropdownMenu.Content` 的 `onCloseAutoFocus` 中，仅当存在 `pendingHeading` 时执行 `event.preventDefault()` 并在微任务（菜单焦点域完全卸载后）调用 `props.apply({ kind: "heading", level })`。按 `Escape` 或点击外部关闭时 `pendingHeading` 为空，保持 Kobalte 原生的焦点归还行为。
- **影响面与风险**：仅限于 `MarkdownWritingToolbar.tsx` 标题下拉菜单，不影响加粗、斜体、链接栏等其它控件与键盘无障碍返回。

### `R18-03`：非活跃标签页延迟 LSP 悬浮提示浮在其它文件与弹窗之上
- **可观察现象**：在 `src/engine.ts` 悬停 `DEFAULT_TIMEOUT_MS` 触发 `/lsp/hover`，在请求返回前切换到 `docs/guide.md`、打开快速打开面板或打开资源管理器删除确认弹窗，延迟到达的 `.cm-tooltip-hover` 悬浮框仍固定渲染在视口上层。
- **直接触发点**：`editor-core.tsx` 的 `hoverTooltip` 异步数据源在发起 `/lsp/hover` 前与 `await` 返回后均未校验编辑器 DOM 可见性及全局模态层状态，且在编辑器被隐藏或出现阻塞模态层时未主动取消在途请求并分发 CodeMirror 的 `closeHoverTooltips`。
- **数据/控制流根因**：右侧停靠栏非活跃标签通过 `.center-workbench-view[data-open="false"]`（`display: none`）保持组件挂载，Markdown 预览通过 `hidden` 属性隐藏 `CodeEditor`，而 `code-editor-theme.ts` 将提示传送门挂到 `document.body`。隐藏容器内的异步回调在没有可见性守卫时会直接往 `document.body` 注入固定定位节点。
- **根因方案**：
  1. 新增纯函数模块 `packages/overlay/src/utils/code-editor-hover.ts`，导出 `isCodeEditorHoverEligible(snapshot)`，统一判定：节点已挂载（`connected`）、无 `[hidden]`/`[inert]`/`[aria-hidden="true"]`/`[data-open="false"]` 祖先、存在真实布局盒（`hasLayoutBox`）、无阻塞模态层（`!blockingModalOpen`，复用 `top-layer.ts` 单一事实来源 `hasBlockingModalLayer`）且文档未隐藏（`!documentHidden`）。
  2. 在 `editor-core.tsx` 中，于 `hoverTooltip` 回调的请求前和 `await fetchLspHover` 之后双点校验 `editorHoverEligible(editor)`，任一时刻不可见立即返回 `null`。
  3. 增加 `dismissHoverTooltip()`，中止在途 `hover` 请求并在 `hasHoverTooltips(view.state)` 时分发 `closeHoverTooltips`；通过 `createEffect` 监听 `rest.hidden`、`ResizeObserver` 监听 `host` 尺寸坍缩（如切标签 `data-open="false"`）、文档 `visibilitychange` 以及轻量级 `focusin`/`pointerdown`/`keydown` 捕获检查（仅在存在在途请求或已展开提示且编辑器不再可见/模态层打开时触发），在卸载时完整清理所有监听器与观察者。
- **影响面与风险**：覆盖全部使用 `CodeEditor` 的工作台文件页签、Markdown 源码/预览切换、资源预览与模态弹窗场景；不影响正常可见编辑器的悬停响应。

### `R18-04`：Artifact Space 刷新后丢失筛选开关、来源、排序与布局状态
- **可观察现象**：在 Artifact Space 中开启 `Pinned`、`Include archived`、`Include fork copies` 并切换至 `List` 视图后刷新页面，上述控制项全部回退为默认值。
- **直接触发点**：`workspace-location.ts` 的 `SpaceWorkspaceLocation` 与 `LOCATION_PARAMS`、`artifact-space.ts` 的 `ArtifactSpaceNavigationIntent`、`navigation.ts` 的 `restoreClientLocation`、`artifact-space-actions.ts` 的 `openArtifactSpace` 以及 `ArtifactSpace.gallery.ts` 的 URL（Uniform Resource Locator，统一资源定位符）同步逻辑只持久化了 `directory`、`category`、`entryID`、`q` 四项。
- **根因方案**：以 URL 查询参数作为唯一的刷新与浏览器前进/后退事实来源（与 `workspace-location.ts` 注释 `"The URL is the refresh input"` 保持一致，不引入平行的 `localStorage` 影子状态）：
  1. 在 `workspace-location.ts` 扩展 `SpaceWorkspaceLocation` 支持 `ownerKind`（参数 `owner`）、`pinnedOnly`（`pinned=1`）、`includeArchived`（`archived=1`）、`includeForkCopies`（`forks=1`）、`sort`（`sort=updated|name`）与 `layout`（`layout=list`），全部纳入 `LOCATION_PARAMS` 并复用 `@opencorvus-ai/transport-protocol` 的 `ArtifactSpaceOwnerKind` 与 `ArtifactSpaceSort` 进行严格解析与非法值拒绝（非 Space 表面携带任一参数均抛出 `WorkspaceLocationError`）；默认值（`"all"`、`false`、`"newest"`、`"grid"`）在序列化时省略，保持默认 `?surface=space` 洁净且与全部现有测试 100% 兼容。
  2. 在 `artifact-space.ts` 扩展 `ArtifactSpaceNavigationIntent` 对应字段；在 `navigation.ts` 的 `restoreClientLocation` 中携带完整解析字段并在从 URL 恢复时同步回写默认值（保证浏览器后退回到无参 `?surface=space` 时也能正确还原开关与布局）；在 `artifact-space-actions.ts` 的 `openArtifactSpace` 中同步推送完整字段。
  3. 在 `ArtifactSpace.gallery.ts` 中于 `batch` 内原子应用 `pendingArtifactSpaceIntent` 的全部 10 项字段，并在 URL 同步 `createEffect` 中写出所有非默认视图参数。
- **影响面与风险**：同步复跑全部现有 `workspace-location` 相关测试（`artifact-space-model.test.ts`、`round14-coherence.test.ts`、`slices-bi-bj-coherence.test.ts`、`slices-bq-br-coherence.test.ts`、`workspace-space-coherence.test.ts`），确认零契约回归。

### `R18-05`：展开 `presentation@1` 后方向键翻页立即失效
- **可观察现象**：点击 `R18 Architecture Deck` 的 `Expand` 展开为应用内模态弹窗后，原按钮就地切换为 `Close` 并保持焦点；因 `top-layer.ts:138` 仅在 `!element.contains(doc.activeElement)` 时移动焦点，而 `PresentationArtifact.tsx` 的 `keyboardCondition` 要求 `currentDeck.isFocused()`，导致直接按 `ArrowRight` 毫无反应。
- **控制流根因（双层根因）**：
  1. `openArtifactWorkspace` 不支持产物声明展开后的主键盘交互面，焦点停留在头部 `Close` 按钮上。
  2. 在 `1280×720` 窄屏下，从 `< 520px` 的右侧检查器展开演示文稿进入宽屏弹窗后，`ResizeObserver` 触发 `applyResponsiveDeckSize` 调用 `deck.configure(...)`，而 Reveal.js 内部的 `focus.configure()` 在 `embedded` 模式下会无条件调用 `this.blur()`，即使真实 DOM 焦点仍在 `.reveal.msg-artifact-presentation` 宿主上也会清空 `currentDeck.isFocused()`。
- **根因方案**：
  1. 在 `packages/overlay/src/utils/top-layer.ts` 新增并导出 `resolveWorkspaceInitialFocus(container, activeElement)`：优先查找容器内可见且未禁用的 `[data-workspace-initial-focus]` 主键盘面（若当前焦点尚未位于该面内则返回它）；否则回退至既有策略（仅当焦点不在容器内时聚焦首个可 Tab 控件或容器自身）。`openArtifactWorkspace` 直接调用该单一解析函数。
  2. 在 `packages/overlay/src/utils/presentation-fullscreen.ts` 新增纯函数 `isPresentationKeyboardActive({ revealFocused, hostConnected, activeInsideHost })`，在 `PresentationArtifact.tsx` 的 `keyboardCondition` 与 `onOverviewEscapeCapture` 中以真实 DOM 焦点与 Reveal 焦点状态共同裁决，彻底免疫 `deck.configure()` 触发的内部 `blur()` 复位。
  3. 在 `PresentationArtifact.tsx` 的 Reveal 宿主 `<div class="reveal msg-artifact-presentation" tabIndex={0}>` 上声明 `data-workspace-initial-focus=""`。
  4. 展开后焦点立即落在幻灯片宿主，`ArrowRight`/`ArrowLeft`/`O`/`?` 在宽屏与窄屏跨断点展开下均零前置操作即刻生效；按 `Escape`（或 `Shift+Tab` 切回 `Close`）关闭弹窗时，`ArtifactFrame.tsx` 仍将焦点准确还原至 `Expand` 按钮。
- **影响面与风险**：仅声明了 `data-workspace-initial-focus` 的产物改变展开首焦，其余产物保持原行为；焦点陷阱（`Tab`/`Shift+Tab`）与关闭焦点还原完整保留。

### `R18-06`：`PresentationArtifact` 按 `F` 原生全屏被拒时抛出未捕获异常
- **可观察现象**：聚焦演示文稿并按 `F` 时，Reveal.js 内置 `keyboard.js` 直接调用 `enterFullscreen()`（内部未 `.catch()` `requestFullscreen()` 返回的 Promise），在 Chromium 拒绝全屏权限时产生未捕获页面错误 `TypeError: not granted`，且界面无任何提示。
- **直接触发点**：`PresentationArtifact.tsx` 未接管 Reveal.js 的 `F`（`keyCode === 70`）快捷键，将全屏请求直接交由不处理拒绝态的第三方工具函数。
- **根因方案**：
  1. 新增纯函数模块 `packages/overlay/src/utils/presentation-fullscreen.ts`，导出 `togglePresentationFullscreen(host, doc)`：当 `doc.fullscreenElement` 存在时调用并 `await doc.exitFullscreen()`（支持再次按 `F` 退出全屏）；否则校验 `host.requestFullscreen` 并 `await host.requestFullscreen()`；统一以 `try/catch` 捕获任何权限拒绝或 API 不可用异常，返回结构化结果 `{ ok: true, state }` 或 `{ ok: false, cause }`，杜绝未处理 Promise 拒绝。
  2. 在 `PresentationArtifact.tsx` 中通过 Reveal.js 官方 API `currentDeck.addKeyBinding(70, () => { void handleFullscreenToggle() })` 接管 `F` 键（纯数字 keyCode 不会在帮助弹层重复新增条目，原有双语 `F -> Fullscreen / 全屏显示` 保持不变）。
  3. 当 `togglePresentationFullscreen` 返回失败时，通过现有 `Feedback` 组件（复用已双语就绪的 `artifact.presentation.fullscreen`、`artifact.actions.failure_details`、`common.close` 键，配合 `formatErrorDetails(cause)`）在演示文稿内展示可关闭的非致命警告横幅，并在翻页、手动关闭或下次成功切换全屏时自动清除，零修改脏 `i18n/*.json`。
- **影响面与风险**：同时支持正常授权进入/退出全屏与拒绝时优雅降级反馈，保证 `pageErrors: []`。

---

## 三、测试与验收计划

1. **聚焦正向非 UI 单元测试**：新增 `packages/overlay/test/round18-coherence.test.ts`，覆盖：
   - `R18-01`：`computeTableAppendRevealState` 清除筛选与排序并精确计算末页页码（单页、跨页边界 `50` / `51` 行、最小行数归一化）。
   - `R18-03`：`isCodeEditorHoverEligible` 正向允许可见无模态编辑器，并在断链、隐藏/惰性祖先、零布局盒、阻塞模态层或隐藏文档下精确判定不可用。
   - `R18-04`：`workspaceLocationFromSearch` 与 `workspaceLocationHref` 对全部 10 项 Artifact Space 参数的完整往返序列化、默认参数省略及非法组合/非法枚举显式抛出 `WorkspaceLocationError`。
   - `R18-05`：`resolveWorkspaceInitialFocus` 对声明 `[data-workspace-initial-focus]` 的主键盘面优先聚焦、已在其内时保持不重复抢焦以及无标记时保持既有首焦逻辑。
   - `R18-06`：`togglePresentationFullscreen` 的正常进入、再次调用退出、API 缺失与拒绝 `TypeError: not granted` 时的结构化返回且不抛出未处理拒绝。
2. **关联既有单元测试与静态门禁**：
   - 运行 `bun --cwd packages/overlay test test/round18-coherence.test.ts test/artifact-space-model.test.ts test/round14-coherence.test.ts test/slices-bi-bj-coherence.test.ts test/slices-bq-br-coherence.test.ts test/workspace-space-coherence.test.ts test/delimited-text-edit.test.ts`
   - 运行 `bun --cwd packages/overlay typecheck && bun --cwd packages/overlay check:i18n && bun run check:module-topology && bun run check:package-topology && bun run check:dead-code && bun --cwd packages/overlay build`
3. **可见有头双语 Chromium GUI 实机复验（独立隔离端口 `17897`）**：
   - 复制 `round18-home` 至 `round18-verify-home`，从 `packages/opencorvus` 启动 `127.0.0.1:17897`。
   - Node.js Playwright 有头模式（`headless: false`）双语覆盖简体中文浅色（`1440×900`）与英文深色（`1280×720`），逐项实测 `R18-01`..`R18-06`，校验 `pageErrors: []`、`consoleErrors: []`、`PORT_17897=0`、夹具仓库洁净处于 `main`，并逐张以 `high` 分辨率人工查看每一张复验截图。

---

## 四、实施与验证结果回填

- **Commit 1（代码与单元测试）**：`777a99c13d5aea0ce0e0c73abf77de140e83b23e`（`fix(overlay): remediate round 18 table append, markdown heading focus, lsp hover, space url, and presentation keyboard/fullscreen`，16 文件变更，+607/-41 行，零触碰并发脏文件与 `i18n/*.json`）。
- **单元测试与静态门禁结果**：
  - 聚焦正向非 UI 单元测试（7 文件，39/39 通过，141 断言，0 失败）：
    - `packages/overlay/test/round18-coherence.test.ts`（6 pass, 38 expect）
    - `packages/overlay/test/artifact-space-model.test.ts`（6 pass, 25 expect）
    - `packages/overlay/test/round14-coherence.test.ts`（3 pass, 11 expect）
    - `packages/overlay/test/slices-bi-bj-coherence.test.ts`（3 pass, 9 expect）
    - `packages/overlay/test/slices-bq-br-coherence.test.ts`（2 pass, 8 expect）
    - `packages/overlay/test/workspace-space-coherence.test.ts`（3 pass, 12 expect）
    - `packages/overlay/test/delimited-text-edit.test.ts`（16 pass, 38 expect）
  - 静态门禁与构建：
    - `bun --cwd packages/overlay typecheck`：通过（0 错误）
    - `bun --cwd packages/overlay check:i18n`：通过（2 locales, 6045 top-level keys）
    - `bun run check:package-topology`：通过（10 workspace packages, 0 cycles）
    - `bun run check:dead-code`（Knip）：通过（0 死文件/未用依赖）
    - `bun --cwd packages/overlay build`（Vite 生产构建 + `check:renderer-surface`）：通过（`renderer public surface check passed (1 assignment, 1 declared global)`）
    - `check:module-topology`：`packages/overlay` 0 环（全仓唯一环位于并行任务改动前的 `packages/opencorvus/src/cli/registry.ts` 子系统，不在本轮所有权内）。
- **双语可见 Chromium 实机视觉验收台账（隔离端口 `17897`，有头 Chromium `headless: false`，Node.js Playwright `1.65.2`，14 张高分辨率截图全部逐张人工核验，`pageErrors: []`、`consoleErrors: []`、`PORT_17896=0`、`PORT_17897=0`、`repo-bq`/`repo-br` 洁净处于 `main`）**：
  - 验收脚本与原始报告：`C:/Users/hengu/.gemini/antigravity/brain/296fc3d2-5485-4602-add9-33a648df48a7/scratch/round18-verify.mjs`、`round18-verify-result.json`
  - **简体中文浅色（`zh-CN` / `light` / `1440×900`，6/6 通过）**：
    - `R18-02`（`zh-light-01-r18-02-heading-focus.png`）：选中 `H2` 后焦点稳定保留在 `.cm-content`，直接键入 `R18HeadingOK` 准确生成 `## R18HeadingOK`（第 1 行第 16 列，面包屑 `h2 R18HeadingOK`）。
    - `R18-03`（`zh-light-02-r18-03-no-stale-hover.png`）：`src/engine.ts` 在途 `/lsp/hover` 期间切至 `docs/guide.md` 及呼出快速打开弹窗后均 0 残留悬浮提示。
    - `R18-01`（`zh-light-03-r18-01-table-add-row.png`）：`data/orders.tsv` 筛选 `pending`（`2 / 6`）时点击 `+ 添加行`，自动清空筛选并显示 `显示 7 / 7 行`，立即进入第 7 行首格编辑并提交 `ORD-107`。
    - `R18-05`（`zh-light-04-r18-05-deck-expand-arrow.png`）：点击展开 `R18 Architecture Deck` 后首焦即落在 `.reveal.msg-artifact-presentation`，直接按 `ArrowRight` 翻至 `2 / 3`（`Transform`）。
    - `R18-06`（`zh-light-05-r18-06-fullscreen-denied.png`）：全屏权限拒绝时按 `F` 零未捕获异常，顶部呈现清晰可关闭的中文告警条（`全屏显示` / `请查看详细信息后重试。` / `详细信息` / `关闭`），幻灯片与底部控制栏完整无裁切。
    - `R18-04`（`zh-light-06-r18-04-space-before-reload.png`、`zh-light-07-r18-04-space-after-reload.png`）：开启 `已置顶`、`含已归档`、`含分支副本` 与 `列表` 视图后 URL 同步 `?surface=space&pinned=1&archived=1&forks=1&layout=list`，整页重载后全部开关与列表视图（2 项真实产物行）完整保留。
  - **英文深色（`en-US` / `dark` / `1280×720`，6/6 通过）**：
    - `R18-02`（`en-dark-01-r18-02-heading-focus.png`）：`## R18HeadingOK`（`Ln 1, Col 16`）首行直写通过，深色语法高亮清晰。
    - `R18-03`（`en-dark-02-r18-03-no-stale-hover.png`）：切签至 `guide.md` 与快速打开弹窗期间均为 0 残留悬浮提示。
    - `R18-01`（`en-dark-03-r18-01-table-add-row.png`）：筛选清空、`7 of 7 rows`、第 7 行首格编辑提交 `ORD-107` 清晰可见。
    - `R18-05`（`en-dark-04-r18-05-deck-expand-arrow.png`）：`1280×720` 窄检查器跨 `520px` 断点展开后，`isPresentationKeyboardActive` 免疫 Reveal `configure()` 内部 `blur()`，直接按 `ArrowRight` 即刻翻至 `2 / 3`。
    - `R18-06`（`en-dark-05-r18-06-fullscreen-denied.png`）：全屏被拒按 `F` 零未捕获异常，深色模式展示本地化警告条（`Fullscreen` / `Review the details, then try again.` / `Details` / `Close`），对比度与布局清晰无遮挡。
    - `R18-04`（`en-dark-06-r18-04-space-before-reload.png`、`en-dark-07-r18-04-space-after-reload.png`）：重载前后 `Pinned`、`Include archived`、`Include fork copies` 与 `List` 布局全部保留且列表行渲染正常。
