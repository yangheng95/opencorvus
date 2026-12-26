# OpenCorvus 第十六轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 87–91）

> **日期**：2026-12-26
> **状态**：已完成并验收（Round 16 / Waves 87–91）
> **基线提交**：`f6a4d19c2`（Round 15 / Waves 82–86 全部收官并推送至 `origin/main`）

---

## Recall（原始要求、约束、已读资料与全仓搜索基线）

### 1. 用户原始要求
> “继续指挥astra调查项目中的破碎感，矛盾感，和任何历史债，并根据你的知识和裁决进行优化”

### 2. 硬约束与不可回退指标
- **架构与拓扑硬门**：保持静态循环依赖强连通分量（Strongly Connected Component，SCC）`0`、动态字面量循环 `0`、合并循环 `0`（`0/0/0`），Workspace（工作区）包循环 `0`，Knip 生产死代码/未用依赖 `0`，全仓非流式大语言模型（Large Language Model，LLM）调用 `0`，全仓活跃 TypeScript（TS）抑制注释 `0`，OpenAPI/SDK/文档路由完全同步。
- **里程碑突破目标（Round 16）**：
  1. **后端非迁移生产模块 100% `< 1,000` 行**：拆解剩余最后 **7** 个 `> 1,000` 行后端核心模块（`session/index.ts`、`session/prompt/state.ts`、`task-api/retention.ts`、`protocol/store.ts`、`session/compaction.ts`、`session/runtime-context.ts`、`project/project.ts` 全部 `< 950` 行）及 6 个 `950–999` 行高耦合子系统模块（`BF-S1..BF-S6`）。
  2. **Overlay 前端 TS/TSX 与 CSS 100% `< 800` 行**：拆解剩余最后 **10** 个 `>= 800` 行 TS/TSX 模块（`BG-S1..BG-S10` 全部 `< 700` 行）及最后 **3** 个 `>= 800` 行层叠样式表（Cascading Style Sheets，CSS）文件（`sidebar.css`、`chat-bubble.css`、`inspector.05.01-browser.css`，保证精确层叠等价）。
  3. **全仓测试树 + 非测试树 100% 零显式 `any`**：清零后端测试树剩余全部 **114** 个文件里的 **230** 处显式 `any`（`230 → 0`），同步清零合并 **128** 个高诊断测试文件里的 **646** 条 TS 诊断（后端测试树总诊断 `1,562 → 916`，其余 1,184 个文件零回退），实现 **非测试树 + Overlay 测试树 + 后端测试树全仓 0 `any` / 0 抑制**！
  4. **数据库 Schema 版本化演进**：对历史遗留项 **BB-17**，绝不修改已交付 OCV2（OpenCorvus SQLite v2）v1–v29 迁移，通过新增保留用户数据的版本化自动迁移 **OCV2 v30**（`skill-baseline-canonical-v30.ts`）将 `session_event` 中的 `skill_surface_baseline` 规范化为单一权威结构 `baseline_entries`（删除冗余 `baseline_names`），通过 `bun run check:database-migrations` 与双升级路径测试验收。
  5. **无破坏契约收口 BB-16**：以有界 LRU（Least Recently Used，最近最少使用）按任务单调递增安全整数代际表（`taskLiveReplayIncarnations`，上限 `512`）取代 `protocol/store.ts` 中无界增长的 `taskLiveSequences` / `taskLiveRetentionFloors` 与单一进程固定 `TASK_LIVE_EPOCH`，保持外部 `live_epoch` / `after_live_epoch` 正整数线协议零破坏兼容，同时在任务回收/淘汰后对过期游标强制发出 `task.live_replay_expired` 触发完整水合，且已挂载服务端推送事件（Server-Sent Events，SSE）在任务重开时通过 `newEpoch > cursor.epoch` 正常推进而不丢消息。
  6. **修复实测持续集成（Continuous Integration，CI）#51916596822 故障**：修复 `packages/sdk/js/src/startup-receipt.ts` 在 Linux 上 `fs.watchFile` 异步初始 `stat()` 与 `check()` + 子进程 `fs.renameSync` 竞态导致的 `server.test.ts:173` 超时问题，替换为确定性 `setInterval` 轮询（带 `unref()` 与完整清理）。
- **用户界面（User Interface，UI）验收约束**：严禁新增、修改或运行任何 UI 自动化测试；必须使用可见有头 Chromium（`headless: false`，经 Node.js 启动 Playwright）截取真实渲染画面并人工逐张核查。
- **保护边界与 Git 约束**：禁止改动 `package.json`、`bun.lock`、`Cargo.toml`、`Cargo.lock`、`script/video/**`、`packages/inspect-benchmark/**`、`packages/opencorvus/script/benchmark/harbor/**`；禁止绕过 `Provider.getLanguage`/`Provider.getProvider`；禁止 `git reset` / `git clean` / `git rebase` / `--force` / `--no-verify`；每波次严格按精确路径提交并在终局收敛验证通过后自动合并远端并推送。

### 3. 四路并行只读 Astra 审计报告与核实结论
四路独立只读 `gpt-6.3-astra`（`xhigh` 推理）审计均零改动完成，核心高危项已逐行源码复核确认：
- **Slice BE（后端最后 7 个 `> 1,000` 行核心模块 + BB-16 / BB-17 / BB-23）**：
  - 实证 **2 P0**（`BE-01` 已复现的 Prompt Owner 释放重试永久微任务死循环；`BE-02` Project 删除事务未拦截跨进程存活的持久 Prompt Owner）、**14 P1**（`BE-03..17`，涵盖历史会话清理越界、归档/折叠边界、事件日志与持久化恢复、Retention 边界竞态、Compaction 折叠与重入、Runtime Context 句柄泄漏、Project 注册/删除/归并原子性等）、**7 P2**（`BE-18..23`）。
  - 编译器 + 拓扑 + Knip 联合验证 **7 项零循环拆分蓝图（`BE-S1..BE-S7`，新增 8 个兄弟模块）**：全部入口 `< 950` 行（`session/index.ts` 884、`session/prompt/state.ts` 761、`task-api/retention.ts` 800、`protocol/store.ts` 930、`session/compaction.ts` 815、`session/runtime-context.ts` 734、`project/project.ts` 899），`0` 诊断、`0/0/0` 循环、`0` Knip、`307/307` 导出一致。
- **Slice BF（Memory / Habit Guard / RSI / Scheduler / Continuous Goal / Mission / BB-12 / CLI / ACP / LSP / MCP + 21 篇架构文档）**：
  - 实证 **12 P1**（`BF-01` MCP 资源文本缺少 `synthetic: true` 伪装人类输入；`BF-02` Mission 会话查询丢失 Project ID 隔离；`BF-03` Server 提前回滚导致 Scheduler 代际重叠；`BF-04` RSI 计划预算按 Run 而非 Plan 计数；`BF-05` Project 归并遗留确定性 Project Memory；`BF-06` `memory.enabled=false` 未关闭 Project Organizer；`BF-07` ACP 在所有权校验前记录消息 Parts；`BF-08` 遗留项 BB-12 动态专家团身份双权威收敛；`BF-09` ACP 权限水合遗漏委派子会话及重连丢失；`BF-10` RSI 回放曝光归因错误；`BF-11` 子代理 Worktree 扫描丢弃可执行权限位变更；`BF-12` 全局欢迎页证据越权引入项目标题）、**11 P2**（`BF-13..23`）、**17 项架构文档漂移（`D-01..D-17`）**、**5 处未用局部导入**、**6 项零循环拆分蓝图（`BF-S1..BF-S6`）**。
- **Slice BG（Overlay 最后 10 个 `>= 800` 行 TS/TSX + 3 个 CSS + i18n + Tauri IPC + Website 剩余表面）**：
  - 核验 37/37 Tauri IPC 命令与 4 事件零破坏失配、314 个 Overlay 测试零违规 UI 自动化测试、Website 396 路由/11 对博客/117 双语版本日志/399 链接零断链。
  - 实证 **3 P1**（`BG-01` 原生浏览器预览 `A→B→A` 几何租约落回过期坐标；`BG-02` 单个 Worktree 删除后导航丢失保留告警回执；`BG-03` Live Browser 画布 `Tab` 键焦点陷阱）与 **20 P2**（`BG-04..23`，含无界 Session Inbox/未完成流累积、延迟读取跨越面板卸载、Artifact Space 刷新饥饿、Git 反馈语言冻结、8 处硬编码英文 Composer 来源标签、不可达 `unavailable` 浏览器阶段、浏览器就绪提示对比度 4.46:1/4.39:1→`--text-soft` 6.06:1/5.42:1、`OcCaseGallery` 过期章节播放、24 个孤立 i18n 键、`OcLayout` 缺失自引用 `hreflang`、`Panels.astro` 重复 `class` 属性、官网深色 `::selection` 2.83:1 对比度、`workspace-file-identity.test.ts` 冗余空调用断言）。
  - 编译器联合验证 **10 项零循环 TS/TSX 拆分（`BG-S1..S10` 全部 `< 700` 行）** 与 **3 项 AST 精确等价 CSS 拆分（`BG-CSS1..CSS3`）**。
- **Slice BH（后端全量 1,312 测试文件 `any` 清零 + Top-16 高诊断簇 + 负向断言治理 + Windows `persistent-frame` 超时诊断）**：
  - 内存编译器实证：合并 **128** 个后端测试文件（**Batch BH-1** 64 文件 115 `any` 317 诊断 + **Batch BH-2** 64 文件 115 `any` 329 诊断）实现显式 `any` **`230 → 0`**、诊断 **`646 → 0`**，且其余 1,184 个测试文件零回退；确认 `frontend-visual-sidecar-contract.test.ts` 为纯后端契约测试应保留；给出 16 处纯负向断言正向改写方案与 `shell/persistent-frame.ts` `TimeoutStop` 诊断增强方案。

---

## 分波次架构裁决与零冲突文件围栏（Waves 87–91）

| 波次 | 并行配对 | 职责范围 | 独占文件围栏（严禁跨波次编辑） |
|---|---|---|---|
| **Wave 87** | Pair 1（∥ Wave 88） | 后端核心最后 7 个 `> 1,000` 行零循环拆分（`BE-S1..S7`）+ `BE-01..23` + `BB-16` 有界每任务单调安全整数代际 + `BB-17` OCV2 v30 迁移 + SDK `startup-receipt.ts` Linux CI 修复 | `packages/opencorvus/src/{session/{index,assistant-commits,message-part-operations,compaction,compaction-fold,runtime-context,ephemeral-handles,fork-session,event-log,context-diagnostics,message-row-writers}.ts,session/prompt/{state,owner-settlement,owner}.ts,task-api/{retention,retention-boundaries}.ts,mission/retention.ts,protocol/{store,task-scoped-reads}.ts,conversation/view.ts,engine/{model-task,model-conversation}.ts,bus/peer-change.ts,session/wake-hub.ts,server/routes/{task-event-stream,task-event-codec,task-conversation,work-ledger}.ts,project/{project,registration-authority,project-registry,identity-convergence,delete}.ts,storage/{schema-migration.ts,migrations/**},rsi/skill-exposure.ts}`、`packages/opencorvus/script/check/database-migrations.ts`、`packages/sdk/js/{src,test}/startup-receipt*`、Wave 87 对应聚焦后端单测（不触碰 Wave 89 的 BF 模块） |
| **Wave 88** | Pair 1（∥ Wave 87） | Overlay 最后 10 个 `>= 800` 行 TS/TSX 拆分（`BG-S1..S10` `< 700` 行）+ 最后 3 个 CSS 拆分（`BG-CSS1..CSS3`）+ `BG-01..23` + `transport-protocol` 流缓冲上界 + Website 缺陷修复 & v30 架构视图对齐 | `packages/overlay/{src,test,script}/**`、`packages/transport-protocol/{src,test}/**`、`packages/web/{src,test}/**` |
| **Wave 89** | Pair 2（∥ Wave 90A ∥ Wave 90B） | 后端子系统 `BF-01..23` + `BF-S1..S6` 零循环拆分 + 5 处未用局部导入 + `shell/persistent-frame.ts` `TimeoutStop` 诊断 + `D-01..D-17` 架构文档对齐 | `packages/opencorvus/src/{memory/**,rsi/{operator-policy,evaluator,budget-ledger,replay-harness,replay-coordination,genome-smoke}.ts,scheduler/**,mission/{session,execution-closure,execution-wake-occurrence,acceptance-ledger,caller-participant}.ts,engine/{agent-coordination,coordination-outcomes,team-collaboration}.ts,orchestrator/task-event.ts,agent/runner.ts,session/{prompt/parts,habit-guard,subagent-worktree,subagent-worktree-scan,subagent-apply}.ts,tool/{capability-runtime-catalog,catalog-publications}.ts,acp/**,mcp/**,lsp/**,interactive-artifact/mcp-app-host.ts,cli/**,server/{server,http-app,routes/mission,routes/config}.ts,protocol/{scheduler-message,protocol.sql}.ts,shell/persistent-frame.ts}`、`specs/current/architecture/**`、`packages/opencorvus/test/shell/persistent-admission.test.ts` 与新建聚焦单测 `packages/opencorvus/test/r16-bf-*.test.ts` |
| **Wave 90A** | Pair 2（∥ Wave 89 ∥ Wave 90B） | 全仓零 `any` 测试树攻坚前半程（Batch BH-1：精确 64 个后端测试文件，`115 → 0` `any`，`317 → 0` 诊断 + 负向断言转正向 + 公共夹具 `test/fixture/conversation-tool-part.ts`） | 仅限 Slice BH 定义的 Batch BH-1 精确 64 个 `packages/opencorvus/test/**` 文件 + `packages/opencorvus/test/fixture/conversation-tool-part.ts` |
| **Wave 90B** | Pair 2（∥ Wave 89 ∥ Wave 90A） | 全仓零 `any` 测试树攻坚后半程（Batch BH-2：精确 64 个后端测试文件，`115 → 0` `any`，`329 → 0` 诊断 + 负向断言转正向 + 公共夹具 `test/fixture/stream-event.ts`） | 仅限 Slice BH 定义的 Batch BH-2 精确 64 个 `packages/opencorvus/test/**` 文件 + `packages/opencorvus/test/fixture/stream-event.ts` |
| **Wave 91** | 终局收敛 | OpenAPI/SDK/双语 API 文档同步、可见有头 Chromium 双语双主题视觉验收（Overlay + Website）、全部 12 项已提交 `HEAD` 硬门禁、全仓非测试 + 测试 AST 零 `any` 普查、取证 `ls-tree`、台账回填与自动合并推送 | 生成产物同步、`specs/records/2026-12/2026-12-26-round16-systemic-coherence-audit-and-consolidation.md` |

---

## 交付与验收台账（Waves 87–91）

| 波次 | 提交 SHA | 核心成果 | 外部验证状态 |
|---|---|---|---|
| **Plan** | `9c32ed610` | Round 16 四路深度审计裁决、OCV2 v30 与 BB-16 协议方案及 Waves 87–91 零冲突落盘 | PASS（`check:architecture-index` 21 篇文档 / 87 链接） |
| **Wave 88** | `a49374e3a` | Overlay 最后 10 个 TS/TSX 零循环拆分（全部 `< 700` 行，全仓 `>= 800` 行归零）+ 最后 3 个 CSS 层叠等价拆分（全仓 `>= 800` 行归零）、`BG-01..23`、`transport-protocol` 8 MiB 流事件上界、官网修复（`OcCaseGallery` / `hreflang` / `Panels.astro` / 深色选区 7.03∶1）与 OCV2 v30 双语架构视图对齐（67 文件） | PASS（Overlay `typecheck` / `check:i18n` 5,698 键 / `check:css-tokens` 14,464 引用 / `build` / 121 聚焦单测；`transport-protocol` 111/111；Website `astro check` 0 错 0 警 / 31/31 测试） |
| **Wave 87** | `15d8995cb` | 后端最后 7 个核心大模块零循环拆分（全部 `< 950` 行，新增 8 兄弟模块）、`BE-01..23`（围栏内 21 项）、`BB-16` 有界 LRU 每任务单调安全整数代际、`BB-17` 保留用户数据的版本化自动迁移 OCV2 v30（`skill-baseline-canonical-v30.ts`，v1–v29 原封不动）、SDK `startup-receipt.ts` Linux CI `51916596822` 竞态根因修复（48 文件） | PASS（`typecheck` 0 错；`check:database-migrations` OCV2 v30 / 30 步 / 117 映射；Knip 0；`check:control-lease-owners` 21/23；`check:module-topology` 1,999 模块 0/0/0；后端 352 单测 + SDK 253/253 隔离测试） |
| **Wave 89** | `f02de3c5e` | 后端子系统 `BF-01..23`、Wave 87 移交项 `BE-03`/`BE-05`、`BF-S1..S6` + `skill/manager.ts` + `storage/attachment-store.ts` 共 8 项零循环拆分（**达成后端非迁移模块 100% `< 1,000` 行**，最大 `tool/bash.ts` 991 行）、持续集成 `51916596822` 剩余双根因修复（`task-api/retention.ts` 失败立即传播 + `wave43-splits-and-topology.test.ts` 边同步）、`shell/persistent-frame.ts` `TimeoutStop` 诊断、`lsp/typescript-service.ts` `TS2353` 修复、5 处未用局部导入清理及 `D-01..D-17` 架构文档对齐（97 文件） | PASS（`typecheck` 0 错；Knip 0；`check:architecture-index` PASS；`build-terminal-fact-publication.test.ts` 22/22；`wave43-splits-and-topology.test.ts` 8/8；`persistent-admission.test.ts` 18/18；`r16-bf-*` 13/13；关联回归 276/276；188/188 公开导出一致） |
| **Wave 90A** | `ee8bea5d4` | 后端测试树 Batch BH-1（64 现有测试 + `test/fixture/conversation-tool-part.ts`）：显式 `any` `115 → 0`，TS 语义诊断 `317 → 0`，负向断言正向改写（65 文件） | PASS（64 套 974/974 单测在沙箱外全通，含 2 套 Windows 低完整性内核沙箱 Shell 套件 20/20） |
| **Wave 90B** | `f1778face` | 后端测试树 Batch BH-2（63 现有测试 + `test/fixture/stream-event.ts`）：剩余最后 `115 → 0` 显式 `any`（**达成全量 1,326 个后端测试文件 `0 any / 0` 抑制**），TS 语义诊断 `329 → 0`，负向断言正向改写（64 文件） | PASS（55/55 套共 637/637 单测全通，`AnyKeyword = 0`，`Diagnostics = 0`） |
| **Wave 91** | 本次台账提交 | OpenAPI/SDK/双语 `api.mdx` 同步复核（`bun ./script/generate.ts` 零漂移，477 接口 29 分组一致）、12 项已提交 `HEAD` 硬门禁全通、5,197 文件全仓 AST 普查、可见有头 Chromium 15 张双语双主题截图人工视觉核验（Overlay Dark EN + Light ZH-CN + Website EN/ZH-CN，0 错误 / 0 失败请求）、`git ls-tree` 取证与 `origin/main` 推送 | PASS（`check:module-topology` `2,010` 模块 `11,990` 边 `0/0/0` 循环；`check:package-boundaries` 0 循环；Knip 0；`database-migrations` v30；`api:routes-check` / `docs:check` PASS；SDK 253 / Transport 111 / Channel 203 全通；AST：`3,408` 非测试 `0/0`、`1,326` 后端测试 `0/0`、`316` Overlay 测试 `0/0`、`147` 其余测试 `42/0`（仅 9 个 `channel-runtime` 测试文件）；`R16_UNIQUE_LIVE=431, MISSING_IN_HEAD=0, FORBIDDEN=0`） |
