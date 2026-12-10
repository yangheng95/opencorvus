# 运行态多 Agent 浮层、侧边对话、工具明细与深层弹层角落第十三轮深度对比改进方案（Corvus Satin Round 13）

> 日期：2026-12-11
> 状态：已完成并通过静态门禁与双主题可见窗口（Porcelain Light & Obsidian Dark）AFTER 实测验收

## Recall

### 用户原始要求
- 持续排查多 Agent（智能体）面板与各类 UI（User Interface，用户界面）角落，并进行前后对比改进，整体保持现代化、扁平、圆润、光滑、低资源消耗的类 Apple 风格（「Corvus Satin · 羽缎瓷感」）。
- 本轮指令：`继续排查多agent面板，各种角落，并进行比较的改进。`

### 验收指标与硬约束
- 禁止新增、修改或运行任何 UI 自动化测试；必须使用真实可见图形窗口（Windows Node.js Playwright，`headless: false`）截取改前 / 改后 **Porcelain Light** 与 **Obsidian Dark** 双主题真实截图并逐张视觉复核。
- 所有改动必须严格使用 Corvus Satin 规范令牌，零裸色、零 `backdrop-filter: blur(...)`、零双源样式。
- 全套静态门禁必须零错误通过：`bun run check:architecture-index`、`bun run --cwd packages/overlay check:css-tokens`、`bun run --cwd packages/overlay check:i18n`、`bun run --cwd packages/overlay typecheck`、`bun run --cwd packages/overlay build`。
- 完成后只提交本轮改动及精确单行索引更新，合并远端并自动 push 到 `origin/main`。

### 已读资料与全仓搜索证据
- 28 张 Round-13 BEFORE 双主题可见窗口截图（`1440×900 @2x`，隔离后端 `http://127.0.0.1:14798/ui`）：覆盖此前未深度排查的运行态与多 Agent 子代理汇总浮层、子代理停靠栏展开工具详情、Right Dock（右侧停靠栏）Side Chat 与 Requirements、Composer 权限 / 会话上下文 / 模型选择三大浮层、侧边栏 More 菜单，以及 Settings 中 Mission Skills / Squad Market / MCP Connections / Usage / Release notes。
- 核心代码与样式调查：
  - `packages/overlay/src/components/TaskDirBar.tsx`、`packages/overlay/src/styles/surfaces/conversation.css`（`.project-runtime-*` 浮层分区与子代理计数）
  - `packages/overlay/src/components/InlineToolPart.tsx`、`packages/overlay/src/components/ToolPayload.tsx`、`packages/overlay/src/styles/surfaces/messages.css`（`.msg-tool-payload*` 窄栏 `@container` 折行根因）
  - `packages/overlay/src/styles/surfaces/side-chat.css`（Side Chat 顶栏分隔与异常提示卡排版）
  - `packages/overlay/src/components/ComposerPermissionControl.tsx`、`packages/overlay/src/components/ComposerReferenceSelector.tsx`、`packages/overlay/src/styles/surfaces/composer.css`（权限选中勾、上下文空态虚线框、模型选择器顶栏分隔）
  - `packages/overlay/src/components/settings/MissionSkillPanel.tsx`、`packages/overlay/src/styles/surfaces/settings.css`（Mission Skills 工具栏分隔与行居中、MCP 按钮间距、Squad Market 卡片底栏分隔）

---

## 本轮深度对比发现与改造矩阵（Before vs After 计划）

| # | 排查表面 / 角落 | BEFORE 实测现象与根因 | AFTER 改进目标（Corvus Satin） | 涉及文件 |
|---|-----------------|----------------------|-------------------------------|----------|
| 1 | **运行态与多 Agent 子代理汇总浮层** | `Subagents` / `Tools` 标题为弱对比标题格式；`2 working 2 done` 紧贴无分隔；`Deliverables` 右侧计数 `1` 为无框裸字；分区底线偏淡。 | 将区域标题升级为大写追踪眉标；为相邻子代理状态计数增加 `·` 语义分隔；为工具摘要计数赋予微凹发丝胶囊；强化三段分区 `--border` 分隔线。 | `packages/overlay/src/styles/surfaces/conversation.css` |
| 2 | **多 Agent 停靠栏展开工具详情（`ToolPayload`）** | `messages.css:203` `@container tool-payload (width < 40em)`（520px）导致在 `390px` 子代理停靠栏中 `Input · read` 被强制折行孤立在 `[Raw] [Expand] [copy]` 上方，且 `Raw`/`Expand` 与 `Copy` 圆角形态不一致；`.msg-tool-field dt` 存在重复声明。 | 将标签强制折行阈值收敛至 `18em`，使 `INPUT · READ` 与 `[Raw] [Expand] [copy]` 整齐共处一行工具栏；标签升级为大写眉标，统一工具栏按钮为 `--oc-radius-soft` 同心圆角，清理重复声明。 | `packages/overlay/src/styles/surfaces/messages.css` |
| 3 | **Right Dock `Side Chat` 顶栏与异常反馈卡** | 顶栏选择框与提示说明直接过渡到主体缺少明显边界；异常反馈卡中 `Try again` / `Dismiss` 挤压提示文案且暗色 `--bad-dim` 偏浑浊暗红。 | 为顶栏与说明区增加微透缎面底与清晰 `--border` 底部分隔线；为 Side Chat 内异常反馈卡改为纵向堆叠动作行与羽缎绯红微透底，浅/暗双主题均通透清晰。 | `packages/overlay/src/styles/surfaces/side-chat.css` |
| 4 | **Composer 权限切换浮层（`Full access`）** | 当前生效模式（`Full access` / `Ask me`）缺少选中对勾，与 `Grants and history...` 之间的分隔线存在感偏弱。 | 为当前选中模式补充右侧钴蓝对勾图标与三列网格对齐，并优化菜单分隔线横向边距使其清晰可读。 | `packages/overlay/src/components/ComposerPermissionControl.tsx`, `packages/overlay/src/styles/surfaces/composer.css` |
| 5 | **Composer 会话上下文浮层（`Conversation context`）** | 顶部标题区缺少缎面分区；右上角 `Work · Chat` 胶囊在暗色下边框过淡；只读空态虚线框轮廓偏弱。 | 为标题区增加微透缎面底与 `--border` 底线，强化 `Work · Chat` 边框与只读空态虚线轮廓，与全仓空态视觉语言保持一致。 | `packages/overlay/src/styles/surfaces/composer.css` |
| 6 | **Composer 模型选择器浮层（`Choose model`）** | 搜索框与键盘提示条底部分隔线偏淡，滚动列表直接贴近提示文字；提供商分组间分隔偏弱。 | 强化 `.model-selector-search` 的 `--surface-satin` 材质底与 `--border` 底部分隔线，强化提供商分组间发丝分隔线。 | `packages/overlay/src/styles/surfaces/composer.css` |
| 7 | **Settings `Mission Skills` 面板** | 搜索与来源筛选工具栏与下方列表之间无分隔线；列表项 `>` 指示箭头顶对齐悬在右上角；来源徽标缺少发丝边框。 | 为筛选工具栏补充底部 `--border` 分隔线，列表项垂直居中对齐，并为来源徽标补充发丝边框。 | `packages/overlay/src/styles/surfaces/settings.css` |
| 8 | **Settings `MCP Connections` 与 `Squad Market` 卡片** | `Open Chat / Work assignments` 与下方 `Server connections` 间距略紧；`Squad Market` 卡片底栏标签与按钮区顶部发丝线偏淡偏紧。 | 扩充 `.mcp-assignment-navigation` 上下呼吸节奏；将 `.expert-squad-market-card__foot` 顶线升级为清晰 `--border` 与 `--ui-gap-md` 内边距。 | `packages/overlay/src/styles/surfaces/settings.css` |

---

## 实施与验收记录

- 静态检查与构建（首次运行全绿，0 阻塞错误）：
  - `bun run check:architecture-index` → `architecture-index ok — 20 current documents indexed, every link live`
  - `bun run --cwd packages/overlay check:css-tokens` → `CSS token entry graphs valid: 12124 references across 2 documents; 284 global tokens have an acyclic dependency graph; 61 application stylesheets and 454 application TS/TSX files conform`
  - `bun run --cwd packages/overlay check:i18n` → `check:i18n ok (2 locales, 3708 top-level keys)`
  - `bun run --cwd packages/overlay typecheck` → 通过（0 错误）
  - `bun run --cwd packages/overlay build` → `vite build` 与 `check:renderer-surface` 全部通过
- 可见窗口双主题视觉复核（Windows Node.js Playwright，`headless: false`，`1440×900 @2x`，隔离端口 `14798`）：
  - 全部 8 组目标表面在 Porcelain Light 与 Obsidian Dark 双主题下逐张复核均一次通过：运行态多 Agent 汇总浮层大写眉标与 `2 working · 2 done` 及 `[1]` 计数胶囊清晰；子代理停靠栏展开工具详情 `INPUT · READ` 与 `[Raw] [Expand] [copy]` 同行对齐且圆角统一；Side Chat 顶栏发丝边界与纵向堆叠羽缎异常反馈卡清晰通透；Composer 权限菜单选中钴蓝对勾与分隔线明确；会话上下文浮层标题区与虚线空态框统一；模型选择器搜索栏与提供商分隔分明；Mission Skills 工具栏分隔、垂直居中箭头与边框来源芯片到位；MCP 按钮间距与 Squad Market 卡片底栏分隔线清爽利落。
