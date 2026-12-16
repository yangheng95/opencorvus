# 模型服务商设置页（`ProvidersPanel`）视觉层级与美感重构方案

> 日期：2026-12-17
> 范围：`packages/overlay/src/components/settings/ProvidersPanel.tsx`、`packages/overlay/src/styles/primitives/disclosure.css`、`packages/overlay/src/styles/surfaces/settings.css`

## Recall

- **用户原始要求**：
  - 上传当前「设置 → 模型服务商」页面截图并要求：「修复这个界面的美感」。
- **验收指标**：
  1. 彻底消除顶部项目作用域折叠栏（`SettingsProjectScope`）获焦时出现的 0px 直角纯黑线框，使其具备克制的圆角胶囊形态与柔和焦点环。
  2. 重构顶部 `.provider-command` 控制区为三层精密排版（作用域与统计一行齐平 + 全宽说明正文 + 搜索框与四项操作按钮等高单轨工具栏 + 11px 统一底注行），消除按钮悬空错位、描述挤成窄栏及 13px 孤立扫描时间戳层级倒挂问题。
  3. 消除 `本地环境自动发现` / `自定义模型服务商` / `可用模型服务商` 分组头与卡片边框之间的冗余双线；将列表容器改为全宽无内侧死白边距的圆角画廊表面，悬停态全宽贴边。
  4. 解决每行状态徽章与模型数随右侧可变宽按钮剧烈左右锯齿错位、以及摘要与按钮顶部对齐导致的 5.5px 纵向中心错位问题：将状态徽章内联至标题行，来源/模型数/认证方式统一为 `12px` 次级字号并加 `·` 语义分隔符，右侧动作区严格垂直居中贴右对齐。
  5. 统一服务商单字母徽标（`34px` 圆角方标 + 语义色阶，补全 `activatable` 的 `--info` 色阶）、按钮圆角与横向留白及浅色/深色主题下轮廓按钮边框清晰度。
  6. 全部通过 `packages/overlay` 令牌检查（`check:css-tokens`）、国际化检查（`check:i18n`）、类型检查（`typecheck`）与构建（`build`），并在真实开发服务 + 可见 GUI（Graphical User Interface，图形用户界面）浏览器中实拍浅色/深色 × 中文/英文页面截图人工视觉复核确认。
- **硬约束**：
  - 遵守 `AGENTS.md` 全部规范：单一事实源、不保留兼容壳、不修改或运行任何 UI（User Interface，用户界面）自动化测试、不触碰工作区中无关修改（如 `QueueDock` 及其 `i18n` 改动）。
  - 严守 `design-language.css` 令牌阶梯（字号、行高、间距、圆角、透明度与时长全部经由规范变量），不引入孤立字面量像素值或破坏浅/深色对称令牌。
  - 所有产品界面保持现有完整中英文国际化文案与全部键盘导航（`↑↓`、`PgUp/PgDn`、`Enter`、`Esc`）及无障碍语义。
- **已读资料与全仓搜索结果**：
  - 已读 `packages/overlay/src/components/settings/ProvidersPanel.tsx`、`SettingsProjectScope.tsx`、`layout.tsx`、`ConfigDialogHost.tsx`、`components/ui/{Badge,Button,Disclosure}.tsx`、`styles/primitives/{disclosure,button,badge,text-field}.css`、`styles/surfaces/{settings,dialog,conn-banner}.css`、`styles/tokens/design-language.css`、`styles/cascade/{base,light,dark}.css`、`script/check-css-token-usage.ts`。
  - 已读历史设计决策 `specs/records/2026-12/2026-12-12-premium-ui-website-github-overhaul.md`（Corvus Satin / Architectural Gallery White & Carbon Matte 极简去线框化设计语言）与 `specs/records/2026-12/2026-12-16-local-auth-apikey-model-auto-discovery.md`。
  - 全仓确认 `packages/overlay/test/` 不存在 `ProvidersPanel` 相关 UI 自动化测试；`packages/overlay/src/i18n/{en-US,zh-CN}.json` 已有全部所需键位，本次无需修改国际化字典文件，避免与工作区并行改动冲突。

---

## 一、问题深度与影响面分析

### 1.1 可观察视觉缺陷与根因映射

| 视觉问题 | 可观察现象 | CSS / DOM 直接根因 |
| --- | --- | --- |
| **1. 顶部作用域黑框刺眼且左缘缩进** | `> 当前项目: preflight-probe · D:/...` 外围套着直角纯黑线框，且 `>` 相对页面标题左缩进 6px | `disclosure.css` 中 `.oc-disclosure__trigger` 继承 `plain` 变体 `0px` 圆角，且 `:focus-visible` 使用 `inset 0 0 0 1px var(--accent)`（纯黑实框）；`.settings-project-scope` 占满左栏且带默认 `padding: 0 6px` |
| **2. 顶部命令区失衡与层级倒挂** | 4 个操作按钮在右侧半空悬停；左侧两段说明隔 8px 挤在半栏；搜索栏下方 `本地扫描于 刚刚` 为 `13px`，比上方 `11px` 快捷键提示还大 | `.provider-command` 使用 `minmax(0, 1fr) max-content` 两栏 + `align-items: center`，把 `provider-refresh-status` 单独放到第 3 行且 `.provider-refresh-meta` 误用 `--ui-font-body`（13px） |
| **3. 分组头与卡片之间出现冗余双横线** | `本地环境自动发现` 标题下方有一条灰线，紧隔 8px 下方又是圆角卡片上边框 | 继承 `.s-section-head { padding-bottom: 8px; border-bottom: 1px solid var(--border); }`，未像 `ArchivePanel` 一样对自带卡片边框的分组去底线 |
| **4. 行内徽章左右锯齿错位 + 纵向中心偏移** | 8 行右侧状态徽章与模型数随按钮长短左右乱跳（`去认证` 与 `选用 DeepSeek V4 Pro` 差 ~90px）；`align-items: start` 使 19px 徽章比 30px 按钮偏高 5.5px | `.provider-settings-row` 每行独立 `display: grid` 无法跨行共享列宽，且 `align-items: start` 将 `summary` 顶对齐；`provider-row-meta` 误用 `13px` 正文字号且多段元信息缺少 `·` 分隔 |
| **5. 列表留白臃肿、悬停残边与控件质感偏弱** | 每行上下 `16px` 留白过大，悬停时左右留 16px 白边；按钮 `12px` 圆角 + `6px` 窄左右内边距导致黑按钮臃肿、轮廓按钮边框几乎看不见；`activatable` 徽标与徽章呈沉闷灰 | `.provider-flat-list` 内建 `padding: 0 16px` 与 `.provider-settings-row` `padding: 16px 0`；`.oc-button` 沿用顶栏紧凑 `6px` 内边距与 `6.5%` 极淡 `--border`；`.provider-row-mark` 缺失 `[data-tone="accent"]` 样式 |

### 1.2 影响面与风险控制

- **`styles/primitives/disclosure.css`**：给默认 `plain` 触发器提供 `var(--oc-radius-xs)` 柔和圆角与 `var(--accent-ring)` 焦点环（与 `.oc-button:focus-visible` 一致），保留全部键盘焦点可见性与高对比度，无破坏性布局变化。
- **`components/settings/ProvidersPanel.tsx` & `styles/surfaces/settings.css`**：仅重构「模型服务商」页的 DOM 排版结构与 `.provider-*` 视觉样式，完整保留全部 `data-ui` / `data-testid` / `data-provider-search-action` 属性、键盘导航（`providerNavigation`）、连接测试、展开配置与增删改逻辑。

---

## 二、实施方案

1. **修复全局 `Disclosure` 焦点外框质感（`packages/overlay/src/styles/primitives/disclosure.css`）**：
   - `.oc-disclosure[data-variant="plain"] > .oc-disclosure__trigger` 使用 `border-radius: var(--oc-radius-xs)`；
   - `.oc-disclosure__trigger:focus-visible` 改为 `box-shadow: 0 0 0 calc(2px * var(--ui-scale)) var(--accent-ring)`（柔和聚焦光环，与全站按钮一致）。
2. **三层精密顶部指挥栏（`ProvidersPanel.tsx` + `settings.css`）**：
   - **第一层（作用域与概览条）**：左置贴合内容宽度的圆角胶囊 `.provider-scope-context`（浅底 `--subtle-1`、柔和悬停、展开后路径代码块规整缩进），右置紧凑数字指标条 `.provider-stat-strip`（`已配置 · N`、`目录收录 · N`，无厚重线框）；其下全宽单行排布说明文案（`--ui-font-secondary`、`--text-muted`）。
   - **第二层（等高搜索与操作单轨）**：`.provider-toolbar` 将 `<SearchField />`（`flex: 1 1 240px`）与 `.provider-head-actions`（`扫描本地环境`、`刷新模型目录`、`...`、`+ 添加`）对齐在同一 `34px`（`--oc-density-control-height`）水平基准线上，窄屏自动折行。
   - **第三层（统一 11px 静默底注行）**：`.provider-command-meta` 左置键盘导航提示，右置目录刷新/本地扫描时间（统一 `--ui-font-caption`、`--text-muted`）。
3. **去冗余双线与画廊级列表卡片（`settings.css`）**：
   - `.provider-flat-section > .s-section-head` 移除多余 `border-bottom` 与底部冗余留白；
   - `.provider-flat-list` 采用 `padding: 0`、`border-radius: var(--oc-radius-medium)`、`background: var(--surface)`、`box-shadow: var(--shadow-canvas)`，行间距改为 `padding: var(--ui-gap-lg) var(--ui-gap-xl)`，行间使用 `--divider-soft` 细分隔线，实现全宽流畅悬停。
4. **双区对齐列表行与语义视觉精雕（`ProvidersPanel.tsx` + `settings.css`）**：
   - **自动发现行**：状态徽章内联至 `.provider-row-title-line`（紧跟服务商名与 `providerID`），来源、环境变量、模型数量与认证方式统一以 `12px` `--ui-font-secondary`、`--text-muted` 排布在 `.provider-row-meta` 中并通过 CSS `::before` 渲染细腻 `·` 分隔符；右侧 `.provider-row-actions` 严格 `align-self: center` 贴右对齐，彻底消除锯齿错位与 5.5px 纵向偏心。
   - **自定义服务商行与目录服务商行**：同样采用状态徽章内联标题行、纵向居中动作列与 `12px` 元信息行；目录行在右侧保留均匀对齐的模型数量与统一宽度的「配置 / 收起」按钮，展开态取消负边距 hack 直接铺满卡片宽度。
   - **徽标与按钮质感**：`.provider-row-mark` 升级为 `34px × 34px`、`--oc-radius-sm`（`10px`）精雕方标，补齐 `activatable`（`--info`）、`ok`（`--good`）、`warn`（`--warn`）、`bad`（`--bad`）四阶淡雅语义色；发现项 `activatable` 状态徽章同步采用清晰克制的 `--info` 色阶；面板内按钮统一 `--oc-radius-sm` 圆角、舒适 `12px` 左右内边距与清晰的 `--border-strong` 轮廓线。

---

## 三、验证计划

1. **静态门禁与构建**：
   - `bun run --cwd packages/overlay check:css-tokens`
   - `bun run --cwd packages/overlay check:i18n`
   - `bun run --cwd packages/overlay typecheck`
   - `bun run --cwd packages/overlay build`
   - `bun run check:architecture-index`
2. **可见 GUI 真实页面交互与视觉复核**：
   - 在隔离 `OPENCORVUS_HOME` 与模拟本地环境（覆盖 `activatable`、`auth_required`、`ready` 多种发现状态 + 自定义服务商 + 目录展开）下启动开发服务，使用 Node.js Playwright 有界面模式（`headless: false`，`1440×900`）打开 `http://localhost:<port>/ui` 进入「设置 → 模型服务商」。
   - 实拍并逐张用 `read_file` 人工审阅：`zh-CN` 浅色、`zh-CN` 深色、`en-US` 浅色、`en-US` 深色，以及滚动下方目录展开态、作用域展开态与焦点态截图，如有瑕疵继续打磨并复拍确认。

---

## 四、实施与验收记录

1. **代码与样式改动**：
   - `packages/overlay/src/styles/primitives/disclosure.css`：为默认 `plain` 折叠触发器补齐 `--oc-radius-xs` 圆角，并将 `:focus-visible` 由 1px 直角纯黑内描边改为全站统一的 `2px var(--accent-ring)` 柔和聚焦光环。
   - `packages/overlay/src/components/settings/ProvidersPanel.tsx`：重构顶部 `.provider-command` 为三层结构（作用域与统计一行齐平 + 全宽说明正文 + 搜索框与操作按钮等高单轨 + 11px 统一底注行）；将自动发现、自定义服务商与目录服务商三类列表的状态徽章内联至标题行，自动发现与自定义服务商模型数归入次级元信息行，目录服务商右侧保留均匀对齐的模型数与统一「配置 / 收起」按钮。
   - `packages/overlay/src/styles/surfaces/settings.css`：消除分组头冗余双横线，修复 `.general-panel .s-row` 覆盖 `.provider-settings-row` 横向内边距及未渲染 Grid 轨道产生 18px 底部空白的视觉缺陷；统一 `34px` 语义色阶单字母方标（含 `activatable` 的 `--info` 色阶）、`10px` 按钮圆角与清晰 `--border-strong` 轮廓线，并精修目录行展开态 `API 密钥` 卡片层次与全宽悬停态。
2. **静态门禁与构建验证**：
   - `bun run --cwd packages/overlay check:css-tokens`：通过（`12,428` 处令牌引用、`284` 项无环全局令牌、`58` 份样式表与 `488` 个 TS/TSX 文件全部合规）。
   - `bun run --cwd packages/overlay check:i18n`：通过（`2` 语言、`4,142` 顶层键对齐）。
   - `bun run --cwd packages/overlay typecheck` 与 `bun run --cwd packages/overlay build`（含 `check:renderer-surface`）：全部 0 错误通过。
   - `bun run check:architecture-index`：通过（`20` 份当前架构文档索引完整）。
3. **可见 GUI 浏览器实测与双轮视觉复核**：
   - 在隔离 `OPENCORVUS_HOME` 与模拟本地环境（含项目 `.env` `GEMINI_API_KEY`、进程环境变量及自定义项目服务商）下启动 `opencorvus serve`，使用 Node.js Playwright 有界面模式（`headless: false`，`1440×900`）访问 `/ui/` 并逐张审阅截图（零控制台错误）。
   - 首轮审图捕获并修复了 `.general-panel .s-row` 吞掉发现行横向留白、未渲染多行 `grid-template-areas` 导致行底多出 18px 偏心空白以及目录展开态输入框灰底套灰底的问题。
   - 二轮复拍核验全部场景：`zh-CN` / `en-US` × 浅色 / 深色、项目作用域胶囊（常态 / 键盘聚焦态 / 展开路径态）、全宽悬停态、自定义服务商区与目录服务商展开态，排版对齐、留白密度与语义色阶均符合 Corvus Satin 规范。
