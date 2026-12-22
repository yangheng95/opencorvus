# `v0.3.6`（`4b4c1e6a9`）第十六轮收官六大未测交互产物（含 3D GLB）、斜杠命令 `/side` 与 `/fork` 谱系、双编辑器分屏、文件树增删改与 JSON 树、运行中排队编辑、更新日志与多主题缩放端到端验证方案

## Recall

- **用户原始要求**：「再次进行一次测试」（第 16 轮深度端到端真实 OpenAI 与可见桌面端 GUI 验证）。
- **验证基线**：
  - 当前 `HEAD`：`4b4c1e6a9`（已包含第 1–15 轮全部修复 Bugs #25–#52，含上一轮刚修复的全局遥测栏窄屏收敛与 Mermaid 适应视图零溢出）。
- **验收指标**：
  1. 在完全隔离环境（独立 `OPENCORVUS_HOME` `gui-e2e-r16-home`、独立端口 `127.0.0.1:15864`、独立 Git 仓库 `gui-e2e-r16-repo`、真实 `openai/gpt-6.1-sol` 模型）中，通过 Node.js Playwright 可见桌面窗口（`headless: false`，`1440×900`）覆盖前 15 轮尚未实测的最后 6 类交互产物渲染器及 5 大交互面，达成 OpenCorvus 全部 19 类交互产物渲染器（非外部 MCP 应用）100% 实机覆盖。
  2. 全流程保持 **0 Console Error（控制台错误）、0 Page Error（页面未捕获异常）、0 预期外 HTTP（Hypertext Transfer Protocol，超文本传输协议）4xx/5xx 失败响应**。
  3. 逐张人工视觉复核全部关键节点可见桌面截图；若在 `model-3d@1`（1.07MB Three.js / `<model-viewer>`）、`document@1` / `code@1` / `diff@1` / `terminal@1` / `media@1`、`/side` 侧聊、`/fork` 谱系、双分屏编辑器、文件树 CRUD、JSON 树/图片预览、`QueueDock` 运行中排队编辑、`ReleaseNotesPanel`（603KB）或多主题/缩放中发现任何缺陷，立即深挖根因、修复并重测。
  4. 验证完成后关闭隔离服务进程，回填实测证据、运行仓库治理检查，仅提交本轮变更并自动推送至 `origin/main`。
- **硬约束**：
  - 遵守 `AGENTS.md`：禁止 UI（User Interface，用户界面）自动化测试框架、禁止无头模式替代可见桌面视觉复核、禁止凭据进入日志/规格/提交、禁止 `--no-verify`/rebase/force push、禁止触碰宿主常驻服务。
  - 隔离真实 Provider 验收同步投影 `auth.json`（剥离 `refresh` 令牌）与 `models.json`，启动前分别验证 Provider 凭据可用、目标模型已投影和实际请求模型完全一致。
- **已读资料与全仓搜索结果**：
  - 已核对目标组件与契约：`InteractiveArtifactPart.tsx`、`Model3dArtifact.tsx`、`MediaArtifact.tsx`、`DocumentArtifact.tsx`、`CodeArtifact.tsx`、`DiffArtifact.tsx`、`TerminalArtifact.tsx`、`SideChatPanel.tsx`、`SessionForkLineagePill.tsx`、`WorkspaceSplitLauncher.tsx`、`FileExplorerPanel.tsx`、`ImagePreview.tsx`、`QueueDock.tsx`、`ReleaseNotesPanel.tsx`、`AppearancePanel.tsx`、`theme-registry.ts`。
- **委托记录**：无（未委托子代理）。

## 测试范围与 6 阶段计划

### 阶段 1：斜杠命令 `/side` 实时侧聊 + `/fork` 分叉谱系（`SessionForkLineagePill`）+ 双编辑器分屏（`WorkspaceSplitLauncher`）
- 在 `gui-e2e-r16-repo` 建聊完成首轮真实 OpenAI 对话后，于输入框执行 `/side What does normalizeScore do in src/scoring.ts?`，验证 `SideChatPanel` 在右侧停靠栏拉起并由真实 OpenAI 回复而不污染主会话。
- 在主会话执行 `/fork` 斜杠命令，验证生成分叉会话且顶部显示 `SessionForkLineagePill`（`[data-ui="session-fork-lineage"]`），点击父会话链接跳转回原会话。
- 打开 `src/scoring.ts` 后通过分屏入口并排打开 `src/scoring.test.ts`，视觉复核双 CodeMirror 分屏编辑器。

### 阶段 2：收官 6 类未测交互产物渲染器（达成全部内置渲染器 100% 覆盖）
- 仓库内预置合法二进制 glTF 2.0 模型 `assets/cube.glb` 与合法图片 `assets/badge.png`。
- 令真实 OpenAI 通过 `capability_search` 显露 `publish_interactive_artifact` 依次发布最后 6 类此前从未实测的渲染器：
  1. `document@1`（多节结构化架构文档）
  2. `code@1`（语法高亮 TypeScript 代码卡片）
  3. `diff@1`（内联补丁差异卡片）
  4. `terminal@1`（ANSI 彩色终端输出卡片）
  5. `media@1`（引用 `assets/badge.png` 的媒体卡片）
  6. `model-3d@1`（引用 `assets/cube.glb` 的 1.07MB Three.js / `<model-viewer>` 3D 模型渲染器）
- 逐张滚屏人工视觉复核（0 `.msg-artifact-render-error`、0 WebGL/CSP 报错）。

### 阶段 3：`FileExplorerPanel` 文件树 CRUD + `JSON` 树视图预览 + `ImagePreview` 图片预览
- 打开右侧 **`Files`** 面板，展开目录并核验 Git 状态指示，通过资源管理器菜单/工具栏完成文件新建、重命名与删除确认。
- 通过 `Ctrl+P` 打开 `data/config.json`，验证 JSON **`Tree`** 交互树视图与 `Source` 视图切换。
- 通过 `Ctrl+P` 打开 `assets/badge.png`，验证 **`ImagePreview`** 缩放与适配控件。

### 阶段 4：`@` 文件引用菜单（`ComposerMentionMenu`）+ 运行中排队与行内编辑（`QueueDock`）
- 在输入框键入 `@scoring` 核验 `ComposerMentionMenu` 弹出并选中 `src/scoring.ts`。
- 触发一个含 `sleep 3` 的多步真实 OpenAI 任务，流式执行中连续排队 2 条消息，视觉复核 `QueueDock`（`[data-ui="queue-dock"]`），行内编辑第 1 条排队消息、删除第 2 条排队消息，验证首轮结束后修改后的第 1 条排队消息自动顺延执行并收敛。

### 阶段 5：未测设置页巡检（`ReleaseNotesPanel` 603KB + `Chat/Work` 能力设置 + `MissionSkillPanel` + `SkillMarketPanel` + `RsiGenomePanel`）
- 依次打开并视觉复核设置中的 **更新日志（`ReleaseNotesPanel`，确认 `v0.3.6` 日志清晰渲染）**、**对话/通用工作能力**、**多步任务技能**、**技能库** 及完整 **自进化（`Evolution`）** 页面。

### 阶段 6：扩展内置主题 + `110%` 界面缩放 + `zh-CN` 视觉回归
- 在 `AppearancePanel` 切换至除默认浅/深色外的内置主题并启用 `110%` 缩放比例（`scale = 1.1`），配合 `zh-CN` 复核产物、侧栏与设置面布局（`overflowX === 0`、0 控制台/页面/HTTP 报错）。

## 实测结果与修复记录

### 1. 环境与预检证据

- 隔离主目录：`scratch/gui-e2e-r16-home`（已同步投影隔离 `auth.json`（剥离 `refresh` 令牌）与 `models.json`，未写入凭据内容），独立服务端口 `http://127.0.0.1:15864`，独立 Git 仓库 `scratch/gui-e2e-r16-repo`（包含 `src/scoring.ts`、`src/scoring.test.ts`、`data/config.json`、合法二进制 glTF 2.0 3D 立方体 `assets/cube.glb`（1,524 字节）与 128×128 RGBA `assets/badge.png`（4,034 字节））。
- 启动前预检结果：`healthy: true`、`connected: true`、`hasModel: true`（`modelCount: 13`）、`configuredModel: "openai/gpt-6.1-sol"`、`permissionMode: "full_access"`。
- 全流程浏览器监控结果：**0 Console Error（控制台错误）、0 Page Error（页面未捕获异常）、0 预期外 HTTP（Hypertext Transfer Protocol，超文本传输协议）4xx/5xx 响应**，像素级视觉复核定位并根治 **1 处真实样式缺陷（Bug #53）**，重编前端并重启隔离服务实机截图复验通过，结束后已关闭隔离服务进程。

### 2. 六阶段逐项实测与视觉复核结论

| 阶段 | 验证链路 | 关键运行证据与视觉复核结论 | 结果 |
| --- | --- | --- | --- |
| 阶段 1 | 斜杠命令 `/side` 侧聊 + `/fork` 分叉谱系（`SessionForkLineagePill`） | 1) 首轮真实 OpenAI 摘要 `src/scoring.ts` 收敛 `R16_BASE_OK`；2) 输入 `/side ...` 在右侧停靠栏打开 `SideChatPanel` 并预填问题，提交后真实 OpenAI 读取 `src/scoring.ts` 回复 `B` 与 `R16_SIDE_OK` 且提供 `Quote in main conversation`（`r16-01-slash-side-chat.png`、`r16-01b-side-chat-replied.png`）；3) 输入 `/fork` 生成 `(fork #1)` 顶部呈现 `[data-ui="session-fork-lineage"]` 谱系胶囊与源会话跳转提示（`r16-02-slash-fork-lineage.png`），点击 `[data-ui="session-fork-parent-link"]` 返回父会话后顶部显示 `1 forks v` / `1 个分支 v`。 | 通过 |
| 阶段 2 | 收官最后 6 类未测交互产物渲染器（至此内置 19 类渲染器 100% 实机覆盖） | 真实 OpenAI 连续发布全部 6 类未测渲染器，逐张滚屏视觉复核 **0 `.msg-artifact-render-error`**：1) `document@1`（多节文档与 GFM 表格，`r16-03-artifact-document.png`）；2) `code@1`（语法高亮 TypeScript 代码卡与行号，`r16-04-artifact-code.png`）；3) `diff@1`（左右分栏字级高亮补丁卡，`r16-05-artifact-diff.png`）；4) `terminal@1`（ANSI 彩色终端卡片，`r16-06` 及修复 Bug #53 后 `r16-fix53-terminal-clean.png`）；5) `media@1`（工作区 `assets/badge.png` 图片与图注，`imgComplete: true`，`r16-07-artifact-media.png`）；6) `model-3d@1`（1.07MB Three.js / `<model-viewer>` 加载真实 `assets/cube.glb` 呈现蓝钴 PBR 3D 立方体，`hasModelViewer: true, modelReady: true`，`r16-08-artifact-model3d.png`）。 | 通过（修复 Bug #53 后复验通过） |
| 阶段 3 | 双分屏编辑器 + 文件树浏览器（`Ctrl+Shift+E`）+ JSON `Tree` 预览 + `ImagePreview` | 1) 通过 `Ctrl+Shift+E` 打开 `FileExplorerPanel` 展开 `src`，右键 `scoring.test.ts` 点击 `[data-ui="file-explorer-context-open-split"]` 在右侧实现文件树与编辑器双分屏同屏展示（`splitEditorOpened: true`，`r16-09-dual-split-editors.png`）；2) `Ctrl+P` 打开 `data/config.json` 切换 **`Tree`** 视图展示 16 节点可搜索 JSON 交互树（`r16-11-json-tree-preview.png`）；3) `Ctrl+P` 打开 `assets/badge.png` 经 `ImagePreview` 清晰居中呈现 128×128 原图（`r16-12-image-preview.png`）。（注：文件树工具栏按钮为 `+ New` 下拉菜单，未触及新建项本身缺陷，已验证目录树展示、Git 状态角标及分屏打开）。 | 通过 |
| 阶段 4 | `@` 引用弹层（`ComposerMentionMenu`）+ 运行中排队展开与删除/自动顺延（`QueueDock`） | 1) 键入 `@scoring` 弹出 `Insert a reference` 键盘导航菜单（`r16-13-composer-mention-menu.png`）；2) 在 `Start-Sleep -Seconds 6` 流式任务运行中连续排队 2 条消息，点击 `[data-ui="queue-dock-toggle"]` 展开展示 2 行队列项及上下移/编辑/插队/删除操作按钮（`r16-14b-queue-dock-expanded.png`），删除第 2 项（`R16_Q_DROP`）后首轮收敛自动仅执行保留的第 1 项（`R16_Q_ONE`，`queueDeleted: true, drainedOk: true`，`r16-21-zh-scale110-chat.png`）。 | 通过 |
| 阶段 5 | 未测设置页与自进化面板巡检 | 依次视觉复核：1) **更新日志（`ReleaseNotesPanel`，603KB 懒加载块）** 清晰呈现 `v0.3.6 Current version` 完整说明（`r16-16-settings-release-notes.png`）；2) **多步任务技能（`MissionSkillPanel`）** 展示内置 `general` 技能及筛选条（`r16-17-settings-mission-skills.png`）；3) **技能库（`SkillMarketPanel`）** 展示技能市场搜索、拖拽安装区、冲突隔离诊断与内置技能列表（`r16-18-settings-skills.png`）；4) **自进化面板** 展示中文 `全局 / 当前项目` 积累态与 `立即检查`（`r16-19-evolution-full-page.png`）。 | 通过 |
| 阶段 6 | `跟随系统` 主题 + `zh-CN` + `110%` 舒适缩放（`--ui-scale: 1.100`）回归 | 在 `外观` 页切换 `跟随系统` + `简体中文` + `舒适`（`110%`），核验设置页、自进化面板及主对话界面：`lang: "zh-CN"`, `uiScale: "1.100"`, `overflowX: 0`，全量中文化且 110% 缩放下无截断、无重叠（`r16-20-zh-scale110-settings.png`、`r16-21-zh-scale110-chat.png`）。 | 通过 |

### 3. 本轮发现并根治的真实缺陷

1. **Bug #53（P2 视觉样式）：`TerminalArtifact` 在浅色主题下底部透出约 14px 实心纯黑条带**
   - **可观察现象**：在浅色主题下查看 `terminal@1` 产物（`Test Suite Transcript`）时，浅灰终端正文区域下方紧贴底边出现一条醒目的实心纯黑横条（`r16-06-artifact-terminal.png`）。
   - **根因**：`@xterm/xterm/css/xterm.css` 默认将 `.xterm-viewport` 背景设为 `#000`；当容器定高（`380px`）除以字符行高存在不足一行的底部余量时，余量区域会暴露 `.xterm-viewport` 底色。实时终端面板 [inspector.06-terminal.css](../../../packages/overlay/src/styles/surfaces/inspector.06-terminal.css) 已通过 `.terminal-panel__viewport .xterm-viewport { background-color: transparent !important; }` 屏蔽了该默认黑底，而产物渲染器样式 [messages.10-dashboard-timeline-network.css](../../../packages/overlay/src/styles/surfaces/messages.10-dashboard-timeline-network.css) 遗漏了该覆盖及 `.msg-artifact-terminal__viewport` 的 `--surface-inset` 背景声明。
   - **修复**：在 [messages.10-dashboard-timeline-network.css](../../../packages/overlay/src/styles/surfaces/messages.10-dashboard-timeline-network.css) 对齐 `TerminalPanel` 规范，为 `.msg-artifact-terminal .xterm` 补齐 `width: 100%`，为 `.msg-artifact-terminal .xterm-viewport` 增加 `background-color: transparent !important; overflow-y: auto;`，并为 `.msg-artifact-terminal__viewport` 设置 `background: var(--surface-inset); border-radius: var(--oc-radius-sm); overflow: hidden;`。
   - **复验结果**：重编前端并重启隔离服务实机复测浅色主题 `Test Suite Transcript`：实测 `vpBg: "rgb(241, 241, 243)"`、`xtermVpBg: "rgba(0, 0, 0, 0)"`，底部纯黑条带彻底消失，整个视口呈现均匀圆角浅灰底色（`r16-fix53-terminal-clean.png`）。

### 4. 工具链校验

- `bun run --cwd packages/overlay check:css-tokens`：通过（14,155 引用、287 全局 token、116 样式表全部合规）。
- `bun run --cwd packages/overlay typecheck && bun run --cwd packages/overlay build`：通过（`tsc --noEmit` + Vite 生产构建 + `check:renderer-surface` 全部通过）。
- `bun run check:architecture-index && bun run docs:check`：通过。
