# 从日常工作流提炼全属性专家团（Expert Squad）的 RSI 基因组进化方案与模拟用户端到端验收

## 1. Recall（原始要求、硬约束与全仓搜索结论）

### 1.1 用户原始要求
- 用户需求：
  > 进化我觉得可以有从日常工作流提炼出来的专家团，支持专家团的全部属性的组织和定义。然后进行模拟用户的端到端测试
- 既有硬约束（沿用并保持完好）：
  - 自进化（RSI，Recursive Self-Improvement，递归自改进）遵循 Gateway 中枢可配置时间窗梳理模型（默认 24 小时冷却窗、`minOccurrences=15`、`minSignals=4`，测试时可调低至 `0h / 2 runs / 1 signal`），单次 Session / Task / Mission 仅记录运行事实（Observe-only），由中枢 `RsiRuntimeCurator` 梳理长期窗口记录后按需发起进化请求。
  - 默认内置系统工具提示词（`prompts/tools/*.txt`）受 Kernel 保护、默认不参与进化。
  - 单一事实来源（Single Source of Truth）：禁止影子状态、双读写、旧协议兼容层或退化回退路径；所有 LLM（Large Language Model，大语言模型）交互必须流式（`LLM.stream`）并纳入 `RsiBudgetLedger` 预算核算。
  - 仅针对非 UI（User Interface，用户界面）编写聚焦的正向契约测试；UI 验收必须采用真实可见 GUI（Graphical User Interface，图形用户界面，Node.js Playwright `headless: false`）与人工查看截图，禁止新增或运行任何 UI 自动化测试。
  - 保留 `main` 工作区中并行任务的未提交修改，不混入本次提交。

### 1.2 已读资料与全仓搜索结论
1. **专家团 v2 完整契约**：
   - `packages/sdk/js/src/expert-squad-manifest-v2.ts`（`ExpertSquadManifestV2Schema`）：定义了全部 15 项顶层与嵌套属性：`schema_version` (`2`)、`namespace`、`id`、`name?`、`label`、`description?`、`version` (`YYYY.MM.DD.N`)、`product_pillars`（有序非空 `"code" | "work"`）、`system_role?` (`"expert_squad_generator"`)、`readme` (`"README.md"`)、`selector` (`summary`, `selection_guidance`, `instructions: "selector.md"`)、`configuration?` (`fields: [{ key, label, description?, type: "boolean"|"text"|"secret", required, placeholder? }]`)、`artifact_publishers?` (`Record<string, EncodedCapabilityRef | null>`)、`capability_sets` (`Record<id, { description, member_refs }>`)、`capability_projection`（`scheduler`、`agents` 含全部 13 个 `RuntimeTemplateID` 与可选 `execution_contract: "platform_integrity_review"`、`virtual_workflows` 含 `label`/`description`/`strategy: "adaptive"|"dag"|"loop"|"choice"`/`guidance`/`nodes.{agent_id, description, depends_on, when, repeat_until}`）。
   - `packages/sdk/js/src/expert-squad-authoring.ts`：`validateExpertSquadPackageDefinition`、`validateExpertSquadManifestDispatchTopology`、`analyzeExpertSquadWorkflowTopology`。
   - `packages/opencorvus/src/expert-squad/registry.ts`：完整包目录结构包含 3 个顶层文件（`expert-squad.jsonc`、`README.md`、`selector.md`）与 6 个顶层目录（`agents/`、`skills/`、`tools/`、`mcp/`、`lib/`、`assets/`），以及 `materializeEmbeddedPackageSnapshot` -> 内容寻址不可变快照目录 `<Global.Path.data>/expert-squad-package-revisions/<abi>/<digest>` 和 `loadPackageRevisionSnapshot(digest)` 完整运行时加载/工具胶囊校验（esbuild 打包 + 隔离胶囊内省 + `lib/` 与 `assets/` 可达性校验）。
   - `packages/opencorvus/src/expert-squad/prompt-profile-resolver.ts` 与 `packages/opencorvus/src/server/routes/expert-squad.ts`：所有目录搜索（`searchCatalog`）、盘点（`settingsInventory`）、详情（`catalogInspection` / `settingsDetail`）、配置读写（`GET/PUT /expert-squad/configuration`）、归档导出（`exportArchive`）以及运行时能力投影（`resolveSchedulerCapability` / `resolveWorkerCapability` / `resolveSkillProjection`）全部汇流至 `ExpertSquadRegistry` 与 `PromptProfileResolver`。
2. **RSI 基因组与模块引用全仓定位**：
   - `RsiAssetKindSchema` 当前仅包含 `["prompt", "skill", "micro_tool", "hook", "meta"]`，分布在 `rsi/types.ts`、`rsi/rsi.sql.ts`、`rsi/effective-genome.ts`、`rsi/genome-repo.ts`、`rsi/generation-basis.ts`、`rsi/revert.ts`、`rsi/operator-policy.ts`、`rsi/runtime-curator.ts`、`rsi/evolution-engine.ts`、`rsi/evaluator.ts`、`rsi/gateway-daemon.ts`、`rsi/factory-assets.ts`、`packages/overlay/src/components/settings/RsiGenomePanel.tsx` 与 `RsiEvolutionBubbleHost.tsx`。
   - `rsi/rsi.sql.ts` 中 `modules` 与 `changed_assets` 均为 JSON 列，新增 `"expert_squad"` 无需数据库 schema 迁移。
   - 模块拓扑：`packages/opencorvus/src/rsi/*` 当前无静态依赖 `expert-squad/registry.ts` 或 `prompt-profile-resolver.ts`；通过与 `GenomeTreeCache` 相同的 Provider 注册模式解耦，避免引入任何模块环（保证 `check:module-topology` 通过）。

---

## 2. 问题深度与影响面分析

1. **可观察缺口**：
   - 当前 RSI 基因组只能沉淀独立 `skill`、只读 `micro_tool`、`prompt` 覆盖与 `hook`，无法把用户在多次日常工作流（Session / Task / Mission）中反复执行的多角色分工、交接契约、条件/循环/DAG 协作图、配置项、产物发布器与包内专属技能/工具/MCP（Model Context Protocol，模型上下文协议）提炼为完整的 **OpenCorvus Expert Squad v2**。
   - 若直接调用外部目录写入 `.opencorvus/expert-squads/`，会立刻产生 Git 基因组与磁盘安装目录之间的**双写漂移**：审批暂存（`staged_l2`）、原子回滚（`rollback`）、选择性撤销（`revert`）、出厂恢复（`factory`）以及隔离重放（`SessionGenomePin`）将全部失效或污染宿主工作区。
2. **根因与单一事实来源设计**：
   - **基因组原生资产（`expert_squad`）**：将进化出的专家团以 `expert-squads/<id>/<relPath>` 存入 Git 基因组（支持 `global` 与 `project:<id>` 两层，遵循按整个 `<id>` 包原子覆盖的图层语义），作为唯一事实来源。
   - **不可变内容寻址投影**：激活态基因组中的专家团通过 `ExpertSquadRegistry.materializeEmbeddedPackageSnapshot` 物化到平台已有的不可变快照目录 `<Global.Path.data>/expert-squad-package-revisions/<abi>/<digest>`，并经由注册到 `ExpertSquadRegistry` 的只读 Genome Provider 投影进入全平台发现面（`discoverAvailable` / `discoverGlobalAvailable` / `discoverInstalledPackageIdentities` / `loadInstalledCatalogPackage` / `loadPackage` / `loadCatalogPackage`）。
   - **原子生命周期同步**：`GenomeRepository.onPointerChanged` 触发 `ExpertSquadRegistry.invalidateAvailable()`（同时刷新 `CapabilityCatalogCache` 与 `PromptProfileResolver` 缓存）；在 `EffectiveGenome.provide` / `SessionGenomePin` 隔离上下文中，缓存键携带 `genomeCacheIdentity`，确保并发重放臂与多项目间严格隔离。历史已绑定 `packageRevision`（`packageDigest`）的 Task 仍可从不可变快照继续执行，即使后续回滚或演进基因组也不会破坏运行中任务。
3. **影响面与风险控制**：
   - **分级爆炸半径（Tiering）**：
     - 声明式专家团（仅含 `expert-squad.jsonc`、`README.md`、`selector.md`、`agents/*/system.md`、`skills/**`、`virtual_workflows`、`capability_sets`、`configuration` 与平台能力引用）归类为 **Tier 2**。
     - 含可执行包工具（`tools/*.ts|js`、`agents/*/tools/*`）、远程 MCP 声明（`mcp/*.json|jsonc`、`agents/*/mcp/*`）、包库/资产（`lib/**`、`assets/**`）、`system_role: "expert_squad_generator"` 或 `execution_contract: "platform_integrity_review"` 的专家团自动升级为 **Tier 4**（强制需要 L2 人工审批）。
   - **逻辑资产预算与提案上限**：
     - 整个 `expert-squads/<id>/**` 在 `prepareCandidate`、`verifyGenomeSmokeBoot`、`revert.ts` 与演化气泡中统一按 **1 个逻辑资产** 计数，避免 10+ 文件的完整专家团触发 `max_changed_assets_per_cycle` 误杀。
     - `ProposerResponseSchema.edits` 上限由 `16` 提升至 `48`，`MAX_CRITIC_DIFF_CHARS` 提升至 `64_000`，默认 `max_net_byte_growth` 提升至 `65_536`（仍在 schema `131_072` 上限内）。
   - **双层完整校验（同步编译 + 异步实载冒烟）**：
     - 同步阶段（`EffectiveGenome.compile` & `verifyGenomeSmokeBoot`）：复用 `@opencorvus-ai/sdk/expert-squad-manifest-v2` 与 `expert-squad-authoring`（`ExpertSquadManifestV2Schema`、`validateExpertSquadManifestDispatchTopology`、`analyzeExpertSquadWorkflowTopology`），校验全部 15 项 manifest 字段、6 类包目录、Built-in ID 冲突、非 `builtin` 命名空间、平台 `RuntimeTemplateID` / `AgentToolPool` 投影合法性、包内 `SKILL.md` frontmatter 与 `required_tools`、远程 HTTP/HTTPS MCP schema、工具 TypeScript 语法及共享/Agent 本地资源无孤儿声明。
     - 异步发布前冒烟阶段（`RsiPublicationAuthority.execute`）：对每个新增/变更的 `expert_squad` 调用真实 `ExpertSquadRegistry.materializeEmbeddedPackageSnapshot` + `ExpertSquadRegistry.loadPackageRevisionSnapshot`，实测 esbuild 工具打包、隔离胶囊工具内省、`lib/` 与 `assets/` 可达性，彻底杜绝“编译通过但运行态报错”。
   - **数据与迁移**：不新增或修改任何 SQLite 表结构，无需迁移；旧有持久化记录完全兼容。

---

## 3. 详细实施方案

### 3.1 基因组专家团核心校验与元数据模块 (`packages/opencorvus/src/rsi/expert-squad-genome.ts`)
- 提供：
  - `extractExpertSquadID(assetPath)`: 解析 `expert-squads/<id>/<relPath>`，拒绝非法路径、路径穿越、`.opencorvus-meta.json` 等运行期内部文件。
  - `isHighRiskExpertSquadAssetPath(assetPath)` 与 `isHighRiskGenomeExpertSquadTree(tree, squadID)`: 判定 Tier 2 vs Tier 4。
  - `validateGenomeExpertSquadBundle({ scopeKey, source, squadID, files })`: 完整校验全属性 `ExpertSquadManifestV2` 与全部目录文件，返回 `ResolvedGenomeExpertSquad`（包含 `manifest`、`files`、`digest`、`tier`、`agentCount`、`workflowCount`、`skillCount`、`toolCount`、`mcpCount`、`configurationFieldCount`、`artifactPublisherCount`、`totalBytes` 等）。
  - `EXPERT_SQUAD_V2_AUTHORING_CONTRACT_GUIDE`: 面向 `RsiEvolutionEngine.streamMetaProposal` 的精炼全属性协议指南（含全部 13 个 `RuntimeTemplateID`、平台 `capability_sets`、全字段 JSONC 规范、包内 `skills/`/`tools/`/`mcp/`/`lib/`/`assets/` 规范）。

### 3.2 RSI 核心类型、编译器、烟测、回滚与发布管线
- `packages/opencorvus/src/rsi/types.ts` & `packages/opencorvus/src/rsi/rsi.sql.ts`:
  - `RsiAssetKindSchema` 增加 `"expert_squad"`。
  - `classifyGenomeAssetPath` 支持 `expert-squads/<id>/<relPath>` 与 `options.expertSquadHighRisk`。
  - `RsiAssetInventoryCountsSchema` 增加 `expertSquads`。
  - 新增 `RsiExpertSquadItemSchema` 并挂入 `RsiOverviewResponseSchema.expertSquads`。
  - `RsiEvolveRequestSchema.targetModules` 上限提升为 `6`；`RsiAssetEditRequestSchema` 支持可选 `extraEdits` 以便单次原子编辑/创建多文件专家团。
- `packages/opencorvus/src/rsi/effective-genome.ts`:
  - `compile` 支持 `expert-squads/<id>/**` 按 `<id>` 原子图层覆盖，编译并导出 `expertSquads: Map<string, ResolvedGenomeExpertSquad>`；新增 `resolveExpertSquads(options)` 与 `listExpertSquadItems(options)`；`computeInventory` 统计 `expertSquads`。
- `packages/opencorvus/src/rsi/genome-repo.ts`、`generation-basis.ts`、`revert.ts`、`evaluator.ts`、`publication-authority.ts`:
  - `computeChangedAssets` / `verifyGenomeSmokeBoot` / `prepareCandidate` 完整校验并按 `expert-squads/<id>` 单逻辑资产计费；`global` 范围同样执行脱敏与防路径泄露检查。
  - `RsiPublicationAuthority.execute` 在候选提交前执行真实 `ExpertSquadRegistry` 不可变快照物化与 `loadPackageRevisionSnapshot` 冒烟实载。
  - `evaluator.ts` 将 `"expert_squad"` 纳入全局跨项目泛化证据门禁。
  - `revert.ts` 将 `expert-squads/<id>/**` 纳入原子回滚/撤销逻辑单元。

### 3.3 运行时发现桥接与 Gateway 中枢提炼
- `packages/opencorvus/src/expert-squad/registry.ts` & `packages/opencorvus/src/expert-squad/prompt-profile-resolver.ts` & `packages/opencorvus/src/expert-squad/manager.ts`:
  - 在 `ExpertSquadRegistry` 注册只读 `GenomeExpertSquadProvider`（由 `rsi/gateway-daemon.ts` / `rsi/index.ts` 启动时注册，零模块环）。
  - `discoverAvailable` / `discoverGlobalAvailable` / `discoverInstalledPackageIdentities` / `loadInstalledCatalogPackage` / `loadPackage` / `loadCatalogPackage` 透明合并激活态基因组专家团（基于 `materializeEmbeddedPackageSnapshot` 的内容寻址不可变快照，自动兼容 `settingsDetail`、`catalogInspection`、`configuration` 读写、`exportArchive` 与 `PromptProfileResolver` 全量执行投影；`uninstallPackage` 保护基因组快照并提示在自进化面板管理/回滚）。
  - `GatewayRsiDaemon` 的 `onPointerChanged` 回调同步调用 `ExpertSquadRegistry.invalidateAvailable()`。
- `packages/opencorvus/src/rsi/runtime-curator.ts` & `packages/opencorvus/src/rsi/evolution-engine.ts` & `packages/opencorvus/src/rsi/factory-assets.ts`:
  - `RsiRuntimeCurator` 窗口摘要新增 `expertSquads` 与 `workflowPatterns`（汇总窗口内多次成功运行中的高频工具链、任务/Mission 形态与多步工作流特征），Prompt 指导中枢在发现跨轮次可复用多角色工作流时提起 `mode: "evolve", targetModules: ["expert_squad"]`。
  - `RsiEvolutionEngine.streamMetaProposal` 在授权包含 `expert_squad` 时注入当前已进化专家团清单与全属性 v2 编写契约，支持一次性原子输出完整多文件专家团。

### 3.4 SDK 生成与前端界面（`packages/overlay/`）
- 运行 `bun ./script/generate.ts` 同步 OpenAPI / SDK 类型。
- 更新 `packages/overlay/src/components/settings/RsiGenomePanel.tsx`、`packages/overlay/src/components/RsiEvolutionBubbleHost.tsx`、`packages/overlay/src/services/rsi-genome.ts` 与 `zh-CN.json` / `en-US.json`：
  - 目标模块芯片加入“专家团 / Expert Squads”（`expert_squad`）。
  - 资产盘点指标展示专家团数量。
  - 浏览器（Explorer）新增“专家团 / Expert Squads”标签页，完整呈现每个进化专家团的名称、命名空间、版本、产品支柱、风险等级（T2/T4）、选择器摘要、Agent 列表与 `base_role`、虚拟工作流与策略、能力集/配置项/产物发布器/包内技能/工具/MCP 统计，并支持一键打开包内文件编辑器或查看关联资产。
  - 演化气泡正确将同一 `expert-squads/<id>/**` 折叠为 1 个逻辑资产。

---

## 4. 验证与模拟用户端到端测试计划

1. **正向契约测试 (`packages/opencorvus/test/rsi/expert-squad-evolution.test.ts`)**：
   - 全属性专家团编译与校验（涵盖 `schema_version: 2`、`namespace`、`id`、`name`、`label`、`description`、`version`、`product_pillars`、`system_role`、`readme`、`selector`、`configuration`（`boolean`/`text`/`secret`）、`artifact_publishers`、`capability_sets`、`capability_projection.{scheduler, agents, virtual_workflows(dag/loop/choice/adaptive)}` 以及全部目录 `agents/`、`skills/`、`tools/`、`mcp/`、`lib/`、`assets/`）。
   - 分级风险判定（声明式 Tier 2 vs 含工具/MCP/`system_role`/`execution_contract` 的 Tier 4）、单逻辑资产计数、双层覆盖（Global -> Project）、所有正向错误契约（非法 manifest、DAG 环、内置 ID 冲突、`builtin` 命名空间、未投影包资源、越级 Tier、未授权模块、Global 未脱敏路径/密钥）。
   - 真实 `ExpertSquadRegistry` 物化与 `loadPackageRevisionSnapshot` 工具胶囊实载、`PromptProfileResolver` 全量投影（`searchCatalog`、`catalogInspection`、`settingsDetail`、`resolveSchedulerCapability`、`resolveWorkerCapability`、`resolveSkillProjection`、`composeResolvedAgentPrompt`）、`ExpertSquadConfigurationStore` 读写、回滚与选择性 `revert` 后立即失效而历史 `packageRevision` 仍可读。
   - 真实本地流式 SSE 模型端到端驱动：`settleOccurrence` 记录日常工作流 -> `RsiRuntimeCurator.curate` 梳理并派发 `expert_squad` 进化 -> `RsiEvolutionEngine.propose` 流式产出完整专家团 -> `prepareCandidate` + 异步真实胶囊烟测通过。
2. **模拟用户全链路实时端到端测试 + 可见 GUI 视觉验收**：
   - 启动隔离的真实 OpenCorvus HTTP 服务与 Web UI（`http://127.0.0.1:<port>/ui`）+ 真实本地流式 SSE 模型服务 + 隔离 Git 项目。
   - 模拟用户连续执行多轮日常发布审计工作流并记录运行事实 -> 调整测试时间窗阈值 -> 触发 Gateway Hub 梳理与流式提炼全属性专家团 -> 激活该专家团 -> 依次验证实时 HTTP API（`/rsi/overview`、`/expert-squad/search`、`/expert-squad/inspect`、`/expert-squad/settings/detail`、`/expert-squad/configuration`、`/expert-squad/catalog`、切换项目活跃专家团并创建真实任务验证运行投影）与真实可见浏览器（Node.js Playwright `headless: false`）在 **自进化面板** 与 **专家团设置面板** 的完整展示、配置编辑与一键回滚效果，留存亮/暗色与中/英文截图并人工核验。
3. **全仓门禁**：
   - 运行目标测试、全仓根门禁、`packages/opencorvus` `typecheck`、`packages/overlay` `check:i18n` / `check:css-tokens` / `typecheck` / `build` / `check:renderer-surface`、`docs:check` 与 `api:routes-check`。

---

## 5. 实际验证与验收证据

1. **正向契约与回归测试（52/52 全部通过，0 失败）**：
   - `bun test packages/opencorvus/test/rsi/expert-squad-evolution.test.ts`：3 pass, 0 fail（64 `expect()`），覆盖全 15 项 `ExpertSquadManifestV2Schema` 属性与全部 6 类目录（`agents/`、`skills/`、`tools/`、`mcp/`、`lib/`、`assets/`）、Tier 2 / Tier 4 分级、1 逻辑资产计数、Global→Project 原子覆盖、7 项正向错误契约、真实 `ExpertSquadRegistry` 不可变快照与 esbuild/胶囊实载、全量运行态投影与归档导出、卸载保护、原子回滚/历史固定快照保留，以及真实本地流式 SSE Gateway 中枢梳理→专家团提炼闭环。
   - `bun test packages/opencorvus/test/rsi/{effective-genome,invariant-verifier,publication-authority,trigger-confidence}.test.ts` + `bun test --timeout 20000 packages/opencorvus/test/rsi/revert.test.ts packages/opencorvus/test/expert-squad/{builtin-collision-authority,data-analysis-package}.test.ts`：全部通过，零回归。
2. **模拟用户全链路实时端到端 + 可见 GUI（`headless: false` Node.js Playwright）视觉验收**：
   - 真实启动隔离 OpenCorvus HTTP 服务 + 本地流式 SSE 模型 + 隔离 Git 项目 `demo-release-app`：
     - 确认默认 24 小时冷却窗（`cooldownHours=24` / `minOccurrences=15` / `minSignals=4`）与初始 0 个进化专家团；
     - 连续执行 2 轮真实日常发布审计对话（`POST /session` + `POST /session/:id/message`）；
     - 通过 `PATCH /global/rsi/policy` 调低测试阈值（`0h / 2 runs / 1 signal`）后触发 Gateway 中枢梳理（`POST /global/rsi/evolve`, `mode: "curate"`），中枢流式研判并派发 `expert_squad` 进化，流式产出 14 文件全属性 `evolved/release-ops-squad` 并通过真实 esbuild + 胶囊冒烟实载与 Git 基因组提交；
     - 激活后实时验证 `/global/rsi/overview`、`/expert-squad/search`、`/expert-squad/inspect`、`/expert-squad/settings/detail`、`/expert-squad/configuration`（boolean/text/write-only secret）、`PATCH /config` 切换项目活跃专家团、`/expert-squad/catalog` 活跃运行投影与 `/expert-squad/export`（14 文件归档）；
     - 可见浏览器人工复核 6 张亮/暗色与中/英文截图（发现并修复多文件进化气泡在预览区高度未封顶导致裁切底部按钮的视觉缺陷，重建后复检通过）；点击界面“重置为出厂基线”后确认专家团原子消失且 `/expert-squad/inspect` 返回 `404`。
3. **代码质量与全仓门禁**：
   - `packages/opencorvus` `typecheck` 通过；`packages/overlay` `check:i18n`、`check:css-tokens`、`typecheck`、`build`、`check:renderer-surface` 通过；`docs:check`（452 ops, 28 groups）、`api:routes-check` 及根架构/拓扑/迁移/SDK/AI 运行时门禁全部通过。
