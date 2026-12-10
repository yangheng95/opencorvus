# 多 Agent 扩展面板与全仓角落深度排查及第五轮对比改进方案（Corvus Satin Round 5）

## Recall

### 用户原始要求
- 继续排查多 Agent 面板与 Overlay UI（User Interface，用户界面）各类角落，并进行有据可依的对比改进（Before vs After）。

### 核心硬约束（遵循 `AGENTS.md`）
- 严禁新增、修改、更新或运行任何 UI 自动化测试；UI 验收必须基于隔离服务与可见 GUI（Graphical User Interface，图形用户界面）Chromium（Node.js 启动 Playwright，`headless: false`）在 **Porcelain Light** 与 **Obsidian Dark** 双主题下逐页截图并人工对比复核。
- 严格通过 `packages/overlay` 语义设计 Token（令牌）门禁（`check:css-tokens`）、多语言门禁（`check:i18n`）、`typecheck`、`build`（含 `check:renderer-surface`）与 `check:architecture-index`，保持全仓零原始色值与零实时 `backdrop-filter: blur(...)`。
- 所有文案沿用既有国际化键（`t(...)`），不改动并行任务的无关工作区改动；提交后自动拉取合并并推送至 `origin/main`。

### 改造前（Before）实拍取证与对比问题清单

基于隔离服务 `http://127.0.0.1:14797/ui` 可见 Chromium 窗口采集的 21 组双主题基线截图（`audit-r8-before/01` 至 `21`）及源码审计，定位以下 **7 项高影响视觉与交互短板**：

| # | 位置与组件 | 改造前（Before）实拍现象 | 根因定位 | 改造后（After）目标 |
| --- | --- | --- | --- | --- |
| 1 | **底部多 Agent 遥测弹层（Floating Status HUD）**<br>`FloatingStatusHud.tsx` + `floating-status-hud.css` | `Token usage` 弹层打开时，左下角 `Session` 范围按钮出现粗黑/纯白浏览器默认焦点椭圆框；`Session statistics` 中 `Agents · 1 running` 为平淡黑字 | `.oc-stat-dialog__scope-btn` 与 `__link` 缺少自定义 `:focus-visible` 焦点环；运行中代理计数缺少语义高亮与实时点 | 移除原生粗黑焦点框，改用羽缎 `var(--accent-ring)`；范围切换升级为微胶囊轨道 + 悬浮选中态；运行中代理数以钴蓝语义色与实时状态点呈现 |
| 2 | **右侧子代理转录头像与展开工具轨迹**<br>`SubagentConversationPanel.tsx` + `CardParts.tsx` + `messages.css` + `inspector.css` | 右侧打开 `build` 后，顶栏下拉器头像为暖陶色，20px 下方转录标题头像却呈冷灰；折叠条 `1 running` 与展开项 `Active` 全为灰字；展开后的多步工具调用裸浮无卡片边界，运行中命令行（`$ bun run ...`）缺少内嵌代码框 | `SubagentConversationScroll` 未透传 `--card-stage`；`CardParts.tsx` 缺少 `data-status="running"` / `data-status={display().status}`；`messages.css` 展开体仅靠左侧 `1.5px` 竖线分隔 | 转录区头像继承对应专家 `--card-stage` 色调；`1 running` 与展开项 `Active` 呈现钴蓝语义胶囊；展开的每个工具步骤独立封装为圆角羽缎子卡（运行中带微光强调边框），命令行包裹统一 `--surface-inset` 瓷感代码框 |
| 3 | **右侧停靠栏交付物面板（Deliverables）**<br>`ProjectDeliveries.tsx` + `conversation.css` | 交付物行（如交互式图表）裸浮在纯白背景上，仅有细小图标与文字，缺乏与 `All agents` 列表一致的卡片层级与点击反馈 | `.project-delivery-row` 与 `.project-delivery-open` 仅有透明 `ghost` 按钮，无圆角表面边框与图标方砖 | 升级为与右侧代理列表一致的羽缎圆角交互卡片（`--surface-satin` + `--divider-soft` + 顶部高光边）配 `32×32` 淡蓝图标方砖与柔和悬停反馈 |
| 4 | **命令面板（`Ctrl+K`）与对话内查找（`Ctrl+F`）**<br>`ComboboxControl.tsx` + `CommandPalette.tsx` + `ConversationSearchDialog.tsx` + `cmdk.css` | 两个搜索弹层的输入区均缺少前置放大镜图标，`Find in conversation` 输入区如裸线文本框，空态与底栏间距偏紧；命令面板多行记录图标偏高 | `ComboboxControl` 仅在 `presentation="popup"` 时渲染搜索图标，内联模式遗漏前置图标与统一样式 | 扩展 `ComboboxControl` 支持 `leadingIcon="search"`，统一两处搜索框为带放大镜图标的现代搜索栏；命令项图标封装为居中柔底徽标，优化对话查找空态与底栏留白 |
| 5 | **定时任务（Scheduled tasks）建议卡片与空态**<br>`automations.css` | `Daily brief`、`Weekly review`、`Follow-up monitor` 三张带阴影的 `14px` 圆角卡片仅间隔 `6px`，视觉上边角挤压碰撞；上方 `No scheduled tasks` 为孤立灰字 | `.automation-suggestions` `gap: var(--ui-gap-sm)`（6px）小于卡片投影外扩，且建议图标无容器；`.automations-list > .s-empty` 缺少承托面板 | 建议列表间距提升至 `var(--ui-gap-md)` / `var(--ui-gap-lg)` 并为图标配 `34×34` 瓷感柔底方砖；空态升级为轻柔虚线圆角承托卡片 |
| 6 | **技能库（Skill Library）搜索卡片幽灵投影**<br>`settings.css` | `Skill Market` 下方 `Find a Skill` 区域缺失四周 `1px` 边框，却叠加底部阴影，暗色与浅色下均显突兀 | `settings.css:1952-1965` 先清空 `border`/`background`/`border-radius`，随后仅给 `.skill-market-group > .s-group-body` 加了 `box-shadow: var(--shadow-canvas)` | 补齐标准羽缎卡片边界、圆角与表面色（`--border` + `--oc-radius-large` + `--surface-satin` + `--shadow`），与 `Installed skills` 与 `Squad Market` 统一 |
| 7 | **浏览器预览工具栏与任务面板细节收口**<br>`inspector.css` | `.browser-preview-browser-controls` 仍残留旧式 `inset 0 1px 2px` 内阴影；`.task-scope-panel__content` 残留透明 `border-left: 2px` 占位 | 历史样式未随羽缎细边语言收敛 | 将浏览器预览控制胶囊升级为 `--surface-inset` + `1px solid var(--border)` 羽缎细边并清理冗余 `border-left` |

---

## 验证计划

1. 运行 `bun run --cwd packages/overlay check:css-tokens`、`check:i18n`、`typecheck`、`build`（含 `check:renderer-surface`）与 `bun run check:architecture-index`。
2. 重启隔离服务 `http://127.0.0.1:14797/ui`，在 **Porcelain Light** 与 **Obsidian Dark** 双主题下经可见 Chromium 窗口重新采集「改造后（After）」截图（覆盖上述 7 项全部页面与弹层）。
3. 逐张人工视觉对比 Before vs After 截图，发现任何细节瑕疵即时修补并重截确认。
4. 仅暂存本轮改动文件提交并推送至 `origin/main`。

---

## 实测验收结果（After）

- **静态与构建门禁**：
  - `bun run check:architecture-index` 通过（20 份当前架构文档全部有效）。
  - `bun run --cwd packages/overlay check:css-tokens` 通过（11,627 处令牌引用、61 份样式表与 453 份 TS/TSX 全部符合设计语言约束，零原始色值与零 `backdrop-filter: blur(...)`）。
  - `bun run --cwd packages/overlay check:i18n` 通过（2 个语言包，3,705 个顶层键）。
  - `bun run --cwd packages/overlay typecheck` 与 `bun run --cwd packages/overlay build`（含 `check:renderer-surface`）通过。
- **可见 GUI 双主题对比复核（Porcelain Light + Obsidian Dark）**：
  - 隔离服务 `http://127.0.0.1:14797/ui` 经 Node.js Playwright 可见 Chromium 窗口（`headless: false`）在浅/暗双主题下复采全套改造后截图（`audit-r8-after/01..19`），并逐张对照基线人工复核。
  - 已视觉确认：`Token usage` 弹层原生粗黑/白焦点框完全消除，范围切换呈羽缎胶囊轨道，`Agents · 1 running` 显示钴蓝状态点；右侧子代理转录头像与顶栏选择器阶段色一致，展开工具轨迹呈独立圆角卡片、运行中 `Active` 胶囊与内嵌命令行代码框；`Deliverables` 升级为带图标方砖的羽缎行卡片；`Ctrl+K` 与 `Ctrl+F` 均补齐前置放大镜图标与居中徽标；`Scheduled tasks` 建议卡间距充裕无碰撞且空态成块；`Skill Library` 搜索卡片补齐完整细边与圆角。

