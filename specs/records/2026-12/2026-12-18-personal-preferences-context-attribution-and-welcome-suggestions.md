# 个人偏好自动抽取整理、上下文占用透明归因与欢迎页个性化快速启动建议方案

> 日期：2026-12-18
> 范围：`packages/opencorvus`（`src/memory/*`、`src/storage/*`、`src/session/{context-diagnostics,system}.ts`、`src/server/routes/global.ts`）、`packages/sdk`、`packages/overlay`（`FloatingStatusHud.tsx`、`MemoryContextPanel.tsx`、`Conversation.tsx`、`main.tsx`、`services/{project-memory,session-context,welcome-suggestions}.ts`、`i18n/{zh-CN,en-US}.json`、`styles/surfaces/*`）及 `specs/current/architecture/{project-memory,02-data}.md`

---

## Recall

### 1. 用户原始要求与授权边界
- 用户原始请求：
  1. `我需要你调查并设计这么一个机制：为每个用户维护一个偏好.md，用来存储用户的个人使用习惯。从每次的对话里面抽取更新用户偏好，偏好的整理是自动的，也要放进上下文占用的说明里面。欢迎页要根据用户的任务历史和偏好提供可以快速开始的任务建议。先想清楚我的需求是否真实，调查并设计详细的方案，避免返工`
  2. `不要我给什么名字你就用什么名字，我给你的都是需求，你来转化成成熟的产品设计方案然后实施`
  3. `不要三个按钮平铺`（针对输入框左下角 `通用 / 编程 / 多步任务`（`Work / Code / Mission`）启动模式控件：收敛为与「技能与专家团」「权限模式」视觉同构的单一紧凑下拉按钮，展开三项单选菜单，彻底移除三按钮横向平铺胶囊组）
- 成熟产品化收敛决策：
  1. **产品概念与界面命名去技术口语化**：不在用户界面直接暴露生硬的内部文件名（如 `全局 USER_MEMORY.MD` 或字面 `偏好.md`），统一收敛为成熟产品概念 **个人偏好 / Personal Preferences**；底层严格复用单一事实源 `GlobalUserMemory`（`global_user_memory` 表），绝不新建平行双源存储或冗余多租户账户体系（OpenCorvus 以规范数据根 `OPENCORVUS_HOME` 为单操作者隔离边界）。
  2. **自动抽取与直接编辑双闭环**：在现有近实时记忆协调器（回合静置防抖 + 新建会话即时补抽 + 启动巡检）上修复现存断链，实现全人类交互入口自动无感沉淀与增量整理；同时开放设置页「个人偏好」Markdown 直接编辑（带 `expectedRevision` 乐观并发保护与人工基线优先防回退机制）。
  3. **上下文组成（Context Composition）精确透明披露**：在平视状态栏（Heads-Up Display，HUD）上下文组成浮窗的「系统 / System」分类下精确拆分出独立的 **个人偏好 / Personal preferences**（`userPreferenceTokens`）与 **项目记忆 / Project memory**（`memoryTokens`），主行内联显示 `含偏好` / `含偏好 · 记忆`，点击「个人偏好」明细行可一键打开设置页审阅或编辑，且严格保持活跃窗口 Token 互斥完备总和恒等。
  4. **欢迎页零延迟个性化快速启动建议**：采用「后台随记忆协调器流式预计算落盘 + 打开欢迎页 `<10ms` 瞬时直读 + 严格项目作用域隔离 + 冷启动模式适配精选兜底」架构，根据未完任务交接、近期工作历史与个人偏好生成可快速启动的建议（区分 `续接 / Continue`、`贴合习惯 / For you` 与 `模式精选 / Starter`），点击填入草稿并在空草稿时自动联动匹配的 `Work / Code / Mission` 启动模式。

### 2. 验收指标
1. **数据库迁移与冗余门禁**：新增 `OCV2` 第 14 版增量迁移（`welcome_suggestion_cache` 表与索引，登记至 `ddl.ts` 的 `incrementalTables`，`OCV2_BASELINE_DDL` 保持逐字节不变）；`bun run check:database-migrations` 与 `bun run check:control-state-redundancy` 零漂移通过。
2. **全入口偏好抽取、生命周期解耦与人工编辑防回退**：
   - Phase 1 单会话流式抽取（`SessionRolloutMemory`）支持 `preferencesOnly: true` 分支：短问答/轻量对话无项目交接摘要时，可单独保存 `global_preference_signals`（`extraction_status = "noop"`，零污染 `Project MEMORY.MD` 与 `memory_rollout_fts`）。
   - `serializeTieredSessionRollout` 严格校验 `info.role === "user" && info.author === "user" && info.copySources === undefined`（排除定时自动化合成提示词），杜绝将 `goal-controller`、`subagent`、`process`、`hook`、`orchestrator` 控制消息误标为 `[human user]`。
   - 打通独立专家团 `Task`（`kind = "root"` 穿透读取最新未删除子会话 `kind = "orchestrator"` 的完整消息轨迹与状态，同时显式排除 `source = "mission"` 的 Mission 派生子任务）。
   - 30 天未引用淘汰（`pruneStaleInTransaction`）仅清理过期的项目交接摘要载荷，保留存活会话的 `global_preference_signals`，防止长期个人习惯在 30 天后被误删；用户显式删除会话或偏好笔记时仍执行外科手术式遗忘。
   - `GlobalUserMemory.updateContent` 支持 `PUT /global/user-memory`（`expectedRevision` 比较并交换乐观并发控制（Compare-And-Swap，CAS）），且后台增量整理以当前文档（含人工编辑）为最高权威基线，不再全量重喂已合入旧源覆盖人工删改。
3. **HUD 上下文组成与命令行界面（Command-Line Interface，CLI）诊断精确归因**：
   - `SessionContextDiagnostics` 的 `partitionSystem0Slices` 从系统前缀记忆段精确分离 `userPreferenceTokens` 与 `memoryTokens`，对既有历史 `active_prefix_snapshot` 零迁移向后兼容；`systemTokens === coreTokens + userPreferenceTokens + memoryTokens + runtimeTokens` 且全窗口分类和严格等于 `composition.totalTokens`。
   - `FloatingStatusHud` 在 `系统 / System` 行正确展示摘要标签（`含偏好` / `含偏好 · 记忆` / `含记忆`）及展开后的「个人偏好」可点击跳转明细行。
4. **欢迎页个性化快速启动建议**：
   - `WelcomeSuggestions` 服务按 `(scope_key, locale)` 严格隔离项目历史与全局无项目场景，通过 `LLM.stream` 流式生成 4～6 条高质量可执行建议（严禁跨项目串味、严禁复读已完结一次性问答、严禁产出 `/` 命令或 `@` 引用控制符），落盘缓存并通过 `GET /global/welcome-suggestions` 在 `<10ms` 内返回；支持后台非阻塞刷新与 `POST /global/welcome-suggestions/refresh` 手动刷新。
   - `Conversation.tsx` 欢迎页展示个性化快速启动建议（前 4 条直显 + `更多` 下拉 + 轻量刷新入口），支持悬停/输入态零抖动保护、空草稿模式联动与非空草稿替换二次确认。
5. **测试、静态门禁与真实桌面页面视觉验收**：
   - 新增与更新聚焦正向后端单元测试全部通过；通过 `check:database-migrations`、`check:control-state-redundancy`、`check:control-lease-owners`、`check:module-topology`、`check:architecture-index`、`api:routes-check`、`docs:check`、`typecheck`、`packages/overlay check:i18n`、`packages/overlay check:css-tokens`、`packages/overlay build` 与 `check:dead-code`；
   - 以 Node.js Playwright 有界面图形用户界面（Graphical User Interface，GUI）模式（`headless: false`）在隔离运行时实测并截图复核中/英 × 浅色/深色主题下的欢迎页个性化建议、HUD 上下文组成「个人偏好」归因及设置页「个人偏好」直接编辑体验。

### 3. 硬约束（源自 `AGENTS.md`）
- 单一事实源：复用并升级 `GlobalUserMemory`，禁止新增平行偏好文件或双读写影子状态；无模型配置时显式记录 `unavailable` 状态或展示确定性冷启动精选模板，禁止用关键字拼接伪装模型生成。
- 所有大语言模型（Large Language Model，LLM）调用必须流式（`LLM.stream`）。
- 消息必须真实可见，禁止向会话写入任何合成或隐藏消息。
- 界面 100% 接入 `zh-CN` / `en-US` 双语本地化与对称 CSS 设计令牌；禁止新增或运行任何用户界面（User Interface，UI）自动化测试。
- 工作区存在并行未提交改动，只修改并精确提交本任务触及文件，提交后先拉取合并远端并验证待推送提交集再自动推送。

### 4. 已读资料与全仓搜索结果
- 架构与记录：`AGENTS.md`、`specs/current/architecture/{project-memory,02-data,security-permission}.md`、`specs/records/2026-12/{2026-12-16-hud-context-composition,2026-12-17-codex-progressive-cross-session-memory,2026-12-18-codex-composer-predictions,2026-12-18-composer-modes-mission-cue-and-message-tooltips}.md`。
- 后端代码与测试：`packages/opencorvus/src/memory/{memory.sql,global-user-memory,rollout-summary,cross-session-coordinator,injection,project-memory,project-memory-organizer,sanitize-text}.ts`、`src/session/{context-diagnostics,system,loop,llm,prompt-assembler,composer-prediction,index}.ts`、`src/work-ledger/projection.ts`、`src/task-api/index.ts`、`src/project/{bootstrap,implicit-project}.ts`、`src/global/index.ts`、`src/channel/ingress.ts`、`src/agent/{role-contract,helper-agent-registry}.ts`、`src/storage/{schema,ddl,migrations/index}.ts`、`src/server/{server,routes/global}.ts`、`packages/opencorvus/script/{control-state-redundancy-check,check/routes,check/architecture-index}.ts`、`packages/opencorvus/test/{memory/cross-session-rollout-memory,session/context-composition-diagnostics}.test.ts`。
- 前端代码：`packages/overlay/src/{main.tsx,components/FloatingStatusHud.tsx,components/Conversation.tsx,components/settings/MemoryContextPanel.tsx,services/project-memory.ts,services/session-context.ts,services/work-ledger.ts,services/config-dialog-control.ts,styles/surfaces/conversation.css,i18n/zh-CN.json,i18n/en-US.json}`。

---

## 一、实施前根因与影响面分析

1. **短问答偏好丢失或污染项目记忆**：`rollout-summary.ts` 的 `ExtractionDecisionSchema` 强制要求非 `noop` 输出必须携带完整项目交接摘要（`slug`/`handoffSummary`/`rolloutSummary`），导致简短交流中的个人习惯要么随 `noop: true` 丢失，要么伪造项目交接记录污染 `Project MEMORY.MD`。
2. **30 天交接衰减误删长期个人偏好**：`pruneStaleInTransaction` 在 30 天未调用 `rollout_read` 后清空 `memory_rollout_summary.global_preference_signals` 或删除行，触发 `GlobalUserMemory` 的 `REMOVED SOURCES` 外科手术式遗忘，将长期个人习惯误删。
3. **非人类宿主消息污染 `[human user]` 证据层**：`serializeTieredSessionRollout` 未检查 `info.author === "user"`，把 `goal-controller`、`subagent`、`process`、`hook`、`orchestrator` 的 `role="user"` 消息全部当作 Tier 0 `[human user]` 喂给偏好抽取器。
4. **独立专家团 `Task` 100% 漏抽**：专家团 `Task` 的根会话（`kind="root"`）将消息与助手回复落在子会话 `kind="orchestrator"` 中，`findEligibleSessions` 仅在 `root` 自身查找已完成助手回复导致恒不命中；同时必须排除 `EngineTaskTable.source = 'mission'` 的 Mission 内部子任务。
5. **只读不可编辑且重喂旧源覆盖人工删改**：`GlobalUserMemory` 缺少 CAS 直接更新接口，`MemoryContextPanel` 仅只读渲染 `<pre>`，且 `organizeUnlocked` 每次把全部活跃历史源重喂给模型，会复活用户手动删除的偏好条目。
6. **上下文组成归因混淆**：`context-diagnostics.ts` 将个人偏好与项目记忆合并记入 `systemDetail.memoryTokens`，前端 `FloatingStatusHud.tsx` 硬编码显示为 `项目记忆 (MEMORY.md)`，用户无法得知个人偏好是否生效及占用了多少上下文。
7. **欢迎页建议静态僵化**：`Conversation.tsx` 的 `homeSuggestions` 为 6 条固定国际化文案，不感知项目未完交接、近期工作脉络、个人偏好或 `Work / Code / Mission` 启动模式。

---

## 二、横向共享机制审计

- **全部生产入口与执行轮次（Occurrence）**：
  - `Work` / `Code` 独立会话（含全局隐式项目会话与 Side Chat，`kind = "assistant"`）：仅采集 `author === "user"` 且 `copySources === undefined` 的真人新增输入（Side Chat 继承副本自动跳过）。
  - 独立专家团 `Task`（`kind = "root"` 且非 `source = "mission"`）：联合根会话与最新未删除 `orchestrator` 子会话检查活跃执行锁、未完成助手消息与最新活动水位，合并时序消息抽取。
  - 长程 `Mission`（`kind = "mission"`，`parent_id = null`）：直接采集操作者在 Mission 根会话的真人输入与进展；其派生的子 `Task`（`source = "mission"`）明确排除顶层重复抽取。
  - 定时自动化（`AutomationService`）触发消息与宿主控制唤醒（`goal-controller` / `subagent` / `process` / `hook`）：绝不作为 `[human user]` 偏好证据。
- **正常、终态、重试与重启恢复**：
  - 偏好抽取、偏好整理与欢迎页建议预计算均采用 SQLite 持久化租约（`lease_id` + `lease_expires_at`）与失败退避（`retry_after`），进程中断重启后租约过期可自动接管，幂等水位/输入指纹（`source_updated_at` / `source_digest`）防止重复推理。
- **串并行与多项目隔离**：
  - `WelcomeSuggestionCacheTable` 按 `(scope_key, locale)` 主键隔离，`project:<projectID>` 作用域严禁读取跨项目会话、交接摘要或项目记忆，并绑定 `project_id ON DELETE CASCADE`；`GlobalUserMemory` 严禁写入单仓库路径与单任务临时进度。

---

## 三、详细工程实现契约

### 1. 数据模型与 `OCV2` 第 14 版增量迁移
- 在 `src/memory/memory.sql.ts` 新增 `WelcomeSuggestionCacheTable`（表名 `welcome_suggestion_cache`）：
  - `scope_key`（`TEXT NOT NULL`）、`locale`（`TEXT NOT NULL`），复合主键 `(scope_key, locale)`；
  - `project_id`（`TEXT REFERENCES project(id) ON DELETE CASCADE`）；
  - `suggestions`（`TEXT NOT NULL`，JSON 数组）、`source_digest`（`TEXT NOT NULL DEFAULT ''`）；
  - `lease_id`（`TEXT`）、`lease_expires_at`（`INTEGER`）、`retry_after`（`INTEGER`）、`last_error`（`TEXT`）；
  - `time_created`、`time_updated`，以及索引 `welcome_suggestion_project_idx(project_id)`。
- 在 `src/storage/schema.ts`、`src/storage/ddl.ts`（加入 `incrementalTables` 并导出 `WELCOME_SUGGESTION_CACHE_DDL` 追加至 `SCHEMA_DDL`）与 `src/storage/migrations/index.ts`（版本 14）完成无损增量升级。

### 2. 个人偏好抽取、生命周期与直接编辑（`rollout-summary.ts` & `global-user-memory.ts`）
- **三态 `ExtractionDecisionSchema`**：
  1. `{ noop: true }`
  2. `{ noop?: false, preferencesOnly: true, globalPreferenceSignals: string[] (1..12) }`（落盘 `extraction_status = "noop"`，清空或保持空项目交接字段与 FTS，保存 `global_preference_signals` 与 `source_updated_at`）
  3. `{ noop?: false, preferencesOnly?: false, slug, title, outcome, handoffSummary, rolloutSummary, keywords, pointers, globalPreferenceSignals }`（落盘 `extraction_status = "ready"` 并同步 FTS）
- **真人原话分层与 `Task` 穿透**：
  - `serializeTieredSessionRollout` 区分 `info.author === "user"`（且非自动化触发，标记 `[human user]`，Tier 0）与非用户控制/唤醒消息（标记 `[runtime event: <author>]`，Tier 4）。
  - `findEligibleSessions` 对 `s.kind = 'root'` 排除 Mission 派生子任务，并通过关联最新未删除 `orchestrator` 子会话联合判定执行空闲、已完成助手回复与 `latestActivityAt`；读取消息时按时间正序合并 `root` 与最新 `orchestrator` 会话消息。
- **30 天交接衰减保偏好**：
  - `pruneStaleInTransaction` 对超期未用记录：若 `json_array_length(global_preference_signals) > 0`，仅清理项目交接字段与 FTS（转为 `extraction_status = 'noop'`）而不清空 `global_preference_signals`、不删除行；仅当 `global_preference_signals` 为空且超出窗口时物理删除。
  - `GlobalUserMemory.collectActiveGlobalSources` 读取所有存活未删除会话中 `json_array_length(global_preference_signals) > 0` 的信号（不限 `extraction_status = 'ready'`）。
- **直接编辑与人工基线优先巩固**：
  - 新增 `GlobalUserMemory.UpdateConflictError`（409）与 `GlobalUserMemory.CapacityExceededError`（400）及 `GlobalUserMemory.updateContent({ content, expectedRevision })`：在即时写事务内校验 `expectedRevision`，脱敏并校验 `global_token_limit`，吊销任何在途 `organizerLease`，递增 `revision` 并同步当前活跃 `consolidatedSources` 基线。
  - 升级 `GLOBAL_CONSOLIDATION_PROMPT`：以中文/用户主导语言清晰分节（沟通与表达风格、协作与工作流习惯、技术栈与验证偏好），将当前文档作为人工审阅权威基线，仅增量应用 `ADDED / UPDATED / REMOVED` 信号差异，绝不复活已被当前基线删除的旧信号。

### 3. 欢迎页个性化快速启动建议（`src/memory/welcome-suggestions.ts`）
- **读取与冷启动契约 `WelcomeSuggestions.get({ directory?, locale, launchMode? })`**：
  - 解析作用域：有 `directory` 且命中已注册 `Project` 时为 `project:<projectID>`，否则为 `global`；标准化语言为 `"zh-CN" | "en-US"`。
  - 计算 O(1) `sourceDigest`（组合 `GlobalUserMemory` 修订指纹、项目 `ProjectMemory` 修订号、该项目或全局最近会话/交接摘要水位及提示词版本）。
  - 若存在已缓存建议且非空，立即返回 `{ source: "personalized", items, stale, updatedAt }`；若 `stale`（`cached.source_digest !== sourceDigest`），后台单飞触发 `refreshInBackground`。
  - 若尚无缓存：当存在任何有效个人偏好或历史会话/任务证据时，立即返回按 `launchMode` 排序的本地化精选模板 `{ source: "starter", items, refreshing: true }` 同时后台单飞流式生成首版个性化建议；当完全无历史且无个人偏好时返回 `{ source: "starter", items, refreshing: false }`（零无效模型请求）。
- **流式合成与安全校验 `WelcomeSuggestions.refresh({ directory?, locale, force? })`**：
  - 通过 `HelperAgentRegistry.get("memory")` + `WELCOME_SUGGESTIONS_PROMPT` + `LLM.stream` + `collectLLMText` 单步无工具流式生成严格 JSON `{ suggestions: [...] }`（4～6 条）。
  - 严格校验并清洗每条建议：剥离控制字符、拒绝以 `/` 开头或含可见 `@` 指令范围（`visibleMentionDirectiveRanges`）及含未脱敏凭据的文本，校验图标枚举与 `launchMode` 枚举。
- **协调器联动**：
  - `CrossSessionMemoryCoordinator.syncProject` 在 Phase 2 完成后异步刷新当前项目活跃语言的欢迎页建议缓存；`GlobalUserMemory` 手动编辑或整理完成后触发已缓存作用域在下次访问或后台刷新。

### 4. 上下文组成归因与三大前端界面升级
- **上下文组成诊断（`context-diagnostics.ts`）**：
  - `MemoryInjection.systemPromptSection` 使用清晰标题 `## Personal Preferences (USER_MEMORY.MD)`（同时在 `partitionSystem0Slices` 中兼容既有 `## Global USER_MEMORY.MD` 标题与 `Global USER_MEMORY.MD is available...` 指针），精确切分 `userPreferenceText` 与 `projectMemoryText`。
  - `SessionContextCompositionSchema.systemDetail` 新增 `userPreferenceTokens`，纳入 `orderedLeaves` 参与锚点校准与 Hamilton 整数分桶。
- **HUD 浮窗（`FloatingStatusHud.tsx`）**：
  - `系统` 行摘要标签区分 `含偏好 · 记忆`、`含偏好`、`含记忆`；展开明细展示可点击的 `个人偏好 / Personal preferences` 行（点击调用 `openConfigDialog("memory")` 并关闭浮窗，定位至设置页个人偏好卡片）与 `项目记忆 / Project memory` 行。
- **设置页（`MemoryContextPanel.tsx`）**：
  - 分组升级为 `个人偏好 / Personal Preferences`（定位锚点 `#globalUserPreferencesSection`），新增 `编辑 / Edit` 内联 Markdown 编辑态（`保存 / Save`、`取消 / Cancel`、实时预计 Token 与上限提示、409 版本冲突友好提示）及 `立即整理 / Organize now`。
- **欢迎页与输入框左下角单按钮模式选择器（`Conversation.tsx`、`ChatComposer.tsx`、`composer.css` & `main.tsx`）**：
  - 新增 `services/welcome-suggestions.ts`；欢迎页加载当前 `(homeProjectDirectory(), localeTag(), currentLaunchMode)` 的快速启动建议，首屏直显前 4 条（`continue` 续接项带清晰续接徽标）+ `更多` 下拉 + 安静的「刷新建议」图标按钮。
  - 悬停/聚焦/非空草稿态零跳变保护；点击建议在空草稿且携带 `launchMode` 时联动切换左下角 `Work / Code / Mission` 模式，并填入输入框聚焦。
  - 输入框左下角模式选择（`!props.conversationActive`）由三按钮横向平铺重构为单一紧凑无边框工具栏下拉按钮（`DropdownMenu`，显示当前模式图标 + 名称 + 下拉箭头，展开带模式说明与选中对勾的三选一菜单，纳入 `useDisclosure` 与响应式图标/溢出菜单保护，同步清理旧 `.composer-launch-modes` 平铺样式）。
