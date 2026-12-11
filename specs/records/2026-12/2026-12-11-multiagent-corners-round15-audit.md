# 多 Agent 子代理失败卡、持续目标弹层、命令面板键帽、顶部菜单与全局基础控件第十五轮深度对比改进方案（Corvus Satin Round 15）

> 日期：2026-12-11
> 状态：已完成（全套静态门禁、生产构建及 20 张改后浅/暗双主题可见窗口视觉验收全部通过）

## Recall

### 用户原始要求
- 持续排查多 Agent（智能体）面板与各类 UI（User Interface，用户界面）角落，并进行前后对比改进，整体坚持现代化、扁平、圆润、光滑、低资源消耗的类 Apple 风格（「Corvus Satin · 羽缎瓷感」）。
- 本轮指令：`继续排查多agent面板，各种角落，并进行比较的改进。`

### 验收指标与硬约束
- 禁止新增、修改或运行任何 UI 自动化测试；必须使用真实可见图形窗口（Windows Node.js Playwright，`headless: false`）截取改前 / 改后 **Porcelain Light** 与 **Obsidian Dark** 双主题真实截图并逐张视觉复核。
- 所有改动必须严格使用 Corvus Satin 规范令牌，零裸色、零 `backdrop-filter: blur(...)`、零双源样式，替换旧路径时同步清理重复覆盖。
- 全套静态门禁必须零错误通过：`bun run check:architecture-index`、`bun run --cwd packages/overlay check:css-tokens`、`bun run --cwd packages/overlay check:i18n`、`bun run --cwd packages/overlay typecheck`、`bun run --cwd packages/overlay build`。
- 完成后只提交本轮改动及精确单行索引更新，检查上游分歧并尝试自动 push（如存在无关工作区并行修改触发钩子阻塞，如实报告阻塞与未推送提交，严禁触碰无关文件或使用 `--no-verify`）。

### 已读资料与全仓搜索证据
- 30 张 Round-15 BEFORE 双主题可见窗口截图（`1440×900 @2x`，隔离后端 `http://127.0.0.1:14798/ui`）：覆盖多 Agent Mission/Task 会话错误态与持续目标横幅、Chat Header `Create a continuous goal` 模态框、全局命令面板（`Ctrl+K`）、右侧停靠栏 `Agents` 中 `integrity` 错误子代理详情与展开的 `Input message` 委托上下文、Right Dock `+` 面板添加菜单、侧边栏 `More` 弹层、顶部菜单栏 `View` 下拉菜单，以及未审计设置页（`Installed Expert Squads`、`Providers`、`Memory & Context`、`Channel`、`Work`、`Archive`、`About`）。
- 核心源码与根因定位：
  - `packages/overlay/src/styles/primitives/selection-control.css` & `packages/overlay/src/styles/cascade/dark.css`（`.oc-checkbox-control` 使用 `var(--border-strong)`，在暗色仅 `0.14` 透明度，导致 `Work -> Available skills` 未勾选复选框几乎隐形）
  - `packages/overlay/src/styles/primitives/feedback.css` & `packages/overlay/src/styles/surfaces/mailbox.css`（`.oc-feedback[data-tone="error"]` 仍沿用浑浊暗红 `--bad-dim`，且 `mailbox.css` 存在重复覆盖且误将渐变令牌 `--surface-satin` 传入 `color-mix()`）
  - `packages/overlay/src/styles/surfaces/messages.css`（`.msg-tool-error` / `.msg-assistant-error` 使用暗红底+全红正文；`.msg-delegated-context__body` 边框为极淡 `--divider-soft`）
  - `packages/overlay/src/styles/primitives/text-field.css`（第 158 行 `[data-variant="search"]` 与 `[data-variant="group"]` 边框仍为 `--divider-soft`，与普通输入框 `--border` 不一致）
  - `packages/overlay/src/styles/surfaces/continuous-goal.css`（持续目标模态框页眉/页脚材质分离偏弱，范围卡片与 `No limit` 胶囊在暗色下边界偏淡）
  - `packages/overlay/src/styles/surfaces/cmdk.css`（`.cmdk-item-icon` 使用 `--divider-soft`，快捷键键帽在暗色下轮廓对比偏弱）
  - `packages/overlay/src/components/titlebar/TitlebarMenubar.tsx` & `packages/overlay/src/styles/surfaces/titlebar.css`（`View` 菜单缺少 `<MenuSeparator />` 分组分隔线与选中主题勾选标记，分组标题仍为普通大小写）
  - `packages/overlay/src/styles/surfaces/settings.css`（`Providers` 统计摘要为散落灰字；`About` 运行态 3 列卡片标签为小写正文字重且列分隔线为 `--divider-soft`）

---

## 本轮深度对比发现与改造矩阵（Before vs After 计划）

| # | 排查表面 / 角落 | BEFORE 实测现象与根因 | AFTER 改进目标（Corvus Satin） | 涉及文件 |
|---|-----------------|----------------------|-------------------------------|----------|
| 1 | **全局未勾选复选框与单选框（`Work -> Available skills` 等）** | 暗色下 `--border-strong` 仅 `14%` 透明，叠加 `--surface-inset` 底面使未勾选复选框近乎隐形。 | 将 `.oc-checkbox-control` 与 `.oc-radio-control` 静止边框升级为 `color-mix(in srgb, var(--text-strong) 28%, transparent)` 并增加悬停钴蓝微提示，浅/暗双主题均清晰可辨。 | `packages/overlay/src/styles/primitives/selection-control.css` |
| 2 | **全局语义反馈横幅原语（`.oc-feedback` 单一事实源）** | 暗色下错误横幅（如任务会话顶部 Continuous Goal 提示）沿用浑浊 `--bad-dim`，且 `mailbox.css` 残留重复覆写。 | 在原语 `feedback.css` 统一将 `info` / `success` / `warning` / `error` 升级为 `7%–8%` 语义色混入纯色 `--surface` + `26%` 边框，并删除 `mailbox.css` 重复覆写。 | `packages/overlay/src/styles/primitives/feedback.css`、`packages/overlay/src/styles/surfaces/mailbox.css` |
| 3 | **多 Agent 子代理失败卡与展开的 `Input message` 委托上下文** | Right Dock `Agents` 内 `Response did not finish` 卡呈浑浊暗红底且正文全红难读；`Input message` 展开框边框为极淡 `--divider-soft`。 | 将 `.msg-tool-error` / `.msg-assistant-error` 改为 `7%` 绯红微透缎面底 + 高对比 `--text` 原因正文 + 顶部发丝分隔线（标题保持 `--bad`）；将 `.msg-delegated-context__body` 边框升级为 `--border`。 | `packages/overlay/src/styles/surfaces/messages.css` |
| 4 | **全站搜索框与组合输入框（`Providers` / `Memory` / `Archive` / `Work`）** | `[data-variant="search"]` 与 `[data-variant="group"]` 使用 `--divider-soft` 边框，暗色下与标准输入框轮廓脱节。 | 在 `text-field.css` 统一升级为 `--border` 静止边框与 `--border-hover` 悬停边框。 | `packages/overlay/src/styles/primitives/text-field.css` |
| 5 | **Chat Header `Create a continuous goal` 模态框** | 模态框头尾无微透层次分隔，暗色下 `Applies to this conversation.` 卡片与 `No limit` 胶囊边界偏淡。 | 为 `.continuous-goal-dialog__frame` 头尾补齐微透缎面页眉与微凹页脚带；强化范围卡片与 `No limit` 胶囊边框至 `--border-strong`，统一眉标节奏。 | `packages/overlay/src/styles/surfaces/continuous-goal.css` |
| 6 | **全局命令面板（`Ctrl+K`）图标瓦片与键帽** | 暗色下 `.cmdk-item-icon` 边框极淡，`Ctrl+1` / `Ctrl+N` / `Esc` 键帽边缘融入背景。 | 将 `.cmdk-item-icon` 边框升至 `--border`，为 `.cmdk-item-shortcut` 与 `.cmdk-hint-key` 增加 `18%` 银灰描边与顶部高光倒角，呈现清晰键帽质感。 | `packages/overlay/src/styles/surfaces/cmdk.css` |
| 7 | **顶部菜单栏 `View` 下拉菜单分组与主题勾选态** | `Zoom... 100%`、8 项主题、切换语言与重置布局混排无分隔线，当前主题缺少勾选指示，顶部 `View` 标签非眉标层级。 | 在 `TitlebarMenubar.tsx` 为 `View` 菜单补充两道 `<MenuSeparator />` 与当前主题钴蓝勾选图标；将 `.titlebar-menubar-group-title` 升级为大写追踪眉标，优化 `.titlebar-menubar-item-meta` 胶囊/等宽数字排布。 | `packages/overlay/src/components/titlebar/TitlebarMenubar.tsx`、`packages/overlay/src/styles/surfaces/titlebar.css` |
| 8 | **`Providers` 统计遥测胶囊与 `About` 运行态指标卡** | `Configured · 4` / `Catalog · 88` 为裸灰字；`About` 运行态 3 列卡片标签为小写灰字且列分隔线极淡。 | 为 `.provider-stat-strip > span` 赋予微凹发丝遥测胶囊；将 `.about-runtime__summary span` 升级为大写追踪眉标，强化列分隔线至 `--border`。 | `packages/overlay/src/styles/surfaces/settings.css` |

---

## 实施与验收记录

- **静态检查与生产构建（全部零错误通过）**：
  - `bun run check:architecture-index` -> `architecture-index ok — 20 current documents indexed, every link live`
  - `bun run --cwd packages/overlay check:css-tokens` -> `CSS token entry graphs valid: 12212 references across 2 documents; 284 global tokens acyclic; 61 application stylesheets and 454 application TS/TSX files conform`
  - `bun run --cwd packages/overlay check:i18n` -> `check:i18n ok (2 locales, 3708 top-level keys)`
  - `bun run --cwd packages/overlay typecheck` -> `exit 0`
  - `bun run --cwd packages/overlay build` -> `vite build` + `check:renderer-surface` 全部通过（零裸色、零 `backdrop-filter: blur(...)`）
- **可见窗口双主题人工视觉复核（Windows Node.js Playwright `headless: false`，`1440×900 @2x`，Porcelain Light & Obsidian Dark，共逐张复核 20 张改后核心页面截图）**：
  - `01-mission-board-session-{light,dark}`：顶部 `.oc-feedback[data-tone="error"]` 持续目标提示条由浑浊暗红转为单一事实源 7% 羽缎绯红微透底，浅/暗双主题通透克制。
  - `02-continuous-goal-dialog-{light,dark}`：`Create a continuous goal` 模态框顶栏微透底与底栏微凹带分区利落，`Applies to this conversation.` 卡片及 `> Budgets and limits` / `No limit` 胶囊在暗色下边界清晰。
  - `03-command-palette-{light,dark}`：全局 `Ctrl+K` 命令面板图标瓦片与 `Ctrl+1` / `Ctrl+N` / `↑↓` / `↵` / `Esc` 键帽在暗色下轮廓清晰立体。
  - `04-subagent-error-expanded-{light,dark}`：右侧停靠栏 `Agents` 中 `Response did not finish` 失败卡升级为绯红标题 + 发丝分隔线 + 高对比 `--text` 正文，可读性大幅提升；展开的 `Input message` 委托上下文框边界清晰。
  - `09-titlebar-view-menu-{light,dark}`：顶部 `View` 菜单顶部 `VIEW` 升级为大写追踪眉标，`100%` 缩放呈等宽发丝芯片，两道 `<MenuSeparator />` 清晰切分缩放、主题与语言/布局操作，当前主题右侧呈现钴蓝勾选标记。
  - `11-settings-providers-{light,dark}`：`Configured · 4` 与 `Catalog · 88` 转为等宽数字微凹遥测胶囊，搜索框边框在暗色下清晰统一。
  - `12-settings-memory-context-{light,dark}` & `15-settings-archive-{light,dark}`：全站 `[data-variant="search"]` 搜索框静止边框统一升至 `--border`，暗色下层次明确。
  - `14-settings-work-{light,dark}`：`Work -> Available skills` 未勾选复选框在暗色下由近乎隐形升级为清晰银灰描边，与已勾选钴蓝框和谐统一。
  - `16-settings-about-{light,dark}`：`Runtime` 3 列指标卡升级为 `CONNECTION` / `RUNTIME TYPE` / `LOADED TASKS` 大写追踪眉标与 `--border` 列分隔线，与顶部 `DESKTOP WORKSPACE` 视觉一致。
