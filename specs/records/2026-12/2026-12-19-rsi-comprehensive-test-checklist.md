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
