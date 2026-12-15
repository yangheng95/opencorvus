# Harness 观察结果与指令交付复核

## Recall

- 2026-12-15 用户要求「持续迭代挖掘、复现并修复 OpenCorvus Harness 中不直觉、不一致、冗余或影响正确性、效率与可靠性的问题」「先按 P0、P1、P2 落实本轮评审的 12 项」「把重框架按照可靠的等价的轻框架实施，积极做减法」。每轮以代码、持久化和可重复运行证据为依据，调查、落盘、修复、聚焦回归、复审、范围提交、合并上游检查后推送，继续追查新问题，直至用户停止或有真实外部阻塞。
- 对应[首批评审及历史回验](2026-12-14-harness-semantic-contracts.md)及 35dbae54d、461a12364、74f1b54c4。按当前代码复核，已有提交不重复实现。P0 依次为读取进展、目录指令、脚本开关、目标状态。P1 为精确激活与预算、消息角色和结构、编辑器选择、委派隔离。P2 为精简工具指引、按角色验证、统一工具元数据与预算、主循环减法。其后继续从真实执行、上下文和恢复等路径追查。
- 初始 main 为 b8c67a217。遵守 AGENTS.md，保留其他会话的代码、测试、文档、未跟踪文件与删除，不操作用户进程，无委托。测试用隔离项目、真实文件和数据库、本地受控流式服务。未使用外部模型凭据，不涉及产品界面、发布或持久化结构变更。
- 已读当前架构 03-control、04-extensions 的目录规则与脚本交付契约，06-provider、continuous-goal、capability-search-runtime 相关段，12 月 14 日 semantic-contracts 的首批、第三轮、指令快照与流式验收记录。参考 [Codex 分层项目指令](https://developers.openai.com/codex/guides/agents-md/)、[Codex 执行循环](https://openai.com/index/unrolling-the-codex-agent-loop/)和 [DeepSeek Harness 工具结果交付](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/tool-execution-pipeline.zh.md)。以本项目真实可见的工具结果为验收对象。

## 第一轮 P0 复核与计划

1. packages/opencorvus 中对 session-repeated-tool-call-loop、harness-convergence-intuitiveness-overhaul、run-script-result-integrity、continuous-goal 选取页面更新、指令回放、脚本真实开关与失败重试、暂停与阻塞和预算用例。10 项通过，113 个断言。既有批读仅包含源码，脚本另有规则文件自身读取用例，仍须验证批量直接读规则第一页和源码。
2. 全仓搜 InstructionPrompt.resolve、deliver、loaded、observedFiles、instructionStart、showingFiles、规则自身读取、引用解析及测试。检查 read、tool、run-script、session/instruction、ConfigMarkdown、transport-protocol、会话循环、微压缩、历史回放。直接读取把每个目标路径提前放进 visited，renderInstructionFile 据此跳过整个引用子树。文件路径只能证明发生过一次读取，不能证明规则全文及其引用已交付。上轮只修复了脚本分支。未验证的运行表现为同一规则直接读第一页与脚本读取的结果不一致。
3. 先改现有本地流式回归，要求第二步模型收到源文件、未在第一页的规则及引用，数据库已完成工具部件的 loaded、指令边界与请求一致。扩展历史回放的批读输入。复现后移除按工具猜测完整交付的分支及其参数，统一以真实系统快照、已完成的指令段及同消息成功领取去重。保留按页读原文、根边界、引用防循环、失败重试和多项目隔离。直接读取规则文件本身时请求页可能与首次附加的受保护段部分重合，保留原始页和完整指令两种语义。无模型路由、调度或权限机制调整。
4. 后续运行 bun test --timeout 60000 对应聚焦用例、包内 bun run typecheck、根目录 bun run docs:check 和 bun run check:architecture-index，复审后检查上游与待推送集合。再验证 P1、P2。

### 验收与下一轮输入

- 修改生产代码前，harness-logic-coherence-and-subtraction 和 harness-convergence-intuitiveness-overhaul 两项均失败。真实第二次请求只得到标题、1/3 行的游标和 notes.txt。反向顺序批读也只取得规则第一行，遗漏后 121 行。
- 删除 showingFiles 和 deliver 的工具名参数后，四文件 8 项 69 断言通过。第二次请求收到完整规则和 guide.md 的要求，持久化输出等于工具消息内容，已交付路径为规则和引用两项。脚本失败重试、并发共用引用、冻结配置、检查点刷新、历史回放均通过。后端类型、文档 370 个操作、架构索引 20 份通过。仅本机 Windows 与受控流式服务。并行工作也触及读取，两个索引只提交本记录条目。
- P1 初验覆盖搜索激活、继承及重启、角色与结构、编辑器、并行委派、隔离委派。9 项中 8 项通过，delegate-agent-isolation-and-lifecycle 的 P0-1 未观察到子会话读取提交版标记，需追查工具调用、目录和持久结果，暂不判断是否越界。

## 第二轮 P1 委派工作树读写调查

- 同一用例独跑再次失败。已知真实执行返回 terminal_success、changed_files 为 marker.txt，子会话工作目录与继承文本检查都通过。旧观测仅把任意工具文本推入数组，按整段包含标记判断成功，无法区分调用、错误、重放或文件版本，恢复检查还可能命中旧写入回执。初始化直接忽略 hostGit 的非零结果。真实失败层次未知。
- 全仓搜索 COMMITTED_BASE_MARKER、observedReadResults、makeDelegateCtx、fork_context、isSpeculativeStreamReadOnlyBuiltin、executeCollectedToolCalls 与 subagent-worktree。已读 03-control 的前导只读、委派与回收契约，delegate-agent、tool-pipeline、隔离用例、memoryProject 与 hostGit，核对 461a12364、61f643c4d、09a95dcfd 历史。涉及流式模型调用、权限、同批读写顺序、父子会话、工作树创建与恢复，尚无队列故障实证。
- 先在隔离用例断言 Git 提交内容、按调用编号核对落库读写状态与模型观测，并分别核实父目录、子目录和恢复。检查基线与错误契约后再选生产修复或修正失效测试。若涉及并发、调度或终态，立即横审全部共享入口、执行轮次、故障恢复、串并行及多项目隔离。禁止通过取消隔离、放宽权限、改为顺序模型调用或仅核对最终回答绕过故障。验证完再进入 P2。

### 定位与调整

- 隔离数据库实测 call_read_1 落在 subagent-worktree-…/wt/marker.txt，正文为 OWNER_ROOT_UNCOMMITTED，call_write_1 正常完成。git show HEAD:marker.txt 为 COMMITTED_BASE_MARKER。6d419ffec、12 月 14 日 intuitiveness-subtraction-and-wave2-audit P1-2、createSubagentWorktree 和 harness-intuitiveness-subtraction 的同步用例确认父目录未提交内容属于启动基线。未发现读写调度倒序。
- delegatedInstruction 仍只描述分离提交并声称文件无冲突，没有说明工作区继承和共享依赖。对照实际创建、简报、恢复、apply 和 discard 路径。复用同一条工作树说明，合并三段重复的委派约束。保留父目录未提交修改，验证模型明确收到继承说明，子目录读取副本、独立写入后父目录再变更，按第二轮调用编号验证恢复仍读取子目录版本。按已持久化的回收状态验收。公开接口、权限和数据格式不变。
- 新线索记录到后续轮次。inspectSubagentWorktree 对提交文件按行解析并 trim，applyManagedSubagent 则按零字节拆分，候选计算也重复。需在 P2 复核后，用真实中文、重命名、继承和撤销场景检验检查、应用与回收是否对同一组文件达成一致。

### P2 与交付状态

- 复查 session/loop、prompt-assembler、runtime/agent-loop、capability/routine-tools、capability-guidance、verification-discipline。现有单循环按 beforeStep、executeStep、afterStep 驱动。精简和继承档案实际流式请求、显示工具、常规及 Mission 工具预算与重揭示、压缩决策等 5 文件 12 项 83 断言通过。verification-discipline 按角色与执行上下文 19 项 61 断言通过。未把既有实现计作本批改动。
- e0a0900ea 首推已通过类型、路由、文档、控制租约、架构、包、发布与运行模块拓扑检查，凭据扫描查询远端清单时 GitHub 连接中断。重新 fetch 和查询远端可用。第二轮类型、文档和架构索引通过。首次组合跑 3 项超时，独立重跑完成全部 22 个断言后超出 60 秒。并行任务更新 completed-reply 导出期间出现过一次加载错误，确认相应导出已就位后重跑，不改动该文件。

- 保持原测试时限重新执行，P0-1、P0-2 和脏工作树同步冲突三项 75 个断言全部通过。单独的父身份和模型交付也通过。实测读取继承副本、编辑与恢复、父目录二次编辑、取消保留、显式丢弃、冲突与应用路径。完成首批 12 项的当前基线核对。

## 第三轮 Recall 与工作树变更清单

- 继续原目标。第一轮 e0a0900ea，第二轮 78e8e66c2。独立处理，保留并行修改。已读 03-control、12 月 13 日 predictability-and-consistency-plan、14 日 intuitiveness-subtraction-and-wave2-audit、round7、round10、snapshot/index、project/vcs、session/subagent-worktree、delegate-agent、harness-driver、Session.mergeMetadata 及直接调用测试。全仓查 inspectSubagentWorktree、applyManagedSubagent、captureWorktreeStatusEntries、worktreeParentBaselineDigests、literal-pathspecs、discarded_files。参考 [Git 差异路径输出](https://git-scm.com/docs/git-diff) 和 [Git 字面路径选项](https://git-scm.com/docs/git)。
- 盘点用提交间差异按行去空白，中文路径可能被转义，重命名仅留下新名，又将暂存和未暂存状态与提交文件并集。应用按相对创建提交的最终目录状态和零字节路径，另行并入脏基线。两者对提交后撤销、继承内容、改名和删除可能结论不同。回收以盘点结果为准，父级冲突检查与预览还将字面路径解释为匹配表达式。保留工作树时重扫 status 只记录未提交部分，后续修改已提交成果会把上次应用误判为父目录并发修改。真实影响待运行验证。
- 先用隔离 Git、真实父子 Session 与数据库复现已提交的中文改名、仅由父目录继承的修改、保留工作树后再次应用与冲突。验证变更清单、预览、父目录文件、跨实例重读、回收凭据。按复现结果将盘点和应用收口到现有工作树模块内同一份净变更计算，保留提交历史作为独立事实。按未转义路径读取，成对处理更名，用字面路径校验冲突。保留工作树时进展基于已成功应用的文件，复用现有元数据。风险包括遗漏未跟踪文件、回退至初始提交、父级后续改动、工作树缺失、Git 读取失败和检查点受损。限定在当前隔离子会话，不改任务调度、审批、用户仓库历史或存储格式。运行聚焦工作树、生命周期、类型、文档和拓扑检查后独立提交并核实推送。

- 红测先遇到 Git 检出换行不同，改为无末尾换行的起始样本，保留真实字节比对。重跑后，git mv 旧稿.txt → 新稿[1].txt，盘点只有被引号及八进制转义的新名。首次应用实际增删两条准确路径，保留工作树后却把 notes.txt 继承内容也计入，下一次应用误报 apply_conflict。决定让两条入口都读创建提交至当前工作区的净差异、未跟踪文件和已有基线，跳过与基线相等的内容。保留时只将已交付路径的实际版本并入原两份基线，删除按当前 Git 状态重扫替换基线的做法。

- 复测检查清单为新稿[1].txt 与旧稿.txt，保留后无待应用文件，下一次只应用新稿[1].txt。父目录真正变更后返回精确冲突，保留 Owner revision。复审发现创建基线的 Git 查询需要严格处理失败，创建阶段须回收本次新建工作树。预览与父路径查询同样使用字面匹配。将保持现有锁范围和会话归属，另外核查冲突检测相对文件锁的时序、父项目与子项目读写路径。

### 共享收敛复核

- 组合运行 5 项中检查点和脏工作树冲突通过，3 项在 30 或 60 秒总时限处超时。测试框架在用例尚未退出时启动 afterEach，第二次申请运行时收敛所有权或提前释放实例。R7-3 单独执行遇到同一超时时只完成前两个 Git 准备断言。检查 memoryProject、resetMemoryDatabase、execution-settlement、instance、协议桥、Server.settleCurrentProcessExecution。生产唯一 RuntimeExecutionSettlement.acquireSettlementGate 调用位于服务收敛，命令行、服务、重启共用。任务接纳与取消、调度触发、Session 唤醒、派发、协议发布、实例租约均有各自结算顺序。出错栈在测试清理，未发现同一生产栈。审查范围覆盖普通和终态、任务与使命会话、失败后重新接纳与多实例，未据此改动调度。
- 分进程按原内部时限重跑 R7-3（23.30 秒）、P0-1（36.16 秒）、P0-2（46.43 秒）通过，检查点及父级冲突也通过。runtime-execution-settlement 选取任务关闭回滚、实例、协议迟到、持久重扫、唤醒和消息桥 6 项 14 断言通过。未放宽测试时限。前两轮提交已核实到达 origin/main。文档和架构检查通过，包类型检查最初报并行修改的 continuous-goal/controller.ts:206 将 finish 收窄为 never，保留他人修改并复查。

- 扩展为释放全部实例、重新打开原项目后读回子会话版本。真实改名、两次应用、继承文件与冲突 11 个断言通过。并行任务修正类型收窄后重跑包类型、文档 370 个操作和架构索引 20 篇通过。第三轮生产代码净减 114 行。

## 第四轮 Recall 与父目录写入冲突

- 继续原目标，第三轮 7afe6be9a。复核上述盘点与应用，发现父目录 Git 差异在等待 FileTime.withLocks 之前计算。首次变更且没有单文件继承记录时，取得锁后重新读了文件，但只用它判断是否与子结果相同，冲突判定继续依赖锁前清单。若持锁的写入者在排队期间创建文件，过期清单可能允许覆盖。实际运行待查。
- 全仓搜索 FileTime.withLocks、withLock、revisionKey、applyManagedSubagent、apply_conflict、parentChangedFromBaseHead、delegate_agent 与结算调用。已读 file/time、tool/write、edit、apply_patch、snapshot/checkpoint、delegate-agent、tool-manifest、permission/invocation、runtime/harness-protocol、agent/profile、工作树前轮记录、write-attachment 和 round10 的队列回归。写、编辑、补丁和回退均使用同一实例、规范路径及稳定多文件锁序。工作树应用仅由 delegate_agent 的 apply 生产入口触发，协议开放列表、等待、取消和丢弃。子代理禁止再委派。任务、使命及会话执行轮次的具体可用性由授权决定，无独立第二套文件应用。重试和重新打开读取已保存版本，冲突保留工作树，成功后才按选择回收并结算等待。不同实例的文件锁为各自持有，本轮只承诺同一实例的顺序。未将外部进程写入视为已串行。
- 用真实 Git 与父子会话，让另一位写入者持有目标路径的 FileTime 锁，确认应用方已入队才写入并释放。核实冲突回执、文件内容和无冲突写入。复现后让共同的目标读取、判定和提交使用同一锁区间。有完整已交付版本的路径无需额外 Git 调用。检查串并行、新建和更新、跨项目、回退、重开、同批冲突与检查点。保留权限和现有错误格式，避免额外调度、文件锁或状态机。

- 改前在父写锁等待队列形成后写入 Owner draft，应用仍给出 applied 及 applied_files=["draft.txt"]。增加磁盘读取再次跑旧实现时测试超时，不能将这次超时算作覆盖磁盘的证据。改后真实应用返回 apply_conflict 和原路径，两处磁盘各自保留 Owner draft 与 Child draft。移除无操作时的重复回收和成功回执分支。释放实例再打开、保持工作树的空应用、再次修改和实际冲突通过，文件写入和编辑、并行会话与项目、排队撤回和受损检查点 5 项 16 断言通过。
- 补充核对入口。DelegateAgentTool 只允许独立 conversation 的 coding、chat 和 work。Task、Mission 无该应用入口，仍共享 FileTime 普通文件操作。下一轮检查等待期间发出的取消，已有 write 会在锁内检查 ctx.abort，此处未传给 applyManagedSubagent。

- 第四轮的原组合测试在 45 秒总限时内多次中断。一次完成工作树和回放的大部分断言，另一次只完成前五个，原文件还在测试中重新 git init 一个已初始化的 memoryProject。全仓搜索测试名和项目种子，原测试没有被运行器按标题调用。两部分间只共享硬编码的示例文本，回放自己新建会话和消息。将工作树场景移到同文件组的隔离工作树测试，复用真实父子、Git 及回收逻辑，保留权限、依赖、批量冲突、应用与检查点验证，保留独立回放的 45 秒时限。工作树整例与其余两条真实隔离用例同为 120 秒，未修改生产等待参数或将其他用例的超时计为通过。精确冲突和磁盘内容、文件不存在时的系统错误、落库工具结果取代宽泛的真假与可选断言。

- 单进程串跑首次都遇到超时和退出重入，独立进程重跑，工作树混合冲突用例 96.32 秒、16 个断言和会话回放 43.99 秒、7 个断言通过。当前 Windows 宿主耗时波动大，不能把该组总时限内的通过解释为性能达标。后端类型检查在并行 snapshot/index.ts 补全数组类型后重跑通过，文档与架构索引通过。第三轮推送通过全部检查但远端在钩子期间更新，重新抓取合并后无冲突。并行目标的监督与重试两项 17 断言也独立通过。

## 第五轮 Recall 与工作树应用取消

- 持续目标同上。第四轮 c885144e1。复读 03-control 写锁与取消、runtime/tool-pipeline、tool/tool、delegate-agent、write、apply_patch、session/subagent-worktree、文件版本与应用检查点测试。全仓搜索 applyManagedSubagent、ctx.abort、runSignal、throwIfAborted、abortSignal、queued write 和工作树相关历史。Tool 监控将信号交给工具，等待或执行子代理时接收，唯一的工作树应用生产入口却漏传。应用等待文件锁和检查父目录都是异步操作。用户停止后即使上层停止等待，子工具仍可能落盘并回收工作树。当前不确定实际写入，先实测。
- 共享范围沿上轮核对。普通工具运行可能被外部中断或监控取消，等待锁时已有运行管道的提前检查无法覆盖。Task 和 Mission 无此会话内应用入口，普通写工具有自己的锁内检查，脚本桥不开放 apply 变更动作。独立项目和同路径已有持锁回归。重试仅允许保留的活跃工作树，成功后才消费等待和回收。无数据、权限和调度结构变更。
- 使用真实 DelegateAgentTool、会话所有权、工作树和写锁，观察排队后取消的工具结果及父子内容。复现后将信号作为应用必需输入，进场、取得锁和整批提交前检查。开始提交后完整记录整批结果和检查点，避免中途退出导致部分写入。保留正常完成、并发冲突、恢复、跨项目、受损检查点契约。

- 改前真实委派工具收到等待锁期间的取消后仍返回 applied，父目录从 Owner draft 变成 Child draft。改后同一路径返回原有 AbortError 和取消原因，父目录及子工作树分别保留原正文。冲突和取消两项通过。改名、重开、保留应用、冲突与成功回收两项 28 断言通过，另有取消排队写入通过。文档、架构索引和后端类型通过。检查点损坏场景在 60 秒总限时处有两次超时，清理栈与前轮相同，将独立重跑。

- 保持原 60 秒上限单独重跑，45.79 秒通过。确认文件提交成功，检查点损坏按原契约报告，分支上的文件观察仍有效。未测试外部服务或其他操作系统。后续追查取消的等待时长及 edit 的锁内行为。

## 第六轮 Recall 与等待文件锁时取消

- 原目标不变。第五轮 67e388ad9 已通过应用信号，但取消结果仍依赖上一个写入者释放锁。全仓检索 FileTime.withLock、withLocks、state().locks、awaitWithAbort、withKeyedLock、throwIfAborted 和对应调用及历史。阅读 file/time、工具 write、edit、apply_patch、工作树应用、checkpoint、runtime/tool-pipeline、util/abort、util/lock、03-control、上轮记录、write-attachment、round10、runtime-execution-settlement。工作区检查目标路径原无未提交改动。
- 可见现象待复现。旧测试请求写入后立即取消并释放持锁方，没有证明实际入队或取消完成时机。FileTime 直接等待前驱，取消只能等到交接时由调用方自行判断，edit 甚至没有锁内检查。简单中断等待又会让后来的写入者越过未退出的前驱，或永远占用多文件的第一把锁。现有 withKeyedLock 带独立超时与竞争顺序，使用它会改变文件锁的先后契约。保留现有单链，用公共 awaitWithAbort 等待真正的前驱，取消只结束自己，链尾回收须等先前持有者全部释放。
- 共享入口包括会话内直接和脚本内写、编辑、补丁、独立会话工作树应用、检查点撤回。普通会话、Task 和 Mission 依实际授权执行相同工具，委派工作树应用只给独立会话。实例内按规范路径依次持有，跨项目锁仍隔离。重试重新入队，重启从文件与持久化检查点恢复，不保存等待中的进程内队列。检查点回退没有调用者取消信号，保留现有签名语义。比较串并行、取消、真实写入、部分多锁已取得、前驱结束后的后继、错位释放和多项目，复核真实工具调用。只调整锁等待和首次发布前检查，保留补丁回滚和已提交回执。无新增权限、流程、持久格式或界面改动。
- 验收安排。持锁后观察同一路径真实入队，取消时记录交接前结果与交接后磁盘。多路径排队后取消，再排另一写入者，检查顺序、重试、恢复与跨项目。跑实际工具、工作树、检查点、运行时收敛和类型、文档检查，复审后独立提交并同步上游。

- 修复前真实 EditTool 在持锁时取消，一秒后仍等待，释放锁后磁盘为 Canceled file。现在每个文件仍只保留同一条队列的尾部。等待调用通过 awaitWithAbort 提前退出，尾部只在前驱已经结算后回收，进入回调前再次判断。write、edit、apply_patch、工作树应用沿用原工具信号。写与编辑在异步准备后、实际写入前检查。撤回本身仍采用既有的不可中断交付约定。
- tool/write-attachment 选取三个工具真实排队、两键取消与后继顺序、并行会话、跨项目以及写和编辑交错，5 项 14 断言通过。顺序实测为 next a → release b → next b。工作树取消在持有者释放前返回原错误、正常冲突、补丁回滚、排队撤回、运行时关闭及持久唤醒另 7 项 21 断言通过。范围为当前实例的进程内锁，不提供跨进程互斥。

- 第六轮的包类型、文档检查和架构索引均通过。第四轮已核实在上游。第三、四轮均遇到远端在推送检查期间更新，已重新获取最新上游，按实际待推送集合复审。

## 第七轮 Recall 与应用文件身份

- 延续原目标，第六轮 e9a68e828。复读 02-data、03-control、session/subagent-worktree、snapshot/checkpoint、delegate-agent、工作树测试和 12 月 13 日 predictability、14 日 round7 与父目录继承记录。全仓查 computeWorktreeFileDigest、MAX_WORKTREE_STREAM_HASH_BYTES、工作树两个基线字段、applied_files、deleted_files、recordCommitted、文件相等比较与流式文件摘要。提交生成逻辑及外部产物比较不隶属会话锁。
- 新发现。父目录和子目录已同版本时只跳过冲突判定，仍对全部候选执行磁盘操作、接管文件观察、登记撤回和计数。更深处，超过 16 兆二进制字节的普通文件仅采样首尾各 64 千二进制字节，附带时间和长度。父目录继承复制会改变时间，内容相同仍可能冲突。相同长度且时间戳被保留时中段编辑可能被认作无变化。文件系统异常还被笼统映为已删除。影响盘点、应用、丢弃、检查点与保留工作树，可能误报或遗漏。先确认磁盘及实际回执。
- 用隔离 Git、父子会话和可重读数据库测试同内容并入、双方已经删除、混合真实写入、保留后的下一次变更。创建大文件，实际改变中间一个字节并保持写前时间，观察盘点与父目录写入结果。验证已知位置的实际内容、长度和用户保留的原时间，以及检查点真实路径。禁用无效摘要门槛，文件版本只用于完整内容一致性与防覆盖。
- 验证后复用现有普通文件的完整流式版本，删除采样和将读取异常推断为删除的分支。路径在检查时确实缺失才能按删除处理。相同结果在锁内结算，只有实际变更才写磁盘、登记撤回与报告数量，保留工作树时同步已经一致的路径。既有两个基线字段仍为路径到版本字符串的映射，无数据库和文档结构演进。历史采样记录不改写成未经确认的完整内容。遇到无法证明原版本的旧工作树，版本不匹配走现有冲突契约，保留双方现场。代价是大文件需要完整读取，单个流使用有界内存。其他工具的写入、版本权限、用户界面与调度不改。

- 红测两项。混合批次中 agreed.txt 修改时间被重写，双方均删除的 retired.txt 再次报告删除，实际三项变更被列为五项，检查点也是五条路径。17 MiB（mebibyte，兆二进制字节，17,825,792 字节）样本第二次将正中间从 17 改为 42，时间保持同一秒。变更清单与应用清单同时漏报，父目录仍读回 17。代码改为对普通文件无条件走完整流式计算，读取出错保留真实异常，仅路径查找的 ENOENT 代表缺失。锁内按已观察的结果区分需要发布和已经一致的路径。第六轮及此前共六笔提交已由 git ls-remote 与各自 merge-base --is-ancestor 双重核实到达远端 e9a68e828。

- 最终复跑 session/subagent-worktree 5 项 34 断言、round10 检查点 1 项 2 断言、round7 大文件与删除回收 1 项 11 断言通过。确认 17,825,792 字节中间值从 17 变为 42，两次均盘点和应用正确，独立发布文件保留时间，实际只写、删及登记三条路径。后端类型、文档和架构索引通过。生产净减 33 行。大文件版本读取从部分采样改为完整流，增加磁盘访问量；旧的采样基线仍保留，不能证实时按冲突处理。

## 第八轮 Recall 与能力检索指引

- 持续原评审 5、9、11 项，回到主循环实际声明和工具结果。已读当前 capability-search-runtime、06-provider，主循环构建、routine-tools、recovery-guidance、descriptor、catalog、reveal-owner、surface-resolver、capability-search、任务和使命提示、权限与检索回归、12 月 14 日 semantic-contracts 的发现与预算决策。全仓搜 routineToolPrompt、deferredRoutineToolNames、capabilityRecoveryGuidance、search_window、auto_reveal、exact_refs 和旧提示片段。对照 [DeepSeek Harness 工具定义与应用范围](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/core/system-prompt/README.zh.md) 和 [Codex 每步输入](https://openai.com/index/unrolling-the-codex-agent-loop/)。
- 模型在常驻区得到两次检索指导，其中一处说关键词直接挂载，工具声明却说关键词浏览。权限恢复还要求复制返回的 exact_refs，实际结果是 results[].ref，exact_refs 属于输入。精确名和显式引用能直接申请，关键字默认只返回候选；auto_reveal 控制未传显式引用时的查询。描述中的 false 浏览必须明确作用域，避免模型误以为可以用它关闭显式激活。当前系统段为一条静态指引额外去重、过滤、排序候选，只消费是否非空。不同任务、使命、会话、重启和压缩重放共享通用恢复提示及声明。实际行为和稳定前缀需同时验证。
- 先扩展真实流式请求前后对照与数据库检索回执，核验读取返回引用、下一次提交引用及实际工具清单。保留现有授权、额度、排序、显式引用与自动激活的独立契约。工具调用格式由工具声明说明，系统提示保留直接使用和缺失时的入口，恢复说明只处理范围、失败和权限。删除 routineToolPrompt 多余参数和重复装配；主循环的候选集合仍用于有条件的角色规则和记忆。调整受影响测试和当前架构，运行聚焦检索、声明预算、流式会话、重放、权限和类型文档检查。无新表、路由、模型决策门或界面。

### 第八轮复验

- 修改前真实流式请求与新指引不符。数据库实测 browser_observe 精确查询后加入首个工具，browser 关键词只给候选并保留当前激活。选取实际 results 中的 browser_act.ref（该项 ref）提交至 exact_refs，在自动查询关闭时仍按显式选择加入第二个工具，三个回执均从 MessageStore 重读并核对输入及结果。改后受控流式请求两步系统段相同，新增一项 browser_observe，签名与持久化一致，13 个断言通过。
- 移除 routineToolPrompt 的候选数组参数和重复筛选、排序、提示。保留缺失工具检索入口；输入和结果引用映射由实际工具定义解释。按线索检查完整矩阵。权限与常驻段 8 项、结构化与直接读取 2 项、精确查询和授权重开 3 项、跨压缩 1 项、工具声明预算 1 项、档案编辑器 1 项通过。类型、文档和架构索引通过。P1-3b 是受控模型适配器的档案对照，实际网络验证使用上一段的本地流式服务。
- 验证中出现并行实例生命周期接口更新和测试超时。复核 runStateInitializer 的声明与提供一致后重新启动隔离进程。项目运行器确认物理与输出结算，单例超时可发生在 memoryProject 初始化 Git 提交后、进入测试前，另一处发生在 currentBranch。按原时限分进程重跑，上述用例通过，其中名称查询 20.16 秒、三个档案 26.23 秒。未操作用户进程。同期 a838b5681 已带入档案用例的新常驻提示预期，检查最终代码后只提交其余改动。第七轮 ad10f345f 已核实在上游。

## 第九轮 Recall 与隔离 Git 项目初始化

- 沿第八轮真实检索、声明和档案回归的超时追查，原目标及安全边界继续生效。已读 02-data 的进程目录契约、12 月 10 日 release-0.1.64 的宿主执行边界、test/preload、script/run-tests、fixture/memory 和 fixture/fixture、src/util/git、runtime/execution-settlement、server 关闭入口、memory-project-lifecycle、memory-fixture-publication-settlement 和历史提交 b0bd038c2、9b587、ebf80ea19、58f31381a。全仓检索 memoryProject、runFixtureGit、GIT_TEMPLATE_ROOT、createGitTemplateRoot、项目标记、git: true、Git 信息及钩子目录。六百多个文件依赖内存项目，源码输入和读取身份用到 info/exclude，工作树用例依赖 hooks。核对 [Git 初始化及模板](https://git-scm.com/docs/git-init) 和 [Git 配置](https://git-scm.com/docs/git-config)。
- 原验收先后在项目提交和 currentBranch 超时，按原限时单跑通过。每个带种子的项目经宿主启动五次 Git，三次只做相同的初始化及设置，未带种子为四次。另一入口即使只建普通目录，模块导入也同步执行七次 Git，且创建模板提交时跳过钩子。超时后销毁期间可能与下一次清理相遇。已横查进程结算、协议发布、实例销毁、关闭准入、重试、进程恢复和多项目。生产 Task、Mission、Session 轮次共用服务端关闭和真实发布，隔离测试另持清理门。真实运行器物理和输出均结算，未据此推断生产调度异常。系统负载对时长的贡献未知。
- 方案。只改测试基础设施。沿用受管进程临时根下的 Git 模板，按需生成初始配置，保留 Git 默认初始化内容和独立磁盘副本。临时目录沿用空根提交，内存项目继续由受监督的宿主执行种子暂存和实际唯一根提交，确保各自身份、钩子与历史语义。删除跳过钩子的参数。避免额外常驻服务、用户目录配置修改或修改测试和生产时限。测试直接读取多个独立项目的真实 Git 历史、提交正文、标记和本地身份；验证进程回收及跨项目持久发布，再复跑第八轮原运行器、类型与文档检查。数据库结构、生产接口、界面和权限不变。

### 第九轮复验与档案用例调整

- 原始运行器检查 memory-project-lifecycle、memory-fixture-publication-settlement、project-git-discovery 共 5 项 16 断言通过，两个带种子仓库的唯一根提交、两份文件、本地身份覆盖、临时空根历史及清理错误码可复查。模板只在首次需要时构建，统一经 hostGit 调用。仅在新建的受管仓库内追加固定本地配置，保留 Git 初始化结果。每个测试进程按需初始化一次未提交模板，单个带种子项目的 Git 调用由五次降到首次三次、后续两次。普通目录导入不建 Git 模板。复查 preload 与外层脚本已按进程树统一清理，删除退出时重复删除模板的监听器。
- 第八轮原组合首次重跑 2/6 通过，出现名称搜索与模型解析在超过 30 秒后进入清理期的错误。隔离目录 Ca2R0I 的文件时间证明档案项目创建到实际根提交花了约 24 秒。dev.log 中 identity.initial 和 identity.admitted 独立发现仓库，是项目注册前后重验契约。未删除生产重验。第二次按原命令 5/6 通过，剩下 P1-3b 在 36.17 秒超时。两个运行器均证明物理和输出结算。
- 全仓检索 P1-3b、wave4-p1-3-wire-surface、OPENCORVUS_RUNTIME_PROFILE、resolveRuntimeProfile、updateProjectPatch、activeRuntimeProfile。复读运行时扩展宿主、插件实例、真实配置写后重读、项目启动、档案对照测试和 a838b5681。P1-3b 对两个档案的三个模型请求执行了四次项目启动，初次设置配置后及同一档案换模型都整进程清理。配置写入已重新读取，只有扩展宿主变更档案需要重建。改为初次即设置完整档案，只在改变档案时卸载实例，各次仍单独启动真实会话并保留三次请求和六项断言。测试名中 Claude 和七个工具与三次实际请求不符，同步更正。清理复用 resetMemoryDatabase 既有完整收敛。复跑原组合及清理，时限不变。

- 档案缩减实例启动后单独运行仍有 30.07 秒超时。实际留存 AQ1OzA 记录第一个目录 21:43:34.825 创建，Git 根提交 21:43:57.831 完成，项目身份第二次取证在 21:44:17.681 完成，尚未开始三次对照。此时采样为 12 个逻辑处理器负载 100%，不干预用户进程。复查五个不涉及 Git 的用例只依赖普通项目身份、真实文件、权限、数据库和会话请求，重复依赖仓库创建和项目注册重验无业务收益。全仓检查 memoryDirectory、内存项目路径与 Git 引用，核对 project-git-discovery 普通目录身份和 preload 所有权。抽出原有受管目录生命周期，保留同一物理路径、部署、实例收敛和进程回收。两个短时检索、两个结构化与直接读取、一个模型档案对照改用普通项目；持久重开、跨项目、真实 Git 历史和工作树仍在仓库里运行。同时删除这两份回归 afterEach 的重复销毁。生产入口、模型请求、真实落库和时限不改。

- 五项采用普通目录后，按第八轮原命令 bun run test --test-name-pattern 依次执行 capability/reveal-request-metadata、sota-wave4-streaming-reads-profiles-calendar、capability/structured-output-base-budget，三个进程 6 项 67 断言全部通过。精确检索、连续投影、Git 仓库内重开分别约 8.69、4.00、18.90 秒。受控档案对照三次请求 14.48 秒，结构化和受控本地流式直接读取各 12.52、14.69 秒。只是本次实测，不据此保证其他负载下的时长。第八轮推送时上游已从 9af42f270 前进至 fd22077ec，已重新拉取合并并复审待推送集合。

- 最终运行器复验另 6 项 18 断言通过。覆盖两个项目的真实根提交、隔离的配置与内容、监督进程结算、跨项目发布、Git 不可用和损坏的仓库。文档 370 个操作及架构索引 20 份通过。包内类型检查排除测试目录，测试按实际运行验收。本轮后端测试基础设施两文件合计减少，生产代码未改。远端 77cc19a6d 及祖先检查已确认包含第八轮 46c7c3699。

## 第十轮 Recall 与隔离启动的真实输入

- 沿用户要求回到主循环委派。全仓检索 createSubagentWorktree、syncParentDirtyWorkspaceToWorktree、copyWorkspaceEntry、worktreePaths、worktreeParentBaselineDigests、Git 枚举失败、工作区继承与恢复。读 03-control、12 月 13 日 predictability、14 日 intuitiveness-subtraction，session/subagent-worktree、tool/delegate-agent、util/git、filesystem、project/isolated-check-workspace 和工作树回归，核对 6d419ffec、7afe6be9a、ad10f345f。核对 [Git 变更名称和状态](https://git-scm.com/docs/git-diff)、[未跟踪清单](https://git-scm.com/docs/git-ls-files)和[工作树独立索引](https://git-scm.com/docs/git-worktree)。检查用的复制工作区会解引用链接，与委派独立工作树契约不同。
- 委派隔离启动承诺复制未提交的已跟踪变更及未忽略的新文件。创建时仍有自己的两套路径循环，Git 失败时忽略该路所有结果，复制缺失和链接错误也可能静默跳过。随后只基于子目录本身记录父基线。索引读取失败可能产生表面健康却只看得到提交版的子任务。上轮清单统一只覆盖盘点、应用及丢弃。创建工作树在创建子会话与交付模型之前，失败应保留父目录且回收临时工作树。恢复继续使用已分配子目录。普通会话分支和项目检查目录不使用此创建路径。先用隔离项目的真实索引验证，核对失败状态、Git 登记数量、修复后再试和持久会话基线。
- 实施方向。复用已有工作树清单，统一检查两个 Git 命令状态。保留以零字节分隔的完整路径与无重命名解析，区分已暂存删除与同名未追踪文件，保留排除依赖和忽略项，避免误带被忽略的文件。只在应删除时移除新工作树目标。必须复制的文件读取和链接失败向上传递，走现有失败回收。验证带空格和非英文路径、删除、同名未跟踪、新建、父目录隔离、恢复与冲突。无用户仓库操作、额外开发工作树、调度、权限、数据库格式或界面变更。

- 红测读回 status=started、draft=Initial。父项目已将文件移出索引，并把同名未忽略文件写成 Owner draft，另一份同名本地文件已忽略。隔离模拟索引不完整时，Git 仍能按独立索引建立分离目录，旧枚举丢失失败信号，交付了过期提交版。验证后立即清理该隔离目录并恢复测试索引。改用统一的 name-status 和其他文件清单。只有 Git 报告删除且未跟踪清单没有再次选中的条目才在子目录删除，普通文件复制前解除旧路径绑定，复制失败沿现有回收链路返回。

- 合并枚举后，索引损坏、回收与重试独跑 8 断言通过。正式运行器的 session/subagent-worktree 六项 42 断言通过。包括同名删除后重新出现的普通草稿、仍被忽略的另一文件、登记工作树数、持久子会话继承、后续编辑、中文重命名、冲突、大文件、排队及取消。生产代码净减 26 行。后端类型检查、370 个文档操作和 20 项架构索引通过。
- 扩展回归中排队撤回通过，另三个 60 秒用例超时，运行器确认物理和输出结算。GtRvMA 中委派项目建目录到根提交约 33 秒，检查点用例约 24 秒。检查点运行库内有两个根会话、零条消息和零个执行所有者，尚无对应子会话。按原限时分进程复验，仅在子进程将已安装的同一 git 目录排到 PATH 首位。取消保留与丢弃 24 断言、检查点损坏及父版本继承 2 断言通过。委派工具和该文件有并行更改，不混入提交。第九轮推送时上游前进，重新 fetch、merge 和检查后，远端 2caaa4479 已包含 61d091dee。

- 启动、恢复读写与清理 P0-1 首次独跑 15 个断言后超时，再次原限时 40.56 秒 21 个断言通过。所有计划的独立扩展项目都已在原时限跑通。未扩大运行时限，未改变用户环境。尚未验证其他操作系统与外部模型。

## 第十一轮 Recall 与排队期间子目录变化

- 持续原目标。第十轮已复现并修复错误继承。回查排队期间的交付语义，复读 03-control、12 月 13 日 predictability、14 日 wave2、15 日本记录第四到七轮、FileTime、subagent-worktree、SubagentRuntime、delegate-agent、session/harness-driver、background-wakeup、checkpoint、权限描述和执行模式。全仓查 withLock、withLocks、applyManagedSubagent、assertSubagentWorktreeResumable、worktreeState、getManagedRun、registerManagedRun、waitManagedRuns、markManagedRunConsumed、retirePendingSubagentWake、apply_conflict 与历史测试。并行工作修改了委派简报及启动和恢复的工具封装，保持这些文件由其负责。
- 可见风险。父目录排队写入已在取得全部目标锁后检查，但子目录路径、内容版本、增删和执行状态在请求入队前就已决定。锁交接时只复核父目录，删除操作甚至不再读取源路径。若排队时子目录恢复原来删除的文件或写入新草稿，旧清单可能继续删除父文件、用过期版本写保留基线，或默认清理掉未合入的结果。旧并发回归只检查父目录新建和用户取消。需先在真实工具入队后写入子目录，读取父子磁盘、应用回执、持久化状态和再次重试结果。
- 共享面审计。文件队列按实例、规范文件路径串行，脚本及原生写入、编辑、补丁、撤回和委派应用均使用。Task、Mission 及其 Session 的普通文件操作共享文件锁，编排任务的工作区并入另走 engine/git。delegate_agent 仅独立会话，只有其 apply 接入此合并；HarnessProtocol 的等待、取消及丢弃共用子会话归属和回收，后台及前台委派可继续同一会话。已运行轮次由实例内登记与落库历史共同读取。失败时保留活跃工作树和可重试的完成交付，仅完成回执才消费结果和待唤醒。取消保持原有提前退出，锁等待不跨重启；重开按持久化基线重新观察。不同实例锁域不合并。验证单键及多键排队、冲突、取消、后继顺序、非竞争路径、重开和项目隔离。
- 方案。复用锁队列自身是否有前驱的事实，向批次回调传递是否实际遇到持有者。争用后重新检查当前子会话状态，复用既有变更盘点，将本次准备发布的文件版本叠加至原基线，检测过期删除、同名改写、增补及撤销。变化沿现有 apply_conflict 整批返回，保留两边，按当前状态重试；无竞争路径不新增整树扫描。普通写入与撤回无需读取排队信息。去除重复操作字段，复用计划版本生成保留基线。边界为进程内排队期间的变化，无法保证外部进程在最终检查后继续直接写盘的原子性。无调度路由、数据结构、权限或界面变更。

- 修复前真实 delegate_agent 应用删除请求，观察其已经排在目标持有者之后，再恢复子目录 draft.txt 并新增 notes.txt。工具返回 kind=applied、deleted_files 为 draft.txt、worktree_cleaned_up=true，数据库状态 applied，确认原父文件与新子草稿都被回收。验证扩展为另带一份原定写入，检查首把锁排队信息沿多文件调用保持，以及冲突后重试的实际磁盘与基线。

- 修复后排队期间恢复文件、增补文件并保留第三条原编辑，真实工具返回两条冲突，数据库仍为 active。父文件保持 Owner draft，子目录为 Revised after deletion。重新应用准确写入 draft.txt、notes.txt 和 summary.txt，持久基线下盘点为空，8 个断言通过。只要任一目标有前驱，交接后就重读子代理执行状态，按准备发布的版本重新盘点整份变更；无争用继续一次盘点。合并了应用操作的重复类型和删除标记。保留既有进程内文件锁及调用者退出语义。
- 真实运行器中排队冲突、取消均通过，三个写工具取消、批次后继、并发写入、跨项目及编辑交错 5 项 15 断言通过。A8Cgfa 留存项目表明混合应用的初始化及预置文件提交从 22:21:21 至 22:22:24，首次子目录身份检查结束已到 22:23:16，之后出现结束钩子超时和进程结算权重复申请。排队撤回用例 30 秒到期时只见 Git 初始化结果，数据库未建立。按原限时分进程重试排队撤回 17.65 秒通过 5 断言。后端类型、文档和架构索引通过。

- 混合应用复验 55.06 秒，15 断言通过。涉及排队、非竞争应用、取消、重试、撤回及多项目的 10 项回归均按原时限通过。整组同进程超时暴露的回收冲突继续独立复现。本轮不保证最后一次文件核验之后来自其他进程的编辑可与发布构成文件系统事务。

## 第十二轮 Recall 与多个项目同时回收

- 沿第十一轮混合批次回归处理新的工具链问题。用户目标及仓库规则不变。已读 02-data、03-control 的测试目录、协议发布与进程关闭契约，复查 b0bd038c2、9b5871eda、61d091dee。全仓检索 settleMemoryInstances、resetMemoryDatabase、acquireSettlementGate、acquireProcessSettlementGate、settleCurrentProcessExecution、Instance.disposeAll、Runtime execution settlement is already in progress 和进程级共享收敛实现。核对 fixture/memory、test/preload、run-tests、runtime/execution-settlement、bus、server/server、project/instance、权限检查器及 runtime-execution-settlement、memory-fixture-publication-settlement、memory-project-lifecycle 等用例。
- 运行证据。混合工作树回归中 afterEach 结算超时，随后项目释放在取得运行时结算权时抛出重复持有错误。进程级运行时和消息总线只接受唯一持有者，Instance.disposeAll 自身会复用正在进行的清理，但两处测试调用在此之前独立取得运行时与总线所有权。故作用域重叠时后一个调用会先失败。尚需在没有超时的隔离运行里复现，不能以此推断生产关闭存在同样错误。
- 横审。生产服务启动失败、命令行收尾、正常停机和权限检查器按各自原因及生命周期关闭准入和取消。涉及 Task、Mission、Session、持久唤醒、协议发布、调度器、数据库和实例，回滚还需重新开放和恢复持久投递，不能把这些关闭请求相互合并。测试进程内项目释放和数据库重置的共同前置操作是同一个协议发布与实例清理，成功后各自清理受监督进程、项目目录或数据库。并发请求可复用该段，串行下一次仍应重新检查，失败向全部等待者传播，完成或失败后释放。无新持久状态，进程重启由既有测试所有者清理受管目录，不串用不同测试进程的项目。
- 验收。先让两个独立普通目录真实并发回收并与数据库重置重叠，验证每份目录清理的结果和新项目真实消息发布。复用现有实例并发清理写法，保留真实待投递资料及后继项目隔离。验证协议收敛、持久唤醒、失败恢复、子进程与第十一轮原回归。只改测试共同步骤，不放宽权限或时限，不吞异常，不改生产运行时、数据库或界面。

- 不引入延时，正式运行器在 781 毫秒内复现同一 Runtime execution settlement is already in progress。留存目录 tT4Wen 中两个 memory 目录只回收了一个，另一个仍在。运行器物理与输出结算均确认。方案补充，测试中由真实独立运行时持有结算权时，回收调用必须返回原明确错误，释放后下一批重新执行。

- 修复后并发用例连续两次通过，独立持有者的明确错误、释放后的下一次清理、两个目录清理结果和后继项目发布共 4 个断言。运行时关闭、Task 激活、协议超时与重试、持久重扫和唤醒 4 项 9 断言及项目进程释放通过。Bog6rq 中另外两个 Git 项目用例触及 60 秒时限，运行器确认物理及输出结算，同一进程未再报结算权冲突。按原时限单跑持久发布与项目副本均通过，分别 4 和 6 断言。上一轮失败的排队撤回和混合应用再次复验 8.85 秒、56.43 秒通过 20 个断言。文档、架构索引通过。只在测试进程内合并正在执行的一次清理，无法延长测试时限或代替超时用例自身收尾。第十轮 889d007ea 已推送并由远端确认。

## 第十三轮 Recall 与检出钩子产生的子目录文件

- 沿用户对委派体验、一致性及开销的要求回查第十轮的父目录盘点。已检查 03-control、02-data、12 月 13 日 predictability、14 日 wave2 以及本记录第二、三、七、十、十一轮。全仓搜索 post-checkout、captureWorktreeDirtyFileDigests、syncParentDirtyWorkspaceToWorktree、worktreeChanges、两份基线的创建、持久化、应用、更新、恢复及丢弃。读 subagent-worktree、delegate-agent、临时 Git 目录、隔离委派、工作树和检查点用例。核对 [Git 检出钩子文档](https://git-scm.com/docs/githooks#_post_checkout)，git worktree add 执行检出后也会运行该钩子。
- 工作树以分离提交启动时，钩子可以在新目录中产生项目初始化资料。父目录同步后使用子目录的全部变更重新猜测父基线，先前只将配置与 InstanceBootstrap 放在这次采集之后，未排除检出钩子已生成的内容。可能把只属于子目录的文件误认作用户已有版本，用户从未触碰父目录却被告知并发删除。还会为已知的继承路径再运行 git diff、ls-files。真实影响须验证。既有保留工作树的历史事实不改写。
- 在独立测试项目内用真实 post-checkout 生成文本，核对初次盘点、子会话落库、主动编辑后并入、父目录追加和二次冲突。仅为测试私有仓库配置钩子，不操作用户仓库钩子。复现后直接用第十轮已核实的父目录清单，按实际复制成功的目标及删除记录计算父基线。子基线仍在启动后独立按子目录盘点。复用现有并发受限的完整文件版本读取，移除重复 Git 枚举。不改变应用、忽略项、同名文件保护、权限、调度、存储格式或界面。复跑继承、索引故障重试、混合冲突、排队、保留及恢复，后端类型、文档与索引。

- 红测确认 Git 钩子生成 Scaffold，父目录读取 brief.txt 得到 ENOENT。子会话初次盘点为空，编辑后变更清单仅 brief.txt。现有应用却声称 File was concurrently deleted in parent workspace after subagent spawn。修复将按复制清单和真实副本计算父版本，子目录独自产生的文件不作为父目录既有文件。

- 修改后真实检出脚本生成的子目录草稿保留在子基线，首次编辑可并入，父目录追加后的再次并入保持冲突。8 个断言通过。父基线直接使用继承路径，保留原有并发受限文件版本计算，并入后的基线也复用同一版本映射。启动少一次 git diff 和一次 git ls-files。索引故障重试、排队子目录变化与实际父子会话启动、恢复、回收在正式运行器通过，包内类型、文档和架构索引通过。
- iMLC9j 的两个工作树用例在同进程内超过 120 秒，改名用例超时后重开观察到会话已重置。混合应用的 git diff --name-status 在运行器报告结束两个进程后缺少 settled.json。核对 helper 与 ready 的请求 27c42005 一致，监督进程 26792、目标 48504 与测试进程 27144 均已退出。运行器自身的物理与输出结算确认不补充缺失的单进程证明。相同时限、相同 Git 的独立进程重跑，改名、保留并入及实例重开 99.11 秒 12 断言通过。没有改动测试时限和监督器。

- 混合应用独立复验 21.98 秒 15 断言通过。第十三轮六项共 72 个断言，均获得完整成功运行。并行变更另有委派工具测试的总时限调整，本轮未改动该文件。

## 第十四轮 Recall 与持续目标的多步重试

- 按原目标检查主循环、压缩、恢复与连续目标。已读当前 continuous-goal、03-control、12 月 15 日 ultra-long-horizon-24h-pinn-ab-study 瞬态故障决策、eb08acf5f、5b7669f4d、02df2a01c、f29d39f78，复查 controller、store、Session 消息输入归属、completed-reply、session-wake-state、protocol/delivery、mission/process-recovery-facts、SessionWake、continuous-goal 与 scheduler-reply-boundary、tool-result-control-protocol 测试。全仓检索 goalContinuationFrontier、consecutiveRetryableAssistantFailures、MAX_CONSECUTIVE_TRANSIENT_GOAL_RECOVERIES、transientApiErrorGoalBackoffMs、assistantAcceptsInputSql、completedAssistantForInput、completedReplyPredicateSql、settledRecoveryReplyPredicateSql。对照 [Codex 执行循环](https://openai.com/index/unrolling-the-codex-agent-loop/)和 [DeepSeek 工具执行流程](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/tool-execution-pipeline.zh.md)区分工具步骤与最终回复。
- 当前故障假设。每次可重试的接口错误耗尽一轮重试后，持续目标应按同一意图修订内的连续失败次数退避。现有恢复计数在数据库取最近九条已完成助手消息，排除摘要后直接按错误类型计数。普通 tool-calls 也是一条已完成助手消息，同一输入先调用工具再失败，会被误当成两轮，重置失败计数并可能越过八次恢复上限。旧测试每轮仅有一条助手消息。时间比较仍按目标意图更新事件，不能把计量或续跑当成新的修订。另有独立的父消息与输入列表谓词，需与真实消息的批量确认保持一致。
- 横审全部生产入口。Chat、Mission 同用目标前沿，重启扫描、当前项目计划、交付前再验和唤醒恢复都需遵守同一结算事实。Task 根走独立的入口序列和处置事实，子任务执行、交互等待、停止、收件箱认领、调度和运行中的持久执行所有者继续优先。会话内普通工具和压缩摘要不代表回复终态，已提交等待或移交、业务失败与成功答复有终态，类型化进程中断仍要在原接收轮次恢复。项目隔离沿既有归属，按会话和修订查历史，不新建计数器、模型选择门、调度队列或二次消息。保留初次、重新激活、预算耗尽、后台进程和交互策略。
- 先在现有正向后端回归写入实际多步骤输入、工具步骤、最终失败并重新开库，观察第一次符合条件的时间、可重试上限和重新激活。采用固定时间观测点和真实管理器返回值，移除仅断言 undefined 的判定与不必要的等待。若证实，按共享的已结算回复边界筛选记录后才限制数量，保留明确控制和中断区别，统一最新输入检查。聚焦回归覆盖调度回复、实际消息、重开、原输入恢复、任务激活、使命恢复和项目隔离。无数据库结构、界面、外部服务或权限调整。

- 首次多步输入被存储契约拒绝，已将工具结束时间设在开始之后。随后红测在真实已提交用户输入、含完整工具部件的步骤、一次摘要和最终 APIError 的历史中，重开数据库后第二次只需 30 秒就符合续跑条件，预期 60 秒。扩展至九轮后，九个失败标识均获准重试，超出同一修订八次恢复的上限。确定性错误的实际协调器结果是 waiting。按实际父用户消息与会话归属关联共享的恢复回复判定，普通工具步骤、摘要和中断排除于计数之外。保留最终错误分类、冷启动、用户新决策、轮次预算与控制回执语义。

- 修改后受控数据库输入在第二轮同时含工具步骤、摘要、明确的进程中断和最终可重试错误。重开后 29,999 毫秒到 30,000 毫秒以及 59,999 毫秒到 60,000 毫秒的边界正确；确定性错误对应 waiting，同一连续故障中八个实际标识获准而后停下，显式恢复后沿用最后回复。正式运行器 continuous-goal 的三类所有者、批量输入、使命冷启动和重试 6 项 51 断言、scheduler-reply-boundary 一项 22 断言通过。另跨项目计量独立通过。后端类型、文档和架构索引检查通过。第十一、十二轮已确认在远端 793a3eed0。
- 另跑实际本地流式替换目标，进程中的用例已由并行工作改为同一输入双重规划。数据库新旧消息标识与唯一真实请求均已核对，最后一项回执检查一成功、一 revision_conflict。重读 SessionWake 准入、控制器全局扫描与交付、任务根入口和使命重放。一次成功后另一规划者在相同事务前沿再次校验，错误并非重试次数。12 月 15 日 harness-read-delivery 已有同一问题的调查和新用例，仅提交本轮多步重试范围，保留并行编辑，继续追踪该缺口与其他路径复验。

## 第十五轮 Recall 与使命目标范围开销

- 继续目标、恢复和轻量化。复读当前 continuous-goal、03-control、02-data、10 月独立审计的归档范围、12 月 14 日 semantic-contracts 第十轮及后续任务处置和子树检查、15 日 ultra-long-horizon-24h-pinn-ab-study 和 f29d39f78 冷态修复。全仓检索 goalScopeSessionIDs、listAllMissionTasks、missionTaskConditions、taskDeletedInTransaction、taskActivityStatusInTransaction、findActiveMissionTaskIDInTransaction、ownerRequiresActiveTaskControlRuntime、projectGoalExecutionScan、readMissionDurableActivity。读取 continuous-goal/store 和 controller、engine/store、task-observation、durable-activity、task-root-ingress-delivery、使命关闭、权限和交互检查及对应回归。controller 和 store 的交付及断言、continuous-goal.test 的并发续跑是已有并行改动，保留原文并逐段提交。
- 热点。目标归属、计量捕获、前沿、后台监督、重启恢复及每秒扫描都会读取使命范围。listAllMissionTasks 的所有使用者中，范围只要会话编号，活动游标只要任务身份、项目、根会话和创建时间，续跑判断还需是否存在运行中的任务与交互。旧查询为每个子任务展开内容、更新时刻、执行状态、停止事实和重复的删除检查。活动判断又会查询入口、派发、等待和会话树。即使扫描只需确定范围也发生这些读取，冷态检查在运行时正常时仍先读取全部任务。既有针对可见任务列表的查询会排除归档，不能用于这里；归档任务属于原范围，删除任务按原协议事件排除。
- 方案。用已落库的多子任务、嵌套会话、归档、删除和无关使命测量实际范围与成本。按既有 project/source/actor/mission/session 精确归属选择必要字段，把删除事实复用为集合条件。将完整任务投影收窄到根身份，活动游标读取同一事实。运行状态只在续跑和冷启动确实需要时由原 taskActivityStatusInTransaction 按需判定，运行时已激活时跳过额外探测，仍复查等待、交互、停止、重启、独立项目及预算条件。无进程缓存或存储迁移，不改变列表、终态和调度语义。验证实际成员、用量、交叠拒绝、跨项目、冷态使命恢复、持久活动游标。对照采样只用于测量，不设耗时门槛。

- 处理前同一测试构造使命、嵌套工作会话、一个归档任务、已删除任务、无关使命及十二个同级任务。六次实际范围读取均为 16 个会话，耗时 41.60、43.84、38.21、42.46、39.56、35.60 毫秒，交叠拒绝和 61 个词元计量通过。另一并行修复中首次临时提交前钩子的首参仍为消息，不能直接作为数据库。对方改为用现有事务上下文读取后原双调度、单次流式、消息标识和预算案例通过，未代其提交。

- 改用任务根身份、项目、会话和创建时间的集合查询，删除事实使用同一个协议条件。读取使命范围无需展开全部任务状态。控制器仅在需要运行状态时使用原活动判定，可在遇到首个运行中任务时结束。运行时已活跃时跳过冷态探测，移除只读候选转发。持久活动游标使用原始任务和会话事实。相同 16 会话六次读数为 0.98、0.81、2.32、0.88、0.88、0.80 毫秒，中位数从 40.58 到 0.88 毫秒。仅代表本机本次对照，已移除测量输出。
- 正式运行器三种所有者受理后跨预算恢复、使命范围与交叠、跨项目归属和计量、批输入、冷态子任务恢复 7 项 56 断言，持久使命与子任务游标重开 1 项 9 断言全部通过。类型、文档及架构索引通过。第十四轮 767735e0f 已通过上游检查并推送。

## 第十六轮 Recall 与禁用项目配置后的目录指令（2026-12-16）

- 延续 12 月 15 日原目标，按上海时间跨日。回查系统前缀、读取结果和摘要后的指令重放。全仓搜 OPENCORVUS_DISABLE_PROJECT_CONFIG、ancestorDirectoriesRootToLeaf、InstructionPrompt.find、systemPaths、resolve、loaded、instructionStart、carriesFileInstructions，核对 e0a0900ea、69977c8a8、44f98c4e0、228943aae。已读 03-control、04-extensions、06-provider、.env.example、环境变量中英文文档、flag、config/paths、config/config、session/instruction、system、loop、compaction、message、历史裁剪回放、tool、read、run-script、controlled-streaming-provider 及配置继承与指令相关测试。参考 [Codex 目录来源与作用域](https://developers.openai.com/codex/guides/agents-md/)，实际约束沿用本仓库配置发现开关。
- 启动时系统前缀尊重禁用项目配置，显式配置目录与全局规则继续生效。读取文件时却自行逐层构建目录列表，无条件发现项目本地规则及引用。普通单读、批读、附件、脚本汇总在同一函数汇合，可能在用户已关闭自动发现的情况下给模型注入本地要求。现有去重修复没有消除两套目录遍历的分歧。历史已交付消息保持原样，运行中已冻结的系统快照继续遵守原检查点语义。显式指定配置、直接请求的文件正文和管理视图保留真实内容。
- 使用隔离配置目录、显式全局规则、根规则及嵌套规则，受控本地流式请求直接读取嵌套规则，检查实际模型第二次请求和已存工具页。确认后共用有界目录遍历，统一处理禁用配置、根与子路径、外部目录和工作树。复跑正常层次、批读、脚本交付与失败重试、历史重放和配置开关。无全局用户设置、凭据、模型流程、权限提升、调度、界面或持久格式变更。

- 红测本地实际第二次模型请求已收到显式全局规则和所选第一页，随后又自动附加了完整子目录 AGENTS.md 和 guide.md。当前行为违背禁用项目自动发现，也使普通文件读取隐式引入本地规则。两处目录遍历改用同一函数，系统入口包括工作区根至当前目录，读取入口只选当前目录之下至目标父目录，区分链接工作树边界与外部文件。

- 修改后开启禁用选项时，隔离服务捕获的下一步请求与数据库工具输出均严格为 AGENTS.md 所选第一页，系统请求含全局规则。正常开启时原批读的两次实际请求、规则和引用、异步事件和工具回执通过。正式运行器同时验过目录边界、开关下的配置管理、文件顺序和有界领取记录。另分进程按原时限复验脚本汇总与重试、历史快照、脚本并发附件及编号分页。合计 10 项 329 断言，后端类型、文档和架构索引通过，生产净减 13 行。尚未在其他操作系统复测。
- Gm1cyq 中 30 秒限制的历史重放和脚本失败重试曾超时，随后观察到测试清理在活跃实例内触发及 Bus 结算权被持续占用。正式运行器确认物理及输出结算。第十二轮解决多次申请同一实例回收的竞争，尚需检查取得权利后失败的回滚步骤。用户环境和生产服务均未操作。第十五轮提交已核实在远端 9920f7f02。

## 第十七轮 Recall 与测试发布回滚（2026-12-16）

- 持续第十二及十六轮回归问题。已全仓检索 Bus.acquireProcessSettlementGate、RuntimeExecutionSettlement、Bus 回滚与执行准入重开、退回收据、Instance.disposeAll、defer、测试目录使用和持久化投递。复核 03-control、02-data、b0bd038c2、04dd227a0、server/server 的准入失败与交接失败、bus/index、runtime/execution-settlement、project/instance、fixture/memory、memory-fixture-publication-settlement、runtime-execution-settlement 和 run-script-result-integrity。仅测试清理与服务器取得这项 Bus 结算权，两者关闭范围不同。
- Gm1cyq 中实例回收在活动租约内抛错后，后续脚本用例多次返回 Bus process settlement is already in progress。第十二轮复用了共同前置操作，但 Bus 在没有 commit 或 rollback 决定时释放会先抛错并保留持有者。测试路径取得该权利后只在成功时提交；失败时原异常会被掩盖，后继拿不到结算权。服务器正常、失败与重试均有明确提交或回滚，回滚必须等所有准入释放之后再恢复被捕获的投递。协议活动覆盖 Task、Mission、Session、前后台与命令行停机，不能用直接清空总线状态替代真实恢复。重启重放依赖现有持久待投递事实，多实例和并发清理仍按进程复用。
- 用真实项目、失败订阅、尚未发布的持久输入触发活动租约内的错误清理，检查原错误、同一次输入成功恢复、后续再次接受与正常清理。失败时明确做总线回滚决定，复用已有 defer 将恢复收据放在全部准入重新开放以后；原错误与回滚错误均可见。脚本结果测试统一由现有内存目录所有者管理，移除先于受管结算的重复实例销毁。该组只验证脚本、文本、媒体、预算及错误交付，不消费 Git 身份。重跑第十六轮原失败的三个脚本与正常交付、并发回收、真实投递及运行时结算检查，不改生产门、队列或超时。

- 修复前重跑 2.65 秒内失败。先确认真实待发布行，活动回调内重置数据库后出现 SuppressedError，随后总线结算始终占用。只读检查 bWHI5v 留存的 bus_publication_outbox 确认事件 test.memory-fixture.publication 仍保存原值 captured。生产服务器已有失败回滚并在关闭权释放后执行恢复收据，无需改写生产总线所有权。

- 失败回滚、并发释放和跨项目发布 3 项 13 断言通过。活动实例的原错误准确返回，先恢复捕获的原始输入，再完成后续发布。真实运行时协议取消、重新准入、超时后恢复及持久唤醒 4 项 8 断言通过。脚本组首项初跑在 35.06 秒超时，后续 3 项均完成；xRbVyG 运行器输出和物理结算已确认。按原命令与 30 秒限时整组重跑，4 项 12 断言通过，首项 17.92 秒。完整 11 项 33 断言。文档及架构索引通过。无生产结算变更。

## 第十八轮 Recall 与指令文件通配符（2026-12-16）

- 继续按原目标检查项目规则、有效配置、系统前缀及压缩交接。已查阅当前 03-control、04-extensions、06-provider、12 月 14 日 semantic-contracts 的有效项目配置、系统快照及交接记录、16 日目录发现开关。全仓查 Filesystem.globUp、Glob.scan、resolveRelative、projectInstructionDirectories、instructions 配置合并与说明、sessionSystem、systemPaths 及消费端。核对 Windows 项目根路径、配置、第一轮流式用例与嵌套规则快照用例。项目当前采用 glob 14.0.6。参考 [node-glob 的路径与绝对模式约定](https://github.com/isaacs/node-glob#readme)和本仓库中英文 rules 文档。当前项目未提交改动已复核。
- 实际在 packages/opencorvus 调用项目 Glob.scan。目标 src/continuous-*/controller.ts 只有一个匹配文件。按旧逻辑拆开绝对目录与文件名得到零个，通过完整模式得到一个；相对模式在 Windows 使用系统路径分隔符同样从零个变为一个。单层目录末尾 *.ts 均为三个。旧绝对文件表达式把含通配符的目录当作已存在的字面目录。相对匹配没有转成 glob 使用的分隔符，单独的向上遍历还按字符串相等终止，所有扫描错误均被忽略。全仓仅指令模块使用这条 globUp 路径。全局目录、用户显式规则、当前会话与压缩参考路径都受影响。
- 先扩展隔离本地流式用例，显式指定含子目录通配符的绝对模式与原生相对路径，检查配置层、实际首次请求、重复文件去重、只读正文和下一步请求。保留用户书写的配置项顺序、相对模式向上逐层、绝对模式的隐藏文件约定与远程加载约定，同一目录同一模式内部按路径稳定排序。使用现有 Glob.scan 处理完整模式和第十六轮共用范围，移除无其他调用的专用向上扫描。显式配置目录在禁用项目自动发现时仍是相对模式的唯一基准。验证普通模式、跨目录、冻结与检查点、脚本及配置读取。无新依赖、远端凭据、调度、存储或界面变更。

- 真实流式用例红测，隔离目录内有全局文件，policies/shared/01.md、02.md 和 checks/published.md，配置先列绝对 policies/*/*.md 与系统分隔符的相对 checks/*.md，再单列 02.md。会话系统快照只读到全局和单列文件，漏掉两条规则。旧路径中的 globUp 只有 resolveRelative 两个调用，合并后删除。

- 改后流式 9 断言通过，四个来源按预期顺序均进入模型请求。复核发现自动根规则与显式相对模式的边界不同。嵌套沙箱属于父项目时，自动目录规则会从所属项目根继承，而原有配置模式只向上查到执行中的工作树。直接复用整个目录列表可能将父项目额外匹配内容带入沙箱。补测实际挂载目录与外层同名规则，保持相对模式原有边界。

- 嵌套沙箱红测的额外一项为父项目 extra.md。将相对模式的搜索限制在当前工作树内，两个 AGENTS.md 按祖先顺序出现，额外模式只匹配当前沙箱的 extra.md。正式运行器的本地流式、嵌套边界、并发共用引用、脚本交付与失败重试均通过。BcKvIX 中冻结配置与检查点用例 35.55 秒触及 30 秒限制，物理及输出结算确认；按同一时限独跑 26.14 秒，10 断言通过。共六项。后端类型、文档与架构索引通过。移除旧遍历后生产净减 36 行。匹配项排序在一个模式同一目录内确定，可能调整原本没有稳定顺序的多文件结果。第十六轮上游推送检查期间远端已前进，重新拉取合并并复审。

## 第十九轮 Recall 与混合来源的指令顺序（2026-12-16）

- 沿指令、上下文和检查点继续核查。全仓检索 fetchRemoteInstruction、systemPaths、sessionSystem、instructions 合并和远程加载、系统快照清除与压缩引用。已读 03-control、04-extensions、06-provider、config/config、session/instruction、system、compaction、流式主循环、harness-parity-defects-remediation、harness-round7、配置继承测试、第十六和十八轮记录。当前架构已声明 instructions 按配置项次序、重复文件取首次位置。并行工作在 04-extensions 修改检查点，不改动其文件。
- 本地文件首次匹配即登记，但启动先跳过所有网络条目，随后再次遍历配置数组，把网络正文整体移到最后。一次配置给出本地与网络交错项时，用户设定的先后顺序可能反转。只有多层配置合并才保证同一网络地址去重，同层重复可能多次请求和渲染。压缩列出的指令路径只涵盖本地文件，不应因此再去访问网络。快照清除、重启、并发读取和不同项目仍按原实例语义生效。
- 使用受管本地项目、回环 HTTP（Hypertext Transfer Protocol，超文本传输协议）服务和真实会话检查点，验证交错顺序、请求数、重复项、刷新前后及独立文件清单。若复现，改为一个有序来源序列，按本地规范路径或精确网络地址去重。保持本地引用顺序和远程并行读取，沿用原网络权限、跳转校验、大小和时限。压缩参考仅取本地来源。对照冷读、缓存、失败重试、刷新及原系统提示流式回归。无配置格式、数据库、权限或界面变更，仅使用本地受控服务。

- 红测本地服务确实收到同一地址两次请求。用户顺序为远程规则、本地例外、重复远程和同一例外文件的绝对路径；实得根规则、本地例外、远程、重复远程。计划在一次有序解析中按精确地址保留首次位置，不将网络字符串当作本地路径。完成本地递归引用去重后按原位并行填充远程正文，压缩路径投影仍只返回实际本地路径。

- 正式隔离运行器按文件串行复验 harness-parity-defects-remediation、harness-round7-instruction-worktree-memory-llm 和 harness-logic-coherence-and-subtraction。共 5 项 40 断言通过。首次、清除会话和已发布检查点三次得到根、远程、本地例外，累计请求为 1、2、3。单独列出文件保持根与本地例外两项。网络授权、逐跳校验、响应上限、并发首读与失效中读取、300 个短会话、项目发现开关、流式首轮及读取重试均通过。文档与架构索引通过。首次后端类型检查在同工作区主循环的并行重构中报告 shouldEnterStandby 导出与消息结构不匹配，复核时这几处已随对应改动更新。

- 后端按原命令重跑类型检查通过，未改动并行任务的源文件。检查涉及三个文件。另确认同批读取的错误清理需单独复现，下轮处理。
