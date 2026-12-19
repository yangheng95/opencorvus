# 自进化（RSI）全场景测试清单、Codex 审计修复与模拟用户 GUI 验收方案

## 1. Recall（原始要求、硬约束与基线调研）

### 1.1 用户原始要求
1. `思考自进化的所有需要测试的场景，列出需要测试的checklist，调用coedx进行测试，验证和修复`
2. `模拟用户进行GUI测试`

### 1.2 硬约束（遵循 `AGENTS.md`）
- 非简单任务先将方案写入 `specs/` 并同步 `specs/README.md` 与 `specs/records/2026-12/README.md`。
- 发现调度、队列、唤醒、恢复、并发或终态收敛异常时，按共享机制共性问题进行横向审计。
- 非 UI（User Interface，用户界面）测试只编写/维护聚焦的正向契约测试，禁止负向测试。
- 禁止新增、修改或运行任何 UI 自动化测试（DOM/组件断言、快照、Playwright test 文件、截图基线）；GUI（Graphical User Interface，图形用户界面）验收必须启动真实隔离服务与可见浏览器（Windows 下 Node.js Playwright `headless: false`），完整执行模拟用户交互并人工逐张查看截图，发现视觉或交互缺陷立即修复并复拍确认。
- 调用 Codex（`codex exec`）执行深度代码审计、测试覆盖补齐、验证与缺陷修复时，明确传递 `AGENTS.md` 硬约束，且保留工作区中并行任务的未提交修改，不混入本次提交。
- 完成全部验证后创建范围清晰的 Git 提交并自动同步至 `origin/main`。

### 1.3 基线盘点与已发现疑点
- 现有自进化子系统：`packages/opencorvus/src/rsi/` 共 46 个源码文件，已有 23 个测试文件（`packages/opencorvus/test/rsi/*.test.ts`）与前端界面组件 `RsiGenomePanel.tsx`、`SidebarEvolution.tsx`、`RsiEvolutionBubbleHost.tsx`、`RsiQualification.tsx`、`RsiLineageView.tsx`、`RsiOperationDetails.tsx`。
- 预调研已发现 2 处需重点核查与修复的真实边界疑点：
  1. **内置工具保护在多文件 `assets/edit`（`extraEdits`）入队阶段存在校验缺口**：`gateway-daemon.ts` 的 `submit("edit")` 入队前仅校验 `request.path`，未对 `request.extraEdits` 中的每一项同步校验 `FactoryGenomeAssets.isBuiltinToolPromptPath`（若 `extraEdits` 包含 `prompts/tools/bash.txt`，会导致先返回 `202` 入队再在异步执行期失败，破坏内置工具禁用时的即时 `403 builtin_tool_evolution_disabled` 契约）。
  2. **时间窗过期边界不一致**：`trace-projection.ts` 中 `observationWindow(scopeKey, sinceMs, throughMs)` 使用 `r.expires_ms > ${throughMs}`，而同一文件中的 `developmentEvidence(..., { window })` 第 62 行硬编码了 `r.expires_ms > ${Date.now()}`，当使用固定或历史时间边界 `throughMs` 梳理窗口时两处判定会出现漂移。
  3. 其余待 Codex 横向审计：自动调度 `learning-queue.ts`、并发/取消/恢复 `recovery.ts` + `operation-store.ts`、专家团 `revert.ts` 依赖闭包与编辑/回滚路径、预算账本、断路器、双路由校验及前端全部交互链路。

---

### 1.4 本轮后端审计 Recall 与实施计划

- 用户要求按 A–F 核查自进化（Recursive Self-Improvement，RSI）及设置、侧栏、通知、授权界面的接口，修复真实根因并将非界面正向契约集中写入 `test/rsi/comprehensive-audit.test.ts`。本轮保留用户列出的并行改动，不做界面自动化、提交、推送或再次委托，实际可见界面验收和版本交付由主任务负责。
- 已读仓库规范、此清单、当前架构 `rsi-genome.md`、根目录与包测试配置、演化源码、双入口路由、专家团目录与界面调用、现有专项测试。全仓检索确认会话、任务、使命分别从 completed-reply、task-root-ingress-delivery / task-api、execution-closure 汇入 occurrence，调度与恢复经 Gateway、operation-store、publication-authority，两个路由共用 createRsiRoutes。窗口判定、梳理和提案读取 trace-projection。当前目录递归共有 47 个文件（含 3 个校验器）。
- 风险与实施顺序
  1. 单路径入队检查晚于多文件展开，导致受保护写入先返回受理。复用手工编辑展开和内置工具识别，对所有非删除条目进行入队检查，保留候选与部署差异校验。
  2. 固定时间的窗口和证据过期比较使用了不同的时钟。统一截止时间，验证空工具证据、同域调度互斥、失败重试、取消及子操作水位、跨域审批、恢复和幂等。核对模块、层级与策略交集，避免派发越权或不可执行的子任务。
  3. 专家团烟测对未改动包重复判级，且仅删除文件时运行时实载跳过剩余包。按双侧变化判级、按候选有效包实载。验证整包编辑、选择性逆向变更和依赖冲突、全局与项目来源、出厂模式下指针和缓存、回滚恢复。资产详情已读取编译后的整包属性。
  4. 同一部署校准中若只有候选臂结果不同，现状只报告不稳定，下一轮仍可能按三次校验。验证隔离和五次复核。核对路由缺参、项目身份、错误状态、事件游标和日志过滤。沿用现有存储格式与公开字段，不扩展界面、发布或数据库结构。
- 验收使用用户指定的九个后端套件（`bun test --timeout 30000`）、`bun run --cwd packages/opencorvus typecheck`、相关后端专项、`bun run docs:check`，记录实际结果。真实付费模型、大规模留出集、可见界面效果未经本轮验证。

## 2. 自进化全场景测试清单（Master Checklist，7 大域 / 37 项核心场景）

### 域 A：基因组存储、四层叠加、会话固定与多项目隔离
- [x] **A1 四层优先级叠加**：`Project → Global Model Slice → Global → Factory` 确定性解析与前缀稳定性。
- [x] **A2 会话固定与分叉继承**：`SessionGenomePin` 原子落库、`Session.fork` 事务继承；会话运行期间后续基因组激活/回滚不影响既有会话。
- [x] **A3 多项目严格隔离**：共享相同配置但 Project Genome 不同的两个项目在 `NativeAgentRegistryCache`、`Skill.catalogSources`、`ExpertSquadRegistry`、`PromptProfileResolver` 下严格隔离。
- [x] **A4 出厂模式逃生舱**：`OPENCORVUS_GENOME_MODE=factory` 与回滚至 `"factory"` 持久生效且重启不重建覆盖。
- [x] **A5 损坏基因组显式报错**：损坏 Git 对象或非法 `meta/policy.json` 返回强类型 `genome_corrupt`（携带当前 `actual` deployment 便于恢复）/ `invalid_meta_policy`。

### 域 B：六类可进化资产全契约与多模块协同
- [x] **B1 Prompts 与内置系统工具默认保护**：默认 `allowBuiltinToolEvolution: false` 拦截 `prompts/tools/*.txt`（含单路径编辑、`extraEdits` 多文件编辑与模型提案），即时返回 `403 builtin_tool_evolution_disabled`；允许删除旧覆盖回退 Factory；开启 opt-in 后放行。
- [x] **B2 Executable Skills 全生命周期**：`SKILL.md` 校验、`source_type: "genome"` 暴露、调用因果归因（`rsi_skill_usage_event`）、`candidate_global` 跨项目晋升与 `archive` / `prune`。
- [x] **B3 QuickJS WebAssembly Micro-Tools**：`.json` + `.ts` 成对逻辑资产、Ajv + Sucrase 校验、沙箱执行与文件影响对账、`ToolCapabilityInventory.revision` 递增、`assets/edit` 携带 `microToolSource` 原子创建/修改/删除。
- [x] **B4 Declarative Hooks**：Schema 合法性、目标工具可解析、非空 matcher、去重校验、Tier 2（异步）vs Tier 4（阻塞/命令）风险分级。
- [x] **B5 Meta-Policy 与 Meta-Prompts**：拦截 `policy_self_expansion`；200 对抗 + 100 校准 Critic 回归套件；双臂深度 2 Meta 评估与独立 `meta_holdout`。
- [x] **B6 全属性 Expert Squads（v2）**：全 15 项 manifest 属性 + 全 6 类包目录（`agents/`、`skills/`、`tools/`、`mcp/`、`lib/`、`assets/`）；Tier 2 声明式 vs Tier 4 工具/MCP/`lib`/`assets`/`system_role`/`execution_contract`；单逻辑资产计数；`esbuild` + 隔离胶囊实载冒烟；Global→Project 原子包覆盖；搜索/详情/配置读写/归档导出/卸载保护/回滚隔离；选择性 `revert` 依赖闭包。
- [x] **B7 多模块协调原子演化**：单次提交协同修改多类资产并受 `max_changed_assets_per_cycle`、`max_net_byte_growth` 与 `maxTier` 联合约束。

### 域 C：运行事实采集、Gateway 中枢时间窗梳理与按需触发
- [x] **C1 严格 Observe-Only 生产入口**：Session / Task / Mission 三类结算仅持久化观察事实与摩擦信号，绝不直接发起进化；重复结算幂等去重；重放会话严禁进入生产学习。
- [x] **C2 生产默认 24 小时冷却窗与多日成熟门禁**：默认 `cooldownHours=24`、`minOccurrences=15`、`minSignals=4`（24h+ 额外要求 >=2 活跃日、>=12h 跨度与跨会话信号持久性），未成熟时严格拒绝自动触发。
- [x] **C3 测试阈值下调与策略越界保护**：支持通过策略调低至 `0h / 2 runs / 1 signal` 便于测试；非法范围返回 `403 operator_policy_denied`；Global 项目数底线不可被项目策略降级。
- [x] **C4 Gateway 中枢流式梳理降噪与按需派发**：`RsiRuntimeCurator` 对零星噪声收敛为 `curated_noop` 且推进水位线不耗重放预算；对跨轮次真实规律或日常多角色工作流派发 `crystallize` / `evolve`（含 `expert_squad`） / `prune`。
- [x] **C5 时间窗边界与水位线一致性**：`observationWindow` 与 `developmentEvidence` 共用 `throughMs` 边界；失败尝试保留窗口可供重试，取消消耗当前窗口，子操作继承简报不污染父水位线。

### 域 D：评审、隔离重放、统计显著性与发布门禁
- [x] **D1 不可变对比与评审视角完整**：`GenerationBasis` 区分 `searchParent` / `deployedParent`；删除项目覆盖暴露继承层供审查；仅改 micro-tool 实现仍呈现完整执行 Schema。
- [x] **D2 隔离重放与校验器契约**：`artifact-content` 文本精确与结构化键序无关比对、`snapshot_transition` 失败→成功双树校验、Rubric 逐维度引用、宿主提权拒绝、Windows 受限令牌返回 `sandbox_unavailable`。
- [x] **D3 样本资格校准与不稳定隔离**：`qualify` 3 次重复一致性校验，不一致自动隔离（quarantine）并提升至 5 次重复门槛。
- [x] **D4 质量/效率门禁与跨项目泛化**：10 dev + 10 holdout 人工审批门槛；40 dev + 30 holdout 项目低风险自动激活（质量 >=3pp + 95% 下界、效率 >=10% 降本、P95 前缀增长 <=3%）；Global 5 项目 3 任务族 2 留出项目 + 99% 下界；技能/微工具完整暴露计数。
- [x] **D5 MAP-Elites 质量-多样性精英库**：每格保留 3 精英、独立 catalog family、父代轮换。

### 域 E：并发控制、租约恢复、取消、预算账本与断路器
- [x] **E1 双路由前置条件与幂等性**：`/global/rsi` 与 `/gateway/rsi` 强制 `expected` deployment + `idempotencyKey`，陈旧部署返回 `409`，重复请求幂等收敛。
- [x] **E2 租约竞争与崩溃启动恢复**：并发竞争返回可重试 `lease_busy`；启动恢复回收失联 `preparing`、续跑中断评测槽位、收敛孤儿 `cancelling` / `reconciling`、清理孤儿 Git 引用。
- [x] **E3 取消围栏与在途计费保留**：`POST /operations/:id/cancel` 跨 Worker 围栏新会话/重试/发布，同时保留已发送调用的预算占用直至回执结算。
- [x] **E4 整数微美元预算账本**：UTC 入队日归属、未知价格 fail-closed、已证零价放行、超支冻结后续付费调用、双 Worker 竞态不超卖。
- [x] **E5 运行时健康与自动断路器**：按激活+轮次去重、`A -> B -> A` 陈旧 pin 独立归因、连续结构性故障自动断路器回滚至健康基线、成功轮次重置连败。

### 域 F：L2 人工审批、原子回滚、选择性撤销、事件流与审计日志
- [x] **F1 L2 人工审批与联动失效**：`staged` 候选需匹配 `stagedOperationID` + `candidateCommit` 经 `/promote` 批准；部署或策略变更自动 `supersede` 依赖审批。
- [x] **F2 原子回滚与历史恢复**：支持 `last_known_good`、`factory` 与历史激活恢复；非 HEAD 撤销返回 `409 generation_not_head`。
- [x] **F3 选择性撤销与依赖闭包**：`/revert` 覆盖 Skill+MicroTool 与 Expert Squad 整包依赖闭包；重叠修改返回 `409 revert_dependency_conflict` 并列出受影响路径与激活 ID。
- [x] **F4 离线事件流与游标过期恢复**：`rsi.changed` SSE 唤醒、`/events?after=&limit=` 跨重启分页、过期游标 `410 event_cursor_expired`、`recover=true` 恢复部署与待审批快照。
- [x] **F5 审计日志过滤与保留策略**：`/logs` 按 `beforeSeq`/`operationID`/`correlationID`/`action` 过滤、同毫秒稳序、保留清理不破坏证据链。

### 域 G：模拟用户真实可见 GUI 全链路验收（Node.js Playwright `headless: false` + 人工逐张看图）
- [x] **G1 侧边栏 Gateway 自进化弹出面板**：打开 `[data-ui="work-ledger-rsi"]`、全局/项目切换、查看时间窗进度、切换自动学习、点击“自进化设置”带项目上下文进入设置页。
- [x] **G2 顶置独立“自进化与基因组”导航区与总览 KPI**：验证独立导航区、强推理模型提示卡、全局/项目切换、KPI 统计卡（Commit / 覆盖资源分项 / 评测样本）。
- [x] **G3 模块芯片与最高层级选择器**：切换 6 类模块芯片（提示词/技能/专家团/微工具/钩子/元策略）与 T1–T4 层级并转发至进化/梳理操作。
- [x] **G4 治理与安全策略全控件实测**：
  - 自动学习开关与“允许项目自动启用低风险变更”联动（关闭自动学习自动撤销并禁用后者）；
  - 时间窗阈值（最少记录/最少信号/窗口小时）输入非法值实时报错禁用保存、合法值保存生效；
  - 内置系统工具保护开关（默认保护徽章 + 资产树隐藏 `prompts/tools/*.txt` + 提示文案；打开后资产树实时显示内置工具提示词，关闭后恢复隐藏）；
  - 每日预算上限非法输入校验与合法保存；
  - 恢复版本区（回滚至健康基线 / 重置为出厂基线）实测。
- [x] **G5 工作区样本授权与验证表单（`rsi-qualification`）**：展开授权面板、查看已完成用户轮次、前端增加安全相对路径实时校验。
- [x] **G6 浏览器 7 大标签页全覆盖实测**：
  - `自动沉淀技能`、`进化专家团`（检视清单 / 查看包文件过滤 / 跨页前往已安装专家团目录查看概览、成员与能力、配置、能力包详情）、`版本谱系与 Diff`（查看统一 Diff 抽屉）、`可进化资产树`（搜索过滤 / 打开编辑抽屉修改提交评审创建草稿 / 整包或成对恢复）、`运行与回放`（展开操作与计划详情）、`摩擦信号聚类`、`操作日志`（动作筛选芯片与本地化费用格式）。
- [x] **G7 L2 待审批气泡差异修复与实时进化气泡实测**：修复 `staged` 气泡在 `deploymentAfter === null` 时回退 `generationCommit` 展示候选 Diff；实测可见浏览器实时进化气泡（紧凑不裁切按钮、`1 项资产 · 14 个文件` 折叠计数、展开/收起统一 Git Diff、跳转谱系/基因组、关闭气泡）。
- [x] **G8 中/英文（`zh-CN` / `en-US`）与亮/暗双主题视觉验收**：全页面完整本地化、零未翻译键、零溢出裁切、零控制台未捕获异常。

---

## 3. 执行分工与验证步骤

1. **阶段 1（Codex 深度审计、补齐正向契约测试与修复）**：
   - 调用 `codex exec` 对全部域 A–F 进行源码级审计，核查并修复发现的真实根因缺陷（包括已发现的 `extraEdits` 内置工具入队校验缺口、`developmentEvidence` 时间窗过期边界漂移，以及 Codex 横向审计出的全部并发/恢复/专家团/控制面缺陷），为新发现或未覆盖的场景补充聚焦的正向契约测试，并跑通全部 RSI 后端测试与 `typecheck`。
2. **阶段 2（主 Agent 核验 Codex 改动 + 模拟用户全链路可见 GUI 测试）**：
   - 核验 Codex 的每一处代码修改与测试证据，确认无负向测试、无 UI 自动化测试、未动并行任务文件。
   - 构建 `packages/overlay` 后运行完整模拟用户可见 GUI 测试脚本（覆盖 G1–G8 全部 8 组交互与亮/暗色 + 中/英文截图），使用 `read_file` 逐张人工审查全部截图，若发现任何 GUI/交互/样式问题立即修复、重建并复拍验证。
3. **阶段 3（全仓门禁、选择性提交与自动推送）**：
   - 运行全部目标回归测试、`packages/opencorvus` `typecheck`、`packages/overlay` `check:i18n` / `check:css-tokens` / `typecheck` / `build` / `check:renderer-surface`、`docs:check`、`api:routes-check`、`check:module-topology` 等全仓门禁，选择性提交本任务文件并推送至 `origin/main`。

## 4. 本轮后端审计结果（2026-12-19）

### 4.1 已修复的根因

下表源码路径相对于 `packages/opencorvus/src/rsi/`。测试行号对应 `packages/opencorvus/test/rsi/comprehensive-audit.test.ts`。

| 根因与修复 | 代码位置 | 正向契约测试行 |
| --- | --- | --- |
| 手工编辑入队只检查首路径。入队与执行共用编辑展开规则，所有非删除写入与实际部署差异共用内置工具保护，返回 403 和全部受影响路径 | gateway-daemon.ts:410，generation-basis.ts:28、169，publication-authority.ts:201 | 124、154、401 |
| 出厂模式只在读树时清空覆盖，已缓存的固定版本仍可返回旧行为，资产基线也可能与指针冲突。解析时直接使用出厂身份并保留真实部署供恢复 | effective-genome.ts:333、582 | 174、789 |
| 专家团桥接层先叠加项目再筛选全局，丢失被遮盖的全局安装。按层读取并继承固定的全局版本，项目缓存键排除不匹配的全局固定版本 | expert-squad-bridge.ts:48、tree-cache.ts:208 | 313 |
| 未修改的高层级专家团被重复用于变更判级。继续验证全树结构，按差异两侧整包判级。纯删除也实载仍有效或重新露出的继承包 | genome-repo.ts:389、566，publication-authority.ts:625–646 | 259、281、313、401 |
| 技能辅助文件逐个耗用逻辑资产预算，和撤销及气泡计数不一致。共用逻辑身份并按预算选取完整待剪枝技能 | genome-repo.ts:252、398，generation-basis.ts:210，revert.ts:11，evolution-engine.ts:108 | 281、401、888 |
| 相同内容仍可进入评测和版本链。没有部署差异时按已有结算约束记录 noop / no_changes | publication-authority.ts:617 | 837 |
| 历史证据的第二道过期比较使用墙钟。两处比较共用窗口截止时刻，直接自动入队的判断和落库共用同一时刻。慢速提案保留会话与轮次过滤 | trace-projection.ts:27、62，operation-store.ts:184，gateway-daemon.ts:418，evolution-engine.ts:177 | 568、623 |
| 梳理未贯穿调用者模块、操作类型、策略和层级约束，禁用技能仍可能用剪枝信号触发。派发前取交集，空集结算为 curated_noop | gateway-daemon.ts:129，publication-authority.ts:437，runtime-curator.ts:401–417 | 584、623、888 |
| 同一部署双臂结果不一致仅返回 flaky，未必隔离。统一写入隔离状态，后继校准使用五次重复 | evaluation-plan.ts:164–166 | 643 |
| 同步命令幂等重试可能在原请求运行中返回 200。复用执行所有者并检查终态 | gateway-daemon.ts:438–442，operation-store.ts:359 | 438 |
| 项目身份缺失或矛盾时，读取结果可能错误地落到全局、空列表或通用错误。统一校验作用域，资产读取前初始化指针，区分未知版本、真实损坏和非法资产 | ../server/routes/rsi.ts:41、59、303，gateway-daemon.ts:208、331、373，event-feed.ts:31，genome-repo.ts:881，effective-genome.ts:582 | 313、453、789、837 |
| 缺失校准数据、无效验证器、无技能名的消融、全局快速沉淀以及来源错误的技能晋升在异步执行时才失败。改为入队前返回明确错误 | gateway-daemon.ts:378–392 | 453 |

### 4.2 横向核验和交付边界

- 会话、任务、使命在 `occurrence.ts:199` 汇合，轮次标识包含项目。调度使用作用域内的执行与审批记录（`learning-queue.ts:59–78`）。失败可重试，取消消耗窗口，子任务简报排除在父水位外（同文件第 23–38 行）。空工具证据实际聚合得到 `[]`。恢复检查执行所有者，独立作用域并行启动，待审批记录继续供恢复页读取（`recovery.ts:31–129`、`event-feed.ts:143`）。
- 实测整包差异、同包不同文件的撤销冲突、真实目录及固定会话读取、离线候选评审、出厂恢复。资产详情原已在 `effective-genome.ts:534` 使用整包层级。审批数据不足时仍保留候选。其余新增契约覆盖恢复与审批取消（705）、提交唤醒和游标及日志（743）、健康记录去重和成功重置（815）、异步与阻塞钩子双侧判级（877）。
- 指定九个文件共 62 通过、0 失败、404 次断言，耗时 222.03 秒，含新文件全部 20 项。追加检查其余 12 个未排除的后端套件共 44 通过、0 失败、141 次断言，耗时 33.16 秒。损坏对象用例按预期产生 Git 诊断。包类型检查通过，另对新测试单独执行 TypeScript 检查，诊断为零。文档检查和路由检查通过。未修改 OpenAPI 声明或数据库结构。
- 本轮未运行用户指定保护的三份测试、真实付费模型评测、大规模留出集发布或界面验收。测试中的历史部署由隔离库导入再走实际回滚，流式模型测试使用本机服务。界面复核重点为设置页单路径提交与整包恢复、待审批气泡差异和项目跳转、授权表单路径校验、保护模式下已有工具覆盖的删除与写入状态。本轮不提交或推送。

## 5. 前端修复与模拟用户真实可见 GUI 验收结果（2026-12-19）

### 5.1 已修复的前端交互与视觉缺陷
1. **待审批（`stage`）进化气泡 Diff 预览与项目跳转（`RsiEvolutionBubbleHost.tsx`）**：
   - `diff` 资源改用 `deploymentAfter?.commitSha ?? generationCommit` 作为 head，确保 `deploymentAfter` 为 `null` 的 L2 待审批气泡在批准前也能展示候选 Diff 预览与完整 Diff 展开；
   - 点击项目级通知气泡中的“查看基因组”时携带 `activeProjectDirectory()` 打开设置页，与侧边栏入口行为一致。
2. **多文件资产恢复、模块转发、受保护内置工具编辑器提示与预算校验排版（`RsiGenomePanel.tsx`、`rsi-control.ts`）**：
   - 恢复 `micro_tool` 时通过 `extraEdits` 同步删除成对 `.json` / `.ts`；恢复 `expert-squads/<id>/expert-squad.jsonc` 时通过 `extraEdits` 原子移除当前作用域下全部同包覆盖文件；
   - 手动“中枢梳理”透传当前勾选的 `selectedModules`（子集），与“运行演化周期”行为一致；
   - 打开默认受保护的内置工具提示词覆盖（`prompts/tools/*.txt`）时，在编辑抽屉显示保护提示、只读文本框并禁用写入按钮，仅保留“移除本层覆盖”；
   - 审计日志费用统一使用 `usd().format(entry.costUsd)` 本地化货币格式（`zh-CN` 展示 `US$0.0012`，`en-US` 展示 `$0.0012`）；
   - 将每日预算非法输入错误提示移出窄输入框列，改用 `.rsi-trigger-controls` 网格排布，消除视觉验收中发现的窄列折行裁切问题。
3. **工作区样本资格表单相对路径校验（`RsiQualification.tsx`）**：
   - 新增安全相对路径前端校验（拦截前导 `/`、`\`、盘符及 `..` 遍历段），标记非法输入并禁用提交按钮。

### 5.2 模拟用户真实可见浏览器（Node.js Playwright `headless: false`）全链路验收
- 隔离环境：真实 `opencorvus serve` HTTP 服务 + 本地流式 SSE 模型 + 隔离 Git 项目 `demo-release-app`，前端重新构建并通过 `check:i18n`、`check:css-tokens`、`typecheck`、`build`、`check:renderer-surface`。
- 实际交互并逐张人工复核 11 张中/英文、亮/暗色真实截图（`01-gui-sidebar-popover-zh.png` 至 `11-gui-post-rollback-en-dark.png`），全程零未捕获 `pageerror`：
  - **G1–G4**：侧边栏弹出面板确认默认 `0 / 24 小时`、`2 / 15` 进度并跳转项目级设置；实测非法窗口（`9999`）与非法预算（`-5`）实时报错禁用保存及合法值保存；实测关闭“自动学习”自动撤销“允许项目自动启用低风险变更”；实测开启/关闭内置系统工具保护开关实时显露与隐藏 `prompts/tools/bash.txt` 等内置工具提示词。
  - **G5–G7**：展开工作区样本资格面板确认已完成轮次列表；在设置页勾选 `T4` 后直接点击“中枢梳理”触发流式提炼并提交 14 文件全属性专家团 `5ebe14c3`；实测实时进化气泡（`1 项资产 · 14 个文件`、展开统一 Git Diff 且不裁切底部按钮）、“查看包文件 (14)”筛选全部 14 个包文件、手工编辑 `README.md` 提交候选、`前往专家团目录` 查看原生渲染的 3 项配置字段（boolean / text / secret）、`版本谱系与 Diff` 查看差异抽屉、`运行与回放`、`摩擦信号聚类`、`操作日志`（含本地化 `US$0.0012` 与筛选芯片）。
  - **G8**：经真实“外观”设置切换深色主题与 `en-US` 英文界面，核验全局作用域与项目作用域完整本地化；点击“Reset to Factory Baseline”后确认专家团归零、资产数从 42 降回 28、`/expert-squad/inspect` 返回 `404` 且深色回滚气泡正常弹出。
- **验收边界说明**：`staged` 审批横幅端到端人工批准需要 10 组开发与 10 组独立留出集完整评测，未在单机无付费模型隔离环境中触发真实 20 组付费重放；其后端流转已由 `publication-authority.test.ts` 与 `comprehensive-audit.test.ts` 覆盖，气泡 Diff 回退逻辑已完成源码与类型检查并随构建打包。

---

## 6. 第二轮深度扩展测试清单（域 H–M，26 项深水区/跨子系统/高级 GUI 场景）

### 6.1 Recall（第二轮要求与新发现疑点）
- 用户要求：`继续思考自进化的所有需要测试的场景，列出需要测试的checklist，调用coedx进行测试，验证和修复`
- 第二轮源码深审已定位的真实疑点：
  1. `packages/opencorvus/src/hooks/index.ts:129,180`：调用 `EffectiveGenome.resolveHooksJson({ scope: "project" })` 与 `{ scope: "global" }` 未绑定显式 `projectDir` 对应的 `projectID`，在脱离 `ProjectInstanceContext` 调用时可能漏加载项目基因组钩子或无法按 ID 抑制被项目层覆盖的全局钩子。
  2. `packages/opencorvus/src/rsi/invariant-verifier.ts:43,75`：Hook 目标 URL 校验未覆盖 `password`、私网/回环/元数据 IP、非 `http(s)` 协议与畸形 URL（可能抛原始 `TypeError`）；`checkInstructions` 仅扫描 `prompts/` 与 `*.md`，遗漏了 `overrides/models/<family>/prompts/*.txt`。
  3. `packages/opencorvus/src/rsi/skill-crystallizer.ts:128,295,330`：`propose` 未接收 `allowedModules` 约束、`requestID` 使用 `Date.now()` 而非 `run.attempt`、`listSkills` 谱系递归 CTE 缺少深度上限；同时需明确 `skills/action` 的 `"activate"` 动作在当前无变更 `noop` 契约下的行为与界面一致性。
  4. 尚未深度验证的边界：Global 作用域全 6 类资产（含 `expert-squads/**`、`hooks/hooks.json`）的宿主机绝对路径/密钥防泄露、`evaluator.ts` `qualifiedFamilies` 全矩阵、`retention.ts` `reclaimReplayWorkspaces`/`applyRsiRetention`、`micro-tool-provider.ts` Ajv + `\u2028`/`\u2029` + 只读/超时实测、`session-pin.ts` 并发与损坏载荷、`GatewayRsiDaemon.stop()` 排空、以及高级 GUI 交互（三方冲突合并抽屉、激活谱系 `/revert` 与冲突提示、受保护内置工具覆盖编辑抽屉、待审批气泡 Diff、样本表单路径/JSON 校验）。

### 6.2 域 H：跨子系统真实运行时接线（Runtime Wiring & Live Integration）
- [x] **H1 提示词四层解析贯穿全部运行消费者**：`SystemPrompt`、`PrimaryAssistantRegistry`、`HelperAgentRegistry`、`RuntimeTemplateRegistry`、`Orchestrator` 均遵守 4 层叠加、模型切片、`SessionGenomePin` 与出厂逃生舱。
- [x] **H2 基因组 Declarative Hooks 跨项目合并与信任边界**：`hooks/index.ts` 在传入显式 `projectDir` 时正确解析 `projectID`，加载项目基因组钩子并按稳定 Hook ID 覆盖同 ID 全局钩子（绝不重复执行）。
- [x] **H3 QuickJS WebAssembly Micro-Tools 实载与安全边界**：`RsiGenomeMicroToolExtension` + `Ajv` 完整 Schema（`enum`/`pattern`/`minimum`/`additionalProperties: false`）、Unicode 行分隔符（`\u2028`/`\u2029`）参数安全序列化、`readonly: true` 阻断写入、`timeout_ms` 超时收敛、`ToolCapabilityInventory.snapshot().revision` 随变更递增且跨项目/固定会话隔离。
- [x] **H4 Genome Skills 原子物化与 `ablate` 联动移除**：`Skill` 目录按 `GenomeTreeCache.cacheIdentity` 隔离并原子物化、`source_type: "genome"` 暴露、配套 `required_tools` 校验、`ablate` 模式同步移除技能+专属微工具+关联钩子。
- [x] **H5 全入口生产结算接线（Session / Task / Mission）**：`completed-reply`、`task-root-ingress-delivery`、`task-api` 取消、`mission/execution-closure` 均在终态原子写入去重 `observe` 记录，行政关闭不重复记账，重放会话不进入生产学习。

### 6.3 域 I：安全边界、全局防泄露与不变量深水区
- [x] **I1 Hook 目标 URL 安全校验**：`InvariantVerifier.dependencies` 拦截 `allow_private_network`、带 `username` 或 `password` 的凭证 URL、私网/回环/元数据地址（`localhost`、`127.0.0.1`、`::1`、`169.254.169.254`、`10.*`、`172.16-31.*`、`192.168.*`、`0.0.0.0`）、非 `http:`/`https:` 协议及畸形 URL，统一返回 `RsiDomainError("hook_destination_denied")`。
- [x] **I2 指令去重覆盖模型家族切片与全部提示词**：`InvariantVerifier.checkInstructions` 同时覆盖 `prompts/**`、`*.md` 与 `overrides/models/<family>/prompts/**`，准确拦截超 128 Token 重复块并标记高相似块供评审。
- [x] **I3 Global 基因组防私有路径与密钥泄露（全 6 类资产）**：Global 作用域提交含宿主机绝对路径或敏感凭据的 `prompt`、`skill`、`micro_tool`、`hook`、`meta` 或 `expert_squad` 文件均返回强类型错误。
- [x] **I4 前缀 Token 预算硬门禁**：`InvariantVerifier.prefix` 验证空样本报 `evaluation_incomplete`、超可用上下文 / 最大单次增量 >512 / Tier <=2 时 P95 增幅 >3% 报 `prefix_budget_exceeded`、合法增幅返回准确百分比。
- [x] **I5 技能结晶器策略对齐、防循环与 `activate` 语义澄清**：`SkillCrystallizer.propose` 遵循有效 `allowedModules`、重试使用 `run.attempt` `requestID`；`listSkills` 谱系递归查询具备深度上限与防环保护；核查并理清 `skills/action` 中 `"activate"` 语义。

### 6.4 域 J：评测资格认证、模型切片、前缀门禁与精英库深测
- [x] **J1 `qualifiedFamilies` 全前置条件矩阵**：正向验证过期胶囊、`meta_holdout` 胶囊、模型/运行时漂移、策略禁用模块、未结算预算预留、候选臂失败、缺失证据字段均拒绝认证。
- [x] **J2 模型家族切片隔离认证**：仅修改 `overrides/models/<family>/**` 要求家族匹配且留出集存在基线失败→候选通过实证；混合修改切片与共享资产禁止单模型认证。
- [x] **J3 Global 跨项目泛化涵盖 `expert_squad` / `skill` / `prompt`**：强制 >=5 独立项目、每项目 <=35%、>=2 留出项目与 99% 重采样下界。
- [x] **J4 摩擦收集器与前缀缓存回归数学边界**：验证 30 组 14 天内可比观测、连续 3 次跌幅 >=15pp 且超 3 倍 MAD 触发 `prefix_cache_regression`，以及 `sanitizeMemoryText` 脱敏。
- [x] **J5 MAP-Elites 维度分桶与父代轮换边界**：不同 `verifier` / `provider` / `model` / `environment` / `deployedBaseline` 严格隔离，已回滚/撤销/暂存代不进入精英池。

### 6.5 域 K：持久化清理、工作区回收、损坏恢复与并发竞态
- [x] **K1 `reclaimReplayWorkspaces` 安全回收边界**：仅删除已终态 `rsi_capsule_run` 对应的 `oc-replay-<uuid>-<rand>` 目录；保留运行中、符号链接、未知 ID 或无关临时目录。
- [x] **K2 `applyRsiRetention` 分层压缩与证据链保全**：30 天 trace/diff、90 天已拒绝诊断、180 天常规诊断按阈值压缩，100% 保留费用、验证判决、激活与事件游标。
- [x] **K3 `SessionGenomePin` 并发竞态与损坏载荷**：并发 `ensureSessionGenomePin` 收敛至唯一 `session_control` 事件；损坏载荷报 `genome_corrupt`，缺失 `factory_revision` 报 `factory_revision_unavailable`。
- [x] **K4 守护进程优雅停机与排空**：`GatewayRsiDaemon.stop()` 停止接单、取消在途操作并等待结算，重复调用幂等，停机期间提交返回 `provider_unavailable`。
- [x] **K5 重放协调中止清理（`replay-coordination.ts`）**：任务/使命重放遇中止或 `apiModelID` 漂移时取消底层 Task/Mission 不留孤儿运行任务。

### 6.6 域 L：离线事件收件箱状态机与跨重启同步
- [x] **L1 离线事件收件箱状态机与服务端契约**：验证 60 秒窗口聚合项目低风险激活、关键事件（`breaker`/`stage`/`supersede`/`quote_overrun`）独立置顶、同 `operationID` 终态清理旧 `stage`、`gatewayInstanceID` 变更重置、`410 event_cursor_expired` 跳至 `retainedFrom` 并以 `recover=true` 恢复。

### 6.7 域 M：模拟用户真实可见 GUI 深度场景（Round 2 Visible Chromium `headless: false`）
- [x] **M1 并发编辑三方冲突解决抽屉（`rsi.draft.conflict`）**：验证 409 冲突触发三方补丁视图与“已核对最新内容”恢复提交流程。
- [x] **M2 激活谱系选择性撤销（`RsiLineageView`）**：验证无重叠撤销提交成功与有重叠撤销弹出 `rsi.lineage.conflict` 及受影响路径/激活 ID。
- [x] **M3 受保护内置工具已有覆盖的编辑抽屉状态**：验证保护警告横幅（`[data-ui="rsi-builtin-editor-protected"]`）、只读文本框、禁用提交按钮与“移除本层覆盖”恢复生效。
- [x] **M4 L2 待审批进化气泡与项目上下文跳转**：验证 `kind: "stage"` 气泡预加载候选 Diff 预览且点击“查看基因组”保留项目目录上下文。
- [x] **M5 工作区样本资格表单路径与 JSON 双重前端校验**：验证非法路径（`../escape.txt`、`C:\abs.txt`）标记非法禁用提交、非法 JSON 报错、合法路径+JSON 激活提交。

## 7. 第二轮后端审计与验证（2026-12-19）

### 7.1 Recall 与实施方案

- 用户要求第二轮逐项审计 H–K 和静态检查 L，给主任务留下 L/M 可见浏览器复核项。保持用户指定并行路径和本文件既有第 6 节原样，不操作 Git 暂存、提交或推送，不动界面及其测试，不再次委托。仅在 `packages/opencorvus/test/rsi/deep-integration-audit.test.ts` 增补后端正向契约，执行指定九套测试、包类型检查、文档和路由检查。
- 已读仓库规则、本清单、当前基因组架构、专家团及演化记录、包脚本、现有专项测试。全仓检索定位钩子只有 `DeclarativeHooks.loadHooksForDirectory` 消费两层投影，专家团桥已有注册目录解析，网络代理已有私网判断。四处生产结算汇入 occurrence，恢复、定时执行与提交共用操作存储，重放经 coordinate 调度。资格由 publication-authority 调用 evaluator，精英库独立读取已发布计划。结晶有普通与元评测两个入口，前端操作共用双路由。
- 先修目录身份与一次性钩子合并、目标和模型切片检查、全局文件校验，再核验提示词、工具、技能与终态归属。现有解析依赖环境项目，原始模型路径在编译时会折叠，路径规则只识别部分宿主路径，终态查询内联依赖固定版本。风险包括跨项目串用、漏报和重复记录。以真实隔离项目、固定会话、运行工具及数据库收据核对。
- 沿策略交集限制结晶决策和尝试身份，限制父链查询。核对已部署技能的同内容操作。以冻结计划、双臂、费用和激活事实核对 J/K，覆盖过期、漂移、重试、撤销、停机和跨项目回收。现有选择性撤销与回滚有不同的持久化身份，停机与异步恢复存在交错窗口，须按事实判定。沿用现有路由和存储结构。尚未验证真实付费评测、可见界面或跨进程竞态。

### 7.2 后端根因、修复与验证索引

下表代码位置相对 `packages/opencorvus/src/`，未带目录的源码均在 `rsi/`。测试位置均为 `packages/opencorvus/test/rsi/deep-integration-audit.test.ts`。界面仅静态阅读，测试使用隔离目录、真实数据库、真实工具执行器和本地流式服务。

| 域 | 根因、处理与证据 | 新测试行 |
| --- | --- | --- |
| H1 | `session/loop.ts:1941–1952` 和 `orchestrator/agent.ts:518–535,1531–1550` 先固定模型及配置，再解析提示。`session/system.ts:257–283`、主助手、辅助助手、运行模板消费同一解析器。实测共享层、家族、项目、固定历史与出厂切换。编排器核到实际调用点和核心提示资产，未运行完整编排模型回合 | 182 |
| H2 | 两次按环境解析会丢失显式目录，且跨异步读取可能混合部署。`project-identity.ts:4` 抽出专家团注册目录解析，`hooks/index.ts:131,179` 与 `effective-genome.ts:423` 按同一已合并版本拆分两层；同事件同名只保留项目条目。本地文件仍须信任。真实加载入口名为 `DeclarativeHooks.loadHooksForDirectory` | 229 |
| H3 | 注册相同模式标识会使重复编译冲突，原始参数作为脚本字面量，工具修订遗漏实现，跨项目环境也可能用到上一项目固定版本。`genome-repo.ts:83`、`micro-tool-provider.ts:7,88` 隔离模式注册并转义两个行分隔符后解析数据，`tool/capability-inventory.ts:39` 纳入代码，`effective-genome.ts:342` 校验当前项目。验证枚举、模式、下界、额外属性、真实只读写入拒绝和 500 毫秒超时、扩展注册、项目与固定版本隔离。修订是内容标识而非数值计数器 | 272、304、353 |
| H4 | 混合匹配器保留已消融的字面工具名会使剩余依赖不可解析。`effective-genome.ts:370–403` 移除独占工具、整包、仅对应它的钩子并修剪混合列表。并发物化和来源经 `skill/skill.ts:281–310,341–359`、`skill/manager.ts:928` 复核 | 405 |
| H5 | `occurrence.ts:235–251` 原将回合错误内联到固定事件，未固定会话误报完成，改用左连接并识别错误终止。任务成功观察受空闲通知限制，编排器直接耗尽也漏记。统一在 `engine/task-root-ingress-disposition.ts:151` 首次写入处结算，覆盖 `engine/task-root-ingress-delivery.ts:1435–1447`、`task-api/index.ts:3122`、`orchestrator/agent.ts:257`。会话、使命工具和关闭经 `session/completed-reply.ts:376–402`、`mission/execution-closure.ts:1141` 汇合。按项目、入口和处置身份去重，重放项目或会话被排除，行政关闭与新输入分开 | 448、1424、1479 |
| I1 | 原只检查用户名，格式错误可能先被通用模式吞掉。`invariant-verifier.ts:34–57,72`、`hooks/matcher.ts:145`、`genome-repo.ts:287`、`effective-genome.ts:130` 统一解析，复用网页地址及私网主机判断，拒绝私网授权、凭据、保留目标、映射地址、非法协议和格式，返回 `hook_destination_denied`。域名解析后的地址检查仍由执行器负责 | 523 |
| I2、I4 | 模型切片编译时被折叠或省略，相似性还取决于遍历顺序。`invariant-verifier.ts:103,115–121`、`generation-basis.ts:176–180` 同查物理树和有效树，任一侧变更均评审。前缀原契约通过空样本、容量、512 增量、低层级第 95 百分位 3% 和合法百分比检查 | 598、665 |
| I3 | 只检查差异且路径规则遗漏用户根目录、非拉丁名和转义分隔符，脱敏遗漏独立凭据。`genome-repo.ts:320–358,378` 统一检查全局候选树中六类文件，避免错误回显注册路径。复用 `util/inline-credential.ts:2`、`mcp/discovery.ts:30`、`memory/sanitize-text.ts:21`。烟测错误为 `unsanitized_global_asset`，发布边界沿用 `invalid_genome` | 610、965 |
| I5 | `evolution-engine.ts:141–164` 和 `meta-evaluation.ts:189` 传入允许模块，`skill-crystallizer.ts:139–141,183–217,303,339–345` 限定模型动作、验证输出、以尝试号标记请求，谱系查重并限深 256。原激活会将部署内容原样写回，离线还先要求模型。`publication-authority.ts:423–429` 直接按部署核对本层技能，已部署返回受理后 `noop / no_changes`，找不到返回 `generation_not_found`。不变更归因生命周期或创建新版本 | 679、1331 |
| J1–J3 | 仅按部分字段和剩余家族数量判断，单次重复缺失仍可能过线。`evaluator.ts:183–237` 核对冻结计划、完整基线、校验器、运行环境、成员快照与全部最终双臂轮次。实测过期、元留出集、模型及物理请求模型、提供方、禁用模块、未结预算、候选失败、三种缺失引用和重复编号的审批错误，及切片混改、错误家族、无留出收益。技能、提示和专家团各经四项目拒绝与五项目通过，另测重采样下界 | 866、923、938 |
| J4、J5 | `friction-collector.ts:41` 在浮点精度内保留恰好 15 个百分点的跌幅及严格三倍中位绝对偏差条件。选择性撤销不写回目标操作状态，`quality-diversity.ts:78–81` 通过已激活或获批逆向操作关联目标激活。验证 14 天窗口内 30 个基准加 3 次下跌、脱敏、分桶、父代轮换、待审批及撤销过滤 | 965、984 |
| K1、K2 | `retention.ts:12–19` 收紧工作区名称为完整通用唯一标识符及六字符后缀，按明确终态和结束时间回收。实测运行中、链接、未知及无关目录的保留清单。30、90、180 天边界核对判决、费用、激活与游标 | 1038、1072 |
| K3 | 只查控制类型会把损坏的类型字段误认为首次固定。`session-pin.ts:59–88` 普通读取和事务读取共享解析，按事件引用及控制类型识别，区分 `genome_corrupt` 和 `factory_revision_unavailable`。两个独立进程竞争同一会话，验证唯一持久事件和出厂退出后原版本 | 1141、1222 |
| K4 | `gateway-daemon.ts:91,105–110,138–142,170,378` 先发布停机状态并约束提交和维护，`operation-store.ts:350–361` 仅取消运行态，避免刚提交待审批的操作在执行函数返回前被误拒。复核同时停机、排空、重启、待审批保留 | 1248、1516 |
| K5 | 任务入口缺少与使命一致的物理模型核对，使命草稿创建中止后仍可能发起派发。`replay-coordination.ts:21–35,96–97` 共用模型核对并检查中止信号，在已创建对象的清理保护范围内退出。实际验证建单中断后的任务已结算、使命已关闭与两入口漂移错误 | 1386、1424 |

### 7.3 留给主任务的可见浏览器复核项（L/M）

- `packages/overlay/src/services/rsi-event-inbox.ts:19–52,82–133` 按项目和首条时间聚合 60 秒内低层级激活，关键项独立，同操作后续事件清理待审批。410 从 `retainedFrom` 加恢复参数续读，与 `rsi/event-feed.ts:125–155` 一致。第 128 行仅在游标改变或收到新页时同步，另一标签页仅关闭气泡时，聚焦仍会显示旧项。建议聚焦也应用已持久化的同游标内容。第 122 行实例改变先置空标识，下一次成功取身份才清理旧界面，建议当场解绑旧记录并清空内存。
- `RsiGenomePanel.tsx:1578–1598` 以评测生命周期决定是否显示激活，但列表都是已部署技能。建议展示“已部署”并另列贡献状态，保留晋升和归档。`RsiGenomePanel.tsx:635–647,2155–2189` 冲突显示两份相对原稿的差异，确认保留草稿、切换基线。确认时取当前概览身份，概览慢于最新资产时可能再次触发冲突，建议对齐部署身份后才允许确认。
- `RsiLineageView.tsx:22–61,102–113` 冲突已提取路径及后续激活标识，提交后只报受理。建议按操作标识复核最终状态。切换项目时也应清理已有反馈并绑定网关实例。`RsiOperationDetails.tsx:55–64,134–146` 用关联链收费行判定状态却显示单操作金额（`operation-store.ts:85–86,115–126`），审批操作可能将有费用的关联链标为未计费，已释放项还会重复显示标签。建议区分本操作和关联链计费口径。
- `RsiGenomePanel.tsx:2105–2107` 保护条件覆盖整个工具提示目录，后端 `factory-assets.ts:229–238` 只保护内置或保留工具。请验证自定义工具可编辑性、已保护覆盖的删除、待审批气泡项目上下文及样本表单。以上行号按审阅时工作区记录，界面有并行改动。本轮未改界面、未运行界面自动化或可见浏览器。

### 7.4 最终验收结果

- 指定命令 `bun test --timeout 30000` 共 **71 通过、0 失败、646 次断言，265.13 秒**。各文件通过数如下。损坏版本用例 A5/F2 主动触发了 Git 版本和对象诊断，该用例通过。
  - `deep-integration-audit.test.ts` 27、`comprehensive-audit.test.ts` 20、`expert-squad-evolution.test.ts` 3、`invariant-verifier.test.ts` 10、`audit-retention.test.ts` 1、`skill-attribution.test.ts` 4、`generalization.test.ts` 3、`quality-diversity.test.ts` 1、`meta-evaluation.test.ts` 2。
  - 新增 27 项按首次归属计数为 H 9 项（含 H5/K5 共用场景）、I 6 项、J 5 项、K 7 项。各项行为和测试行号见 7.2。J1–J3 先建立满足判定的真实冻结计划和费用记录，再逐项改变条件并通过正式审批执行器核对 `rejected / generation_not_promotable`。配对测量值由测试数据提供，未发起付费重放。
- 补充 `occurrence-settlement`、`operation-recovery`、`effective-genome`、`evaluation-plan`、`publication-authority`、`trigger-confidence` 六个后端套件共 **39 通过、0 失败、144 次断言，72.75 秒**。两次运行共 110 项、790 次断言。
- 本轮后端改动完成后，`bun run --cwd packages/opencorvus typecheck` 首次验收退出码 0。包配置排除测试目录，另按相同编译配置对新增测试做语法和语义诊断，结果为 0。`bun run docs:check` 首次通过（458 项操作、28 组），`bun run api:routes-check` 首次通过（6 条规则、40 个文件）。
- **共享工作区复查**：并行浏览器路由在首次验收后发生改动。最后一次包类型检查退出码 1，仅报告 `src/server/routes/browser-extension.ts:37` 的 TS2554（`relay.status` 参数数量）及 `src/server/routes/browser.ts:52` 的 TS2339（`BrowserUseService.operatorAttachTab` 缺失）。文档及路由复查均退出 1。用仓库真实生成器在隔离环境与 `packages/sdk/openapi.json` 逐项比较，仅 `/browser/sessions/open`、`/browser/{browserSessionID}/tabs/attach`、`/browser/{browserSessionID}/viewport` 三处差异。两组自进化入口共 32 项操作和共享组件一致。本任务未更改路由声明、数据库结构、持久化格式或并行浏览器工作。浏览器任务补齐服务接口及生成物后需重跑上述三项检查。
- 第 7.1 节计划阶段尚待验证的跨进程竞争已通过。未运行用户保护的测试、完整付费发布、界面自动化或可见浏览器验收。第 6 节为用户原有清单，勾选状态未改动。按本轮明确指令不暂存、不提交、不推送。

### 7.5 主任务 L/M 前端缺陷收口与可见浏览器全链路复核（2026-12-19）

- 针对 7.3 节审阅发现的 4 项前端缺陷全部完成代码修复：
  1. `packages/overlay/src/services/rsi-event-inbox.ts`：聚焦时按同游标应用已持久化变更，并在 `gatewayInstanceID` 变化时立即解绑旧记录与清空内存；
  2. `packages/overlay/src/components/settings/RsiGenomePanel.tsx`：冲突确认对齐最新部署身份、修复 `<Show when={Boolean(...)}>` 避免刷新误重挂 `RsiLineageView`；
  3. `packages/overlay/src/components/settings/RsiLineageView.tsx`：切换作用域/权威时清理历史冲突提示；
  4. `packages/overlay/src/components/settings/RsiOperationDetails.tsx`：区分单操作待结算状态与关联链费用口径，移除重复 `released · released` 标签。
- 在隔离服务与可见 Chromium（`headless: false`）下完成全部 12 组场景、13 张截图人工逐张复核（详见 [2026-12-19-rsi-right-dock-and-animated-bubbles.md](2026-12-19-rsi-right-dock-and-animated-bubbles.md) 第 4 节），**M1–M5 全部闭环通过且零 `pageerror`**。
