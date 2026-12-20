# OpenCorvus 第七轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 34–39）

- **日期**：2026-12-20
- **基线提交**：`ce6cd5f12`（已在启动盘点中发现并无损恢复被并发索引提交 `e6f798b46` 误回退的 118 个 Wave 30 文件，`head:ce6cd5f12f89` 达 1,581 模块 / 9,009 运行时边 / 0 环；审计期间并发分支推进至 `cc5c592f1`）
- **状态**：已完成（Wave 34–39 全量独立复核、沙箱外测试与双语实页视觉验收交付；2 项依赖并行活跃文件 `project/instance.ts` 的条目诚实顺延至并行任务合入后落地）

---

## 0. Recall

### 0.1 用户原始要求

> “继续指挥astra调查项目中的破碎感，矛盾感，和任何历史债，并根据你的知识和裁决进行优化”

### 0.2 四路第七轮只读 Astra 深度审计证据（94 项新增实证发现，含 2 项 P0）

本轮聚焦前 33 波尚未系统深挖的四大零冲突核心疆域——核心平台基础设施、产物/视觉/前端领域引擎与 30+ 零散小目录、新近大幅演进的命令行界面（Command-Line Interface，CLI）M4-1～M4-4 / 服务端 / 剩余核心运行时巨石 / 发布脚本，以及 Overlay 剩余八大 1.5K–2.3K 行巨石组件、Store/Service、六大样式表与全部 255 份非并行测试文件（合计逾 **663,800 行物理源码**），展开四路并行只读深度审计（`codex-cli 0.177.0` / `gpt-6.3-astra` / `xhigh`，严格 `-s read-only --ephemeral`，零写入、零二次委托）：

1. **Slice U — 核心平台基础设施（`storage/`、`project/`、`permission/`、`mcp/`、`lsp/`、`pty/`、`system-terminal/`、`acp/`、`file/`、`snapshot/`、`sandbox/`、`format/`、`auth/`、`plugin/`、`hooks/` 与 `packages/plugin/`）**：扫描 192 文件 / 67,207 行（188 个 TypeScript（TS，类型安全脚本语言）文件 0 语法诊断），实证 **25 项发现（P1 × 9、P2 × 16）** + 0 非流式大语言模型（Large Language Model，LLM）违规 + 1 个整文件死声明（`file/parcel-watcher-wrapper.d.ts`）+ 11 个内部专用导出修饰符 + 2 个不可达数据库分支 + 4 组编译器可见依赖环（含 33 节点扩展组件）+ **7 份保留 2,608/2,608 导出且 0 环的巨石拆解蓝图**（`project/instance.ts`、`permission/authority.ts`、`file/index.ts`、`acp/agent.ts`、`project/project.ts`、`mcp/discovery.ts`、`storage/db.ts`）。
2. **Slice V — 产物与交付引擎、视觉/浏览器/前端设计、内置专家团库及 33 个小目录全量核查**：扫描 2,095 文件 / 137,419 行（含 119 份内置专家团清单、562 工人身份、121 虚拟工作流与 1,775 份分发载荷），实证 **21 项发现（P1 × 8、P2 × 13）** + 0 非流式 LLM 违规 + 1 处孤儿导出（`control/message.ts:controlFinalMessageText`）+ 3 个已迁出遗留空目录（`frontend-research/`、`pipeline/`、`work/`）+ **6 份 0 环拆解蓝图**（`work-artifact/office-document.ts`、`task-artifact/store.ts`、`artifact-catalog/index.ts`、`frontend-design/output-tools.ts`、`source-skeleton.ts`、`source-project-generator.ts`，共 66 模块 / 179 内部边 / 0 环）。
3. **Slice W — 新扩展 CLI（M4-1～M4-4，100 文件）、服务端核心与路由、剩余运行时巨石、共享协议包与发布/持续集成（Continuous Integration，CI）脚本**：扫描 788 文件 / 199,896 行，实证 **26 项发现（P1 × 9、P2 × 17）** + 0 非流式 LLM 违规 + 1 个死生产文件（`orchestrator/agent-coordination-session-lifecycle.ts`）+ 4 处未使用导出 + 1 处动态导入环（`server/server.ts -> routes/app.ts -> server/server.ts`）+ **8 份 0 环拆解蓝图**（`scheduler/event-service.ts`、`engine/task-root-ingress-delivery.ts`、`server/routes/orchestrator.ts`、`session/index.ts`、`orchestrator/tools.ts`、`server/routes/global.ts`、`packages/transport-protocol/src/index.ts`、`packages/channel-config/src/index.ts`，共 31 新模块 / 0 环）。
4. **Slice X — Overlay 剩余巨石面板、Store/Service、交互产物视图、六大样式表、双语目录与全部 255 份可编辑测试文件**：扫描 1,025 文件 / 259,305 行，实证 **22 项发现（P0 × 2、P1 × 7、P2 × 13）** + **0 处残余违规用户界面（User Interface，UI）自动化测试**（全部 255 文件 / 1,501 测试块 / 4,048 断言均为纯非 UI 契约）+ 1 处未使用导出（`AgentActivityStack`）+ 6 条死层叠样式表（Cascading Style Sheets，CSS）选择器分支 + 8 组未使用双语翻译键（16 条目）+ **8 份 0 环 Overlay 拆解蓝图**（`ScheduledAutomationsPanel`、`TaskDirBar`、`WorkLedger`、`ProvidersPanel`、`TerminalPanel`、`store/conversation-agents.ts`、`RightDock`、`Conversation`，716 模块 / 5,156 边 / 0 环）。

**主代理独立源码复核（10/10 逐行实证）**：已直读 live 源码逐一核实全部最高危缺陷：
- [workspace-search.ts](file:///d:/myhexin-local/opencorvus/packages/overlay/src/services/workspace-search.ts#L138-L301)（`R7X-P0-01`：后端用 ripgrep 搜索，前端独立构造无 `u` 标志、`\\b`、`gm` 的 JS `RegExp` 执行全文件替换，导致 `cat 猫cat`、`😀` 代理对与 `x\nx` 吞换行损坏）；
- [contracts.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/worktree/contracts.ts#L192-L199)（`R7X-P0-02`：`WorktreeRemoveInput` 仅含 `directory`，缺少服务端签发的工作树物理轮次身份）；
- [office-document.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/work-artifact/office-document.ts#L3020-L3050)（`R7V-P1-01`：带格式数值单元格读取核验拿回读值本身作期望，且仅校类型与格式字符串不校数值相等）；
- [evidence.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/visual-qa/evidence.ts#L60-L78)（`R7V-P1-02`：以 `max_bytes: 1` 调用内联 UTF-8 读取核验可读性，遇中文/多字节首字必报 `utf8_chunk_budget_too_small`）；
- [orchestrator.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/server/routes/orchestrator.ts#L572-L669)（`R7W-P1-05`：缓冲期被省略推理事件立即推进 `liveCursor`，回放排空时将更早缓冲的可见文本静默丢弃）；
- [event-projection.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/scheduler/event-projection.ts#L564-L600)（`R7W-P1-06`：事件冷却期以最近一次 Fire 的租约获取时间计，包含因 `cooldown` 跳过的 Fire，导致连续触发永久饿死）；
- [agent.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/acp/agent.ts#L1204-L1216)（`R7U-P1-01`：代理客户端协议（Agent Client Protocol，ACP）会话初始化调用 `sdk.mcp.add` 永久污染项目级模型上下文协议（Model Context Protocol，MCP）配置）；
- [instance.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/project/instance.ts#L1623-L1639)（`R7U-P1-02`：权限续跑恢复先检查布尔再 `await import` 存在并发双跑，瞬时故障后又永久锁死重试）；
- [turn.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/cli/execution/turn.ts#L155-L173)（`R7W-P1-02`/`03`/`04`：无头模式收到完整关联 HTTP 回复后仍因 `!present && active` 死等生命周期流超时、丢弃服务端 `false` 中断回执、仅按根会话过滤委托交互）；
- [loop.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/loop.ts#L585-L625)（`R7W-P1-01`：结构化输出纠正与停止钩子续跑构造新 `extra` 覆盖原 `turnOptions`，静默丢弃 `maxSteps`/`appendSystemPrompt` 并重置步数计数）。

### 0.3 并行工作区保护边界

本轮严禁修改、覆盖、回滚或混入提交当前工作区活跃的 30 个并行代码/清单文件及并行目录：
- 代码并行：`packages/opencorvus/src/bun/index.ts`、`src/bus/index.ts`、`src/engine/{control-lease,describe,task-root-fact-store}.ts`、`src/protocol/delivery*.ts`、`src/session/{compaction,prompt/state}.ts`、`src/rsi/**`、`script/control-state-redundancy-check.ts`、`test/scheduler-task-root-message-schema.test.ts`、`packages/overlay/src/app/OverlayRoot.tsx`、`packages/overlay/src/components/App.tsx`、`packages/overlay/src/services/config.ts`、`packages/overlay/test/{mcp-service,pty-service,task-scope-filter}.test.ts`；
- 版本清单与产物并行：各包 `package.json`、`Cargo.toml`/`Cargo.lock`/`tauri.conf.json`、`script/video/**`、`specs/artifacts/**`、`specs/records/2026-12/2026-12-{15,19}-*.md`、`packages/opencorvus/.bun-cache/`、`.gitattributes`。

---

## 1. 首席架构裁决（第七轮核心原则）

1. **优先清除全部 P0 破坏性失配**：
   - 工作区搜索与替换必须统一由后端 ripgrep 引擎作为唯一匹配与替换规划权威（绑定文件修订、完整 Unicode/全字/行内边界与排除行），彻底淘汰前端双引擎 `RegExp` 重算；
   - 工作树删除必须像普通文件删除（Wave 33 `R6T-P0-01`）一样绑定后端签发的不透明物理轮次身份（`occurrenceID`），并在单条及批量删除边界校验防同名替换误删，且完整透出 `removed_with_preservation` 清理保留回执。
2. **同一事实唯一权威，杜绝跨层重解释**：
   - 单元格数值事实独立于显示格式、产物可读性由目录身份校验独立于文本解码、专家团出版商与产生物件同源校验当前作者、前端比对证据绑定真实比较清单、伪终端（Pseudoterminal，PTY）重连与项目目录切换显式区分失败/缺失/进行中状态；
   - 逻辑输入轮次与持久回执成为 CLI、HTTP 服务端、事件调度器、ACP 会话与停机恢复的统一权威，彻底消除续跑丢策略、缓冲排空丢可见增量、冷却期自推进饿死与停机为已终态任务伪造恢复入口等共享机制缺陷。
3. **无环模块化与零回归减法并进**：
   - 消除 Slice U 全部 4 组扩展依赖环与 Slice W `server/server.ts <-> routes/app.ts` 动态导入环；
   - 按 29 份编译器验证蓝图分波次无环拆解后端、共享包与 Overlay 巨石，清理已实证死文件、空目录、孤儿导出、死 CSS 选择器与未用双语键；
   - 严格遵守无 UI 自动化测试禁令，Overlay 改动全部通过非 UI 契约单测 + Node.js Playwright 有头可见 Chromium（`headless: false`）双语实页截图复核验收。

---

## 2. 六波次收敛实施方案（Waves 34–39）

### Wave 34 — P0 工作区替换与工作树实体身份、Overlay 核心状态/终端/记忆/搜索/无障碍加固与首批四大 Overlay 拆解（Slice X 上半 + 跨端 P0）

- **解决发现**：**P0 `R7X-P0-01`**、**P0 `R7X-P0-02`**、`R7X-P1-01`～`07`、`R7X-P2-01`～`13`（含删除 `AgentActivityStack`、6 条死 CSS 选择器分支与 8 组未使用双语翻译键），并无环拆分 `store/conversation-agents.ts`、`TaskDirBar.tsx`、`TerminalPanel.tsx`、`RightDock.tsx`。
- **精确改动**：
  1. **P0 工作区搜索/替换单源后端规划（`R7X-P0-01`, `R7X-P2-03`）**：在后端 `file/ripgrep.ts` 与 `server/routes/file.ts` 新增后端 ripgrep 替换规划接口（复用同一 ripgrep 匹配规则、行内边界、全字/正则/大小写/保留大小写/排除行与文件修订绑定，返回精确替换预览与写入载荷），重生成 SDK 与双语 API 文档；前端 `workspace-search.ts` 与 `WorkspaceSearchPanel.tsx` 直接消费该后端规划并给替换反馈绑定查询所有权。
  2. **P0 工作树物理轮次身份守卫与保留回执呈现（`R7X-P0-02`, `R7X-P1-01`）**：为 `ProjectWorktreeInfo` 与后端 `worktree/{contracts,project-api,removal}.ts`、`routes/{project,experimental}.ts` 签发并强制校验不透明 `occurrenceID`（单条与批量删除均校验，遇同路径替换为新工作树返回具名 409 冲突）；前端 `services/worktree.ts` 与 `TaskDirBar.tsx` 完整保留并双语展示 `removed_with_preservation` 清理保留细节。
  3. **Overlay 状态/恢复/本地化/减少动态/CSS 根治与首批 4 拆解（`R7X-P1-02`～`07`, `R7X-P2-01`～`13`）**：`services/workspace.ts` 统一目录切换与 Git 初始化前置/未完成水合续跑；`TerminalPanel.tsx` 显式区分 `found`/`confirmed_missing`/`exited`/`read_failed` 杜绝列表读错误建新 Shell，补齐 resize/rename/clipboard 错误回执、xterm 文本域双语无障碍名与共享主题配色/PDF 选区角色；`services/project-memory.ts` 补齐同作用域读写排序、`ContinuousGoalControl` 与 `MemoryContextPanel` 补齐取消信号；`store/conversation-agents.ts` 分离生命周期与 Part 内容新鲜度防止截断活文本覆盖完整水合；`Conversation.tsx` 欢迎建议按权威/目录/语言/模式统一归属、`QuickOpenDialog.tsx` 候选绑定来源目录；`services/sse.ts` 先结算已退役重连再写诊断；`ScheduledAutomationsPanel.tsx` 分离初始化与表单错误；补齐认证回退标签与卡片渲染错误双语化及统一本地化数值/货币格式化；统一减少动态偏好、`cmdk` 焦点环、弹窗排版与最小宽度样式所有权；删除 `AgentActivityStack`、6 条死 CSS 选择器与 8 组未使用翻译键；0 环拆解 `store/conversation-agents.ts`、`TaskDirBar.tsx`、`TerminalPanel.tsx`、`RightDock.tsx`。

#### Wave 34 实施补充与 Recall

- 核对 Slice X §2、§4、§7.3 和 §8、现行目录物理轮次与排版契约及全仓调用点。现有版本检查无法纠正客户端重匹配，路径确认无法覆盖捕获删除计划前的替换。复用文件读取、物理条目、写入锁与 Git 登记和目录准入，保持单一实现。无数据库格式变更。
- 搜索与规划共享 ripgrep 行匹配参数，规划在所读修订上取字节范围和引擎捕获展开，确认与写入消费同一份规划。按本次明确指定的 `POST /project/worktree/remove` 替换原项目删除路由，保留实验入口并同步创建回执、命令行与会话回滚。复核同名替换、保留回执、工作区与终端恢复、读写时序和四项拆分的依赖图。
- 本波不暂存、不提交、不推送，不改并行保护文件。运行指定非界面契约、路由、文档、类型、构建和拓扑检查。桌面视觉证据单独记录，自动化检查不替代实页复核。

### Wave 35 — Overlay 剩余四大巨石面板无环拆分与样式表冲突收敛（Slice X 下半）

- **解决发现**：Slice X §4.4 剩余冲突 CSS 声明（`automations.css`、`editor-review.css`、`markdown.css`、`activity.css`/`changes.css`）与 §7.3 剩余 4 座 Overlay 巨石拆解。
- **精确改动**：无环拆解 `ScheduledAutomationsPanel.tsx`（2,313 行）、`WorkLedger.tsx`（2,258 行）、`ProvidersPanel.tsx`（2,183 行）、`Conversation.tsx`（1,547 行），保持 0 环（全 `packages/overlay/src` 0 环 0 未解析导入）；收敛剩余冲突样式声明；完成隔离实页有头 Chromium 双语浅/深色视觉验收（覆盖全部 8 座拆解面板与 P0 搜索替换/终端/设置页）。

### Wave 36 — 核心平台基础设施、ACP/MCP/Instance/Permission/LSP/PTY/Snapshot/Storage 加固、4 依赖环消除与 7 座巨石无环拆分（Slice U）

- **解决发现**：`R7U-P1-01`～`09`、`R7U-P2-01`～`16`（含删除 `file/parcel-watcher-wrapper.d.ts`、2 处死 DB 分支、冗余路径包装、内部专用导出修饰符）、消除 4 组扩展依赖环与 7 座巨石 0 环拆分。
- **精确改动**：
  1. **会话/项目/权限所有权（`R7U-P1-01`～`03`, `R7U-P1-06`）**：ACP 会话提供 MCP 绑定会话级 `ScopedConnectionOwner` 不再调用 `sdk.mcp.add` 污染项目配置；ACP 事件流建立/重连时由 `durablePendingPermissionsForSession` 补水待审批权限；`Instance` 权限恢复改为同步发布可重试共享 Promise；`CacheEntry` 绑定不可变项目轮次身份，轮次替换时完整排空并重建条目。
  2. **配置/检查点/LSP/插件/MCP 生命周期（`R7U-P1-04`～`05`, `R7U-P1-07`～`09`, `R7U-P2-05`～`14`）**：`mcp/discovery.ts` 复用 `mcpConfigIdentity` 并按修订绑定导入，损坏忽略状态返回显式错误而非覆写空文件；`mcp/instance-state.ts` 聚合释放全部作用域与项目连接不因首个错误中断；`mcp/oauth.ts` 单快照计算认证与 `expires_in: 0`；`snapshot/checkpoint.ts` 接入跨进程会话锁与文件权限模式恢复；`lsp/manager.ts`/`client.ts` 按有效定义身份复用、统一工作区准入并保留关闭所有者与退出回执；`PluginCredentials.updateApiMetadata` 携带观察代次补丁、`Auth` 返回不可变快照、`plugin/index.ts` 服务初始化支持失败重试、修复 `packages/plugin/script/publish-package.ts` TS2862、声明式钩子源显式区分缺失/有效/失败；`pty/host.ts` 合并 attach 与重放游标边界；`file/index.ts` 透出 `Format.file` 警告；`sandbox/` 共享幂等关闭 Promise。
  3. **数据库事务/迁移契约、减法、消环与 7 巨石拆分（`R7U-P2-01`～`03`, `R7U-P2-15`～`16`）**：`storage/db.ts` 按真实事务深度判别顶层提交与嵌套 savepoint；冻结历史迁移 v3–5/7–8/14 SQL 字符串；移除 `engine.sql.ts` 已由迁移 13 删除的废弃索引声明；删除 `file/parcel-watcher-wrapper.d.ts` 与死分支/冗余包装；消除全部 4 组扩展循环依赖并按 Slice U §6 0 环拆解 `project/instance.ts`、`permission/authority.ts`、`file/index.ts`、`acp/agent.ts`、`project/project.ts`、`mcp/discovery.ts`、`storage/db.ts`（保留 2,608/2,608 公共导出）。

#### Wave 36 实施方案与 Recall

- 原始目标为 Slice U 报告 §2–6 的 9 项 P1、16 项 P2、4 组环及 7 个模块拆分。只做平台和插件，保留 Wave 34 文件替换语义，隔离并行修改。按本次要求不委托、不暂存、不提交、不推送，外部临时目录交付逐文件清单。
- 已查阅本方案 §0.3、§1、Wave 36、审计原文、当前权限和扩展架构、迁移注册表、入口、测试及包检查配置。全仓检索确认会话连接由 scoped owner 管理，权限恢复的初始化调用在 Instance，重试测试直接调用权限模块，发现导入有项目、全局和命令行入口。核对 §5.2 名称无外部调用，原生 watcher 资产仍参与打包，仅去除环境声明。索引和工作树差异较大，按实际文件与当前提交逐个核对，已有并行更改保持隔离。
- 生命周期风险来自项目轮次可原地变更、异步扫描先检查后发布、流断开缺失请求与清理首错中止。按项目轮次隔离缓存与扫描，按请求重读账本，按会话绑定连接，按资源保留退出证据。审查任务、使命及会话入口的审批、终态、并发、重启和跨项目路径，沿用原执行租约与终态裁决。配置身份使用完整定义，凭据写入以观察代次为准，钩子来源保留读取失败。
- 数据风险来自进程内锁、历史迁移引用当前声明、深度零上下文误用保存点，以及缓冲读取早于订阅。先捕获原 SQL（Structured Query Language，结构化查询语言）并分离历史与新库构建，再处理检查点锁及模式、事务提交效果和终端重放。依 §6 分离声明、策略、执行和组合边界，通过编译器核验含类型和字面量动态导入的拓扑及原导出，单列明确要求的内部裁剪。
- 验收包括原版 SQLite OCV2 v23 回放、路由、文档、软件开发工具包导入、控制租约、包及工作树模块拓扑、三个包类型检查、Wave 36 正向契约、插件和受影响后端套件。无界面、模型调用或发布变更。实际平台不支持的文件模式及独立进程行为以运行证据为准，未证实的结果不作通过结论。

### Wave 37 — 产物与视觉/前端引擎、内置专家团出版商权威、空目录清理与 6 座领域巨石无环拆分（Slice V）

- **解决发现**：`R7V-P1-01`～`08`、`R7V-P2-01`～`13`、删除孤儿导出 `controlFinalMessageText` 与 3 个遗留空目录（`frontend-research/`、`pipeline/`、`work/`）及 6 座领域巨石 0 环拆分。
- **精确改动**：
  1. **数值核验、可读性与出版商权威（`R7V-P1-01`～`02`, `R7V-P1-05`～`06`, `R7V-P2-07`）**：`office-document.ts` 保留原生未格式化数值并与计划独立比对；`artifact-catalog` 新增专用定位符身份核验操作替换 `visual-qa/{evidence,persist}.ts` 的 1 字节内联读取；补齐 7 个内置专家团出版商（覆盖 50 种类型化产物）的当前作者 `context.agent` 强制校验并重生成 `generated/expert-squad-payload.ts`；隔离 `tool/plugin-tool-host.ts` 当次发布语义来源避免混入同轮早期无关选择；统一 `compareTaskArtifactPathsByUTF8` 排序。
  2. **视觉 QA、前端复刻证据与浏览器运行时统一（`R7V-P1-03`～`04`, `R7V-P1-07`～`08`, `R7V-P2-01`～`06`, `R7V-P2-08`～`13`）**：将规范参考对齐需求透传至生产 `VisualQa` 调度上下文；预置视觉评分器直读 `visual_review` 与预览证据；视觉区域键统一保留 `(viewport, state, region)` 三元组；统一预览角色别名基数校验；`frontend-replica` 接入真实全量 PNG 光栅解码；`capture_frontend_visual_evidence` 绑定真实比较清单；对齐提取/骨架/工程生成的可见性与空捕获语义及单一数值视口契约；在 `browser/runtime/` 集中浏览器启动与失败分类策略、消除 `browser-use/worker-entry.ts` 伪造尺寸与 `mcp-app-settlement.ts` 从文本合成协议结果；将 `research/` 与 `frontend-design/` 状态工具的指令式 `next_required_update_calls` 改为结构化缺失事实；清理 `controlFinalMessageText`、`Global` 导入期副作用、对齐 `trace` 范围说明并移除 3 个空目录。
  3. **6 座领域巨石 0 环拆分**：按 Slice V §5 拆解 `work-artifact/office-document.ts`（13 模块）、`task-artifact/store.ts`（14 模块）、`artifact-catalog/index.ts`（10 模块）、`frontend-design/output-tools.ts`（9 模块）、`source-skeleton.ts`（9 模块）与 `source-project-generator.ts`（11 模块）。

### Wave 38 — 逻辑执行续跑、事件流与冷却调度、停机恢复、跨进程策略及 CLI M4 语义收敛（Slice W 上半）

- **解决发现**：`R7W-P1-01`～`09`、`R7W-P2-01`～`12`、`R7W-P2-17`。
- **精确改动**：
  1. **共享执行/续跑/事件流/冷却/停机机制根治（`R7W-P1-01`, `R7W-P1-05`～`09`, `R7W-P2-01`, `R7W-P2-07`, `R7W-P2-09`, `R7W-P2-17`）**：从原始已接受输入解析 `maxSteps`/`appendSystemPrompt` 并跨结构化输出与停止钩子续跑累计步数；`routes/orchestrator.ts` 用单一有序回放规约器保证缓冲期被省略事件不提前推进 `liveCursor` 吞噬可见文本；`routes/global.ts` 先注册监听器再发 connected 帧；全部 14 条 SSE 路由补齐 HTTP 406 声明并重生成 SDK/API 文档；`scheduler/event-projection.ts` 以最近合格执行回执而非被 `cooldown` 跳过的租约时间计算冷却；服务端会话配置变更在事务提交期校验跨进程活执行所有者；`engine/writer.ts` 与 `task-root-ingress-delivery.ts` 在停机交接事务内重验未解决可恢复前沿，不为已终态任务铸造恢复入口；统一提示/命令/收件箱/CLI 显示的会话执行身份；全局记忆容量锁定全局配置权威；`session/event-log.ts` 水合重绑续跑引用 ID。
  2. **CLI M4 操作可靠性与双语补齐（`R7W-P1-02`～`04`, `R7W-P2-02`～`06`, `R7W-P2-08`, `R7W-P2-10`～`12`）**：显式透传服务端中断结果（接受/已结算/轮次已变/传输失败）；无头模式复用服务端会话树发现委托子权限与提问；以关联持久 HTTP 回复为完成权威配以有界流排空；CLI 历史改用跨进程锁；正常退出先取消读取并恢复终端；服务端提供带操作 ID 的幂等工作树+会话创建；GitHub 摘要显式标明 `github-action` 作者、CLI 抄本与导出保留真实参与者作者；保留结构化验证 `error[]` 明细；CLI 运行态地址校验委托 `transport-protocol`；`mcp debug` 改用协议感知有界解码器；补齐全部 7 处 M4 双语缺失。

### Wave 39 — 动态环消除、死代码清理、发布/CI 契约对齐与 8 座核心巨石无环拆分（Slice W 下半）

- **解决发现**：`R7W-P2-13`～`16` 与 Slice W §5 全部 8 份 0 环拆解蓝图。
- **精确改动**：分离 `.github/workflows/build.yml` 草稿资产上传与完整桌面更新清单生成避免仅 CLI 成功时丢失草稿归档；在 `.github/workflows/test.yml` 接入被遗漏的 5 组非 UI 契约单测（`verify-release-identity`、`secret-scan`、`package-native-binary`、`packaged-task`、`channel-config`）；删除死文件 `orchestrator/agent-coordination-session-lifecycle.ts` 与 4 处验证未使用导出（`deleteEngineTask`、`TaskCreationResolutionSeed`、`ConversationTarget`、`supportedMatrixRows`）；抽取独立 OpenAPI 组装模块打破 `server/server.ts <-> routes/app.ts` 动态导入环；按 Slice W §5 0 环拆解 `scheduler/event-service.ts`、`engine/task-root-ingress-delivery.ts`、`server/routes/orchestrator.ts`、`session/index.ts`、`orchestrator/tools.ts`、`server/routes/global.ts`、`packages/transport-protocol/src/index.ts`（同步更新 `packages/sdk/js/script/build.ts` 路由策略读取）与 `packages/channel-config/src/index.ts`。

---

## 3. 实施与验收记录

（各波次完成并经主代理独立复核、沙箱外测试及真实双语视觉核查后逐项回填提交哈希与实测证据。）

### Wave 34 验收记录（2026-12-20，提交 `e193ceb12`）

- **交付范围（110 文件：修改 91 个源码/配置/样式/双语/生成 SDK 与 API 文档/测试及架构文件 + 本方案与两份 `specs/` 索引；新增 17 个含后端 `file/replace-plan.ts`、`test/wave34-workspace.test.ts` 与 Overlay `project-runtime/{model,controller,views}`、`right-dock/{model,controller,views}`、`terminal/{model,controller,views}`、`store/conversation-agents/{model,projection,controller}`、`utils/{motion,terminal-locale}.ts`、`test/wave34-overlay.test.ts`）**：
  - **P0 工作区替换单权威规划（`R7X-P0-01`, `R7X-P2-03`）**：新增后端 `file/replace-plan.ts` 与 `POST /file/replace-plan`，由后端 ripgrep 统一执行匹配与替换展开，彻底消除前端 `RegExp` 导致的 `cat 猫cat`、`😀`、`x\nx`、`alpha\nbeta` 跨引擎损坏。**主代理沙箱外实测捕得并根治一处真实生产版本缺陷**：本机 `ripgrep 14.1.0` 的 `--json --replace` 不输出 `submatches[].replacement`，已将 `Ripgrep.expandHost` 升级为跨 rg 13/14/15 统一的 `--json` + 128 位随机哨兵定界 `--only-matching --replace` 展开协议。
  - **P0 工作树物理轮次身份守卫与保留回执（`R7X-P0-02`, `R7X-P1-01`）**：为 `ProjectWorktreeInfo` 与后端 `worktree/` 签发并在 `POST /project/worktree/remove`、`DELETE /experimental/worktree` 强制校验 `occurrenceID`，遇同路径替换为新工作树返回 `409 WorktreeOccurrenceChangedError`；前端完整保留并展示 `removed_with_preservation` 清理保留回执。
  - **Overlay 状态/恢复/无障碍/CSS/死债务清理与首批 4 座 0 环拆解（`R7X-P1-02`～`07`, `R7X-P2-01`～`13`）**：修复目录切换与 Git 前置顺序、终端失败读列表不误建新 Shell（`found`/`confirmed_missing`/`exited`/`read_failed`）与 `aria-label` 双语本地化、项目记忆同作用域排序、Agent 活动与生命周期新鲜度分离、欢迎建议与快速打开作用域绑定、重连退役诊断顺序、自动化表单错误隔离、统一本地化数值/货币格式化、减少动态偏好与 `cmdk` 焦点环、弹窗排版与最小宽度冲突；清理 `AgentActivityStack`、6 条死 CSS 选择器与 8 组未使用双语键；0 环拆解 `store/conversation-agents`、`RightDock`、`TaskDirBar`、`TerminalPanel`。
- **主代理沙箱外独立复核与真实视觉验收证据**：
  - 全量契约与构建门禁全绿：`api:routes-check`（50 文件、14 流）、`docs:check`（469 ops、28 groups）、`check:sdk-imports`、`check:control-lease-owners`（20 所有者、23 获取点）、`check:architecture-index`（21 篇活链）、`check:package-topology`（10 包）、`check:module-topology --working-tree`（**1,582 模块、9,013 边、0 环**）、`check:css-tokens`（14,014 引用、272 无环 token）、`check:i18n`（2 语言、5,303 键对称）、`vite build`、`check:renderer-surface`、四包 `typecheck`（`transport-protocol`、`opencorvus`、`sdk/js`、`overlay` 全部 0 诊断）、Overlay 模块图 **704 模块、4,479 边、0 环**。
  - 沙箱外非 UI 契约回归测试全绿：后端 `wave34-workspace`（**2/2**，实机 `ripgrep 14.1.0` 全 9 组边界 + 409 冲突 + 保留回执）、`wave16-worktree-capsule-checks`（**12/12**，已同步新 `occurrenceID` 契约）、`project-directory-and-worktree-gc`（**60/60**）、`project-directory-exact-occurrence`、`cli/m4-workflows`、`server/worktree-read-identity` 全通过；Overlay 13 套件（`--conditions=browser`）**130/130 通过**（含 `wave34-overlay`、`workspace-search-service`、`worktree-authority`、`conversation-agent-live-activity` 等）。
  - **Node.js Playwright 有头可见 Chromium（`headless: false`，1480×920@2x）双语实页视觉复核**：逐张经 `read_file` 人工审阅 `en-US` 浅色与 `zh-CN` 深色共 **15 张高清实页截图**（首页与项目栏、`RightDock` 工具启动器、`WorkspaceSearchPanel` 实搜 `cat 猫cat`、`QuickOpenDialog`、`TerminalPanel` 实跑 PowerShell 并实测 `textarea.xterm-helper-textarea` 双语无障碍名 `"Terminal input"` / `"终端输入"`、`CommandPalette` 焦点环、`ProvidersPanel`、`ScheduledAutomationsPanel`、`MemoryContextPanel`），双语对称、0 `pageErrors`。

### Wave 35 验收记录（2026-12-20，提交 `b1d49e127`）

- **交付范围（22 文件：修改 4 座 Overlay 巨石入口 + 5 份样式表 `automations.css`/`editor-review.css`/`markdown.css`/`activity.css`/`changes.css` + 本方案；新增 12 个模块含 `conversation/{model,controller,views}`、`work-ledger/{model,controller,views}`、`settings/providers/{model,controller,views}`、`settings/scheduled-automations/{model,controller,views}`）**：
  - 按 Slice X §7.3 完成剩余 4 座 Overlay 巨石面板无环拆解（保留全部公共导出与 Wave 34 行为修复），并收敛 5 处冲突/重复 CSS 声明（表单网格对齐、Git hunk 粘性标题、`blockquote` 重复声明、文件变更 flex 布局）。
- **主代理独立复核与真实视觉验收证据**：
  - 静态、构建与拓扑全绿：`check:css-tokens`（13,998 引用、272 无环 token、60 样式表、689 TS/TSX 文件）、`check:i18n`（2 语言、5,303 键对称）、`packages/overlay` `typecheck`（0 诊断）、`vite build`、`check:renderer-surface`、Overlay 模块图 **716 模块、4,556 边、0 环、0 未解析导入**。
  - 非 UI 契约回归测试（`--conditions=browser`）：12 套件 **113 pass、0 fail、311 expect() 断言**（覆盖 `scheduled-automations`、`work-ledger-*`、`provider-*`、`history-composer-isolation`、`wave34-overlay`）。
  - **Node.js Playwright 有头可见 Chromium（`headless: false`，1480×920@2x）双语实页视觉复核**：逐张经 `read_file` 人工审阅 `en-US` 浅色与 `zh-CN` 深色共 **7 张高清实页截图**（`WorkLedger` + `Conversation`、`ProvidersPanel`、`ScheduledAutomationsPanel` 列表与新建定时任务双栏表单），排版清晰、双语对称、全流程 **0 console errors、0 page errors、0 HTTP ≥ 400 响应**。

### Wave 36 验收记录（2026-12-20，提交 `f6174a6a2`）

- **交付范围（99 文件：修改 67 个含 `acp/`、`auth/`、`file/`、`hooks/`、`lsp/`、`mcp/`、`permission/`、`plugin/`、`project/`、`pty/`、`sandbox/`、`snapshot/`、`storage/`、`engine/engine.sql.ts`、`trace/index.ts`、`packages/plugin/`、`packages/transport-protocol/`、同步 `packages/sdk/` 与 `control-lease-owners.ts` + 本方案；新增 31 个含 `acp/agent-{content,events,options,usage}.ts`、`file/{contracts,indexing,paths,read}.ts`、`hooks/dispatch.ts`、`mcp/discovery-{candidate,contracts,sources,state}.ts`、`permission/authority-{contracts,effects,execution,ledger,policy}.ts`、`plugin/physical-provider-hooks.ts`、`project/{independent-project-identity,project-contracts,project-identity,project-registry}.ts`、`storage/{db-errors,db-integrity,db-pragmas,db-types}.ts`、`storage/migrations/platform-history-v3-v14.ts`、`packages/plugin/src/serialize-locator.ts`、`packages/plugin/tsconfig.publish.json`、`test/wave36-platform-infrastructure.test.ts`；删除死声明 `packages/opencorvus/src/file/parcel-watcher-wrapper.d.ts`）**：
  - **7 项 P1 + 16 项 P2 全量落地**：ACP 会话级 `ScopedConnectionOwner` 取代 `sdk.mcp.add` 污染项目配置 + 重连待审批权限补水；MCP 发现复用规范 `mcpConfigIdentity` 并修订绑定导入、聚合释放多资源、单快照认证（含 `expires_in: 0`）与损坏忽略状态报错；跨进程文件检查点锁与 POSIX 模式恢复；LSP 按完整定义复用、工作区准入与退出回执保留；插件凭据代次补丁、`Auth` 不可变观察快照、服务注册失败可重试、修复 `publish-package.ts` TS2862 与声明式钩子配置显式失败策略；`storage/db.ts` 深度 0 事务顶层提交、冻结 v3–5/7–8/14 历史迁移 SQL、移除 `engine.sql.ts` 废弃索引；PTY attach 原子重放游标与截断信息、编辑写入透出 `Format.file` 警告、`sandbox/` 共享幂等关闭 Promise、删除 `parcel-watcher-wrapper.d.ts` 与死分支/内部导出修饰符。
  - **3 组扩展环消除与 6 座巨石无环拆分**：无环拆解 `permission/authority.ts`、`file/index.ts`、`acp/agent.ts`、`project/project.ts`、`mcp/discovery.ts`、`storage/db.ts`（保留全部公共导出）。
- **主代理沙箱外独立复核与验证证据**：
  - 全量 8 项仓库门禁通过：`check:database-migrations`（OCV2 v23 内存 SQLite 回放完全匹配 `SCHEMA_DDL`）、`api:routes-check`（50 文件、14 流）、`docs:check`（469 ops、28 groups）、`check:sdk-imports`、`check:control-lease-owners`（21 所有者、23 获取点）、`check:architecture-index`（21 篇活链）、`check:package-topology`（10 包）、`check:module-topology --working-tree`（**1,610 模块、9,142 运行时边、0 环、11 clean imports 全通**）。
  - 四包 `typecheck`（`plugin`、`transport-protocol`、`opencorvus`、`sdk/js`）及 `packages/plugin/tsconfig.publish.json`：全部 0 诊断。
  - 沙箱外回归单测：`packages/plugin` **41/41**、`packages/transport-protocol` 全通过、`packages/opencorvus` 5 大基础设施套件（`--isolate`）**85 pass、0 fail、450 expect() 断言**（`wave36-platform-infrastructure` **13/13**、`acp-prompt-terminal` 全绿、`auth-config-read-authority` **7/7**、`permission-continuation-recovery` **8/8**、`storage/schema-contract` **14/14**）。
- **诚实顺延与平台边界说明**：因 `packages/opencorvus/src/project/instance.ts` 存在并行任务活跃未提交编辑（行 806 `callerLease.serving`），按工作区安全红线严格保持该文件未改动；依赖该文件的 2 项 P1（`R7U-P1-02`、`R7U-P1-06`）、`project/instance.ts` 拆分及涉及 `instance.ts` 的 1 组 Slice U 扩展环明确顺延至并行任务合入后落地（已保留通过隔离验证 15/15 0 环的参考补丁）。Windows 宿主下 POSIX 可执行权限位恢复逻辑由单测覆盖，原生 POSIX 文件系统实跑留待 Linux/macOS CI。

### Wave 37 验收记录（2026-12-20，提交 `251b3f0d6`）

- **交付范围（152 文件：修改 83 个含 7 大内置专家团出版商 `commercial-legal`/`data-analysis`/`hr-operations`/`omnichannel-distribution`/`sales-strategy`/`tax-compliance`/`viral-content`、`frontend-replica` 骨架与工程生成器、同步 `generated/expert-squad-payload.ts`、`work-artifact/`、`task-artifact/store.ts`、`artifact-catalog/index.ts`、`visual-qa/`、`frontend-design/`、`browser/`、`browser-preview/`、`browser-use/`、`interactive-artifact/mcp-app-settlement.ts`、`metrics/executor.ts`、`acceptance/visual-feedback-verification.ts`、`tool/{metric-evaluation-host,plugin-tool-host}.ts`、`orchestrator/{tools,visual-qa-stage}.ts`、`agent/dispatch-adapter-input.ts`、`research/output-tools.ts`、`control/message.ts`、`global/index.ts`、`trace/index.ts`、`packages/plugin/src/{artifact-catalog,metric-evaluation,webpage-evidence}.ts` 及 22 份测试与夹具 + 本方案；新增 68 个含 66 个 0 环领域拆分模块、`browser/runtime/sidecar-policy.ts` 及 `test/wave37-artifacts-visual-squads.test.ts`；删除 3 个已迁出遗留空目录 `src/{frontend-research,pipeline,work}`）**：
  - **8 项 P1 根因修复全量落地（`R7V-P1-01`～`08`）**：`office-document` 独立保留并核验原生未格式化数值（不以显示文本作期望）；`artifact-catalog` 新增专用定位符身份校验操作替代 `visual-qa/{evidence,persist}.ts` 的 1 字节 UTF-8 内联读，彻底修复中文/多字节首字产物校验；规范参考对齐需求透传至生产 `VisualQa` 调度上下文；预置视觉评分器直读规范 `visual_review` 与预览证据；7 个内置专家团出版商（50 种类型化产物）统一强制校验 `context.agent` 当前作者并重生成 `generated/expert-squad-payload.ts`；`plugin-tool-host.ts` 严格隔离单次发布语义来源；`frontend-replica` 接入全量 PNG 光栅解码；`capture_frontend_visual_evidence` 绑定真实比较清单与裁剪尺寸。
  - **13 项 P2 收敛、死债务清理与 6 座领域巨石 0 环拆分（`R7V-P2-01`～`13`）**：视觉区域键统一 `(viewport, state, region)` 三元组；统一预览角色别名基数、单源数值视口契约与可见性/空捕获语义；在 `browser/runtime/sidecar-policy.ts` 集中浏览器启动与失败分类、消除 `browser-use/worker-entry.ts` 伪造尺寸与 `mcp-app-settlement.ts` 从文本合成协议结果；将 `research/` 与 `frontend-design/` 缺失状态改为结构化缺失事实；统一 `compareTaskArtifactPathsByUTF8` 排序；移除孤儿导出 `controlFinalMessageText`、`Global` 导入期副作用、对齐 `trace` 范围说明并删除 3 个遗留空目录；0 环拆解 `work-artifact/office-document.ts`（13 模块）、`task-artifact/store.ts`（14 模块）、`artifact-catalog/index.ts`（10 模块）、`frontend-design/output-tools.ts`（9 模块）、`source-skeleton.ts`（9 模块）与 `source-project-generator.ts`（11 模块），共 66 模块 / 183 内部边 / 0 环。
- **主代理沙箱外独立复核与验证证据**：
  - 静态与类型门禁全绿：`check:expert-squad-types`（`tsc -p expert-squads/tsconfig.json` 0 错误）、`packages/plugin` `typecheck`（0 诊断）、`packages/opencorvus` `typecheck`（0 诊断）、`check:control-lease-owners`、`check:module-topology`（工作树 **1,658 模块、9,398 运行时边、0 环**）、`expert-squad-payload-sync` 重新渲染一致。
  - 沙箱外全量非 UI 契约与专家团回归单测：`packages/plugin` **41/41**（232 断言）；`packages/opencorvus` **21 组核心套件（`--isolate`）205 pass、0 fail、1,082 expect() 断言**（含 `wave37-artifacts-visual-squads` **60/60**、`metrics-evidence-runtime`、`stage-tool-materializer`、`conversation-artifact-read`、`browser-preview`、`browser-use`、`frontend-visual-sidecar`、`research-runtime`、`visual-qa`、`work-artifact` 4 大原生 Office/资格/源码套件，以及全部 8 个内置专家团包契约测试）。
  - **验收边界说明**：本次未覆盖全部 119 个内置专家团全量集成回归及交互式网页视觉人工核查。

### Wave 38 验收记录（2026-12-20，提交 `ba3f276ee`）

- **交付范围（70 文件：修改 68 个含 `session/{loop,processor,completed-reply,command-exec,event-log,inbox-admission,index,wake}.ts`、`runtime/agent-loop.ts`、`chat/identity.ts`、`scheduler/{event-projection,event-service}.ts`、`engine/{writer,task-root-ingress-delivery}.ts`、`memory/global-user-memory.ts`、`server/{error-handler,sse}.ts`、14 条服务端路由含 `routes/{app,browser,global,interactive-artifact,orchestrator,panel,pty,rsi,work-ledger}.ts` 与 `routes/session/{events,execution,inbox,lifecycle,query}.ts`、`cli/` 22 个执行/交互/命令/输出/网络模块、同步 `packages/sdk/openapi.json`、`packages/sdk/js/src/gen/{sdk,types}.gen.ts`、中英 `api.mdx` 与 `render-api-md.ts`、6 个回归测试与夹具 + 本方案；新增 `packages/opencorvus/test/wave38-cli-execution-events-recovery.test.ts`）**：
  - **9 项 P1 共享机制与 CLI M4 根因治理全量落地（`R7W-P1-01`～`09`）**：从原始已接受输入解析 `maxSteps`/`appendSystemPrompt` 并跨结构化输出纠正与停止钩子续跑累计步数；CLI 显式区分并呈现服务端中断回执（`accepted`/`already_settled`/`occurrence_changed`/`transport_failed`）；无头模式统一经服务端会话树发现委托子权限与提问并精准退出；以关联持久 HTTP 回复与已接受输入谱系为完成权威配以有界流排空；`routes/orchestrator.ts` 用单一有序回放规约器杜绝省略推理增量提前推进 `liveCursor` 吞噬缓冲可见文本；`scheduler/event-projection.ts` 按最近合格执行回执而非 `cooldown` 跳过租约时间计算冷却，根治周期事件永久饿死；会话安全策略切换在事务提交期校验跨进程活执行所有者；停机交接事务重验可恢复前沿，不为已终态任务伪造恢复入口；统一 Chat/Work 侧栏命名命令与会话执行身份。
  - **13 项 P2 契约与双语收敛全量落地（`R7W-P2-01`～`12`, `R7W-P2-17`）**：`routes/global.ts` 先订阅再发 `connected` 帧；全部 14 条 SSE 路由声明 HTTP 406 并同步 SDK/双语 API 文档；CLI 历史改用跨进程原子锁；退出前取消读取并恢复终端；新增带项目请求 ID 的 `POST /session/provision` 幂等新工作树会话创建；GitHub 摘要显式标明 `github-action` 作者、CLI 抄本与导出保留真实参与者；全局记忆容量锁定全局配置权威；验证错误保留嵌套 `error[]` 明细；CLI 运行态地址校验委托 `transport-protocol`；`mcp debug` 改用协议感知有界解码器；补齐 7 处 CLI M4 双语缺失；导入续跑日志重绑续跑引用 ID。
- **主代理沙箱外独立复核与验证证据**：
  - 全量 7 项仓库门禁全绿：`api:routes-check`（50 文件、14 流）、`docs:check`（470 ops、28 groups）、`check:sdk-imports`（`OpenCorvusClient`）、`check:control-lease-owners`（21 所有者、23 获取点）、`check:architecture-index`（21 篇活链）、`check:package-topology`（10 包）、`check:module-topology`（工作树 **1,658 模块、9,398 运行时边、0 环、11 clean imports 全通**）。
  - 三包 `typecheck`（`sdk/js`、`opencorvus`、`overlay`）：全部 0 诊断。
  - 沙箱外 7 大核心后端与 CLI 套件（`--isolate`）：**73 pass、0 fail、502 expect() 断言**（`wave38-cli-execution-events-recovery` **20/20**、`cli/attach` **9/9**、`cli/execution-contract` **10/10**、`cli/m4-workflows` **9/9**、`cli/headless` **16/16**、`event-current-frontier` **6/6**、`process-shutdown-task-lifecycle` **3/3**）。
  - **并发隔离说明**：提交前检出并行会话在磁盘上未提交的 `HabitGuard` 增量触及 `session/loop.ts` 并渗入生成的 `openapi.json`/`types.gen.ts`；已通过隔离索引精准仅入库纯净 Wave 38 对象（零 `HabitGuard` 泄漏）同时完整保留工作树上的并行文件。交互终端视觉外观未做有头页面渲染验证。

### Wave 39 验收记录（2026-12-20，提交 `fa954cb22` 与发布拓扑收敛跟进提交）

- **交付范围（59 文件 + `.github/workflows/build.yml` 单一规范上传边界收敛：修改 24 个含 `.github/workflows/{build,test}.yml`、`script/{stage-release-upload-assets,desktop-update-manifest,generate-desktop-update-manifest,package-binary-matrix}.ts` 及 3 份发布测试、`packages/opencorvus/script/check/{control-lease-owners,module-topology}.ts`、`packages/sdk/js/script/build.ts`、`packages/transport-protocol/src/index.ts`、`packages/channel-config/src/index.ts`、`packages/opencorvus/src/{engine/{task,task-creation-facts,task-root-ingress-delivery},orchestrator/tools,scheduler/event-service,server/{server,routes/{app,global,orchestrator}},session/index}.ts` + 本方案；新增 33 个含 `server/openapi.ts`、31 个 0 环拆分模块及 `test/wave39-ci-cycles-splits.test.ts`；删除死生产文件 `packages/opencorvus/src/orchestrator/agent-coordination-session-lifecycle.ts`）**：
  - **发布与持续集成契约对齐（`R7W-P2-13`, `R7W-P2-14`）**：在 `.github/workflows/build.yml` 先执行矩阵完整性判定、仅当 `MATRIX_COMPLETE=true` 时才校验完整资产并生成 `latest.json`/`SHA256SUMS`，并收敛至唯一的规范 `gh release upload "v${VERSION}"` 权限边界（通过 `check-release-mutation-topology` 5 项规范权限校验），既确保仅 CLI 或部分桌面构建成功时草稿归档不丢失，又保持正式桌面更新清单完整性门槛严格；在 `.github/workflows/test.yml` 接入此前遗漏的 5 组非 UI 合约单测（`verify-release-identity`、`secret-scan`、`package-native-binary`、`packaged-task`、`channel-config/native-docs`）。
  - **动态环消除与死债务清理（`R7W-P2-15`, `R7W-P2-16`）**：抽取独立 `server/openapi.ts` 消除 `server/server.ts <-> server/routes/app.ts` 动态导入环并在 `module-topology.ts` 增设服务端字面动态导入 0 环守卫；删除死生产文件 `orchestrator/agent-coordination-session-lifecycle.ts` 及 4 处验证未使用导出（`deleteEngineTask`、`TaskCreationResolutionSeed`、`ConversationTarget`、`supportedMatrixRows`）。
  - **全部 8 座核心运行时/路由/共享包巨石 0 环拆解（Slice W §5 W-01～W-08）**：完整保留 Wave 37/38 全部行为修复、公共导出及 1,448 条路由注册顺序，无环拆解 `scheduler/event-service.ts`、`engine/task-root-ingress-delivery.ts`、`server/routes/orchestrator.ts`、`session/index.ts`、`orchestrator/tools.ts`、`server/routes/global.ts`、`packages/transport-protocol/src/index.ts`（同步更新 `packages/sdk/js/script/build.ts` 指向 `packages/transport-protocol/src/route-policy.ts`）与 `packages/channel-config/src/index.ts`。
- **主代理沙箱外独立复核与验证证据**：
  - 全量 7 项仓库门禁全绿：`api:routes-check`（58 文件、14 流）、`docs:check`（470 ops、28 groups）、`check:sdk-imports`（`OpenCorvusClient`）、`check:control-lease-owners`（21 所有者、23 获取点）、`check:architecture-index`（21 篇活链）、`check:package-topology`（10 包）、`check:module-topology`（工作树 **1,680 模块、9,536 运行时边、0 静态环、0 服务端动态导入环、11 clean imports 全通**）。
  - 四包 `typecheck`（`transport-protocol`、`channel-config`、`sdk/js`、`opencorvus`）：全部 0 诊断。
  - 沙箱外全量根脚本与共享包单测（18 组套件，含全部 5 组新接入 CI 套件及完整 `secret-scan` 25 用例）：**222 pass、0 fail、1,832 expect() 断言**。
  - 沙箱外后端 4 大核心回归套件（`--isolate`）：**35 pass、0 fail、119 expect() 断言**（`wave39-ci-cycles-splits` **6/6**、`wave38-cli-execution-events-recovery` **20/20**、`event-current-frontier` **6/6**、`process-shutdown-task-lifecycle` **3/3**）。
