# 全局命令面板、多 Agent 工具能力芯片、项目菜单与深层设置角落第十轮深度对比改进方案（Corvus Satin Round 10）

> 日期：2026-12-11  
> 关联基线：`specs/records/2026-12/2026-12-11-multiagent-corners-round9-audit.md`（Round 9 已提交 `24343f4f9`）  
> 设计语言：`Corvus Satin · 羽缎瓷感`（Porcelain Light / Anodized Obsidian Dark，零实时 `backdrop-filter: blur`，单源 CSS Token，同心圆角阶梯）

---

## Recall（原始要求、硬约束与全仓检索）

- **用户原始要求**：「继续排查多agent面板，各种角落，并进行比较的改进。」
- **硬约束（摘自 `AGENTS.md`）**：
  1. 先读取相关代码与真实界面截图，落盘方案后再修改。
  2. 严禁新增、修改或运行任何 UI（User Interface，用户界面）自动化测试；UI 验收必须使用真实可见 GUI（Graphical User Interface，图形用户界面）Chromium（通过 Windows 下的 Node.js Playwright 启动 `headless: false`）在浅色与深色双主题下逐张截图人工复核。
  3. 严禁裸色值、严禁 `backdrop-filter: blur(...)`、严禁双源/兼容层；严格通过 `check:css-tokens`、`check:i18n`、`typecheck`、`build`（含 `check:renderer-surface`）。
  4. 仅修改本任务相关文件，严禁触碰无关工作区改动；提交前完整验证，结束后停止隔离后台服务并自动 merge（合并）远端与 push（推送）。
- **本轮新增覆盖与 BEFORE 证据（1440×900 @2x，浅色 Porcelain Light + 深色 Obsidian Dark，共 22 张）**：
  - `01-global-search-dialog-{light,dark}.png`（全局搜索 / 命令面板 `CommandPalette`）
  - `02-mailbox-panel-{light,dark}.png`（多 Agent 邮箱面板 `MailboxPanel`）
  - `03-projects-organize-menu-{light,dark}.png`（侧边栏 Projects `...` 布局与排序菜单）
  - `06-composer-mode-popover-{light,dark}.png`（输入框 `Work · Chat` 对话上下文浮层）
  - `07-composer-permission-popover-{light,dark}.png`（输入框 `Full access` 权限切换菜单）
  - `09-settings-network-{light,dark}.png`（`Settings -> Network` 连接与代理配置页）
  - `10-settings-chat-expanded-{light,dark}.png`（`Settings -> Chat` 展开 `Built-in tools (40)` 与展开首个技能详情）
  - `11-settings-memory-context-{light,dark}.png`（`Settings -> Memory & Context` 共享记忆与笔记页）
  - `12-settings-archive-{light,dark}.png`（`Settings -> Archive` 归档工作列表页）
  - `13-settings-release-notes-{light,dark}.png`（`Settings -> Release notes` 更新日志页）
  - `14-about-technical-expanded-{light,dark}.png`（`Settings -> About -> Technical details` 展开视图）
- **全仓检索核实结果**：
  - `settings.css`（L4695–4721）`.s-reference-list` 通过 `li:not(:last-child)::after { content: "·" }` 把 `Chat` / `Work` 的 40 个内置工具拼成 8 行纯文本流；`.conversation-capability-tools-disclosure`（L3969–3988）外层带 `padding-inline: var(--ui-gap-xl)` 导致触发头 hover 未贴边。
  - `cmdk.css`（L165、L181、L213–227、L407–417）全局命令面板的顶/底分隔线为 `5.5%` `--divider-soft`，页脚 `↑↓ / ↵ / Esc` 与右侧 `Ctrl+1/N/O/,` 快捷键未对齐 Round 9 的苹果 6px 立体键帽视觉契约。
  - `work-ledger.css`（L56–95）`.work-ledger-toolbar-menu` 两个分组（`Layout` 与 `Sort by`）之间无分隔线、分组标题样式与菜单项接近且选中态对勾为弱灰（`--text-muted`）。
  - `settings.css`（L376–389、L2429–2437）`#aboutRuntimeGrid` 沿用通用 `.s-row-value { text-align: start }` 导致 `Core / Server / Server PID / Directory` 数值悬浮在卡片偏左中段而非右对齐等宽呈现。
  - `settings.css`（L4770–4785）`.network-panel .s-row:has(.oc-text-field) + .s-row:has(.oc-text-field)` 仍遗留废弃的 `box-shadow: none` 而非 `border-top: 0`，导致 `Server URL / Username / Password` 输入行之间出现多余横线，而底部操作行上方分隔线反而过淡。
  - `settings.css`（L4753–4764）+ `MemoryPanel.tsx`（L458、L514）中 `Project MEMORY.MD` 虚线边框极淡，而 `Notes and facts` 列表空态 `.knowledge-list > .s-empty` 因与搜索栏同级而未命中 `:only-child` 虚线凹槽样式，裸浮于白卡之中。
  - `ArchivePanel.tsx`（L737–747）+ `settings.css`（L4507–4520）中归档行元信息把类型（`Work`）、项目名（`opencorvus`）与归档时间以纯空白平铺，缺少清晰视觉层级。

---

## 本轮七项深度对比改进清单（Before vs. After）

| # | 表面 / 区域 | BEFORE 真实问题（浅色 & 深色截图证据） | AFTER 目标方案 | 改动文件 |
| --- | --- | --- | --- | --- |
| 1 | **`Chat / Work` 内置工具展开面板与技能详情**（`Built-in tools (40)`） | 40 个内置工具以 `·` 拼接成 8 行密集文字墙；折叠卡外层内边距导致 hover 不贴边；展开技能说明缺少视觉引导 | 将 `.s-reference-list` 升级为可全选复制的等宽工具芯片网格（去 `·`，改为 `6px` 凹槽芯片）；将 `.conversation-capability-tools-disclosure` 内边距下沉至 trigger/content 使 hover 满宽贴边；为展开技能说明增加左细线引导与内边距 | `settings.css` |
| 2 | **全局搜索 / 命令面板**（`CommandPalette`） | 搜索头与页脚分隔线极淡；底部 `↑↓ / ↵ / Esc` 与右侧 `Ctrl+1/N/O/,` 快捷键缺少立体键帽质感 | 顶/底分隔线升级为 `--border`；`.cmdk-hint-key` 与 `.cmdk-item-shortcut` 统一为苹果 6px（`--oc-radius-xs`）立体键帽（`1px solid var(--border-strong)` + 底部 1px 键帽厚度阴影） | `cmdk.css` |
| 3 | **侧边栏项目整理与排序菜单**（`Projects ...`） | `Layout` 与 `Sort by` 分组间无分隔线，组标题与菜单项字阶趋同，选中态对勾灰暗 | 分组间增加 `--border` 顶分隔线与留白；组标题升级为大写追踪眉标（`caption` + `strong` + `uppercase`）；选中项文字升至 `--text-strong` 并将对勾点亮为钴蓝 `--accent-fg` | `work-ledger.css` |
| 4 | **关于页技术详情展开表格**（`About -> Technical details`） | `Core / Server / Server PID / Directory` 数值悬浮于卡片偏左中段且非等宽字体，与专家团 `Package Details` 不一致 | 为 `#aboutRuntimeGrid` 定制 `max-content minmax(0, 1fr)` 两列布局并将 `.s-row-value` 设为右对齐等宽字体（`--mono`） | `settings.css` |
| 5 | **网络设置表单卡片**（`Network -> Connection & Proxy`） | 底部操作栏（`Save` / `Test Delete Save`）上方使用极淡 `5.5%` `inset box-shadow`，与输入区缺少清晰层次分割 | 保持相邻输入框无分隔线（`box-shadow: none; border-top: 0`），并为输入框与操作栏交界处改用单一清晰的 `border-top: 1px solid var(--border)` 与舒适顶部内边距 | `settings.css` |
| 6 | **记忆与上下文空态统一**（`Memory & Context`） | `Project MEMORY.MD` 虚线边框偏淡，`Notes and facts` 空态文字裸浮于白卡中，两处空态材质割裂 | 统一强化 `.s-group-body` 空态虚线框边界为 `--border-strong` + 轻凹槽底色，并为 `.memory-panel .knowledge-list > .s-empty` 赋予一致的虚线凹槽空态卡 | `settings.css` |
| 7 | **归档工作列表元信息**（`Archive`） | `Work`、`opencorvus` 与归档时间仅以空白相邻，类型与项目归属难以一眼区分 | 为 `kindLabel(row)` 添加 `.archive-row-kind` 类并渲染为紧凑凹槽胶囊标签；项目名提升对比度为 `--text` 中等字重，元信息行居中对齐 | `ArchivePanel.tsx`、`settings.css` |

---

## 验收结果（2026-12-11 真实运行与可见 GUI 复核）

1. **静态检查与构建全绿**：
   - `bun run check:architecture-index`：`architecture-index ok — 20 current documents indexed, every link live`
   - `bun run --cwd packages/overlay check:css-tokens`：`CSS token entry graphs valid: 11948 references across 2 documents; 284 global tokens have an acyclic dependency graph; 61 application stylesheets and 454 application TS/TSX files conform to the bounded design-language roles`
   - `bun run --cwd packages/overlay check:i18n`：`check:i18n ok (2 locales, 3708 top-level keys)`
   - `bun run --cwd packages/overlay typecheck`：退出码 0
   - `bun run --cwd packages/overlay build`：`vite build` 与 `check:renderer-surface` 均通过（退出码 0）
2. **真实可见 GUI 浅色 & 深色双主题对比核验（1440×900 @2x，Node.js Playwright `headless: false`）**：
   - 全部 7 组改造表面（共 16 张浅色 Porcelain Light 与深色 Obsidian Dark AFTER 截图，含二次复核修正后的 `09-settings-network-fixed-{light,dark}.png`）均已逐张人工视觉复核确认：
     - `Chat / Work` 的 `Built-in tools (40)` 升级为清爽可复制的等宽工具芯片网格，触发头 hover 贴边，展开技能说明具左细线引导；
     - `Global Search` 命令面板顶/底分隔线清晰，`Ctrl+1/N/O/,` 与 `↑↓ / ↵ / Esc` 统一为苹果 6px 立体键帽；
     - 侧边栏 `Projects ...` 菜单呈现 `LAYOUT` / `SORT BY` 大写眉标、分组分隔线、粗体当前态与钴蓝对勾；
     - `About -> Technical details` 展开键值（`Core / Server / Server PID / Directory`）呈右对齐等宽对齐；
     - `Network` 卡片二次复核确认相邻输入框间无杂线（`box-shadow: none; border-top: 0`）、底部操作栏上方具单一清晰 `--border` 分隔线；
     - `Memory & Context` 两处空态统一为虚线凹槽卡面；
     - `Archive` 归档行展示紧凑 `[Work]` 类型胶囊、清晰项目名与居中时间戳。
