# 多 Agent 遥测 HUD 诊断浮层、任务错误空态、并行度菜单与权限/专家团概览第十一轮深度对比改进方案（Corvus Satin Round 11）

> 日期：2026-12-11  
> 关联基线：`specs/records/2026-12/2026-12-11-multiagent-corners-round10-audit.md`（Round 10 已提交 `7a3557460`）  
> 设计语言：`Corvus Satin · 羽缎瓷感`（Porcelain Light / Anodized Obsidian Dark，零实时 `backdrop-filter: blur`，单源 CSS Token，同心圆角阶梯）

---

## Recall（原始要求、硬约束与全仓检索）

- **用户原始要求**：「继续排查多agent面板，各种角落，并进行比较的改进。」
- **硬约束（摘自 `AGENTS.md`）**：
  1. 先读取相关代码与真实界面截图，落盘方案后再修改。
  2. 严禁新增、修改或运行任何 UI（User Interface，用户界面）自动化测试；UI 验收必须使用真实可见 GUI（Graphical User Interface，图形用户界面）Chromium（Windows 下 Node.js Playwright 启动 `headless: false`）在浅色与深色双主题下逐张截图人工复核。
  3. 严禁裸色值、严禁 `backdrop-filter: blur(...)`、严禁双源/兼容层；严格通过 `check:css-tokens`、`check:i18n`、`typecheck`、`build`（含 `check:renderer-surface`）。
  4. 仅修改本任务相关文件，严禁触碰无关工作区改动；提交前完整验证，结束后停止隔离后台服务并自动 merge（合并）远端与 push（推送）。
- **本轮新增覆盖与 BEFORE 证据（1440×900 @2x，浅色 Porcelain Light + 深色 Obsidian Dark，共 22 张）**：
  - `01-projects-create-menu-{light,dark}.png`（侧边栏 Projects `+` 创建菜单）
  - `02-missions-board-view-{light,dark}.png`（`Missions -> Board` 看板视图）
  - `03-task-workbench-{light,dark}.png`（多 Agent 任务工作台加载异常态）
  - `04-composer-plus-menu-{light,dark}.png`（输入框 `+` 菜单：附件、`/goal`、`Parallel 5`、`Auto`）
  - `05-hud-activity-popover-{light,dark}.png`（底部遥测 HUD 第 1 弹层：`Session statistics`）
  - `06-hud-usage-popover-{light,dark}.png`（底部遥测 HUD 第 2 弹层：`Token usage`）
  - `07-hud-context-popover-{light,dark}.png`（底部遥测 HUD 第 3 弹层：`Context`）
  - `08-subagent-dock-{light,dark}.png`（项目悬浮摘要卡）
  - `10-settings-approvals-expanded-{light,dark}.png`（`Settings -> General -> Approvals & history` 展开视图）
  - `11-squad-overview-{light,dark}.png`（`Settings -> Installed Expert Squads -> Research Studio -> Overview` 概览页）
  - `12-release-notes-all-versions-{light,dark}.png`（`Settings -> Release notes -> All versions` 版本列表页）
- **全仓检索核实结果**：
  - `conversation.css`（L1827–1861）：`.chat-empty-actions` 缺少 `justify-content: center`，导致任务加载失败态中的 `Retry` 按钮与上方居中图标/文案错位左偏；同时 L1857 `.chat-empty--task .chat-empty-marker .chat-empty-icon` 优先级高于 L1827 `.chat-empty--task-error .chat-empty-marker`，错误地把失败态 `(x)` 图标覆写成了蓝色而非语义红 `var(--bad)`。
  - `floating-status-hud.css`（L180–262、L368–432）：三个遥测浮层（`Session statistics`、`Token usage`、`Context`）的内部分隔线均采用极淡 `--divider-soft`；运行中 Agent 状态（`• 1 running`）、工具名（`read`/`grep`）、活跃模型路由（`anthropic/claude-sonnet-4-5`）缺少轻质胶囊/芯片承托；`Context` 占比条仅 4px 高且图例方块偏方硬。
  - `composer.css`（L624–629、L765–772）：输入框 `+` 菜单中 `/goal` 斜杠命令与多 Agent `Parallel` 并行度数值 `5` 均为裸文字，缺乏快捷键/数值徽章层次。
  - `settings.css`（L20–131）：`Approvals & history` 展开后的 `No permission activity in this project yet.` 使用实线背景盒而非统一的虚线凹槽空态；`Saved approvals` 与 `Operation history` 之间缺少分隔线；路径工具条采用偏淡 `--divider-soft`。
  - `settings.css`（L3077–3152）：专家团 `Overview` 页的 `Project selection` / `Effective selection` 键名颜色偏暗淡，`> Selection and configuration are separate` 折叠说明无卡片承托裸浮于页面底部。

---

## 本轮六项深度对比改进清单（Before vs. After）

| # | 表面 / 区域 | BEFORE 真实问题（浅色 & 深色截图证据） | AFTER 目标方案 | 改动文件 |
| --- | --- | --- | --- | --- |
| 1 | **任务工作台加载错误空态**（`Conversation could not be loaded`） | `Retry` 按钮左偏未居中；失败态 `(x)` 图标被通用规则覆写为蓝色而非语义红 | 为 `.chat-empty-actions` 补充 `justify-content: center`；为 `.chat-empty--task-error .chat-empty-marker` 升级 44×44 红色轻柔底纹方圆徽章，并显式将 `.chat-empty--task-error .chat-empty-marker .chat-empty-icon` 设为 `var(--bad)` | `conversation.css` |
| 2 | **底部遥测 HUD 三个多 Agent 诊断浮层**（`Session statistics` / `Token usage` / `Context`） | 分隔线过淡；`• 1 running`、工具名（`read`/`grep`）、模型名无芯片承托；`Context` 占比条过细（4px）且缺少槽底边框 | 将浮层分隔线升级为 `--border`；`• 1 running` 升为钴蓝柔底胶囊；`Top tool output` 眉标升级为大写追踪字阶且工具名渲染为 6px 凹槽等宽芯片；模型名增加轻凹槽等宽标签；`Context` 进度条加粗至 6px 胶囊槽并改用圆形色点图例 | `floating-status-hud.css` |
| 3 | **输入框 `+` 多 Agent 控制菜单**（`Continuous goal /goal`、`Parallel 5`） | `/goal` 为裸灰文字，`Parallel` 右侧并行度数字 `5` 裸排在 `>` 左侧 | `/goal` 升级为等宽 6px 轻凹槽斜杠命令胶囊；`Parallel` 数值升级为钴蓝柔底圆角数字徽章，多 Agent 并行上限一眼可读 | `composer.css` |
| 4 | **`General -> Approvals & history` 权限审计展开区** | 空态为实线灰框与全仓虚线空态割裂；`Saved approvals` 与 `Operation history` 无分隔线；工具条与展开头紧贴 | 空态升级为 Corvus Satin 虚线凹槽卡（`border: 1px dashed var(--border-strong)`）；`Saved approvals` 增加底部分隔线；路径工具条升级 `--border` 与 `--oc-radius-medium`；触发头与正文保持舒适间距 | `settings.css` |
| 5 | **专家团 `Overview` 概览页与说明折叠器**（`Installed Expert Squads -> Research Studio -> Overview`） | 键名（`Project selection` / `Effective selection`）字色偏淡；`Selection and configuration are separate` 裸浮于底部无卡片承托 | 提升 `dt` 为清晰 `--text-soft` 中等字重，统一 `dd > code` 为 `--border` + `--oc-radius-xs`；将 `.expert-squad-overview-note` 装帧为 Corvus Satin 凹槽折叠卡片并配满宽贴边触发头与展开分隔线 | `settings.css` |
| 6 | **脚本采样清理（辅助）** | Round 11 BEFORE 采集时点击 `Research Studio` 留存指针悬停在 `Package Details` Tab 位置，且 `08` 误点侧栏 | 修正 `scratch/audit-r14.mjs` 指针归位与 `integrity` 卡片 `Open` 精确选择器以便 AFTER 对比更纯净（仅临时 scratch 脚本，不入仓） | `scratch/audit-r14.mjs` |

---

## 验收结果（2026-12-11 真实运行与可见 GUI 复核）

1. **静态检查与构建全绿**：
   - `bun run check:architecture-index`：`architecture-index ok — 20 current documents indexed, every link live`
   - `bun run --cwd packages/overlay check:css-tokens`：`CSS token entry graphs valid: 12017 references across 2 documents; 284 global tokens have an acyclic dependency graph; 61 application stylesheets and 454 application TS/TSX files conform to the bounded design-language roles`
   - `bun run --cwd packages/overlay check:i18n`：`check:i18n ok (2 locales, 3708 top-level keys)`
   - `bun run --cwd packages/overlay typecheck`：退出码 0
   - `bun run --cwd packages/overlay build`：`vite build` 与 `check:renderer-surface` 均通过（退出码 0）
2. **真实可见 GUI 浅色 & 深色双主题对比核验（1440×900 @2x，Node.js Playwright `headless: false`）**：
   - 全部 7 组目标表面（共 14 张浅色 Porcelain Light 与深色 Obsidian Dark AFTER 截图：`03-task-workbench`、`04-composer-plus-menu`、`05-hud-activity-popover`、`06-hud-usage-popover`、`07-hud-context-popover`、`10-settings-approvals-expanded`、`11-squad-overview`）均已逐张人工视觉复核确认：
     - 任务加载异常态恢复居中 44×44 红色语义方圆图标与居中 `Retry` 按钮；
     - 底部遥测 HUD 三个诊断浮层呈现钴蓝运行胶囊、大写追踪眉标、6px 等宽工具芯片与模型标签、7px 凹槽进度条与圆形图例；
     - 输入框 `+` 菜单清晰呈现等宽 `[/goal]` 命令胶囊与钴蓝 `[5]` 并行度徽章；
     - `Approvals & history` 展开区统一虚线凹槽空态、分区分隔线与项目路径条；
     - 专家团 `Overview` 键名清晰，底部说明折叠器装帧为凹槽卡片。
