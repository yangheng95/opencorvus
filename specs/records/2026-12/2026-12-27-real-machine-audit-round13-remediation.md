# Round 13 实机深度审计与源码优化记录（Slices AW–AZ）

> 日期：2026-12-27
> 状态：已完成（全部 6/6 项确认缺陷已完成零碰撞源码根治、聚焦单测与全仓静态/拓扑/死代码/构建门禁通过、双语可见浏览器 7 张终态截图逐张人工复核通过；源码提交 `9da86ae01`）
> 审计来源：Astra（`gpt-6.3-astra`，`xhigh`，对源码仓库严格只读，隔离端口 `17886` / 夹具 `17891`，真实 DeepSeek V4.1 Flash 推理，325 张原分辨率可见浏览器截图，端口 `17886` & `17891` 均为 `0` 监听残留）
> 关联前序记录：[Round 12 实机审计与源码优化记录](2026-12-27-real-machine-audit-round12-remediation.md)

## Recall

### 1. 用户原始要求
- 继续指挥 Astra 实机测试 OpenCorvus Harness 中的破碎感、矛盾感与历史债，并根据调查与裁决直接对源码进行根治优化。

### 2. 验收指标与硬约束
- 遵循仓库根 `AGENTS.md`：
  - 先复核证据截图、源码与共享工作区冲突，方案落盘后再改源码。
  - 修复真实根因、保持单一事实来源（Single Source of Truth），禁止 fallback（后备路径）、旧协议兼容层、影子状态、显式 `any` 或 TypeScript（TS）抑制注释。
  - 对删除项目后清理浏览器端搜索历史（`R13-01`）、切换会话/任务时立即同步 URL 位置（`R13-02`）、终端端口芯片手动关闭后跨 ConPTY 重绘与回放防复活及新命令重启再现（`R13-03`）、同地址失败预览页二次打开自动重探测（`R13-04`）、嵌入页跨源跳转后“复制/发送起始链接”诚实标注与去旧标题（`R13-05`）、中文多步任务工具详情全面本地化（`R13-06`）均完成全仓横向审计。
  - 严格遵守共享工作区零碰撞约束：不触碰并行未提交文件（`BrowserPreviewPanel.tsx`、`workspace-search-model.tsx`）；多方共改的 `en-US.json`、`zh-CN.json`、`specs/README.md`、`specs/records/2026-12/README.md` 在提交阶段按 `HEAD` 精确增量暂存。
  - 非 UI（User Interface，用户界面）纯逻辑修复提供聚焦的正向契约单元测试，禁止新增、修改或运行任何 UI/DOM（Document Object Model，文档对象模型）自动化测试。
  - UI 验收须启动隔离服务端，以 Node.js Playwright 打开可见有头 Chromium（`headless: false`）覆盖中文浅色（`1440×900`）与英文深色（`1280×720`），人工逐张核查全部截图。
  - 禁用 `--no-verify`、`git reset`、`git clean`、`git rebase` 与 `git push --force`，完成后拉取合并并自动推送至 `origin/main`。

### 3. 已读资料与实机审计证据
- Astra Round 13 完整审计报告（覆盖 Slices AW–AZ：终端检测端口与集成浏览器预览、外部磁盘冲突与对比合并、Notebook/图片媒体查看器、运行中排队/插话与停止恢复、附件与 `@`/`/` 补全、非 Git 目录与双项目切换重载恢复、定时任务 `立即运行` 与运行历史、多步任务子代理钻取、诊断日志导出与 `1280×720` 窄屏压测，325 张原分辨率 PNG 截图，531 条机器事件日志，端口 `17886` & `17891` 均 `0` 监听残留）。
- 已逐张人工复核全部 6 项核心缺陷原图：`ay-readded-search.png`（`R13-01`）、`ay-early-reload-before.png`（`R13-02`）、`aw-x-2s.png`（`R13-03`）、`aw-restart-port-open.png`（`R13-04`）、`aw-newbuild-page2-draft.png`（`R13-05`）、`az-zh-tool-check.png`（`R13-06`）。
- 已读取源码：
  - `packages/overlay/src/app/work-ledger-actions.ts`、`services/workspace.ts`、`services/workspace-search.ts`、`components/WorkspaceSearchPanel.history.ts`、`services/composer-draft.ts`
  - `packages/overlay/src/services/conversation-session.ts`、`services/task.ts`、`services/workspace-location.ts`
  - `packages/overlay/src/services/detected-ports.ts`、`components/terminal/pane-session.ts`、`controller.ts`、`pane-state.ts`
  - `packages/overlay/src/app/dock.ts`、`services/browser-preview.ts`、`services/right-dock-chat-bridge.ts`、`components/BrowserPreviewPanel.core.ts`、`BrowserPreviewPanel.navigation.ts`、`BrowserPreviewPanel.evidence.ts`
  - `packages/overlay/src/utils/tool.details.ts`、`packages/opencorvus/src/tool/panel/queries.ts`、`packages/opencorvus/src/tool/artifact-batch.ts`

### 4. 横向审计与共享工作区零碰撞核验
- **R13-01（P1 · 零碰撞）**：横向核查全仓 `localStorage` 键，除按唯一 `sessionID`/`taskID` 隔离的会话状态外，`opencorvus.workspaceSearch.history` 是唯一按规范目录 `projectDirectoryKey(directory)` 持久化的项目历史；`deleteWorkLedgerProject` 成功删除项目后未清理该目录对应的历史键（含跨不同 `authority.revision` 的历史版本），导致同路径重加项目时旧搜索词全部复活并可一键重跑。
- **R13-02（P2 · 零碰撞）**：横向核查全部 `replaceWorkspaceLocation` 调用点，发现 `selectConversationSession`（`conversation-session.ts:302-369`）与 `selectTask`（`task.ts:190-293`）均在同步阶段切换了 `selectedSource` 和界面标题/草稿，却将 `replaceWorkspaceLocation` 延后至异步加载完成之后；用户在加载窗口内刷新时，冷启动优先读取未更新的 URL，导致跳回旧项目与旧会话。
- **R13-03（P2 · 零碰撞）**：`dismissDetectedPort` 仅从 `sources()` 中移除了条目；点击 `×` 隐藏端口栏会引发终端高度变化并触发 Windows ConPTY 重绘（或切换标签时 `cursor: 0` 回放旧输出），`pane-session.ts` 再次扫描同一输出行立即将已关闭端口重新登记。按 `(directoryKey, portKey, paneKey)` 记录被关闭时的命令代次（`paneEpoch`），仅在用户提交新命令或开启新终端时推进代次，即可在重绘/回放期稳定保持关闭并在重启服务时自动重新发现。
- **R13-04（P2 · 零碰撞）**：`app/dock.ts:410-434` 的 `openBrowserPreviewFromMessage` 命中同地址已有浏览器标签页时只切回标签而不触发失败页重新探测；`BrowserPreviewPanel.core.ts` 的 `stageView` 以 `probe && !probe.embeddable` 精确表达失败/不可达卡片态，健康页为 `probe.embeddable === true`。新增按 `tabID` 的重探测触发信号，仅当已有标签页处于失败卡片态时自动递增 `webPreviewNonce` 重新探测，健康页原状态不受打扰。
- **R13-05（P2 · 零碰撞）**：`BrowserPreviewPanel.core.ts` 已有 `embedFrameDiverged()` 准确感知跨源框架内跳转，但 `BrowserPreviewPanel.navigation.ts` 仍用“复制链接 / Copy URL”“将当前链接发送到对话 / Send current URL to Chat”并附带旧起始页标题（`[Orion R13 Preview](http://127.0.0.1:17891/)`）。分歧态下统一改用诚实文案（`复制起始链接 / Copy start URL`、`将起始链接发送到对话 / Send start URL to Chat`）并仅发送真实起始 URL 而不附带过期的起始页标题。
- **R13-06（P3 · 零碰撞）**：横向扫描 `packages/opencorvus/src/tool/panel/*.ts` 与 `artifact-batch.ts` 全部固定工具标题，`tool.details.ts:587-606` 的 `PANEL_TASK_TITLE_KEYS` 仅覆盖 6 条状态变更标题，遗漏了 `Tasks`、`Mission Tasks`、`Task dispatch evidence`、`Task evidence Messages`、`Task Artifact`、`Task message`、`Checks updated`、`Mission started/completed/blocked`、`Expert Squad`、`Multica Squads`、`Work started`、`Session created/forked/selected`、`Task selected`、`Interaction replied/rejected` 以及计数型 `Artifacts (N)`、`Artifact queries (N)`。统一经 `localizeStructuredToolTitle` 本地化，同时保留用户/模型命名的任务与交付物标题原文。
- **零碰撞确认**：本轮全部 12 个目标源码文件在工作区均 `clean`（并行脏文件 `BrowserPreviewPanel.tsx` 与 `workspace-search-model.tsx` 均无需触碰）；`en-US.json`、`zh-CN.json`、`specs/README.md`、`specs/records/2026-12/README.md` 提交时采用 `HEAD` 精确增量暂存。

## 缺陷裁决与本轮实施范围

| 编号 | 优先级 | 类别 | 问题摘要 | 本轮零碰撞文件边界 |
|---|---|---|---|---|
| **R13-01** | **P1** | 矛盾感（AY） | 删除项目后同路径重加仍恢复并可执行旧搜索历史 | `services/workspace-search.ts`、`app/work-ledger-actions.ts` |
| **R13-02** | P2 | 运行故障（AY） | 切换项目/会话后在异步加载窗口内刷新跳回旧会话 | `services/conversation-session.ts`、`services/task.ts`、`services/workspace-location.ts` |
| **R13-03** | P2 | 运行故障（AW） | 停服后关闭绿色端口芯片会在重绘/回放时复活 | `services/detected-ports.ts`、`components/terminal/pane-state.ts`、`app/dock.ts` |
| **R13-04** | P2 | 破碎感（AW） | 服务重启后从端口再次打开仍停留在旧失败预览卡 | `services/browser-preview.ts`、`app/dock.ts`、`components/BrowserPreviewPanel.core.ts` |
| **R13-05** | P2 | 矛盾感（AW） | 跨源页内跳转后菜单仍称“当前链接”并插入过期起始页标题 | `services/right-dock-chat-bridge.ts`、`components/BrowserPreviewPanel.navigation.ts`、`i18n/en-US.json`、`i18n/zh-CN.json` |
| **R13-06** | P3 | 历史债（AZ） | 中文 Mission 任务详情混入英文固定工具标题与计数 | `utils/tool.details.ts`、`i18n/en-US.json`、`i18n/zh-CN.json` |

## 详细设计

### 1. R13-01：删除项目同步清空当前服务与身份下该目录的全部浏览器搜索历史
- `packages/overlay/src/services/workspace-search.ts`：
  - 新增纯函数 `isWorkspaceSearchHistoryKeyForDirectory(rawKey, { origin, pathname, principal, directoryKey })` 匹配同服务、同用户、同目录（跨任意 `authority.revision`）的 `opencorvus.workspaceSearch.history` 键。
  - 新增 `clearWorkspaceSearchHistoryForDirectory(directory)` 遍历 `localStorage` 删除全部命中键。
- `packages/overlay/src/app/work-ledger-actions.ts`：`deleteWorkLedgerProject` 在 `deleteProjectState` 成功后立即对 `projectDirectory`（及服务端回执 `outcome.result.directory`）调用 `clearWorkspaceSearchHistoryForDirectory`。

### 2. R13-02：切换会话/任务时同步更新浏览器 URL，并在失败回退时收敛
- `packages/overlay/src/services/workspace-location.ts`：新增纯函数 `initialSelectionWorkspaceLocation(source)` 将选中来源映射为即时 URL 位置。
- `packages/overlay/src/services/conversation-session.ts`：在同步 `batch` 设置 `selectedSource(initialSource)` 时即刻调用 `replaceWorkspaceLocation`，待 `claim` 规范化目录后再次同步以保持权威路径一致。
- `packages/overlay/src/services/task.ts`：在同步 `batch` 设置 `selectedSource`（`nextTaskID` 非空）时即刻调用 `replaceWorkspaceLocation({ kind: "task", taskID: nextTaskID })`。

### 3. R13-03：终端检测端口按命令代次记忆关闭状态，防重绘/回放复活且允许重启再现
- `packages/overlay/src/services/detected-ports.ts`：
  - 维护每个终端面板 `${terminalTabID}:${paneIndex}` 的命令代次 `paneEpochs` 与按 `${projectDirectoryKey(directory)}\0${key}` 索引的关闭快照 `dismissedPaneEpochs`。
  - `dismissDetectedPort(directory, key)` 移除当前端口记录并为该目录下当前已存在的终端面板记录当前 `paneEpoch`；后续同代次的 ConPTY 重绘或 `cursor: 0` 回放均被过滤。
  - 新增 `bumpDetectedPortPaneEpoch(terminalTabID, paneIndex)` 与 `releaseDetectedPortPaneState(terminalTabID)`：用户提交新命令（`onData` 含 `\r` 或 `runCommandInTerminal`）时递增面板代次，使新启动的同端口服务重新出现；关闭终端标签时清理该标签的代次与关闭表项。
- `packages/overlay/src/components/terminal/pane-state.ts` & `app/dock.ts`：在新命令块启动（`blocks()[0]?.id` 变化）与关闭终端标签时调用上述生命周期函数。

### 4. R13-04：再次从端口/消息打开同地址浏览器标签时自动重探测失败页
- `packages/overlay/src/services/browser-preview.ts`：新增 `requestBrowserTabReprobeIfFailed(tabID)`、`browserTabReopenRevision(tabID)`、`clearBrowserTabReopenRequest(tabID)` 及纯函数 `shouldReprobeBrowserTabOnReopen({ webEmbedHostMode, isLive, probe })`。
- `packages/overlay/src/app/dock.ts`：`openBrowserPreviewFromMessage` 命中已有同地址标签时同步调用 `requestBrowserTabReprobeIfFailed(existing.id)`；关闭浏览器标签时清理该请求状态。
- `packages/overlay/src/components/BrowserPreviewPanel.core.ts`：监听当前 `props.tabID` 的 `browserTabReopenRevision`，当递增且 `shouldReprobeBrowserTabOnReopen` 为真时触发与 `reload` 等价的重新探测。

### 5. R13-05：嵌入页跨源分歧后诚实标注起始链接并移除过期起始页标题
- `packages/overlay/src/services/right-dock-chat-bridge.ts`：新增纯函数 `resolveBrowserPreviewUrlActions({ url, title, embedFrameDiverged })`，分歧态返回 `browser_preview.web.copy_start_url`、`browser_preview.send_start_url_to_chat` 及不附带过期起始页标题的 `chatText`。
- `packages/overlay/src/components/BrowserPreviewPanel.navigation.ts`：菜单项文案与 `send-chat` 动作统一消费 `resolveBrowserPreviewUrlActions`。
- `i18n/en-US.json` & `zh-CN.json`：对称新增 `browser_preview.web.copy_start_url` 与 `browser_preview.send_start_url_to_chat`。

### 6. R13-06：多步任务与产物批处理固定后端标题全量本地化
- `packages/overlay/src/utils/tool.details.ts`：抽出纯函数 `localizeStructuredToolTitle(title)`，全面映射 `panel/*.ts` 固定标题与 `artifact-batch.ts` 的 `Artifacts (N)` / `Artifact queries (N)` 计数标题；非固定标题（用户/模型命名实体）保持原样。
- `i18n/en-US.json` & `zh-CN.json`：对称补充 `tool.panel_task.*` 与 `tool.artifact_batch.*` 词条。

## 验证结果与验收台账

### 单元测试与静态门禁（全部通过，Exit 0）
- 聚焦正向契约单元测试：`bun --cwd packages/overlay test test/round13-coherence.test.ts test/round12-coherence.test.ts` — **10/10 PASS**（Round 13 新增 6 项测试 / 30 断言，Round 12 回归 4 项测试，合计 76 断言）。
- 类型与词条门禁：`bun --cwd packages/overlay typecheck`（0 错误）、`bun --cwd packages/overlay check:i18n`（`2 locales, 5980 top-level keys`）、`bun --cwd packages/overlay check:css-tokens`（通过）。
- 全仓拓扑与死代码门禁：`bun run check:module-topology`（`0/0` 循环）、`bun run check:package-topology`（`0` 循环）、`bun run check:dead-code`（Knip `0` 死代码）、`bun --cwd packages/overlay build`（含 `check:renderer-surface`，产物 `main-C1Pfxt6U.js`）。
- 文档索引门禁：`bun run check:architecture-index`（通过）。

### 真实可见 GUI 验收台账（已完成，7/7 通过，0 页面错误，0 端口残留）
- 隔离端口：`17887`（独立 `round13-verify-home`、夹具端口 `17891`），以 Node.js Playwright 1.65.2 启动可见有头 Chromium（`headless: false`），覆盖 `zh-CN` 浅色（`1440×900`）与 `en-US` 深色（`1280×720`，背景 `rgb(12, 12, 13)`），`pageErrors: []`，结束清理后端口 `17887` 与 `17891` 均为 `0` 监听残留；全部 7 张高分辨率截图已逐张人工视觉复核确认。

| 验收项 | 状态 | 实机证据与说明 |
|---|---|---|
| R13-01 删除项目后重加同路径不再显示或恢复旧搜索历史 | **已通过** | `01-r13-01-deleted-project-no-search-history-zh-light.png`：删除前确认存在搜索历史 `NONGIT_AY_MARKER_731`，删除 `non-git-ay` 后 `localStorage` 残留键为 `[]`，同路径重加后打开“全文搜索”显示干净空态，无任何复活历史芯片 |
| R13-02 切换项目/会话后同步更新浏览器 URL，立即刷新仍停留在新会话 | **已通过** | `02-r13-02-immediate-reload-zh-light.png`：点击 `non-git-ay` 下 `R13-AY-VERIFY-SESSION` 后 `120ms` 内浏览器 URL 已同步切换至 `sessionID=ses_hcXM2iDpDUcCqUV1QNR4`，立即刷新并水合后仍停留在 `non-git-ay` 与 `R13-AY-VERIFY-SESSION` |
| R13-03 停服后关闭终端端口芯片不复活，重启服务后新命令可重新检测 | **已通过** | `03-r13-03-port-dismissed-stable-zh-light.png`：停服后点击 `×` 关闭 `17891` 端口芯片并静置 `2.5s`（跨 Windows ConPTY 重绘窗口）仍保持关闭；输入新命令重新启动 `dev-preview.mjs` 后立即重新检测出现端口芯片 |
| R13-04 服务重启后从端口再次打开已有失败预览标签自动重探测恢复页面 | **已通过** | `04-r13-04-restart-port-auto-reprobes-zh-light.png`：停服刷新确认浏览器标签进入失败卡片态后，重启服务再点击绿色端口芯片，已有标签页自动重探测并直接渲染实时页面 `Orion R13 Live Preview` |
| R13-05 跨源页内跳转后菜单显示“起始链接”且发送结果不带过期起始页标题 | **已通过** | `05-r13-05-diverged-start-url-menu-zh-light.png`（中文浅色 `1440×900`）与 `07-r13-05-diverged-start-url-menu-en-dark.png`（英文深色 `1280×720`）：跨源跳转至 Page 2 后菜单准确显示“复制起始链接 / 将起始链接发送到对话”（英文为 `Copy start URL` / `Send start URL to Chat`），点击发送仅写入 `http://127.0.0.1:17891/`，不含过期标题 `[Orion R13 Preview]` |
| R13-06 中文 Mission 任务详情中固定后端工具标题与产物计数全面中文化 | **已通过** | `06-r13-06-mission-zh-tools-light.png`：`R13 Orion` 多步任务详情稳定显示 `查看任务 · 任务列表`、`7 次操作 · 读取执行证据 · 任务派发证据`、`读取任务产物 · 5 份产物`，无英文固定后端标题泄漏，同时原样保留交付物名称 `R13 Orion Read-Only Audit` |
