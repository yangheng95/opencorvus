# 工具结果结构化阅读体验重构与 Skill 加载自动完全收起方案

> 日期：2026-12-11
> 状态：已完成（纯逻辑单元测试、全套静态门禁与构建、Porcelain Light 与 Obsidian Dark 可见窗口双主题视觉复核全部通过）

## Recall

### 用户原始要求
- 用户反馈并附截图：`现在的工具结果解析似乎背离了初衷，现在更加看不懂结果了，而且skill加载后不能自动完全收起`
- 截图现象（`ARTIFACT_SEARCH` 输出）：
  - 顶层多余显示 `▼ 4 个字段`
  - 核心结果字段 `results` 被完全折叠为无任何内容提示的 `▶ 5 项`
  - `complete` 与 `true` 之间横跨过宽的 28% 键列空白
  - 空数组 `next_queries: []` 与 `pending_queries: []` 各自占两行并渲染成无效的 `▶ 0 项` 折叠箭头

### 验收指标与硬约束
- 保持 `07-panel.md` 的无损契约：原始 JSON（JavaScript Object Notation，JavaScript 对象表示法）视图（`原始内容`）、精确字节复制（`Copy`）、多行字符串等宽 `<pre>`、空字符串 `""` / `0` / `false` / `null` 明确区分、阅读滚动位置持久化及会话内查找跳转（`ConversationSearchDialog`）均保持兼容。
- 禁止按具体工具名硬编码结果模板或发明伪文案；结构化阅读改进必须属于通用、确定性、无损的数据投影逻辑。
- `skill` / `mission_skill` 加载完成后（且排除同名 MCP 工具误判）输出自动完全收起至 0 高度（仅留单行工具栏，一键展开/一键完全收起），并同步收起 `read` 工具附带的 `<system-reminder>` 已加载指令块。
- 非 UI（User Interface，用户界面）纯逻辑补齐聚焦正向单元测试；禁止新增或运行任何 UI 自动化测试；界面必须通过真实可见窗口（Windows Node.js Playwright，`headless: false`）在 Porcelain Light 与 Obsidian Dark 双主题下人工复核截图。
- 严格遵守 Corvus Satin 令牌规范，零裸色、零 `backdrop-filter: blur(...)`，全套静态门禁与构建通过后范围提交并同步至 `origin/main`。

### 已读资料与全仓搜索证据
- 已读源码：`packages/overlay/src/components/ToolPayload.tsx`、`packages/overlay/src/components/InlineToolPart.tsx`、`packages/overlay/src/components/CardParts.tsx`、`packages/overlay/src/components/Card.tsx`、`packages/overlay/src/components/ChatBubble.tsx`、`packages/overlay/src/components/ConversationSearchDialog.tsx`、`packages/overlay/src/utils/tool.ts`、`packages/overlay/src/utils/card-tree.ts`、`packages/overlay/src/utils/message-part.ts`、`packages/overlay/src/store/conversation-ui.ts`、`packages/overlay/src/styles/surfaces/messages.css`、`packages/opencorvus/src/tool/skill.ts`、`packages/opencorvus/src/tool/artifact-catalog.ts`。
- 已读架构与历史记录：`specs/current/architecture/07-panel.md`、`specs/records/2026-12/2026-12-10-capability-result-reading.md`、`specs/records/2026-12/2026-12-02-csv-reconciliation-code-task.md`，及 `ToolPayload.tsx` 历次提交（`386c280ca`、`0904f3f05`、`c26ae92f9`）。

---

## 根因分析与影响面

### 问题一：工具结果解析背离可读初衷
1. **冗余根节点折叠壳**：`PayloadValue` 在 `depth === 0` 默认展开时仍套一层 `<details open><summary>4 个字段</summary>`，占用首行空间却无信息增量。
2. **空集合被误渲染成可折叠子树**：`Object.entries([])` 返回空数组（truthy），导致 `[]` / `{}` 走 `<details>` 分支，渲染出占两行的 `next_queries` + `▶ 0 项`，点击展开无任何内容。
3. **生硬的 `depth < 1` 截断且折叠态零预览**：所有嵌套数组与对象（如 `results`）在 `depth >= 1` 全部折叠为黑盒计数 `▶ 5 项`；即便点开，`depth === 2` 的每一项又折叠为 `0 / ▶ N 个字段`，用户需要连续点击多次才能看到一条有效数据。
4. **数组套用键值对双列网格**：数组沿用 `<dl><dt>0</dt><dd>...</dd></dl>` 且键列固定 `minmax(0, 28%)`，导致标量数组与对象数组均产生巨大横向留白，且空字符串 `""` 渲染为空白不可辨识。

### 问题二：Skill 加载后不能自动完全收起
1. **`InlineToolPart.tsx:292` 遗漏 `skill` / `mission_skill`**：当前 `collapseOutput()` 仅检查 `conversationToolIdentity(...)?.kind === "capability_search"`；原生 `skill` 与 `mission_skill` 完成后返回 `false`，导致长达数百行的 `<skill_content>` / `<skill_file>` 默认以 360px 滚动框展开。
2. **`ToolPayload` 在 `collapsed={false}` 下无法完全收起**：`contentVisible = () => !props.collapsed || expanded()` 使得非默认收起的输出点击“收起全文”仅缩回 360px 而无法隐藏至 0 高度。当 `skill` / `mission_skill` 完成后启用 `collapsed={true}`，加载完成即自动完全收起，且用户主动展开阅读后再点收起同样能完全收起。
3. **`read` 工具的 `<system-reminder>` 已加载指令未折叠**：`InlineToolPart.tsx:673-680` 直接展开 `msg-read-reminder` 整块指令文本，改为复用 `<ToolPayload ... collapsed />` 即可统一默认完全收起并保留一键展开与复制。

---

## 重构方案

### 1. 纯数据投影模块：`packages/overlay/src/utils/tool-payload-format.ts`
- `isInlineEmptyCollection(value)`：识别空数组 `"[]"` 与空对象 `"{}"`，在阅读视图中直接行内渲染为柔和等宽字面量。
- `isInlineScalarArray(value)`：识别长度 `1..8`、元素均为单行短标量（单元素 ≤ 60 字符、总长 ≤ 160 字符）的数组，直接以紧凑行内芯片列表展示。
- `shouldAutoExpandPayloadNode({ value, depth, inArray, indexInParent })`：
  - `depth === 0`：直接展开（不渲染外层 `<details>` 壳）。
  - `depth === 1`：非空对象/数组默认展开（嵌套数组初始分页上限 10 项，避免大载荷卡顿）。
  - `depth === 2`：数组内前 4 项紧凑对象（≤ 12 字段）或前 4 项短数组（≤ 6 项）、以及非数组内的紧凑子对象（≤ 6 个标量/空集合/行内数组字段）默认展开，让搜索结果/结构化回报一眼可见。
  - `depth >= 3` 或超出首屏数量的对象/数组默认收起，但保留展开记忆。
- `summarizePayloadNode(value, maxChars)`：为所有折叠态对象与数组生成**真实无损的行内标量预览**（优先展示实际存在的标识标量字段如 `title` / `name` / `label` / `path` / `file` / `artifact_type` / `type` / `kind` / `status` / `action` / `query` / `id` / `url` / `message` / `error`，其余按原字段顺序补齐，绝不编造字段），在 `<summary>` 中与数量徽标并排显示。
- `shouldCollapseCompletedToolOutput({ toolName, status, identityKind })`：统一判定已完成工具输出是否自动完全收起（`capability_search` 以及非 MCP 同名的原生 `skill` / `mission_skill`）。
- `unwrapSkillToolOutput(output)`：为 `<skill_content ...>` / `<skill_file ...>` 提取去除外层 XML 包装标签后的清爽阅读文本，原样保留完整 XML 供 `原始内容` 与 `复制` 使用。

### 2. 渲染与样式更新
- **`ToolPayload.tsx` & `messages.css`**：
  - 根对象/数组直接渲染，去掉冗余 `▼ N 个字段` 壳；
  - 空集合行内展示 `[]` / `{}`；短标量数组渲染为紧凑芯片行 `.msg-tool-scalar-list`；
  - 对象数组渲染为 `<ol class="msg-tool-array">` + 紧凑索引胶囊 `[0]` / `[1]` + 精致微凸子卡片，彻底告别 `0` 占 28% 宽度的割裂排版；
  - 折叠态 `<summary>` 展示计数胶囊 + 真实标量预览摘要（单行省略不撑破布局）；
  - 标量空字符串渲染为清晰的静音 `""`，`null` / `boolean` / `number` 拥有清晰等宽层级，多行字符串保留 `<pre>`；
  - 收紧 `.msg-tool-field` 键列宽度至 `minmax(96px, min(180px, 28%))`，让键与值自然贴近。
- **`InlineToolPart.tsx`**：
  - 接入 `shouldCollapseCompletedToolOutput` 使原生 `skill` / `mission_skill` 加载完成后自动完全收起；
  - 为 `skill` / `mission_skill` 提供 `unwrapSkillToolOutput` 可读正文，同时保留原始 XML；
  - 将 `readView()?.reminder`（已加载指令）切换为复用 `<ToolPayload ... collapsed />`，默认完全收起。

---

## 实施与验收记录

- **已落地变更**：
  - 新增纯数据投影模块 `packages/overlay/src/utils/tool-payload-format.ts`（空集合行内判定、短标量数组行内芯片判定、按深度与规模分层展开、折叠态无损标量摘要、已完成原生 `skill` / `mission_skill` 自动收起判定与 `<skill_content>` / `<skill_file>` 外壳解包）。
  - 重构 `packages/overlay/src/components/ToolPayload.tsx` 与 `packages/overlay/src/styles/surfaces/messages.css`（移除根层冗余折叠壳、空集合行内渲染 `[]` / `{}`、短标量数组芯片行、对象数组 `<ol class="msg-tool-array">` 紧凑序号胶囊与微凸子卡片、折叠态行内标量预览、语义化标量样式与紧致键列宽度）。
  - 更新 `packages/overlay/src/components/InlineToolPart.tsx`（原生 `skill` / `mission_skill` 完成后自动完全收起至 0 高度并提供解包后的可读 Markdown 正文，同时保留完整 XML 供 `原始内容` 与复制使用；`read` 工具 `<system-reminder>` 已加载指令改为复用 `<ToolPayload ... collapsed />` 默认完全收起）。
- **聚焦正向单元测试**：`bun test packages/overlay/test/tool-payload-format.test.ts` — 8/8 用例、43 个断言全部通过（覆盖空集合判定、短标量数组与多行排除、分层展开边界、无损标量预览优先级与截断、`0`/`false`/`null`/`""` 精确区分、原生 `skill`/`mission_skill` 与同名 MCP 工具隔离、以及 `<skill_content>`/`<skill_file>` 解包与原始文本回退）。
- **静态检查与生产构建**：
  - `bun run check:architecture-index`：通过（20 份当前架构文档索引有效）。
  - `bun run --cwd packages/overlay check:css-tokens`：通过（12264 处令牌引用、284 个全局令牌无环、61 份样式表与 455 份 TS/TSX 文件合规，零裸色、零 `backdrop-filter: blur(...)`）。
  - `bun run --cwd packages/overlay check:i18n`：通过（2 种语言、3708 个顶层键一致）。
  - `bun run --cwd packages/overlay typecheck`：通过（0 错误）。
  - `bun run --cwd packages/overlay build`：通过（`vite build` 与 `check:renderer-surface` 均通过）。
- **可见窗口双主题视觉复核**（Windows Node.js Playwright `headless: false`，隔离实例 `http://127.0.0.1:14811/ui`，中文 Porcelain Light & Obsidian Dark）：
  - 默认展开工具轮次（`01-tool-run-default-{light,dark}.png`）：`加载技能 work-artifacts` 输入与输出均自动完全收起至 0 高度；`检索工作产物`（`ARTIFACT_SEARCH`）无顶层 `▼ 4 个字段` 冗余壳，`results` 默认展开并直接呈现结构化字段卡片、行内 `tags` 芯片与第 3 层 `provenance` 折叠态标量摘要（`▸ 4 个字段  producer: work · source_count: 3 · verified: true`）。
  - 底部结构化视图（`02-artifact-search-bottom-{light,dark}.png`）：第 5 项（索引 `4`）折叠态直接显示 `title` / `path` / `artifact_type` 真实行内预览；`complete` 紧贴语义蓝等宽 `true`；`next_queries` 与 `pending_queries` 单行展示静音 `[]`，彻底消除空数组 2 行无效折叠箭头。
  - Skill 展开与再次完全收起（`03-skill-expanded-readable-{light,dark}.png`）：点击 `展开全文` 直接渲染去除 `<skill_content>` 外壳的清爽 Markdown 正文；再次点击 `收起全文` 可完整收起回 0 高度。
