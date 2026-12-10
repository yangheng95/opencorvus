# 全局悬浮 KV 缓存与运行态状态栏设计方案

> 日期：2026-12-10
> 范围：`packages/overlay` 全局悬浮状态胶囊（Floating Status HUD，Head-Up Display，抬头悬浮状态栏）、KV（Key-Value，键值）前缀缓存命中率实时聚合与交互诊断弹层

---

## Recall

- **用户原始要求**：
  - “kv命中率要和deepseek harness一样全局显示在悬浮状态中，你先调查dsh支持显示那些状态，再设计方案实现。状态栏要美”
- **验收指标**：
  1. 明确调研并对照 DeepSeek Harness（`dsh`，包括 `dsh-tui` 与 `dsh web`）悬浮状态栏 / 底栏展示的全部状态指标。
  2. 在 `packages/overlay` 实现全局常驻、跨页面可见（Home、对话页、Mission Board、Settings / Scheduled / Expert Squads）的悬浮玻璃态状态栏（Floating Status HUD），默认不遮挡输入框、发送按钮、右侧工具栏和消息流。
  3. 实时展示 KV（Key-Value，键值）前缀缓存命中率（`cacheRead / (cacheRead + cacheWrite + input)`）、上下文窗口占用微进度条、当前模型与活跃 Agent（智能体）脉冲计数、累计 Token（词元）与费用，支持一键折叠为极简角标胶囊并持久化偏好。
  4. 点击状态栏展开高质感交互诊断弹层（Popover）：支持 **当前会话 / 今日全局** 双视图切换、4 段式堆叠分布条（缓存读取 / 缓存写入 / 未命中输入 / 输出与推理）、单步与多轮缓存健康度（通过按需读取 `GET /session/:sessionID/context` 获取 `multiTurnSteps`、`stalledCacheSteps`、`compactionCount`、`latestStep` 与 Top 工具输出占用）、Git 分支、权限模式与直达完整用量页入口。
  5. 完整双语本地化（`en-US` 与 `zh-CN`），通过 `check:css-tokens`、`check:i18n`、`typecheck`、`build` 与纯逻辑单元测试（零 UI 自动化测试）。
  6. 在真实可见桌面 Chrome（Node.js Playwright `headless: false`）中连接隔离预览服务与真实多智能体 `gpt-6.2-sol` 会话数据，覆盖 Dark / Light 主题、展开 / 弹层 / 折叠状态与中英双语逐张截图人工复核。
- **硬约束（来自 `AGENTS.md`）**：
  - 单一事实来源：复用 `cardTreeStore.usageAggregate`（SSE 流式 O(depth) 增量聚合）、`GET /global/usage?period=day` 与 `GET /session/:sessionID/context`，不引入背景轮询或双源状态。
  - 全仓 7 套主题（`dark` / `light` / `vscode-dark` / `graphite` / `ivory` / `mist` / `sage`）严格遵守 `design-language.css` 与 `check-css-token-usage.ts` 令牌规范，不得使用退役令牌或硬编码色值/间距/字重/时长/z-index。
  - 不编写、修改或运行任何 UI 自动化测试；非 UI 纯逻辑计算由聚焦正向单测覆盖，UI 交付由真实可见浏览器交互与人工截图视觉验收完成。
  - 只修改并提交本任务文件，绝不触碰并行任务未提交改动或已有运行中的隔离服务。
- **已读资料与全仓搜索结果**：
  - 外部调研：`deepseek-ai/deepseek-harness`（`dsh-tui` / `dsh web`）状态栏与 `Cache hit N%` 点击弹层实现。
  - 仓库核心文件：
    - `packages/overlay/src/components/App.tsx`（主壳层 `.workspace-page-stack`、`.workspace-primary-page`、`<ConfigDialogHost />`、`<ConnectionBanner />`）
    - `packages/overlay/src/utils/format-usage.ts`、`packages/overlay/src/store/card-tree.ts`、`packages/overlay/src/store/card-tree-stats.ts`、`packages/overlay/src/services/tree-writer.ts`（单源 Token / Cache / Context 投影链路）
    - `packages/overlay/src/services/usage.ts`、`packages/overlay/src/services/llm.ts`、`packages/overlay/src/services/permission-mode.ts`、`packages/overlay/src/store/board.ts`、`packages/overlay/src/store/conversation-agents.ts`
    - `packages/opencorvus/src/session/context-diagnostics.ts`、`packages/opencorvus/src/server/routes/session.ts`（既有 `GET /session/:sessionID/context` 诊断契约）
    - `packages/overlay/src/styles/tokens/design-language.css`、`packages/overlay/src/styles/cascade/{dark,light}.css`、`packages/overlay/src/styles/surfaces/{workspace,composer,conversation,conn-banner,usage}.css`、`packages/overlay/script/check-css-token-usage.ts`、`packages/overlay/src/index.html`

---

## 一、DeepSeek Harness (`dsh`) 状态栏调研对照

`dsh`（`dsh-tui` 与 `dsh web`）在底部 / 悬浮状态栏中围绕“高信噪比实时观测”展示以下 6 类状态：

| 维度 | DeepSeek Harness (`dsh`) 现状 | OpenCorvus 全局悬浮状态栏设计 |
|---|---|---|
| **KV 缓存命中率** | `Cache hit N%` 可点击胶囊，本地按互斥分桶计算 `cacheRead / (cacheRead + cacheWrite + uncachedInput)`；点击弹出分解面板与堆叠分布条 | **主视觉核心指标**：状态光点 + `KV 98.1%` 等宽对齐数字（`--good` ≥80% / `--warn` 40–79% / `--bad` <40% / 无数据时显示中性 `KV —`），随 SSE 实时刷新；点击打开玻璃态诊断弹层，呈现 4 段式堆叠分布条 + 精确桶计数与占比 + 后端健康诊断（`Healthy` / `Degraded` / `Cold`、`multiTurnSteps`、`stalledCacheSteps`） |
| **上下文窗口压力** | 紧凑型 Context Bar（已用 / 上限 + 预警色阶） | **微胶囊进度条**：`30px × 4px` 胶囊轨 + 平滑填充 + 百分比（`21%`），70% 起转 `--warn`、88% 起转 `--bad`；弹层中完整展示 `最新提示词 / 模型上下文上限` 与历史压缩次数（`compactionCount`） |
| **模型与运行脉冲** | 当前活跃模型标识、推理强度与运行态提示 | **模型短名 + 活跃智能体计数**：胶囊展示精简模型名（如 `gpt-6.2-sol`），当主会话或子智能体处于 `running` 时附带呼吸脉冲圆点与运行中数量；弹层展示完整 `provider/model` |
| **工作区与权限上下文** | Git 分支与工作目录上下文 | 弹层元数据网格展示当前 Git 分支（`boardStore.vcs?.branch`）与当前权限模式（`Ask` / `Full access`） |
| **累计 Token 与费用** | 会话（含子智能体）累计 Token 与美元估算费用 | 通过 O(depth) 单源 `cardTreeStore.usageAggregate` 实时汇总主会话及全部子智能体 Token 与美元费用（`$0` 自动省略） |
| **全局可见性与范围切换** | 聚焦当前会话，并在 Web 端提供全局统计页 | **真全局悬浮**：挂载于 `.workspace-page-stack` 内，跨对话、首页、Mission Board 与 Settings 持续可见；自动在有会话数据时聚焦“当前会话”，无会话或空会话时优雅回落至“今日全局”（`GET /global/usage?period=day`），并支持在弹层内一键切换双视图 |

---

## 二、单一事实来源与数据流架构

为彻底避免双源统计、后台轮询噪音与大树全量扫描，本方案完全接入 OpenCorvus 现有单源链路：

1. **扩展 `UsageAggregate`（`packages/overlay/src/utils/format-usage.ts` + `packages/overlay/src/store/card-tree-stats.ts`）**：
   - `tree-writer.ts` 已经将每条 assistant 消息的 `inputTokens`、`outputTokens`、`reasoningTokens`、`cacheReadTokens`、`cacheWriteTokens`、`totalTokens`、`costUSD` 与 `contextTokens`（`input + cacheRead + cacheWrite`）实时写入 `CardNode`。
   - 将这些分桶字段及按时间戳取最新的 `latestContextTokens` / `latestContextTime` / `latestModel` 直接合入 `UsageAggregate`，由 `card-tree-stats.ts` 在原有 O(depth) 脏节点冒泡机制内增量维护。
   - 保持现有 `tokens`、`costUSD`、`estimated` 与 `formatUsageStrip` 契约 100% 兼容。
2. **纯函数遥测内核（`packages/overlay/src/utils/floating-status-telemetry.ts`）**：
   - 独立于 Solid 与 DOM，负责：
     - KV 缓存命中率与健康度分层（`>= 80%` 为 `good`，`>= 40%` 为 `warn`，`< 40%` 为 `bad`，`totalPromptTokens === 0` 为 `neutral`）。
     - 4 段堆叠条比例归一化（缓存读取 / 缓存写入 / 未命中输入 / 输出与推理），确保非零分桶具备最小可见宽度且总和严丝合缝。
     - 模型上下文上限查找（从 `appStore.providerCatalog.all` 读取 `models[modelID].limit.context`）。
     - 上下文窗口压力色阶（`< 70%` 为 `accent`，`70–87%` 为 `warn`，`>= 88%` 为 `bad`）。
     - 当前会话 / 今日全局双范围视图模型推导与紧凑模型名格式化。
3. **按需诊断与全局今日加载**：
   - 新增 `packages/overlay/src/services/session-context.ts`：封装 `GET /session/:sessionID/context`（携带 `directoryScopedPath` 与 `ApiAuthority` 校验），**仅在用户展开 Popover 且当前存在激活会话时按需请求**，不产生任何后台轮询。
   - 复用 `packages/overlay/src/services/usage.ts` 的 `loadUsageStatistics({ period: "day" })`：在连接建立后拉取一次今日全局汇总，并在用户展开弹层切换至“今日全局”或手动刷新时按需同步。

---

## 三、美学与防遮挡布局方案

### 3.1 全局位置与零遮挡保证
- **挂载位置**：作为 `.workspace-page-stack` 内的全局悬浮层（`.floating-status-hud-layer`，`grid-area: 1 / 1`，`pointer-events: none`，`z-index: var(--ui-z-overlay)`），与 `.workspace-primary-page` 及 `<ConfigDialogHost />` 同级，确保页面切换时不卸载、不闪烁、不丢失折叠与视图状态。
- **锚点定位**：固定悬浮于视口右下内边距（`inset-block-end: var(--ui-gap-md); inset-inline-end: var(--ui-gap-xl);`）：
  - 与左下角侧边栏底部的 `OpenCorvus v0.x · Online` 形成沉稳的左右底边视觉平衡；
  - 避开底部居中出现的 `ConnectionBanner` 与 `ProjectMemoryBanner`；
  - 诊断弹层使用官方 `<Popover>` 向上右对齐展开（`placement="top-end"`, `gutter={10}`），展开后悬浮在右侧边缘，不遮挡聊天主阅读栏与输入框；
  - 当悬浮状态栏处于展开态时，在 `.workspace-page-stack[data-floating-hud="expanded"]` 下为 `#solidChatComposer > .chat-composer-stack` 预留底部微距跑道（`margin-bottom: calc(var(--ui-capsule-height) + var(--ui-gap-xl))`），确保无论 1440px、1280px 还是开启 Right Dock，悬浮栏都**绝不遮挡**输入框、模型选择器或发送按钮；折叠为迷你角标（`● KV 98.1%`）时自动收回跑道边距。

### 3.2 视觉质感与 7 主题适配
- **材质**：半透明磨砂玻璃胶囊（`color-mix(in srgb, var(--surface-strong) 86%, transparent)` + `backdrop-filter: blur(16px) saturate(145%)`），叠加 1px 细腻描边与顶部微高光倒角（`var(--surface-highlight-bevel)`）及柔和悬浮投影（`var(--shadow-md)`）；悬停时轻盈上浮 `1px` 并点亮描边。
- **排版**：全部数值使用等宽字体 `var(--mono)` 与 `font-variant-numeric: tabular-nums`，保证流式刷新时零抖动；色调文字均经 `color-mix(in srgb, var(--good|--warn|--bad) 76%, var(--text-strong))` 调和，保证在暗色与浅色 7 套主题下均满足高可读对比度。
- **克制动效**：仅在有智能体处于 `running` 态时为状态点启用柔和脉冲环，并完整尊重 `@media (prefers-reduced-motion: reduce)`。

---

## 四、实施与验收计划

1. 更新 `format-usage.ts`、`card-tree.ts`、`card-tree-stats.ts`，完成单源 O(depth) 分桶与最新上下文聚合。
2. 新增 `floating-status-telemetry.ts` 与 `session-context.ts`，并编写正向纯逻辑单测 `packages/overlay/test/floating-status-telemetry.test.ts`。
3. 新增 `FloatingStatusHud.tsx`、`styles/surfaces/floating-status-hud.css`，接入 `index.html`、`App.tsx` 与 `en-US.json` / `zh-CN.json`。
4. 执行静态与构建验证：
   - `bun run --cwd packages/overlay check:css-tokens`
   - `bun run --cwd packages/overlay check:i18n`
   - `bun run --cwd packages/overlay typecheck`
   - `bun test packages/overlay/test/floating-status-telemetry.test.ts`
   - `bun run --cwd packages/overlay build`
5. 启动隔离预览服务（独立端口 + 只读副本数据库），以 Node.js Playwright（`headless: false`）在真实可见桌面 Chrome 中交互验证并人工查看 Dark / Light、中 / 英、展开 / 弹层 / 今日全局 / 折叠 / 首页与多页视图截图，发现任何视觉瑕疵即时迭代。
6. 执行全仓验证（`bun run typecheck`、`bun run check:module-topology`、`bun run api:routes-check`、`bun run docs:check`），仅提交本任务文件并推送。
