# OpenCorvus 第三轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 11–15）

- **日期**：2026-12-20
- **基线提交**：`66f75b3e5`（第一轮 Wave 1–5 与第二轮 Wave 6–10 均已合入 `origin/main`：`a6d42d710` / `cc047c114` / `e63e7916b` / `adef5d3ac` / `4099956a5` / `25c3234b9` / `0103deb01` / `826a81530` / `e879ce0ef` / `d781826f4` / `66f75b3e5`）
- **状态**：已完成（Wave 11–15 全部完成实施、独立复核验收与精准提交）

---

## 0. Recall

### 0.1 用户原始要求

> “继续指挥astra调查项目中的破碎感，矛盾感，和任何历史债，并根据你的知识和裁决进行优化”

### 0.2 四路三轮只读 Astra 深度审计证据（113 项新增实证发现）

本轮严格在第一轮 Wave 1–5 与第二轮 Wave 6–10 已修复范围之外，结合新合入的 SOTA 交互式 CLI（Command-Line Interface，命令行界面）与 RSI（Recursive Self-Improvement，递归自进化）及已解冻的 `i18n/*.json`，展开四路并行只读审计（`codex-cli 0.177.0` / `gpt-6.3-astra` / `xhigh`，严格 `-s read-only --ephemeral`，零写入、零二次委托）：

1. **Slice E — 领域专家阶段、Engine/Task API/产物存储、存储 DDL/附件与 RSI 跨子系统集成**：确认 **20 项发现（P0 × 1、P1 × 11、P2 × 8）** + **9 处确定死符号**。
2. **Slice F — Session/Processor/Loop/Compaction、权限与执行胶囊、100+ 工具/文件/补丁/LSP/ACP/插件**：确认 **25 项发现（P0 × 0、P1 × 9、P2 × 16）** + **20 处确定死符号**。
3. **Slice G — Overlay 设置大单体、核心交互表面（`WorkLedger`/`ChatComposer`/`TerminalPanel`/`FileExplorerPanel`/`FloatingStatusHud`）、Corvus Satin 设计令牌与全量国际化**：确认 **30 项发现（P0 × 0、P1 × 15、P2 × 15）** + **3 死函数 / 86 死样式类 / 21 未用设计变量 / 174 死国际化键（348 条中英词条）**。
4. **Slice H — 新合入 SOTA 交互式 CLI、HTTP 服务端与渠道公开契约、Tauri/Rust 跨语言契约与 `main.rs` 19 模块拆分蓝图、CI/发布流水线**：确认 **38 项发现（P0 × 0、P1 × 12、P2 × 26）** + **7 组确定死脚本/死导出 + 72 处计划渠道零消费元数据**。

**主代理独立代码复核**：已逐行核验全部关键 P0/P1 源码——`task-artifact/recovery.ts:88-123`（确认启动回收未校验当前数据库身份且未在删除前复核引用与发布锁）、`rsi/occurrence.ts:53-77`（确认失败工具非字符串 `workdir` 直接抛 `ERR_INVALID_ARG_TYPE` 阻断终态事务，且盲视权限回执输出）、`tool/apply_patch.ts:63-75,199-236` 与 `patch/index.ts:54-112`（确认 Windows 大小写路径别名覆盖、回滚漏当前失败写入、解析器静默跳过非法片段）、`cli/interactive/app.ts:68-69`（确认继承 `project.model` 被转成显式模型覆盖）、`server/routes/channel.ts:183,215`（确认 `running` `.transform(...)` 导致 SDK 生成 6 态字符串枚举而非 `boolean`）。

### 0.3 并行工作区保护边界

本轮严禁修改、覆盖、回滚或混入提交当前工作区仍活跃的 6 个并行文件及历史媒体清理：
- 代码并行：`packages/opencorvus/src/bun/index.ts`、`src/engine/control-lease.ts`、`src/engine/task-root-fact-store.ts`、`src/protocol/delivery-projection.ts`、`src/protocol/delivery.ts`、`test/scheduler-task-root-message-schema.test.ts`；
- 产物与记录并行：`script/video/**`、`specs/artifacts/**`、`specs/records/2026-12/2026-12-15-*.md`、`2026-12-19-rsi-remediation.md`、`packages/opencorvus/script/benchmark/rsi-longitudinal/**`。

---

## 1. 首席架构裁决（第三轮核心原则）

1. **优先守住数据完整性与事务提交边界**：首波根治会删除他人/在途产物的 `R3E-P0-01`，以及文件编辑双锁/补丁截断回滚/压缩检查点分裂/工具批次丢 `step-finish`/提交后通知污染终态等底层契约缺陷。
2. **修齐新能力与主架构的接缝**：RSI 已进入业务终态事务，SOTA 交互式 CLI 已成为默认终端，必须立即消除两者与主系统的参数、权限、模型选择、退出终态和项目删除生命周期错配。
3. **跨端契约与物理拆分严守先契约后结构**：在 Wave 15 中先统一 Tauri 生命周期结果、编译能力投影、跨语言参数/返回值映射、v3 设置迁移与原生菜单多语言，再按验证通过的无环 L0–L6 拓扑将 8,734 行 `main.rs` 拆分为 19 个清晰职责模块。
4. **明确保留经四路审计核实健康的边界**：`intent/` vs `intent-analysis/`、`chat/` vs `conversation/` vs `session/` vs `runtime/`、`TaskArtifact` vs `ArtifactCatalog` vs `EngineArtifact`、`WorkLedger` 结算时间、`ScheduledAutomationsPanel`/`ArchivePanel`/`ChannelsPanel`/`NetworkPanel`/`ProvidersPanel` 既有草稿保护、以及 `share/` 数据库表定义等均保留原分层，不做机械合并。
5. **验证红线**：非 UI 波次（Wave 11/12/13/15）以聚焦正向单测 + `typecheck` + `cargo test`（默认与 `--no-default-features` 双配置）+ 契约检查器验收；Wave 14（Overlay UI）必须通过 Node.js Playwright 有头可见 Chromium（`headless: false`）在隔离服务 `/ui/` 完成中英双语浅/深色人工目检；严禁 UI 自动化测试。

---

## 2. 五波次收敛实施方案（Waves 11–15）

### Wave 11 — 产物恢复 P0、文件/补丁统一提交边界、Session 压缩与步骤终态、LSP/Exa/工具收敛

- **解决发现**：`R3E-P0-01`、`R3F-P1-01`～`09`、`R3F-P2-01`～`16`（含 Slice F 20 处确定死符号）。
- **精确改动**：
  1. **产物恢复所有权与并发发布保护（`R3E-P0-01`）**：在 `task-artifact/store.ts` 与 `task-artifact/recovery.ts` 为任务产物根与 `engine_resource` 快照写入持久数据库身份所有权标记（读取 `Database` 唯一库身份），回收阶段只删除可证实归属**当前数据库身份**的目标，并在删除前于跨操作发布/回收互斥锁下重新核验数据库任务与当前/历史产物引用，对历史无标记或异库目录保持安全不删。
  2. **统一文件修改互斥、补丁严格解析与原子回滚（`R3F-P1-01`～`04` + `R3F-P1-07` 文件工具 + `R3F-P2-01`～`05`）**：
     - 统一 `file/index.ts`（`File.writeText`）与 `file/time.ts`（`FileTime.withLock`/`withLocks`）复用同一套规范物理路径互斥锁；`tool/write.ts` 新建分支使用 `flag: "wx"` 独占创建；
     - `tool/apply_patch.ts` 用规范物理路径键做源/目标重复检测（根治 Windows `a` vs `A` 覆盖）；
     - `patch/index.ts` 改为严格消费完整输入（拒绝非法行、缺 `@@`、非移动空 `chunks` 并附行号错误），修复有 `change_context` 锚点的纯插入落点（不再错插文件末尾），并保持未修改区域原始行尾与末尾空行；
     - 写入采用同目录暂存原子替换并在失败时聚合回滚错误；`tool/{write,edit,apply_patch}.ts` 先登记 `FileCheckpoints.recordCommitted` 再发 `Bus.publish`，隔离提交后通知异常避免把已落盘修改报告为失败或丢失撤回点；
     - `format/process.ts` 传入配置声明的总时限 `timeoutMs` 并明确格式化失败语义；`tool/grep.ts` 在 `mtime` 读取失败时保留已匹配路径并标记元数据不完整。
  3. **会话压缩原子检查点、工具批次失败保 `step-finish` 与提交后通知隔离（`R3F-P1-05`～`07` + `R3F-P2-06`～`08`）**：
     - 将压缩摘要完成与 `publishCompactionCheckpoint` 压缩标记收敛至同一提交事务，统一 `runtime/turn-budget.ts` 与 `session/context-diagnostics.ts` 等全部读取方消费已提交检查点；
     - `session/processor.ts` 在工具批次抛出超时/取消/致命错误前持久化已观测到的 `deferredStepFinish`，保证 `step-start`/`step-finish`、费用、用量与文件比较范围一致；
     - 隔离 `session/{todo-store,compaction,command-exec,summary}.ts` 提交后 `Bus.publish` 异常；`todo-store.ts` 改用 `Database.readSnapshot`；`quicknote/text-processor.ts` 复用 `sliceUtf16` 保护代理对；`question/index.ts` 统一人工与自动回答校验契约。
  4. **LSP 版本绑定、Exa 请求身份、插件 JSONC 与 20 处死代码清理（`R3F-P1-08`～`09` + `R3F-P2-09`～`16`）**：
     - `lsp/client.ts` 将诊断缓存与等待者绑定文档版本号，区分空诊断/超时/被取代；`lsp/manager.ts` 工作区符号查询优先按显式代表文件匹配；
     - `tool/exa-mcp.ts` 核对请求 `id`，缺失终态响应时抛出 `ExaMcpFailure` 而非返回零结果；
     - `acp/agent.ts` `/compact` 透传 `focus` 参数；`plugin/index.ts` 用 `jsonc-parser` 解析 `.jsonc`；`tool/webfetch.txt` 对齐真实图像与附件能力；收敛权限模式三份定义为唯一来源；`trace/index.ts` 去重后再计预算并在追加成功后递增计数；`package-update/client.ts` 复用响应体限额并支持 `AbortSignal`；清理 Slice F 20 处确定死符号。

### Wave 12 — RSI 主事务与项目生命周期安全、Office 交互产物原子化、Metrics 与专家阶段恢复

- **解决发现**：`R3E-P1-01`～`05`、`R3E-P1-07`～`11`、`R3E-P2-01`～`08`（含 Slice E 9 处确定死符号与死文件 `internal-git-commit-subject.ts`）。
- **精确改动**：
  1. **RSI 主架构集成加固（`R3E-P1-01`、`R3E-P1-02`、`R3E-P1-10`、`R3E-P1-11`、`R3E-P2-01`～`03`）**：
     - `rsi/occurrence.ts` 对非法失败工具参数（非字符串 `workdir`、非法 JSON、异常 `files` 元数据）安全投影为失败证据，禁止阻断 Session/Task/Mission 终态事务，并复用 `completedToolOutcomeOutputs` 补全权限回执型工具输出供重复行为分析；
     - `project/delete.ts` 结算待删除项目的活跃/排队 RSI 操作，`rsi/recovery.ts` 扫描失去基因组指针的孤立未结算操作，`rsi/operation-store.ts` 全局自动演化容量仅统计存活项目有效操作；
     - `config/prompt-catalog.ts` 与 `session/system.ts` 统一复用 `EffectiveGenome.resolvePrompt` 并修复 `core_header: ""` 真值判定漂移；
     - `rsi/skill-crystallizer.ts` 精炼时保留既有 `auto_detect` 嵌套条件；`rsi/skill-attribution.ts` 对齐 `rsi/skill-exposure.ts` 完整必要工具判定；为取消操作增加明确 `cancel` 审计动作类型（`rsi/{types,rsi.sql,operation-store}.ts`）。
  2. **Office/交互产物单事务原子提交（`R3E-P1-05` / 原 `R2C-P1-11`）**：
     - 事务外完成预览与文件校验并按请求 Part 身份派生确定性发布身份；`tool/work-artifact.ts` 与 `tool/publish-interactive-artifact.ts` 在取消/超时检查之后再随 `Session.persistCompletedToolResult()` 在同一 `Database.immediateTransaction` 内原子插入 `InteractiveArtifactTable`、展示 Part 与工具结果（同身份同载荷幂等重放，异载荷冲突报错），无需变更数据库表结构版本。
  3. **专家阶段权限恢复工厂、视觉区域快照、Metrics 原子冻结与删除残留闭环（`R3E-P1-03`、`R3E-P1-04`、`R3E-P1-07`～`09`、`R3E-P2-04`～`08` + 死代码）**：
     - `agent/dispatch-stage-tool-factory.ts` 补齐 `frontend_design` 的 `read_attachment` 及 `architect`/`intent-analysis`/`fact-check`/`goal-workload-analyst`/`research`/`integrity` 完整恢复工厂绑定；
     - `frontend-design/visual-region-binding-tool.ts` 按任务/会话/调用隔离默认清单与裁剪输出防止覆盖历史证据；统一 `frontend-design/output-tools.ts` 草稿与最终语义校验；`requirements/output-tools.ts` 决策日志入库成功后再写入收集器；
     - `tool/metric-evaluation-host.ts` 与 `metrics/store.ts` 预分配完整逻辑→物理映射并在单事务内原子冻结整套评分器（覆盖查询与聚合依赖）；`tool/metric-judge-runner.ts` 传播调用方 `AbortSignal` 与 `usageAttribution`；
     - `task-api/index.ts` 检查会话删除阶段 `Promise.allSettled` 运行时释放失败并上报残留；`storage/attachment-store.ts` 对齐含 `-`/`_` 扩展名及崩溃暂存文件的孤儿扫描；`snapshot/checkpoint.ts` 将清理残留纳入会话删除回执；清理 Slice E 9 处确定死符号并删除死文件 `engine/internal-git-commit-subject.ts`。

### Wave 13 — SOTA 交互式 CLI、服务端/渠道公开契约、SDK 重生成与 CI/发布流水线

- **解决发现**：`R3H-P1-01`～`12`、`R3H-P2-01`～`07`、`R3H-P2-15`～`18`、`R3H-P2-20`～`26`。
- **精确改动**：
  1. **SOTA 交互式 CLI 与子命令收敛（`R3H-P1-01`～`07` + `R3H-P2-01`～`05` + `R3H-P2-26`）**：
     - `cli/interactive/app.ts` 区分显式 `--model`/`/model` 与项目默认展示模型，切换会话时重新加载会话有效配置；统一外部中断退出码，明确处理交互模式显示参数；
     - 抽取共享目标校验拦截空白 `--attach ""`（覆盖 `run`/`resume`/`fork`/`review`/`status`/`doctor`/`attach`）；`cli/cmd/acp.ts` 复用统一服务端 Basic Auth 凭据构造器；
     - `cli/cmd/mission.ts` 透传 `list --dir`、`--cursor-updated`/`--cursor-session-id` 并修正 `--archived` 说明，为 `mission create` 补齐 `--request-id` 幂等支持；
     - `cli/execution/run.ts` 将结果落盘与唯一终态输出移至 `bootstrap()` 结算之后，杜绝 `result → error` 双终态；统一根取消信号覆盖标准输入读取与附件上传；
     - 修复 `packages/opencorvus/script/cli-run-check.ts` 断言末事件 `result`；统一 `cli/run-error.ts` 输出协议识别；收敛 `cli/execution/agent.ts` 可选助手集合；删除 `cli/cmd/pr.ts` 失效 `opncd.ai/s/` 链接导入与未使用 `ExitCode.TIMEOUT`。
  2. **服务端/渠道公开契约统一与 SDK/API 文档同步（`R3H-P1-08`～`10` + `R3H-P2-06`～`07` + `R3H-P2-15`～`16`）**：
     - `server/routes/channel.ts` 改为共享 `ChannelRuntimeSnapshot`（`running: z.boolean()`）；`core/channel/supervisor.ts` 保留逐渠道启动失败状态（`error` + 详情，不再静默降级为 `disabled`）并移除 `core/channel/registry.ts` 重复投影；
     - `packages/channel-config/src/index.ts` 删除 72 处计划渠道零消费元数据；`packages/channel-runtime/src/registry.ts` 对显式无效 Webhook 端口返回明确配置错误；
     - 退役无仓内生产调用的冗余公开路由 `task.inject` 及死枚举 `not_woken`，在 `tool/panel.ts` 传递 `requestID`；补齐 `task.message`/`session.fork`/`session.prompt`/`mission.list` 具名错误声明；在 `server/server.ts` CORS 暴露 `x-next-cursor-updated` 与 `x-next-cursor-session-id`；重生成 `packages/sdk` 与 API 文档并通过 `api:routes-check` / `docs:check`。
  3. **发布清单正文、官网双语回读与 CI/死脚本清理（`R3H-P1-11`～`12` + `R3H-P2-17`～`18` + `R3H-P2-20`～`25`）**：
     - `.github/workflows/build.yml` 借助 `packages/util/src/changelog.ts` 提取对应版本正文并传递 `--notes-file` 至 `generate-desktop-update-manifest.ts`；
     - `.github/workflows/deploy-opencorvus-com.yml` 补齐同版中英文 `/changelog/<version>/` 与 `/zh-cn/changelog/<version>/` 回读校验；
     - 对齐 `packages/script` 正式版本解析与 `script/release-version.ts`；在 `.github/workflows/test.yml` 纳入 `transport-protocol`/`sdk/js`/`desktop-update-manifest`/Rust 双特性测试；清理 6 组确定死脚本导出与历史文件 `evolution-diagnostic-initialization.ts`。

### Wave 14 — Overlay 设置/核心交互作用域隔离、终端/输入/HUD 根治、设计令牌与 174 死 i18n 键/86 死样式类清理

- **解决发现**：`R3G-P1-01`～`15`、`R3G-P2-01`～`15`（含 3 死函数、86 死样式类、21 未用设计变量、174 死国际化键）。
- **精确改动**：
  1. **跨项目/跨连接状态隔离与操作归属冻结（`R3G-P1-01`～`08`, `R3G-P1-12`～`15`）**：
     - RSI 展示投影（`store/rsi-dock.ts`、`rsi-proactive-bubbles.ts`、`RsiEvolutionBubbleHost.tsx`、`RsiGenomePanel.tsx`、`RsiRightDock.tsx`）绑定连接/网关/项目身份并切换即失效；部署版本变更时结束过期资产 `loading` 态；
     - `MemoryContextPanel.tsx` 切换项目立即清空旧 `rollouts` 并按真实 `deleted` 回执收敛；全局个人记忆草稿/版本/忙状态绑定 `authorityRevision`；
     - `BrowserComputerPanel.tsx` 草稿绑定编辑起始归属，与 `NetworkPanel.tsx` 共同接入 `projectConfigWriteEvidence()` 区分 409 已提交协调警告与失败；
     - `SkillMarketPanel.tsx` 与 `expert-squad-scope.ts` / `ExpertSquadPanel.tsx` / `ExpertSquadMarketPanel.tsx` / `expert-squad-install-handoff.ts` 在确认前冻结含 `authorityRevision` 的不可变操作身份；
     - `provider-discovery.ts` 回执/错误/忙集合作用域化；分离 `store/app.ts` 中 MCP `project` 与 `effective` 状态槽避免导入闪烁；`work-ledger.ts` 共享运行态与 `FloatingStatusHud.tsx` 12 秒用量缓存绑定 `authorityRevision`。
  2. **终端生命周期、聊天输入意图、共享服务与本地化（`R3G-P1-09`～`11`, `R3G-P2-01`～`10`）**：
     - `TerminalPanel.tsx` 区分流中断（`stream-socket-error`）与真实进程退出，避免关闭断流标签跳过远端 PTY 清理；绑定延迟剪贴板粘贴与延迟命令至精确会话与启动代次；
     - `ChatComposer.tsx` 在所有提前返回前消费或撤销 `pendingSubmitLane`；
     - 合并 `FileExplorerPanel.tsx` 15 秒定时刷新进事件合并调度并支持 `AbortController`；保持 `RsiGenomePanel.tsx` 日志翻页不被 3 秒概览轮询重置；前移 `ExpertSquadPanel.tsx` 自动修复归属校验；统一发现忽略失败回滚与激活后单次扫描；抽取 `init.ts`/`config.ts` 共享问题归集；统一 `formatErrorSummary`；修复 `DesktopUpdatePanel.tsx` 失败与“最新”并存；本地化 `utils/tool.ts` `merge_back` 全部 4 种真实结果（`merged`/`conflict`/`blocked`/`infra_error`）并将长寿命反馈改为按消息键动态翻译。
  3. **Corvus Satin 设计系统收敛与死资产大扫除（`R3G-P2-11`～`15`）**：
     - 消除 `ConversationCapabilityPanel.tsx` 5 处内联间距与 `composer.css` 3 处复合计算绕行，统一 `selection-control.css`/`button.css`/`text-field.css`/`slider.css` 颜色与焦点环原语；
     - 删除 3 个死函数（`liveStageFromMessageInfo`、`windowTiming`、`triggerReadinessLabel`）、86 个验证无消费样式类、21 个未用设计变量与 **174 个确定死 i18n 键（348 条中英记录，保留全部 12 族动态键）**；
     - 完成 Node.js Playwright 有头可见 Chromium（`headless: false`）双语浅/深色实页视觉验收。

### Wave 15 — Tauri/Rust 跨语言契约统一、`preferredProjectEditor` v3 迁移、原生菜单多语言与 `main.rs` 19 模块无环拆分

- **解决发现**：`R3H-P2-08`～`14`（覆盖二轮全部 Rust 延后项 `R2A-P2-01`/`03`/`04`/`05`/`06`/`07`）。
- **精确改动**：
  1. **跨语言协议与生命周期统一（`R3H-P2-08`～`13`）**：
     - Rust 引入 `ManagedServerOutcome`（`External` / `Ready` / `Failed(ManagedStartupFailure)`），令 `server.info` 纯只读查询、所有启动/重启/恢复共用串行生命周期执行器与结构化回执；
     - 由 Rust `cfg!(feature = "devtools")` 投影唯一能力事实至 macOS 原生菜单与前端 `host-transport.ts`；
     - 对齐 `transport-protocol` 与 Rust 三处参数：`surfaceID`（≤160 字符集）、编辑器行列号（`1..=u32::MAX` 且列依赖行）、通知 `tag` 宿主能力；为 `HostTransport.native<C>()` 建立强类型 `NativeResultMap` + 运行时解码器替换 `Promise<unknown>`；
     - 版本化迁移退役无消费者字段 `preferredProjectEditor`（IndexedDB v2→v3 + Rust `settings.rs` 兼容读取历史文档并原子迁移落盘，完整保留 `projectEditor` 与全部用户偏好）；
     - 将中英文原生菜单、托盘与启动错误文案由当前语言投影，启动初始化及切换语言时同步更新。
  2. **`main.rs` 19 模块 L0–L6 无环物理拆分（`R3H-P2-14`）**：
     - 按 Slice H 拓扑排序验证的无环分层将 `packages/overlay/src-tauri/src/main.rs` 拆分为 `contracts`、`paths`、`platform`、`settings`、`window`、`os`、`preview/`、`payload`、`occurrence`、`process_http`、`supervisor`、`lifecycle`、`update`、`notification`、`icons`、`handoff`、`menus`、`commands` 与精简装配 `main.rs`，双特性（默认 `devtools` 与 `--no-default-features`）全量 `cargo test` 与 `cargo build` 通过。

---

## 3. 第三轮延后边界清单（需独立数据库版本化迁移或外部包边界决策）

1. **数据库结构演进（需新增迁移版本 v23 + 历史基线固化）**：
   - `R3E-P1-06`（MCP App 流式执行中状态的持久工具调用绑定列与唯一索引）；
   - `memory_embedding` 物理表退役（需先固化 v1 基线 DDL，防止改变已有升级校验基线）；
   - `packages/opencorvus/bin/opencorvus` 与 `script/postinstall.mjs` 遗留 wrapper 链（`R3H-P2-19`，涉及工作区私有包 `bin` 入口载体决策）。
2. **并行活跃边界（待并行任务合入后复核）**：`src/engine/{control-lease,task-root-fact-store}.ts`、`src/protocol/delivery*.ts`、`src/bun/index.ts`。

---

## 4. 实施与验收记录

### Wave 11 验收记录（2026-12-20，提交 `5839952dc`）

- **交付范围（70 个代码/测试文件 + 本方案与索引，含修改 67 个、新增 3 个：`permission/mode.ts`、`tool/file-mutations.ts`、`test/wave11-runtime-contracts.test.ts`）**：
  - **P0 产物恢复数据库身份与并发发布保护（`R3E-P0-01`）**：`task-artifact/store.ts` 与 `task-artifact/recovery.ts` 复用 `Database.Identity()` 持久化产物根与快照归属；发布互斥锁覆盖数据库提交；回收前在锁内二次核验数据库任务行与当前/历史产物引用，对异库或历史无标记目录保持原件不误删。
  - **文件修改统一锁、补丁严格解析与原子回滚（`R3F-P1-01`～`04` + `R3F-P1-07` + `R3F-P2-01`～`05`）**：统一 `file/index.ts` 与 `file/time.ts` 至同一套规范物理路径互斥锁；新增 `tool/file-mutations.ts` 实现独占新建、同目录暂存原子替换与 `AggregateError` 完整回滚清单；`tool/apply_patch.ts` 用规范物理路径键拒绝 Windows 大小写别名冲突；`patch/index.ts` 严格消费完整输入并修复锚点纯插入与混合行尾保真；文件工具先登记 `FileCheckpoints.recordCommitted` 再发布事件并隔离通知失败；`format/process.ts` 传递总时限 `timeoutMs`；`tool/grep.ts` 保留 `mtime` 读取失败的匹配路径。
  - **压缩单事务检查点、步骤终态保留与提交后通知隔离（`R3F-P1-05`～`07` + `R3F-P2-06`～`08`）**：压缩摘要与检查点标记在现有立即事务内共同提交，统一 `turn-budget.ts` 与 `context-diagnostics.ts` 读取口径；**主代理独立复核捕获并修复 `compaction-handoff.ts:isCheckpoint()` 对无 `time` 字段的压缩输入未做可选链守卫的边界缺陷**；`session/processor.ts` 在工具批次超时/取消/致命退出前持久化已观测 `deferredStepFinish`；隔离 `todo-store`/`compaction`/`command-exec`/`summary` 提交后通知异常；`todo-store.ts` 改用 `Database.readSnapshot`；`quicknote/text-processor.ts` 复用 `sliceUtf16`；统一人工/自动问答完整性校验。
  - **LSP/Exa/ACP/Plugin/Permission/Trace/PackageUpdate 与 20 处死符号清理（`R3F-P1-08`～`09` + `R3F-P2-09`～`16`）**：`lsp/client.ts` 诊断缓存与等待者绑定文档版本、`lsp/manager.ts` 按代表文件优先路由；`tool/exa-mcp.ts` 按请求 `id` 匹配并在缺终态时抛 `ExaMcpFailure`；`acp/agent.ts` `/compact` 透传 `focus`；`plugin/index.ts` 用 `jsonc-parser` 解析 `.jsonc`；更新 `tool/webfetch.txt`；抽取 `permission/mode.ts` 唯一权限模式枚举；`trace/index.ts` 先去重再算预算；`package-update/client.ts` 接入有界响应体与 `AbortSignal`；清理 Slice F 全部 20 处零引用死符号。
- **主代理独立复核与验证证据**：
  - `bun run --cwd packages/opencorvus typecheck`：退出码 0，零诊断。
  - `packages/opencorvus` 9 组核心测试（含 `wave11-runtime-contracts`、`task-artifact-bootstrap-recovery`、`project-runtime-task-isolation`、`compaction-integrity` 30/30、`processor-producer-boundary`、`exa-mcp-response`、`question-answer-format`、`text-change`、`write-attachment`）：**119 pass, 0 fail**（574+ 断言；Astra 另验证全套 115 项聚焦单测 673 断言通过）。

### Wave 14 验收记录（2026-12-20，提交 `62a8cdf58`）

- **交付范围（79 个 `packages/overlay` 文件：修改 76 个、新增 3 个 `src/services/discovery-state.ts`、`src/services/project-load-issues.ts`、`test/overlay-projections.test.ts` + 本方案，净删 697 行）**：
  - **跨项目/跨连接状态隔离与操作归属冻结（`R3G-P1-01`～`08`, `R3G-P1-12`～`15`）**：RSI 展示投影（`store/rsi-dock.ts`、`rsi-proactive-bubbles.ts`、`RsiEvolutionBubbleHost.tsx`、`RsiGenomePanel.tsx`、`RsiRightDock.tsx`）全链路绑定连接/网关/项目作用域并在切换时立即失效，部署版本变化时收敛过时资产 `loading` 态；`MemoryContextPanel.tsx` 切项目即清空旧 `rollouts` 并按真实 `deleted` 回执收敛，全局个人记忆草稿/版本/忙状态绑定 `authorityRevision`；`BrowserComputerPanel.tsx` 冻结编辑起始作用域并与 `NetworkPanel.tsx` 共用 `projectConfigWriteEvidence()` 区分 409 协调警告与失败；`SkillMarketPanel.tsx` 与 `expert-squad-scope.ts` / `ExpertSquadPanel.tsx` / `ExpertSquadMarketPanel.tsx` / `expert-squad-install-handoff.ts` 在确认前冻结 `authorityRevision` 不可变操作身份；`provider-discovery.ts` 与新增 `discovery-state.ts` 作用域化回执/错误/忙状态并收敛单次激活扫描与忽略失败回滚；`store/app.ts` 分离 MCP `project` 与 `effective` 槽位；`work-ledger.ts` 与 `FloatingStatusHud.tsx` 12 秒用量缓存绑定 `authorityRevision`。
  - **终端/输入/文件树/共享服务/双语本地化（`R3G-P1-09`～`11`, `R3G-P2-01`～`10`）**：`TerminalPanel.tsx` 区分流中断与真实 PTY 退出并把延迟剪贴板粘贴/命令绑定至会话与启动代次；`ChatComposer.tsx` 在全部提前返回前清理 `pendingSubmitLane`；`FileExplorerPanel.tsx` 将 15 秒轮询并入事件合并调度并支持 `AbortController`；`RsiGenomePanel.tsx` 保持日志分页不被概览轮询重置；新增 `project-load-issues.ts` 共享 `init.ts`/`config.ts` 问题归集；统一 `formatErrorSummary`；`DesktopUpdatePanel.tsx` 分离带时间戳失败态与“最新”态；`utils/tool.ts` 与 `InlineToolPart.tsx` 完整本地化 `merge_back` 4 态回执（`merged`/`conflict`/`blocked`/`infra_error`）并将长寿命反馈改为按翻译键动态渲染。
  - **Corvus Satin 设计系统收敛与死资产大扫除（`R3G-P2-11`～`15`）**：修复 `ConversationCapabilityPanel.tsx` 5 处内联间距与 `composer.css` 3 处复合计算绕行，统一表单与按钮颜色/焦点环令牌并加固 `check-css-token-usage.ts`；删除 3 个死函数（`liveStageFromMessageInfo`、`windowTiming`、`triggerReadinessLabel`）、86 个无消费 CSS 类、21 个未用 CSS 变量与 174 个死国际化键（净保留 5,207 顶层键，完整保留 12 族动态键）。
  - **主代理实页视觉复核捕获并修复的回归缺陷**：第一轮有头 Chromium 实页巡检在 `GeneralPanel.tsx` 发现两处误用 `<Show when={t("settings.save_failed", { error: ... })}>` 导致无错误时常驻空红框错误横幅（`gitPreferenceError` / `predictionError`）；主代理立即改为 `<Show when={...Error()}>{(error) => ...}</Show>`，核查全 `packages/overlay/src` 零其余同类误用，重编译并通过第二轮有头 Chromium 复核确认红框彻底消除。
- **主代理独立复核与验证证据**：
  - `bun run --cwd packages/overlay check:css-tokens`：通过（14,057 refs、270 无环全局令牌、60 样式表、581 TS/TSX 文件）。
  - `bun run --cwd packages/overlay check:i18n`：通过（2 语言、5,207 顶层键完全对齐）。
  - `bun run --cwd packages/overlay typecheck` & `bun run --cwd packages/overlay build`（含 `check:renderer-surface`）：退出码 0，零诊断。
  - `packages/overlay` 8 组聚焦非 UI 单测全部通过（Astra 另跑全套 15 组共 120 pass, 0 fail）。
  - **真实页面有头视觉验收**（Node.js Playwright `headless: false`，1480×920@2x，隔离服务 `/ui/`，覆盖 `en-US` Light 与 `zh-CN` Dark 全部受影响面板：`Explorer`、`Terminal`、`Evolution`、`General`、`Memory & Context`、`Browser & Desktop`、`MCP Connections`）：11 张截图全部由主代理 `read_file` 人工视觉复核通过，**0 consoleErrors、0 pageErrors、0 badResponses**。

### Wave 15 验收记录（2026-12-20，提交 `c4286771f`）

- **交付范围（50 个文件：`packages/overlay/src-tauri/**`、`packages/transport-protocol/**` 与 Overlay 原生桥接服务/非 UI 测试，不含任何 `.tsx`/`.html` 界面变更）**：
  - **统一受管后端生命周期结果 `ManagedServerOutcome`（`R3H-P2-08`）**：引入结构化 `ManagedServerOutcome`（`External` / `Ready(OverlayServerInfo)` / `Failed(ManagedStartupFailure)`）；`overlay_server_info` 转为纯只读状态查询，首次启动、重试、手动重启、托盘重启与更新失败恢复统一进入同一串行生命周期执行器。
  - **单源 `devtools` 编译特性投影（`R3H-P2-09`）**：由 Rust `contracts::DEVTOOLS_ENABLED = cfg!(feature = "devtools")` 导出唯一事实，同步驱动 macOS 原生菜单与前端 `host-transport.ts`。
  - **跨语言参数对齐与强类型 `NativeResultMap`（`R3H-P2-10` + `R3H-P2-11`）**：统一 `surfaceID`（≤160 合法字符集）、编辑器 `u32` 行列边界与列依赖行校验、通知 `tag` 宿主能力；建立按 `NativeCommand["kind"]` 索引的强类型 `NativeResultMap` 与运行时解码器，Rust 17 种序列化回执双端解码 **34/34 一致**。
  - **`preferredProjectEditor` v3 无损迁移退役（`R3H-P2-12`）**：浏览器端 `overlay-settings-storage.ts` 升级至 IndexedDB v3，Rust 端 `settings.rs` 对历史磁盘配置移除 `preferredProjectEditor` 后经严格 `deny_unknown_fields` 校验并原子写回，完整保留 `projectEditor` 与其余用户偏好。
  - **原生菜单/托盘/启动文案双语化（`R3H-P2-13`）**：`contracts::NativeLocale` + `menus.rs` 支持 `en-US`/`zh-CN` 全量本地化（完整保留 21 个动作标识与快捷键），前端持久化语言后调用 `menu.refresh` 同步刷新。
  - **`main.rs` L0–L6 19 模块无环拆分（`R3H-P2-14`）**：原 8,734 行 `main.rs` 精简为 **255 行** 纯装配入口，按 L0（`contracts`/`paths`/`platform/`）→ L1（`settings`/`window`/`os`/`preview/`/`icons`/`notification`/`process_http`/`payload`/`occurrence`）→ L2（`supervisor`/`handoff`/`menus`）→ L3（`lifecycle`）→ L4（`update`）→ L5（`commands`）→ L6（`main`）无环拆分，独立保留 `integration_tests.rs`；将 `macos_webview_keyboard.rs` 无损迁入 `platform/`（`R100`）。
- **主代理独立复核与验证证据**：
  - `cargo check --manifest-path packages/overlay/src-tauri/Cargo.toml`（默认 `devtools`）与 `--no-default-features`：均零警告、零错误通过。
  - `cargo test --manifest-path packages/overlay/src-tauri/Cargo.toml`（默认 `devtools`）与 `--no-default-features`：均 **90 passed, 0 failed**。
  - `bun run --cwd packages/transport-protocol typecheck` & `bun test packages/transport-protocol/test/{contract,server-base-url}.test.ts`：**70 passed, 0 failed**（1,285 断言）。
  - `bun run --cwd packages/overlay typecheck`、`bun run --cwd packages/overlay build`（含 `check:renderer-surface`）及 8 组受影响非 UI 单测：**60 passed, 0 failed**（222 断言）。
  - **交付边界说明**：macOS 原生菜单已完成代码、双语动作/快捷键与 Rust 单测契约验收，当前验收宿主机为 Windows，尚未在 macOS 实机目检。

### Wave 12 验收记录（2026-12-20，提交 `12abf0813`）

- **交付范围（60 个 `packages/opencorvus` 文件：新增 4 个 `src/config/prompt-resolution.ts`、`test/wave12-{rsi,artifacts-cleanup,stage-metrics}.test.ts`，修改 55 个，删除 1 个死文件 `src/engine/internal-git-commit-subject.ts` + 本方案；零数据库 schema 变更）**：
  - **RSI 主事务与项目生命周期加固（`R3E-P1-01`, `R3E-P1-02`, `R3E-P1-10`, `R3E-P1-11`, `R3E-P2-01`～`03`）**：`rsi/occurrence.ts` 安全解析异常工具参数与 `files` 元数据、复用 `completedToolOutcomeOutputs` 批量恢复权限回执型工具输出；`project/delete.ts` 与 `rsi/{operation-store,recovery}.ts` 在项目删除事务结算未完成 RSI 操作并过滤全局自动演化容量、回收失去指针的孤立操作；新增 `config/prompt-resolution.ts` 统一 `prompt-catalog.ts`/`session/system.ts` 基因组覆盖解析并保留显式 `core_header: ""`；`rsi/skill-crystallizer.ts` 精炼保留既有嵌套 `auto_detect`、`rsi/skill-attribution.ts` 要求全部必要工具验证通过、新增 `cancel` 审计动作类型。
  - **Office/交互产物单事务原子提交（`R3E-P1-05`）**：`interactive-artifact/persist.ts` 事务外校验并基于 `(requestPartID, ordinal)` 派生确定性发布身份，`tool/work-artifact.ts`/`tool/publish-interactive-artifact.ts`/`session/index.ts` 在取消/超时检查后于 `Session.persistCompletedToolResult()` 同一 `Database.immediateTransaction` 内原子插入产物、展示分片与工具结果（同载荷幂等重放、异载荷报 `InteractiveArtifactConflictError`），零 schema 迁移。
  - **专家阶段恢复工厂、视觉区域隔离、Metrics 原子冻结与删除残留闭环（`R3E-P1-03`, `R3E-P1-04`, `R3E-P1-07`～`09`, `R3E-P2-04`～`08` + 9 处死符号）**：补齐 `agent/dispatch-stage-tool-factory.ts` 全部专家阶段收集器及 `frontend_design` `read_attachment`；`frontend-design/visual-region-binding-tool.ts` 按任务与调用隔离裁剪/清单并原子写入；统一 `frontend-design/output-tools.ts` 草稿与最终分析；`requirements/output-tools.ts` 决策入库成功后写入收集器；`tool/metric-evaluation-host.ts` 与 `metrics/store.ts` 预分配逻辑→物理映射并在单事务内原子冻结整套评分器；`tool/metric-judge-runner.ts` 与 `metrics/executor.ts` 透传 `AbortSignal` 与 `usageAttribution`；`task-api/index.ts`/`storage/attachment-store.ts`/`snapshot/checkpoint.ts` 闭环运行时释放、复合扩展名与暂存清理、检查点删除残留；清理 Slice E 全部 9 处零引用死符号并删除 `engine/internal-git-commit-subject.ts`。
  - **主代理独立复核捕获并修复的回归缺陷**：独立运行全量未过滤 `test/metrics-evidence-runtime.test.ts` 时捕获 `orderMetricSpecsForEvaluation` 在执行期对历史异常/循环指标直接抛错导致 `publishes measured and unavailable attempts` 用例失败；主代理在 `metrics/executor.ts` 与 `tool/metric-evaluation-host.ts` 将冻结期严格校验抽离为 `validateMetricSpecGraph`（由 `ensureFrozenScorers` 强制拦截未知引用与环），保留 `orderMetricSpecsForEvaluation` 执行期容错排序以产出明确 `unavailable` 证据，重跑全量未过滤用例 10/10 通过。
- **主代理独立复核与验证证据**：
  - `bun run --cwd packages/opencorvus typecheck`：退出码 0，零诊断。
  - `test/wave12-rsi.test.ts`（7/7）、`test/wave12-artifacts-cleanup.test.ts`（3/3）、`test/wave12-stage-metrics.test.ts`（6/6）、全量未过滤 `test/metrics-evidence-runtime.test.ts`（10/10）及 `test/work-artifact/qualification.test.ts` 的 `canonical validation receipt authorizes a fresh delivery revalidation`（1/1）：全部通过，零失败。

### Wave 13 验收记录（2026-12-20）

- **交付范围（72 个代码/生成物/工作流/测试文件：修改 68 个、新增 3 个 `cli/cmd/server-client.ts`、`test/cli/execution-contract.test.ts`、`test/server/operation-errors.test.ts`、删除 1 个死脚本 `packages/opencorvus/script/evolution-diagnostic-initialization.ts` + 本方案）**：
  - **SOTA 交互式 CLI 与子命令体系收敛（`R3H-P1-01`～`07`, `R3H-P2-01`～`05`, `R3H-P2-26`）**：`cli/interactive/{app,onboarding,slash}.ts` 分离显式 `modelOverride` 与会话默认模型、切会话仅保留助手/思考偏好；`cli/cmd/{attach-options,attach,run}.ts` 与 `cli/execution/target.ts` 统一拦截空白 `--attach`/`--url`；新增 `cli/cmd/server-client.ts` 统一 `acp`/`attach` 服务端 Basic Auth；`cli/cmd/mission.ts` 透传 `--dir`、复合游标、`--archived` 与 `--request-id`；`cli/execution/run.ts` 结算完成后唯一落盘与输出终态，根取消信号覆盖标准输入与附件上传，外部中断退出 130；修复 `script/cli-run-check.ts`、统一 JSON 分派与错误输出、明确交互参数边界、收敛可选助手集、移除 `opncd.ai/s/` 失效分享导入与死 `ExitCode.TIMEOUT`。
  - **服务端/渠道契约统一与 SDK/API 文档同步（`R3H-P1-08`～`10`, `R3H-P2-06`～`07`, `R3H-P2-15`～`16`）**：`server/routes/channel.ts` 使用共享 `ChannelRuntimeSnapshot`（`running: z.boolean()`）；`channel-runtime/src/core.ts` 与 `channel/{supervisor,registry}.ts` 保留逐渠道 `failedChannels`（含 `channel`/`detail`）并投射真实 `error` 态；`channel-config/src/index.ts` 删除 72 处无消费计划渠道元数据；`channel-runtime/src/registry.ts` 显式校验非法 Webhook 端口；退役无生产调用的 `task.inject` 与死枚举 `not_woken`、`tool/panel.ts` 透传稳定 `requestID`、补齐 4 处具名错误声明与 `server/server.ts` CORS 分页响应头；官方脚本重生成 `packages/sdk/openapi.json`、`packages/sdk/js/src/gen/*` 与中英文 `reference/api.mdx`（465 ops / 28 groups）。
  - **发布清单双语正文、官网回读、CI 契约测试与 6 组死脚本清理（`R3H-P1-11`～`12`, `R3H-P2-17`～`18`, `R3H-P2-20`～`25` + 联动修复）**：`.github/workflows/build.yml` 与 `script/{check-release-notes,desktop-update-manifest,generate-desktop-update-manifest}.ts` 从根 `CHANGELOG.md` 提取对应版本非空正文并写入更新清单；`.github/workflows/deploy-opencorvus-com.yml` 补齐同版中英文更新日志页面回读校验；`packages/script/src/{version,index}.ts` 对齐 `release-version.ts` 校验规则；`.github/workflows/test.yml` 纳入 `transport-protocol`、`sdk/js`、清单/版本与 Rust 双特性测试；清理 6 组零引用死脚本并删除 `evolution-diagnostic-initialization.ts`；联动修复 `script/check-release-mutation-topology.ts` 只读索引枚举（免受 `index.lock` 阻断）、`channel-runtime` `--isolate` 测试隔离、`transport-protocol` 完整来源链接 8 KiB 窗口预算及 `sdk/js` 模板版本契约。
- **主代理独立复核与验证证据**：
  - 5 项全仓契约检查器（`api:routes-check`、`docs:check` 465 ops/28 groups、`check:sdk-imports`、`check:package-topology`、`check:release-mutation-topology`）：**5/5 通过**。
  - 5 包联合 `typecheck`（`channel-config`、`channel-runtime`、`sdk/js`、`opencorvus`、`overlay`）：**5/5 退出码 0，零诊断**。
  - 跨包独立单测：`packages/transport-protocol` **99/99**、根发布/工作流/版本套件 **67/67**、`packages/sdk/js` **236/236**、`packages/opencorvus` 10 组 CLI/服务端/渠道/任务单测 **59/59**（259 断言）；Astra 另独立验证 `packages/channel-runtime` **190/190** 与真实 `script/cli-run-check.ts` **18/18**、本地中英双语发布页回读（0.2.4 / 0.2.3-beta / 0.0.36-beta）全部通过。
