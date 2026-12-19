# 自进化独立导航区、界面美感重构、模型智能提示与内置系统工具默认保护方案

> 日期：2026-12-19
> 工作树：`d:\myhexin-local\opencorvus-rsi-genome`（分支：`feat/rsi-native-gateway-genome`）
> 影响范围：`packages/opencorvus/src/rsi/`、`packages/opencorvus/test/rsi/`、`packages/overlay/src/components/{WorkLedger,ConfigDialogHost}.tsx`、`packages/overlay/src/store/dialog.ts`、`packages/overlay/src/components/settings/{RsiGenomePanel,RsiQualification,RsiLineageView,RsiOperationDetails}.tsx`、`packages/overlay/src/styles/surfaces/{sidebar,settings}.css`、`packages/overlay/src/i18n/{zh-CN,en-US}.json`、`specs/current/architecture/rsi-genome.md`

## Recall

- **用户原始要求**：
  - 「自进化放到设置的上面，作为单独的一个区域，然后优化一下设置的样式，现在的样子不好看。而且要提示用户，启动自进化时请使用足够智能的模型，然后默认系统工具（例如bash，除非你能说服我）不参与进化」
- **验收指标**：
  1. **独立导航区提升至设置上方**：
     - 在主工作台左侧栏（`WorkLedger.tsx`）中，将「自进化」以独立分隔区域置于「设置」（`work-ledger-settings`）正上方，点击进入自进化页且与「设置」高亮态互斥。
     - 在配置侧栏（`ConfigDialogHost.tsx`、`store/dialog.ts`）中，将「自进化与基因组」移出「共享资源」末尾，提升为「应用」之上的独立顶部区域（含分隔线），并保留搜索与键盘导航。
  2. **自进化界面美感重构（遵循 Corvus Satin 设计语言与 `ProvidersPanel` 视觉规范）**：
     - 消除顶部堆砌的纯黑大药丸墙（5 个实心黑块模块按钮 + 拥挤单排工具栏），改为平铺精炼的三层命令区（作用域分段开关 + 主/次操作单轨 + 低干扰可进化模块轻胶囊与层级分段条）。
     - 消除顶部裸排的未框定费用文本（`今日预留费用` / 加粗 `待确认费用`）与霸屏的旧操作卡片堆叠，将费用指标融入 KPI 概览卡与治理行，并将历史运行/回放计划收敛至独立「运行与回放」页签（仅在存在进行中操作时于顶部展示精炼实时状态条）。
     - 重构 KPI 三卡（消除 `出厂基线 · 3` 折行与双重嵌套灰框）、治理卡片（`SettingsRow` 统一密度）、`RsiQualification`（采用规范 `Disclosure` 替代裸 `<details>`）、`RsiLineageView`、`RsiOperationDetails` 及操作日志过滤条。
  3. **醒目模型智能提示**：
     - 在自进化页面醒目位置展示中英文完整对齐的模型能力提示横幅（并在「自动学习」开关旁辅以简洁说明），明确提示用户在启动或运行自进化前选择足够智能的旗舰推理模型，同时说明内置系统工具默认受保护。
  4. **默认排除内置系统工具参与进化（单一事实源强约束）**：
     - 从第一性原理确认用户判断正确：内置系统工具（`bash`、`read`、`edit`、`write`、`apply_patch`、`glob`、`grep`、`ls`、`codesearch`、`question`、`todo`、`webfetch`、`websearch` 及内核保留核心工具）与 Kernel（内核）工具参数 Schema、沙箱权限边界和模型工具调用分布深度耦合，默认不应参与进化；项目/工作流约定应沉淀为 Skill（技能）、只读 QuickJS（轻量 JavaScript 引擎）微工具或模式/核心提示词。
     - 在单一策略对象 `OperatorPolicy`（`rsi_genome_pointer.policy` JSON，无需数据库迁移）中新增 `allowBuiltinToolEvolution?: boolean`（默认 `false`），在 `FactoryGenomeAssets.isBuiltinToolPromptPath`、`prepareCandidate`、`RsiEvolutionEngine`（提议系统提示词与用户输入约束）、`EffectiveGenome.listEffectiveAssetFiles` 与 `RsiGenomePanel` 全链路贯彻；默认拦截新增/修改内置工具提示词并返回结构化 `403 builtin_tool_evolution_disabled`（仍允许删除历史覆盖恢复出厂基线），同时支持管理员显式开启。
  5. **完整验收与视觉复核**：
     - 通过 `bun ./script/generate.ts`、全部根仓门禁（`check:database-migrations`、`check:module-topology`、`check:control-state-redundancy`、`check:control-lease-owners`、`check:package-topology`、`check:architecture-index`、`api:routes-check`、`docs:check`、`check:sdk-imports`、`check:ai-runtime`）、后端 RSI 正向契约测试与类型检查、`packages/overlay` 的 `check:i18n`、`check:css-tokens`、`typecheck`、`build`，并在真实服务 + 可见 GUI（Graphical User Interface，图形用户界面）Node.js Playwright 浏览器中实拍浅色/深色 × 中文/英文全场景截图并人工逐张复核。
- **硬约束**：
  - 严守 `AGENTS.md`：绝不触碰主工作树 `d:\myhexin-local\opencorvus`；单一事实源、无兼容壳/影子状态；仅新增正向契约测试、不新增/运行任何 UI 自动化测试；禁止 `--no-verify`；所有中英文文案与 CSS 令牌 100% 合规。
- **已读资料与全仓搜索结果**：
  - 已审阅 Wave 3 实拍截图 `w3-02-overview-operations-zh.png` 与 `w3-06-en-us.png`，并对照旗舰视觉参考 `specs/records/2026-12/2026-12-17-providers-panel-aesthetic-refinement.md`。
  - 已全仓检索 `prompts/tools`、`toolPromptPath`、`resolveToolDescription`、`work-ledger-settings`、`openConfigDialog`、`sidebar-codex-static-nav`、`config-nav-group-title` 与 `autoEvolveEnabled`，确认全部定义、调用点与测试引用均已覆盖且无循环依赖风险。

---

## 一、问题深度与影响面分析

### 1.1 可观察现象与根因

1. **导航定位过深且缺少独立区域**：
   - `packages/overlay/src/components/WorkLedger.tsx` 左侧导航仅包含主页、任务看板、定时、专家团、更多、设置，用户必须先进入「设置」再滚到「共享资源」最底部才能找到「自进化与基因组」。
   - `packages/overlay/src/components/ConfigDialogHost.tsx` 将 `"rsi"` 放在 `shared_resources` 分组末尾，未能将其凸显为位于设置主分组之上的独立区域。
2. **自进化界面视觉杂乱、层级倒挂**：
   - 顶部将作用域按钮、T1–T4 层级、4 个动作按钮与 5 个纯黑实心模块按钮挤在同一卡片，视觉重心过重且形成「黑块墙」。
   - 页面上方直接裸排 `今日预留费用`、加粗 `待确认费用` 与 4 张历史操作灰卡，把核心状态概览和治理策略挤出首屏；`RsiQualification` 使用裸 `<details>` 未融入设计语言；卡片嵌套多层灰框导致视觉噪点高。
3. **缺少模型能力前置提示**：
   - 用户可能在配置了弱模型/小模型时直接开启自动学习或运行演化，缺乏明确的前置模型智能建议。
4. **内置系统工具默认暴露在可进化面**：
   - `FactoryGenomeAssets` 将 13 个内置工具提示词（含 `prompts/tools/bash.txt`、`read.txt`、`edit.txt` 等）直接纳入默认可进化资产列表（41 项），`DEFAULT_META_PROPOSER_PROMPT` 与 `evolution-engine.ts` 示例也默认鼓励改写 `prompts/tools/bash.txt`，存在破坏内核工具调用稳定性的高风险。

### 1.2 影响面与风险控制

- **后端（`packages/opencorvus/src/rsi/`）**：
  - `factory-assets.ts`：新增 `isBuiltinToolPromptPath(relativePath)` 单一判定（覆盖 `prompts/tools/*.txt` 与 `overrides/models/<family>/prompts/tools/*.txt` 中所有出厂内置工具及 `reservedCoreToolIDs()` 核心工具），更新 `DEFAULT_META_PROPOSER_PROMPT` 指导模型勿改写内置系统工具。
  - `types.ts`：`errorStatuses` 新增 `builtin_tool_evolution_disabled: 403`；`RsiPointerSummarySchema` 新增 `allowBuiltinToolEvolution: z.boolean()`；`RsiPolicyUpdateRequestSchema` 新增 `allowBuiltinToolEvolution: z.boolean().optional()`。
  - `operator-policy.ts`：`OperatorPolicy` 新增可选 `allowBuiltinToolEvolution?: boolean`；`evolutionPolicy(...)` 透出 `allowBuiltinToolEvolution: operator.allowBuiltinToolEvolution === true`；`updatePolicy(...)` 处理显式开关更新并递增策略版本。
  - `genome-repo.ts`：`getPointerSync` 输出 `allowBuiltinToolEvolution: row.policy.allowBuiltinToolEvolution === true`。
  - `generation-basis.ts`：`prepareCandidate` 在 `!limits.allowBuiltinToolEvolution` 时，拦截对内置系统工具提示词的 `added`/`modified` 变更并抛出 `RsiDomainError("builtin_tool_evolution_disabled", { affectedAssets })`；保留 `deleted`（移除既有覆盖恢复出厂基线）通路，确保已有覆盖可无阻塞回退。
  - `evolution-engine.ts`：示例路径由 `prompts/tools/bash.txt` 改为 `prompts/modes/coding.txt`，并按 `allowBuiltinToolEvolution` 过滤上下文与注入显式约束。
  - `effective-genome.ts` 与 `gateway-daemon.ts`：`listEffectiveAssetFiles` 默认隐藏未覆盖的内置系统工具提示词，仅在显式开启 `allowBuiltinToolEvolution` 或当前作用域已存在历史覆盖时列出。
  - 无需数据库 schema 迁移（`allowBuiltinToolEvolution` 存于现有 `rsi_genome_pointer.policy` JSON，缺省等价 `false`）。
- **SDK 与文档生成**：执行 `bun ./script/generate.ts` 同步 OpenAPI、SDK 与 Web API 文档，并更新 `specs/current/architecture/rsi-genome.md`。
- **前端（`packages/overlay/`）**：
  - `WorkLedger.tsx` + `sidebar.css`：在「设置」正上方新增独立分隔区域 `.sidebar-codex-evolution-region`（含 `data-ui="work-ledger-rsi"`），并更新 `work-ledger-settings` 激活态排除 `"rsi"`。
  - `store/dialog.ts` + `ConfigDialogHost.tsx` + `settings.css`：将 `"rsi"` 移至 `CONFIG_SECTIONS` 首位，并在配置侧栏顶部渲染独立分组区域（位于「应用」之上，带底部分隔线）。
  - `RsiGenomePanel.tsx`、`RsiQualification.tsx`、`RsiLineageView.tsx`、`RsiOperationDetails.tsx`、`settings.css`、`zh-CN.json`、`en-US.json`：完整美学重构、模型智能提示横幅、内置系统工具默认受保护开关与国际化错误文案。

---

## 二、验证计划

1. **生成与根仓门禁**：`bun ./script/generate.ts`、10 项根仓校验脚本。
2. **后端正向契约测试与类型检查**：
   - 新增聚焦正向契约测试覆盖：默认策略下尝试编辑 `prompts/tools/bash.txt` 与 `overrides/models/openai/prompts/tools/bash.txt` 返回 `403 builtin_tool_evolution_disabled`；默认 `listEffectiveAssetFiles` 排除内置系统工具；允许删除既有内置工具覆盖恢复出厂基线；显式更新 `allowBuiltinToolEvolution: true` 后可提交评测并重新列出内置工具。
   - 运行 `packages/opencorvus` 全量 `test/rsi/` 套件与 `typecheck`。
3. **前端静态门禁与构建**：`check:i18n`、`check:css-tokens`、`typecheck`、`build`。
4. **可见 GUI 真实页面视觉复核**：启动隔离服务与有界面 Node.js Playwright Chromium（`headless: false`，`1440×900`），实拍并逐张审阅：主侧栏独立自进化区（中/英）、重构后的自进化页（浅/深 × 中/英）、探索器各页签（含资产树确认默认不含 `prompts/tools/bash.txt`、版本谱系、运行与回放、操作日志）截图。

---

## 三、实施与验收记录

1. **后端单一事实源实现（内置系统工具默认排除）**：
   - `packages/opencorvus/src/rsi/factory-assets.ts`：新增 `FactoryGenomeAssets.isBuiltinToolPromptPath(...)`（覆盖所有出厂 `prompts/tools/*.txt`、`overrides/models/<family>/prompts/tools/*.txt` 与 `reservedCoreToolIDs()` 核心工具），更新 `DEFAULT_META_PROPOSER_PROMPT` 明确保护内置系统工具。
   - `packages/opencorvus/src/rsi/{types,operator-policy,genome-repo,generation-basis,gateway-daemon,evolution-engine,effective-genome}.ts`：在 `OperatorPolicy` 中增加可选字段 `allowBuiltinToolEvolution`（默认 `false`，复用现有 `rsi_genome_pointer.policy` JSON 无需迁移），在 `gateway-daemon.ts` 入队校验与 `prepareCandidate` 双边界对新增/修改内置系统工具返回 `403 builtin_tool_evolution_disabled`（保留删除历史覆盖恢复出厂基线），并在 `EffectiveGenome.listEffectiveAssetFiles` 与 `RsiEvolutionEngine.streamMetaProposal` 默认隐藏与禁止改写内置系统工具。
   - 同步更新 `specs/current/architecture/rsi-genome.md` 并执行 `bun ./script/generate.ts` 刷新 OpenAPI、SDK 与 API 文档。
2. **前端导航提升、界面美感重构与模型智能提示**：
   - `packages/overlay/src/components/WorkLedger.tsx`、`styles/surfaces/sidebar.css`：在主工作台左侧栏「设置」正上方新增带细分隔线的独立「自进化」区域（`data-ui="work-ledger-rsi-region"` / `work-ledger-rsi`），并使「设置」激活态排除 `"rsi"`。
   - `packages/overlay/src/store/dialog.ts`、`components/ConfigDialogHost.tsx`、`styles/surfaces/settings.css`：将 `"rsi"` 移出「共享资源」末尾，提升至配置侧栏最顶部「应用」之上的独立分组区域（`data-ui="config-nav-rsi-region"`）。
   - `packages/overlay/src/components/settings/{RsiGenomePanel,RsiQualification,RsiLineageView,RsiOperationDetails}.tsx`、`styles/surfaces/settings.css`、`i18n/{zh-CN,en-US}.json`：完成 Corvus Satin 视觉重构（分段作用域切换、轻量化模块与层级控制条、醒目旗舰推理模型能力提示横幅、三列 KPI 概览卡、内置系统工具默认受保护开关与说明、规范 `Disclosure` 样本授权表单、独立「运行与回放」页签及细线画廊式资产树）。
3. **测试与门禁验收**：
   - 后端 RSI 契约测试（8 个测试文件，全部通过）：`invariant-verifier.test.ts`（10/10）、`publication-authority.test.ts`（6/6）、`gateway-rsi-genome.test.ts`（4/4）、`effective-genome.test.ts`（3/3）、`revert.test.ts`（3/3）、`event-feed.test.ts`（1/1）、`meta-evaluation.test.ts`（2/2）、`operation-recovery.test.ts`（2/2）。
   - 全部 10 项根仓门禁通过：`check:database-migrations`（`OCV2` v19）、`check:control-state-redundancy`、`check:control-lease-owners`、`check:module-topology`、`check:package-topology`、`check:architecture-index`、`api:routes-check`、`docs:check`、`check:sdk-imports`、`check:ai-runtime`。
   - 前端与后端编译门禁通过：`packages/overlay` `check:i18n`（4,809 键对齐）、`check:css-tokens`（13,957 引用零违规）、`typecheck`、`build`（含 `check:renderer-surface`）；`packages/opencorvus` `typecheck` 零错误。
4. **可见 GUI 浏览器双轮实拍与人工复核**：
   - 启动隔离服务端（`127.0.0.1:4198`）与有界面 Node.js Playwright Chromium（`headless: false`，`1440×900`），实时验证 `POST /global/rsi/assets/edit` 尝试修改 `prompts/tools/bash.txt` 返回 `403 builtin_tool_evolution_disabled`，默认资产列表为 28 项且不含内置系统工具。
   - 首轮审图捕获并修复了轮廓按钮边框偏淡、英文模式 `.rsi-options-bar` 折行及预算行文案重复 3 处视觉细节；二轮复拍核验全部场景（主侧栏中/英、自进化页浅/深 × 中/英、可进化资产树 28 项、操作日志轻量化筛选芯片、规范 `Disclosure` 表单），零页面异常，排版与美感符合 Corvus Satin 标准。
