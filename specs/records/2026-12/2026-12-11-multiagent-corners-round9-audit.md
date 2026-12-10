# 多 Agent 专家能力栅格、持续目标弹层、全仓表单与次级角落第九轮深度对比改进方案（Corvus Satin Round 9）

> 日期：2026-12-11  
> 关联基线：`specs/records/2026-12/2026-12-11-multiagent-corners-round8-audit.md`（Round 8 已提交 `6fa358482`）  
> 设计语言：`Corvus Satin · 羽缎瓷感`（Porcelain Light / Anodized Obsidian Dark，零实时 `backdrop-filter: blur`，单源 CSS Token，同心圆角阶梯）

---

## Recall（原始要求、硬约束与全仓检索）

- **用户原始要求**：「继续排查多agent面板，各种角落，并进行比较的改进。」
- **硬约束（摘自 `AGENTS.md`）**：
  1. 先读取相关代码与真实界面截图，落盘方案后再修改。
  2. 严禁新增、修改或运行任何 UI（User Interface，用户界面）自动化测试；UI 验收只能通过真实可见 GUI（Graphical User Interface，图形用户界面）Chromium（通过 Windows 下的 Node.js Playwright 启动 `headless: false`）逐页查看浅色/深色对比截图。
  3. 严禁裸色值、严禁 `backdrop-filter: blur(...)`、严禁双源/兼容层；所有新增变量必须有 CSS 声明以通过 `check:css-tokens`；国际化改动必须双语同步并通过 `check:i18n`。
  4. 仅修改本任务相关文件，严禁触碰无关工作区改动（如 `markdown.css` 等并行会话改动）；提交前完整通过检查与真实视觉复核，结束后清理隔离后台服务并自动 merge（合并）远端与 push（推送）。
- **本轮排查覆盖与 BEFORE 证据（1440×900 @2x，浅色 Porcelain Light + 深色 Obsidian Dark）**：
  - `01-new-chat-home-{light,dark}.png`（新对话首页引导与建议胶囊）
  - `02-sidebar-more-menu-{light,dark}.png`（左侧边栏 `... More` 弹出菜单）
  - `03-continuous-goal-dialog-{light,dark}.png` 与 `03b-continuous-goal-budgets-{light,dark}.png`（多 Agent 持续目标创建弹层 + 展开预算限制面板）
  - `04-right-dock-browser-{light,dark}.png`（右侧停靠栏 Browser 预览地址栏与空态）
  - `05-squad-agent-expanded-{light,dark}.png`（多 Agent `Installed Expert Squads -> Research Studio -> Agents & Capabilities` 展开专家三列能力栅格）
  - `06-squad-package-actions-menu-{light,dark}.png`（专家团包操作菜单）
  - `07-providers-add-custom-{light,dark}.png`（`Providers -> + Add` 自定义服务商表单）
  - `08-channel-edit-slack-{light,dark}.png`（`Channel -> Edit Slack` 渠道配置弹层）
  - `11-about-shortcuts-expanded-{light,dark}.png`（`About -> Keyboard Shortcuts` 快捷键展开视图）
  - `12-settings-general-{light,dark}.png`（`Settings -> General` 常规设置页）
- **全仓检索核实结果**：
  - `ExpertSquadPanel.tsx`（L181–216）`AgentCapabilityGroup` 未区分空态与有项态；`settings.css`（L3609–3697）`.expert-squad-capability-group` 与 `.expert-squad-capability-count` 对 `0` 项与有项使用相同实线背景与高反差计数圆圈。
  - `ContinuousGoalControl.tsx`（L681–705、L870–948）中 `About goals` 使用 `variant="outline"` 与 `Close` 视觉竞争；`.continuous-goal__budget-options` 折叠器无卡片承托，展开后两个数字输入与三段提示悬浮于对话框底面。
  - `ProvidersPanel.tsx`（L1633–1661）中 `<div class="provider-model-field-head">` 仅包裹了 `Discover models` 按钮且位于 `Models` 标签与说明文字下方，导致左侧留出整行空白；`Advanced` 折叠器（`variant="surface"`）因 `disclosure.css` L28–33 的 `border: 0; background: transparent` 而无边框悬浮；`.provider-form-actions` 缺少顶部分隔线。
  - `ChannelsPanel.tsx`（L731–766）中 `.channel-boolean-field`（`Enable Slack`）无容器承托；全仓 `.oc-text-field__input` / `.oc-text-field__textarea`（`text-field.css` L35）及 `.dialog-form > .dialog-header` / `.dialog-actions`（`dialog.css` L130、L163）使用 `5.5%` 透明度的 `--divider-soft`，导致在瓷白弹层中输入框轮廓与弹层顶/底分隔线几乎隐形。
  - `BrowserPreviewPanel.tsx`（L1631）+ `en-US.json`（L2316–2317）占位符 `"Enter a URL to open in your browser"` 过长且采用等宽字体，在默认 360px 侧栏宽度下被硬截断为 `"Enter a URL to open in yo"`。
  - `ConfigDialogHost.tsx`（L661–673）中快捷键行将 `<kbd>` 放于 `title`（左侧）、动作名称放于 `actions`（右侧），与主流桌面设置（动作左对齐、键帽右对齐）相反；且 `settings.css`（L2446）给 `<kbd>` 设了 `--oc-radius-soft`（10px），在 20px 高键帽上退化为纯白椭圆形胶囊。
  - `conversation.css`（L245–263）中首页建议胶囊 `.chat-home-suggestion.oc-button` 默认 `border: 1px solid transparent; background: var(--surface-inset)`，在浅色下为无边框灰块、在深色下几乎融入画布，与上方瓷感 `Set a continuous goal` 胶囊材质不统一。

---

## 本轮七项深度对比改进清单（Before vs. After）

| # | 表面 / 区域 | BEFORE 真实问题（浅色 & 深色截图证据） | AFTER 目标方案 | 改动文件 |
| --- | --- | --- | --- | --- |
| 1 | **多 Agent 专家团展开能力三列栅格**（`Installed Expert Squads -> Agents & Capabilities`） | 空列（`Squad Tool 0` / `Squad MCP 0`）与有项列（`Squad Skill 1`）视觉权重完全一致；计数圆圈不分空/满；能力条目（`research-studio/...` + `Package`）为无结构纯文本换行 | 为空列标记 `data-empty="true"`：空列退为虚线轻凹槽（`border-style: dashed` + 柔和计数），有项列升为瓷感卡面 + 钴蓝点缀图标/计数胶囊；每条能力渲染为内嵌微卡片 + 来源胶囊标签（`Package` / `Built-in` / `Default`） | `ExpertSquadPanel.tsx`、`settings.css` |
| 2 | **多 Agent 持续目标弹层**（`Create a continuous goal` 折叠与展开态） | `Budgets and limits` 折叠器无承托边框，展开后输入与提示散落于底面；`No limit` 摘要文字孤悬右侧；页脚 `About goals` 实框按钮与 `Close` 视觉抢主次 | 为 `.continuous-goal__budget-options` 增加 Corvus Satin 凹槽卡片边框、展开分隔线与内部间距；`No limit` 升级为紧凑微胶囊；页脚 `About goals` 改为 `variant="ghost"` 柔和引导按钮；范围卡边框升级为 `--border` | `ContinuousGoalControl.tsx`、`continuous-goal.css` |
| 3 | **自定义服务商添加表单**（`Providers -> + Add`） | `Discover models` 独占说明文字下方空白右半行；`Advanced · Provider ID: auto` 无边框悬浮；底部 `Cancel / Add provider` 缺少顶部分隔线 | 将 `<TextField.Label>`（`Models`）与 `Discover models` 按钮并排置于 `.provider-model-field-head` 首行左右两端，下方紧跟说明与多行输入；为 `.provider-advanced-fields` 增加凹槽卡片框与等宽 ID 胶囊；`.provider-form-actions` 增加 `border-top` 分隔线 | `ProvidersPanel.tsx`、`settings.css` |
| 4 | **渠道配置弹层 & 全仓弹层表单输入/分隔线**（`Channel -> Edit Slack` 及所有标准弹层） | `Enable Slack` 开关无行容器悬浮在输入框上方；全仓 `TextField` 输入框与弹层 header/footer 使用 `5.5%` 极淡 `--divider-soft`，浅色弹层中近乎无框 | 为 `.channel-boolean-field` 增加凹槽设置行容器与上方教程卡片对齐；将 `text-field.css` 默认输入边框及 `dialog.css` 顶/底分隔线升级为 crisp `var(--border)`（悬停 `var(--border-hover)`），同步提升所有弹层与表单精致度 | `settings.css`、`text-field.css`、`dialog.css` |
| 5 | **右侧栏 Browser 预览地址栏** | 占位符 `"Enter a URL to open in your browser"` 等宽过长，在默认停靠宽度下被硬截断为 `"Enter a URL to open in yo"` | 精简 `en-US.json` / `zh-CN.json` 地址栏占位文案为清晰短语（`"Enter a URL..."` / `"输入网址..."`），并为 `::placeholder` 使用比例 UI 字体 `var(--font)` 与 `text-overflow: ellipsis`，彻底消除截断 | `en-US.json`、`zh-CN.json`、`inspector.css` |
| 6 | **关于页快捷键面板**（`Settings -> About -> Keyboard Shortcuts`） | `<kbd>` 在左、动作描述在右与系统习惯相反；10px 圆角让 `<kbd>` 退化为纯白椭圆胶囊；折叠器左右留白导致 hover 灰条未贴边 | 调整 `SettingsRow` 为动作名居左、`<kbd>` 键帽居右；将 `<kbd>` 改回 6px（`--oc-radius-xs`）真实苹果立体键帽（`1px solid var(--border-strong)` + 底部 1px 键帽厚度阴影）；将 `.about-disclosure` 内边距下移至 trigger/content 使 hover 满宽贴边 | `ConfigDialogHost.tsx`、`settings.css` |
| 7 | **新对话首页建议胶囊**（`New chat` Home） | 首页 4 个建议胶囊默认无边框灰块（深色下几近融入画布），与上方 `Set a continuous goal` 瓷感胶囊材质割裂 | 统一 `.chat-home-suggestion.oc-button` 默认态为 `--surface-satin` + `1px solid var(--border)` + `--shadow-pill`，悬停态强化 `--border-hover` 与清晰图标高亮 | `conversation.css` |

---

## 验收结果（2026-12-11 真实运行与可见 GUI 复核）

1. **静态检查与构建全绿**：
   - `bun run check:architecture-index`：`architecture-index ok — 20 current documents indexed, every link live`
   - `bun run --cwd packages/overlay check:css-tokens`：`CSS token entry graphs valid: 11901 references across 2 documents; 284 global tokens have an acyclic dependency graph; 61 application stylesheets and 454 application TS/TSX files conform to the bounded design-language roles`
   - `bun run --cwd packages/overlay check:i18n`：`check:i18n ok (2 locales, 3706 top-level keys)`
   - `bun run --cwd packages/overlay typecheck`：退出码 0
   - `bun run --cwd packages/overlay build`：`vite build` 与 `check:renderer-surface` 均通过（退出码 0）
2. **真实可见 GUI 浅色 & 深色双主题对比核验（1440×900 @2x，Node.js Playwright `headless: false`）**：
   - 全部 8 组目标表面（共 16 张浅色 Porcelain Light 与深色 Obsidian Dark AFTER 截图：`01-new-chat-home`、`03-continuous-goal-dialog`、`03b-continuous-goal-budgets`、`04-right-dock-browser`、`05-squad-agent-expanded`、`07-providers-add-custom`、`08-channel-edit-slack`、`11-about-shortcuts-expanded`）均已逐张人工视觉复核确认：
     - `Installed Expert Squads -> Agents & Capabilities` 展开态空列虚线凹槽与有项列瓷感卡面/钴蓝计数胶囊层次清晰，能力条目芯片与来源胶囊规整；
     - `Create a continuous goal` 折叠/展开态预算限制卡片、`No limit` 胶囊、`About goals` 柔和按钮与弹层顶底分隔线清晰利落；
     - `Providers -> + Add` 的 `Models` 标签与 `Discover models` 按钮同基线对齐，`Advanced` 凹槽卡片与底部操作分隔线完整；
     - `Channel -> Edit Slack` 的 `Enable Slack` 行容器与教程卡一致，全仓输入框边框与弹层顶底分隔线清晰锐利；
     - 右侧栏 `Browser` 地址栏占位符 `Enter a URL...` 无截断，比例字体舒适；
     - `About -> Keyboard Shortcuts` 动作名左对齐、苹果 6px 立体 `<kbd>` 键帽右对齐，展开头 hover 贴边无残隙；
     - 新对话首页 4 枚建议胶囊与上方 `Set a continuous goal` 材质在浅/深双主题下完全统一。
