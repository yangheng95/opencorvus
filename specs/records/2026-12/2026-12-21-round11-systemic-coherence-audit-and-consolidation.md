# OpenCorvus 第十一轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 60–66）

## Recall（原始要求、硬约束与全量四路审计证据基线）

### 1. 用户原始要求
- 用户要求持续指挥 Astra（基于 `codex exec -m gpt-6.3-astra -c model_reasoning_effort="xhigh"`）调查 OpenCorvus 项目中由早期无人值守开发遗留的破碎感、矛盾感与历史技术债，并由主架构师结合架构知识逐项裁决、分波次实施优化、完成真实运行路径与人工视觉复核后交付高质量完整项目。

### 2. 硬约束与不可退让基线（截至 `591ed8a8c`）
- **零循环依赖与拓扑门禁**：`packages/opencorvus` 生产图保持 **0 静态循环、0 动态循环、0 组合强连通分量（Strongly Connected Component，SCC）循环**（`module-topology.ts` 已在持续集成（Continuous Integration，CI）中硬门禁，11/11 冷启动导入干净）；`packages/overlay` 保持 **0 静态/动态/组合循环**、**0 严格未使用绑定（`transport-protocol` 与 `overlay` 均启用 `noUnusedLocals` 与 `noUnusedParameters`）**；工作区包间依赖（`check:package-topology`）保持 **0 循环**。
- **零死代码与零抑制**：全仓 9 个工作区 Knip `check:dead-code` 保持 **0 发现**；全仓活跃代码消除最后 2 处生成型 `// @ts-nocheck` 抑制指令，使活跃源码与生成模板均达 **0 TypeScript 抑制指令**；全仓驱动 `packages/opencorvus`、`packages/plugin`、`packages/overlay`（含测试与夹具）及 `expert-squads/builtin` 达到 **0 显式 `any`**。
- **单一事实来源与纯流式约束**：禁止新增 fallback（后备路径）、旧协议兼容层、双读写、影子状态、平行配置和过渡实现；所有大语言模型（Large Language Model，LLM）调用必须流式（本轮已核验 **0 非流式调用**）；不得使用 host（宿主）端流程门或状态机替代提示词与真实数据流。
- **前端样式、双语与无障碍约束**：全仓 287 个全局层叠样式表（Cascading Style Sheets，CSS）令牌无环；桌面端界面严格覆盖 `en-US` 与 `zh-CN` 全量文案及响应式语言切换；严格遵循网页内容无障碍指南（Web Content Accessibility Guidelines，WCAG）AA 级文本对比度 ≥ 4.5:1（修复 Diff 评论 `+` 按钮 `1.0000:1` 碰撞与次级语义对）；严禁新增、修改或运行任何用户界面（User Interface，UI）自动化测试，所有前端改动必须启动真实开发服务并通过可见桌面浏览器（`headless: false`）双语多主题截图人工目视验收。
- **共享工作区与 Git 安全**：严格遵守 `.husky/reference-transaction` 与 `AGENTS.md` 第六节，使用精确路径 `git commit --only -- <owned paths>` 同步更新 `HEAD` 与默认暂存区；禁止 `git reset`、`git clean`、`git rebase`、`git push --force`、`--no-verify`；不触碰已交付的数据库迁移历史文件及无关工作区文件。

### 3. 四路只读 Astra 深度审计证据汇总

| 审计切片 | 审计范围与基线 | 确认发现统计 | 经主控逐行源码核实的 P0（阻断级）根因证据 | 结构拆分与类型清零基线 |
|---|---|---|---|---|
| **Slice AK** | 后端工具、执行沙箱（Execution Capsule）、模型上下文协议（Model Context Protocol，MCP）、语言服务器协议（Language Server Protocol，LSP）、伪终端（Pseudo-Terminal，PTY）、Worktree、浏览器预览、文件系统、快照、格式化、附件存储与会话投影（`11d191638`） | **2 P0、12 P1、7 P2**（共 21 项）+ 1 处测试环境根因修复 | **`R11AK-P0-01`**：`tool/file-mutations.ts:127-210` 在 `replace()`/`create()` 将暂存文件重命名或写入目标路径**之后**才注册回滚日志，发布后快照校验失败会导致新字节已落盘却脱离回滚收据。<br>**`R11AK-P0-02`**：`execution-capsule/file-broker.ts:86-111` 对每个流分块独立调用 `chunk.toString()`，跨分块拆分的多字节 UTF-8（Unicode Transformation Format - 8-bit）字符会被静默破坏为 `\uFFFD` 且通过 `JSON.parse()`。 | **92 个显式 `any` → 0**；**5 个零组合环拆分蓝图**（+8 模块，0/0/0 环）；修复 `engine-git-batched-transaction.test.ts` 对不可变 ECMAScript 模块（ECMAScript Module，ESM）命名空间 `Worktree` 赋值报错。 |
| **Slice AL** | 长周期编排（Scheduler、Mission、Continuous Goal、Memory、Workbench、Task/Work/Catalog Artifact 管道）与扩展生态（Plugin、Hooks、Skill、Expert Squad 引擎、各阶段子系统、Config/Auth/Panel、`orchestrator/tools.ts`、`engine/model.ts`）（`8475e82f6`） | **1 P0、8 P1、8 P2**（共 17 项） | **`R11AL-P0-01`**：`engine/host-recovery.ts:267-315` 仅发现已启动 Task、待处理调度消息与 Mission 恢复候选，遗漏了 `scheduler/event-projection.ts:322-356` 已实现的 `unresolvedEventProjectPageInTransaction`，导致仅有待处理或 `retry_wait` Event Fire（事件触发）的项目在服务重启或空闲驱逐后失去自主恢复入口。 | 后端 + Plugin 软件开发工具包（Software Development Kit，SDK）剩余 **209 个显式 `any` → 0**；**5 个零组合环拆分蓝图**（+7 模块，113/113 导出保留，0/0/0 环，Knip 0 发现）。 |
| **Slice AM** | 全量 **122 个内置专家团**（根目录 `expert-squads/builtin/` 119 个 + 后端 `packages/opencorvus/src/expert-squad/builtin/` 3 个，确认零 ID 冲突、非影子双源；707 个提示词、135 个技能、12 个可执行工具、50 个 TypeScript 文件、1,855 个包文件）（`11d191638`） | **1 P0、8 P1、6 P2**（共 15 项） | **`R11AM-P0-01`**：`frontend-replica/lib/frontend-replica/source-context/context.ts:349-363` 复制了完整 `assets/manifest.json`，却仅拷贝 `assets/svg/` 与 `assets/images/`，丢弃 `css`、`script`、`data-uri`、`large-attribute`、`large-text` 5 类编译资源，且 `artifact-set.ts:131-157` 缺失 `.js` 媒体类型映射，导致 `compiled-assets.ts:38-70` 必然因文件缺失失败。 | 移除全仓最后 **2 处活跃生成型 `// @ts-nocheck`**（`jsx-renderer.ts:53,163`）；修复生成区域元数据空/低复杂度编译报错；修复 `evidence-integrity.ts:139-149` 4 处严格索引告警。 |
| **Slice AN** | Overlay 前端剩余全部子系统、266 个源码显式 `any` + 37 个测试显式 `any`、24 个 >900 行 TypeScript/TSX 模块、6 个 >900 行 CSS 单体、对比度与无障碍、输入法组合（Input Method Editor，IME）与 3 处过时样式注释（`11d191638`） | **1 P0、13 P1、9 P2**（共 23 项） | **`R11AN-P0-01`**：`packages/overlay/src/components/MailboxPanel.tsx:442-465` 与 `services/mailbox.ts:52-62` 在等待用户确认对话框**之后**才捕获应用程序编程接口（Application Programming Interface，API）权威，连接切换时会对新服务实例删除旧消息标识。 | **266 源码 + 37 测试显式 `any` → 0**；**24 个零环零未使用 TS/TSX 拆分**；**6 个 958 节点级联等价 CSS 拆分**；修复 Diff `+` 按钮 **1.0000:1** 不可见对比度并扩展对比度门禁。 |

---

## 主架构师裁决与分波次实施方案（Waves 60–66）

按“100% 文件归属互斥、并行成对推进、每波独立沙箱外验证与原子精确路径提交”的原则编排 7 个波次：

### Wave 60 — Slice AK：后端核心执行、沙箱、MCP、存储、会话投影、92 处 `any` 清零与 5 项零环拆分
- **文件边界**：`packages/opencorvus/src/{tool,execution-capsule,mcp,browser-use,conversation,storage,project,format,lsp,snapshot,file,util/log.ts,engine/repository-tree.ts}` 及对应非 UI 单元测试（与 Wave 61 完全互斥）。
- **核心裁决与改造**：
  1. **`R11AK-P0-01`（P0）**：在 `tool/file-mutations.ts` 的 `replace()`/`create()`/`remove()` 落地“发布前预登记日志 + 发布后校验与补偿回滚”协议，确保任何发布后读取/状态校验异常都能按原版本补偿或产出明确的 `FileRollbackError` 部分恢复收据。
  2. **`R11AK-P0-02`（P0）**：在 `execution-capsule/file-broker.ts` 的 `collectFileFrames()` 与 `collect()` 中改为单实例流式 `StringDecoder("utf8")`，流结束时统一 `decoder.end()`，彻底杜绝跨分块多字节 UTF-8 静默损坏。
  3. **`R11AK-P1-01..12`**：修复格式化后修订同步（`file-mutations.ts`、`format/index.ts`、`write/edit/apply_patch`）；修复 `mcp/stdio-transport.ts` 启动中并发 `close()` 泄漏与背压 `stdin` 关闭永久挂起；补齐 `mcp/connection-factory.ts` 本地连接 `AbortSignal`；补齐 `tool/dispatcher.ts`/`tool/surface-resolver.ts`/`mcp/materialize.ts`/`storage/attachment-store.ts` 取消信号与 `Promise.allSettled` 清理收敛；修复 `browser-use/runtime-host.ts` 与 `worker-entry.cast.ts` 录屏启动中止清理及全局销毁错误吞没；统一 `conversation/turn-artifacts.ts` Mission 历史/尾部归属算法并补齐 Habit Guard `advisory`/`exhausted` 数据库可见性判断；将 `execution-capsule/oci-task-container.ts` 原生 `spawn` 迁移至叶子原语 `spawnHostCommand`（`shell/process-supervisor/spawn.ts`）与 `disposeAndWaitForExit`（`shell/process-supervisor/settlement.ts`）以维持 **0/0/0 环**；为 `project/vcs.ts` 多项弃改返回部分执行与恢复收据。
  4. **`R11AK-P2-01..07`**：MCP OAuth 吊销类型化错误、拒绝不可 JSON 序列化脚本顶层参数、脚本日志/远程过程调用（Remote Procedure Call，RPC）生产侧限额、统一 LSP 超时/取消收敛、`format/process.ts` 接入 `maxOutputBytes`、`attachment-store.ts` 保留扫描改用 `Database.readSnapshot()`、删除 6 处确证未使用声明（保留 `tool/delegate-agent.ts:506` 的 `using` 资源预留）。
  5. **测试根因修复**：在 `engine/repository-tree.ts` 提供作用域限定的类型化故障注入接缝，在不破坏不可变 `Worktree` ESM 命名空间的前提下彻底修复 `test/engine-git-batched-transaction.test.ts` 的只读属性赋值失败。
  6. **类型与拓扑**：清零 Slice AK 全部 **92 处显式 `any`**，并执行 5 项零组合环拆分（`mcp/auth.ts` → `auth-{store,refresh}.ts`；`tool/surface-resolver.ts` → `surface-{extra,registry}.ts`；`tool/run-script-worker.ts` → `run-script-{web-globals,bootstrap}.ts`；`storage/attachment-store.ts` → `attachment-retention.ts`；`project/vcs.ts` → `vcs-diff.ts`）。

### Wave 61 — Slice AM：122 个内置专家团生态、`frontend-replica` 资产闭环与全仓零 TS 抑制
- **文件边界**：`expert-squads/builtin/**`、`packages/opencorvus/src/expert-squad/{builtin,multica/package-projection.ts}`、`packages/opencorvus/script/generate-expert-squad-*.ts`、`packages/web/script/generate-{public-market,expert-squad-distribution}.ts`、`packages/opencorvus/generated/expert-squad-payload.ts`、`packages/web/src/content/expert-squad-distribution.generated.ts`、`specs/current/architecture/04-extensions.md` 及对应专家团测试（与 Wave 60 完全互斥）。
- **核心裁决与改造**：
  1. **`R11AM-P0-01`（P0）**：以已校验的编译资产图（`assets/manifest.json`）作为 `frontend-replica` 的唯一资产权威，完整拷贝并发布全部 7 类编译资产（补齐 `assets/styles/`、`assets/scripts/`、`assets/values/`），并在 `source-context/artifact-set.ts` 中补齐 `.js` 媒体类型映射，以惰性证据形式保留源码脚本。
  2. **`R11AM-P1-01` & 全仓最后 2 处活跃 `@ts-nocheck` 清零**：修改 `project-scaffold.ts` 生成显式 `readonly SourceDomRegionMetric[]` 类型声明，使空/低/中/高/混合区域均通过 `tsc`；移除 `jsx-renderer.ts:53,163` 两处生成型 `// @ts-nocheck`，改为基于规范属性映射的类型化 JSX 属性发射、按需发射 `sourceAttributesRef` 导入、`Element | null` 引用签名，并修正 `evidence-integrity.ts:139-149` 固定四元组 `RasterPass`（消除全部 4 处 `TS18048` 诊断）。
  3. **`R11AM-P1-02..08`**：修正 `frontend-replica`/`frontend-innovate`/`review-debug` 调度器与执行者提示词依赖矛盾；在 9 大领域产物编解码器与发布器（64 类产物）建立关系型证据引用校验与终态交付路径资源绑定；对齐 `squad-sdk/skills/import/SKILL.md` 与 `multica/package-projection.ts` 的 `scheduler-transport` 授权语义；修正 `office-delivery` 提示词对 3 类 Office 平台资质的表述；统一 `generate-expert-squad-{payload,revisions}.ts` 与 `generate-{public-market,expert-squad-distribution}.ts` 的发布源清单单一权威并刷新生成产物；在 `source-ir.ts` 与 `skeleton-audit.ts` 中以真实结构、资源与 `critical.css` 样式指标计算 `sourceQualityAudit`。
  4. **`R11AM-P2-01..06`**：统一 16 个专家团提示词/工作流可选性表述；修复 `project-path.ts` 对 Windows `..draft/out` 合法路径的误拒；合并 `frontend-replica` 11 对重复辅助函数、修复带参数 `data:image/svg+xml;charset=utf-8,...` 解析器、清理空壳 `sanitizeCssSidecar`/未用 `hasFullCss`、去重 `visual-iteration.ts` 几何证据并前置扣减 `jsx-renderer.ts` 区域槽位；统一便携式网络图形（Portable Network Graphics，PNG）解码契约；消除 `game-development` 场景化基准硬编码；同步 `04-extensions.md` 技能归属策略并补齐生成 TypeScript 编译验收测试。

### Wave 62 — Slice AL：长周期编排、内存/产物/扩展生命周期收敛、后端与 Plugin SDK 剩余 `any` 清零及 5 项零环拆分
- **文件边界**：`packages/plugin/src/**`、`packages/opencorvus/src/{engine/host-recovery.ts,engine/model*.ts,scheduler/**,mission/**,continuous-goal/**,memory/**,workbench/**,task-artifact/**,artifact-catalog/**,plugin/**,hooks/**,skill/**,expert-squad/package-journal.ts,config/**,panel/**,architect/output-tools.ts,orchestrator/**,agent/dispatch-adapter-*.ts,bus/**,provider/**,session/prompt/owner.ts,...}`（除 Wave 60/61 已定型模块外，与 Wave 63 Overlay 100% 互斥）。
- **核心裁决与改造**：
  1. **`R11AL-P0-01`（P0）**：将 `unresolvedEventProjectPageInTransaction` 接入 `engine/host-recovery.ts` 常规启动与周期恢复主链路，使纯事件项目在重启或空闲驱逐后自动恢复；同步改进 `scheduler/event-service.ts` 回滚恢复为有界独立项目准入并将生产空闲观测移出 `TestHooks`。
  2. **`R11AL-P1-01..08`**：`scheduler/automation/poll.ts` 到期页读取改用 `Database.readSnapshot`；在 `session/prompt/owner.ts` 事务内为 Event/Automation 正常与重放唤醒增加精确物理 Fire/Run 租约所有权断言；让 `mission/execution-closure.ts` 与 `mission/retention.ts` 通过应用执行绑定调用 `pauseContinuousGoalForArchive`（零环）；将 `mission/retention.ts` 生命周期 `AbortSignal` 向下穿透至 `task-api/retention.ts` 物理删除等待；实现配置提交后已挂载 Plugin 代际的原子排空与替换；在 `memory/rollout-summary.ts` 语义发布前重检完整提取策略与取消信号；将 `task-artifact/snapshot-catalog.ts` 预留序列读取收敛到有界 `mapBounded` 并排空在途读；在 `skill/discovery.ts` 引入共享 `AbortController` 并等待全部兄弟下载写盘结束后再清理暂存目录。
  3. **`R11AL-P2-01..06, 08`**：`task-artifact/recovery.ts` 区分完整性损坏、运行态故障、未完成清理与取消并按 Task 隔离；`task-artifact/verification.ts` 确立跨阶段最早索引故障排序；`workbench/board.ts` 用单次快照读取关联事实并剥离简报缓存写入；`memory/global-user-memory-facts.ts` 按全量存活映射比对变更；`expert-squad/package-journal.ts` 先发布目录代际失效再退役日志；`hooks/index.ts` 统一同步与异步声明式 Hook 结果归约；`config/plugins.ts` 与 `plugin/github-copilot/copilot.ts` 规范清单身份与输入结构守卫。
  4. **全后端 + Plugin SDK 剩余显式 `any` → 0**：清零 `packages/plugin/src/index.ts`（7）、`bus/*`（23）、`panel/capability.ts`（4，并合并重复伞形/叶子 schema 构造）、`orchestrator/*`（14）、`provider/*`（25）、`plugin/github-copilot/copilot.ts`（7）、`config/parse.ts`（3）、`architect/output-tools.ts`（2）及所有剩余后端零散 `any` 节点。
  5. **5 项零组合环拆分**（+7 模块，113/113 导出保留，0/0/0 环，Knip 0 发现）：`scheduler/event-service.ts` → `event-{acceptance,settlement}.ts`；`scheduler/automation-projection.ts` → `automation-projection-core.ts`；`mission/execution-closure.ts` → `execution-closure-transactions.ts`；`orchestrator/tools.ts` → `coordination-response-tool.ts`；`engine/model.ts` → `model-{task,conversation}.ts`。

### Wave 63 — Slice AN（Part 1）：Overlay 全部 23 项运行时、协议、无障碍与对比度根因修复
- **文件边界**：`packages/transport-protocol/src/stream-socket.ts`、`packages/overlay/src/**`（与 Wave 62 后端 100% 互斥）、`packages/overlay/script/css-token-policy.ts` 及对应纯非 UI 测试。
- **核心裁决与改造**：
  1. **`R11AN-P0-01`（P0）**：重构 `MailboxPanel.tsx` 与 `services/mailbox.ts`，在打开删除确认对话框**之前**捕获 API 权威代际、选中消息集、取消信号与 pending 状态，所有删除/已读/全标已读接口显式传递捕获的 `authority`，连接切换时自动作废对话并抛出 `ApiAuthorityChangedError(before_dispatch)`。
  2. **`R11AN-P1-01..13`**：`interaction-reply.ts` 互斥键改为 `authority + directory + endpoint + id`；`services/tree/deltas.ts` 在入队与落盘前校验 `messageID` 与 `partType`；`services/tree/reviews.ts` 原子推进并记录最新已应用的推理分块身份以保证重放幂等；`conversation-history-path.ts` 严格校验布尔/有限数字/游标字段；`selected-stream-cursor.ts` 将 `(seq, epoch)` 合并为不可拆分的执行轮次对；`utils/interaction.ts` 在构造待处理卡片种子前执行统一身份与时间校验；`services/continuous-goal.ts` 增加返回归属与状态解码器；`services/llm.ts` 严格解码认证方式与提示列表；`ExpertSquadMarketPanel.tsx` 安装流程改用项目设置作用域与独立执行轮次令牌；在 `packages/transport-protocol/src/stream-socket.ts` 增加流控制帧运行时解码器并接入 `tauri-transport.ts`；修复 `diff.css:211` 为 `var(--text-on-accent)`（对比度从 `1.00:1` 提升至 `>17.7:1`），调优 `dark.css`/`light.css` 的 `--text-muted`/`--good`/`--bad` 使全表面 ≥ 4.69:1 并在 `css-token-policy.ts` 固化门禁；由 `boardStore` 统一导出经权威校验的当前项目版本控制系统（Version Control System，VCS）选择器供 `FloatingStatusHud.tsx` 与 `project-runtime/controller.ts` 共用；将 `WorkspaceSearchPanel.tsx`、`terminal/views.tsx`、`TableArtifact.tsx` 接入 `isImeKeyboardEvent()` 并完善终端重命名焦点归属。
  3. **`R11AN-P2-01..09`**：补全定时自动化保存后续异步续接归属校验、`MissionCreateDialog.tsx` 提交轮次归属、`McpAppArtifact.tsx` 响应式 `locale` 透传与 MCP SDK 模式解码、`reviews.ts`/`CardHeader.tsx` 响应式重试次数字段、`BrowserPreviewPanel.navigation.ts` 统一 `nativeOpen()`、`BrowserPreviewPanel.evidence.ts` 单一 ObjectURL 回收归属、`project-runtime/projections.ts` 显式 `type: "file"` 投影与 `diff.ts` 拓扑校验、更新 3 处过时 CSS 归属注释、规范 Tauri `InvokeOptions` 类型边界。

### Wave 64 — Slice AN（Part 2）：Overlay 剩余全部显式 `any` 清零（266 源码 + 37 测试 → 0）与测试契约加固
- **文件边界**：`packages/overlay/src/**` 与 `packages/overlay/test/**`。
- **核心裁决与改造**：
  - 按 `tree/**` → `services/**` → `store/**` → `utils/**` → `app/**` & 通用组件 → `settings/**` → `interactive-artifact/**` & `project-runtime/**` → `test/**` 顺序彻底清零全部剩余显式 `any` 节点；确认并移除无消费者的历史死状态 `memoryFiles`；加固 4 处空结果测试契约（`composer-draft`、`continuous-goal-service`、`file-workbench-refresh`、`rsi-gateway-conversation`）；验证 **0 显式 `any`、0 严格未使用绑定（`transport-protocol` + `overlay`）、0 循环、0 Knip 死代码**。

### Wave 65 — Slice AN（Part 3）：24 项 Overlay TS/TSX 单体拆分 + 6 项 CSS 级联等价拆分
- **文件边界**：`packages/overlay/src/**`、`packages/overlay/index.html`、`packages/overlay/script/check-css-token-usage.ts`。
- **核心裁决与改造**：
  - 实施全部 24 项已通过内存编译验证的零环零未使用 TS/TSX 拆分（818 模块，0/0/0 环，0 严格未使用绑定，0 Knip 死代码），并同步更新 `script/check-css-token-usage.ts:107-111,118` 中迁出的运行时样式归属路径。
  - 实施全部 6 项经 `css-tree` 验证的 958 节点严格顺序级联等价 CSS 拆分（`composer.css` → 3、`mission-board.css` → 2、`settings.08-squads-capabilities.css` → 2、`floating-status-hud.css` → 2、`automations.css` → 2、`inspector.05-browser-devtools.css` → 2），删除 6 个旧单体并在 `index.html` 原位挂载有序 `<link>`，验证 287 无环令牌、扩展 WCAG AA 对比度检查与 Vite 生产构建全绿。

### Wave 66 — 真实可见桌面浏览器双语多主题视觉验收、全仓硬门禁收敛、法证核查与推送 `origin/main`
- 启动独立隔离 OpenCorvus 开发模式服务，通过 Node.js Playwright 打开**用户可见 Chromium 窗口（`headless: false`）**访问 `http://localhost:<port>/ui`，按 `en-US` / `zh-CN` × `light` / `dark` 矩阵实机交互并人工目视复核所有改动页面（含 Diff `+` 评论按钮悬停/聚焦对比度、邮箱删除、连续目标、悬浮状态栏、工作区搜索、Mission 看板与创建、设置页自动化/模型/专家团/用量、终端与项目运行时），确认 0 控制台/页面/接口错误。
- 在已提交 `HEAD` 上复跑全仓硬门禁（`check:module-topology`、`check:dead-code`、`check:package-topology`、`check:architecture-index`、`check:expert-squad-types`、`check-builtin-expert-squad-topology.ts`、全工作区 `typecheck`、Overlay `check:i18n`/`check:css-tokens`/`check:renderer-surface`/Vite build、全仓显式 `any` 与 TS 抑制归零法证、Git `ls-tree` 完整性审计），回写本方案波次提交台账后按 `.husky/pre-push` 全钩子自动推送至 `origin/main`。

---

## 波次执行与提交台账（全部完成）

| 波次 | 范围 | 提交哈希 | 关键验证结果 | 状态 |
|---|---|---|---|---|
| Plan | Round 11 主方案与目录索引落盘 | `17e63533d` | `check:architecture-index`（21 篇文档，链接全通） | 已完成 |
| Wave 60 | Slice AK（2 P0 + 12 P1 + 7 P2 + `engine-git-batched-transaction.test.ts` 根因修复 + 92 `any` 清零 + 5 项零环拆分，61 文件） | `39dd6f15f` | `opencorvus typecheck` PASS；`module-topology` 1,921 模块 0/0/0 环（11/11 冷导入）；414/414 聚焦测试 PASS（含 `engine-git-batched-transaction` 5/5、`wave60-*` 22/22、`wave43-*` 8/8） | 已完成 |
| Wave 61 | Slice AM（122 个内置专家团 + `frontend-replica` 7 类编译资产闭环 + 9 大领域发布器绑定 + 全仓最后 2 处活跃 `@ts-nocheck` 清零 + 统一分发源与版本台账，161 文件） | `dee212512` | 严格版 `expert-squads/tsconfig.json`（含 `--noUnusedLocals --noUnusedParameters --noImplicitAny --noUncheckedIndexedAccess`）0 诊断；`plugin typecheck` PASS；122 专家团拓扑与版本台账 0 漂移；活跃源码与生成载荷 0 TS 抑制；`wave61-*` 20/20 + `data-analysis-package` 4/4 等全绿 | 已完成 |
| Wave 63 | Slice AN Part 1（Overlay 全部 23 项运行时/协议/IME/对比度修复 + `transport-protocol` 流控制解码器 + 60 处 `any` 消除，55 文件） | `72eeef0a3` | `transport-protocol` 与 `overlay` 严格未使用绑定 0 诊断；14/14 WCAG AA 对比度 ≥ 4.69:1（Diff `+` 按钮 1.00:1 → >17.7:1）；`check:i18n`/`check:css-tokens`/`check:renderer-surface` PASS；64/64 非 UI 回归 PASS | 已完成 |
| Wave 64 | Slice AN Part 2（Overlay 剩余 206 源码 + 37 测试显式 `any` 全量清零、移除无消费者 `memoryFiles`、4 处空结果测试契约加固，90 文件） | `caff6ceb0` | `OVERLAY_ANY_AST 0 0`（792 生产 + 276 测试全清零）；严格未使用绑定 0；0 循环；0 Knip；527/527（沙箱内）+ 146/146（沙箱外聚焦）PASS；Vite 构建 PASS | 已完成 |
| Wave 65 | Slice AN Part 3（24 项 Overlay 零环零未使用 TS/TSX 拆分 + 6 项 958/958 节点级联等价 CSS 拆分，64 文件净变更） | `d8a725ea6` | 818+ 模块 0/0/0 环；94/94 导出保留；958/958 CSS AST 顺序与字节完全等价；287 无环令牌与 14/14 对比度 PASS；389/389（沙箱内）+ 57/57（沙箱外聚焦）PASS；Vite 生产构建 PASS | 已完成 |
| Wave 62 | Slice AL（1 P0 + 8 P1 + 7 P2 + Wave 61 沙箱暂存句柄注册表修复 + 后端与 Plugin SDK 剩余 117 处 `any` 全量清零 + `tool/dispatcher.ts` `PostToolUse` 取消契约修复 + 5 项零环拆分，120 文件） | `f5c48ada3` | `REPO_ANY_AST {"plugin":0,"opencorvus":0,"overlaySrc":0,"overlayTest":0,"squads":0}`；`module-topology` 1,927 模块 0/0/0 环（11/11 冷导入）；9 工作区 Knip 0 发现；`declarative-hooks` 32/32、`wave62-*` 8/8、`wave61-*`（真实沙箱发布）20/20、`wave60-*` 14/14、`wave43-*` 8/8 全绿 | 已完成 |
| Wave 66 | 真实可见桌面端双语多主题视觉验收（19 张截图）、`HEAD` 全仓门禁、法证 `ls-tree` 审计与全钩子推送 | _本提交_ | 见下文 Wave 66 收官验收记录 | 已完成 |

---

## Wave 66 收官验收记录

1. **已提交 `HEAD`（`f5c48ada3`）全仓硬门禁全绿**：
   - `packages/overlay` Vite 生产构建 PASS + `check:renderer-surface` PASS（1 assignment, 1 declared global）。
   - `check:module-topology`（`head:f5c48ada3e41`）：**1,927 模块、10,772 静态边、11,236 组合边，0 静态环、0 动态环、0 组合环、0 服务端环，11/11 冷导入干净**。
   - `check:package-topology`：10 个工作区包零依赖/生成环，`bun.lock` 对齐。
   - `check:dead-code`（Knip 6.57.0 覆盖全部 9 工作区）：**0 死代码发现**。
   - `check:architecture-index`（21 篇文档全活）、`check-builtin-expert-squad-topology.ts`（122 清单 / 133 工作流）、`generate-expert-squad-revisions.ts`（122 包，`stamped: 0`）。
   - 全仓 AST 显式 `any` 普查：`plugin = 0`、`opencorvus = 0`、`overlaySrc = 0`、`overlayTest = 0`、`squads = 0`；活跃源码与生成载荷 TS 抑制指令：**0**。
2. **法证 `ls-tree` 完整性核查**：
   - `R11_UNIQUE_LIVE=523`、`R11_DELETED=6`（6 个已拆分的旧 CSS 单体）、`FORBIDDEN=0`、`MISSING_IN_HEAD=0`、`RESURRECTED=0`。
3. **可见桌面端 Chromium（`headless: false`）双语多主题实机视觉验收（19 张截图逐张目视复核，`TOTAL_ERRORS=0`）**：
   - 启动隔离 OpenCorvus 开发服务（`http://127.0.0.1:41911/ui` 与 `41912/ui`），在真实可见桌面窗口（1440×900）下覆盖 `en-US` Light/Dark 与 `zh-CN` Dark/Light 四组组合，实时验证计算令牌（Light：`--text-on-accent=#ffffff`、`--accent=#18181b`、`--text-muted=#66666f`、`--good=#137438`、`--bad=#cc2222`；Dark：`--text-on-accent=#0c0c0d`、`--accent=#f4f4f5`、`--text-muted=#90909a`、`--good=#4ade80`、`--bad=#f87171`），0 控制台错误、0 未捕获页面异常、0 接口 4xx/5xx。
   - 逐张目视核查了主页与拆分后的 Composer、任务草稿、右侧停靠栏、邮箱、通用设置、用量统计、定时任务（`automations.01-02.css`）、已安装专家团（`settings.08.01-02.css`）、专家团市场与模型服务商（含本地环境自动发现徽章），确认布局、排版、对比度与中英双语本地化均无视觉回归。
   - **明确边界说明**：原生 Tauri 桌面窗口控件、真实中文输入法组合键与跨进程重启长测未在本次浏览器预览中覆盖，均保留纯非 UI 契约测试与既有架构守卫覆盖。

