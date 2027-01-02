# 03 — 控制面与消息路由

> 对应代码：`src/channel/` · `packages/channel-runtime/src/` · `src/control/` · `src/panel/capability.ts` ·
> `src/bus/` · `src/trace/` · `src/workspace/` · `src/server/`

## 设计原则

1. **消息直达**。外部消息进入 channel 后不经过无关 LLM 二次推理，直接路由到目标 task session（若该 session 有 pending interaction，确定性回填）。
2. **对话层只产出白名单 action**。`ControlMessage` 是对话层 LLM 入口，但不给它自由 tool 集合；它的输出必须匹配 `PanelCapabilityRegistry` 中的 capability schema（`create_task` / `send_task_message` / `respond_interaction` / `cancel_task` / …）。系统执行 action 时走既有 `EngineService` / `Session` API。
3. **control ≠ workspace**。`control/` 保存外部控制账号，并用普通 Session message/tool part
   记录 Control Agent 的真实对话；`workspace/` 是多工作区代理层。不存在独立 control timeline。

## 入站路径总览

显式持续目标通过 [continuous goal](continuous-goal.md) 的唯一 reconciler 生成可见的
goal-controller 参与者输入，仍进入下述 Session、Task 和 Mission 原始入口。
其暂停、预算和精确轮次授权不替代原控制面或权限合同。

```
 外部渠道                                      本地用户
 (Slack, HTTP, 自建 bot)                       (overlay, CLI)
        │                                           │
        ▼                                           ▼
 ┌────────────────────────┐              ┌────────────────────────┐
 │ ChannelIngress.message │              │  ControlMessage.handle │
 │ channel/ingress.ts     │              │  control/message.ts    │
 │                        │              │                        │
 │ - ChannelId 校验       │              │  Primary control +     │
 │ - task_id 绑定查找     │              │  PanelCapability 白名单│
 │   (engine_channel_     │              │                        │
 │    binding)            │              │  调用一个或多个 panel  │
 │ - 有 pending 交互 →    │              │  tool action           │
 │   确定性 reply_        │              │    create_task         │
 │   interaction          │              │    send_task_message   │
 │ - 否则 → Control       │              │    respond_interaction   │
 │   Message.handle       │              │    cancel_task …       │
 │                        │              │                        │
 └───────────┬────────────┘              └───────────┬────────────┘
             │                                       │
             └───────────────┬───────────────────────┘
                             ▼
                  EngineService (task-api/index.ts)
                  createTask / handleTaskMessage / replyInteraction /
                  cancelTask / current Task control inputs / …
```

### 两个入站入口的分工

| 入口                       | 场景                                                         | 是否过 LLM                                                         |
| -------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------ |
| **ChannelIngress.message** | 外部 bot / HTTP webhook；消息已有明确语义（reply / 新 task） | 否（确定性路由）；若无 pending interaction 则委托给 ControlMessage |
| **ControlMessage.handle**  | 用户自然语言对话（panel / slack / local）                    | 是（一次 LLM 推理 → 若干 capability action）                       |

两者最终都调 `EngineService.createTask` 或 `Session` / `Question` 等既有 API。

Workspace create/delete API 只触发 durable lifecycle reducer，不直接把 Git mutation 当作完成结果。
调用者提供的 Workspace ID 是 aggregate identity；Host 在 mutation 前冻结 named worktree plan 或 exact
removal plan，之后每次 retry 都校验相同 Project generation、directory occurrence、registration、branch
target 与 sandbox authority。identity drift 返回 typed conflict，未完整的外部阶段返回 typed pending；
不存在 catch-only rollback、随机重建或 registry-prune 后丢弃 branch authority 的成功路径。

Directory occurrence 的 device、inode 和 birthtimeNs 使用 bigint stat 的规范十进制字符串，序列化不得经过 Number。
ManagedRemovalPlan v3、reset operation v3（`requestOperationID` 区分每次显式重置）、Project worktree deletion payload v3 与 Workspace delete payload v2
使用这一精确身份；scope/discovery namespace 保持稳定，使已有 journal 和 frontier 继续可见。旧数值格式不提供
当前 mutation authority，也不通过重采样或转字符串升级。其解析错误保留原 journal/frontier；Workspace recovery
可能因此拒绝启动恢复。Project child 的已 committed 旧回执也在同一 scope 内解析，可能阻止同路径重建后的
新 child 删除；仅结算旧操作不足以解除升级障碍。旧历史回执的安全整理尚未交付，包含这些记录的现有安装
不得直接升级此格式。operator 必须根据独立证据处理，不能自动丢弃旧所有权。

Workspace create 在 journal/Git 之前写入 transaction-local lifecycle admission，并一直持有到 lifecycle
terminal。Project deletion 关闭 registry admission 的同一 immediate transaction 必须证明该 Project 没有
Workspace create admission；Project identity convergence 也必须保留其 exact Project occurrence。恢复只在
旧 physical process occurrence 确认死亡或复用后接管，未知或仍存活的 owner 返回 typed conflict。

Worktree remove 在进入 Git writer lease 前只把 live/unknown overlapping registration 当作 owned；死亡
registration 会继续进入 canonical directory-admission acquire，由该 immediate transaction 原子删除旧
generation 并取得 reclamation generation。该 preflight 只避免 live registration 与 Git lease 互等，不是
第二个 mutation authority。

Project deletion 的 runtime-settlement 先让 Task/Session 与 Build-observation owner 收敛，再在仍持有
Project admission 和 deletion fence 时结算全部 Workspace/managed-worktree children。Project cascade
transaction 必须再次校验 exact fenced registry snapshot、零 Workspace rows 和 canonical child terminal
receipts。Project-specific child reducer不会另造 filesystem bypass；它只把 sandbox-row removal延后到
同一个 aggregate transaction。

`cancelTask` 在显式停止窗口内持有 root-Session destructive scope，遍历真实
Session tree，并只取消当前进程实际持有的 `SessionPromptState` controller。
controller 不存在时必须返回物理 ownership mismatch 并保留记录，不能用
Session status、Goal activity/acceptance projection 或其他持久化投影伪造取消成功。root wake queue
settle 后才允许写入 Task cancellation；该 scope 只保护不可逆操作边界，不是
持久化 workflow state。

停止既有工作只需要原 Project 身份：Chat/Work/普通 Session abort、Mission abort、
Task cancel 与 Task child Session cancel 的精确公开入口使用 identity admission，
仍检查原领域权限、Session lineage（血缘）和 projected worker runtime identity。
Task 的异步取消通过独立 identity lease 持有原操作，沿原 RuntimeExecutionSettlement
结算；HTTP 请求结束不释放物理取消所有权，当前模型不可用不阻止停止。

Host 启动恢复在执行初始化前，按原 Task/Mission 发现与 Project scope（范围）调用
现有取消、Mission closing 和 retention（保留策略）清理。清理后重新发现待执行事实，
实际唤醒仍走完整模型/能力初始化；清理计数不计入 woken（已唤醒）。未结清物理工作
保留原 cancelling/closing 意图与请求身份，不提前写终态。唯一清理初始化供完整
Bootstrap、原Task取消、Mission关闭及启动清理共用，绑定原稳定取消回调和原Task/Mission
driver。周期回入显式持有已缓存的identity租约，仍受Project删除、全局结算、rollback
及释放边界约束，不重新发现或复活缓存。扫描先收束原取消/关闭/retention；实际执行
扫描再进入原默认runtime准入，Task意图文件投影也归此执行阶段。冷identity清理失败
由原driver按已有backoff（退避）重试，同一request/operation继续收敛；物理owner真正
finish后才写终态。完整能力初始化、普通会话Prompt所有权和执行准入合同不变。

Cancellation provenance follows the real caller boundary. A Mission-issued
`panel.cancel_task` or Mission-issued `session.delete` records the canonical
`metadata.mission.id` together with the caller Session, assistant message,
tool call, and ToolPart identity. Control and right-sidebar callers cannot
invent a Mission ID. The protocol event and `TaskCancellationProjection` are
the single durable source consumed by Debug Info; Task metadata does not mirror
that provenance.

The same initiating identity also flows into physical Session cancellation as
one strict `ExecutionCancellationOrigin`. A Task cancellation reuses the
canonical cancellation-request occurrence and references its protocol event;
it does not mint a parallel Task-lifecycle authority. Direct Hypertext Transfer
Protocol requests, Control stream disconnects, Mission operations, scheduler
timeouts, and process shutdown each supply their own existing request or
occurrence identity. The exact `ExecutionCancellationError` object aborts the
prompt owner and activity monitor, and its origin is preserved in the assistant
error and durable `session.error` event. Downstream layers never reconstruct a
caller from the reason string.

The Task-root write/renewal fence uses that same durable cancellation authority
while the original lease and execution epoch still own an unconsumed activation.
It rejects new work with the original typed cancellation, preserving its request
and causation event through Message error projection. Replaced leases, consumed
activations and ingresses covered by settled stop waves retain their own fence classification;
accepted activity settlement retains its separate exact-outcome contract.

Orchestrator and standalone delegation treat an original typed Prompt
cancellation as cancellation independently of their outer wake or parent
signal. After physical Prompt settlement, the Orchestrator publishes aborted
for its captured input Message through the existing settled publication owner.
That input comes from its actual control/scheduler Message or the occurrence
bound to its captured Prompt owner. Later Session inputs keep their own facts;
ordinary Provider failures retain terminal/error and the first-terminal latch
keeps its existing authority. On loop failure the Prompt owner waits for the
terminal publication before release. A failed subscriber leaves the original
execution error available for the existing project re-entry attempt. Physical
release clears only that owner's remaining streaming or retry observation,
including a late publication rollback. It emits no synthetic idle event.
The physical finally retains its exact owner's original CancellationReceipt
before joining cleanup. That receipt's admitted input controls cancellation
publication: a previously idle/terminal input or another input keeps its
original lifecycle. A typed fence rejection without a physical cancellation
receipt retains its typed cancellation authority; current post-cleanup status
does not reconstruct what was active when cancellation began.

Compaction runs under the current Prompt owner. The provider stream and
intermediate summaries stop on either Prompt cancellation or loss of the
control lease. Lifecycle writes use the original Prompt generation identity
even when execution uses a combined cancellation signal. A manual summary
can reuse a settled input and still publishes streaming and settlement for
that execution. Observers read current activity through the existing lifecycle
projection.

A standalone Session shell owns the same physical Prompt lifecycle. Once its
process, output and progress have settled, an execution without attached Prompt
callbacks awaits `SessionPromptState.finish` with its captured AbortSignal and
directory. A cancellation request cannot substitute for this executor-owned
completion. With attached callbacks, the existing resumed SessionLoop inherits
the owner and completes it through its own finally; normal shell completion
does not manufacture cancellation provenance. Public replay keeps its original
Message and Tool outcome, while a subsequent command receives a new occurrence.
The direct shell binds its committed user Message to that captured owner and
publishes the same execution lifecycle as other producers. Its start is
streaming; once the original process, output, progress and fenced terminal
Message/Tool commit have settled, the shared current-project terminal publisher
records that input and final Message. An observed nonzero command exit is a
completed command; an original cancellation is aborted, and an execution failure
or recovered interruption is error. The publisher accepts an optional Task
identity, preserves the first terminal fact, and leaves newer occurrences alone.
Replay returns the original terminal history; recovery publishes only the exact
occurrence whose durable shell result it has actually converged.
The shell input Message contains the user's original command verbatim, including
spacing, line breaks and Unicode. After physical/output settlement, the original
abort signal closes an operator-stopped shell as canonical MessageAbortedError in
both Message and Tool, carrying the same cancellation authority and failure
occurrence. Its final committed progress retains the observed output and exit.
Only a naturally completed command uses the completed Tool result, including a
natural nonzero exit. No English placeholder or output note substitutes for those
participant and cancellation facts.

Graceful shutdown distinguishes physical Prompt ownership from Task execution.
The exact cancellation receipt captures the current input occurrence before
requesting physical abort. A genuinely published idle or terminal input retains
that fact when its reusable standby Prompt is released. A current input without
its first publication, or with streaming/retry, receives its exact cancellation;
unconsumed queued Messages retain their existing delivery authority. Pending
callbacks receive the original typed cancellation before abort listeners can
synchronously finish the owner. Physical completion, captured-input publication
and receipt/reuse release keep their existing order. Ordinary Session and right
sidebar abort share this publication path; Task and Mission domain closure keep
their independent durable assignment authority and retention policy.
An admitted receipt's physical-completion chain owns that publication and reuse
release. Inactivity deadlines and caller abort signals bound only the request's
wait: they do not cancel settlement when physical cleanup completes later.
Exact-owner and subtree waits attach to the same completion contract, including
an already-aborted caller. Physical or publication errors retain the receipt and
are observed independently of whether a request is still waiting.
The handoff transaction uses the exact ingress, lease and stop frontier.
An unsettled stop fences new execution. A settled stop covers only the
captured frontier, preserving subsequent input for the next scan. The host
awaits all physically owned Prompts, including cleanup tails and standalone
Sessions, before releasing ownership. Each Task retains its own handoff.
Task-control activation admission closes and its owned activation signals are
cancelled in the initial runtime fence, before Session Prompt admission closes.
Terminal publications still drain before the final activation idle wait. This
prevents a shutdown-induced prompt refusal from becoming a Task failure and
retains the existing durable ingress for recovery. A rolled-back handoff reopens
the same activation authority and reconciles the captured project frontiers.

Task 的输入序列、停止波次、后续消息准入、原生等待和
dispatch continuation 的唯一当前契约见 [Task control plane](task-control-plane.md)。
公开控制输入进入同一 immutable ingress / protocol event（不可变入口与协议事件）链，
由该契约的 reducer（归约器）和当前 lease（租约）决定可执行性。该概览不另行定义
Retry/Replan 协议、可变 Task row 生命周期或兼容旧 wait writer。

物理 Server readiness、共享数据库协调与 restart handoff 的唯一当前契约见
[Server runtime readiness](server-runtime-readiness.md)。多个物理 backend 可共享同一 SQLite
数据库，通过精确进程 occurrence、Project durable fence、Task activation lease 与事务协调；
`Server.listen` 不另行创建数据库路径级 host lock。同一进程内 listener 共用 Question、Permission、
Bus、Instance 与数据库 runtime。restart 清算该物理进程的执行并移交其独立 listener；Windows
native committed receipt 才能解除原 owner 对继任进程的取消权。隔离体验与并行开发继续使用独立
`OPENCORVUS_HOME`，避免改动生产数据。Interaction row 是 durable 可见事实，不替代
Question/Permission 的进程内 waiter；reply 必须到达创建该 pending occurrence 的精确物理 owner。

交互会话的 `/session/:id/abort` 和 `/coding/{chat,work}/session/:id/abort` 在原项目和角色准入后，
通过[本地进程间通信](04-extensions.md)把中断交给实际持有执行的服务。跨进程请求绑定目录、
持有者实例、执行代次和接收请求时观察到的当前输入。派发时由持有者复核，迟到或无法确认的中断返回
明确错误，不得清除后续输入。队列保留或清空沿用对应入口的语义。Task 和 Mission 继续按各自的领域契约结算。
工作列表把其他进程已交付的助手消息更新作为重新读取的信号。当前活动状态由本地执行状态或共享的
持有者及未结束助手事实确定，历史消息回执不单独证明当前仍在运行。

会话删除和任务停止以已核准的项目及会话树为范围。问题按原始提问的发布目录清算，
审批按原始请求绑定的项目和会话清算。已提交的终态优先交还尚在等待的调用者。
任务、会话和编排级联在同一读事务内取得物理子树和有效会话目录。已保留的删除记录继续参与范围核对，取消只按子先父后触达有效会话。单项失败先完成其余目标的取消再报告。已有保留删除记录的子树沿用历史保留策略。
清理只向仍在运行的原项目投递。项目未加载时，未投递的终态保留在持久发布表中，
由该项目下次启动并注册订阅后继续投递。清理无需重新打开已移走的项目目录。
物理删除后的后台进程和持久终端按删除事务返回的逐会话目录定位已有登记。发起者退出或子会话位于另一工作树时仍按原目录清理。

Instance context 的 `git` 是所属 Project 主工作树 `project.worktree` 的 Git 状态快照。
构建、刷新和后续刷新判断均观察同一主工作树；注册执行子目录的 `directory` 和
`worktree` 不替代这个事实来源。global/root 身份发现仍独立观察执行目录中新出现的
本地 Git 仓库。刷新继续使用原有独占准备、初始化、服务租约及退出收敛路径，不通过
跳过初始化、路由旁路或额外状态来处理主根与子目录的差异。

## 对话层 — ControlMessage + Panel Capability

**代码**：`src/control/message.ts` · `src/panel/capability.ts`

旧 Gateway Agent / `channel_key` / `session_gateway_singleton_idx` / gateway SessionKind **全部删除**。对话层统一由 `ControlMessage` 承担。

> 注：当前代码没有旧 gateway 包；gateway 只作为 `server/routes/gateway.ts` 暴露的 control-plane surface 存在，并复用 `PanelCapabilityRegistry` / `ControlMessage`。

- 每次 `ControlMessage.handle()` 启动（或复用）一个真实 `assistant` Session；Task-scoped
  Control Session 挂在 Task root 下
- 精确加载 `PrimaryAssistantRegistry.get("control")`，并注入 `PanelCapabilityRegistry` 为白名单
- panel tool call 产生结构化 action/Host 事实；普通最终 assistant message 是 Control
  叙事文本的唯一来源
- 物理流结束不要求 `StructuredOutput` 或任何 terminal tool；返回值携带真实
  `message_id`、`control_session_id` 和完成的 panel tool-result refs，不复制 assistant
  文本。Channel Runtime 等需要文本的消费者通过这些 refs 读取真实 Session message
- 支持流式 `ControlMessage.handleStream`（SSE，overlay 实时消费）
- `surface` 区分入口：`panel` · `gateway` · `ChannelId` 枚举（Slack、Telegram、Discord 等，定义见 `packages/channel-config/src/channel-contracts.ts`）

**Capability action 真源**：`packages/opencorvus/src/panel/capability.ts` 的 `PanelCapabilityRegistry`。本文档只说明控制流职责，不复制完整 action 清单或数量。

> `PanelLocalActionType`（前端 only，不属于 capability registry）当前是
> `select_task` / `select_session` / `invalidate_session`；其中 `invalidate_session`
> **只**是 local action 类型，没有对应的 mutation capability，请勿当作可向后端发送的 action。
> 历史版本提到的 `export_session_html` 现仍未注册。

## Mission operator draft acceptance

For `mission.wake` without an explicit Mission ID, the Project generation,
canonical directory scope and author request ID resolve the Mission before
Session-scoped admission. Exact first-launch replays use the same target and
the existing durable Message/opened occurrence. A supplied Mission ID
continues to select that explicit target. Reusing an accepted request after
close receives the existing closed-occurrence contract; a new request can
reopen only an explicitly selected Mission or start its own Mission.

`mission.createDraft` resolves one manual author request in its Project
generation and directory scope. Project-relative directory identity survives
project relocation; outside worktrees have their own directory scope. The
Mission Session commits the original title, pending request, held Expert Squad
snapshot and immutable creation binding together before publication. A same
input replay resolves that Session before rereading the installed catalog,
returns its current state, and can finish runtime-directory materialization.
Different input or deletion in progress returns 409; a committed Session
tombstone returns 410. An omitted request ID denotes a separate save. No
Message or execution occurrence is created by saving a draft.

`mission.editDraft` updates only an existing pending operator text. The strict
request carries the desired `request` and the exact `expectedRequest` from
opening or explicitly reviewing the saved draft. The
existing immediate metadata transaction rereads and validates exact Session,
Mission, Project and directory ownership before comparing the current text.
Archived Missions require restoration before editing. Missing, changed and
archived drafts return `MissionDraftEditConflictError` (HTTP 409); wrong
ownership uses the existing NotFound response. A current draft already equal
to the desired text returns its unchanged record after those checks. Save
creates no Message or execution occurrence, and cannot revive a consumed draft.
After an uncertain save receipt, the editor reads the exact original Session
in its Project. A matching pending request completes the save feedback.
Explicit rejections and unconfirmed results retain the editor's input.
After a changed-draft rejection, review reads the same exact Session and
requires its currently editable pending request. Explicitly continuing from
that review supplies the comparison text for the next manual save. The save
still performs the full transaction checks against any intervening change.

`mission.dispatch` binds one pending operator draft to the deterministic
Session/source/request Message. Callers starting a reviewed draft send
`expectedRequest` as a precondition on the pending text or the accepted text
of an exact replay. A composer supplement requires that reviewed draft.
Its authored text follows the draft in one visible message, separated by a
blank line. Uploaded parts remain attached to that same message. The commit
compares the draft alone while replay verifies the entire submission, including
the draft boundary and attachment identities. A text precondition mismatch
returns `MissionDispatchDraftConflictError` (409). A changed attachment on
replay returns `MissionExecutionWakeInputConflictError` (409). A dispatch
by ID alone selects the current pending request.
A replay reads that Message's accepted text
after validating its opened occurrence and Project lineage; mutable draft
metadata is not replay authority. New acceptance consumes the exact current
draft in the same immediate transaction as the User Message, Parts, controls,
config overlay and opened authority. A changed or missing draft returns
`MissionDispatchDraftConflictError` (409) and rolls back that acceptance.
Existing-Message replay retains later drafts, and activation never clears a
draft afterward. The original `draftDispatched` import receipt remains
immutable across later dispatches, each identified by its own accepted
Message. Other Mission wake entry points do not consume drafts.

For both Mission operator ingress routes, accepted Message/Part identity and
its opened occurrence are resolved before validating a new model selection or
reading a live Expert Squad catalog. An exact replay uses the persisted
Message's existing Prompt owner path and does not rewrite its model or overlay.
The Mission's immutable held set validates an explicit squad selection on
replay. A changed input and a closed occurrence keep their distinct responses
after catalog changes. A new input still validates the current model and
catalog before accepting its Message bundle.

The existing Session metadata writer remains the single owner. Draft setters
read the current row inside that transaction before replacing the Mission
subobject, preserving concurrent metadata rather than rebuilding a stale
Session snapshot. Request input/model and closed-occurrence conflicts retain
their exact existing contracts across retry and restart.

## channel 子系统

**代码**：`src/channel/`

| 文件                           | 作用                                                                                  |
| ------------------------------ | ------------------------------------------------------------------------------------- |
| `ingress.ts` | `ChannelIngress.message()` 公共入口，协调受理、执行与恢复 |
| `ingress/schema.ts`、`ingress/inspection.ts` | 定义请求、结果与冲突契约，核对受理记录和当前所有者 |
| `ingress/bindings.ts`、`ingress/effect-selection.ts` | 查找会话和任务绑定，`selectEffect` 确定本次消息的处理方式 |
| `ingress/interaction.ts`、`ingress/effect-execution.ts` | 解析权限和问题回复，`executeMessage` 执行已选操作 |
| `ingress/effect-recovery.ts` | `recoverAccepted` 根据已持久化的事实恢复已受理操作 |
| `ingress/outbound.ts`、`ingress/delivery.ts` | 将消息和任务通知加入发送队列，`operateDelivery` 处理投递命令 |
| `ingress/settlement.ts` | `recordOutcome` 记录结果，`settleOutcome` 完成结算 |
| `catalog.ts`                   | 转出共享渠道目录、枚举和配置解析函数                                                   |
| `registry.ts`                  | channel 注册表                                                                        |
| `supervisor.ts`                | 按项目协调进程内运行时的启动、停止与重连                                                    |
| `channel.sql.ts` | 渠道持久化结构                                                                            |
| `attachment.ts`                | 附件处理                                                                              |

服务端 `supervisor.ts` 在当前进程调用 `@opencorvus-ai/channel-runtime` 的
`bootstrapChannelRuntime`，按实际适配器启动回执更新状态。独立进程入口
`packages/channel-runtime/src/main.ts` 复用同一组装函数。连接已有服务时由该服务管理权限。
Slack 适配器位于 `packages/channel-runtime/src/adapters/slack.ts`。
`packages/channel-config/src/channel-contracts.ts` 定义 `ChannelId`、`ChannelSurface`、字段契约与 Webhook 默认值。
`native-catalog.ts` 和 `planned-catalog.ts` 分别声明已实现与计划中的渠道字段，`catalog.ts` 合并为 `ChannelCatalog`。
`resolve.ts` 负责配置解析与校验，`delivery.ts` 负责文本投递限制。包入口 `index.ts` 统一导出，核心 `src/channel/catalog.ts` 复用这些导出。

`engine_channel_binding` 表在 `engine/engine.sql.ts` 定义，记录 `(platform, channel, thread) ↔ task_id` 绑定关系。

显式重启先汇合当前项目配置结算，再由通道所有者在同一生命周期队列下按最近接受的运行计划重新连接。回执使用实际启动结果，作用域随请求项目确定。

## workspace —— 多工作区代理

**代码**：`src/workspace/`

| 文件                                | 作用                            |
| ----------------------------------- | ------------------------------- |
| `workspace.ts` + `workspace.sql.ts` | `workspace` 表 + 多工作区元数据 |
| `config.ts`                         | workspace 配置读写              |

**已删除的旧 control-plane 结构**（旧文档残留）：

- ~~`control-plane/workspace-server/`~~
- ~~`control-plane/session-proxy-middleware.ts`~~
- ~~`control-plane/adaptors/`~~
- ~~`control-plane/config.ts`~~
- `control-plane/sse.ts` → `server/sse.ts`
- `control-plane/workspace.ts` → `workspace/workspace.ts`

多工作区的代理 / SSE 透传不再需要单独一层 server，统一由 `src/server/` 承载路由。

SDK 工厂的默认项目目录通过生成 transport 的请求拦截器统一传入普通 HTTP 与 SSE。
目录策略以生成端点的逻辑路由和实际方法读取 transport-protocol 唯一定义，部署前缀不参与分类。
每请求 baseUrl/fetch 选择保留同一目录语义，明确 query directory 保留其真实选择；
全局路由与混合路由的全局成员沿用共享策略，服务端目录校验继续是数据完整性边界。

## Project runtime residency

注册过的 Project 是持久历史，不等于常驻进程 Runtime。`project/instance.ts` 是 Plugin、
FileWatcher、Version Control System（VCS）、scheduler、
channel 等 project-scoped State 的唯一缓存与释放 owner。Server 在 project request owner
关闭后以 one-running/one-dirty 方式合并调度、并在 started-incomplete Task 启动恢复后调用同一
串行 cache convergence；请求响应不等待无关 Project 的清理。活跃 lease 保持完整权威；
无 lease 的 least-recently-used entry 通过 canonical `State.dispose` 收敛到
`OPENCORVUS_PROJECT_RUNTIME_CACHE_LIMIT`。单个 disposer 超过
`OPENCORVUS_PROJECT_RUNTIME_DISPOSAL_TIMEOUT_MS` 会保留真实 lease、异步完成并报告目录级失败，
而不会阻断后续 idle candidate。参数只限定 idle process resources，不删除或
改写 Project、Task、Session、Artifact 或 message 历史，也不按内存阈值重启进程。

项目文件名索引由首次搜索在当前实例内创建，项目启动不预先枚举目录。并发查询共享当次扫描，
成功结果自完成起复用 5 秒。文件编辑、监听到的新增和删除使当前索引立即失效。已发起的查询
可以完成自己的读取，失效前的成功或失败均不能替换或清除更新的索引。实例释放时解除订阅。

全局 `Instance.disposeAll` 先取消已捕获 Project 的后台工作并结算全局 Scheduler，
再等待各 Project lease 释放和执行 `State.dispose`。定时任务可能持有 Project lease
直到收到 Scheduler 取消信号，也可能等待 Project 后台工作；这两类 owner 必须先取消、
后排空，避免全局清理反向等待自己的取消步骤。Server 的进程终态协议仍负责更广的
Session/Task 终态事实与数据库交接，此顺序不替代该协议。

Server 在 Instance disposal 之前取得的 process settlement gate 也遵守这一顺序：
`waitForIdle` 校验仍持有同一准入 token 后，使用现有后台 controller 向全部缓存 Project
广播取消，再等待真实 lease 的 closed signal。取得 gate 本身只关闭新准入，返回的 handle
先由 Server 持有，因此取消或排空失败可通过原 rollback 释放准入并重试。普通前台 lease
仍需完整退出；已经取消的后台信号不在 rollback 中复活，原持久化状态与下一次合法触发
负责恢复。此步骤不改变 Task/Mission occurrence、Session 消息或其终态事实。

## control —— 外部控制账号与真实 Session 消息

**代码**：`src/control/`

| 文件                | 作用                                                                 |
| ------------------- | -------------------------------------------------------------------- |
| `control.sql.ts`    | `control_account` 外部账号表                                         |
| `message-schema.ts` | 入站 schema 与真实 message/tool-result refs 的返回 projection        |
| `message.ts`        | `ControlMessage.handle` / `handleStream` — 普通流式 Session 对话入口 |

`ChannelIngressResult` 是 Control result 与确定性 interaction result 的显式 union；
只有真实 Control Agent 调用返回 `message_id`、`control_session_id` 和 tool-result refs。

Channel ingress的accepted、实际effect选择和首次lease在同一writer冻结。Permission与
Question按原interaction/request/type及`channel.ingress` causation的真实terminal恢复；
Control按原Session/user Message与规范完成reply恢复，再复用原buildResult。调用者不能
自述结果补回执。当前Project registry与Instance generation都须匹配原accepted；原owner
活跃返回processing，明确OS死亡或真实lease release才可接管，结果与lease release同提交。
未知旧effect保持可审阅历史；`GET /channel/message/:platform/:requestID`可用只读projectID
读取已删除Project原件，正文按4096原字节分页，因果source列表最多32条，409只附首有界页。

公开提示与命令的同身份重试、会话主循环与 Scheduler 共用 `session/completed-reply` 的存储判定。
重放在同一读事务内按会话定位原用户输入，只加载时间与编号顺序在其后的最新匹配回复。
操作员直接停止本会话时，同一身份的公开请求交还原中止答复。重放期间才收到停止时还须核对原停止请求编号。
其他失败输入的重试使用同一受理关系，按最后一次失败后是否已有更新用户消息判定冲突。受理集合来自
`acceptedInputMessageIDs`（历史缺省为parent），普通tool-calls只是步骤完成；只有真实
completed Tool outcome携带规范park/handoff control才是该类步骤的最终回复。summary、
缺finish及失败回复不能当成功。持久单项读取、Project discovery与unanswered分页共同
使用该合同，避免重启遗漏工具后续步骤或重复恢复已经被同一reply批量回答的输入。

## Bus — 全局事件总线

Event 的执行目录由真实目标决定：既有 Session 使用其持久 directory，独立新会话使用原 Project 同 generation 的当前 worktree。在线与冷恢复均进入同一执行入口并重验 owner；Bus 来源目录只是来源事实，不作为另一份 Event 目标。合法 Project 目录迁移不会更换原 occurrence 或伪装为 owner 退休。

**代码**：`src/bus/`

- `bus-event.ts` — 类型安全事件定义
- `global.ts` — 全局实例
- `index.ts` — 公共导出

Bus 发布 Task 状态、Slice revision、Session/dispatch、Artifact/review、workspace
ready/failed 和 config.changed 等事件。Goal 面板在这些真实事件上刷新。
看板通过 `deriveDeliverySliceFacts` 按当前切片修订独立投影只读的 `activity`（关联会话、
活动会话和证据）与 `reviewAssociations`（审查产物及其整体结论）。控制面不据此推导
单个切片的验收状态或 Goal 生命周期，也不提供 Goal status、attempt、retry 或 workspace lifecycle action。
SSE 消费者订阅 Bus → overlay 实时刷新。事件定义集中在 `engine/model.ts` 的 `Event.*`。

## Task Orchestrator 调度控制面

Task 对内对外仅拥有 `running` 与 `inactive` 两种实时运行活动状态，以及瞬态波次停止围栏
（`cancelling`，结清后继续处理边界以外的输入，没有待处理工作时转为 `inactive`）。Task 不存在 `completed` / `failed` / `cancelled` /
`execution_epoch` 终态生命周期状态机，也不提供 `complete_task` / `fail_task` / `cancel_task` /
`no_action` 生命周期工具。
Orchestrator 的自然回复或有效调度决策直接结算当前 `task_root_ingress`；当 Task 没有未结清的
ingress、dispatch、wait、interaction 或 stop 围栏时即自然进入 `inactive` 空闲态并直接受理后续消息，
与单 Agent 会话的多轮交互模型保持一致。任何可恢复的 product finding、provider/tool interruption
或本地环境问题都应在同一 Task、同一固定 Squad 与绑定 lineage 内继续处理或直接向用户如实说明阻塞。

Task 运行控制与波次停止以 [Task control plane](task-control-plane.md) 定义的不可变事实与
canonical protocol events（`task.settled`、`task.stop.requested`、`task.stop.settled`、`task.deleted`）
为唯一权威；Task row 的展示字段与普通 `task.updated` 通知不产生第二份控制状态。

Task 内的 worker 调度使用当前投影的委派工具，条目的 `dispatch.target` 必须是精确的 active projected Agent ID。
每个真实单独调用或 collection member 都通过同一执行器创建一个
不可变 `dispatch_lineage`，绑定调用方 tool part/call、精确 worker identity、work scope 与 child Session。
它不表达 admission、running 或 terminal 状态。typed adapter 不再创建 Build/Integrity 等内层 owner；
`base_role` 只选择运行模板和 adapter ABI，不决定取消策略。每条 lineage 还记录
`workflow_occurrence_id`；首次 dispatch 令它等于自身 `dispatch_id`，continuation
沿用原值与原 `child_session_id`。面板可以在同一 Session 下列出多个 Turn，同时仍只投影该真实派发的逻辑 occurrence；可选参考节点可被多个独立派发引用。

Agent coordination 只追加四类不可变事实：request、scheduler response、action plan 和 terminal
action outcome。request 没有可变 status，action 没有 progress row；当前 frontier 由单一 reducer
按 `(task_id, target_session_id)` 及波次停止边界（`task.stop.settled`）从这些事实推导。response 精确
claim request 本身，或上一条 failed outcome；同一 frontier 只能有一个 response，停止波次结清后自动
使该波次内的旧 pending request 退出当前 frontier，不再写第二套 cancellation authority。协调决策仅保留
`cancel_worker`、`redispatch` 与 `ask_user`。

worker 的 `redispatch` 请求也不直接执行 adapter。`respond_agent_coordination` 只追加可见的
response 与 action；Orchestrator 随后必须在当前投影的委派工具中提交带 `coordination_action_id` 且不带 `workflow_subject` 的
continuation 条目。action 冻结原 dispatch lineage、原派发的可选参考 snapshot、logical occurrence
和 Slice subjects；Host 从该绑定派生 continuation，caller 不能另选 workflow 或制造第二 occurrence。
action 绑定到不可变 child Session，进程重启后仍从同一持久 action 继续。只有 completed 或 failed
terminal outcome；completed outcome 必须由 action-specific durable effect authority 证明，不能由 Tool
输出文本或 generic receipt 自证完成。

Targeted operator steer 的入口是
`POST /task/:taskID/session/:sessionID/operator-steer`。入口只校验持久化
Task/Session/project lineage 与 descriptor 数据完整性。caller 必须提供 `request_id`；服务先全局查找
该 identity 的 immutable request，再决定是否需要读取目标 Session，从而让丢失响应后的 replay 不依赖
当前可变 target 状态。新 request 从目标 Session 最新的 hash-verified `WorkerTurnDescriptor` 冻结
exact projected identity，并在同一个 immediate transaction 写入
`origin="operator_steer"` 的 durable coordination request 与 Task-root ingress。相同 identity 与相同
canonical input 返回原 receipt；相同 identity 与不同 input 返回稳定 typed conflict，不能产生第二次 wake。
旧进程中的 `SessionRuntimeContract` 是否存在、历史 `session.status` 是否 terminal，
都不是准入条件。

`respond_agent_coordination decision=redispatch` 只记录可见的 Agent-to-Agent
operation 与 `redispatch_worker` action。Orchestrator 随后通过当前投影的委派工具中绑定
`coordination_action_id` 的 continuation 条目，在同一 Session 写入一条新的真实输入消息并启动下一
Turn。Runtime 闭包不是可持久化的续跑协议；历史 terminal execution 只是前一条输入消息的执行证据，
不能成为 Session 续跑准入条件。

项目内 Chat/Work 的空会话创建可携带作者的 `requestID`。项目代次、目录、体验及请求身份
定位唯一 Session；同输入重发先读取已接受事实，模型输入冲突返回 409，删除终态返回 410。
插入和发布仍由现有 Session 事务负责，归档后的重发保留归档。项目内 composer 在同一创建
请求中携带稳定身份；存在实际草稿时沿用其提交身份，待创建接受后按原草稿转移合同退役。
无项目 Chat/Work 创建在同一个全局分配表按体验与作者 `requestID` 预留匿名 Project，
冻结初始配置 overlay，并在 Session 插入事务里接受该 Project/Session。重发先读已接受事实，
删除后返回 410，改用同一身份提交不同输入返回 409。发送首条消息仍按其独立执行轮次结算。

## Trace — 追踪横切

追踪按 [数据架构](02-data.md#trace--统一运行追踪横切) 追加到
`.opencorvus/.r/tasks/<task-id>/trace.jsonl`，同级的 `trace/_index.jsonl` 记录身份元数据。
`AgentTrace.append` 只写入追踪存储。控制面通过 `task-api/index.ts` 的
`getTaskTrace` 和 `getSessionTrace` 读取事件，实时通知由各业务事件的发布者负责。

## server/ — HTTP 路由

**代码**：`src/server/`

- 承载 overlay / CLI / 外部 bot 的 HTTP API
- `src/server/http-app.ts` 负责外层应用组合，挂载 `/global/transport`、`/global`、`/auth` 和 `/ui`，处理根路径重定向并选择项目上下文。
- `src/server/routes/app.ts` 负责项目路由组合和 `/event` 订阅。各路由模块的职责如下。
  - `server/routes/app.ts` 在 `/api/v1` 下挂载 `quicknote/routes.ts` 的 `QuickNoteRoutes`。集合 `/notes` 支持列表和创建，单条 `/notes/:noteID` 支持读取、更新和删除。`quicknote/service.ts` 按当前项目隔离笔记，`project/delete.ts` 在项目删除事务内调用 `deleteProjectNotes`。
  - `routes/channel.ts` — `ChannelIngress.message` HTTP 端点
  - `routes/panel.ts` — `ControlMessage.handle` / `handleStream`（含 panel SSE 流）
  - `routes/orchestrator.ts` 组合任务路由。`routes/orchestrator-reads.ts` 注册创建任务入口，`routes/task-event-stream.ts` 负责单个任务的事件回放和持续投递。
  - `routes/session.ts` — session mutation
  - `routes/permission.ts` · `routes/project.ts` · `routes/config.ts` · `routes/question.ts` ·
    `routes/provider.ts` · `routes/mcp.ts` · `routes/file.ts` · `routes/skill.ts` ·
    `routes/browser-preview.ts` · `routes/terminal.ts` · `routes/pty.ts` ·
    `routes/gateway.ts` · `routes/attachment.ts` ·
    `routes/coding.ts` · `routes/documentation.ts` · `routes/mission.ts` ·
    `routes/plugin.ts` · `routes/experimental.ts` · `routes/export.ts`
- 服务端推送事件（Server-Sent Events，SSE）共用 `server/sse.ts` 的传输边界。具体入口包括
  `routes/task-event-stream.ts`（Task）和 `routes/session/events.ts`（Session、Mission、Side Chat），
  以及 `routes/work-ledger.ts`、`routes/panel.ts`、`routes/global-events.ts`、`routes/app.ts`、
  `routes/interactive-artifact.ts` 和 `routes/pty.ts`。`routes/global.ts` 与 `routes/session.ts` 挂载相应子路由。
  `src/server/event.ts` 定义连接和释放事件，并构造心跳与事件信封。

## 关键文件一览

```
channel/ingress.ts              入站确定性路由
control/message.ts              对话层 LLM + capability 路由
panel/capability.ts             对话层 action 白名单
task-api/index.ts               EngineService（task / session / interaction API）
session/session.sql.ts          session 表（已无 channel_key / gateway 索引）
workspace/workspace.ts          多工作区
control/control.sql.ts          外部控制账号
bus/bus-event.ts                事件总线
trace/index.ts                  Task 追踪追加、身份索引与会话过滤查询
server/event.ts                 连接事件、心跳与事件信封
server/routes/task-event-stream.ts   Task 事件的回放与实时投递
server/routes/panel.ts          ControlMessage HTTP 入口 + control stream SSE
```

## 相关文档

- [task-control-plane.md](task-control-plane.md) — 进入 EngineService 之后的 Task Control Loop
- [04-extensions.md](04-extensions.md) — channel 类型与 ACP/MCP/plugin 的边界

## Standalone scheduled results

Standalone Event fires and project-scoped Automation runs create their reserved
result Session through the canonical Work conversation factory. The original
fire/run still owns the exact Session and wake Message identities; the Work
metadata makes that result discoverable in the existing ledger and opens it
through the existing Work route. New result titles use the definition name.
Session-bound, Task, Mission and global conversation targets retain their own
identity and creation authority. Versioned data migration exposes historical
standalone results without replaying their input or rewriting Message authors.

For both manual and timed executions of a recurring Automation, and for an
Event fire, the scheduler supplies the Mission panel surface only through
admission to the exact reserved Mission opening. The orchestrator's wake
message persists that surface alongside its original reason. Replaying a
persisted wake reuses the message and its original authority. A Session delay
instead carries the initiating tool's recorded surface. Conversation targets
retain their existing conversation identity and Task waits keep their own
registration. Tool permissions and Mission ownership checks still apply.

## Canonical diagnostic logging

Worktree collection uses the current Project physical Git predicate after root availability and before managed/Git enumeration. An available non-Git Project yields explicit `non-git-project` preservation and an informational diagnostic; an unreadable physical Git marker yields `git-state-unavailable`, while a present invalid Git repository retains `registry-unavailable`. The domain owns one preservation-reason schema and the public cleanup inspection references it. Public reason/code/operation projection excludes internal paths/details; original ownership, candidate qualification and apply/removal contracts remain current.

Backend diagnostic records use one Pino producer: International Organization for Standardization (ISO) 8601 event `time`, method `level` and explicit `message`, optional explicit logger `service`, and actual SessionContext-owned `logDomain`/`sessionID`. Caller tags and extra fields merge as structured `data`; extra wins within that subject namespace. A caller sessionID remains subject data and does not create an ambient Session. Immediate and initialization-buffered records share the same prepared bindings/attributes dispatcher, capturing ambient identity once. Buffered event time retains Pino's drain-time semantics.

Entity lifecycle times remain under `data.time`; diagnostic event time does not replace durable Task, Mission, Session, queue, lease or occurrence chronology. Error serializers and existing redaction run on original method attributes before the library nests them. Empty subject data may be omitted. Raw log read/tail/file/export transport retains its current string/byte contracts. Historical ambiguous timestamps remain unknown and their original raw data is retained; no lifecycle-time, timestamp/ts or plaintext parser reconstructs a current clock.

## Session 交互消息队列（SessionInbox）

后台子代理和命令完成后的唤醒沿用发起消息的助手、模型和显式变体。后台命令在登记退出观察者时绑定使命的开启事件。准备通知时核对所属会话与执行轮次，早先轮次的迟到结果仍可按有效句柄读取。写入收件箱的同一事务内按项目、会话和消息编号重新读取来源，父会话须存活且未归档，使命须仍处于同一次打开的执行轮次。子代理通知取原执行记录中的父子编号，两次读取均要求子会话在同一项目下存活且仍是该父会话的直接子级。领取和撤销按原始后台执行身份处理。命令结果经过工具批次交付时，保存成功后才撤回对应的待领取通知。直接同步调用在返回结果时领取。

子会话删除与父收件箱待处理通知的移除在同一事务落库。已认领项由该次持有者处理，主动交还和持有者退出恢复时再次核对。旧记录按原始事件顺序重放后再从待处理车道排除已删除来源。持续目标、列表和领取据此使用相同的队列顺序。只读访问保留原修订和请求身份，下一次写入先记录欠缺的移除事件，再应用本次修改。

直接发送消息、收件箱入队、恢复及更新在运行时暂时拒绝新执行时，服务返回 HTTP（Hypertext Transfer Protocol，超文本传输协议）503。响应名为 `RuntimeExecutionAdmissionClosedError`，`data.kind` 标明暂停的执行类别，`data.message` 为固定原因，响应头保留请求追踪编号。直接发送原有的 `AuthReadError` 仍为单独的 503 原因。

运行时停止接收新会话执行期间，需要唤醒的新请求、插话、立即发送及非空恢复在收件箱事务内返回 `RuntimeExecutionAdmissionClosedError`。精确重放仍返回已有回执，被动停泊和仅保存的输入按原契约接收。立即发送在同一事务核对当前持有者和执行轮次、选择车道并请求唤醒。停泊时合并车道并把目标放到队首，运行中将目标转为下一步插话。失败时原顺序和修订保留，提交后按对应修订交接执行。

需要回复的直接输入自准备开始即纳入本进程同会话、同目录的停止范围。持久化事务前停止会返回携带中断来源的执行取消。持久化完成后，同步等待和异步接收共用执行登记与原始运行时预约，停止时保留已接受的用户消息。仅保存的输入不申请执行。

驱动器在繁忙用户轮次和插话入队时，按会话的有效配置与运行契约解析助手身份，沿用直接输入的默认助手、显式选择与固定角色校验。解析期间撤回输入或停止当前持有者会取消该次接收。准入使用条目已记录的身份，仍须符合执行时的运行契约。

普通异步 `user_turn` 在繁忙时或调用方指定 `submissionID` 时进入可编辑队列。指定的编号用作收件箱请求编号，采用相同的长度和去空白规则，空闲、重开或已移除后的重试仍返回同一条目。队列回执中 `pending` 表示当前仍占用待处理车道的位置，认领或离开队列后 `position` 为 -1。已认领条目按认领时的编辑内容返回。受理后可按会话中断。空闲且未指定提交编号的普通输入仍立即返回消息编号。指定消息编号、工具、格式或材料所属项目、仅保存和同步输入按直接输入契约处理。

模型标识和显式变体 `variant` 分别随原始提交保存，编辑、重排、停泊和恢复保留选择。省略模型时仍在准入时解析模型。同一会话内重放请求编号会核对初始车道和原始提交内容，返回相同条目的当前投影。改变变体属于不同请求内容，返回 `SessionInboxRequestConflictError`。

内部宿主使用 `SessionWake.wakeWithReceipt` 时，必须传入所属项目已经建立的会话编号。各入口负责创建或选定会话。唤醒沿用实际角色和会话体验，返回持有者启动与对应回复的回执。重启后按原会话和消息编号恢复。

持有者启动检查、生命周期资源和取得执行权的回调均绑定到被唤醒的会话。同一异步调用内启动其他会话时，各自按本会话的权属和执行轮次准入，原使命关闭只影响绑定它的执行。

带有业务轮次检查的持久唤醒附着到已有本地持有者时，在登记待回复消息和确认激活前，以同一事务核对当前持有者代次及本次唤醒的业务轮次。附着沿用已有生命周期，旧轮次的唤醒不能加入重开后的待回复列表。

使命唤醒恢复与原请求重放按同一打开事件定位关闭回执。只在该会话的打开事件之后、下一次打开之前取最新的关闭中或已关闭事件。使命再次打开或关闭后，旧请求仍返回原操作编号和原事件编号对应的 `MissionExecutionWakeClosedError`。

普通交互会话（`assistant`）与开放中的 `mission` 会话通过唯一持久化的 `SessionInbox`（`src/session/inbox.ts`、`src/session/inbox-admission.ts`、`src/session/inbox-runner.ts`）承接运行期提交的未准入消息，不再把运行期排队输入提前写入 `MessageTable` 的可变 `pendingDelivery` 行（内部宿主预物化唤醒如调度器 `SessionWake` 与 Task 根消息迁移保持原预绑定身份契约不变）：

- **双车道模型**：`next_turn`（按一次发送一轮 `one-send-one-turn` 顺序排队）与 `next_step`（安全步边界中途引导，不强杀在途 LLM 流或运行中工具，在最近 `SessionLoop` 步边界原子认领并物化为带 `deliveryLane: "next_step"` 标记的规范用户消息）。
- **原子准入与崩溃自愈**：主循环只使用与本次取消信号绑定的 `SessionPromptOwner` 代次。`claimAndAdmitSessionInbox` 在认领和准备结束后的提交事务内分别核对会话、持有代次与进程身份，失效时报告 `SessionPromptGenerationLostError`。规范用户 `Message`/`Part` 与 `admitted` 事件在同一 SQLite immediate transaction 提交；准入前若取消或失败则追加 `returned` 将原条目归还 `next_turn` 队头；若持有认领的进程异常退出，后续读/唤醒通过 `SessionPromptOwner.observation === "dead_or_reused"` 确定性回收认领。
- **停止即驻留（Park on Stop）**：`POST /session/:sessionID/abort` 默认保留队列（`clearInbox !== true`），取消当前执行后未准入条目进入 `parked: true` 驻留态，不自动续跑，等待用户在队列面板或 API 显式执行单条立即发送（`send_now`）、恢复全部（`POST /session/:sessionID/inbox/resume`）或清空（`DELETE /session/:sessionID/inbox`）。
- **清空前核对版本**。用户从界面或命令行清空时，`DELETE /session/:sessionID/inbox` 必须在查询中提交所审阅队列的 `expectedRevision`。清空事务核对两条车道共同的事件序号，包含失去执行者后重新归队的输入。条数相同的正文更改也需要重新审阅。版本不符返回 `409 SessionInboxClearConflictError`，重新读取后由用户再次决定。内部中断仍按执行者代次处理尚未准入的认领。
- **启动前停止**。异步用户输入和主动排队在回执交付前登记本会话、目录的执行预留。尚未取得持有权时停止只取消当时已登记的预留，等待它们释放；实际取得持有权前再次检查取消信号。队列驱动在取得持有权的事务中核对原唤醒范围。启动期间移除或清空该范围内的全部输入后，较晚的被动输入保持排队。编辑和移动保留原入队序号，后续主动提交或恢复可扩展本次范围。已经提交的规范消息保留原编号。后续输入有独立的唤醒范围。新的队列驱动启动时，如历史末尾是尚未绑定回复的普通直接消息，先接纳本次队首，再按已有批次规则生成一条回复，父消息为新输入。指定回复、独立唤醒、交付屏障和控制请求仍按各自契约处理。
- **明确清空**。单独清空包括失主的未准入输入，保留仍由有效执行者准备的批次。`clearInbox: true` 在停止时一并清空被中断代次的未准入批次。同一事务先归还该批次再清空，记录完整条目标识。停止后新提交的输入保留。
- **Mission 停止后恢复**。操作员停止后，如原队列仍有待处理或已领取但尚未准入的条目，后续用户输入可按原顺序追加。恢复全部、单条立即发送及新的主动输入只允许重新开启它们所针对的停止轮次。实际准入的第一条用户消息使用队列条目标识作为 Mission 操作员请求标识，与开启事件、唤醒原因、出队记录在同一事务提交。关闭中的操作、归档和删除均不提供此授权。重复提交仅返回原回执。普通会话和 Mission 在原请求结束后仍需在原项目内发布暂停状态，客户端可据此直接恢复。
- **停泊的后台通知**。使命重开时按恢复顺序先取首条用户发给使命的输入，其余条目保留相对次序和身份。仅有后台通知时继续停泊，恢复返回 `resumed: false`。指定通知立即发送不能授权重开，返回 409 `SessionInboxSteerUnavailableError`。已开启的使命和普通助手依旧按正常顺序处理。
- **跨轮次的唤醒**。使命操作员消息和进程恢复消息通过 `openedEventID` 归属执行轮次。消息持久化后、首次执行前已关闭该轮次时，原消息留在历史里。收件箱恢复先处理新输入，新的回复只认领当前轮次的输入。
- **侧聊来源**。会话归档以存在归档时间为准，包括时间值 0。会话详情与侧聊来源使用相同语义。准备复制历史前和写入侧聊的事务中均检查同项目的存活来源，归档与嵌套来源返回 `SideChatSourceError`，取消归档后可重新发起。
- **复制时的权限**。侧聊和未单独指定权限的普通分支继承提交时来源会话的规则。显式指定规则的普通分支及受委派的子代理使用各自的规则。副本创建后独立维护，不随来源的后续调整而改变。
- **待命与项目回收**。持久唤醒收到本次回复后释放独立项目租约。只有启动该代次的调用在运行时预留内等持有者退出。附着或重放同一代次的调用按本次回复和取消收尾结算。待命期间可以回收项目实例。仍在待命的代次可在原项目重新初始化，已交还执行权的对话由新代次接续持久历史。取消和进程收尾仍等待原持有者退出。
- **普通对话的待命保留**。进程按最近活动保留最多 8 个可释放的顶层 assistant 对话循环，单代次积累 128 个助手消息回执后也在空闲点正常释放。活跃轮次继续持有完整回执。附着者、预留、控制等待和运行契约受原所有权约束。释放前在写事务内核对持久代次和唤醒条件，按正常完成路径移交并发收件箱唤醒。任务、使命及子会话的代次由原生命周期管理。状态缓存保留可核对的弱身份，只有活跃所有者持续持有取消信号。
- **新一轮与中途更正**：只有当前轮的步边界可以一并准入本步的多条更正。开启新一轮时，尚未消费的更正按面板顺序转到下一轮队首，每轮只认领一条。驻留时点单条立即发送，两条车道均可选。整理车道及将选中条目移至最前在同一事务内完成，其余各项按原顺序逐轮交付。转移使用原 `moved` 事件，保留请求身份。
- **队列重排**。执行中仅对 `next_turn` 排序。暂停时按恢复顺序对两条车道一起排序，移动与上述车道整理使用同一事务，仍等待显式恢复。移动位置 `toIndex` 从零开始。箭头移动携带 `expectedNeighborID`，表示预期与目标位置的相邻条目交换。若顺序变化使相邻关系失效，返回 409 `SessionInboxMoveConflictError`，原队列完整保留。
- **待机与跨进程唤醒**。仅排队（`wakeup: false`）可供正在运行的执行轮次在安全边界读取，但不能单独启动待机轮次。主动入队、提升或显式恢复在同一写事务登记现有持有代次的 `inbox_wake_seq`。待机只接收登记范围内仍待处理的输入，回到待机时按会话、代次和原序号清除已完成请求。已有持有者从同一数据库接手。并发启动在实际认领执行权时再次区分等待原始结果和队列交接。队列执行器遇到已接手的持有者即结束本次启动，等待指定回复或摘要的调用仍按原目标等待。释放后不向新持有者转移旧请求。
- **收尾期间的唤醒**。停止或进入收尾时按当前代次设置 `inbox_closing` 并清除旧唤醒。关闭期间主动更正在提交时转到下一轮末尾，显式恢复即使队列序号不变也重新登记。重复停止可撤销其前已登记的请求。同一次停止的后续收尾保留新请求。只有正常释放时取回的关闭后请求，且相应范围内仍有待处理输入，才可在原项目启动接手者。会话删除与强制清理不发起交接。
- **释放期间的唤醒**：当前执行已取消或已关闭接收时，恢复全部、立即发送和新的主动输入共用一次释放后唤醒。若独立项目的旧驱动仍在收尾，保留唤醒直到该驱动可再次接管。驱动启动前的多次唤醒在接管时合并，后续单独停止仍会驻留。进程重启按持久队列显式恢复。
- **提交前的取消**。协议操作通过参数校验后、进入执行或入队前检查调用方信号。用户输入在准备前和实际写入事务内检查同一信号，覆盖仅保存、同步回复、后台提交及子代理输入。已撤回的提交返回调用方原始取消原因。已提交的持久消息保留原有交付语义。
- 会话唤醒和执行中止桥独立观察调用方信号，共享同一取消原因。其他监听者结束原事件传播时，已取得执行权的会话和任务仍按原有范围中止。
- **用户轮次的取消和结算**。需要回复的 `user_turn` 共用持久输入、执行登记与持有者捕获。同步提交等候该轮回复，异步提交返回接收回执，由后台继续结算。仅保存无需申请执行。调用方信号可取消本次取得的执行权，停机信号沿用进程取消来源。已交给现有持有者的输入不会把该持有者的取消权交给提交者。与收件箱排空及持久化唤醒一样，按项目目录、会话、输入和持有者信号核对归属。执行已中止时等待对应持有者完成资源收尾。正常答复完成后仍可待命接收下一轮。
- **跨进程答复**。持久化唤醒在本地取得执行信号时即可兑现激活回执。若由另一进程执行，核实答复确实完成并接受原输入后，以助手消息编号兑现激活。等待者取消只结束自己的等待，释放本地订阅。等待者不持有对端的取消权，也不等待后来启动的本地执行。对端失效后仍按原输入和持有者代次重新准入。
- **中止信号的原因**。异步会话和派发准备在生成持久化取消来源时保留原信号的有效文字。未提供文字或只有空白时，记录标准中止说明，仍按实际调用方、会话和输入结算。已有结构化来源的请求编号与原因保持原值。
- **接收回执幂等**：同一会话已接受的相同 `requestID` 与内容重试时，返回原条目身份及当前队列投影。重试已准入、仍排队或已移除的条目都保留停止后的驻留状态，取消收尾也只有新提交可以登记后续唤醒。同一标识的不同内容仍返回 `SessionInboxRequestConflictError`。
- **更正请求身份**：收尾期间提交的 `next_step` 仍以调用方的原始车道参与去重。接收和移到 `next_turn` 队尾以 `enqueued`、`moved` 在同一事务中记录，读者只看到最终队列。后续重放不受归属释放、编辑、提升或移动的时点影响。
- **交互提交保序**：支持Inbox的当前Session在运行、正在停止或已有待处理输入时，输入框继续通过唯一Inbox准入；已有待处理事实同时包含该Session的规范两车道及尚在提交的请求。停止时本地transport请求被移除、活动控件暂时消失或`parked`尚未变化，都不能让后来输入直接物化并越过队头。停止/驻留期间默认下一轮；仅真正运行时保留用户的queue/steer选择。完全idle且没有待处理输入时才使用普通立即准入，其他Session/Project的队列不参与当前输入选择。
- **队列原文编辑**。待处理用户输入使用一个多行编辑器。连续的用户正文可原位更正，只有附件时可在首部补正文，保留附件时也可清除正文。空白指令按清除处理，仅有正文的消息必须保留有效文字。文件隔开的多段文字、控制和上下文内容、非用户来源保持只读。服务端在写入事务内只替换已核对的正文，`edited.parts` 始终保存更正后的完整消息。其他进程回放、认领和恢复时沿用相同的附件顺序、身份和展示属性。原始入队记录保留请求身份。非空白原文保留换行和首尾空白，非空校验和预览摘要不得改写原文。Enter 保存、Shift+Enter 换行，输入法合成中的 Enter 保持原生行为。取消编辑保留已保存的正文和附件。
- **暂停期间的修改**：当前会话暂停队列中的原文经修改后，队列栏提示先保存或取消。恢复全部、单条立即发送和通过主输入框发送新消息都会唤醒队列，三个入口均须等待修改处理完毕。已离队条目的本地草稿可复制或丢弃，不影响在队条目与新消息。此约束仅作用于本地唤醒操作，其他会话、外部客户端和运行中的执行轮次保持原有语义。
- **同一消息多端编辑**：`session.inbox.update` 的 `edit` 必传 `expectedText`（打开时的完整原文，多段文本以两个换行连接）和目标 `text`。事务内按两条车道中的当前条目核对，底稿相同方可写入。目标已是现有全文时直接返回当前视图，其他旧稿返回 `409 SessionInboxEditConflictError`。顺序、其他条目的变化不影响保存。编辑器跟随未改动的原文，冲突时保留草稿并展示已存版本。此时回车不覆盖，取消保留已存版本，显式覆盖仍须核对正在比较的已存原文。已离队按 `SessionInboxItemNotPendingError` 单独处理。
- **队列读取一致性**。调度和对外读取均在一次同步读事务内核对条目及有序事件。按事件序号和同会话原件身份还原车道、编辑及认领，只有待处理和认领中的条目需要展开正文。队列版本、待处理的下一轮输入、步骤插话和当前认领必须属于同一数据库快照。跨进程提交由下一次读取接纳。一次队列写操作在同一事务内只还原一次顺序，追加成功的事件沿用历史事件的归约规则推进本次结果，事务之间不缓存队列。
- **Continuous Goal 礼让**：目标范围内的会话仍有排队或已认领但尚未准入的输入时，`goalContinuationFrontier` 在规划与实际准入时均暂缓新续轮。执行器只领取待处理车道上的输入。判断车道和认领状态时沿用同一归约器，省去只改变正文的编辑事件。写入及发布视图仍使用完整版本。
- 目标只使用所属会话本地输入判断执行进度、重试、恢复与后续模型选择。分支与侧聊的复制历史仍可见，`copySources` 为空数组也属于副本。只有复制历史时，首个目标从本会话配置开始，不接管原会话的交付。
- **传输与快照一致**：`session.connected` 快照内联 `conversationSnapshot.inbox`，后续状态变化通过 `SessionInbox.Event.Updated` 经 `session-mirror` 以临时协议事件 `session.inbox.updated` 推送给连接端，前端以单调递增的 `revision` 守卫防止乱序覆盖。 本进程在最外层事务提交后发布对应视图、通知等待者并处理启动或取消后的恢复。准入使用与规范消息一起提交的版本，不等待消息补全后再次读取。读取视图时，条目和事件取自同一事务。其他进程只提交队列操作时，会话流在外部数据库提交通知后检查所选会话的队列序号。序号前进时按已提交事实重新投影队列，通过同一临时事件传递。暂停和恢复等活动状态仍可在相同序号更新。

## 应用组合根与运行时依赖图

命令行、服务端和桌面内嵌服务的入口在启动命令、取得项目租约或驱动恢复前导入 `packages/opencorvus/src/application/composition.ts`。组合根先加载同目录的 `project-composition.ts`，再安装控制面工具加载器、项目初始化与清理、会话与收件箱执行、Mission 派发与恢复以及调度恢复操作。安装只绑定操作，实际调用时才加载对应实现。

- `packages/opencorvus/src/application/execution.ts` 定义各领域的类型化绑定。每项操作集同步安装一次并冻结。重复安装或在安装前读取都会报错。调用方通过绑定获取操作，执行域之间无需相互导入具体实现。
- `packages/opencorvus/src/application/project-composition.ts` 安装项目生命周期、配置副作用、部署健康、扩展、回放资源和阶段工具工厂。独立压实可以准备项目资源和校验配置，无需启动会话或任务驱动器。
- `packages/opencorvus/script/check/module-topology.ts` 对生产模块的静态运行时导入、再导出与字面量 `import()`、`require()` 构建组合图。**含环强连通分量（Strongly Connected Component，SCC）必须为零**。多模块环、单模块自环以及只在组合图中闭合的混合环都会使 `bun run check:module-topology` 失败，覆盖所有子系统。检查器另报静态、纯动态及涉及 `server/server.ts` 的环，列出出错分量的模块和内部边，同时检查禁用依赖与独立进程冷导入。

## 业务无关 `AgentLoop` 微内核与领域适配器边界

核心 ReAct（Reasoning and Acting，推理与行动）单步状态机、上下文预算/压缩熔断算法与 Stream-then-Execute 工具执行管道独立沉淀在 `src/runtime/agent-loop.ts`、`src/runtime/turn-budget.ts` 与 `src/runtime/tool-pipeline.ts` 中，并通过清晰的 `TurnStepAdapter` / `TurnCycleAdapter`契约与上层业务域解耦：

- **强制单向拓扑红线**：`src/runtime/agent-loop.ts`、`src/runtime/turn-budget.ts`、`src/runtime/subagent-runtime.ts` 与 `src/runtime/tool-pipeline.ts` 严禁直接导入（含 `import type`）`src/orchestrator/`、`src/engine/`、`src/mission/`、`src/expert-squad/`、`src/agent/`、`src/scheduler/`、`src/protocol/` 下的任何模块；该边界由 `bun run check:module-topology` 机械检查并把 `src/runtime/agent-loop.ts`、`src/runtime/subagent-runtime.ts` 与 `src/runtime/tool-pipeline.ts` 列入 `cleanImportEntrypoints`。
- **Stream-then-Execute 两阶段工具管道（`src/runtime/tool-pipeline.ts` + `src/session/processor.ts`）**：
  - 预检和执行的回执按原始提案位置交给后续模型步骤。预检失败的错误回调只执行一次。任一回执写入抛错时，监视器仍覆盖同一批已启动的全部执行，待它们结算后向调用方抛出原始单项错误或按提案顺序组合的多项错误。
  - 每个活动执行循环独立持有 `ToolLoopState`。同一轮多个处理器步骤共享有界重复调用历史和中途断流恢复次数。重复历史至少容纳当前工具硬阈值加一次的完整最长周期，长轮询和普通工具使用各自的执行策略。结束或进入待机后，新执行重新计数，旧执行的清理仅作用于自身。重复判定保留数组顺序，按对象键规范化执行参数，同批按签名累计。除显式声明 `comparisonOutput: null` 的轮询工具（如依赖 `progressKey` 表达状态的实时后台 `process` 轮询与后台启动）外，工具默认根据实际输出或完整错误信息判定进展。命名错误同时比较完整结构化数据。时间戳、耗时和十六进制标识可能是业务数据，通用判定保留原值。前台 `bash` 比较退出码、拒绝标志与交付正文，仅在确认非零退出且命令已执行时，从比较值中消除日志行首的时间戳和末尾执行计时差异，历史和请求仍保留原文。工具管道与服务方流式结果共用提醒及结构化记录，调用编号和追加的提醒不参与比较。跨步重复在软阈值至硬阈值区间默认采用非阻塞 `advisory_allow`（允许工具正常执行；仅在结果仍与前周期完全一致时，把提醒以 `<system-reminder>` 追加进该次持久化工具结果或失败信息，UI、后续每一步的模型输入与压缩读取同一份文本，重复判定指纹仍基于工具原始输出计算），仅对同一步并行重复、实时后台紧轮询及显式声明 `skipOnSoftWarn: true` 的高成本创作工具（如工作簿创作）直接跳过执行；持续无进展超过硬阈值后仍触发硬熔断止损。三层保护（`advisory` / `soft_warn` / `hard_break`）通过 `ToolPart` 元数据 `repeat_call_guard` 同步投影到既有 `SessionEventLog` `tool_result` 载荷（零新增事件行），并由 `SessionEventLog.evaluateHarnessScorecard` 统一量化硬熔断触发率。文件读取比较实际返回的页和本次读取的文件修订，目录比较有序页，首次附带的目录指令独立于进展比较。工具明确报告结果不可比较时结束该重复周期。
  - 可比较的成功工具结果在正文或工具声明的进展字段之外，按交付顺序比较每件附件的内容地址、媒体类型、文件名与展示形式。会话、消息与分片编号不代表进展。显式禁用结果比较、不可比较的观察与同一步尚未完成的重复请求沿用各自原有规则。
  - 会话的系统指令快照同时保存已渲染的正文和实际贡献正文的本地文件身份，含递归引用。目录读取按该快照与已交付的工具记录去重，当前配置中的路径或空文件本身不代表模型已收到内容。清除会话快照时同时清除这些身份。同一批或并行读取成功后按文件登记，失败重试沿用原有领取清理语义。
  - 单文件、批量与附件读取共用同一指令交付步骤。目录内按 `AGENTS.md`、`AGENT.md`、`CLAUDE.md` 顺序选首个文件。读取全部成功才领取指令，真实工具输出中的指令段由 `metadata.instructionStart` 定位，`loaded` 仅在该段已交付时参与去重。微压缩按码点计算需保留的指令段，使用原有裁剪回执重放。
  - `experimental.chat.messages.transform` 只变换当前请求的消息副本。原地编辑与替换列表在模型和工具侧使用同一结果。历史工具回执仅当原指令段仍完整可见时参与本次去重。插件调整后的指令位置和来源不回写历史。
  - `read` 在读取文本时计算完整字节的修订。直接调用在附件处理、目录指令成功后交付。工具批次中的预读和普通读取由各自的调用持有待登记的版本，只有该项成功回执提交后、下一串行波次开始前才登记为会话的写入依据。丢弃预读、流重试、未交付取消、规则加载失败与回执失败均保留原有观察。脚本内部的读取以脚本为直接消费者，允许其随后按已读版本写入，外层汇总指令时不重复登记。
  - 同一会话的后台进程由 `BackgroundProcessRegistry` 登记。完整标识精确定位，系统进程号复用时指向最近登记。显式停止、就绪前取消、租期到期和会话移除共享同一次停止请求。收到退出通知时已有停止请求记作 `stopped`，否则为 `exited`，重复请求保留原始退出码与结束时间。清理失败不能单独证明进程已经退出。
  - 工具批次在等待写入进度之前持有执行器已启动的有限期限，在该调用的最后进度和成功或失败结果结算后释放。并行调用各自持有，调用方取消仍立即生效。终端命令在执行准备和进程启动前发布本次期限，覆盖启动、等待和物理清理。显式后台启动的就绪观察和前台让出共用交接期限，交接后由后台租期接管。执行器未声明期限的操作仍使用工具空闲计时。
  - 管道、伪终端与持久终端的显式后台命令从启动登记时开始计算 `leaseTimeout`，前台命令通过 `yield_time_ms` 让出时才开始计算后台租期。持久终端按命令独立计时，排队、命令执行和终端空闲分别受调用期限、当前命令期限和空闲回收期限约束。就绪期内租期已满的命令同步交付超时结果。
  - 压缩交接中，命令的停止原因和实际退出码分别取自同一工具回执。即使退出码为零或未报告，也保留超时或取消原因。重开核对时，已停止的后台命令不作为待找回的运行句柄。
  - 后台进程每会话保留 32 条、每实例保留 128 条。运行中句柄可暂时超过保留上限。登记和首次结束时检查容量，优先淘汰超限会话中最早启动的已结束项，实例超限时淘汰最早结束项。已经取得该对象的等待者仍能收到本次退出或停止回执。
  - `process` 列表超过工具正文预算时，预览保留进程和持久终端的标识、状态和计数，省去命令正文、说明与目录。极长状态清单仍受通用预览上限约束。脚本消费完整列表，有权读取完整输出时随预览提供归档位置。
  - `process` 的输出与输入回显共用分页回执。`next_cursor` 计 UTF-16 代码单元，字节计数为 UTF-8 字节数。`has_more` 仅说明当前快照在游标之后仍有缓存，`truncated` 标识所请求的前缀已滚出，运行状态独立报告。游标等于当前末尾才进入等待，超出末尾立即返回带可用范围的错误。
  - `process` 的正时长等待在读取或写入前持有有限工具期限，避免较短的通用空闲计时打断请求的等待。显式零等待仍立即取页。等待期限只管本次调用，已有后台进程保留自己的租期。
  - 持久终端按实际登记处理读取、输入和停止，输入回显从本次命令获准执行时的游标开始。附带输入结束信号的命令即使先交接后台，完成时仍关闭终端。命令结束并关闭终端后，可沿原游标继续读取保留的输出。关闭记录只占原有界缓存，同名重开时替换，达到容量时先于活跃登记回收，会话与实例退役时清除。
  - 后台命令通知绑定本次命令的独立编号。读取终态或显式停止只领取当前命令的通知。后续命令及重置后同名终端的命令保留各自的通知，终端内的命令计数不决定通知身份。通知中的输出只取本次命令开始游标之后的完整字符，分页读取仍沿用终端的累计输出。
  - 退出通知入队时重新核对原进程登记或持久终端和命令的身份。记录已淘汰、终端被替换或已开始另一条命令时，通知仍交付原退出状态和输出尾部，并说明原标识已经失效。
  - 管道与伪终端以实际交给后台运行的结果决定是否通知。启动观察期内已同步返回的终态由该次工具回执交付。退出后在收件箱提交之前已被同步读取或停止的执行，按同一次领取处理。
  - 已交接后台的命令因租期到期而停止时，管道、伪终端和持久终端的末页与完成通知都保留 `termination=timeout` 及实际退出码。持久终端在完成关闭清理并绑定领取回调后唤醒等待末页的读者。用户主动停止和会话退役仍走原有回收路径。
  - 持久终端中的后台命令自行退出工作进程时，按本次命令的实际退出码和输出交付结果。主动停止或重置发起的退出归原操作处理。移除登记本身不表示命令已经结束，原有读者按当前命令的结算、输出到达或等待期限返回。
  - 持久命令在交接时取得通知编号。启动、进程列表、读页和完成通知共享该编号。主循环仅在进程发信人已报告关闭、终端名和命令编号均与最后观察吻合时，从待核对集合移除该终端。迟到的结果不能替代同名后继终端的状态。
  - 交互输入仍按普通工具的重复阈值处理。只比较这次实际返回的完整非空正文，按回执正文长度排除耗时、游标和空结果提示。仍有缓存待读或请求内容已滚出时，本次片段不用于认定进展。
  - 工作簿创作的重复比较使用已解析的工作表。结构化汇总显式指定当前工作表与省略来源指向同一组单元格，计为同一输入。跨表引用、版式、数据、文件名及图表仍参与比较。原生写入与持久化保留请求中的显式来源，阈值沿用普通工具规则。
  - **Phase 1（流式传输 + 前导只读工具提前并发派发）**：通过 `projectWireToolsForStream` 向 AI SDK `streamText` 仅投影剥离 `.execute` 回调的 wire tools，受 `withLLMActivity` 与 `session_llm_idle_ms` 守卫，保留对 Provider 原生工具或直出 `tool-result`/`tool-error` 流事件的兼容结算。针对位于单步前导只读前缀（尚未出现任何可写、外部或非白名单调用前）且经 `isSpeculativeStreamReadOnlyBuiltin` 确认属于工作区内零副作用、零弹窗的内置观察工具（`read`/`glob`/`search_code`/`code_intel`/`todo(read)`/`memory(只读)`/`skill`/`mission_skill`），在 `case "tool-call"` 到达时即通过 `startSpeculativeToolExecution` 随流启动受控内存态预执行（`AbortController` 联动流生命周期、不提前落库完成态）；流重试或断连时立即中止丢弃零副作用，写工具、自定义/MCP 工具与写后读严格留在 Phase 2。
  - **Phase 2（Harness 批量执行与波次间 `next_step` 抢占）**：流正常结束后由 `executeCollectedToolCalls` 在独立的 `createToolExecutionBatchMonitor`（`session_tool_idle_ms` + `holdToolExecutionDeadline`）下先按工具执行模式划分为有序波次（连续 `ordinary` 只读调用共享并行波次，`serialized` / `after_siblings` 独占顺序波次），逐波次评估 Doom-Loop（若预检拒绝则立即中止并丢弃对应预执行句柄）、按需触发 `Snapshot.track()`、直接复用 Phase 1 已启动/在途的只读 Promise（避免二次执行）。当已执行完至少一个前置波次且检测到会话收件箱存在待消费的用户中途纠偏消息（`SessionInbox.hasPendingNextStep(sessionID)`）时，立即抢占后续未启动波次：取消投机预取、不为未启动波次记录重复守卫或拍摄快照，并为剩余未执行调用写入非致命 `ToolWavePreemptedError` 跳过回执以提前收敛进入下一轮消费纠偏输入。重复调用守卫在同一 `inputMessageID` 轮次内跨 >120 秒审批或长推理间隔保持计数，并在输出比较前剥离挂钟时间戳与毫秒耗时噪声、绑定进程退出码状态标签。
  - **中止时的工具回执**。已派发的调用如果在停止期间返回了最终结果，仍以原调用编号持久化该结果，包括部分执行的动作清单。已中止的批次保留原取消原因，停止后续派发和模型续步。未派发或因中止抛错的调用由原有未结项处理路径收敛。
- **Prompt 装配归口（`src/session/prompt-assembler.ts`、`src/prompt/capability-guidance.ts`）与单源工具调度（`src/tool/dispatcher.ts`）**：`composeSystemPrompt`、`assembleRequestSystemPrompt` 与 `captureSessionUsageHook` 统一收口所有业务系统提示拼装与持续目标用量捕获。主助手（`coding` / `chat` / `work`）采用三层可组合静态前缀装配：Layer 1 角色无关通用核心（`src/session/prompt/system.txt`，受 `config.prompt.core_header` 覆盖）+ Layer 2 互斥角色身份（`coding` 与 `chat` 各自持有专属身份并共享 `software-engineering-discipline.ts`，`work` 仅持有知识工作与成品交付身份，零 Coding 继承）+ Layer 3 按同一次 Revision-0 能力解析（`permanentToolIDs` 与仅在含 `capability_search` 时存在的 `deferredToolIDs`）确定性生成的 `renderCapabilityBoundGuidance`，使精简档案不再出现不存在工具的指导且动态 `capability_search` 激活零 `system[0]` 漂移；`src/session/llm.ts` 退化为纯流式传输准备层（支持 `systemPrecomposed` 与 `toolsPreResolved`，且 `LLM.resolveTools` 与 `toolSwitchAllows` / `CapabilityRules.evaluate` 严格同源）；`src/tool/dispatcher.ts` 统一承接 Registry、MCP、Read-Only PTC 与 Extra 工具的 `tool.execute.before`/`after`/`failure`、MCP App 生命周期、Part 印章与单次附件落盘；`src/tool/surface-resolver.ts` 与 `src/tool/execution-mode.ts` 各自以单一 `WeakMap` 持有表面元数据与声明式协调元数据（`allowMultipleSameCommand`），消除硬编码业务工具名；单消息 `input.tools` 仅持久化于 `Message.User.tools` 并与 `session.permission` 正交求交，永不覆写会话级权限规则。
- `HarnessPort` 快照的 `busy` 与事件流的 `stopWhenIdle` 共用执行状态。已经接手工作的队列驱动、被唤醒的本地待机执行者和异步用户轮次均应等待本次工作结束，单纯待机仍为空闲。`pendingInboxCount` 计入两条车道和已认领但未准入的输入，读取计数不修改持久队列。
- `HarnessPort` 在提交和快照读取时按当前项目查找活动会话。持久和实时事件流共用事件来源，在开始迭代时核对项目。直接进入循环、创建压缩控制和执行压缩同样按当前项目检查会话，压缩指令路径采用该次有效配置。跨项目访问返回与当前项目中找不到会话一致的 `NotFoundError`。
- **事件驱动等待（`SessionWakeHub`）、后台响应式唤醒（`BackgroundWakeup`）与持久 Shell 单轨化**：`SessionLoop.waitForUserMessage`、`waitForPeerPromptOwner` 与 `SessionHarnessDriver.events` 统一通过 `src/session/wake-hub.ts`（`SessionWakeHub`）消费多源唤醒；后台派发的 `delegate_agent(background: true)`、移交后台后自然结束的 `bash(background: true | yield_time_ms)` 与 `process(action="input")` 在持久终端启动并移交后台的命令（共用 `BackgroundWakeup.bindProcessSettlement`，普通进程写入仅沿用原命令归属）在结果尚未被领取时通过 `src/session/background-wakeup.ts` 向父会话 `SessionInboxRunner.enqueueAndWake` 幂等投递 `sourceKind: "subagent" | "tool_context"` 参与者消息以响应式唤醒空闲会话，并在父会话提前同步消费（`wait`/`apply`/`discard`/`cancel`/`output`/`stop`）时自动撤销未认领唤醒项；`BashTool`（`src/tool/bash.ts`）以 `PersistentShellRegistry`（`shell_id`）作为唯一持久 Shell 事实来源（已退役旧双轨 `persist_env` 与模块全局 `ShellSessionState`），复用持久 Shell 时不重复创建沙箱网络代理或二次包装，PTY 驱动独立沉入 `src/tool/bash-pty.ts`。
- `opencorvus session rollout <sessionID>`（`src/cli/cmd/session.ts`）在 `--summary` 分支调用 `SessionEventLog.readSummary` 聚合会话事件，默认导出分支调用 `SessionEventLog.exportJsonl`。
- **领域边界**由 `orchestrator/task-root-turn-adapter.ts`、`agent/worker-turn-adapter.ts`、`session/conversation-turn-adapter.ts` 分别负责调度者、工作代理和对话策略。`session/interrupted-assistant-recovery.ts` 负责中断恢复，待机状态由 `SessionInbox.isSessionActive` 判定。交互式编码和对话使用精简验证指引，完整任务、Mission 与 Work 保留交付验证，辅助角色保留独立指令。
- **执行状态**按会话、输入和实际持有代次维护。相同代次对相同任务归属的连续同值通知共用一次发布，重试后的恢复和状态变化照常发布。新持有者重试同一输入时建立自己的执行状态，历史结算仍指向原输入。同一发布链上的订阅者再次确认当前或上级发布时直接返回，含异步回调。外部并发确认等待原发布完成并收到真实失败，历史输入的并发同值结算也共用在途发布。投递未接纳前的状态按数据层约束处理。
- **执行循环**使用单一路径。会话适配器的 `beforeStep` 提供已接纳的消息及执行轮次，`executeStep` 组织模型请求，`afterStep` 根据已落盘事实决定继续或返回。任务、专家团、输入和恢复策略留在会话侧。循环处理计步、终止、取消和返回值。提示组装直接使用 `Message.toModelMessages` 的真实投影，专用的工具结果检查使用同一实现的 `toModelProjection`。
- **`Stop` 与 `PostToolUseFailure` 生命周期钩子控制流**：`Stop` 钩子携带 `stop_hook_active` 与 `stop_hook_block_count` 载荷并兼容 Claude Code 嵌套 `hookSpecificOutput` JSON 响应；当钩子返回阻断决策（退出码 `2`、JSON `decision: "block" | "deny"` 或 `fail_closed` 失败）且未达连续阻断上限（`MAX_CONSECUTIVE_STOP_HOOK_BLOCKS = 8`）时，`SessionLoop` 在助手完成前决定续步，在同一事务提交该步骤与真实可见的 `author: "hook"` 输入。普通被拦步骤保留完成时间和原始 `step-finish`，不写最终 `finish`。任务根已提交的激活、已生效的工具控制保留其独立结算。后继助手用控制引用的前一助手受理集合加上控制消息自己，终态回调、跨进程重放和重启恢复共用 `acceptedInputMessageIDs`。钩子继承原请求格式，连续阻断次数来自已持久化的钩子记录。`PostToolUseFailure`（`tool.execute.failure`）在内置、MCP 与扩展工具错误路径上同步有隔离地 `await` 执行，并将 `<hook-feedback>` 诊断附加至可恢复工具错误回传模型。

自动续跑沿用原输入中已经由 `PanelSurface` 验证的调用来源。习惯质检返工、
声明式 `Stop` 阻断和结构化输出重试均将这一来源写入本轮新消息的
`extra.surface`，后续执行从该消息取用。每次续跑有独立消息标识和控制信息，
不会复制先前的输入身份或唤醒理由。缺少合法来源时不补设默认值。
调用方身份、可用工具与具体动作的授权继续由原有执行路径分别判定。

## 统一子代理执行原语（`SubagentRuntime`）与声明式 `AgentProfile`

会话内委派子代理（`src/tool/delegate-agent.ts`）、专家团 Worker 执行器（`src/agent/runner.ts`）与 Task 编排器（`src/orchestrator/agent.ts`）共享同一业务无关子代理运行底座 `src/runtime/subagent-runtime.ts` 与声明式角色配置 `src/agent/profile.ts`：

- **`SubagentRuntime` 原语、正交 `Session.fork` 谱系（`src/session/fork-lineage.ts`）与单一工作树生命周期所有者（`src/session/subagent-worktree.ts`）**：`SubagentRuntime` 统一提供 `spawn` / `resume` / `fork` / `cancel` / `awaitResult` 以及共享的 `createCancellationOriginResolver`、`bridgeAbortSignal`、`subscribeSessionStreamErrors`、`verifyPromptGenerationOwner`、`extractTextHandoff`。`Session.fork` 按 `purpose: "fork" | "side-chat" | "subagent"` 严格解耦独立对话分支与执行子代理树：普通会话分支（`purpose: "fork"`）作为独立根会话（`parentID: undefined`）落盘类型化 `metadata.fork`（`SessionForkLineage`），继承源会话对话体验身份（`chat` / `work`）、`EffectiveConfig.overlay` 与 `permission`，支持 `full`、`settled`（`settledOnly`）、包含闭合边界 `throughMessageID`（与 `SessionRewind.rewindAndFork` 严格同点对齐并闭合 `acceptedInputMessageIDs` 与压缩检查点依赖）及按时间轴匹配的排他边界 `messageID`，在同一事务内保持跨午夜历史字节恒等、重映射 `CapabilityRevealReceiptV3.occurrence_id`、逐段继承已复制检查点前后的技能基线、同目录项目记忆基线和历史工具裁剪回执，按新消息与分片标识重绑回执、恢复分支点 `TodoStore` 快照，并支持 `isolation: "worktree"` 托管 Git 工作树创建与跨代祖先删除墓碑保留（`$.fork.sourceSessionID` / `$.fork.ancestorSessionIDs`）；执行子代理（`purpose: "subagent"`）则保持 `parentID: source.id` 子树归属与 `metadata.forkedCacheAffinityKey`；`LLM` 向 `ProviderTransform.options` 传入 `Session.cacheAffinityKey` 以保持跨分支与子代理的热 KV 缓存分片亲和（审计头 `x-opencorvus-session` 仍为真实 `sessionID`）。`src/session/subagent-worktree.ts` 统一治理 `delegate_agent` 与 `SessionHarnessDriver`（`HarnessOp.subagent`）三动词契约：`cancel` 仅停止执行并保留工作树与分离 HEAD 提交（已终态会话返回 `already_settled: true`），`resume` 严格在活跃隔离工作树内续跑（已丢弃/缺失时显式报错，绝不回落父目录），`discard`（`destructive` 权限）为唯一显式物理回收入口并在 `Session.Event.Deleted` 时自动清理残留工作树。取消桥接显式区分瞬态单会话取消（`cascadePolicy: "never"` 或非任务级 `task-wide-only`，保护后台分离 Worker）与任务级自底向上树级联取消（`Session.treeInProject` 逆序）。
- `delegate_agent` 创建隔离工作树时，在分离的 Git 提交上复制父工作区未提交的已跟踪变更与未忽略的新文件。顶层 `node_modules` 和 `.venv` 可通过目录链接共享。工具定义和子会话简报使用同一说明。恢复继续使用原工作树，父目录后续修改不重新导入。
- 工作树盘点、丢弃回执与应用共用净变更清单。提交历史单列。路径按 Git 零字节分隔格式读取，重命名覆盖原路径及新路径，选择具体文件时按字面匹配。首次应用比较继承基线，保留工作树后只更新成功应用路径的父子版本。后续应用使用这些版本检测冲突。
- 工作树清单超出预览预算时，取消、丢弃、应用和冲突回执保留操作结论、子会话编号、工作树状态与相应的文件或提交数量。应用冲突还保留第一项冲突，应用警告保留首尾。可读取的完整原件由同一工具输出路径定位。
- 工作树的冲突检查和已跟踪文件差异按路径参数开销分批交给 Git。每批均按字面路径查询。整批变更通过父目录冲突核对后才可写入，差异预览仍共用一个长度和脱敏窗口。
- 普通文件按全部字节流式确定版本，只有路径查找确认不存在才视为删除。父目录已具有目标版本时沿用当前文件，应用清单与撤回记录只列出本次实际写入或删除的路径。保留工作树时两侧已一致的路径也计入下一次比较的基线。历史大文件采样值不能证明完整内容，无法确认一致时保留现场并报告冲突。
- 将子工作树变更应用到父目录时，先获取本实例全部目标文件的写锁，再对照已保存版本或 Git 基准检查父目录。任何目标冲突都保留整批变更供复查。
- 应用沿用调用工具的取消信号。等待目标锁或检查冲突时收到取消，在开始提交前交还原取消原因，保留工作树。进入提交后，按整批更新文件版本、检查点和应用回执。
- 同一实例的写入、编辑、补丁、工作树应用与检查点撤回按规范化文件路径串行。多文件操作按稳定次序取得写锁。携带取消信号的操作在排队时取消，立即交还取消原因并释放已取得的锁。该等待者的后继仍须等待原持有者退出。已开始的写入保留各工具自己的提交、回滚和检查点语义。
- 待命唤醒和连续模型步骤复用循环时，每个模型步骤在请求准备阶段按原项目和会话重读当前存活的 Session，工具清单、能力授权、技能和执行使用同一份会话权限。已经准入的执行保留自身生命周期。
- 会话内委派的 `read_only` 可以在创建、分叉或后续恢复时收紧。续跑在同一事务中验证子会话、父级、项目、委派归属和工作树状态，保存权限及只读标记和角色配置编号。以后省略该参数或传入 `false` 都保留已收紧的限制。并发提交使用最新持久状态，过期的可写请求得到明确错误。单轮工具开关独立存入本轮输入，提示循环不再改写会话权限。
- 创建、分叉与续跑共用同一份执行输入构造。每次只读续跑在父代理发出的同一条可见简报里说明当前限制并保留后续任务全文。可写续跑直接传递后续任务。只有创建或分叉时发送完整的初始协作说明。
- 同进程恢复同一子会话时，在异步解析和权限写入之前取得该会话的启动预留，登记运行或准备失败后按令牌释放。既有待命循环可接收下一轮。正在执行、重试、连续交接、关闭、结算、已被预留或另有存活进程持有的会话不能同时启动托管续跑。其他子会话仍可并行。
- 会话内委派在重开后按本轮输入的时间和受理关系查询最终回复。列表、单项、等待和取消共用同一读取，批量等待在一个读事务中取齐缺失的运行和正文。普通工具步骤和压缩摘要不能交接。未结算或中断归为 aborted，模型硬错误和空白交接归为 error，完成项保留真实回复编号和正文。实时与重开共用 `runtime/run-error` 的错误分类。
- 分叉子会话只从自身写入的输入恢复委派。带 `copySources` 的历史可供阅读，空来源数组也表示副本。分叉已提交、首条本地输入尚未写入时，等待返回中断，后续可以按既有子会话编号续跑。
- 复制上下文保留原文和来源，直接交付责任留在源会话。复制输入不计入目标队列，也不随目标会话的新请求受理。真实待交付输入早于新请求时可随本轮受理，执行中到达的输入留待下一轮，压缩前选定的输入在正式受理前保持可见。若重开时较新输入已有答复，较早的待交付输入按自己的编号执行，后续步骤沿用该回复归属，消息时间线保持原序。
- 检查点保留较新输入而覆盖其答复时，按持久答复确定较早待交付输入的归属。摘要自身不接收用户输入。较新输入尚待回复时，它和较早的输入按原顺序组成批次，最后一条是助手父消息。已回复时，工具步骤及其后续回复继续属于较早的批次。
- 重开会话时，压缩只改变模型可见的历史。按同次读取中的普通助手记录和原始输入恢复接收批次。回复前的成组输入、摘要后追加的普通输入和工具步骤已接收的输入保留各自的回复归属，每个成员都能按消息编号查到相应的最终回复。
- 收件箱唤醒按可交付的实际轮次判断准入。摘要覆盖已结算的答复时，新投递开启自己的回复。覆盖尚无答复的普通直接输入时，新投递与它们同批接收。已有执行持有的输入、工具续步和显式重试保持原有归属。
- 由晚到输入接手时，原工具步骤已接收的批次仍先取得终答，随后单独交付排队输入。工具结果已提交终态控制、用户已停止或所属执行轮次已结束时，接手者按这些持久事实处理。期间已按 `next_step` 认领的纠正仍与工具步骤共同取得一条终答。独立排队输入无论先于还是晚于纠正到达，都保留下一轮的独立回复。
- 中途纠正已认领且尚未写入下一条助手消息时，停止指令覆盖原工具步骤已接收的全部输入和本批纠正。执行者从原输入切换到纠正前后，停止范围相同。独立排队请求保留自己的交付和回复。
- 每个助手步骤在同一写事务内批量读取接收的消息，按接收顺序核对归属、角色并消费排队标记。一次性延迟结算直接使用该批已核验的输入，与待唤醒列表共用当前延迟定义查询。批次以外仍排队的到期唤醒按原有租约和触发编号独立核对。任一环节失败时整批回滚。
- 压缩可替换的历史止于首条本地待交付输入之前，溢出和重复压缩同样保留后续原文。加载已有检查点时，待交付输入与检查点之后才被本地助手受理的输入按原件和原序恢复，不消耗已交付历史的摘录额度。整次请求仍受实际模型预算约束。
- 压缩控制按来源输入归属执行。来源在当前步骤仍待交付时保留控制，随输入可见后执行。无效来源的失败回执按控制编号通知同进程等待者，重开和跨进程读取同一失败详情。其他输入和控制的回调保持各自归属。
- 已有检查点的预算判断、控制恢复和实际压缩都在来源之后第一条用户输入前截止。范围内新增的助手内容和变化的诊断允许继续压缩。只有原样保留的尾段时，按控制与检查点的事件顺序区分新压力和旧控制恢复。已经覆盖的历史复用原检查点。
- 复用已发布摘要与生成新摘要使用相同的控制租约和结算事务。持有者仍在执行时等待该控制交还、到期或结算。成功后按控制编号及来源读取实际绑定的摘要，手动完成和自动继续各自保留原有回调归属。
- 等待压缩租约时保留正在等待的控制编号与来源。该控制结算、租约交还或到期时恢复，排在后面的控制不能反复唤醒当前等待。新用户输入和运行时唤醒仍可触发复核。观察位置取本次已读历史，包含留给下一轮的输入。观察到输入不改变它的投递和受理归属。重新进入项目后，在选择下一条待处理控制前读取原回执。其他持有者已写入的成功或失败只交给该控制的等待者。控制仍待处理时按原有租约规则继续竞争。
- 待机唤醒与失败重试按同一会话的消息创建时刻、编号二进制顺序检查已观察位置之后的用户输入。通知只触发重读。等待控制时从本次已读的最新原件取得位置，保留历史同毫秒输入和压缩投影的实际先后。
- 任务、会话与使命历史按同一消息位置向前翻页。用返回的 `oldestOrderKey` 和 `oldestTimestamp` 请求上一页，`before_order_key` 决定完整时间与编号边界，`before` 与传入的可选 `before_id` 必须与之吻合。无效键或冲突字段返回带字段路径的 400。消息流和历史页在每页的短事务内先按位置和适用的任务回退上界选取消息，仅为页内消息读取部件与工具事实。
- 回退中的任务子会话只返回截至回退时刻的完整快照。历史快照的 `liveEpoch` 和 `lastLiveSequence` 均为 0，表示没有可续读的实时位置。清除回退后，使用历史位置的第一次续读恢复完整快照与当前实时位置，之后再按该位置读取增量。
- 新增的助手诊断按回放事实计入材料，即使该消息只有错误。判断本次提供方拒绝的请求还能否缩小时，排除这次拒绝本身的诊断，保留同一助手已产生的工具证据和更早的独立故障。
- 委派列表优先显示所有运行项，最近的终态补足其余名额。运行项多于 32 个时仍全部可见。主循环按实际工具回执、唤醒与历史观察中的子会话编号核对状态，批量读取对应的历史项，压缩后另核对存活句柄。列表、部分等待和全部结算的等待均按结果中的子会话编号与状态更新观察。请求参数中的空白和重复编号不影响领取，最近列表的展示范围不决定中断提示。
- 重开后的子会话按最近已交付的本地输入恢复交接。仅排队的后续输入保留待投递状态。持有者已开始准备或等待已锁定具体输入时，按该轮输入编号读取。
- 分叉保留历史证据。后台进程、持久终端和子代理的创建与终止仍归执行会话，主循环只用本会话的消息核对存活与中断。带 `copySources` 的回执、唤醒和更新通知均由源会话消费。
- 完整分叉可以保留来源在复制时尚未结束的助手回复和工具状态。即使 `copySources` 为空数组，它们也只作为历史可见。执行持有、唤醒、任务与使命恢复、记忆提取检查只把本地未完成回复算作仍待收尾的工作。重开与显式恢复列表都保留副本的原始状态。
- 模型工具 `delegate_agent(action="list")` 返回子会话身份、模型、状态和已有的最终回复编号等摘要信息。超出预览限额时，列表保留总数和每个子会话的编号、状态与已有的最终回复编号，完整列表与批量等待共用原件保存及归档重定位。用 `wait` 按编号领取交接正文或错误详情。列表查询保留原先的后台通知和等待语义。

- 模型工具与会话协议共用子会话目标校验。等待须选择单个编号或 1 至 16 个编号的列表，重复编号按首次出现顺序领取。创建和列出无需目标，恢复、取消、丢弃及应用须提供单个目标。冲突或缺失的目标在参数解析阶段得到字段错误，已到达的通知留待合法请求领取。

- 前台委派、恢复和单项等待共用成功回执。超出工具预览限额时保留子会话编号、最终回复编号、`handoff_preview` 正文首尾及工作树状态。批量和部分等待保留结算和超时标记、各子会话编号、状态及已有的最终回复编号。具备读取能力且允许保存时，`full_output_path` 指向完整结果，归档导入按工具输出绑定重定位。否则该字段为 `null`，批量结果可逐项等待。脚本直接消费完整结果。部分等待的预览与普通回执使用相同的运行状态观察规则。
- 一次子代理执行在还有同步等待者时暂缓后台通知。等待中止时，最后一名等待者释放后，已完成或失败且尚未领取的结果按原执行身份唤醒父会话。实际入队前再次核对消费状态。工具批次保存等待、取消、应用或丢弃的成功回执后，才按当次执行身份确认领取并撤回相应的待处理通知。会话协议同步领取。等待者和异步投递都结束后，执行登记才可按容量回收。查询与领取以当前会话记录为标题来源，已删除子会话不再参与列表。
- 托管子代理按运行优先、开始时刻降序、会话编号降序列出。输入持久化前显示启动时刻，之后使用该条输入的实际创建时刻。已返回最终回复时使用其完成时刻。已提交输入在回复前失败或中止时，在线登记和重开后的领取使用同一终态事件的发出时刻。无回复错误的后台通知按此时刻识别，订阅者完成时间不影响领取。
- 最后一步由插话触发时，按该次回复接收集合中最近的独立输入确定委派开始时刻。恢复查询在排序及截取历史前应用同一规则，新的独立委派从自身创建时间开始。
- 已从持久化事实开始等待的父会话继续跟踪当时选定的输入。插话切换执行编号时，若原输入尚未结算，准备阶段保持等待；正在生成的回复必须属于已验证的持有者且接受该输入。独立后续请求不延长已结束的委派。
- 子代理交接的 `inputMessageID` 始终指向本次委派创建的输入。最终助手回复须属于该子会话，且实际接收的消息集合包含委派输入。工具步骤期间插话时，最后一步的父消息可以是补充输入。该步骤按自己的执行轮次发布终态，父会话按委派编号取得回复。
- 本地已结算登记和持久回复指向同一最终消息时，等待领取沿用该登记，正在准备的后台通知也能观察到领取结果。新一轮的独立回复按新的最终消息编号识别。
- 运行句柄在取得属于本次委派的回复时记录最终消息编号和完成时刻。错误通知与成功交接使用同一回复身份，后续输入或其他执行轮次的状态变化不会替换它。重开时在同一事务内按子会话和执行输入批量读取最新状态。已有回复时，按该步的父消息和最终回复编号恢复已提交的错误或取消原因，保留回复完成时刻，已取消的正文不能作为成功结果交付。取得回复前的失败按委派输入恢复原因及终态事件时间，缺少此类回执时才按执行中断处理。
- 会话协议与模型工具通过 `waitManagedSubagents` 等待执行并收集工作树摘要。创建、续跑、分叉前的取消以及等待前和等待中的取消均直接传递调用方的原始原因。等待前按批读取当前项目内有效子会话的归属和隔离方式，按输入顺序校验全部目标，再由运行时去重等待。领取时对已结束的隔离子会话按批复核归属并读取当前委派记录，反映等待期间已提交的工作树应用和丢弃。成功或部分超时返回的终态均由该次等待领取。一次收件箱事务只撤回对应来源和执行编号的未认领通知，同一子会话之前的交接仍可独立交付。仍运行的执行保留后续唤醒资格。
- 等待者在收集工作树摘要和领取通知期间仍持有本次观察。领取前收到取消或收集失败时，原通知仍可交付。只领取等待快照中的终态，读取其他摘要期间刚完成的执行仍按原编号唤醒。
- 同一次委派的已有等待和新查询使用相同的首次终态。执行器捕获失败时确认取消来源，原生 `AbortError`、执行取消和助手中止均按中止结算。登记器使用句柄记录的取消原因，发布期间才送达的停止信号不能改写已提交的失败。取消宽限结束后，已中止的执行立即释放其等待者。迟到的成功或错误不能改写已返回的中止结果，实例处置仍等待实际执行器退出。
- 持有者关闭期间，未写完的助手回复仍可能占用执行资源。若关闭代次与本地已中止的委派一致且该助手接收过委派输入，单条查询、列表及等待保留原中止回执。新代次重试相同输入时按新执行显示，调度和清理继续依据物理持有权。
- 取消归属于本轮执行句柄。前台承接父调用的中止，后台由自身句柄控制。在工作树上下文就绪后和输入写入事务内核对同一信号。中止发生在输入提交前时，保留后继执行对自身消息和终态的所有权。
- 取消与丢弃由共用的会话操作按其实际返回的执行结果确认领取。应用工作树修改成功后，按最后一次核准的执行确认领取。应用冲突仍保留原有通知。旧执行的迟到清理不能标记新执行已被领取。
- 恢复托管委派时，`SessionPromptOwner.activeExecution` 核实实际执行者和正在处理的输入。观察端按等待开始时的输入收取该轮答复，后来的排队输入不改变等待目标。观察端取消等待只释放本地订阅。执行句柄属于另一个进程时，直接通过本地登记取消或丢弃该运行会得到 `Session.BusyError`。跨进程停止会话仍由实际持有者处理。
- 托管句柄携带启动时提交给 `SessionPrompt.prompt` 的用户消息编号。本地正在执行的句柄负责本轮等待与取消。单项、列表、等待和取消读取已结束的登记时按同一规则比对持久输入，后续运行的结果归新的输入。
- 对端重试原输入时，活跃执行优先于该输入的旧失败。成功与失败均使用已落盘的最终消息编号区分尝试，等待结束后按该次回复交接。主动停止仍遵循原输入的停止回执。
- **声明式 `AgentProfileRegistry`**：将固定角色（`AgentRoleID`，含声明式 `routineCoreTools` -> `toolSet.routineCore`）、Worker 运行时模板（`RuntimeTemplateID`）与会话内委派子代理（`delegated-default` / `delegated-read-only`）收敛为单一深度冻结且经 Zod 校验的声明式档案模型（工具集、默认常驻工具集、默认开关、只读权限边界、工作树策略 `inherit | isolated-task-worktree | explicit` 与运行时契约）。当前生产运行中，`delegate_agent`（`src/tool/delegate-agent.ts`）直接消费 `AgentProfileRegistry` 解析会话内委派子代理的档案与权限，固定角色与投影 Worker 仍分别通过 `AgentRoleContract`、`RuntimeTemplateRegistry` 与 `capability/routine-tools.ts` 投影运行时契约。
