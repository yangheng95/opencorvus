# 折叠态工具行移除外挂来源串与 `SourceParts` 排版清理方案

- **日期**：2026-12-26
- **状态**：已验收
- **范围**：`packages/overlay`（`CardParts.tsx` 折叠态工具概览、`messages.04-sources-excerpts.css`、`messages.10-dashboard-timeline-network.css`）及 `specs/current/architecture/overlay-typography.md`

---

## Recall

### 1. 用户原始要求
- 用户上传暗色主题截图（`Read batch · 2 of 5 read · 3 missing >` 右侧紧跟 `math-util.ts src/   ❞ Source excerpt   ❐ Show 1 more source >`）并反馈：「工具调用后面这一串有必要吗，为什么这么丑？」
- 决策确认：用户明确选择 **方案 1**：
  1. 折叠态工具行不再在右侧外挂 `<SourceParts>`，保持单行清爽；展开工具行后仍完整呈现关联来源（同时保留外层导航数据属性，确保全局对话搜索点击来源时自动展开并定位）；
  2. 清理 `SourceParts` 自身排版：纵向分列渲染来源项与 `Show N more source >`，彻底消除复制图标紧贴下一项造成的错位感；桌面端静息态隐藏 `Source excerpt` 与复制路径次级按钮，仅悬停或键盘聚焦时平滑浮现，去掉静息态点状下划线噪音。

### 2. 验收标准
1. 折叠态工具执行概览（`ExecutionOverview`）仅渲染 `<ExecutionEventRun>`，右侧不再出现任何外挂的来源文件名、`Source excerpt`、复制图标或 `Show N more source >`。
2. 在折叠态下保留 `data-turn-process-key` 与覆盖全部组内来源的 `data-turn-process-source-identities`，保证 [conversation-source-navigation.ts](file:///d:/myhexin-local/opencorvus/packages/overlay/src/utils/conversation-source-navigation.ts) 从对话搜索跳转到折叠工具内来源时仍可自动展开并滚动命中。
3. 展开工具行后，关联 `SourceParts` 在 `.msg-work-details__body` 内逐行干净排列：
   - 静息态仅显示简洁的文件图标、文件名与目录后缀，无点状下划线、无常驻 `Source excerpt` / 复制图标噪音；
   - 悬停或键盘 `:focus-within` 时平滑显现 `Source excerpt` 与复制路径按钮；
   - 多来源组的 `Show N more source >` 独占下一行左对齐，绝不与前一项复制按钮撞车。
4. 删除 [messages.10-dashboard-timeline-network.css](file:///d:/myhexin-local/opencorvus/packages/overlay/src/styles/surfaces/messages.10-dashboard-timeline-network.css) 中已废弃的 `.msg-execution-overview` 左右并排及多工具换行死样式，保留正文与相邻执行行间距选择器的完整兼容性。
5. 通过 `typecheck`、`check:i18n`、`check:css-tokens`、`build`、相关非 UI（User Interface，用户界面）单测、`check:module-topology`、`check:architecture-index`，并在隔离 OpenCorvus 服务上以 Node.js Playwright 启动真实可见浏览器窗口（`headless: false`）复核 `Read batch` 折叠态、展开态、来源行静息与悬停态（暗色与浅色）并人工审阅全部截图。

### 3. 硬约束（`AGENTS.md`）
- 单一事实来源，删除旧并排样式不留双源；不新增或运行任何 UI 自动化测试。
- 严格遵守 `check:css-tokens` 与 `check:architecture-index`；共享工作区所有无关修改保持原样不动。

### 4. 已读资料与全仓检索结果
- [CardParts.tsx](file:///d:/myhexin-local/opencorvus/packages/overlay/src/components/CardParts.tsx#L266-L355)：`ExecutionOverview` 在折叠态外挂 `<SourceParts>`，而 `ExecutionEventRun` 展开体第 301 行已完整挂载每个来源项。
- [conversation-source-navigation.ts](file:///d:/myhexin-local/opencorvus/packages/overlay/src/utils/conversation-source-navigation.ts)：读取 `[data-turn-process-key]` 与 `[data-turn-process-source-identities]` 自动展开包含目标来源的折叠区。
- [SourceParts.tsx](file:///d:/myhexin-local/opencorvus/packages/overlay/src/components/SourceParts.tsx) 与 [messages.04-sources-excerpts.css](file:///d:/myhexin-local/opencorvus/packages/overlay/src/styles/surfaces/messages.04-sources-excerpts.css)：横向 `flex-wrap: wrap` 导致前一项尾部 `.msg-source-copy` 按钮直接贴在 `Show N more source >` 左侧形成伪图标错觉。
- [overlay-typography.md](file:///d:/myhexin-local/opencorvus/specs/current/architecture/overlay-typography.md#L122-L128)：已同步更新折叠概览契约。

---

## 验证计划与结果

### 静态检查与非 UI 单元测试（全部通过）
- [x] `bun run --cwd packages/overlay typecheck`：退出码 0
- [x] `bun run --cwd packages/overlay check:i18n`：`check:i18n ok (2 locales, 5648 top-level keys)`
- [x] `bun run --cwd packages/overlay check:css-tokens`：14298 处令牌引用合法，明暗主题对比度全通过
- [x] `bun test packages/overlay/test/turn-process-fold.test.ts packages/overlay/test/card-message-run.test.ts packages/overlay/test/conversation-search.test.ts`：7/7 通过（36 断言，0 失败）
- [x] `bun run --cwd packages/overlay build`：`build:vite` + `check:renderer-surface` 通过
- [x] `bun run check:module-topology`：0 循环依赖
- [x] `bun run check:architecture-index`：21 份文档、87 条本地链接校验通过

### 真实可见桌面浏览器 GUI 视觉验收（`headless: false`，Node.js Playwright）
在隔离 OpenCorvus 服务上完整复现用户截图场景（`Read batch · 2 of 4 read · 2 missing` + `Run command`），覆盖 `en-US` 深色与 `zh-CN` 浅色并逐张人工审阅全部 5 张截图：
1. **折叠态工具行**：`externalSourcesInOverview = 0`，`Read batch · 2 of 4 read · 2 missing >` 与 `Run command ... >` 干净单行左对齐，彻底消除右侧外挂文件名、点状下划线、`Source excerpt`、复制图标与第二个 `>` 箭头；同时 `data-turn-process-source-identities` 完整保留（`navAttrs = 1`），搜索定位自动展开能力完好。
2. **展开态 `SourceParts` 来源行（静息与悬停）**：展开 `Read batch` 后，2 个已读源文件（`math-util.ts src/`、`index.ts src/`）沿左轨逐行纵向清晰排列；静息态 `restCopyOpacity = 0`（无常驻按钮噪音、无点状下划线）；悬停 `math-util.ts` 时 `hoverCopyOpacity = 1`，`Source excerpt` 与复制图标平滑浮现，相邻行互不干扰。
3. 全程 `console.error = 0`、`pageerror = 0`。
