# OpenCorvus 第九轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 46–51）

## Recall（回溯基线与硬约束）

- **用户原始要求**：连续第九轮指令“继续指挥astra调查项目中的破碎感，矛盾感，和任何历史债，并根据你的知识和裁决进行优化”（延续前八轮 Waves 1–45 已推送至 `origin/main` 的基线 `b0ef63ba8`，继续清除结构性双源、破坏性并发隐患、生命周期泄漏、强连通动态循环、巨型单文件与未清死代码）。
- **审计基线**：`HEAD == origin/main == b0ef63ba8b6f6bd76f8ae40c123d9b2463c11536`（2026-12-21）。
- **全仓实时扫描与四切片并行只读深度审计结果**（Astra `gpt-6.3-astra`、`reasoning_effort=xhigh`、严格 `-s read-only`，零仓库修改）：
  1. **Slice AC（自进化 Recursive Self-Improvement [RSI]、记忆 Memory、插件软件开发工具包 Software Development Kit [SDK] 与宿主、专家团 Expert Squads / Multica、死代码工具 Knip）**：审计 2,025 个文件 / 114,866 行代码（Lines of Code [LOC]），确认 9 处大语言模型（Large Language Model [LLM]）调用全部流式（0 非流式），122 项专家团与 707 项能力检查通过；发现 **14 项缺陷（1 个 P0、8 个 P1、5 个 P2）**、**2 项 Knip 裁决**（保留跨包入口 `packages/script/src/packaged-task.ts` 并修正 `knip.config.js`；迁移 2 个测试后删除 `packages/opencorvus/src/rsi/index.ts`），以及 **8 份经 TypeScript 5.8.2 编译器实证的零静态环拆分蓝图**。
  2. **Slice AD（浏览器执行 `browser-use`、浏览器预览 `browser-preview`、工作产物 `work-artifact`、交互式产物 `interactive-artifact`、视觉工具集 `vision-toolkit` 及 Overlay 便携式文档格式 Portable Document Format [PDF] / Office / 交互式产物视图）**：审计 129 个文件 / 36,174 LOC，确认 0 非流式 LLM 调用、20/20 渲染器契约对齐；发现 **27 项缺陷（2 个 P0、13 个 P1、12 个 P2）** 及 **5 份编译器实证零静态环拆分蓝图**。
  3. **Slice AE（后 Wave 43 662 模块动态强连通分量 Strongly Connected Component [SCC] 拆解、调度器 Scheduler / 任务 Mission / 持续目标 Continuous Goal / 任务控制面 Task Application Programming Interface [API]、服务端路由、存储与附件、模型上下文协议 Model Context Protocol [MCP] 认证、死文件 `task-root-ingress-source.ts` 及 11 个后端核心巨型文件）**：精确线性规划求解（SciPy + HiGHS）并附带独立边不交环下界证明——全图无约束最小反馈边集为 **32 条边**，保留现有静态导入的纯动态最小反馈边集为 **58 条边**（其中仅 6 条协调边 `AE-A` 即可将 662-SCC 骤降至 **281**，`AE-A..AE-D` 28 条边降至 **36**，`AE-A..AE-J` 58 条边完全清零至 **0 循环 SCC**）；发现 **18 项缺陷（0 个 P0、8 个 P1、10 个 P2）**，实证 `packages/opencorvus/src/engine/task-root-ingress-source.ts` 全仓零引用可安全删除，产出 **11 个父文件 / 15 个新模块的编译器实证零静态环拆分蓝图**（463/463 公开符号精确一致）。
  4. **Slice AF（Overlay 剩余子系统与版本控制系统 Version Control System [VCS] 破坏性操作前置条件）**：审计全部 741 个 Overlay 模块（含 Wave 45 新拆 21 个模块，0 严格未用绑定）、266 个测试文件（0 禁止的文档对象模型 Document Object Model [DOM] / 界面快照 / 文案钉死测试，发现 `conversation-agent-live-activity.test.ts` 中 4 处仅“缺失”负向断言需改为正向同级保留断言）与全量国际化（Internationalization [i18n]）键（0 缺失）；发现 **25 项缺陷（2 个 P0、11 个 P1、12 个 P2）** 及 **12 份编译器实证零静态环 Overlay 拆分蓝图**。
  - **第九轮四切片合计**：**84 项实证缺陷（5 个 P0、40 个 P1、39 个 P2）** + **3 个 Knip 告警全部根治** + **662-SCC 架构级动态环拆解（目标 662 → 0，至少完成高杠杆核心波次并实测）** + **36 个巨型文件零静态环拆分**。
- **主 Agent 原文源码复核已证实的 9 处关键根因**：
  - `R9AC-P0-01`：`packages/opencorvus/src/rsi/eval-bank.ts:219-222` 仅用 `type='text' AND coalesce(synthetic,0)=0` 拉取用户轮次，将宿主注入的 `kind: "context", source: "system"` 部件写入 RSI 回放胶囊。
  - `R9AD-P0-01`：`packages/opencorvus/src/browser-preview/region-comparison.ts:202` 预分配最终 `ProjectRuntimePaths.browserPreviewJobRoot()`，而 `evidence-runner.ts:378-383,665-677` 强制拒绝非 `.browser-preview-region-preparing-*` 子目录，导致区域比对百分百在抓拍前崩溃。
  - `R9AD-P0-02`：`packages/opencorvus/src/browser-preview/layout-geometry-diagnostic.ts:416-417` 同时传 `manifestPath` 与 `artifactPaths: { manifest: manifestPath }`，触发 `persist.ts:938-939` 保留角色冲突 `preview_resource_role_conflict: reserved role manifest`。
  - `R9AF-P0-01`：`packages/opencorvus/src/project/vcs.ts:604-634` 的 stash apply/pop/drop 仅接受可变位置索引 `stash@{N}`，无不可变对象标识（Object Identifier [OID]）前置校验，并发增删贮藏可静默销毁错误贮藏。
  - `R9AF-P0-02`：`packages/opencorvus/src/project/vcs.ts:543-568` 的文件丢弃与未跟踪文件删除仅按路径执行，无审查时的条目身份/修订前置条件。
  - `R9AE-P1-01`：`packages/opencorvus/src/task-api/cancellation.ts:305-309` 进程内取消操作表仅按 `taskID` 索引，已提交结算但尚在释放资源的旧波次会误吞新输入后的新停止请求。
  - `R9AE-P1-02`：`packages/opencorvus/src/session/prompt/state.ts:1352-1375` 在工作树释放抛错时直接抛出 `terminalError`，丢弃已从持久化所有者消费出的 `through` 唤醒序列。
  - `R9AE-P1-05`：`packages/opencorvus/src/scheduler/recurrence.ts:18-51` 未校验日历合法性与正间隔（`20260231` 静默顺延至 `20260303`，`INTERVAL=0` 静默耗尽为 `null`）。
  - `R9AE-P1-07`：`packages/opencorvus/src/server/routes/session/events.ts:212-215` 服务端推送事件（Server-Sent Events [SSE]）缓冲容量检查按历史去重总数 `seenProtocolEventIDs.size` 而非实际留存帧数 `bufferedProtocolEvents.length` 计费。
- **硬约束与并发脏工作区保护边界**：
  - 严格遵守仓库根 `AGENTS.md`：单事实来源、零后备路径（fallback）、流式 LLM、无流程门（gate）、正向契约测试、禁止新增/修改/运行任何界面自动化测试、界面改动必须以 Windows Node.js Playwright 有头可见 Chromium（`headless: false`）真实双语双主题截图人工复核。
  - **绝对不可修改或暂存的并行脏文件**（基线 `HEAD` 对比证实）：
    - `packages/opencorvus/src/bun/index.ts`
    - `packages/opencorvus/src/engine/{control-lease,describe,task-root-fact-store}.ts`
    - `packages/opencorvus/src/protocol/{delivery,delivery-projection}.ts`
    - `packages/opencorvus/src/session/compaction.ts`
    - `packages/web/src/content/expert-squad-distribution.generated.ts`
    - `script/video/**`、`package.json`、`Cargo.toml`、`Cargo.lock`、`tauri.conf.json`、`packages/inspect-benchmark/**`、`packages/opencorvus/script/benchmark/harbor/**`。
  - 隔离提交统一使用独立暂存索引 `GIT_INDEX_FILE` + `git write-tree` + `git commit-tree` + `git update-ref HEAD`（绝不触碰 `.git/index.lock`，绝不使用 `--no-verify` / `git reset` / `git clean` / `rebase` / `force push`）。

---

## 一、首席架构师裁决与总原则

1. **先止血五项 P0 与关键并发/所有权缺陷，再彻底消灭 662-SCC 与巨型单文件**：
   - `R9AC-P0-01`（RSI 胶囊污染）、`R9AD-P0-01/02`（浏览器预览区域比对与布局诊断双崩溃）、`R9AF-P0-01/02`（Git stash/discard 无前置条件破坏性竞态）属于真实数据破坏或百分百失败路径，必须在各自波次内优先以单事实来源根治，严禁兼容旧坏路径。
2. **动态循环拆解坚持纯组合与领域归属，严禁伪解耦**：
   - 执行 Slice AE 的 `AE-A` 至 `AE-J`（58 条精确动态边）时，必须通过显式类型化组合边界（Typed Composition）与现有组合模式完成；严禁使用计算字符串动态导入、弱类型服务定位器、事件总线中继或隐藏内置通用工具。
   - **顺序约束**：必须在 `engine/task-root-ingress-delivery.ts` 拆出 `abandoned-dispatch.ts` 之前或同步完成 `AE-C` 与 `AE-I`，防止多复制一条到 `session/loop` 的动态边。
3. **Knip 死代码三项告警全部归零**：
   - `packages/script/src/packaged-task.ts`：保留（被外部包通过 workspace 依赖消费），在 `knip.config.js` 中补正 `packages/script` 入口声明。
   - `packages/opencorvus/src/rsi/index.ts`：将 2 个测试消费者迁移到具体子模块后直接删除历史聚合桶（barrel）。
   - `packages/opencorvus/src/engine/task-root-ingress-source.ts`：全仓实证零引用，直接删除。
4. **OpenAPI 与 SDK 契约严格同步**：
   - 凡改动后端路由输入/输出或错误契约的波次（Wave 47 浏览器/预览错误契约、Wave 48 自动化校验/Session 事件流 404 契约、Wave 50 VCS stash OID 与 discard 前置条件），在主 Agent 侧统一执行 `bun run --cwd packages/sdk/js build` 重生成 `packages/sdk/openapi.json` 与 `packages/sdk/js/src/gen/**`，并实测 `bun run api:routes-check` 与 `bun run docs:check` 全绿后随该波次一并提交。
5. **正向测试契约与双语真机视觉验收**：
   - 替换 `packages/overlay/src/store/conversation-agents/__tests__/conversation-agent-live-activity.test.ts` 中 4 处仅缺失负向断言为同级保留正向断言；所有新增测试均为聚焦正向行为/错误契约测试。
   - 所有 Overlay 与文档/产物视图改动（Waves 47、50、51）在 Wave 51 末尾统一由主 Agent 启动真实本地开发服务（`bun ./src/index.ts serve` + `OPENCORVUS_OVERLAY_DIST`），经 Node.js Playwright 有头可见 Chromium（`headless: false`）在 `en-US` 浅色与 `zh-CN` 深色模式下实拍全套截图并用 `read_file` 逐张人工复核。

---

## 二、分波次互不重叠实施计划（Waves 46–51）

### Wave 46（Slice AC：RSI、Memory、Plugin SDK/Host、Expert Squads / Multica 与 Knip）

- **文件范围（与 Wave 47 严格零重叠）**：`packages/opencorvus/src/{rsi,memory,plugin,expert-squad}/**`、`packages/plugin/**`、`knip.config.js`、对应单元测试。
- **核心交付**：
  1. 修复 `R9AC-P0-01`：`rsi/eval-bank.ts` 复用 `packages/util/src/conversation-history.ts` 的唯一用户消息与纯文本判定，排除宿主系统上下文部件，并升级胶囊资格版本以淘汰受污染旧胶囊。
  2. 修复全部 8 项 P1（`R9AC-P1-01..08`）与 5 项 P2（`R9AC-P2-01..05`）：偏好变更 `noop` 持久化保留、跨会话记忆提取积压排空与租约到期唤醒、记忆提取上下文预算严格封顶与截断标记可控、RSI `replay-coordination` 支持基础设施抑制/管理关闭终态收敛、RSI `meta-evaluator` 补齐对话观测器并消除 32K 静默截断、`micro-tool-provider` 保留模型可见 JSON Schema 枚举/下界约束、Multica `integrity` 角色输出 `platform_integrity_review` 契约、`plugin/index.ts` 退役清理错误显式传播。
  3. 解决 2 项 Knip 告警：修正 `knip.config.js` 覆盖 `packages/script/src/packaged-task.ts`；迁移 2 个测试后删除 `packages/opencorvus/src/rsi/index.ts`。
  4. 执行 8 份编译器实证零静态环拆分（`rsi/types.ts`、`packages/plugin/src/artifact-catalog.ts`、`memory/{project-memory,conversation-history,welcome-suggestions}.ts`、`plugin/index.ts`、`expert-squad/{manager,multica-import}.ts`）。
- **独立验收**：`turbo run typecheck --filter=@opencorvus-ai/plugin --filter=opencorvus`、`check:expert-squad-topology`、`check:expert-squad-types`、`check:expert-squad-capabilities`、`check:module-topology`、隔离单测（带 `OPENCORVUS_PROCESS_SUPERVISOR`）。

### Wave 47（Slice AD：Browser-Use、Browser-Preview、Work/Interactive Artifacts、Vision 与 Overlay 产物/PDF 表面）

- **文件范围（与 Wave 46 严格零重叠）**：`packages/opencorvus/src/{browser-use,browser-preview,work-artifact,interactive-artifact,vision-toolkit}/**`、`packages/opencorvus/src/server/routes/{browser,browser-preview}.ts`、`packages/overlay/src/components/{PdfPreview*,OfficePreview*,ArtifactPreview*,WorkArtifactPreview*,InteractiveArtifact*,ThreeDPreview*}` 及对应测试；路由契约变更由主 Agent 同步 `packages/sdk/**`。
- **核心交付**：
  1. 修复两项 P0：`R9AD-P0-01`（`region-comparison.ts` 与 `evidence-runner.ts` 统一以 `ProjectRuntimePaths.browserPreviewJobRoot()` 为唯一区域任务根目录）、`R9AD-P0-02`（`layout-geometry-diagnostic.ts` 移除与 `manifestPath` 冲突的保留角色 `artifactPaths.manifest`）。
  2. 修复全部 13 项 P1（`R9AD-P1-01..13`）与 12 项 P2（`R9AD-P2-01..12`）：消除 `1920x1200 -> 1440x1080` 静默裁剪与 `capped: false` 谎报、任务级提升单调性、证据绑定视口修订、promote 路由校验存活/解析器、`node-executor.ts` 派生窗口中止传播、胶囊浏览器可执行路径一致、预览全阶段取消传播、`worker-entry.ts` 先清理后删除会话防事件丢失、worker 超时归还页面许可、operator 路由透传请求中止、`tabList()` 并发防旧覆盖、共享扩展标签物理串行变更、写态 `evaluate`（`read_only: false`）失效快照、像素/边界框取整统一、Office 渲染校验与清理对齐、`interactive-artifact/schema.ts` O(N) 树校验、Overlay PDF/3D/交互式产物取消与错误呈现修复。
  3. 执行 5 份编译器实证零静态环拆分（`browser-preview/{persist,evidence-runner}.ts`、`work-artifact/presentation.ts`、`browser-use/worker-entry.ts`、`packages/overlay/src/components/PdfPreview.tsx`）。
- **独立验收**：后端与 Overlay（`--conditions=browser`）单测、Overlay `typecheck` 与 Vite 构建、OpenAPI/SDK 同步与 `api:routes-check` / `docs:check`、`check:module-topology`。

### Wave 48（Slice AE Part 1：核心后端行为 P1/P2 修复与死文件清除）

- **文件范围**：`task-api/cancellation.ts`、`session/prompt/state.ts`、`engine/{task-root-ingress-delivery,store,task-root-ingress-source}.ts`、`scheduler/**`、`continuous-goal/**`、`storage/{db,attachment-store}.ts`、`mcp/{connection-factory,auth,oauth-provider,oauth-finish}.ts`、`server/routes/{global-automations,session/events}.ts`、`session/{runtime-contract,loop}.ts`、`tool/surface-resolver.ts` 及对应测试；路由契约变更同步 `packages/sdk/**`。
- **核心交付**：
  1. 修复全部 8 项 P1（`R9AE-P1-01..08`）：Task 取消操作按持久 pending stop 事件关联防旧波次吞新停止；Prompt 释放与唤醒序列移交解耦避免清理失败吞唤醒；本地 Task 激活存活检查绑定至真实执行预留所有者；Event 唤醒恢复统一套用原始 `Bus.withCausation()` 上下文；`scheduler/recurrence.ts` 严格校验真实日历日期、正间隔及带排除日期描述；`adoptRetainedCleanup()` 在释放成功前保留可重入凭据；`session/events.ts` 按实际留存帧数计费并独立有界去重；MCP OAuth 刷新建立按数据根/作用域/修订的共享交换所有者防止旋转凭据并发竞态。
  2. 修复全部 10 项 P2（`R9AE-P2-01..10`）：Automation 路由/服务校验与 400 错误信封统一、Mission 子任务取消游标分页、启动停止调和复用持久待停索引与有界并发、Continuous Goal 按项目有界发现、并行 Automation 目标独立失活计时、显式 SQLite checkpoint 返回真实 busy/帧统计、附件 GC 与命名统一识别 `directory.json` / `work-artifact-receipt.json`、OAuth finishing 清理改为身份值比对、Session 流 OpenAPI 补齐 404 所有权错误、删除空函数 `assertSessionLoopRuntimeContract()`、未用私有 helper 与死文件 `packages/opencorvus/src/engine/task-root-ingress-source.ts`。
- **独立验收**：`bun run check:dead-code`（Knip 归零！）、`check:database-migrations`、OpenAPI/SDK 同步 + `api:routes-check` + `docs:check`、真实 SQLite/SSE/recurrence/OAuth/attachment/cancellation 聚焦正向测试。

### Wave 49（Slice AE Part 2：662-SCC 动态循环架构拆解 + 11 个后端巨型单文件零环拆分）

- **文件范围（与 Wave 50 严格零重叠，严禁触碰 7 个并行脏文件与 `project/vcs.ts` / `server/routes/app.ts` / `packages/overlay/**`）**：后端组合根与 `AE-A` 至 `AE-J` 涉及模块、以及 11 个后端父文件与 15 个新建子模块。
- **核心交付**：
  1. 分阶段落地 `AE-A`（6 边：662 → 281）、`AE-B..AE-D`（22 边：281 → 122 → 79 → 36）、`AE-E..AE-J`（30 边：36 → **0 联合循环 SCC**），全程遵循强类型组合、零后备路径、保留内置通用工具直出、零静态环、零服务端环、零 Slice U 环。
  2. 在 `AE-C` / `AE-I` 完成后执行 11 父文件 / 15 模块编译器实证拆分（`session/index.ts`、`engine/task-root-ingress-delivery.ts`、`orchestrator/tools.ts`、`tool/surface-resolver.ts`、`mcp/auth.ts`、`engine/model.ts`、`session/prompt/state.ts`、`server/routes/global.ts`、`engine/store.ts`、`scheduler/event-service.ts`、`storage/attachment-store.ts`），同时合并 `global.ts` 与 `provider.ts` 重复的 provider 刷新响应构造。
- **独立验收**：真实全量 `bun run check:module-topology`（含冷启动隔离导入子进程验证）、`turbo run typecheck`、`api:routes-check`、`docs:check`、全受影响核心子系统正向单测。

### Wave 50（Slice AF Part 1：破坏性 Git P0 前置条件 + 全部 11 项 P1 & 12 项 P2 Overlay 修复 + 负向测试转正向）

- **文件范围（与 Wave 49 严格零重叠）**：`packages/opencorvus/src/project/vcs.ts`、`packages/opencorvus/src/server/routes/app.ts`、`packages/overlay/src/**`（不含 Wave 47 已锁定的独立 PDF/Office 预览拆分，仅消费既有契约）、对应测试；主 Agent 同步 `packages/sdk/**`。
- **核心交付**：
  1. 修复两项 P0：`R9AF-P0-01`（`StashEntry` 携带不可变 Git OID `%H`，apply/pop/drop 前经 `rev-parse` 强校验 OID 匹配，漂移返回结构化冲突错误，Overlay 全链路传递并处理）；`R9AF-P0-02`（文件丢弃与未跟踪删除强制携带审查期条目身份/修订前置条件，漂移返回结构化冲突错误，防止误删新文件或覆盖新改动）。
  2. 修复全部 11 项 P1（`R9AF-P1-01..11`）与 12 项 P2（`R9AF-P2-01..12`）：命名 500 `UnknownError` 不提前退役手动自动化回放身份、`ContinuousGoalControl` 展示与操作绑定同一目标、`WorkspaceSearchPanel` 截断搜索与全文件替换一致及查询编辑保留部分回执、`conversation-agents/controller.ts` 水合不复活已删执行轮次且 512 缓存不淘汰待合增量、`providers/controller.ts` 断开/删除不清空更新后的凭据编辑、`terminal/controller.ts` 缓冲清理旧启动来源、`MissionCreateDialog` 不静默改写草稿目标项目、中性浏览器固定标签不阻塞目标项目停靠栏恢复、本地环境变量编辑补齐同字段并发前置条件、移除空 `settingsStore.workspaceEpoch` 副作用、修复暗色遥测对比度（3.92:1 → ≥4.5:1）与减动效滚动、修复 DiffView 预算与空白误分类及折叠行操作一致。
  3. 测试合规：将 `conversation-agent-live-activity.test.ts` 中 4 处仅缺失负向断言重构为验证同级活动精确保留的正向契约测试。
- **独立验收**：后端 VCS 单测、OpenAPI/SDK 同步 + `api:routes-check` + `docs:check`、Overlay `typecheck`（0 诊断、0 严格未用绑定）、`check:i18n`、`check:css-tokens`、`check:renderer-surface`、`--conditions=browser` 单测。

### Wave 51（Slice AF Part 2：剩余 Overlay 巨型单文件零环拆分 + 双语双主题有头真机视觉验收）

- **文件范围**：`packages/overlay/src/**` 中剩余 >1.1K LOC 的 12 个巨型单文件按编译器实证蓝图拆分为零环领域模块（`project-runtime/controller.ts`、`FloatingStatusHud.tsx`、`ContinuousGoalControl.tsx`、`store/conversation-agents/controller.ts`、`work-ledger/views.tsx`、`utils/tool.ts`、`DiffView.tsx`、`terminal/controller.ts`、`FileChangesView.tsx`、`WorkspaceSearchPanel.tsx`、`scheduled-automations/controller.ts`、`providers/controller.ts`）。
- **独立验收**：
  1. `overlay typecheck`（0 诊断、0 严格未用绑定）、0 静态/动态模块循环、`check:i18n`、`check:css-tokens`、`check:renderer-surface`、Vite 生产构建、`--conditions=browser` 全部相关非界面单测。
  2. **真实可见界面视觉验收**：启动真实本地开发服务（`bun ./src/index.ts serve` + `OPENCORVUS_OVERLAY_DIST`），经 Windows Node.js Playwright 有头可见 Chromium（`headless: false`）在 **`en-US` 浅色**与 **`zh-CN` 深色**两套完整界面下实拍所有改动表面（Git Changes/Stash/Discard、DiffView、FloatingStatusHud、ContinuousGoal、WorkspaceSearch、WorkLedger、Providers、ScheduledAutomations、Terminal、MissionCreateDialog、PDF/Office/Interactive Artifact 预览），逐张用 `read_file` 人工审阅截图，发现任何排版、对比度、截断或语言遗漏立即修完重拍确认。

---

## 三、收官取证与推送门禁

- 对 `b0ef63ba8..HEAD` 全部第九轮提交执行全量 `git ls-tree` 与受保护文件取证核验（`REVERTED_IN_HEAD=0`、`FORBIDDEN_HITS=0`）。
- 实测全量 `bun run check:dead-code`（0 冗余文件）、`bun run check:module-topology`、`git fetch origin` 并合并上游（若远端领先）、通过完整 `.husky/pre-push` 钩子自动推送至 `origin/main`（禁用 `--no-verify`），最后复核 `git status --short`。
