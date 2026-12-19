# 自进化面板极简通俗化重构与悬浮键值图标方案

> 日期：2026-12-20
> 影响范围：`packages/overlay/src/components/{RsiRightDock,RsiEvolutionBubbleHost,SidebarEvolution}.tsx`、`packages/overlay/src/components/settings/{RsiGenomePanel,RsiInfoIcon,RsiOperationDetails,RsiLineageView,RsiQualification,rsi-presentation,rsi-control}.ts(x)`、`packages/overlay/src/services/rsi-proactive-bubbles.ts`、`packages/overlay/src/styles/surfaces/{settings,workspace}.css`、`packages/overlay/src/i18n/{zh-CN,en-US}.json`、`packages/overlay/test/rsi-presentation.test.ts`

## 1. Recall（原始要求、验收指标、硬约束与全仓检索）

### 1.1 用户原始要求
> 现在的自计划面板太花哨了，给用户显示的只需要是言简意赅的通俗易懂的东西，例如为什么可以进化等等，而不是显示一堆乱七八糟的键值。就是真的要显示键值也应该极简的icon悬浮显示
>
> 追加要求：且进化的操作应该是傻瓜式的，一般只需要点击确认就完了，你做这么复杂想逼着谁学？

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

---

## 6. 二次精简：傻瓜式一键确认交互升级（Astra 实施 + 主代理验收，2026-12-20）

### 6.1 问题根因
首轮重构虽然收起了大部分键值，但主界面仍保留 4 个标签页、「更多操作」5 命令菜单、技能多按钮生命周期操作与专家团包文件入口，普通用户仍被迫分辨「整理并优化 / 完整优化 / 沉淀技能 / 清理低效技能 / 设为正式 / 晋升全局」等底层概念。

### 6.2 极简傻瓜式方案
1. **主界面彻底去标签化与去命令菜单**：
   - 顶栏仅保留作用域切换（`全局` / `当前项目`）+ 3 个安静图标（刷新、`⚙` 设置、`ⓘ` 悬浮运行数据）。
   - 首屏核心卡仅提供 **1 个明确傻瓜主按钮**：
     - 待确认候选 -> **`确认启用`**（轻按钮：`先不用`、`查看改动`）；
     - 可进化 -> **`一键进化`**（内部直连中枢智能梳理，用户无需区分演化/沉淀/剪枝）；
     - 已暂停 -> **`开启自动进化`**；
     - 进行中 -> **`取消`**；
     - 积累/冷却中 -> 轻按钮 **`现在检查一次`**。
   - 移除首屏「更多操作」下拉菜单与多命令选择题。
2. **下方按需平铺极简流（无空标签）**：
   - 仅当存在真实数据时依次展示：「为什么建议优化」（问题线索）、「已学会的能力」（技能仅给 1 个直觉操作按钮，专家团仅给「打开」入口）、「进化历史」（仅给「查看改动 / 恢复此版」）；全新状态仅给 3 行极简说明。
   - 所有技术键值与标识统一通过极简 `ⓘ` 图标悬浮显示。
3. **设置与开发者能力彻底退居 `⚙` 二级视图**：
   - 点击右上角 `⚙` 切入简洁设置页，只展示 4 项人话日常开关与预算上限及一键恢复按钮；
   - 其余面向开发/运维的高级能力（手动演化/沉淀/剪枝模式、模块范围、T1–T4 风险层级、触发阈值、`RsiQualification` 样本授权、配置文件树与编辑器、版本启用谱系、评测运行详情与操作日志）统一收拢至设置页底部的「开发者选项」折叠区（默认关闭），兼顾普通用户零学习成本与完整后端契约可达性。

---

## 7. 两阶段自进化与 Gateway 进化对话消息面板（2026-12-20）

### 7.1 Recall（用户确认后的目标、硬约束与影响面）

#### 用户确认需求
1. **极简通俗的一阶段提醒 + 极简悬浮键值图标**：面板只用人话讲清「现在能不能进化、为什么」，所有技术键值统一收进极简 `ⓘ` 图标悬浮显示。
2. **两阶段进化交互**：
   - **一阶段**：只负责提醒可以进化，傻瓜式点击「确认进化」即可；
   - **二阶段**：确认后立即弹出 **Gateway（网关）消息面板**，以**实时透明的进化流水线对话**展示完整进化过程（方案 A），并在对话内直接完成「确认启用 / 查看改动 / 先不用 / 回退 / 补充说明再查」。
3. **自动与手动并存，进化记录可查可回退**：
   - 既支持后台自动进化（`autoEvolveEnabled = true`），也支持关闭后台自动进化后仅走「一阶段提醒 + 手动确认」；
   - 每次自动或手动进化的对话记录和版本变更均可查、可看改动、可一键回退到历史版本或上一版。
4. **分工模式**：由本地 Astra（`codex exec -m gpt-6.3-astra`）实施后端与前端逻辑，主代理负责方案把关、代码审计、OpenAPI（Open Application Programming Interface，开放接口规范）/SDK（Software Development Kit，软件开发工具包）同步、单测与构建验证、真实可见浏览器双阶段视觉验收及选择性提交推送。

#### 硬约束（遵循 `AGENTS.md`）
- **单一事实源**：所有进化操作仍唯一经由 `GatewayRsiDaemon` + `RsiPublicationAuthority` 执行；对话记录唯一落库在 `rsi_conversation_message` 表，以 `correlation_id` 串联整轮 `curate -> evolve/crystallize/prune -> evaluate -> critic -> approve/cancel` 生命周期，不另建平行执行路径或影子状态。
- **全流式、零合成消息**：全部 LLM（Large Language Model，大语言模型）步骤保持 `LLM.stream(...)` 流式调用；所有对话消息均由真实参与者（`user`、`curator`、`proposer`、`crystallizer`、`critic`、`tool`、`gateway`）自然产生并完整可见，严禁合成伪对话或模型/界面双路消息。
- **版本化自动迁移**：新增 `rsi_conversation_message` 表通过 OCV2（OpenCorvus v2）第 **22** 号增量迁移自动升级，保留用户既有数据并通过 `check:database-migrations` 校验。
- **路由与 SSE（Server-Sent Events，服务端推送事件）规范**：新路由全部走 `createRsiRoutes` 并同步注册至 `/global/rsi/*` 与 `/gateway/rsi/*`；SSE 端点必须使用 `server/sse.ts` 的 `streamGlobalSSE` + `createSerializedSSEWriter` 并配字面量 `operationId`（通过 `api:routes-check`）；同步重生成 OpenAPI、SDK 与 API 文档（通过 `docs:check`）。`/global/event` 上仍仅发 `rsi.changed` 唤醒，不污染全局事件契约。
- **安全脱敏与留存**：写入 `rsi_conversation_message` 的正文、思考与元数据均经 `sanitizeMemoryText` 与密钥脱敏处理并限长，同时纳入 `applyRsiRetention` 定期留存治理。
- **禁止 UI 自动化测试**：仅编写后端与前端纯逻辑正向单元测试；UI 验收全部基于真实隔离服务 + Windows Node.js Playwright 可见 Chromium（`headless: false`）逐张人工审图。
- **保护并行工作区改动**：工作区存在并行任务对 `operation-store.ts`、`runtime-curator.ts`、`skill-crystallizer.ts`、`App.tsx`、`zh-CN.json`、`en-US.json` 等文件的未提交改动，必须完整保留，不得覆盖或混入无关改动；Gateway 消息面板通过既有根挂载点 `RsiEvolutionBubbleHost.tsx` 挂载规范 `<Dialog>`，避免触碰 `App.tsx`。

### 7.2 问题深度与影响面分析

1. **原流水线黑盒问题**：`RsiRuntimeCurator.curate`、`RsiEvolutionEngine.streamMetaProposal`、`SkillCrystallizer.propose` 与 `RsiEvolutionEngine.streamIndependentCritic` 虽已调用 `LLM.stream(...)`，但此前 `collectLLMText` / `collectDecisionStream` 将流式思考、工具调用与回复正文全部丢弃，只保留最终 JSON，导致用户点击确认后完全看不到进化过程。
2. **手动模式被锁死问题**：原 `summarizeRsiReadiness` 与 `detectProactiveOpportunities` 在 `autoEvolveEnabled === false` 时直接丢弃所有观察统计与原因并显示「已暂停」，违背「既可自动进化也可手动确认」的语义。实际上后端 `assessPatrol` 在 `autoEvolveEnabled === false` 时仍准确计算了 `newOccurrences / activeDays / windowElapsedHours / recurringSignals / qualifyingProjects`，前端只需统一由 `rsi-presentation.ts` 的 `isManualWindowReady` 复用这组真实统计即可同时支持自动与手动模式。
3. **跨进程崩溃与终态收敛审计**：若进程中断或用户中途取消，处于 `status = 'streaming'` 的对话消息必须在 `try/catch/finally` 及 `RsiOperationStore.interrupt` / `RsiOperationStore.finish` 中原子收束为 `'error'` 或 `'completed'`，杜绝永久卡死在流式加载态。

### 7.3 详细实现契约

#### A. 数据库与持久化（迁移 v22）
- 新增迁移 `packages/opencorvus/src/storage/migrations/rsi-conversation-v22.ts`（`version: 22`），同步更新 `src/rsi/rsi.sql.ts`、`src/storage/schema.ts`、`src/storage/ddl.ts`、`src/storage/migrations/index.ts`。
- 表 `rsi_conversation_message`：
  - `seq INTEGER PRIMARY KEY AUTOINCREMENT`
  - `id TEXT NOT NULL UNIQUE`
  - `correlation_id TEXT NOT NULL`
  - `operation_id TEXT NOT NULL`
  - `scope_key TEXT NOT NULL`
  - `role TEXT NOT NULL CHECK(role IN ('user', 'assistant', 'tool', 'gateway'))`
  - `participant TEXT NOT NULL CHECK(participant IN ('user', 'curator', 'proposer', 'crystallizer', 'critic', 'tool', 'gateway'))`
  - `kind TEXT NOT NULL CHECK(kind IN ('request', 'assistant_turn', 'tool_call', 'evaluation', 'outcome'))`
  - `status TEXT NOT NULL CHECK(status IN ('streaming', 'completed', 'error'))`
  - `content TEXT NOT NULL DEFAULT ''`
  - `reasoning TEXT NOT NULL DEFAULT ''`
  - `metadata TEXT`（JSON）
  - `time_created INTEGER NOT NULL`
  - `time_updated INTEGER NOT NULL`
- 索引：`rsi_conversation_corr_seq_idx (correlation_id, seq)`、`rsi_conversation_scope_time_idx (scope_key, time_updated)`。

#### B. 后端实时对话服务与流水线接入
- 新建 `packages/opencorvus/src/rsi/conversation.ts`（`RsiConversation`）：
  - 提供事务内写入（`recordInTransaction`）、流式消息句柄（`startStream` / `appendReasoning` / `appendText` / `complete` / `fail` — 实时发增量事件 + 250ms 节流落库 + 终态同步刷盘）、真实工具调用记录（`recordToolCall` / `completeToolCall`）、未结算流消息收敛（`settleStreamingInTransaction`）、会话列表查询（`list`）、单会话完整快照读取（`get` — 合并 SQLite 持久记录与进程内活跃流缓冲，附带 `activeOperationID`、`stagedOperation`、`rollbackTarget`、`costMicro`）及内存订阅中心（`subscribe`）。
- 扩展 `packages/opencorvus/src/llm/activity.ts`（`collectLLMText` 增加可选 `onReasoningDelta`）与 `packages/opencorvus/src/rsi/decision-stream.ts`（增加可选 `onReasoningDelta`、`onTextDelta`、`onToolCall`、`onToolResult`、`onToolError` 回调），保持既有调用方完全兼容。
- 扩展 `packages/opencorvus/src/rsi/types.ts`：
  - `RsiEvolveRequestSchema` 新增可选 `note: z.string().trim().min(1).max(1000).optional()`；
  - 新增严格 Zod Schema：`RsiConversationMessageSchema`、`RsiConversationSummarySchema`、`RsiConversationSnapshotSchema`、`RsiConversationListResponseSchema`、`RsiConversationStreamEventSchema`。
- 接入各真实参与者：
  - `RsiOperationStore.enqueue`：`evolve` 入队时记录真实用户确认（或自动巡检触发）请求消息（携带 `note`）；`approve` / `cancel` 针对关联会话时记录真实用户启用/放弃/停止决策；`finish` / `interrupt` 收敛残留流消息并写入真实 `gateway` `outcome` 消息与状态推送；
  - `RsiRuntimeCurator.curate`：如请求带 `note` 则真实注入给模型；流式写入 `curator` 思考与回复；
  - `RsiEvolutionEngine.streamMetaProposal`：如请求带 `note` 则真实注入给模型；流式写入 `proposer` 思考/回复与 `list_genome_assets` / `read_genome_asset` / `inspect_evidence` 真实工具调用及结果；
  - `SkillCrystallizer.propose`：流式写入 `crystallizer` 思考与回复；
  - `RsiEvolutionEngine.streamIndependentCritic`：流式写入 `critic` 思考与回复；
  - `RsiPublicationAuthority.execute`：传递 `note` 至子操作；在 `RsiEvaluator.evaluateGeneration` 结束后写入真实 `gateway` `evaluation` 实测消息；在 `curate` 派发子操作时推送状态更新。
- 新增路由（`packages/opencorvus/src/server/routes/rsi.ts`，同时暴露于 `/global/rsi` 与 `/gateway/rsi`）：
  - `GET /conversations`：列出当前作用域最近进化对话摘要（含是否可回退、对应提交与状态）；
  - `GET /conversations/:correlationID`：读取完整对话快照；
  - `GET /conversations/:correlationID/stream`：SSE 实时流（先订阅缓冲再发 `conversation.connected` 快照，随后推 `message.upsert` / `message.delta` / `state.updated` 与 15s 心跳；使用 `streamGlobalSSE` + 字面量 `operationId`）。
- 留存清理（`packages/opencorvus/src/rsi/retention.ts`）：对超过 180 天且非运行中/非待确认的旧对话记录做有限批次清理。

#### C. 前端两阶段交互与 Gateway 消息面板
- **状态与服务层**：
  - `packages/overlay/src/services/rsi-genome.ts`：导出新 SDK 类型与 API 包装（`fetchRsiConversations`、`fetchRsiConversation`，`triggerRsiEvolution` 支持可选 `note`）。
  - `packages/overlay/src/services/rsi-gateway-conversation.ts`：单一事实源管理弹窗打开状态（`openRsiGatewayConversation` / `closeRsiGatewayConversation`）、SSE 连接与自动重连、增量文本/思考拼接、对话列表加载、以及面向用户的纯逻辑消息解析器（从模型真实内容解析可读摘要字段，保留完整原文按需展开，零伪造）。
  - `packages/overlay/src/components/settings/rsi-presentation.ts`：新增 `isManualWindowReady`，解耦手动模式与后台自动巡检；保证关闭自动进化时一阶段依然准确展示「为什么可以进化」并允许一键手动确认。
  - `packages/overlay/src/services/rsi-proactive-bubbles.ts`：手动模式下同样允许一阶段提醒气泡正常触发（受独立的「工作时主动提醒」开关控制）。
- **一阶段提醒界面**：
  - `packages/overlay/src/components/settings/RsiGenomePanel.tsx`：
    - 顶栏增加安静的「进化对话」图标按钮（`message` 图标，`data-ui="rsi-open-gateway-chat"`）；
    - 首屏提醒卡清晰标示模式（自动进化 / 手动确认）与通俗原因；点击「确认进化」或「现在检查一次」后提交请求并**立即弹出 Gateway 消息面板**；进行中时主按钮为「打开进化对话」+「取消」；待确认时提供「确认启用 / 查看进化对话 / 查看改动 / 先不用」；
    - 保留清晰可查可回退的「进化记录」列表：每条记录支持「查看改动」「查看对话」（若存在关联对话）「切回此版本」，并在已偏离初始版本时提供醒目的「回退到上一版」入口。
  - `packages/overlay/src/components/RsiEvolutionBubbleHost.tsx`：
    - 挂载 `<RsiGatewayConversationModal />`；
    - 主动提醒气泡点击「确认」后提交进化并立即弹出 Gateway 消息面板；结果/待确认气泡提供「查看进化对话」按钮。
- **二阶段 Gateway 消息面板（`packages/overlay/src/components/RsiGatewayConversationModal.tsx`）**：
  - 基于规范可拖拽 `<Dialog wide={true}>`；
  - 顶栏：Gateway 标识 + 作用域标 + 实时状态标 + 历史进化对话切换器（存在多条记录时显示）+ 极简 `ⓘ` 悬浮键值图标（`correlationID`、`operationID`、费用、提交哈希等）+ 关闭按钮；
  - 中部：自动跟随滚动的实时流式消息流，按真实参与者分清样式（用户、网关分析、进化方案、技能沉淀、工具查看折叠卡片、回放验证、独立审核、网关结果），模型结构化输出默认呈现通俗结论并提供「查看完整原文」折叠展开；遇到 `model_not_configured` 等情况给出通俗说明与「前往模型设置」直达按钮；
  - 底部：按会话状态自适应傻瓜式操作栏——进行中给「停止」；待确认给「确认启用 / 查看改动（内联 Diff）/ 先不用」；已生效且有上一版时给「查看改动 / 回退到上一版」；已结束时提供可选单行补充说明输入框 +「再次进化」按钮。

### 7.4 验证与交付清单
1. 后端门禁与正向单测：`bun run check:database-migrations`、`bun run --cwd packages/sdk/js build`、`bun run docs:api`、`bun run docs:check`、`bun run api:routes-check`、`bun run check:architecture-index`、`bun run check:control-lease-owners`、`bun run --cwd packages/opencorvus typecheck`、`packages/opencorvus/test/rsi/conversation.test.ts` 及关联 RSI 与迁移测试。
2. 前端门禁与正向单测：`check:i18n`、`check:css-tokens`、`typecheck`、`test:unit test/rsi-presentation.test.ts test/rsi-gateway-conversation.test.ts`、`build`（含 `check:renderer-surface`）及 `check:dead-code`。
3. 真实隔离服务 + Windows Node.js Playwright 可见 Chromium（`headless: false`）双阶段端到端实拍验收（亮/暗 × 中/英）：
   - 一阶段提醒卡（自动模式与手动模式）+ `ⓘ` 悬浮键值浮层 + 进化记录可查可回退；
   - 点击「确认进化」弹出二阶段 Gateway 消息面板，实拍真实流式对话消息、工具调用折叠展开、内联改动 Diff、待确认一键启用、已生效一键回退与历史对话切换，逐张人工 `read_file` 审图确认零缺陷。

### 7.5 实施与验收证据（2026-12-20）

#### 实施分工
- **Pass 2A（后端持久化对话管道 + OCV2 v22 迁移 + SSE 流接口）**：由本地 Codex CLI Astra（`gpt-6.3-astra`）完成核心逻辑实现，主代理完成逐文件 diff 审查、OpenAPI/SDK 与 API 文档重生成、全部后端门禁及单测验证。
  - 新增：`packages/opencorvus/src/storage/migrations/rsi-conversation-v22.ts`、`packages/opencorvus/src/rsi/conversation.ts`、`packages/opencorvus/test/rsi/conversation.test.ts`。
  - 修改：`rsi.sql.ts`、`storage/{schema,ddl,migrations/index}.ts`、`llm/activity.ts`、`rsi/{types,decision-stream,operation-store,runtime-curator,evolution-engine,skill-crystallizer,publication-authority,retention}.ts`、`server/routes/rsi.ts`，并同步生成 `packages/sdk/openapi.json`、`packages/sdk/js/src/gen/{sdk,types}.gen.ts` 与 `packages/web/src/content/docs/{,zh-cn/}reference/api.mdx`。
- **Pass 2B（前端两阶段交互 + Gateway 消息面板 + 自动/手动双模式 + 可查可回退历史）**：由本地 Codex CLI Astra（`gpt-6.3-astra`）完成核心逻辑实现，主代理执行首轮实拍验收并收敛全部 4 处视觉与交互打磨问题后二次构建重验。
  - 新增：`packages/overlay/src/services/rsi-gateway-conversation.ts`、`packages/overlay/src/components/RsiGatewayConversationModal.tsx`、`packages/overlay/test/rsi-gateway-conversation.test.ts`。
  - 修改：`services/rsi-{genome,proactive-bubbles}.ts`、`components/settings/{rsi-presentation,rsi-control,RsiGenomePanel}.{ts,tsx}`、`components/{RsiRightDock,SidebarEvolution,RsiEvolutionBubbleHost}.tsx`、`styles/surfaces/settings.css`、`i18n/{zh-CN,en-US}.json`（仅 `rsi.*` 键）、`test/rsi-presentation.test.ts`。

#### 自动化门禁与聚焦正向单测（全数通过）
- 数据库迁移校验：`bun run check:database-migrations` — `OCV2 (0x4f435632) target version 22`，内存 SQLite 从 v1 重放至 v22 与 `SCHEMA_DDL` 逐对象一致。
- 路由、文档、SDK 与拓扑门禁：`bun run api:routes-check`（41 files, 14 streams）、`bun run docs:check`（466 ops, 28 groups）、`bun run check:sdk-imports`、`bun run check:control-lease-owners`（18 owners, 25 acquire sites）、`bun run check:package-topology`、`bun run check:module-topology`、`bun run check:architecture-index` 全部 exit 0。
- 后端类型检查与 91 个聚焦正向测试：`bun run --cwd packages/opencorvus typecheck` exit 0；`conversation.test.ts`（10）、`schema-migration.test.ts`（27）、`rsi-evaluation-migration.test.ts`（3）、`decision-stream.test.ts`（2）、`gateway-lifecycle.test.ts`（7）、`operation-recovery.test.ts`（3）、`llm/activity`（33）、`trigger-confidence.test.ts`（6）共 91 pass / 0 fail。
- 前端门禁、构建与 19 个聚焦正向测试：`check:i18n`（2 locales, 5369 keys）、`check:css-tokens`（14519 refs, 287 tokens）、`typecheck`、`test:unit test/rsi-presentation.test.ts test/rsi-gateway-conversation.test.ts`（19 pass / 0 fail, 69 assertions）、`build`（Vite + `check:renderer-surface`）及 `check:dead-code`（本任务零无用文件）全部通过。

#### 可见 Chromium 实拍视觉验收（Windows Node.js Playwright `headless: false` + 隔离 `OPENCORVUS_HOME` 服务）
- **首轮实拍检出并修复 4 处细节**：
  1. 独立审核卡片正文透出原始机器码 `verified_improvement` → 下沉至卡片 `ⓘ` 悬浮键值中，正文仅展示通俗中文/英文结论；
  2. 设置页待确认状态横幅标题与正文重复显示「待确认」 → 在 `operationDetail()` 中去重；
  3. 已结束历史进化对话仍建立 SSE 连接并闪出「连接中断，正在重连」告警条 → 仅对 `running` / `staged` 会话建流且仅在活跃连接异常时提示，回退后刷新快照；
  4. `Reasoning` 折叠器受控 `open={streaming()}` 导致展开态点击无反应 → 改为 `defaultOpen={streaming()}`。
- **二轮全量复拍（12 张实拍图，0 page error，0 console error，0 横向溢出，全部人工 `read_file` 审图确认）**：
  - 真实后端未拦截链路：`01-live-phase1-zh-light.png`（一阶段真实空库态）→ 点击「立即检查」弹出 `02-live-phase2-modal-zh-light.png`（真实持久化 `你 确认开始进化` + `网关结果 已拒绝 请先为当前范围配置评测模型 [前往模型设置]`）+ `03-live-phase2-meta-hover.png`（`ⓘ` 悬浮键值完整无裁切）。
  - 手动确认模式与可查可回退历史：`04-rich-phase1-manual-ready-zh-light.png`（手动确认模式照常展示 3 条通俗可进化原因、`确认进化` 主按钮与带 `回退到上一版`/`查看改动`/`查看对话` 的进化记录）+ `05-rich-phase1-overview-tooltip.png`（顶栏 `ⓘ` 运行数据浮层完整无裁切）。
  - 二阶段实时流水线完整能力：`06-rich-phase2-staged-zh-light.png`（待确认提案、回放 16/20→19/20、独立审核与 `确认启用/查看改动/先不用`）、`07a-rich-phase2-top-reasoning-tool-zh-light.png`（展开思考过程与真实 `查看配置清单` 工具调用入参/回执）、`07b-rich-phase2-diff-zh-light.png`（弹窗内联 Unified Diff 改动视图）、`08-rich-phase2-activated-rollback-zh-dark.png`（暗色主题已生效历史对话切换 + `查看改动 / 回退到上一版`，零重连告警）。
  - 设置页与双语对齐：`09-settings-zh-light.png`（单行无重复待确认横幅 + 自动进化/主动提醒开关）、`10-rich-phase1-en-dark.png` 与 `11-rich-phase2-en-light.png`（英文界面 Chrome 100% 本地化，零原始机器码泄漏）。




