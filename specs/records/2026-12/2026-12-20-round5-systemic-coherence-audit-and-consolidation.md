# OpenCorvus 第五轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 22–27）

- **日期**：2026-12-20
- **基线提交**：`335e6603f`（前四轮 Wave 1–21 共 23 个治理提交已全部通过完整 pre-push 门禁并合入 `origin/main`）
- **状态**：已完成（Wave 22–27 全部 6 个波次已完成实施、主代理独立验收并合入 `main`）

---

## 0. Recall

### 0.1 用户原始要求

> “继续指挥astra调查项目中的破碎感，矛盾感，和任何历史债，并根据你的知识和裁决进行优化”

### 0.2 四路第五轮只读 Astra 深度审计证据（89 项新增实证发现）

本轮聚焦前 21 波尚未深挖的核心巨石模块（`mcp/index.ts` 5,575 行、`task-api/index.ts` 4,232 行、`session/index.ts` 3,530 行、`office-document.ts` 3,337 行、`server/routes/session.ts` 3,036 行、`processor.ts` 2,862 行、Overlay 六大 2.3K–3.3K 行交互组件及五大 22,238 行样式表）、16 个独立领域/提示目录、11 个微型周边目录以及 `transport-protocol`、`channel-config`、`inspect-benchmark`、根目录 `docs/` 与基准脚本，展开四路并行只读深度审计（`codex-cli 0.177.0` / `gpt-6.3-astra` / `xhigh`，严格 `-s read-only --ephemeral`，零写入、零二次委托）：

1. **Slice M — MCP（Model Context Protocol，模型上下文协议）巨石、权限/沙箱/Shell/PTY（Pseudo Terminal，伪终端）/Question 安全执行边界与共享协议包**：确认 **20 项发现（P0 × 2、P1 × 12、P2 × 6）** + 14 个实证内部死导出（含 132 行无入口 `withScopedConnectionPool`）+ 经编译器符号依赖图验证的 **`mcp/index.ts` 22 模块 0 环拆分蓝图**（93 条跨模块边、0 强连通环）。
2. **Slice N — Session 核心、`runtime/` 微内核、`memory/`、`project/instance.ts`、`bus/`、`integrity/` 及 11 个微型目录**：确认 **24 项发现（P0 × 4、P1 × 14、P2 × 6）** + 16 个实证零引用死代码（`D01`–`D16`）+ 11 个微型目录逐一裁决（确认 `runtime/` 微内核已真实接管核心原语、`memory_embedding` 退役干净、`integrity/` 为真实生产子系统、`platform/` 合并至 `cli/execution/diagnostics`）。
3. **Slice O — 16 个领域/提示目录、Server HTTP/SSE（Server-Sent Events，服务器发送事件）路由、Task API 与三套产物栈**：确认 **19 项发现（P0 × 0、P1 × 12、P2 × 7）** + 20 个零引用死符号 + 5 个随死入口清理内部依赖 + 失去生产者的 `PlannerFailureError` + 多处巨型模块未使用导入 + 16 个目录逐一裁决 + `task-api/index.ts`、`server/routes/session.ts`、`office-document.ts` 拆分蓝图。
4. **Slice P — Overlay 六大巨型交互组件、五大样式表（22,238 行）、`inspect-benchmark`、根目录 `docs/` 与基准/构建脚本**：确认 **26 项发现（P0 × 1、P1 × 14、P2 × 11）** + 5 个零消费 CSS（Cascading Style Sheets，层叠样式表）类 + 2 组零消费选择器 + 10 个零引用导出 + 2 处残余 UI（User Interface，用户界面）文案自动化断言（供立即删除）。

**主代理独立源码复核**：已逐行核验 9 处最高危 P0/P1 实证代码——[question/index.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/question/index.ts#L422-L446)（确认 raw `setTimeout` 32 位整数溢出及 `timeResolved: expiry.timeExpires` 写入未来时间）、[mcp/index.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/mcp/index.ts#L275-L315)（确认 scoped 通知发送连接键而非逻辑服务器身份）、[session/shell-exec.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/shell-exec.ts#L352-L408)（确认独占权取 `session.directory` 而命令路径与 cwd 取请求 `Instance.directory`）、[project/bootstrap.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/project/bootstrap.ts#L171-L188)（确认精简配置仍运行 `Bus.resumeDurablePublications()` 结算未加载业务阶段）、[orchestrator/tools.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/orchestrator/tools.ts#L953-L969)（确认 `stageDispatchBinding` 丢弃 `teamCharter`）、[office-document.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/work-artifact/office-document.ts#L586-L601)（确认 `title`/`heading` 静默丢弃 `footnote` 与 `first_line_indent_pt`）、[MissionBoard.tsx](file:///d:/myhexin-local/opencorvus/packages/overlay/src/components/MissionBoard.tsx#L560-L574) & [work-ledger-actions.ts](file:///d:/myhexin-local/opencorvus/packages/overlay/src/app/work-ledger-actions.ts#L447-L465)（确认 Mission 删除确认未冻结连接身份）、[check-packaged-first-run.ts](file:///d:/myhexin-local/opencorvus/script/check-packaged-first-run.ts#L229-L261)（确认仍等待已退役 `"completed"` 状态）及 [overlay-projections.test.ts](file:///d:/myhexin-local/opencorvus/packages/overlay/test/overlay-projections.test.ts#L175-L209)（确认存在残余中英文 UI 文案逐字断言）。

### 0.3 并行工作区保护边界

本轮严禁修改、覆盖、回滚或混入提交当前工作区活跃的 8 个并行代码文件及历史清理：
- 代码并行：`packages/opencorvus/src/bun/index.ts`、`src/engine/{control-lease,describe,task-root-fact-store}.ts`、`src/protocol/delivery*.ts`、`src/session/compaction.ts`、`test/{scheduler-task-root-message-schema,compaction-repeated-retained-budget}.test.ts`、`test/engine/**`；
- 产物与记录并行：`script/video/**`、`specs/artifacts/**`、`specs/records/2026-12/2026-12-{15,19}-*.md`、`packages/opencorvus/script/benchmark/rsi-longitudinal/**`、`.bun-cache/`、`.gitattributes`。

---

## 1. 首席架构裁决（第五轮核心原则）

1. **全部 7 项 P0 立即根治**：消除计时器 32 位溢出提前结算、Scoped MCP App 通知身份断链、Shell 目录与会话所有权分离、子代理工作树非原子回写、精简配置吞噬未登记持久事件、流式取消被挂起订阅者阻塞、以及 Mission 永久删除跨连接错发。
2. **先修单一事实来源，再无环拆解超巨单体**：
   - Wave 22 先修复 MCP 通知/目录/分页/URI/SSE/stdio/退役 `scope: "execution"` 与共享协议，再按经编译器验证的 L0–L8 蓝图无环拆分 `mcp/index.ts`（5,575 行），并切断 `oauth-callback.ts` 与 `config/config.ts` 反向动态导入；
   - Wave 25 先修复路由 OpenAPI/SDK 响应模型与查询契约，再无环拆分 `server/routes/session.ts`（3,036 行）与 `task-api/index.ts`（4,232 行）；
   - Wave 27 先修复 Overlay 跨连接删除/表单/市场/自动化/MCP App 投递与双语无障碍、删除残余 UI 自动化文案断言与死 CSS，再无环拆解 `SkillMarketPanel.tsx`、`RsiGenomePanel.tsx`、`ExpertSquadPanel.tsx` 三大设置巨石。
3. **跨层契约一次性收敛**：
   - `R5M-P1-10` 正式退役恒假 `isExecutionOwnedServer()` 及 `scope: "execution"`（同步后端、SDK、CLI、Overlay 与 `07-panel.md`）；
   - `R5M-P2-06` 将 `@opencorvus-ai/plugin` 清单中的 `overlayExport` 改为可选并保留公开包导出兼容，避免强制插件填写 `"unused"`；
   - `R5P-P1-01/02` 一次性迁移 `packages/inspect-benchmark` 轮询、结果提取与评分契约脱离已退役 `lifecycleStatus`/`completionDecision`，转向当前 `status: running | inactive` 与真实消息/产物事实；
   - `R5P-P2-10` 保留并修正现行 `docs/packaging.md`，将其余 12 份历史审计与方案按原月份归档至 `specs/records/2026-08/` 并同步更新 `packages/web` 与 `specs/` 索引。
4. **保护经四路核实健康的架构边界**：保留 `chat/` vs `conversation/` vs `session/`、`task-artifact/` vs `artifact-catalog/` vs `work-artifact/` vs `attachment-store`、`SystemTerminal` vs `PTY` vs `PersistentShell` vs `ProcessSupervisor`、`integrity/` 完整性审查链、以及 122 个专家团的双源打包分工。
5. **验证与 UI 红线**：非 UI 波次以聚焦正向单测 + `typecheck` + `module-topology` + 真实检查器验收；Wave 27 必须删除残余 UI 自动化文案断言，并以真实隔离开发服务 + Node.js Playwright 有头可见 Chromium（`headless: false`）双语浅/深色截图人工复核。

---

## 2. 六波次收敛实施方案（Waves 22–27）

### Wave 22 — MCP 安全与协议收敛、Question 期限防溢出、Shell/PTY/Process-Supervisor 统一、`channel-config` 教程对齐与 `mcp/index.ts` 无环拆分

- **解决发现**：`R5M-P0-01`、`R5M-P0-02`、`R5M-P1-01`～`12`、`R5M-P2-01`～`06` + 14 个内部死导出（含 132 行 `withScopedConnectionPool`）+ `mcp/index.ts`（5,575 行）无环模块化拆分。
- **精确改动**：
  1. **P0 修复**：提取共享 `armDeadlineTimer`（下沉至 `src/util/deadline-timer.ts` 供 `question/index.ts` 与 `shell/shell.ts` 共用），提交终态前重验绝对期限并校验环境变量为有限正整数；为 MCP 连接显式保存逻辑 `serverID` 与连接 `key`，目录变化通知发射逻辑服务器身份及运行范围，修复 Scoped MCP App 通知断链。
  2. **MCP 目录、分页、URI、SSE 与 stdio 根治（`R5M-P1-01`～`05`, `R5M-P1-10`, `R5M-P2-01`）**：从单份 `ScopedCapabilitySnapshot` 原子派生 `host-session-runtime.ts` 目录绑定与版本；抽取唯一分页遍历器统一页数/条目/重复游标/取消信号供主目录、MCP App 工具与资源查找共用；资源判重与绑定改为 `(serverID, URI)`；为远端 SSE/StreamableHTTP 连接建立阶段（含 `transport.start()`）绑定显式连接建立期限；修复 `stdio` `closePromise` 失败缓存允许可验证重试；彻底退役恒假 `isExecutionOwnedServer()` / `scope: "execution"`（同步路由、错误、SDK、CLI、Overlay 与 `07-panel.md`）；删除旧 `_process` 清理链与 132 行死连接池 `withScopedConnectionPool`。
  3. **Shell / PTY / Question / 共享协议与通道文档（`R5M-P1-06`～`09`, `R5M-P1-11`～`12`, `R5M-P2-02`～`06`）**：`PersistentShellRegistry.stop` 返回/抛出真实清理结果；`shell.ts` 后台启动输出采集改用有界采集并在窗口结束后释放引用；在 `packages/transport-protocol` 统一定义带结构化 `exitCode: number | null` 的 PTY 退出联合与判别 `McpAppHostEvent` 联合（服务端、SDK、Overlay `services/pty.ts`/`services/interactive-artifact.ts` 共用，移除英文正则提取）；`Question.reply` 业务校验改抛带字段详情的 400 校验错误；抽取 Windows 原生监督器回执共享编解码模块消除 `process-supervisor.ts` 与 `util/process-node.ts` 重复；缓存不可变 Shell 命令分析与统一单源沙箱模式枚举；修复 `pty/host.ts` UTF-16 代理对切片；将 `packages/channel-config` 11 个原生通道 `docs_url` 指向 OpenCorvus 教程；将 `@opencorvus-ai/plugin` 清单 `overlayExport` 改为可选；清理 14 个内部零引用导出。
  4. **`mcp/index.ts` 无环拆分**：按 Slice M L0–L8 蓝图将 5,575 行巨石拆为职责清晰、单向分层的 `src/mcp/*` 模块，`mcp/index.ts` 退回薄门面与指标注册，切断 `oauth-callback.ts` 与 `config/config.ts` 的反向动态导入，确保 `module-topology` 0 环。

### Wave 23 — Session 核心、Runtime 微内核、Bus、Project/Instance、Memory 与 Integrity 生命周期根治

- **解决发现**：`R5N-P0-01`～`04`、`R5N-P1-01`～`14`、`R5N-P2-01`～`06` + 16 个零引用导出（`D01`–`D16`）+ `platform/capability.ts` 合并。
- **精确改动**：
  1. **P0 修复**：`session/shell-exec.ts` 执行前统一进入持久化 `session.directory` 并校验执行授权目录；`session/subagent-worktree.ts` `apply` 复用 `tool/file-mutations.ts` 逆序回滚事务并安全处理符号链接/普通文件类型切换；`bus/index.ts` + `project/bootstrap.ts` 在源事务记录持久事件必需投递义务，禁止 `cli-minimal`（`!profile.features.taskControlPlane`）结算未装载业务订阅阶段；将流式准备阶段与异步插件订阅者纳入可取消有界执行所有权，令取消与总超时能穿透挂起订阅者。
  2. **会话执行、Harness 协议与错误/重试语义（`R5N-P1-01`～`08`）**：区分正常结束（保留已接受 Inbox 唤醒交由后继执行者）与主动停止（清除停止前唤醒）；`session/prompt/state.ts` 对所有权释放错误分类并设上限转入可观测清理义务；消息/部件外部删除与修改事务内校验本地及持久 Prompt 所有者与执行代次；`session/index.ts` `importSnapshot` 校验目标身份并保留原始时间顺序键；`runtime/harness-protocol.ts` 与 `session/harness-driver.ts` 支持失败尝试部件撤销事件与有界实时缓冲合并背压；分离物理模型尝试错误与最终助手 `SessionEvents.Error`，无会话记忆整理不再构造会话生命周期事件；`llm/activity.ts` 在 `beforeRetry()` 清理完成后再计算真实重试截止时间。
  3. **基础设施生命周期与记忆一致性（`R5N-P1-09`～`14`, `R5N-P2-01`～`06`, `D01`–`D16`）**：`bus/index.ts` 启动恢复改用游标分页与有界并发窗口；`ExtensionHost` 原子占位在途注册并纳入销毁/聚合回滚错误；`project/instance.ts` 延迟初始化失败复用租约排空 teardown 协议；重放项目热缓存与上下文重入统一校验 `replayRunID`；`subagent-worktree` 纳入会话树持久化可恢复删除清理清单；`memory/rollout-summary.ts` 在消息/部件删除同事务推进内容版本并失效派生摘要、提交时重验来源版本；接通 `integrity/review-stream.ts` `onAbort` 冲洗、消除重复 `ReviewStreamStep` 并传递真实审查编号；收拢 `RuntimeProfile` 非可选持久事实文档与声明；删除 `Memory.promptSection`、死 `runtime-paths.ts` 包装、`03-control.md` 过期 `TurnLifecycleAdapter`、`D01`–`D16` 零引用符号，并将 `platform/capability.ts` 收拢至 `cli/execution/diagnostics`。

### Wave 24 — 领域执行器契约收敛（`teamCharter`、研究/前端设计/事实核查）、Office 文档修复与死领域壳清理

- **解决发现**：`R5O-P1-01`～`08`、`R5O-P1-12`、`R5O-P2-01`～`07` + 20 个零引用符号 + 5 个内部死依赖 + 未使用导入 + 领域壳合并与 `office-document.ts` 运行时基础抽离。
- **精确改动**：
  1. **`teamCharter` 全角色透传与研究/事实核查/前端设计统一（`R5O-P1-01`～`06`）**：将 `teamCharter` 纳入 `stageDispatchBinding` 与全部 11 组专业适配器（`explore`、`deep-research`、`fact-check`、`frontend-research`、`requirements`、`intent-analysis`、`frontend-design`、`goal-workload-analyst`、`architect`、`visual-qa`、`integrity`）；`research/output-tools.ts` 使用部分网页契约防止草稿静默丢失 `webpage_contract`，并在初始执行与恢复共用显式主来源解析；统一结构化事实核查注册契约（清除无写入者的伪空数组）；拆分 `capture_frontend_visual_evidence`（仅采集与登记未复核截图身份）与 `update_frontend_visual_evidence`（绑定截图版本登记复核结论）；`analyzeFrontendDesignSnapshot` 逐条归约结构化视觉证据并移除英文正则覆盖终态逻辑。
  2. **Office 文档修复、产物读取契约与运行时基础抽离（`R5O-P1-07`, `R5O-P1-08`, `R5O-P1-12`）**：统一 `office-document.ts` 段落属性映射保留 `title`/`heading` 的 `footnote` 与 `first_line_indent_pt`，统一 `kpi_strip` 纯行计数函数同步单元格预算与原生编译；将 `office-document.ts` 与 `presentation.ts` 共同消费的运行时/预算/原生执行基础迁出为共享模块，消除文档对演示文稿的反向依赖；`artifact-catalog` 与 `presentation.ts` 复用已验证字节元数据避免重复全量哈希，统一服务端与 Overlay 对非空资源末尾偏移（`offset === totalBytes`）的分块范围契约。
  3. **领域壳收敛与死代码清理（`R5O-P2-01`～`07`）**：迁移消费者并删除 `work/harness.ts`（同步 `17-code-work-agent-platform.md`）、`frontend-design/browser-proxy.ts`、`frontend-design/types.ts`、`frontend-research/agent.ts`（合入研究入口保留角色契约）、合并 `pipeline/` 至 Goal 合同域、收敛 `explore/` 与 `delegated-worker/` 共享空输出运行包装；退役 7 个不可达前端视觉规格工具（保留历史 `visual_specs` 只读兼容）、删除旧同步校验与 9 个死 Markdown 渲染器、收敛 `frontend-design/schema.ts` 重复定义、修正 5 处过期提示词、统一编排器精确工具工厂与 `orchestratorDecisionToolAllowsMultiple`、要求正式 `requirements/output-tools.ts` 传入 `taskID` 并清理 `goal-workload-analyst` 死字段、删除全部 20 个零引用符号及 `orchestrator/tools.ts`/`engine/persist.ts`/`integrity/team-agent.ts` 未使用导入。

### Wave 25 — Server HTTP/SSE 公开契约对齐、SDK 强类型修复与 `server/routes/session.ts` / `task-api/index.ts` 无环拆分

- **解决发现**：`R5O-P1-09`、`R5O-P1-10`、`R5O-P1-11`、Slice O §5.3–5.4 & §6.2–6.4（`PlannerFailureError` 死错误、组合更新原子性、路由/领域职责边界与两大巨石无环拆分）。
- **精确改动**：
  1. **公开接口错误/响应/查询契约统一**：在 `task.create` 补齐 `DirectoryRequiredError`/`InvalidInitGitParameterError`/`WorktreeNotGitError` 共享错误声明；为 `task.{delete,setArchived,updateBudget,updateTitle}`、`computer.health` 与 `attachment.get` 声明明确响应模型消除 SDK `unknown` 退化；`task.list` 复用 `TaskActivityStatus` 枚举并在 `server/query-schema.ts` 统一事件/时间/复合游标校验及 `session.list`/`task.list`/`task.global.list` 400 错误响应；对齐 `experimental.tool.list` 契约；扩展 `script/check/routes.ts` 校验成功响应非空；删除无生产者的 `PlannerFailureError` 与相关不可达捕获；为 `session.update` 标题+归档组合更新提供单事务提交；统一任务项目读取 `TaskGlobalProjectBindingError` 领域服务并将任务列表事件投影迁出 `routes/orchestrator.ts` 供 `work-ledger` 共用。
  2. **无环拆解两大后端巨石**：按 Slice O §6.2–6.3 蓝图将 `server/routes/session.ts`（3,036 行）拆分为 `server/routes/session/*`、将 `task-api/index.ts`（4,232 行）拆分为 `task-api/*`（保持唯一取消操作集合、组合门面 `EngineService`、零反向导入），同步重生成 `packages/sdk/**` 与中英文 `reference/api.mdx`，通过 `api:routes-check`、`docs:check` 与 `module-topology`（0 环）。

### Wave 26 — Inspect 基准、AutomationBench、打包首跑检查、构建脚本与根目录 `docs/` 归档对齐

- **解决发现**：`R5P-P1-01`、`R5P-P1-02`、`R5P-P1-03`、`R5P-P1-04`、`R5P-P2-10`、`R5P-P2-11`。
- **精确改动**：
  1. **Inspect 普通 Task 全契约迁移（`R5P-P1-01`, `R5P-P1-02`）**：迁移 `packages/inspect-benchmark/src/opencorvus_inspect/{adapter,solver,scorer}.py`、`automationbench/task.py`、测试套件、README 与 `specs/current/architecture/inspect-benchmark.md`，彻底脱离已退役 `lifecycleStatus` 与 `completionDecision`，基于当前 `status: running | inactive`、停止边界、消息与产物事实完成轮询、结果提取与评分（`.venv` `pytest` 全绿）。
  2. **打包首跑验收与基准/构建脚本收敛（`R5P-P1-03`, `R5P-P1-04`, `R5P-P2-11`）**：修复 `script/check-packaged-first-run.ts` 脱离 `"completed"` 改读当前静止与结算证据；修复 `run-automationbench.ts` 活动签名遍历真实 `board.tasks[].board` 子任务状态与产物修订；清理 `completionDecision.workflowBinding`、`manage_task.action=fail_task`、无消费 `board?sync=0` 与 Harbor 旧三态清理；修复 `packages/script/src/index.ts` 显式布尔解析 `RELEASE` 并使开发分支版本号与 `version.ts` 解析器一致。
  3. **根目录 `docs/` 清理归档（`R5P-P2-10`）**：保留并修正现行 `docs/packaging.md`（删除不存在的 `build.local.ts`）；将 12 份历史审计与阶段方案按原日期归档至 `specs/records/2026-08/`，同步更新 `packages/web`、`specs/README.md` 与 `specs/records/2026-08/README.md` 引用并运行 `check:architecture-index`。

### Wave 27 — Overlay 跨连接删除安全、异步表单/市场/MCP App 投递可靠性、双语/无障碍/样式收敛、残余 UI 断言删除与三大巨型设置面板无环拆分

- **解决发现**：`R5P-P0-01`、`R5P-P1-05`～`14`、`R5P-P2-01`～`09` + 5 个死 CSS 类 + 2 组死选择器 + 10 个死导出 + 2 处残余 UI 文案断言删除 + `SkillMarketPanel`/`RsiGenomePanel`/`ExpertSquadPanel` 无环模块化拆分。
- **精确改动**：
  1. **P0 Mission 永久删除跨连接冻结**：在打开确认对话框前冻结 `(authority, missionID, directory)`，连接退役时中止待决确认，派发 `deleteMission` 前重验连接身份。
  2. **设置/市场/自动化/MCP App 异步可靠性（`R5P-P1-05`～`14`, `R5P-P2-01`～`04`）**：修复技能批量挂载零生效假成功与并发矩阵覆盖；将 `skillForm` 与原生目录选择绑定 `skillOwner`；完整展示外部 MCP `imported`/`skipped`/扫描与刷新失败；分离 `ProvidersPanel` 已派发保存事务与表单关闭；为 `ChannelsPanel` 与 `RsiGenomePanel` 引入编辑修订冻结与即时 `saving` 状态防止丢失新输入；修复 `ExpertSquadPanel` 读取失败伪造零计数详情与跨作用域提示；`ScheduledAutomationsPanel` 准确分类 `AutomationRunningConflictError` 与已接受待确认冲突；`McpAppArtifact` 独立可见展示生命周期投递失败并为刷新加请求序列守卫；修复 `MemoryContextPanel` A→B→A 项目整理竞态、`FileEditorPane` 主读取真实 `AbortSignal`、`FileExplorerPanel` / `BrowserPreviewPanel` 轮询积压、以及统一复用 `createClipboardCopy`。
  3. **双语、无障碍、死 CSS/导出与残余 UI 断言清理（`R5P-P2-05`～`09`）**：删除 `packages/overlay/test/overlay-projections.test.ts` 第 186–188 与 191–209 行 UI 文案逐字断言（保留纯状态与时间戳契约）；修复 `GeneralPanel` 通知权限文案与语言缓存、`McpAppArtifact` 兜底错误双语与 `alertdialog` 焦点管理、`SkillMarketPanel` `marketNumber` 与 `PermissionsPanel` 本地化日期；清理 5 个死 CSS 类、2 组死选择器/动画、7 处同优先级重复样式覆盖、10 个零引用导出，并补全剩余旋转加载动画的 `prefers-reduced-motion` 条件。
  4. **三大设置巨石无环拆分与真实视觉验收**：按 Slice P 单向依赖蓝图将 `SkillMarketPanel.tsx`（2,572 行）、`RsiGenomePanel.tsx`（2,791 行）、`ExpertSquadPanel.tsx`（2,357 行）拆分为 `settings/{skill-market,rsi-genome,expert-squad}/*`（0 环）；经 `check:css-tokens`、`check:i18n`、`typecheck`、`build` 及隔离实页 Node.js Playwright 有头可见 Chromium（`headless: false`）双语浅/深色截图人工复核。

---

## 3. 实施与验收记录

### Wave 22 验收记录（2026-12-20，提交 `a753b274c`）

- **交付范围（98 文件：新增 33 个含 `src/mcp/` 24 个 L0–L8 分层模块 + `api.ts`/`assembly.ts`/`oauth-callback-contract.ts`、`src/config/mcp-reconciliation.ts`、`src/sandbox/mode.ts`、`src/util/deadline-timer.ts`、`packages/util/src/windows-supervisor-receipts.ts`、`test/wave22-mcp-shell-question-protocol.test.ts`、`packages/channel-config/test/native-docs.test.ts`；修改 64 个含 `mcp/index.ts` 5,575 行→6 行、Question/PTY/Shell/Permission/Sandbox/Plugin/Server/Transport/Channel-Config/Overlay/SDK/API 文档与 `07-panel.md`；新增本方案）**：
  - **P0 修复（`R5M-P0-01`, `R5M-P0-02`）**：抽取共享防 32 位溢出的 `util/deadline-timer.ts` 供 Question 与 Shell 共用，到期回调重验绝对期限并校验环境变量有限正整数；MCP 连接显式区分逻辑 `serverID` 与连接 `key`，目录变化通知发出逻辑服务器身份彻底修复 Scoped MCP App 通知匹配。
  - **MCP 运行时收敛与无环拆解（`R5M-P1-01`～`05`, `R5M-P1-10`, `R5M-P2-01`）**：`host-session-runtime.ts` 从单份 `ScopedCapabilitySnapshot` 原子派生版本与绑定；统一主目录与 MCP App 128 页 / 2,048 条分页原语（带取消信号）；资源目录按 `(serverID, URI)` 规范身份判重；为远端 SSE/StreamableHTTP 连接建立（含 `transport.start()`）绑定显式建立期限；修复 `stdio` 失败后释放 `closePromise` 缓存允许重试；正式退役 `scope: "execution"` 与恒假 `isExecutionOwnedServer()`（同步服务端、SDK、CLI、Overlay `settings-status-labels.ts`、中英文 i18n 键与 `07-panel.md`）；删除旧 `_process` 清理链与 132 行死连接池 `withScopedConnectionPool`；将 `mcp/index.ts`（5,575 行 → 6 行）无环拆分为 24 个分层模块并切断 `oauth-callback.ts` 与 `config/config.ts` 反向动态导入。
  - **Shell / PTY / Question / 共享协议 / 通道教程 / 插件清单与 14 处死导出清理（`R5M-P1-06`～`09`, `R5M-P1-11`～`12`, `R5M-P2-02`～`06`）**：`PersistentShell.stop()` 聚合暴露真实清理错误；`shell.ts` 后台启动采集改为有界并在窗口结束后释放引用；`transport-protocol` 定义结构化 `exitCode: number | null` PTY 退出联合与判别 `McpAppHostEvent` 联合（服务端、SDK、Overlay 共用，移除英文正则提取）；`Question.reply` 业务校验返回具名 400 错误；抽取 `packages/util/src/windows-supervisor-receipts.ts` 统一 Windows 原生监督器编解码；复用单次不可变 Shell 语法分析与单源 `sandbox/mode.ts`；修复 `pty/host.ts` UTF-16 代理对安全切片；11 个原生通道 `docs_url` 指向 OpenCorvus 教程；`overlayExport` 改为可选；删除全部 14 处实证内部零引用导出。
- **主代理独立复核与验证证据**：
  - 7 项仓库契约检查全部通过：`api:routes-check`（41 文件、14 流）、`docs:check`（465 ops、28 groups）、`check:sdk-imports`、`check:control-lease-owners`（18 所有者、23 获取点）、`check:package-topology`（10 包）、`check:architecture-index`（21 篇）、`overlay check:i18n`（5,264 键对称）。
  - `module-topology` 验证：**1,417 模块、7,886 运行时边、0 环、11 clean imports 全通**。
  - 7 包 `typecheck`（`transport-protocol`、`channel-config`、`util`、`plugin`、`opencorvus`、`sdk/js`、`overlay`）：全部退出码 0，零诊断。
  - 共享包与核心测试：`transport-protocol` 99/99、`channel-config` 1/1、9 组核心 MCP/Question/Shell 套件 **91/91 通过**（343 断言，含 `wave22-mcp-shell-question-protocol.test.ts` 12/12）；沙箱外实跑 22 组 Shell/PTY/ProcessSupervisor/WSL 套件 **221/223 通过**（仅 2 项无关历史用例失败：`webfetch` 描述长度与 `run_script` 报错措辞）。

### Wave 23 验收记录（2026-12-20，提交 `1999dc72a`）

- **交付范围（58 文件：新增 `src/session/subagent-apply.ts`、`src/session/subagent-worktree-cleanup.ts`、`test/wave23-session-runtime-bus-memory.test.ts`；删除 `src/platform/capability.ts`；修改 53 个含 `bus`/`session`/`runtime`/`llm`/`memory`/`project`/`integrity`/`plugin`/`cli`/`server/routes/session.ts`/`task-api`/`03-control.md`/`05-config.md`/`packages/sdk/**` + 本方案）**：
  - **四项 P0 根治（`R5N-P0-01`～`04`）**：`session/shell-exec.ts` 执行前统一进入持久化 `session.directory` 并校验执行授权目录；`session/subagent-apply.ts` 复用文件变更事务实现多文件回写逆序回滚与符号链接/普通文件安全替换；`bus/index.ts` 与 `project/bootstrap.ts` 使精简配置（`!profile.features.taskControlPlane`）不提前结算未装载业务订阅阶段；将流式准备阶段与异步插件订阅者纳入可取消、独立 5 秒结算期限的所有权，令取消与总超时穿透挂起订阅者并阻止迟到写入。
  - **会话执行、Harness 协议与错误/重试语义（`R5N-P1-01`～`08`）**：拆分正常结束（保留已接受 Inbox 唤醒交接后继执行者）与主动停止语义；`session/prompt/state.ts` 区分瞬态存储忙与确定性释放异常结束 250ms 无限重试；外部消息/部件删改校验本地与持久 Prompt 所有者及执行代次；`importSnapshot` 校验目标并保留原始 `orderKey`；`harness-protocol.ts` 与 `harness-driver.ts` 新增 `part_removed`/`attempt_cleanup`/`resync_required` 实时事件及 256 帧 / 1 MiB 合并背压；分离物理模型尝试错误与最终助手 `SessionEvents.Error` 并修复无会话记忆整理生命周期误报；`llm/activity.ts` 于清理完成后计算真实重试截止时间。
  - **基础设施生命周期、记忆一致性与清理（`R5N-P1-09`～`14`, `R5N-P2-01`～`06`, `D01`–`D16`）**：`bus/index.ts` 启动恢复改用游标分页与有界窗口；`ExtensionHost` 原子占位在途注册并纳入销毁/逆序聚合回滚；`Instance` 延迟初始化失败先排空其他服务租约再销毁状态；重放项目热缓存与重入统一复验 `replayRunID`；`subagent-worktree-cleanup.ts` 将子代理工作树纳入会话树可恢复删除清理；消息/部件删除同事务推进对话版本并失效 `memory/rollout-summary.ts` 派生摘要、提交时重验版本；接通 `integrity/review-stream.ts` `onAbort` 冲洗与真实审查编号；合并 `platform/capability.ts` 至 `cli/execution/diagnostics.ts`；修正 `03-control.md` 与 `05-config.md` 并清理实证零引用死代码。
- **主代理独立复核与验证证据**：
  - 6 项仓库契约检查全部通过：`api:routes-check`、`docs:check`、`check:sdk-imports`、`check:control-lease-owners`、`check:architecture-index`、`check:package-topology`。
  - `module-topology` 验证：**1,418 模块、7,899 运行时边、0 环、11 clean imports 全通**。
  - 三包 `typecheck`（`opencorvus`、`sdk/js`、`overlay`）：全部退出码 0，零诊断。
  - 5 组核心套件（`wave23-session-runtime-bus-memory` 22/22、`bus-durable-outbox`、`runtime/extension-host`、`session/completed-failure-write`、`llm/activity`）：**77 pass, 0 fail**（290 断言；Astra 另覆盖总计 **101/101 通过**）。

### Wave 24 验收记录（2026-12-20，提交 `a5b51b1b6`）

- **交付范围（101 文件：新增 `src/agent/message-worker.ts`、`src/architect/goal-contract.ts`、`src/fact-check/registration.ts`、`src/work-artifact/office-runtime-base.ts`、`test/wave24-domain-agents-and-office.test.ts`；删除 `src/work/harness.ts`、`src/frontend-design/{browser-proxy,types}.ts`、`src/frontend-research/agent.ts`、`src/pipeline/{goal-contract.schema,types}.ts`；修改 89 个领域/Office/产物/Overlay/架构文档与测试文件 + 本方案）**：
  - **`teamCharter` 全角色透传与研究/事实核查/前端设计根治（`R5O-P1-01`～`06`）**：`orchestrator/tools.ts:stageDispatchBinding` 与全部 11 组漏传专业适配器统一透传 `teamCharter`（覆盖 122 专家团、585 角色、13 适配器）；新增 `ResearchWebpagePartialContractSchema` 完整保留前端研究部分网页事实，初始执行与恢复共用显式 `primary_source_url` 解析；抽取 `fact-check/registration.ts` 统一结构化事实核查注册并清除伪空数组；解耦 `capture_frontend_visual_evidence` 与 `update_frontend_visual_evidence` 并将 `analyzeFrontendDesignSnapshot` 改为逐条结构化证据归约（移除英文关键词正则覆盖终态）。
  - **Office 文档修复、共享基础抽离与产物读取收敛（`R5O-P1-07`, `R5O-P1-08`, `R5O-P1-12`）**：统一 `office-document.ts` 标题/标题层级/正文共享段落映射保留 `footnote` 与 `first_line_indent_pt`；抽取 `kpi_strip` 纯行计数函数令 3 行备注预算与原生编译一致；抽离 `work-artifact/office-runtime-base.ts` 消除 `office-document.ts` 对 `presentation.ts` 的反向依赖；复用已验证摘要避免重复全量哈希，统一服务端与 Overlay 对非空资源末尾偏移（`offset === totalBytes`）的分块范围契约。
  - **死领域壳与 20 处零引用符号清理（`R5O-P2-01`～`07`）**：删除 `work/harness.ts`（同步 `17-code-work-agent-platform.md`）与 5 个转发/旧壳文件，合并 `frontend-research` 至 `research/`、`pipeline/` 至 `architect/goal-contract.ts`、共享 `agent/message-worker.ts`；退役 7 个不可达视觉规格工具与旧同步校验/9 个死渲染器，修正 5 处过期提示词，统一编排器精确工具工厂与 `orchestratorDecisionToolAllowsMultiple`，要求 `requirements/output-tools.ts` 具备真实 `taskID`，清理 20 处零引用符号及未使用导入。
- **主代理独立复核与验证证据**：
  - 6 项仓库契约检查与双包 `typecheck`（`opencorvus`、`overlay`）：全部通过，零诊断。
  - `module-topology` 验证：**1,416 模块、7,880 运行时边、0 环、11 clean imports 全通**。
  - Overlay 产物测试（`conversation-artifact-{scope,compound-authority}`）：**17 pass, 0 fail**（42 断言）。
  - 核心 6 组套件（`wave24-domain-agents-and-office` 9/9、`office-document-plan`、`qualification` 22/22、`research-runtime-path-contract`、`orchestrator-tool-surface-contract`、`conversation-artifact-read`）：**79 pass, 0 fail**（978 断言；Astra 另覆盖全套 233+ 通过及 Office profile 检查全绿）。

### Wave 25 验收记录（2026-12-20，提交 `b0cb704d5`）

- **交付范围（51 文件：新增 `server/routes/session/*` 9 模块、`task-api/*` 13 模块及 `test/wave25-server-contracts-and-task-api.test.ts`；修改 27 个含 `server/routes/session.ts` 3,043 行→24 行、`task-api/index.ts` 4,237 行→126 行、`script/check/routes.ts`、`packages/sdk/**` 与中英文 `reference/api.mdx` + 本方案）**：
  - **公开接口错误、响应模型与查询参数契约统一（`R5O-P1-09`～`11`, Slice O §5.3 & §6.4）**：为 `task.create` 补齐 `DirectoryRequiredError`/`InvalidInitGitParameterError`/`WorktreeNotGitError` 共享错误声明；补全 `task.{delete,setArchived,updateBudget,updateTitle}`、`computer.health`、`attachment.get` 与 `interactiveArtifact.requestMcpApp` 的明确响应结构彻底消除 SDK `unknown` 退化，并扩展 `script/check/routes.ts` 禁止无结构 `200` 成功响应；`task.list` 复用 `TaskActivityStatus` 并在 `server/query-schema.ts` 统一事件/时间/复合游标校验与 400 错误响应；删除无生产者 `PlannerFailureError` 及零引用符号/导入；`session.update` 标题+归档改用单事务原子提交；统一历史全局任务 409 错误服务并将列表事件投影迁出 `routes/orchestrator.ts`；对齐 `experimental.tool.list` 契约并重生成 SDK 与双语 API 文档。
  - **两大后端巨石无环拆分**：将 `server/routes/session.ts`（3,043 → 24 行，保留全部 44 个操作）拆为 9 个子模块、将 `task-api/index.ts`（4,237 → 126 行，保留全部 48 个 `EngineService` 方法与唯一取消集合）拆为 13 个子模块，零反向导入。
- **主代理独立复核与验证证据**：
  - 5 项仓库契约检查全部通过：`api:routes-check`（50 文件、14 流）、`docs:check`（465 ops、28 groups）、`check:sdk-imports`、`check:control-lease-owners`、`check:package-topology`。
  - `module-topology` 验证：**1,438 模块、8,107 运行时边、0 环、11 clean imports 全通**。
  - 4 包 `typecheck`（`opencorvus`、`sdk/js`、`overlay`、`channel-runtime`）：全部退出码 0，零诊断。
  - 4 组核心套件（`wave25-server-contracts-and-task-api` 10/10、`server/registry-and-gateway-routes`、`mailbox-protocol-envelope-projection`、`server/conversation-artifact-read`）：**27 pass, 0 fail**（312 断言；Astra 另覆盖全套 **88/88 通过**、518 断言）。

### Wave 26 验收记录（2026-12-20，提交 `6806c7513`）

- **交付范围（66 文件次变更：新增 4 个测试/辅助模块 + 12 份按原日期归档至 `specs/records/2026-08/` 的历史文档；删除原根目录 `docs/` 下 12 份已归档历史文档仅保留修正后的 `docs/packaging.md`；修改 38 个含 `packages/inspect-benchmark/**`、`script/check-packaged-first-run.ts`、`packages/opencorvus/script/benchmark/{external-agent,harbor}/**`、`packages/script/**`、`packages/opencorvus/script/build.ts`、`packages/web` 5 处归档路径引用、`specs/current/architecture/inspect-benchmark.md` 与各级索引 + 本方案）**：
  - **Inspect 普通 Task 全契约迁移（`R5P-P1-01`, `R5P-P1-02`）**：彻底移除 `lifecycleStatus` 与 `completionDecision` 依赖，基于当前 `status: running | inactive`、执行轮次、停止边界、权威助手消息与真实产物证据完成轮询、提取与评分（取消与基础设施失败不计分），同步修订 `specs/current/architecture/inspect-benchmark.md` 与全部测试夹具。
  - **打包首跑、AutomationBench/Harbor 与构建脚本收敛（`R5P-P1-03`, `R5P-P1-04`, `R5P-P2-11`）**：修复 `script/check-packaged-first-run.ts` 脱离已退役 `"completed"` 改读当前静止与结算证据；修复 `run-automationbench.ts` Mission 活动签名按稳定任务标识聚合子任务状态/轮次/进度/产物修订；清理退役 `completionDecision.workflowBinding`、`manage_task.action=fail_task`、无消费 `board?sync=0` 与 Harbor 旧三态清理；修复 `packages/script/src/index.ts` 与 `build.ts` 对 `RELEASE` 的显式布尔解析及含 `/` 开发分支版本号与 `version.ts` 解析器一致性。
  - **根目录 `docs/` 清理归档（`R5P-P2-10`）**：修正现行 `docs/packaging.md` 移除不存在的 `build.local.ts`；将 12 份历史审计与方案按原 2026-08 日期归档至 `specs/records/2026-08/`，同步更新全部 5 处 `packages/web` 注释引用（零残留）与各级 `specs/` 索引。
- **主代理独立复核与验证证据**：
  - `packages/inspect-benchmark` `.venv` `pytest`：**115 passed, 1 deselected**（跳过 1 项真实 Git 写操作测试；Astra 另验证 `mypy` 25 文件零问题、`ruff check` 全通）。
  - Harbor 清理 `pytest`：**3 passed, 0 failed**。
  - `bun run check:architecture-index`（21 篇全绿）与 `bun run --cwd packages/script typecheck`（0 诊断）；Astra 另验证 `packages/web check`（106 文件 0 errors / 0 warnings）。
  - `packages/script` 与 `external-agent/mission-activity.test.ts`：**20 pass, 0 fail**（43 断言；Astra 另覆盖全 5 组 78/78 通过）；全 `packages/web/src` 旧 `docs/website-restyle-plan.md` 引用清零（`0`）。

### Wave 27 验收记录（2026-12-20）

- **交付范围（98 文件：新增 37 个含 `skill-market/` 10 模块、`rsi-genome/` 12 模块、`expert-squad/` 9 模块、`interactive-artifact/lifecycle-refresh.ts`、`services/{mission-deletion,skill-matrix-order}.ts`、`utils/{file-change,operation-revision}.ts` 与 `test/wave27-overlay-authority-and-state.test.ts`；修改 60 个 Overlay 源码/样式/双语/单测文件含 `SkillMarketPanel.tsx` 2,572→41 行、`RsiGenomePanel.tsx` 2,791→7 行、`ExpertSquadPanel.tsx` 2,357→9 行；修改本方案）**：
  - **P0 Mission 永久删除跨连接冻结（`R5P-P0-01`）**：新增 `services/mission-deletion.ts`，在弹出删除确认前冻结 `(authority, missionID, directory)`，连接退役时中止待决确认并在调用 `deleteMission` 前重验连接身份。
  - **设置、市场、自动化、MCP App 与工作区异步可靠性（`R5P-P1-05`～`14`, `R5P-P2-01`～`04`）**：技能批量挂载按真实生效授权校验、引入 `skill-matrix-order.ts` 串行写与显式读取错误；`skillForm` 与原生目录选择绑定 `skillOwner`；外部 MCP 导入完整呈现 `imported`/`skipped`/扫描与刷新错误；分离 `ProvidersPanel` 在途保存事务与表单关闭；为 `ChannelsPanel` 与 `RsiGenomePanel` 引入 `utils/operation-revision.ts` 编辑修订冻结与即时 `saving` 状态；修复 `ExpertSquadPanel` 读取失败伪造零计数详情与刷新后作用域复核；`ScheduledAutomationsPanel` 准确分类 `AutomationRunningConflictError`；`McpAppArtifact` 独立可见展示生命周期投递失败并引入 `lifecycle-refresh.ts` 请求序列守卫；修复 `MemoryContextPanel` A→B→A 整理竞态、`FileEditorPane` `AbortSignal`、`FileExplorerPanel`/`BrowserPreviewPanel` 轮询积压并统一复用 `createClipboardCopy`。
  - **双语、无障碍、死 CSS/导出清理、残余 UI 文案断言删除与视觉复核补修（`R5P-P2-05`～`09`）**：删除 `packages/overlay/test/overlay-projections.test.ts` 中 2 组残余中英文 UI 文案逐字断言（保留纯状态与时间戳契约）；修复 `GeneralPanel` 通知权限文案与语言、`McpAppArtifact` 双语兜底错误与 `alertdialog` 焦点管理、`PermissionsPanel` 本地化悬浮日期与 `prefers-reduced-motion` 覆盖；删除 5 个死 CSS 类、2 组死选择器、7 处同优先级重复覆盖与 10 个零引用导出；人工复核通道截图时发现 `ChannelsPanel.tsx` 硬编码 `"OpenClaw Docs"`（与 Wave 22 已迁至 `opencorvus.ai` 的 11 个原生通道地址矛盾），当场改为按 `docs_url` 域名动态解析为 `OpenCorvus Docs`/`OpenClaw Docs` 并重新构建复拍验证。
  - **三大巨型设置面板无环拆分**：将 `SkillMarketPanel.tsx`（2,572 → 41 行，10 模块）、`RsiGenomePanel.tsx`（2,791 → 7 行，12 模块）、`ExpertSquadPanel.tsx`（2,357 → 9 行，9 模块）拆分为单向分层模块并消除既有纯类型循环（全 `packages/overlay/src` 674 模块、4,246 条静态边、0 环、0 未解析导入）。
- **主代理独立复核与真实视觉验收证据**：
  - 静态与构建门禁全通：`check:css-tokens`（14,041 引用、268 无环 token、60 样式表、645 TS/TSX 文件）、`check:i18n`（2 语言、5,293 键对称）、`tsc --noEmit`（0 诊断）、`vite build`、`check:renderer-surface`（1 assignment、1 declared global）。
  - 非 UI 聚焦状态契约单测：`wave27-overlay-authority-and-state.test.ts`（11/11）+ `overlay-projections.test.ts`（8/8）= **19 pass, 0 fail**（52 断言；Astra 另覆盖全套 54/54 通过）。
  - **真实隔离开发服务 + Node.js Playwright 有头可见 Chromium（`headless: false`，1480×920@2x）双语视觉验收**：实测覆盖 `en-US` 浅色（`Evolution`、`General`、`Skill Library`、`MCP Connections`、`Installed Expert Squads`、`Channel` 列表与 `Slack Channel` 编辑弹窗）及 `zh-CN` 深色（`技能库`、`已安装专家团`、`定时任务`、`记忆与上下文`、`通道`、`自进化`）共 **13 张实页截图** 全部经主代理 `read_file` 逐张人工视觉核查，确认排版清晰、双语一致、`Powered by OpenCorvus Docs` / `由 OpenCorvus Docs 提供支持` 渲染准确，且全流程 **0 console errors、0 page errors、0 HTTP ≥ 400 响应**。
