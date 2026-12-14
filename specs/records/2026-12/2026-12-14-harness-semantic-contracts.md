# Harness 行为一致性与持续问题挖掘

## Recall

- 原始要求「相比于流行的deepseek harness，codex等等，当前harness的那些逻辑是奇怪的，不符合直觉的，需要改进的？」「都做了吧，按 P0、P1、P2 的优先级全部落实，彻底解决根因，能做减法的地方尽量做减法。然后定goal迭代」「我说的是完成问题挖掘和修复的迭代，不只是当前这一轮任务」「重新写goal」。2026-12-14 已重新设置持续目标。每批先调查、复现和记录计划，再改动、验证、复审、提交及核验上游，首批之后继续挖掘。
- 范围与约束遵循 AGENTS.md。独立处理，未委托。保留并行任务的原有修改，尤其是正在调整的能力继承、工具清单、沙箱、输入队列和微压缩。开始时 main 位于 d354f5830，领先 origin/main 一笔存储修复。不得打包他人差异。使用隔离的真实文件和数据库、流式执行路径、聚焦正向测试，禁止界面自动化。无外部凭据、发布、产品界面或新数据库表需求。
- 已读 specs/current/architecture 下 03-control、04-extensions、05-config、06-provider、continuous-goal、capability-search-runtime 及 12 月 sol-loop-reliability、harness 深度收敛、运行时上下文和按需加载记录。全仓检索 InstructionPrompt、ToolContextPruning、RepeatedCallTestHooks、continuousGoalSystem、createToolExecutionSurface、resolveAvailablePtcTools、reduceCapabilityRevealCandidate、preferredPrimaryEditToolForModel、supportsTrailingSystemMessage、renderCapabilityBoundGuidance、VERIFICATION_DISCIPLINE 及对应测试。设计参考 [DeepSeek Harness 的工具执行](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/tool-execution-pipeline.zh.md)、[系统段](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/core/system-prompt/README.zh.md)、[Codex 执行循环](https://openai.com/index/unrolling-the-codex-agent-loop/)与[目标续轮](https://github.com/openai/codex/blob/main/codex-rs/ext/goal/templates/goals/continuation.md)。

- 用户维护的最新目标增加「把重框架按照可靠的等价的轻框架实施，积极做减法」。以相同可观测行为和恢复证据为依据，逐批删除旁路。已查到脚本工作线程接受可选清单并在缺失时推测全量工具，唯一生产入口始终传入已计算清单，删除该分支并把清单设为必填，避免声明与实际调用再分叉。首轮类型检查还发现并行清单的字符串数组丢失工具名联合类型，脚本实现使用实际工具映射的键收窄，复审清单边界。

## 首批原因、范围与验收

### P0

1. 同文件逐次改变首行，limit=1 第四步警告、第七步终止，完整两行连续八步正常。read 拒绝比较分页结果，processor 把缺失比较证据算作停滞。以实际返回页和文件修订作为进展，明确未知结果，保留同批去重、真实无进展的周期保护和进程游标。检查 SessionLoop 所有共享入口（普通对话、Task、Mission、委派、重试），同轮跨步与用户切换、并发会话和进程重启的边界。无证据表明队列本身停转。
2. 附件路径提前领取嵌套规则却只记录 loaded，长读取 17977 字符微压缩把规则开头裁掉，路径去重继续抑制补发。为真实读取结果的指令段保留单独的持久化边界，统一单文件、批量、快照的交付与去重，压缩仅裁观察正文。验证下一步模型投影、压缩恢复和失败重试。既有历史保留原文。
3. 当前消息关闭 glob 时主工具清单与脚本 tools.available() 不同。脚本从原始角色授权补充已过滤定义。以当前实际生效的集合统一脚本声明和调用，继承当前开关，权限继续由统一权限服务处理。覆盖显式关闭、动态工具、只读与写入分工。
4. 已暂停或阻塞的真实 goal 仍收到推进指令，极简模式引用未挂载的工具。控制器已按状态阻止新续轮，根因在系统段组装。基于持久化状态、所有者和有效工具生成状态指引。核对活动、暂停、受阻、预算耗尽、完成及子会话。

### P1

5. 精确名字仍自动激活相邻搜索项，跨轮并入基础清单会重置增量预算。两次精确查询实测工具 17→21→24，定义估计 5260→7502→8103 词元。分离精确和模糊查询，跨轮共用准入预算，保留同轮顺序、权限和完整请求预算，复查重启。
6. 传输层为前缀复用把易变系统段拼到末条用户或工具内容，结构化结果变为文本。仅在支持尾部系统消息时移动系统段，其余保持前置身份，验证请求、缓存断点及重放。
7. 默认编辑原语、写入说明和修订检查各自选择。统一从可用定义与显式模型配置确定编辑提示，保留修订校验，核验读取前后补丁行为与模型别名。
8. 后台委派被列入只读并行建议，但默认共享可写。分离调度、工作树与只读契约，核对新建、续跑、只读及隔离模式。

### P2

9–12. 精简模式存在悬空工具指引，通用验证段过度承担交付角色要求，工具元数据与预算口径分散。沿现有注册、最终工具与角色能力装配提示，删除重复规则，把业务决策留在会话适配器，核心循环只消费通用执行输入。统一常驻、继承、新增和总预算口径及架构记录，检查普通问答、工作、任务、辅助角色的实际请求。风险包括提示变化和缓存效率变化，不能以缓存替代内容正确性。

## 迭代记录

- 基线隔离复现见以上各项。聚焦运行 session-repeated-tool-call-loop、harness-convergence-intuitiveness-overhaul、sota-wave4、sota-harness-p0-p1、harness-round15 对应五例通过，旧测试未覆盖这些组合。后续使用 packages/opencorvus 的聚焦 bun test、bun run typecheck，以及根目录 bun run docs:check、架构和拓扑检查。发现遗漏时在此追加下一轮调查与验证记录。

### 2026-12-14 首批 P0 回验

- 实际改变同一文件首行，分页与整页各连续 8 步正常。新增用例再让页外内容改变至第 16 步并稳定到第 22 步，验证真实停滞的告警和终止。不可比较的观察重开周期。服务方流式返回的工具结果与错误也进入同一比较器。单文件、批量和快照都能携带目录规则，压缩回放保持 3 份完整规则。脚本的可见绑定和实际调用共用有效清单，消息开关传递到委派。
- 首轮 72 例中 2 条旧契约失败（不确定的后台输出和未挂载工具的错误分类）。更新为可观察结果及准确拒绝原因，补齐已有浏览器与桌面授权在角色测试中的期望。8 文件回归 102/102 通过，聚焦目录回放和模型投影 6/6 通过。并行清单修正类型后 opencorvus 的 bun run typecheck 通过，根 docs:check 与 check:architecture-index 通过。实测为隔离文件、数据库和本地流式服务，未调用付费模型。
- 并行提交 a933c4f12 已带入本轮共享文件里的指令段保护、命令结果比较、有效开关传递、脚本输入清单必填和两份索引。复核已落差异后仅提交其余本轮代码和文档，不重复提交并行实现。

### 2026-12-14 首批 P1 回验与 P2 修订

- 已从远端跟踪分支核对 P0 提交 35dbae54d 已推送。相同隔离 coding 会话先查 browser_observe 再查 get_continuous_goal，再普通问答，实测 20→21→21→21 工具、5909→6221→6221→6221 估算词元。精确匹配只挂载本名，通用目标控制首轮可用，代价是新会话常驻增大，下一批压缩声明。模糊候选支持显式激活。会话继承与新增共用额度。原本系统段折入结果的分支已删除，工具结果保留原类型。编辑器按模型显式选项或原生适配器选取，工具提示写明读取前置条件，后台和工作区独立。
- 能力准入与重放 23/23，模型转换与目录规则 6/6。回归发现低层直接流式入口缺少工具指导，按过滤后的实际工具组装，两个旧测试在插件已挂载后才切换环境变量，现按档案重新挂载隔离实例。两个委派测试补全真实执行表面。重跑 9 文件 47/47 通过，后端 typecheck 通过。
- P2 全仓复核：providerInputProjection 唯一生产调用总是传空 dynamicContextText，运行时另有真实持久化上下文。删除这条空路径和测试专用投影，直接调用 Message.toModelProjection。AgentLoop.runTurnCycle 只有 SessionLoop 一个生产入口，其余 loadMessages 和内联 TurnStepAdapter 双分支来自测试；统一为 beforeStep/executeStep/afterStep，保持单步、重置、中断、压缩和终态语义。脚本手写工具映射重复注册清单，工作线程已改为必填绑定；下一步从当前注册表与声明派生可用绑定。普通问答继续保留验证和来源约束，交付专属验证要求仅绑定交付角色。检查上下文、压缩、工具、工作树、流式、循环和拓扑。

### 2026-12-14 首批 P2 回验

- P1 提交 461a12364 已正常推送。P2 在 11 个生产文件中新增 110 行、删除 356 行。移除无生产入口的双轨循环、空的动态上下文投影、重复提示装配、手写脚本工具映射及衍生列表。脚本从实际挂载的工具注册表按声明选取，读写同时受脚本模式和具体工具声明限制。普通交互使用精简验证约束，任务交付保留完整约束。工具清单复测 5703→6015→6015→6015 估算词元。与基线相比，最终减少 2088，首轮多 443（目标工具直接可用）。没有估算实际账单。
- 本轮回归发现既有补丁移动测试缺少真实 read、提示测试漏算共用系统头、任务首轮测试未跟进已授权的浏览器和记忆工具。按生产契约修复后，脚本、提示、投影等 9 文件 95 项通过；后续完整任务、执行循环和压缩等 9 文件 86 项通过，2 个首轮测试期望修复后最终聚焦 5 文件 51 项通过。opencorvus 类型、文档、架构索引和死代码检查通过。另有下轮的 Windows 真实隔离问题，保留失败证据。

## 第二轮 Recall 与计划：Windows 低完整性命令解释器

- 用户最新目标要求持续主动挖掘、等价轻量化和真实回归。首批回归中 harness-p0-p1-p2-deep-convergence.test.ts 的 P2-3 在一次实际文件读取返回 66。隔离验证独立运行曾连续 40 次通过，另一次 12 次出现一次相同错误。启动自有普通 Git Bash 同时运行低完整性 Bash，连续 3/3 失败。标准错误是 MSYS 运行库初始化 NtCreateDirectoryObject 对同一 BaseNamedObjects 目录返回访问拒绝 0xC0000022，命令尚未开始。同样条件下用现有 ProcessSupervisor 运行原生 Windows PowerShell，读回原文、写返回 PermissionDenied。参考 [Windows 强制完整性控制](https://learn.microsoft.com/en-us/windows/win32/secauthz/mandatory-integrity-control) 与 [内核对象命名空间](https://learn.microsoft.com/en-us/windows/win32/termserv/kernel-object-namespaces)。
- 检索了 Shell.acceptable、Sandbox.resolvePolicy、shellScope、permissionDescriptor、BashTool、SystemPrompt.environment、PersistentShellRegistry、PtyHost、ProcessSupervisor 及 Rust 命令参数、系统安全架构与既有沙箱和终端测试。问题与同一安装版本的进程共享对象有关，跨用户轮次、项目和并行参与者均可能触发。Task 进程胶囊另有进程执行权威；暂未发现队列或消息调度异常。旧路径依赖通用首选 Shell，低完整性进程与普通进程可能争用系统对象。启动前按有效策略确定只读 Windows 工作区的原生命令解释器，保持声明、作用域、缓存、前后台和持久执行一致。不降低现有隔离强度，不重试副作用，不干预用户进程。核实伪终端对受限令牌的支持。非 Windows 和普通模式保留现有解释器。用户影响为该只读模式使用 PowerShell 语法。隔离测试要求存在自有并发普通 Bash 时真实读取成功，写入返回明确权限错误，并回归现有沙箱与命令检查。
- 第二轮追加验收。初版 7 文件 73 项通过后，同一真实进程用 Get-Content -Encoding UTF8 读取「中文读写🪶」和直接 Write-Output，均返回六个问号、退出码 0，控制台为 IBM437。全仓查到仅 persistent-shell.ts 的持久工作线程配置了无字节序标记的 UTF-8（8 位 Unicode 转换格式），普通命令和后台单次命令都从同一个 runnableCommand 传给按 UTF-8 解释字节的管道。验证在 PowerShell 内设置输入、输出和原生命令编码后两个样本均原样返回。计划共用启动设置，保留原始参数作为权限与审计对象，避免改写全局控制台、工具封装或磁盘文件编码。工具说明按能力声明伪终端。新增真实并发读取与权限作用域、环境投影的正向检查。
- P2 的 74f1b54c4 已推送。第二轮通过实际 Windows 并发读、权限解析、环境与工具声明、受限写 PermissionDenied 和伪终端 SANDBOX_UNAVAILABLE 检查。前台、持久会话和后台实测正确返回「中文读写🪶」，跨次变量原样返回「持久会话」。后台通过 process output 游标回读。Windows 低完整性普通管道使用原生 PowerShell，使用交互伪终端会失去所需令牌限制，故明确拒绝。7 文件 73/73 通过，后端类型检查首次暴露初始化上下文类型推断为 unknown，显式使用现有 Tool.InitContext 后重跑通过。未实机覆盖 macOS、Linux 或独立 Task 进程胶囊。
