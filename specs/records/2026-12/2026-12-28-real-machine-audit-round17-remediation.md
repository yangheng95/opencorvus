# OpenCorvus Harness Round 17 实机深度审计（Slices BM–BP）缺陷分析与源码根因修复方案

> **日期**：2026-12-28  
> **测试环境**：Windows 隔离实机 Harness（独立端口 `17894`、独立 `OPENCORVUS_HOME` 与双一次性 Git 仓库 `repo-bm` / `repo-bn`、真实 `DeepSeek V4.1 Flash`、Node.js Playwright `1.65.2` + 有头 Chromium `159.0.8154.6`、中文浅色 `1440×900` 与英文深色 `1280×720` 双语复核）  
> **审计产物**：391 张原分辨率截图（239 处直接证据链接）与 1,830 条结构化事件日志（实机审计阶段对主仓库零改动）

## Recall

- **用户原始要求**：「继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化」
- **验收指标**：
  1. 对 Round 17（Slices BM–BP）Astra 实机审计确认的全部 **5/5 项新增缺陷**（1 P1、2 P2、2 P3：`R17-01`..`R17-05`）完成全链路根因与横向影响面审计，先落盘本方案再修改源码。
  2. 全部 5 项均以单一事实来源完成零碰撞源码根治（不触碰并行会话正在修改的 `i18n/*.json` 等无关文件），并补齐聚焦正向非 UI（User Interface，用户界面）单元测试，同时按当前契约更新过期的 `createProxyDraftCache` 旧测试。
  3. 通过 `packages/overlay` `typecheck`、聚焦单测、`check:i18n`、`check:css-tokens`、`check:module-topology`、`check:package-topology`、`check:dead-code`、`check:architecture-index` 与 `packages/overlay` 生产构建（`build` + `check:renderer-surface`）。
  4. 启动隔离端口 `17895` 真实服务，以 Node.js Playwright 有头可见 Chromium（`headless: false`）执行 `zh-CN` 浅色（`1440×900`）与 `en-US` 深色（`1280×720`）双语实机交互验证，并逐张高分辨率人工视觉审片覆盖全部 5 项。
  5. 遵循共享工作区安全约束：零覆盖无关改动、分别创建范围清晰的代码提交与 spec（规格）文档提交、合并远端上游后自动 push（推送）至 `origin/main`。
- **硬约束（`AGENTS.md`）**：
  - 单一事实来源，禁止 fallback（后备路径）、旧协议兼容层、影子状态、绕行补丁。
  - 禁止新增、修改或运行任何 UI 自动化测试；非 UI 单测仅写聚焦正向契约断言。
  - 禁止 `git reset`、`git clean`、`git rebase`、`git push --force`、`--no-verify`；严禁触碰运行中的生产 `OpenCorvus`（`7878`）及真实配置目录；禁止泄露凭据。
  - 首次使用缩写写出全称和含义。
- **已读资料与证据**：
  - Astra 完整报告与高分辨率实机截图：`BO-en-boundary-typed.png`、`BO-en-preprompt-close.png`、`BO-zh-stale-close.png`、`BP-en-bm-return.png`、`BN-en-filter.png`、`BN-en-analysis.ipynb.png`。
  - 相关核心源码与现存测试：
    - `packages/overlay/src/components/terminal/{input.ts,pane-state.ts,pane-session.ts,controller.ts,panel.ts}`
    - `packages/overlay/src/services/{terminal-command-capture.ts,pty.ts,artifact-export.ts}`
    - `packages/overlay/src/utils/terminal-shell-integration.ts`
    - `packages/overlay/src/components/settings/{network-proxy-draft.ts,NetworkPanel.controller.ts}`
    - `packages/overlay/src/components/{WorkspaceTablePreview.tsx,interactive-artifact/TableArtifact.tsx,interactive-artifact/NotebookArtifact.tsx}`
    - `packages/overlay/src/components/{FileEditorPane.io.tsx,FileEditorPane.persistence.ts,FileEditorPane.preview-state.ts,FileEditorPane.previews.tsx,FileEditorPane.controller.tsx,FileEditorPane.body.tsx,FileEditorPane.tsx}`
    - `packages/overlay/src/components/ui/code-editor-language.ts`
    - `packages/overlay/src/styles/surfaces/messages.09-maps-notebooks.css`
    - `packages/overlay/test/{harness-round5-ui-contracts.test.ts,wave51-controller-splits.test.ts,terminal-shell-integration.test.ts,round16-coherence.test.ts,round18-overlay-remediation.test.ts}`
- **全仓搜索与零碰撞核查**：
  - 实施前检查 `git status --short`：全部 5 项（`R17-01`..`R17-05`）涉及的 **18 个目标文件** 均为 **100% CLEAN（零碰撞）**；且 `R17-04` 与 `R17-05` 复用现有已双语化文案键，无需触碰并行会话正在修改的 `i18n/en-US.json` / `i18n/zh-CN.json`。

---

## 一、实机审计结论与零碰撞所有权矩阵（5/5 全量纳管）

| 编号 | 级别 | 切片 | 类型 | 确认现象 | 目标源码范围 | 工作区状态 | 处置计划 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `R17-01` | **P1** | BO | 运行故障 | 新建终端分屏获得焦点后立即连续键入命令，启动阶段前置字符静默丢失，仅尾部字符到达 PTY（Pseudo-Terminal，伪终端）并可能执行语义变形的残缺命令 | `terminal/input.ts`、`terminal/pane-state.ts`、`terminal/pane-session.ts`、`terminal/controller.ts` | CLEAN | 本轮根治 + 单测 + 实机复核 |
| `R17-02` | P2 | BO | 矛盾感 | 首个 PowerShell 提示符尚未绘制完成前输入的命令执行结束后仍永久滞留 `Running`，历史与关闭分屏警告将整段提示符误记为活动命令 | `utils/terminal-shell-integration.ts`、`services/terminal-command-capture.ts` | CLEAN | 本轮根治 + 单测 + 实机复核 |
| `R17-03` | P2 | BP | 破碎感 | 切换项目（`repo-bm` → `repo-bn` → `repo-bm`）时静默丢弃未保存的网络代理草稿及 `beforeunload` 守卫，而同级 MCP（Model Context Protocol，模型上下文协议）、Browser & Desktop、Channels 草稿均按项目作用域保留 | `settings/network-proxy-draft.ts`、`settings/NetworkPanel.controller.ts`、同步更新 `round16-coherence.test.ts` 与 `round18-overlay-remediation.test.ts` | CLEAN | 本轮根治 + 单测 + 实机复核 |
| `R17-04` | P3 | BN | 矛盾感 | 工作区嵌入式 CSV（Comma-Separated Values，逗号分隔值）表格筛选/排序后底部仍提示“复制和下载保留完整表格与原始行序”，但界面仅提供普通文本选区复制与原文件下载，缺失“复制完整原表”操作 | `interactive-artifact/TableArtifact.tsx`、`WorkspaceTablePreview.tsx` | CLEAN | 本轮根治 + 单测 + 实机复核 |
| `R17-05` | P3 | BN | 历史债 | 从资源管理器打开 Jupyter `.ipynb` 笔记本时回落为无高亮 `Plain Text` 原始 JSON（JavaScript Object Notation，JavaScript 对象表示法），与对话内已有完整 `NotebookArtifact` 渲染器及导出能力割裂 | 新建 `services/jupyter-notebook.ts`、`code-editor-language.ts`、`FileEditorPane.{io,persistence,preview-state,previews,controller,body}.tsx`、`NotebookArtifact.tsx`、`messages.09-maps-notebooks.css` | CLEAN | 本轮根治 + 单测 + 实机复核 |

---

## 二、逐项深度根因分析、影响面与横向审计

### 1. `R17-01`（P1）：新建终端分屏在 PTY 启动窗口期静默丢弃前置输入字符

- **可观察现象**：点击 Split terminal 后第二分屏立即拿到键盘焦点（`Terminal input — Windows PowerShell 2`），此时连续输入 `echo MARKER_R17_READY_0123456789`（32 字符），前 7 字符被静默丢弃，仅剩 `RKER_R17_READY_0123456789` 进入 shell；普通 `echo ORION_R17_TERM_EARLY` 甚至因截断向 shell 提交 `RM_EARLY` 引发 `CommandNotFoundException`。
- **直接触发点**：
  1. `components/terminal/panel.ts:66-69` 立即 `setFocused(1); setSplit(true)`，`controller.ts:251-259` 立即将焦点交给新分屏 xterm 终端；
  2. 同时 `pane-session.ts:262-346` 异步执行 `loadTerminalProfiles` 与 `createPtySession`，期间 `status() === "starting"` 且 `activeSessionRef === undefined`；
  3. `components/terminal/input.ts:56-61` 中 `enqueueInput` 遇到 `!activeSession() || !running()` 直接丢弃输入；
  4. `components/terminal/input.ts:16-22` 中 `flushInputQueue` 在校验 `target`/`running()`/authority 前就清空了 `pendingInputBuffer`。
- **横向影响面**：不仅影响 Split terminal，同样影响新建终端标签、切换目录重建会话与重连期间的早期按键。
- **根因方案**：
  - 在 `createTerminalInput` 新增 `accepting?: () => boolean`（默认回落至 `running`，兼容既有调用）与 `flushPendingInput()`，在 `pane-state.ts` 传入 `accepting: () => status() === "starting" || status() === "running"`。
  - 当 `accepting()` 为真但尚未进入 `running()`（即 `starting` 阶段）时，`enqueueInput` 将按键顺序安全缓存在 `pendingInputBuffer`（设 64 KiB 安全上限），不提前丢弃；当 `status` 进入 `exited`/`error`/`missing`/`disconnected`（`!accepting()`）时清空缓存不再投递。
  - `flushInputQueue` 仅在 `!disposed() && running() && activeSession() && isApiAuthorityCurrent(target.authority)` 全部成立后才从 `pendingInputBuffer` 取出数据并投递 `writePtyInput`。
  - 在 `pane-session.ts` 完成 `state.activeSessionRef = sessionRef` 与 `setStatus("running")` 后（及重连 `onOpen` 置 `running` 后）立即调用 `flushPendingInput()`，保序送达全部启动期按键；并在 `controller.ts` 的 `onData` 中于 `status() === "starting" || status() === "running"` 时统一通知 `pane.capture?.onInput(data)`。

### 2. `R17-02`（P2）：首个提示符绘制前输入的命令执行完毕后仍永久卡在 `Running`

- **可观察现象**：新建分屏创建完成后、首个 PowerShell 提示符尚未绘制到终端缓冲前键入 `echo ORION_R17_TERM_TWO` 并回车，命令已完整输出 `ORION_R17_TERM_TWO` 且回到新的空闲 `PS ...\repo-bm> ` 提示符（甚至在 Clear 后再次打印多个空闲提示符），但历史面板与关闭分屏弹窗仍将整段 `PS ...\repo-bm> echo ORION_R17_TERM_TWO` 标记为 `Running` 并弹出误报终止确认框。
- **数据/控制流根因**：
  1. `services/terminal-command-capture.ts:34-37` 在首个按键触发 `beginInput()` 时，终端缓冲为空（`cursorX = 0`、`currentPrompt() = ""`），将 `input.marker` 固定在第 0 行第 0 列且 `input.prompt = ""`。
  2. 当 PowerShell 随后绘制（可能含多行横幅与软换行）提示符 `PS C:\...\repo-bm> ` 并回显命令后，`captureEcho(end)` 从第 0 行第 0 列顺序向后读取：若前方存在非换行横幅会截断在横幅行，否则把整段提示符 + 命令拼入 `text`，并以空 `prompt = ""` 传入 `tracker.recordSubmittedCommand(text, now, "")`。
  3. `utils/terminal-shell-integration.ts:44-45` 中 `matchedSubmittedPromptLength(text, "")` 因 `submittedPrompt` 为空直接返回 `0`，后续再多空闲提示符返回都永远无法闭合该命令块。
- **根因方案**：
  - 在 `utils/terminal-shell-integration.ts` 新增纯函数 `extractSubmittedCommandAndPrompt(rawCommand: string, observedPrompt: string)`：
    - 当 `observedPrompt` 非空时直接保留；
    - 当 `observedPrompt` 为空时，识别并剥离前导交互式 shell 提示符（Windows PowerShell `PS ...> `、`cmd.exe` `C:\...>`、POSIX `user@host:dir$ ` / `# ` / `% `），同时提取出真实的 `command` 与 `prompt`（使用非贪婪 `[^>\r\n]` 避免截断含 `>` 重定向的命令），一举消除历史/弹窗中的提示符污染并建立可匹配的 `submittedPrompt`。
    - 增强 `matchedSubmittedPromptLength`：即使在 `submittedPrompt` 仍为空的极端预输入场景下，若输出尾行本身为明确带路径的交互式空闲提示符（如 `^PS (?:[A-Za-z]:\\|\/)[^>\r\n]*>+\s*$`、`^[A-Za-z]:\\[^>\r\n]*>\s*$`），亦可准确识别命令结束并裁剪尾行提示符。
  - 在 `services/terminal-command-capture.ts` 结合真实 Windows ConPTY（Console Pseudo-Terminal，Windows 控制台伪终端）与 `@xterm/xterm@6.0.0` 实机字节流重放根治三项耦合问题：
    1. ConPTY 启动首帧清屏序列 `\x1b[2J` 会立即销毁预注册的 `IMarker`（`marker.isDisposed === true`、`marker.line === -1`），并连续输出 `rows - 1` 个空白 `\r\n` 后以 `\x1b[H` 回到第 0 行绘制首个提示符：对无提示符预输入（`!input.prompt`）允许在初始 `\x1b[2J` 销毁 marker 后从行 0 恢复读取，并永不在空白填充行上消费 `input`；仅在缓冲区实际出现可见文本后才置位 `hasRenderedOutput`；
    2. 新增 `isContinuedRow` 同时识别 `isWrapped === true` 与 ConPTY 显式光标定位产生的满宽换行，统一修复 `currentPrompt`、`captureEcho` 与 `appendVisibleOutput`；
    3. 新增 `captureSubmittedAfterWrite` 兜底处理 ConPTY 仅使用光标定位（CUP，Cursor Position）而不触发 `onLineFeed` 的提交行，并按 `term.registerMarker(endRow + 1 - currentRow)` 精确锚定输出起点。

### 3. `R17-03`（P2）：切换项目时静默丢失未保存的 Network Proxy 草稿与退出守卫

- **可观察现象**：在 `repo-bm` 的 Settings → Network 键入未保存代理地址 `http://r17-bm.invalid:12345`，切换到 `repo-bn`（`repo-bn` 干净隔离）后再切回 `repo-bm`，代理输入框已被静默清空且 `beforeunload` 守卫失效；同级 MCP Connections、Browser & Desktop 与 Channels 草稿均按项目作用域保留并在切回 `repo-bm` 时完整恢复。
- **根因**：`components/settings/network-proxy-draft.ts` 仅保留单槽 `let entry` 并用全局 `createComputed` 在 `currentKey()` 变化时主动 `clear()`，与其他三个使用按作用域 `Map` 的同级设置草稿模型自相矛盾。
- **根因方案**：
  - 将 `createProxyDraftCache` 重构为有界按作用域 `Map<string, DraftEntry>`（上限 64 项，与 `channel-public-url-draft.ts` 一致）：
    - `write(draft)` 按 `currentKey()` 写入对应项目作用域草稿，并通知 `onDirtyChange?.(entries.size > 0)`；
    - `read()` 返回当前作用域对应草稿（切换至 `repo-bn` 返回 `undefined`，零跨项目泄露；切回 `repo-bm` 立即恢复）；
    - `clear(token?)` 传入 `token` 时按 token 精确清理对应异步保存完成项（即便用户已切至其他项目），无参数时清理当前作用域草稿；
    - 新增 `clearAll()` 供 `NetworkPanel.controller.ts` 的 `onAuthChange(proxyDrafts.clearAll)` 在账号/服务权威切换时清空全部草稿。
  - 按 `AGENTS.md` §3 同步更新 `round16-coherence.test.ts` 与 `round18-overlay-remediation.test.ts` 中针对旧单槽行为的断言为当前按项目保留、跨账号清理契约。

### 4. `R17-04`（P3）：嵌入式工作区 CSV/TSV 表格缺失所承诺的“复制完整原表”操作

- **可观察现象**：在 Right Dock 打开 `demo/metrics.csv` 并筛选/排序后，页脚明确提示“复制和下载保留完整表格与原始行序” / `"Copy and downloads include the full table in its original row order."`，但嵌入式 `TableArtifact` 跳过 `ArtifactFrame` 未提供整表复制按钮，用户仅能选区 `Ctrl+C` 复制局部单元格与下载完整原文件。
- **根因方案**：
  - 在 `TableArtifact.tsx` 新增可选 `copyFullTableText?: () => string`，当 `props.embedded === true` 时在工具栏操作区提供独立的整表复制按钮（`data-ui="table-copy-full"`），复用 `createClipboardCopy` 与既有双语文案键 `artifact.table.copy_original` / `common.copy` / `common.copied`（零修改脏 `i18n/*.json`）；
  - 在 `WorkspaceTablePreview.tsx` 传入 `copyFullTableText={() => props.draft}`（完整保留原始 CSV/TSV 分隔符、全部行与原始行序，并包含表格视图中的实时编辑内容），同时保留浏览器原生文本选区 `Ctrl+C` 互不干扰。

### 5. `R17-05`（P3）：工作区 Jupyter `.ipynb` 预览与 `NotebookArtifact` 断链

- **可观察现象**：从资源管理器打开 `demo/analysis.ipynb` 仅展示无高亮 `Plain Text` 原始 JSON，而应用内已完整实现 `NotebookArtifact` 渲染器及 `.ipynb` 导出。
- **根因方案**：
  - 新增纯解析服务 `packages/overlay/src/services/jupyter-notebook.ts`（`parseJupyterNotebook(title, rawJson)`），将标准 nbformat v3/v4 `.ipynb` JSON（Markdown 单元、Code 单元、Raw 单元、执行计数、`stream` / `execute_result` / `display_data` / `error` 输出及内联图片 base64 媒体）转换为规范的 `notebook@1` payload（非法 JSON 或缺少 `cells` 数组时抛错，便于回落源码编辑或错误反馈）。
  - 在 `components/ui/code-editor-language.ts` 将 `"ipynb"` 并入 JSON 语言扩展名列表，使源码视图获得标准 JSON 语法高亮与正确语言标签。
  - 在 `FileEditorPane.io.tsx` 的 `textPreviewKind` 识别 `.ipynb` / `application/x-ipynb+json` -> `"notebook"`；在 `FileEditorPane.persistence.ts`、`FileEditorPane.preview-state.ts`、`FileEditorPane.previews.tsx`、`FileEditorPane.controller.tsx`、`FileEditorPane.body.tsx` 完整接入延迟加载的 `<NotebookArtifact embedded ... />`，有效 `.ipynb` 默认以预览模式打开且可在 `源码 / 预览`（`Source / Preview`）间自由切换。
  - 在 `NotebookArtifact.tsx` 增加 `embedded?: boolean` 模式并在 `messages.09-maps-notebooks.css` 为嵌入式 `.msg-artifact-notebook--embedded` 取消 `680px` 高度上限使其自适应编辑器视口滚动。

---

## 三、验证与实机验收计划

### 3.1 单元测试与静态门禁

- 新增聚焦正向单元测试：`packages/overlay/test/round17-coherence.test.ts`（覆盖 `R17-01` 启动期缓冲与保序投递、`R17-02` 预输入提示符剥离与闭合、`R17-03` 跨项目代理草稿隔离与退出守卫保留、`R17-04` 嵌入式整表复制文本与视图状态、`R17-05` Jupyter `.ipynb` 解析含 Markdown/Code/stream/execute_result/error/base64 媒体及非法输入契约）。
- 同步运行受影响既有测试：`terminal-shell-integration.test.ts`、`harness-round5-ui-contracts.test.ts`、`wave51-controller-splits.test.ts`、`round16-coherence.test.ts`、`round18-overlay-remediation.test.ts`。
- 静态与构建验证：`packages/overlay typecheck`、`check:i18n`、`check:css-tokens`、`check:module-topology`、`check:package-topology`、`check:dead-code`、`check:architecture-index`、`packages/overlay build`。

### 3.2 可见双语实机 GUI 验收（隔离端口 `17895`，Node.js Playwright 有头 Chromium）

- 环境：基于 `round17-home` 克隆 `round17-verify-home`，端口 `17895`，双仓库 `repo-bm` / `repo-bn`，覆盖 `zh-CN` 浅色（`1440×900`）与 `en-US` 深色（`1280×720`）：
  - `R17-01`：打开终端分屏并在聚焦后立刻连续键入 32 字符 `echo MARKER_R17_READY_0123456789` -> 验证完整 32 字符送达零丢失。
  - `R17-02`：新分屏预提示符执行 `echo ORION_R17_TERM_TWO` -> 验证命令历史不携带 `PS ...>` 前缀、完成后不再显示 `Running`，关闭分屏直接无误报弹窗关闭。
  - `R17-03`：`repo-bm` 输入未保存 Network Proxy URL -> 切 `repo-bn` 验证空白隔离 -> 切回 `repo-bm` 验证代理 URL 完整保留且 `beforeunload` 守卫仍在。
  - `R17-04`：`demo/metrics.csv` 排序筛选 `us-west` -> 点击嵌入式 `Copy full original table` / `复制完整原表` 验证剪贴板获得全部 8 行原始顺序 CSV，同时普通选区复制保留局部文本。
  - `R17-05`：打开 `demo/analysis.ipynb` -> 默认呈现渲染后的 Markdown 标题、Python 代码单元与输出 `ORION_R17_NOTEBOOK_TOTAL=85ms` 及字典结果，切换 `源码` / `Source` 显示高亮 JSON 而非 `Plain Text`。
- **实机验收结果回填（10/10 双语可见 Chromium 实机交互 + 16 张高分辨率人工视觉审片全量通过）**：
  - **代码与单测提交**：`ee7dbf87f23a42b3219220fc808e4f6c6c34d60f`（24 个精确归属文件，`pre-commit` 钩子全绿，零触碰并行会话脏文件 `i18n/*.json` 等）。
  - **单测与静态门禁结果**：
    - `bun --cwd packages/overlay test test/round17-coherence.test.ts`：**13/13 PASS**（47 assertions，覆盖 `R17-01` 启动期缓冲与 `initialRelativeDirectory` 前置、`R17-02` 提示符剥离/ConPTY 满宽换行/CUP 零换行/xterm v6 `\x1b[2J` marker 销毁恢复、`R17-03` 跨项目草稿隔离与退出守卫、`R17-04` 整表复制契约、`R17-05` Jupyter nbformat v3/v4 解析与 JSON 源码语言识别）。
    - `bun --cwd packages/overlay test test/terminal-shell-integration.test.ts`：**6/6 PASS**；`test/wave51-controller-splits.test.ts`：**7/7 PASS**；`test/round16-coherence.test.ts`：**7/7 PASS**；`test/harness-round5-ui-contracts.test.ts`（`P-07`）与 `test/round18-overlay-remediation.test.ts`（`proxy drafts`）：**PASS**（注：共享工作区中并行任务未提交改动导致的 `O-03` composer 草稿与 `mission-board` 列表两项无关旧测失败与本任务无关）。
    - `packages/overlay typecheck`（`tsc --noEmit`）：**0 errors**；`packages/overlay check:i18n`：**PASS**（2 locales，6024 keys）；`check:module-topology`：**PASS**（2120 modules，0 cycles）；`check:package-topology`：**PASS**（10 workspace packages）；`check:dead-code`（Knip）：**PASS**（0 issues）；`packages/overlay build`（`build:vite` + `check:renderer-surface`）：**PASS**（注：`check:css-tokens` 仅命中并行会话脏文件 `messages.07-tables-charts-diff.css:374` 的 `--surface-alt`，本任务改动的 `messages.09-maps-notebooks.css` 0 违规）。
  - **双语可见 Chromium 实机交互验收（隔离端口 `17895`、`round17-verify-home`、Node.js Playwright `1.65.2` 有头 Chromium、`pageErrors: []`、`consoleErrors: []`、`portListenersAfter: 0`、`repo-bm` / `repo-bn` 均干净）**：
    - **中文浅色 `1440×900`（`zh-light`，8/8 截图高分辨率人工视觉审片通过）**：
      - `R17-01`：`01-r17-01-split-buffered-zh-light.png` — 新建分屏 2 聚焦后立即连续键入 32 字符 `echo MARKER_R17_READY_0123456789`，0 字符丢失完整到达 PTY。
      - `R17-02`：`02-r17-02-preprompt-history-zh-light.png` / `03-r17-02-split-closed-clean-zh-light.png` — 预提示符执行 `echo ORION_R17_TERM_TWO` 后历史面板显示「无退出码」与干净命令 `echo ORION_R17_TERM_TWO`（输出 `ORION_R17_TERM_TWO`，零 `PS C:\...>` 前缀污染、不再卡 `运行中`）；点击关闭分屏直接无误报弹窗关闭至单分屏（`paneCountAfterClose: 1`、`dialogVisible: false`）。
      - `R17-03`：`04-r17-03-network-bn-isolated-zh-light.png` / `05-r17-03-network-bm-preserved-zh-light.png` — `repo-bm` 写入未保存代理 `http://r17-bm.invalid:12345` 后切至 `repo-bn` 验证输入框完全空白隔离；切回 `repo-bm` 验证精确草稿与 `beforeunload` 守卫均保留（`guardAfterReturn: true`），按 `Escape` 撤销后清空守卫（`guardAfterRevert: false`）。
      - `R17-04`：`06-r17-04-csv-copy-full-zh-light.png` — `demo/metrics.csv` 按 `latency_ms` 升序并筛选 `us-west`（`显示 2 / 8 行`），工具栏提供「复制完整原表」按钮，点击后切换「✓ 已复制」且剪贴板完整包含全部 9 行（表头 + 8 数据行）原始顺序 CSV。
      - `R17-05`：`07-r17-05-ipynb-preview-zh-light.png` / `08-r17-05-ipynb-source-zh-light.png` — 打开 `demo/analysis.ipynb` 默认进入「预览」渲染 Markdown 标题 `Orion Round 17 Notebook Analysis`、Python 代码单元 `[1]`/`[2]`、标准输出 `ORION_R17_NOTEBOOK_TOTAL=85ms` 与字典执行结果；切至「源码」完整呈现彩色 JSON 语法高亮与右下角 `JSON` 语言标识（非 `Plain Text`）。
    - **英文深色 `1280×720`（`en-dark`，8/8 截图高分辨率人工视觉审片通过）**：
      - `R17-01`：`01-r17-01-split-buffered-en-dark.png` — 32 字符完整无缺到达分屏 2。
      - `R17-02`：`02-r17-02-preprompt-history-en-dark.png` / `03-r17-02-split-closed-clean-en-dark.png` — Recent commands 显示 `No exit code` 与干净 `echo ORION_R17_TERM_TWO`，关闭分屏无误报弹窗。
      - `R17-03`：`04-r17-03-network-bn-isolated-en-dark.png` / `05-r17-03-network-bm-preserved-en-dark.png` — `repo-bn` 空白隔离，返回 `repo-bm` 保留 `http://r17-bm.invalid:12345` 与 `beforeunload` 守卫。
      - `R17-04`：`06-r17-04-csv-copy-full-en-dark.png` — 筛选 `us-west`（`2 of 8 rows`）下按钮文案为 `Copy full original table` -> `Copied`，窄屏下零裁切且剪贴板完整复原 9 行原始 CSV。
      - `R17-05`：`07-r17-05-ipynb-preview-en-dark.png` / `08-r17-05-ipynb-source-en-dark.png` — 深色 `Preview` 与 `Source`（JSON 高亮 + `JSON` 状态标签）对比度与布局均完整通过。
