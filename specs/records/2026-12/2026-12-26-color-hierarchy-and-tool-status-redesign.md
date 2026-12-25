# 方向 A 配色层级重构与消息流工具状态降噪方案（黑白建筑基调 + 信号蓝活跃态）

- **日期**：2026-12-26
- **状态**：已验收
- **范围**：`packages/overlay`（全局主题令牌、对比度校验、工具失败摘要呈现、消息流工具过程样式、全局状态指示器、HUD 遥测栏与输入框激活态）

---

## Recall

### 1. 用户原始要求与选择
- 问题质疑与审计诉求：「消息面板中的工具错误 not complete是什么？正常吗？为什么要用红色，参数生成为什么要用黄色？该用颜色你不用（比如hud等空间），不该强调色你去强调。现在深入审计一下配色方案，反思问题」
- 方案决策：用户明确选择 **方向 A** —— 保持黑白极简建筑质感（主按钮与核心画布维持高质感黑白），启用克制的信号蓝（`--info`）作为全站统一的「活跃 / 运行 / HUD 进度 / 已开启覆盖态」信号色，同时将消息流工具过程彻底降噪并治本修复 `"Tool operation did not complete"` 兜底文案。

### 2. 验收标准
1. **工具失败摘要治本（消灭千篇一律的 `not complete`）**：
   - [tool.failure.ts](file:///d:/myhexin-local/opencorvus/packages/overlay/src/utils/tool.failure.ts) 识别权限拒绝（`RejectedError`）、参数无效（`tool-input-invalid`）、流中断（`llm-activity`），并对通用工具失败提取去 ANSI（American National Standards Institute，美国国家标准学会控制序列）、去堆栈噪声的真实单行错误摘要，不再把真实错误吞没成 `"Tool operation did not complete"`；
   - 仅当底层错误消息确实为空或无可读语义时回退到准确文案 `tool.failure_summary`（`"Tool call failed"` / `"工具调用失败"`）；
   - 新增聚焦正向单元测试 `packages/overlay/test/tool-failure-presentation.test.ts` 验证所有分类映射与摘要抽取契约。
2. **参数生成与空闲/加载态彻底去黄**：
   - 工具参数流式接收（`status="pending"`）在消息流汇总行与二级展开行中移除 `--warn` 琥珀黄字/黄框/黄底胶囊，改为冷静的中性准备态；
   - 全局 `StatusIndicator`（[icon.css](file:///d:/myhexin-local/opencorvus/packages/overlay/src/styles/primitives/icon.css)）将 `running`/`active` 改为 `--info` 信号蓝，`pending`/`idle`/`cancelled` 回到中性灰（`--text-soft` / `--text-muted`），彻底消除“空闲态亮黄、运行态无色”的倒挂；
   - `.card__spinner`（[card.02-header-status.css](file:///d:/myhexin-local/opencorvus/packages/overlay/src/styles/surfaces/card.02-header-status.css)）由 `--warn` 黄色旋转圈改为 `--info` 信号蓝旋转圈；
   - 同步修正右侧 Agent 轨道（`conversation.02-agent-rail.css`）、子代理协作面板（`inspector.04-collaboration.css`）、待办进度卡片（`messages.02-todo-image-preview.css`）与侧栏自进化运行态（`sidebar.css`）中的 `running`/`pending`/`idle` 色相映射。
3. **消息流工具过程视觉降噪**：
   - 工具执行中（`running`）使用克制信号蓝（`--info` / `--info-dim`），与 `pending` 准备态形成清晰递进；
   - 工具执行流里的单个错误行取消整行高亮正红字与刺眼红框红底胶囊，收敛为柔和低饱和的暗红提示（与阻断整轮输出的致命 `AssistantMessageFailure` 拉开层级）；
   - 命令非零退出码降为柔和暖棕文字，不再全饱和亮黄报警。
4. **HUD（Heads-Up Display，抬头状态栏）与激活态控件「一瞥可读」**：
   - 浅色主题校准 `--info: #1d57d6`（在 `--surface-inset` 上对比度 > 5.6:1，纳入 [css-token-policy.ts](file:///d:/myhexin-local/opencorvus/packages/overlay/script/css-token-policy.ts) 自动化 WCAG 对比度守卫）；深色主题保持 `--info: #60a5fa`（对比度 6.78:1）；
   - HUD 上下文环形图（`.oc-ctx-ring__fill`）在 `0%–74%` 正常区间以 `--info` 信号蓝清晰呈现占用进度（不再灰环套灰轨），`75%–89%` 过渡 `--warn`、`>=90%` 过渡 `--bad`；
   - HUD 活动胶囊运行中计数/图标、实时吞吐率（`~tok/s`）、持续目标活跃态统一启用 `--info` 信号蓝；KV（Key-Value，键值）缓存命中率达到健康区间（`>=70%`）在常驻胶囊上呈现柔和 `--good` 绿提示；
   - 输入框非默认激活态（如推理强度设为高/中/低、`+` 菜单已选引用计数与并行度徽标）以克制信号蓝点亮，一眼区分默认静默与生效覆盖项。
5. **质量门禁与真实可见浏览器视觉复核**：
   - 通过 `typecheck`、`check:i18n`、`check:css-tokens`（含新增 `--info` 对比度对）、`build`、相关非 UI 单元测试、`check:module-topology`、`check:architecture-index`；
   - 在隔离 OpenCorvus 服务上启动真实可见 Chromium 窗口（`headless: false`，Node.js Playwright），实测触发工具参数接收态、工具执行中、真实工具报错行（含具体错误摘要而非 `not complete`）、成功对话回复、HUD 上下文蓝环/KV 缓存/推理强度激活态/持续目标态，覆盖 `zh-CN` 浅色与 `en-US` 深色并逐张人工审阅截图。

### 3. 硬约束（`AGENTS.md`）
- 仅单源修改现有样式与工具摘要逻辑，不留旧路径或影子令牌；不新增或运行任何 UI 自动化测试。
- 严格遵守 `check:css-tokens` 与 `check:i18n`；共享工作区存在并行任务对 `FloatingStatusHud.tsx`（第 330 行 `formatNumber`）的未提交改动，必须原样保留且不混入本任务提交。

### 4. 已读资料与全仓审计证据
- 全仓 119 个 CSS 文件令牌审计结果：`--accent`/`--accent-fg`/`--accent-dim` 357 次（全为黑白无色相）、`--bad` 系 159 次、`--warn` 系 91 次、`--good` 系 102 次，而 `--info` 系仅 16 次。
- `tool.failure.ts`、`tool.details.ts`、`InlineToolPart.tsx`、`CardParts.tsx`、`FloatingStatusHud.tsx`、`floating-status-telemetry.ts`、`css-token-policy.ts` 及全部受影响 CSS 均已精读确认。

---

## 改动清单

1. **主题令牌与对比度守护**
   - `packages/overlay/src/styles/cascade/light.css`：`--info: #1d57d6`、`--info-dim: rgb(29 87 214 / 0.1)`。
   - `packages/overlay/src/styles/cascade/dark.css`：`--info-dim: rgb(96 165 250 / 0.13)`。
   - `packages/overlay/script/css-token-policy.ts`：新增 `["--info", "--surface-inset"]` 对比度断言。
2. **工具失败摘要治本与双语词条**
   - `packages/overlay/src/utils/tool.failure.ts`：新增可读错误摘要提取函数与 `RejectedError` / `tool-input-invalid` / `llm-activity` 分类映射。
   - `packages/overlay/src/i18n/en-US.json` & `zh-CN.json`：优化 `tool.failure_summary`，新增 `tool.invalid_arguments`、`tool.permission_denied`、`tool.stream_interrupted`。
   - `packages/overlay/test/tool-failure-presentation.test.ts`：正向契约单元测试。
3. **消息流工具过程与全局状态去黄降噪**
   - `packages/overlay/src/styles/surfaces/messages.11-work-details.css`
   - `packages/overlay/src/styles/primitives/icon.css`
   - `packages/overlay/src/styles/surfaces/card.02-header-status.css`
   - `packages/overlay/src/styles/surfaces/conversation.02-agent-rail.css`
   - `packages/overlay/src/styles/surfaces/inspector.04-collaboration.css`
   - `packages/overlay/src/styles/surfaces/messages.02-todo-image-preview.css`
   - `packages/overlay/src/styles/surfaces/sidebar.css`
4. **HUD 仪表盘与输入框激活态点亮**
   - `packages/overlay/src/components/FloatingStatusHud.tsx`：为 KV 缓存命中率胶囊补充 `data-cache-health`（`>=70%` 标为 `good`）。
   - `packages/overlay/src/styles/surfaces/floating-status-hud.01-dock.css`
   - `packages/overlay/src/styles/surfaces/floating-status-hud.02-context-goal.css`
   - `packages/overlay/src/styles/surfaces/composer.02-mentions-toolbar.css`
   - `packages/overlay/src/styles/surfaces/composer.03-references.css`

---

## 验证计划与结果

### 静态检查与非 UI 契约单元测试（全部通过）
- [x] `bun run --cwd packages/overlay typecheck`：退出码 0
- [x] `bun run --cwd packages/overlay check:i18n`：`check:i18n ok (2 locales, 5648 top-level keys)`
- [x] `bun run --cwd packages/overlay check:css-tokens`：14302 处令牌引用全部合法，新增 `--info` 在 `--surface-inset` 对比度守护通过（深色 `6.53:1`、浅色 `5.50:1`，均远超 `4.69:1` 门限）
- [x] `bun test packages/overlay/test/tool-failure-presentation.test.ts packages/overlay/test/tool-path.test.ts packages/overlay/test/wave55-overlay-coherence.test.ts packages/overlay/test/floating-status-telemetry.test.ts`：62/62 通过（182 断言，0 失败）
- [x] `bun run --cwd packages/overlay build`：`build:vite` + `check:renderer-surface` 通过
- [x] `bun run check:module-topology`：0 循环依赖（1950 模块，11128 静态边）
- [x] `bun run check:architecture-index`：21 份文档、87 条本地链接校验通过

### 真实可见桌面浏览器 GUI 视觉与交互验收（`headless: false`，Node.js Playwright）
在隔离 OpenCorvus 服务与可控流式模拟模型服务上运行双轮真实对话（流式慢速吐出 `edit` 参数触发 `pending` → 真实内容不匹配报错 → 自动恢复执行 2.6s `bash` 触发 `running` → 输出高缓存命中率最终答复），实测并逐张人工审阅全部 7 张截图：
1. **实时参数接收态（`zh-CN` 浅色）**：`1 个正在接收参数 · 10 个字符` 实测计算色值 `rgb(82, 82, 91)`（`--text-soft`），彻底消除刺眼警告黄；左侧铅笔图标与底部 HUD `1 运行中`、上下文环 `6%`、输入框推理强度 `高` 呈现克制信号蓝。
2. **实时工具执行中（`zh-CN` 浅色）**：`1 个执行中` 实测计算色值 `rgb(29, 87, 214)`（`#1d57d6`），与 `1 次失败（修改文件）` 的低饱和暗红形成清晰层级对比。
3. **真实错误摘要与视觉降噪（`zh-CN` 浅色 + `en-US` 深色）**：折叠行与展开卡片直接呈现真实错误原因 `Could not find oldString in the file. Read the file to verify the exact lines and surrounding context. · demo.txt`，不再被压扁为模糊的 `"Tool operation did not complete"`；失败行正文恢复平静 `--text-soft`，仅右侧小徽标与展开左侧 2px 柔红竖条作克制提示。
4. **HUD 仪表盘与激活态（`zh-CN` 浅色 + `en-US` 深色）**：上下文环 `14%`（`rgb(96, 165, 250)` 深色 / `#1d57d6` 浅色）及弹窗百分比标题信号蓝清晰可读；`缓存命中 72%` / `Cache hit 72%` 呈现柔和健康绿；推理强度 `高` / `High` 与 `+` 菜单并行度数字徽标信号蓝一目了然；全程 `console.error = 0`、`pageerror = 0`。
