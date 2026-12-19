# 自进化面板极简通俗化重构与悬浮键值图标方案

> 日期：2026-12-20
> 影响范围：`packages/overlay/src/components/{RsiRightDock,RsiEvolutionBubbleHost,SidebarEvolution}.tsx`、`packages/overlay/src/components/settings/{RsiGenomePanel,RsiInfoIcon,RsiOperationDetails,RsiLineageView,RsiQualification,rsi-presentation,rsi-control}.ts(x)`、`packages/overlay/src/services/rsi-proactive-bubbles.ts`、`packages/overlay/src/styles/surfaces/{settings,workspace}.css`、`packages/overlay/src/i18n/{zh-CN,en-US}.json`、`packages/overlay/test/rsi-presentation.test.ts`

## 1. Recall（原始要求、验收指标、硬约束与全仓检索）

### 1.1 用户原始要求
> 现在的自计划面板太花哨了，给用户显示的只需要是言简意赅的通俗易懂的东西，例如为什么可以进化等等，而不是显示一堆乱七八糟的键值。就是真的要显示键值也应该极简的icon悬浮显示

（注：「自计划面板」指当前工作台右侧专属「自进化」停靠栏面板 `RsiRightDock` + `RsiGenomePanel`。）

### 1.2 验收指标
1. **彻底消除花哨堆砌与技术黑话**：
   - 移除顶部 5 按钮黑话工具栏、6 枚模块芯片 + T1–T4 顶栏选项墙、大面积黄色边框模型提示卡、3 张堆满哈希与留出集键值的 KPI（Key Performance Indicator，关键绩效指标）卡片、6 行冗长治理大段文字、4 张「预览动效」演示卡片墙以及 7 个易折行重型标签页。
   - 顶栏收敛为单行作用域切换（`全局` / `当前项目`）+ 刷新图标 + 极简运行数据悬浮图标。
2. **首屏直接用通俗人话回答「现在能不能进化、为什么」**：
   - 首屏核心状态卡基于真实后端运行数据（`triggerReadiness`、`stagedCommit`、进行中 `operations`、`frictionClusters`、退化技能 `prune_candidate` 与 `liveProactiveOpportunities`）直接给出明确结论与 1–3 条言简意赅的通俗原因（例如：为什么现在可以进化、发现了哪类反复出现的问题、哪个技能表现变差、或为什么仍在积累经验与预计何时满足条件）。
   - 提供清晰单一的主操作按钮与收纳低频手动动作的「更多操作」下拉菜单；保留全部合法的后台能力（梳理、演化、沉淀技能、清理、审批、回滚、重置、策略配置、样本授权、资产编辑与三方冲突处理、Diff 与谱系撤销），不破坏 `specs/current/architecture/rsi-genome.md` 公共契约。
3. **全部技术键值统一收敛至极简图标悬浮显示**：
   - 新建单一可复用组件 `RsiInfoIcon`（基于规范 `Tooltip` 原语 + 极简 `info-circle` 图标），默认零视觉噪音，鼠标悬浮或键盘聚焦时以整洁两列键值表呈现全部技术指标与标识（如版本哈希、修订号、健康基线、演化轮次、资产字节与分布、评测样本分布、观察窗口计数、今日预算与预留/待确认费用、技能加载与配对贡献、`bundleOID`、`packageDigest`、`fingerprint`、`operationID`、`reasonCode`、`correlationID`、`activationID` 等）。
4. **结构精简与全语言覆盖**：
   - 将 7 个主标签收敛为 4 个单行通俗标签：`优化线索`、`技能与团队`、`进化记录`、`设置`（保留 `RsiDockSubTab` 全部外部跳转兼容映射）。
   - 所有新增与改写文案完整覆盖 `zh-CN.json` 与 `en-US.json`，无裸硬编码文本、无无效 CSS（Cascading Style Sheets，层叠样式表）令牌。
5. **非 UI 正向单测 + 静态门禁 + 真实可见 GUI 视觉复核**：
   - 为纯状态与原因归因逻辑 `rsi-presentation.ts` 编写聚焦正向单元测试（无 UI / 文案 / DOM 断言）。
   - 通过 `check:i18n`、`check:css-tokens`、`typecheck`、`build`、`check:renderer-surface`、`check:dead-code` 与单测。
   - 在真实隔离服务与可见 Chromium（Windows Node.js Playwright `headless: false`）中实拍亮/暗 × 中/英、窄停靠栏与宽屏展开、以及悬浮图标 Tooltip 展开状态截图，逐张人工 `read_file` 复核并消除所有视觉缺陷。

### 1.3 硬约束（遵循 `AGENTS.md`）
- **单一事实源与无双源**：所有可读状态结论由 `rsi-presentation.ts` 统一归因，所有悬浮键值展示统一通过 `RsiInfoIcon`；同步清理被移除的动效预览演示死代码（`triggerProactivePreview` / `previewOpportunity`）。
- **禁止 UI 自动化测试**：绝不新增、修改或运行任何 DOM、渲染或文案断言测试，视觉质量完全通过真实可见浏览器交互与截图人工复核验证。
- **保留并行工作区改动**：工作区存在其他任务未提交改动（包括 `zh-CN.json` / `en-US.json` 中 `document.*` / `markdown.*` 与 `specs/README.md` 顶行），仅编辑并精确提交本任务改动，提交前拉取合并远端并自动推送。

### 1.4 已读资料与全仓搜索结果
- 已完整阅读：`RsiGenomePanel.tsx`（2529 行）、`RsiRightDock.tsx`、`RsiQualification.tsx`、`RsiOperationDetails.tsx`、`RsiLineageView.tsx`、`RsiEvolutionBubbleHost.tsx`、`SidebarEvolution.tsx`、`ChatHeaderRsiDockToggle.tsx`、`rsi-control.ts`、`rsi-genome.ts`、`rsi-proactive-bubbles.ts`、`rsi-dock-control.ts`、`store/rsi-dock.ts`、`Tooltip.tsx`、`DropdownMenu.tsx`、`Disclosure.tsx`、`CardHeaderChrome.tsx`、`settings.css`（RSI 段）、`workspace.css`（RSI Dock 段）、`zh-CN.json` / `en-US.json`（`rsi.*` 段）与 `specs/current/architecture/rsi-genome.md`。
- 全仓检索确认：
  - `openRsiDock` / `toggleRsiDock` / `RsiDockSubTab` 仅被 `main.tsx`、`ChatHeaderRsiDockToggle.tsx`、`CommandPalette.tsx`、`SidebarEvolution.tsx`、`RsiEvolutionBubbleHost.tsx`、`rsi-proactive-bubbles.ts` 与 `RsiGenomePanel.tsx` 使用；
  - `triggerProactivePreview` 仅被 `RsiGenomePanel.tsx` 内部演示卡片调用，移除无外部破坏；
  - `packages/overlay/test/` 中无任何引用 RSI（Recursive Self-Improvement，递归自进化）面板组件的过期测试。

---

## 2. 问题深度与影响面分析

### 2.1 可观察现象与根因
1. **信息层级倒挂，开发者调试字段直铺前台**：
   - `RsiGenomePanel.tsx` 将面向内核运维的内部概念（Git Commit SHA、Revision、Last Known Good、热回归/锚点留出/分布外留出、`operationID`、`reasonCode`、`correlationID`、`bundleOID`、`packageDigest`、`fingerprint`、5 段触发计数器）直接平铺在 500px 宽的右侧面板首屏与每张卡片中，淹没了用户真正关心的「现在能不能进化、为什么」。
2. **过度视觉装饰与控件墙**：
   - 首屏同时堆叠 5 按钮工具栏、6 枚模块芯片 + T1–T4 分段栏、大黄边框提示卡、3 张 KPI 卡片、6 行治理配置、2 块大折叠区（含 4 张动效预览演示卡）和 7 个折行标签页；单张卡片动辄出现 4–7 枚徽章，阅读噪音极高。
3. **黑话术语密集**：
   - 界面频繁出现「基因组」「消融减法剪枝」「中枢梳理」「正则化演化周期」「热回归」「留出集胶囊」「摩擦信号聚类」等底层算法词汇，对普通用户不直观。

### 2.2 影响面与公共契约保持
- **零后端/协议改动**：完全消费既有 `/global/rsi/*` 契约与 `RsiOverviewResponse`，不改动数据库或 SDK。
- **外部跳转完全兼容**：保留 `RsiDockSubTab` 类型并在面板内部通过 `resolvePanelTab(subTab)` 将外部跳转（如气泡点选 `skills`、`expert_squads`、`friction`、`generations`、`assets`、`operations`、`logs`）无缝定位到对应的 4 大主标签与子折叠区。
- **高级与安全能力零缺失**：审批/拒绝候选版本、查看 Diff、恢复历史版本、谱系单步撤销、手动演化/沉淀/剪枝/回滚/重置、自动学习开关、项目自动生效授权、内置系统工具默认保护、每日费用护栏、时间窗与模块/层级调节、样本资格授权表单、配置文件编辑与三方冲突解决全部保留且可达。

---

## 3. 详细重构设计

### 3.1 统一悬浮键值原语：`RsiInfoIcon.tsx`
- 基于现有 `Tooltip`（Kobalte）与 `Icon`（`info-circle`）封装极简触发按钮（无边框、无底色、紧凑 `22px`、支持悬浮与键盘焦点）。
- 浮层沿用 `.oc-tooltip` 语义材质，内部渲染两列 `<dl class="rsi-kv-tooltip__rows">` 键值表，仅在悬浮或聚焦时展示精确技术键值与标识，默认状态下视觉完全安静。

### 3.2 纯逻辑状态与原因归因：`rsi-presentation.ts`
- `summarizeRsiReadiness(input)` 统一输出：
  - `state`: `"staged" | "running" | "locked" | "paused" | "ready" | "cooling" | "collecting"`
  - `reasons`: 最多 3 条面向用户的结构化通俗原因（如退化技能清理、高频问题优化、项目经验沉淀、稳定工作流提炼专家团、时间窗成熟，或尚需任务数、等待跨天观察、近期无反复问题、跨项目样本不足、冷却观察期等）
  - `stagedGeneration`: 匹配当前待确认候选的真实标题与版本说明
  - `primaryAction`: 当前场景最自然的主动作（`approve` / `cancel` / `curate`）
- `resolvePanelTab(subTab)` 统一映射 7 类外部导航目标至 4 大精简标签（`insights` / `capabilities` / `history` / `settings`）及对应的子折叠区展开指令。

### 3.3 四段极简面板架构（`RsiGenomePanel.tsx` + `RsiRightDock.tsx`）
1. **顶栏（`RsiRightDock`）**：标题简化为 `自进化`（`Self-Evolution`），目标短签显示 `全局` 或项目名，状态胶囊采用通俗词（`可进化` / `积累中` / `待确认` / `进化中` / `冷却中` / `已暂停` / `已锁定`）。
2. **顶部极简控制行**：左侧 `全局 | 当前项目` 切换，右侧 `刷新` 图标 + `ⓘ` 运行概览悬浮图标（悬浮呈现版本 SHA/修订号、健康基线、累计轮次、资源分布、验证样本分布、观察窗口详细计数与今日费用明细）。
3. **核心状态与原因卡（唯一首屏卡片）**：
   - 一行展示状态语义点 + 通俗结论（如「现在可以进化」「还在积累经验」「有 1 项优化待你确认」）+ 右侧 `自动学习` 开关；
   - 一至两句通俗解释 + 1–3 条清晰原因列表，直接讲明**为什么可以进化**或**为什么还在等待**；
   - 底部仅放 1 个主按钮（如「整理并优化」/「批准启用」）+ 1 个「更多操作」下拉菜单（收纳全面演化、沉淀项目技能、清理低效技能、回滚至上一稳定版、重置为初始配置）。
4. **4 个单行清爽标签页**：
   - **`优化线索`（`insights`）**：通俗呈现近期反复出现的问题与优化机会，原始 `fingerprint`/项目数/时间收入 `ⓘ` 悬浮图标。
   - **`技能与团队`（`capabilities`）**：合并呈现沉淀技能与进化专家团，每项仅展示名称、1 个状态标、一句话简介与操作；加载次数/通过率/配对收益/`bundleOID`/8 项专家团构成/`packageDigest` 全部收入 `ⓘ` 悬浮图标，成员/流程列表收进可选折叠项。
   - **`进化记录`（`history`）**：呈现通俗版本标题、一句话变更说明、时间与查看改动/恢复按钮；哈希/层级/来源/通过率/体积收入 `ⓘ` 悬浮图标；「版本启用记录（`RsiLineageView`）」「评测与运行详情（`RsiOperationDetails`）」「操作日志」收为底部默认折叠区，内部原始键值同样收纳至极简悬浮图标。
   - **`设置`（`settings`）**：呈现高频简洁设置（工作时主动提醒开关、允许项目自动生效、允许修改内置系统工具、每日费用上限 + `ⓘ` 费用明细悬浮图标、安静的一行模型能力提示）；将「高级触发参数与范围」「手动提交验证样本（`RsiQualification`）」「可编辑配置文件（含完整编辑器与冲突处理）」收为默认折叠区。

---

## 4. 验证与交付计划

1. 新增纯逻辑正向单元测试 `packages/overlay/test/rsi-presentation.test.ts` 并运行 `bun run --cwd packages/overlay test:unit test/rsi-presentation.test.ts`。
2. 运行前端全量门禁：`check:i18n`、`check:css-tokens`、`typecheck`、`build`（含 `check:renderer-surface`）以及根仓 `check:dead-code`。
3. 启动真实隔离后端服务与 Windows Node.js Playwright 可见 Chromium（`headless: false`），实拍并逐张人工复核：
   - 中文亮色（窄停靠栏 500px）：默认状态卡、悬浮 `ⓘ` 键值浮层展开、4 大标签页（优化线索 / 技能与团队 / 进化记录 / 设置 + 折叠高级区与文件列表）、更多操作下拉菜单；
   - 中文暗色 & 英文亮/暗色（窄栏 + 展开宽屏）：核验对比度、单行标签不折行、零横向溢出、悬浮浮层边界不裁切；
   - 富数据场景（模拟/真实包含可进化理由、待确认候选、技能、专家团、历史版本、摩擦线索）：核验「为什么可以进化」通俗展示与每个卡片的极简图标悬浮键值展示。
4. 记录验收证据，精确提交本任务文件并同步拉取合并后推送上游。

---

## 5. 实施与验收结果（2026-12-20）

1. **静态门禁与单元测试全部通过**：
   - `bun run --cwd packages/overlay check:i18n`：通过（2 语言、5236 键完整对齐）；
   - `bun run --cwd packages/overlay check:css-tokens`：通过（14507 处引用、287 枚全局令牌零违例）；
   - `bun run --cwd packages/overlay typecheck`：通过（0 错误）；
   - `bun run --cwd packages/overlay test:unit test/rsi-presentation.test.ts`：通过（5/5 用例、21 处断言全通过）；
   - `bun run --cwd packages/overlay build`（含 `check:renderer-surface`）：通过。
2. **真实隔离服务 + 可见 Chromium（Windows Node.js Playwright `headless: false`）双轮视觉实拍复核（11 组场景、0 `pageerror`）**：
   - 首轮审图核验实时未拦截后端与富数据场景，确认无横向溢出（`scrollWidth === clientWidth === 498`）、4 大单行标签（高度 `34px`）与所有 `ⓘ` 悬浮键值浮层边界完好，并捕获 4 处细节（窄栏设置开关折行、长版本标题下日期与图标换行、残留技术术语按钮、英文复数 `(s)` 措辞）；
   - 修复并重跑全套构建与第二轮实拍复核，逐张人工审阅中/英 × 亮/暗 × 窄栏/全屏展开与多个悬浮 `ⓘ` 键值浮层截图，全部问题已根治。

