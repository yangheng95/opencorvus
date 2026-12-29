# OpenCorvus Harness 第三十七轮 Astra 实机深度审计与源码根因优化方案（Slices ES–EV · 隔离端口 19031–19045）

## 1. Recall（原始要求、验收指标、硬约束与全仓核查）

- **用户原始要求**：
  > `继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`
- **隔离端口与严格流式约束**：
  - 审计端口：`19031`–`19034`（Server，服务端）与 `19041`–`19044`（Strict Streaming Mock LLM，严格流式模拟大语言模型，`nonStreamingCount = 0`）。
  - 实机复验端口：`19035`（Server）与 `19045`（Strict Streaming Mock LLM，`nonStreamingCount = 0`）。
  - 全部 10 个端口起跑前已验证 `ALL_10_PORTS_FREE_19031_19045`，收尾后再次核实全部释放。
- **硬约束（遵循 `AGENTS.md`）**：
  - 单一真源根因修复，禁止后备路径（fallback）、旧协议兼容层、影子状态、绕行补丁与无分析改动。
  - 所有大语言模型（LLM，Large Language Model）交互必须严格流式（`nonStreamingCount = 0`）。
  - 绝不新增、修改或运行用户界面（UI，User Interface）自动化测试；UI 验收仅使用可见有头（headed）Chromium 实机交互 + 截图人工视觉复核。
  - 零跨文件并发污染：不修改 `packages/overlay/src/i18n/en-US.json` / `zh-CN.json`，精确路径提交（`git commit --only -- ...`），并经完整 `.husky/pre-push` 门禁推送，绝不使用 `--no-verify`。
- **四路独立 Astra 实机只读审计实测汇总**：
  - **Slice `ES`（`19031`/`19041`）与 Slice `ET`（`19032`/`19042`）**：运行中触发上游内容安全过滤提前退出，已核实并清理对应端口残留，全部 10 端口释放。
  - **Slice `EU`（`19033`/`19043` · Chat Workbench / Composer / Split Panes / File Viewers / Artifact Space）**：完整覆盖 8 组视口/主题/双语矩阵、193 张实机截图、`pageErrors = 0`、`50/50` 严格流式，确认 5 项 `[CLEAN]` 缺陷（`EU-01`..`EU-05`，含 2 High + 3 Medium）。
  - **Slice `EV`（`19034`/`19044` · Terminal / File Explorer / Git Review / Browser Panel / Quick Open / Evolution Sidebar）**：完整覆盖 8 组视口/主题/双语矩阵、181 张实机截图、`pageErrors = 0`、`14/14` 严格流式，确认 5 项 `[CLEAN]` 缺陷（`EV-01`..`EV-05`，含 3 High + 2 Medium）。
- **主 Agent 独立核查与审图结论**：
  - 人工核查关键缺陷截图（`en-light-back.png`、`sheet-row7.png`、`zh-retry-closed.png`、`179-dark-scope.png`、`171-narrow-scope.png`），确认全部 10 项均为高价值真实缺陷，且所涉 18 个目标文件在当前工作区 100% 干净，全部纳入 **Wave 197**（零 `i18n/*.json` 修改）一次性根治。

---

## 2. Wave 197 — 桌面界面与前端服务根因修复方案（10 项 `[CLEAN]`，5 High + 5 Medium）

| 编号 | 级别 | 目标文件 | 现象与根因 | 单一真源根因修复 |
|---|---|---|---|---|
| `EU-01` | High | `packages/overlay/src/components/MarkdownPreviewFind.tsx` | 切往设置页切换语言再返回 Markdown 预览后，查找框显示“未找到匹配项”而正文清晰可见目标词；`results` memo 缓存了隐藏态的空扫描且未监听预览区重新变为可见。 | 在 `MarkdownPreviewFind` 内为 `props.region` 增加可见性信号（`IntersectionObserver` + `ResizeObserver` 追踪 `checkVisibility` / 非零尺寸），恢复可见时递增可见性修订号驱动现有 `results` memo 重算。 |
| `EU-02` | High | `packages/overlay/src/utils/top-layer.ts` | 在展开文档浮层中按 `Shift+Tab` 回绕焦点时，焦点落至 `y = 7,717` 的屏外链接且滚动位置仍为 `0`；回绕分支调用 `focus({ preventScroll: true })` 却未显露目标。 | 为顶层工作区焦点回绕抽取统一 `focusAndReveal(target)`，先聚焦再用 `scrollIntoView({ block: "nearest", inline: "nearest" })` 在工作区滚动容器内显露目标而不滚动背景。 |
| `EU-03` | Medium | `packages/overlay/src/components/OfficePreview.controller.ts` | 电子表格（XLSX）键盘移动到 `B7`/`C12` 时，底部浮动的 `Quote to AI / Comment to AI` 条遮挡选中单元格与蓝色选框；`captureSelection` 未为表格选区提供 `getSelectionRect`。 | 利用 `@silurus/ooxml` 的 `active.getCellViewportRect(cell)` 与画布 `getBoundingClientRect()` 计算实时选区纵向边界并传入 `getSelectionRect`，复用 `DocumentSelectionActions` 碰撞避让逻辑。 |
| `EU-04` | Medium | `packages/overlay/src/components/MarkdownPreviewFind.tsx` | Markdown 预览宽表水平滚动至左端时查找位于第 14 列的 `Seattle`，仅垂直滚动导致命中单元格停留在视口右侧屏外。 | 在激活命中滚动逻辑中遍历命中节点到预览区之间的水平滚动祖先，按最小距离调整 `scrollLeft` 以显露命中后再做纵向校准。 |
| `EU-05` | Medium | `packages/overlay/src/styles/surfaces/conversation.02-agent-rail.css` | 窄聊天栏中自动重试状态行（`697px`）在 `395px` 容器内被硬裁切且透明度呼吸最低降至 `0.48`。 | 利用 `ConversationCard.tsx` 已有的 `[data-retry="true"]` 标记，为重试状态文本放开换行与长词断行（`min-width: 0; white-space: normal; overflow-wrap: anywhere`）并保持稳定不透明度。 |
| `EV-01` | High | `packages/overlay/src/components/terminal/PaneToolbar.tsx`<br>`packages/overlay/src/components/terminal/pane-session.ts` | 终端运行长耗时命令时，切换 Shell Profile 或点击重启直接销毁原 PTY（Pseudo-Terminal，伪终端）而不弹出运行中确认对话框。 | 在 `pane-session.ts` 复用 `terminalCommandSnapshot` + `ownsTerminalCommands` + `showAppDialog` 封装 `confirmReplaceRunningSession`，统一守护 Profile 切换与重启，确认前保留原标题、Profile 与会话。 |
| `EV-02` | High | `packages/overlay/src/components/FileExplorerPanel.tree-selection.ts`<br>`packages/overlay/src/components/FileExplorerPanel.selection-actions.ts` | 选中两个文件后开启“仅显示 Git 变更”筛选，再拖拽唯一可见选中项时，被筛选隐藏的未变更文件也一并被移动；`acceptedSearchPaths` 仅在文本搜索时生效，忽略了 Git 变更筛选。 | 将隐藏选区与可操作选区统一基于当前过滤后的可见行（涵盖文本搜索与 `gitOnly` 筛选）推导，拖拽与菜单操作仅作用于当前可见选区并复用现有外部选区提示。 |
| `EV-03` | High | `packages/overlay/src/services/rsi-genome.ts` | 打开项目后进入自进化（Evolution）切换至“全局（Global）”视图时，前端仍附带 `directory` 参数发送 `scope=global&directory=...` 触发服务端 HTTP 400 `invalid_request`。 | 在单一真源 `scopeQuery` 中，当 `input.scope === "global"` 时仅发送 `scope=global`，绝不附带 `projectID` 或 `directory`。 |
| `EV-04` | Medium | `packages/overlay/src/utils/browser-bookmarks.ts`<br>`packages/overlay/src/components/BrowserPreviewPanel.core.ts`<br>`packages/overlay/src/components/BrowserPreviewPanel.navigation.ts` | 分屏打开两个嵌入式浏览器并访问同一地址，上屏收藏后下屏菜单仍显示“收藏此页”，点击后因调用 `toggleBrowserBookmark` 反而把刚保存的书签删空。 | 在 `browser-bookmarks.ts` 建立跨分屏共享的响应式书签源并提供幂等 `addBrowserBookmark` / `removeBrowserBookmark`，分屏实时同步且按显式意图增删。 |
| `EV-05` | Medium | `packages/overlay/src/styles/surfaces/changes.01-toolbar-commit.css` | 窄分屏 Git Review 提交抽屉中“Confirm scope: Commit staged changes only”按钮（`287px`）在 `210px` 区域内被右缘裁切。 | 在 `.changes-commit-drawer > .oc-feedback .oc-feedback__actions .oc-button` 约束 `max-width: 100%; height: auto; min-height: var(--oc-button-height); white-space: normal; text-align: left;`。 |

---

## 3. Delivery Ledger（实施与验收台账）

- **Wave 197（桌面界面与前端服务 10 项 `[CLEAN]` 根因修复，5 High + 5 Medium，零 `i18n/*.json` 修改）**：
  - 改动文件：`packages/overlay/src/components/MarkdownPreviewFind.tsx`、`packages/overlay/src/utils/top-layer.ts`、`packages/overlay/src/components/OfficePreview.controller.ts`、`packages/overlay/src/styles/surfaces/conversation.02-agent-rail.css`、`packages/overlay/src/components/terminal/pane-session.ts`、`packages/overlay/src/components/terminal/PaneToolbar.tsx`、`packages/overlay/src/components/FileExplorerPanel.tree-selection.ts`、`packages/overlay/src/components/FileExplorerPanel.selection-actions.ts`、`packages/overlay/src/services/rsi-genome.ts`、`packages/overlay/src/utils/browser-bookmarks.ts`、`packages/overlay/src/components/BrowserPreviewPanel.core.ts`、`packages/overlay/src/components/BrowserPreviewPanel.navigation.ts`、`packages/overlay/src/styles/surfaces/changes.01-toolbar-commit.css`。
  - 静态门禁验证：`check:architecture-index ok`、`check:i18n ok (2 locales, 6109 top-level keys)`、`vite build + check:renderer-surface` 通过、`check:css-tokens` 通过（`15933 references across 2 documents`）。
- **端口 `19035`/`19045` 真实服务端 + 可见有头 Chromium 实机复验**：
  - `EV-03` 实测在已打开项目下切换 Evolution 至 Global 发送 `GET /global/rsi/overview?scope=global` 返回 HTTP `200`（不再携带 `directory` 触发 400）；严格流式 `nonStreamingCount = 0`，`pageErrors = 0`。
  - 人工视觉复核 2 张实机截图（`r37-verify-evolution-global.png`、`r37-verify-workspace.png`）全部正常，无错误横幅、无裁切。

