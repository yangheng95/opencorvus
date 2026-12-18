# 基于 Gateway 的全局 Git 基因组自进化（RSI-Native Harness）与自动技能沉淀架构实施方案

> 日期：2026-12-19
> 工作树分支：`feat/rsi-native-gateway-genome`
> 范围：`packages/opencorvus/src/rsi/*`、`src/storage/*`、`src/session/*`、`src/agent/*`、`src/tool/*`、`src/skill/*`、`src/hooks/*`、`src/memory/*`、`src/server/routes/{global,gateway,expert-squad}.ts`、`packages/plugin`、`packages/sdk`、`packages/overlay`、`packages/web`、`expert-squads/builtin` 及 `specs/**`

---

## Recall

### 1. 用户原始要求
1. **核心诉求**：
   - “我想做一个 RSI（Recursive Self-Improvement，递归自我改进）原生的 harness，但是现在的专家团演化的模式还是太 old school，是 AI 给的 sloppy 方案，如果真要做，怎么设计才好，先调查再分析再给我方案”
   - “基于 gateway 的全局自进化？除了专家团，系统的 prompt，skill 和等等任何东西皆可版本化进化。调查分析这个思路”
   - “开新 worktree 实施”
   - “BTW，自动沉淀 skills 还是一个缺口”
2. **核心目标归纳**：
   - 彻底退役老旧、官僚化、仅限单专家团纯文本修改的 `builtin/evolution-lab`（7 角色 + 9 Artifact ABI）与无验证字符串盲改路径 `feedback-revision.ts`（`evolve_expert_squad_from_feedback`），消除双源。
   - 建立基于常驻全局 Gateway 控制面的 **Git 原生分层基因组（Mutable Harness Genome：`Factory → Global Genome → Model-Family Slice → Project Genome`）**，将系统核心 Prompt、模式/角色底座 Prompt、工具使用引导、内置与自动沉淀 Skills、QuickJS WASM（WebAssembly，网页汇编）微工具、声明式生命周期 Hooks 以及 Meta-RSI 元策略本身统一纳入版本化、可 Diff、可分叉、可一键原子回滚的演化体系。
   - 补齐 **自动沉淀与生命周期演化 Skills（Automatic Skill Crystallization）** 闭环：从真实多步排障成功轨迹与用户纠偏中自动流式蒸馏/精炼结构化可执行 Skill 或只读 WASM 微工具，实时统计调用率与胜率，支持跨项目脱敏晋升与低效自动剪枝。
   - 建立融合 **DGM-H（Hyperagents）+ Meta-Harness（`.rsi-view` 原始轨迹文件系统）+ RRSI（帕累托谱系采样、退火编辑预算、反过拟合 Critic、纯减法 Ablation Pruner）** 的双速正则化自进化引擎，并提供完整的 Gateway/Global API（Application Programming Interface，应用程序编程接口）与中英双语 Overlay 设置管理界面。

### 2. 验收指标
1. **数据库无损增量迁移与门禁零漂移**：
   - 保持已交付 `OCV2_BASELINE_DDL`（版本 1）逐字节不变，通过 `incrementalTables` 新增 `OCV2` 第 14 版增量迁移（`rsi_genome_pointer`、`rsi_genome_generation`、`rsi_friction_event`、`rsi_eval_capsule`、`rsi_skill_telemetry`）。
   - `bun run check:database-migrations`、`bun run check:control-state-redundancy`、`bun run check:control-lease-owners`、`bun run check:module-topology`、`bun run check:package-topology` 全部零错误通过。
2. **Git 原生分层基因组与 KV Cache（键值缓存）零退化**：
   - `Global Genome` 与 `Project Genome` 均为真实标准 Git 仓库，每次演化对应一个带 `genome.json` 的真实 Git Commit，支持标准 `git diff`、帕累托多分支指针与毫秒级原子回滚（`active_commit`、`last_known_good_commit`、`factory` 逃生舱）。
   - `GenomeOverlayResolver` 打通 `SystemPrompt`（`system.txt`）、`PrimaryAssistantRegistry`（`coding.txt`/`chat.txt`/`mission-core.txt`）、`HelperAgentRegistry`（`compaction.txt`/`memory.txt`/`prediction.txt`/`title.txt`）、`RuntimeTemplateRegistry`（13 个 `*-core.txt`）、`ToolRegistry`（工具描述引导覆盖，严格保持参数 JSON Schema 不变）、`Skill` 目录（支持覆盖内置 Skill）、`DeclarativeHooks`（`hooks.json` 叠加）与 `ExtensionHost`（QuickJS WASM 微工具热挂载）。
   - 会话首次装配前缀时将 `{ global_commit, project_commit, model_family }` 写入不可变 `SessionEventTable`（`control_kind: "genome_pin"`），会话存活期内静态前缀恒定不变，活跃长程任务 KV Cache 零失效。
3. **自动沉淀 Skills 与双速正则化 RSI 闭环**：
   - 宿主零 LLM（Large Language Model，大语言模型）成本采集结算会话摩擦信号（`tool_error_storm`、`repeat_call_loop`、`human_correction`、`post_session_git_edit`、`cache_hit_drop`）并自动蒸馏 `rsi_eval_capsule`（`hot` / `anchor_holdout` / `ood_holdout` 三桶物理隔离）。
   - `CrossSessionMemoryCoordinator` 集成快回路 `SkillCrystallizer`：对攻克多步摩擦或含用户流程纠偏的已结算根会话，流式（`LLM.stream`）执行 `noop | create | refine | crystallize_micro_tool`，经 `verifyGenomeSmokeBoot` 自检后提交 Tier 1 Project Genome Commit；`SkillTool` 与会话结算自动回写 `rsi_skill_telemetry`（`invocations`、`helped_count`、`failed_count`、`reverted_count`），驱动自动晋升与剪枝标记。
   - `RsiEvolutionEngine` 与 `GatewayRsiDaemon` 实现跨项目摩擦聚类、`.rsi-view/` 原始轨迹只读投影（物理屏蔽 Holdout）、Pareto 父代采样、4 级风险分层预算提议、隔离沙箱评测、独立 Critic（反过拟合 + 全局脱敏防跨项目污染）与 Ablation Pruner（纯减法剪枝），支持 L1 自动生效（可一键回滚）与 L2 暂存审批。
4. **旧方案彻底减法清理（单一事实源）**：
   - 删除 `expert-squads/builtin/evolution-lab/**`、`packages/opencorvus/src/expert-squad/{evolution-*,feedback-revision,mutation-authorization}.ts`、`packages/opencorvus/src/tool/expert-squad-feedback-revision-tool.ts`、`packages/plugin/src/expert-squad-evolution*.ts`、`packages/overlay/src/components/settings/ExpertSquadEvolutionPanel.tsx` 及对应旧脚本与过期测试；保留 `ExpertSquadMutationReceiptTable` 与 `GET /expert-squad/mutation-recovery` 以兼容 `OCV2` 基线与安装包故障恢复证据。
   - 重新运行 `bun ./script/generate.ts` 及 `packages/web` 生成脚本，确保 OpenAPI、SDK、API 文档与官网专家团注册表一致无漂移。
5. **Gateway/Global API、Overlay 双语界面与真实可见 GUI 视觉验收**：
   - `/global/rsi/*` 与 `/gateway/rsi/*` 路由完整暴露概览、版本谱系、Git Diff、按需技能沉淀/演化/剪枝触发、L2 审批晋升、一键回滚、策略编辑与沉淀技能治理。
   - Overlay 设置页新增「自进化与基因组（Self-Evolution & Genome）」面板（`RsiGenomePanel.tsx`），完整接入 `zh-CN` / `en-US` 双语与设计令牌门禁（`check:i18n`、`check:css-tokens`）。
   - 启动隔离目录真实开发服务器，通过 Node.js 启动用户可见 GUI（Graphical User Interface，图形用户界面）Playwright 浏览器打开 `http://localhost:<port>/ui`，真实交互验证全局/项目基因组切换、版本 Diff、沉淀技能遥测、一键回滚及中英文/亮暗主题视觉表现并人工复核截图。

### 3. 硬约束（源自 `AGENTS.md`）
- 单一事实源，禁止 fallback（后备路径）、旧协议兼容层、双读写与影子状态；新架构落地同步删除旧 `evolution-lab` 与 `feedback-revision`。
- 所有 LLM 调用必须流式（`LLM.stream`），禁止新增非流式批量调用。
- 禁止合成隐藏消息或 Host 端硬编码工具选择状态机；Kernel 只负责权限边界、数据完整性、Smoke Boot 契约校验、预算熔断与隔离评测。
- `runtime/*` 微内核模块（`agent-loop.ts`、`extension-host.ts` 等）严禁反向依赖业务域模块（遵守 `check:module-topology`）。
- 仅编写聚焦正向契约测试；禁止负向测试与任何 UI 自动化测试；UI 验收使用 Node.js + 可见 GUI 浏览器截图人工复核。
- 全程在授权隔离工作树 `d:\myhexin-local\opencorvus-rsi-genome` 实施，严禁触碰主工作树 `d:\myhexin-local\opencorvus` 中并行的未提交改动；收敛阶段核查主工作树安全状态并按规范完成提交与推送。

### 4. 已读资料与全仓搜索结果
- **架构与历史规格**：`AGENTS.md`、`specs/current/architecture/{README,02-data,03-control,04-extensions,05-config,17-code-work-agent-platform,inspect-benchmark,project-memory}.md`、`specs/records/2026-12/{2026-12-17-codex-progressive-cross-session-memory,2026-12-18-dynamic-expert-squad-sota-refactor}.md`。
- **外部权威前沿文献（2025–2026）**：
  - Sakana AI *Darwin Gödel Machine (DGM)*（开放谱系档案库 + 代码级自修改）；
  - Meta AI *Hyperagents (DGM-H)*（`arXiv:2603.19461`，任务层与元改进层同构可编辑真递归）；
  - Stanford IRIS Lab *Meta-Harness*（`arXiv:2603.28052`，原始轨迹与历史候选文件系统直读消除摘要瓶颈）；
  - Google Research *RRSI: Regularized Recursive Self-Improvement of Agent Harnesses*（2026.09，退火编辑预算、反过拟合 Critic 与消融减法 Pruner）；
  - *Live-SWE-agent* / *Evo-Harness* / *SkillHone* / Letta *Context Repositories & Sleep-Time Compute* / Nous Research *Hermes Agent Gateway*。
- **全仓源码与门禁扫描**：
  - 旧演化链路：`expert-squads/builtin/evolution-lab/**`、`packages/opencorvus/src/expert-squad/{evolution-*,feedback-revision,mutation-*,manager}.ts`、`packages/plugin/src/{tool,expert-squad-evolution*}.ts`、`packages/opencorvus/src/tool/{expert-squad-feedback-revision-tool,tool-id-catalog,tool-manifest}.ts`、`packages/opencorvus/src/server/routes/expert-squad.ts`、`packages/overlay/src/components/settings/{ExpertSquadPanel,ExpertSquadEvolutionPanel}.tsx`。
  - Prompt/Skill/Tool/Hook/Memory/Session 挂载链路：`packages/opencorvus/src/session/{system,prompt-assembler,loop,index,event-log}.ts`、`src/agent/{primary-assistant-registry,helper-agent-registry,runtime-template-registry,native-agent-materializer}.ts`、`src/tool/{registry,global-tools,run-script,skill}.ts`、`src/skill/{skill,manager,builtin-source}.ts`、`src/hooks/{index,runtime}.ts`、`src/runtime/extension-host.ts`、`src/memory/{cross-session-coordinator,rollout-summary}.ts`、`src/server/routes/{global,gateway}.ts`。
  - 门禁脚本：`packages/opencorvus/script/{control-state-redundancy-check.ts,check/control-lease-owners.ts,check/module-topology.ts,check/database-migrations.ts}`、`script/{generate.ts,generated-artifacts.ts,public-package-release.ts}`、`packages/web/{test/website-registry.test.ts,test/platform-facts.test.ts,src/content/squad-compositions.ts}`。

---

## 一、深度根因与影响面分析

1. **可观察现象与直接触发点**：
   - 现有专家团演化需要人工显式启动 `builtin/evolution-lab`，经历 7 个角色与 9 类 JSON Artifact 流转才能修改单个专家团的静态 Markdown 文本，日常高频使用中系统核心 Prompt、工具引导、内置技能和生命周期钩子完全无法从实战经验中进化，也无法自动沉淀可复用 Skills。
2. **数据流与控制流根因及旧路径未根治原因**：
   - **静态编译封死**：`system.txt`、`coding.txt`、`compaction.txt`、15 个 `*-core.txt`、13 个工具描述 `.txt` 及内置 Skills 全部在编译期静态绑定，缺少运行时版本化 Overlay 解析层。
   - **T5 文本天花板与单点盲改**：`compareCandidateIntegrity` 硬禁止可执行脚本/工具/钩子演化；`feedback-revision.ts` 直接做无回归验证的字符串替换，且无 Pruner 剪枝导致长期提示词膨胀。
   - **信息瓶颈与作用域孤岛**：多层角色摘要掩盖原始工具失败现场；缺少跨项目 Gateway 级摩擦聚类与活体回归库（Living Eval Bank）。
3. **横向共享机制审计**：
   - **生产入口与 Session 轮次**：覆盖 `Chat` / `Work` / `Coding`（`assistant`）、`Task`（`root` 及投影子代理）、`Mission`（`mission`）与 Gateway 渠道入口；所有 Session 统一在首次前缀装配时通过 `SessionEventLog` 钉扎 `{ global_commit, project_commit, model_family }`，确保同会话多轮、中断重启恢复及 Session Fork 前缀一致。
   - **并发与多项目隔离**：每个 Genome Git 仓通过进程内 keyed lock + Git 原子指针更新串行化提交；`Project Genome` 按 `project_id` 物理隔离目录与数据库记录；晋升 `Global Genome` 强制经过跨项目频次门槛与路径/凭据脱敏门禁（`assertGlobalGenomeSanitized`）。
   - **故障恢复与防自砖**：`verifyGenomeSmokeBoot` 在任何 Commit 激活前完成全量 Schema、Skill frontmatter、Hooks 配置与 QuickJS TypeScript 编译自检；连续启动/协议异常超阈值自动原子回切 `last_known_good_commit`，并支持 `OPENCORVUS_GENOME_MODE=factory` 无条件回退编译期出厂基线。

---

## 二、模块划分与实施清单

### 模块 1：SQLite `OCV2` v14 增量迁移与数据模型（`src/rsi/rsi.sql.ts`）
- 新增 5 张表并登记至 `src/storage/schema.ts`、`src/storage/ddl.ts`（`incrementalTables` + `RSI_GENOME_DDL`）与 `src/storage/migrations/index.ts`（version 14）：
  1. `rsi_genome_pointer`：管理 `"global"` 与 `"project:<project_id>"` 的 `active_commit`、`last_known_good_commit`、`staged_commit`、`pareto_commits`、`consecutive_boot_failures`、`auto_evolve_enabled`、`daily_budget_usd`。
  2. `rsi_genome_generation`：记录每个 Commit 的父代数组、风险等级 `tier (1..4)`、来源 `origin`、假设、变更资产清单、评测通过率、Holdout 通过率、Token 变化率、总字节数、Smoke Boot 状态与独立 Critic 结论。
  3. `rsi_friction_event`：记录零成本采集的摩擦事件与聚类指纹 `fingerprint`。
  4. `rsi_eval_capsule`：管理 `hot` / `anchor_holdout` / `ood_holdout` 三桶回归胶囊及确定性/Rubric 验收条件。
  5. `rsi_skill_telemetry`：追踪自动沉淀与演化技能的生命周期（`experimental | active | candidate_global | prune_candidate | archived`）及 `invocations / helped_count / failed_count / reverted_count / avg_token_overhead`。

### 模块 2：Git 原生分层基因组仓、Smoke Boot 门禁与 Overlay 解析器
- `src/rsi/types.ts` & `src/rsi/factory-assets.ts`：统一编目所有出厂内置 Prompt（`system`、7 个 mode/helper prompts、15 个 core prompts、13 个 tool descriptions）、内置 Skills 与默认 Meta-RSI 提示词（`proposer.md`、`skill-crystallizer.md`、`critic.md`、`policy.json`）。
- `src/rsi/genome-repo.ts`：封装 Git 仓初始化、原子树写入与提交、统一 `git diff` 读取、Smoke Boot 自检（含 QuickJS 微工具 `sucrase` 编译校验、Skill frontmatter 校验、Hooks Schema 校验与 Global 脱敏校验）、指针晋升、L2 暂存与一键原子回滚。
- `src/rsi/overlay-resolver.ts`：提供内存 LRU Commit 树快照缓存、`SessionEventLog` 会话级版本钉扎（`genome_pin`）与四层叠加解析函数，并接入：
  - `src/session/system.ts`
  - `src/agent/{primary-assistant-registry,helper-agent-registry,runtime-template-registry,native-agent-registry-cache}.ts`
  - `src/tool/registry.ts`
  - `src/skill/skill.ts` & `src/tool/skill.ts`（含技能调用遥测计数）
  - `src/hooks/index.ts`
  - `src/rsi/micro-tool-provider.ts`（挂载至 `Plugin.init` / `ExtensionHost`，复用 QuickJS WASM worker 执行沙箱微工具）

### 模块 3：零成本摩擦采集、自动沉淀 Skills 与双速正则化 RSI 引擎
- `src/rsi/friction-collector.ts`：基于 `SessionEventLog.benchmarkScorecard`、工具错误序列、用户纠偏消息与工作区 Git 修改差异提取摩擦事件，自动生成/晋升 `rsi_eval_capsule`，并在会话结算时更新本轮已加载 Skills 的 `helped_count / failed_count`。
- `src/rsi/skill-crystallizer.ts`：接入 `CrossSessionMemoryCoordinator.syncProject` 的快回路，流式判定并合成/精炼结构化可执行 `SKILL.md` 或只读 QuickJS 微工具，自动走 Smoke Boot 并提交 Tier 1 Project Genome Commit，同时驱动高胜率脱敏技能的跨项目晋升与低效技能剪枝标记。
- `src/rsi/trace-fs.ts`：按需物化 `.rsi-view/` 只读诊断目录（严格排除 `anchor_holdout` 与 `ood_holdout`）。
- `src/rsi/evolution-engine.ts` & `src/rsi/gateway-daemon.ts`：实现 Pareto 前沿计算与父代采样、Meta-Engineer 流式提议、Ablation Pruner 纯减法剪枝、隔离沙箱胶囊评测、独立 Critic 审查与 L1/L2 分级生效，并挂载为 Gateway 全局常驻后台协调器。

### 模块 4：旧 `evolution-lab` 与 `feedback-revision` 完整退役
- 删除 `expert-squads/builtin/evolution-lab/**`、`src/expert-squad/{evolution-*,feedback-revision,mutation-authorization}.ts`、`src/tool/expert-squad-feedback-revision-tool.ts`、`packages/plugin/src/expert-squad-evolution*.ts`、`packages/overlay/src/components/settings/ExpertSquadEvolutionPanel.tsx`、旧演化脚本与对应旧测试。
- 从 `tool-id-catalog.ts`、`tool-manifest.ts`、`tool-pool-data.ts`、`orchestrator/tools.ts`、`orchestrator-core.txt`、`server/routes/expert-squad.ts`、`ExpertSquadPanel.tsx`、`packages/overlay/src/services/expert-squad.ts`、`packages/web/src/content/{squad-compositions.ts,public-market-zh-01-35.ts}`、`packages/web/test/website-registry.test.ts` 移除旧引用，并重跑全仓生成脚本同步衍生文件。

### 模块 5：Gateway / Global RSI 控制面路由与中英双语 Overlay 设置面板
- 在 `src/server/routes/global.ts` 与 `src/server/routes/gateway.ts` 挂载 RSI Genome API（`overview`、`generations`、`generation/diff`、`assets`、`evolve`、`promote`、`rollback`、`policy`、`skills`、`skills/action`）。
- 新增 `packages/overlay/src/services/rsi-genome.ts` 与 `packages/overlay/src/components/settings/RsiGenomePanel.tsx`，注册至 `CONFIG_SECTIONS`（`dialog.ts`）与 `ConfigDialogHost.tsx`，补齐 `zh-CN.json` / `en-US.json` 本地化键值与 `settings.css` 样式。

### 模块 6：正向测试、全门禁校验与可见 GUI 真实页面视觉验收
- 编写 `packages/opencorvus/test/rsi/gateway-rsi-genome.test.ts` 正向契约测试，覆盖：
  1. Git Genome 初始化、四层叠加解析（`Factory → Global → Model Slice → Project`）与 `SessionEventLog` 会话钉扎（新 Commit 不破坏已钉扎活跃会话的前缀一致性）；
  2. Smoke Boot 门禁（拦截非法 Hook/Skill/语法错误微工具与跨项目路径泄漏）及连续故障自动回滚 `last_known_good_commit`；
  3. QuickJS WASM 微工具经 `ExtensionHost` 动态挂载与安全执行；
  4. 零成本摩擦采集、`rsi_eval_capsule` 三桶隔离（`.rsi-view` 仅含 `hot`）与自动技能沉淀（`SkillCrystallizer` 创建/精炼/遥测回写/晋升/剪枝候选标记）；
  5. 慢回路 Pareto 前沿选择、Ablation Pruner 减法演化、L1 自动生效、L2 暂存批准与一键原子回滚及 HTTP 路由契约。
- 执行全套静态门禁、代码生成同步与 Node.js 可见 GUI Playwright 真实浏览器视觉验收。
