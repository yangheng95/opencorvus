# Harness 十二项复核与目标指令一致性

## Recall

- 用户要求「先按 P0、P1、P2 落实本轮评审的 12 项，再主动进入后续轮次」「把重框架按照可靠的等价的轻框架实施，积极做减法」。持续复现、修复、复审，每轮聚焦验证并单独提交、同步上游。按 [原评审与回验](2026-12-14-harness-semantic-contracts.md) 首批分组核对当前基线，沿后续路径推进，不重复移植已经提交的实现。
- 起点 main b8c67a217，起初领先四笔，调查期间上游已同步。保留并行的技能、工具说明、架构与其他记录、视频和图片删除等差异。独立工作，未委托。只用隔离项目、真实文件和数据库、本机受控流式请求，不用商业模型凭据，不涉及产品界面、版本、发布或数据迁移。
- 已读 AGENTS.md、03-control、04-extensions、06-provider 相关契约，12 月 14 日行为一致性首批及第 3、23、24、128、129 轮，round7、round15 记录、工具预览与脚本证据、文本分页、Markdown 引用、工具结果物化、受控流式服务、持久化与回放测试。全仓检索 InstructionPrompt、observedFiles、instructionStart、carriesFileInstructions、loaded、continuousGoalSystem 及同语义调用。对照 [Codex 的目录指令层次](https://developers.openai.com/codex/guides/agents-md/)、[模型与工具的循环](https://openai.com/index/unrolling-the-codex-agent-loop/) 和 [DeepSeek Harness 工具管道](https://deepseek-harness.github.io/deepseek-harness/en/reference/subsystems/tools)，以真实工具交付和下一次请求判定，保留本仓库的规则顺序与引用语义。

## 复核次序

- P0（最高优先级）1 分页进展与停滞、2 目录指令与压缩、3 脚本和直接调用共享开关、4 目标状态和角色。初验 session-repeated-tool-call-loop、run-script-result-integrity、harness-convergence-intuitiveness-overhaul 聚焦 8 项 101 断言通过，continuous-goal 预算、取消、暂停恢复、系统段 4 项 34 断言通过。继续核对指令自读和子会话。
- P1（次高优先级）5 搜索精确匹配及跨轮额度、6 易变系统段与工具回执、7 编辑工具选择与修订、8 后台委派与隔离。P2（后续优先级）9 精简档案工具指引、10 角色验证、11 工具元数据与预算、12 主循环业务边界。原记录将末四项合写，按其实施内容拆分回验。再沿每批暴露的问题继续。

## 第一轮方案，目录指令自身与引用

- 用户读取嵌套规则文件的一页、只保存附件或批量同时读取规则与源文件时，模型可能漏掉页外规则和被引用规则。全读规则文件也可能只得到引用名。直接触发点是 read 以文件路径报告所有观察，InstructionPrompt.resolve 对直接读取的全部路径提前标为 visited，renderInstructionFile 在展开引用之前返回。旧修复已经保护最终指令段和脚本外层交付，却未区分观察了路径、看到全文和遍历过引用。实际请求与数据库表现待红测确认。
- 先扩展现有真实流式会话用例，比较下一步请求、持久化 completed 工具结果及 loaded。再用隔离文件验证单读、混合批读、列和行续读、快照、全文、引用环和脚本。仅完整展现的正文可免于重复追加，仍须遍历引用。采用读取阶段的逐文件事实，删除按工具名猜测展示范围的分支。复用现有递归、领取和投影，脚本只传观察路径，不传宿主正文给工作线程。真实追加的来源才记入已有回执。
- 调用链包括普通会话、Task、Mission、子会话的同一工具封装。并行读取与重试继续按当前实例和消息领取，历史沿用完成回执，压缩继续保护指令段。无调度、终态、权限策略、数据库格式或公共工具参数修改。风险包括重复正文、引用递归、脚本积存大页面、把同批任一分页误作全批分页。验收使用 packages/opencorvus 的 bun test --timeout 90000 指定文件与用例、bun run typecheck，根目录 bun run docs:check 和 bun run check:architecture-index，提交前核对差异与上游。
- 实施前发现并行工作已覆盖同一问题。复审其差异后采用统一的受保护指令段语义。完整正文也可能随后按历史回执被裁剪，依赖正文替代受保护指令段会丢失该保证，故撤回上面的全文特例计划。未改动这一路代码。并行修改下独立实测分页批读含引用、模型下一步与数据库一致，首次混跑超过用例内 30 秒上限，单文件原样重跑 21.35 秒、29 断言通过。历史回放、并行引用及三类目标子会话和独立计费另 6 项通过。

## 第一轮实施，目标状态和交接工具

- 复读 continuous-goal 架构、12 月 15 日长程实验记录、ceab8ec7d、目标控制器、工具、会话组装、角色和实际流式请求测试。全仓搜索 hasConversationContinuousGoal、inheritedContinuousGoal、continuousGoalPromptContext、panel_wake_mission、get_continuous_goal 及目标更新说明。前次修复让已有目标的会话只在用户明确要求时转交 Mission。现有布尔值涵盖整个未完成阶段，交接段却同时要求直接执行长程工作，与暂停、阻塞及限制新增轮次的目标段冲突。当前消息单独关掉读取工具时，更新声明仍点名要求调用它。实际流式表现待验证。
- 由已有目标段单独表达执行意图，交接段只负责用户要求和确认。保留无目标时的推荐、进行中的直接执行、已受理工作与历史恢复、子代理责任和所有权限。更新工具按实际目标身份和版本说明参数，目标段已有依据真实能力生成的读取指导。无额外开关、重试、调度变化、状态写入、接口或迁移。聚焦真实落盘暂停目标和禁用单一工具后的 Work 请求、Chat 与 Work 交接、原预算及目标控制，检查请求正文、实际工具声明、历史和执行结果。风险是弱化用户明确要求时的转交和修改授权，回归须继续覆盖。

### 可重复结果

- 在 packages/opencorvus 运行 `bun test --timeout 90000 ./test/prompt/capability-bound-assembly.test.ts -t "delivers slim"`。修复前本地流式请求同时包含暂停、直接执行长程工作的命令和只挂载创建及更新的目标工具集。更新描述首句却要求从 get_continuous_goal 取版本。SQLite 中目标保持 user_paused 对应的暂停版本。修复后同一测试确认目标段明确等待授权，交接仅按用户明确要求并保留确认，更新声明使用当前目标标识与版本。
- 连同 execution-authority-tool-surface、continuous-goal、continuous-goal-independent，过滤 `delivers slim|renders Layer 3|applies config.prompt|assigns mutually|directly calls available|projects the complete|continuousGoalSystem|one exact continuation|real HTTP mutation|execution candidates preserve accepted recovery`，共 14 项 148 断言通过。覆盖三种归属的原生工具、真实路由和版本冲突、最后已受理轮次的恢复、精简与 Work 请求和交接。根文档检查 370 项和 20 篇架构索引通过。目录规则的并行实现已见 e0a0900ea。
- 包内 bun run typecheck 通过。下一轮调查提示与用量关联。主循环为同一请求先读目标生成提示，随后读取目标以捕获用量，没有目标时底层还会再查。需要验证真实调用顺序、重试和缺省目标间的变更，区分语义问题与冗余后决定删减边界。

## 第二轮 Recall 与计划，流式请求用量归属

- 承接原目标。第一轮 a3b7e54ea，已合并上游并核对另两笔并行交付后启动推送。P1 复验在 packages/opencorvus 使用 bun test --timeout 90000 指定 capability/reveal-request-metadata、kv-cache-prefix-architecture、sota-harness-p0-p1-overhaul、harness-convergence-intuitiveness-overhaul、harness-intuitiveness-subtraction、agent/agent-profile、tool/delegate-agent。精确激活、授权刷新与冷开、角色与工具结果、编辑器与外部修订、角色只读、跨项目及 Work 子会话共 10 项 122 断言通过。独立工作，保留其他任务对后台进程、委派与连续目标控制器的改动。
- 复读 03-control、06-provider 和 continuous-goal 公开合同、10 月 28 日用量归属与 12 月 12 日提示组装决策。全仓搜索 onUsageRecorded、captureSessionUsageHook、captureContinuousGoalUsage、LLM.prepare、LLM.stream、systemPrecomposed、UsageLedger、beforeRequest 和真实准备、重试与迟到结算测试。合同按模型服务请求启动时刻归属，已启动请求创建的目标不能追计，晚到的用量仍归原目标。控制器决定是否续轮，和已获准的一轮内每次流式请求的用量归属独立。
- 目前 SessionLoop 在进入处理器前捕获目标回调。处理器为同一活动的多个尝试展开同一个输入，已有目标时都会复用首个回调。缺省目标时又在每次准备中尝试读取一次。标题、记忆、摘要和直接调用同样在准备时捕获，此后还有异步配置、插件、预算、准入。此时未必发出请求。旧测试验证迟到回调与版本迁移，却没改变准备和启动之间的目标。风险是漏计或将新请求计到旧目标，影响已用额度与后续自动轮次。是否真实触发待测。
- 计划以真实准备和发送边界、一次 503 重试、已落盘的模型用量与目标事件验证。仅在启动流时调用已有会话用量捕获函数，删除上层预捕获、可选覆盖和重复查询。保留提示组装时的状态读取、实际流式传输、单活动多尝试、事务内关联、首次发送后的迟到结算与原先的归属查找。普通会话、Task、Mission、子代理和并行项目均共用该路径。未发现队列、唤醒、终态或恢复机制异常，不修改调度和许可、历史数据、配置或界面。验收覆盖 prepared-request-budget、continuous-goal-independent、主循环、压缩与回放、包类型、文档和上游检查。
- P2 复验 runtime/agent-loop、runtime/profile-tool-surface-inheritance、harness-p0-p1-p2-deep-convergence 的清单用例、verification-discipline 和 capability/tool-definition-budget，15 项 437 断言通过。含真实流式精简档案继承、任务与 Mission 工具预算、预测压缩、结构化响应和多步循环。第一轮首次推送全部本地检查通过，远端清单检查连接异常，重新拉取核对后重试。
- 红测 `bun test --timeout 90000 ./test/prepared-request-budget.test.ts -t 'goal created after preparation|goal at the second send'`。第一条在准入前创建目标，真实助手落盘 stop、827 词元，目标用量 0。第二条本地服务首个请求返回 503，真实插件在第二次准备时切换目标，两个流式请求共用一个成功活动，尝试次数 2，助手 931 词元，第二个目标用量 0。另发现同一传输文件的 StreamOutput 与 StreamResult 完全相同，全仓 StreamOutput 只有定义，包没有公开导出该文件，移除未使用别名，调用方继续使用 StreamResult。
- 删除主循环预捕获及传输准备时的第二条来源，启动流时一次捕获。原样重跑两项分别为 827、931。合并容量和阈值重试、准备取消、延期恢复、三类归属的后代迟到结算与删除后用量、跨项目、辅助流和压缩前缀，4 文件 15 项 90 断言通过。包类型、文档和架构索引通过。第一次重推时并行 session.diff 路由刚改动，生成文件尚未更新，路由和文档检查报告该项。生成产物就绪后重跑原命令，37 文件路由检查、370 项文档及 20 篇架构索引通过。保留并行的 SessionSummary 调用变化，按差异片段提交。
- 下一轮核对重试请求的目标正文。计量以发送为准，提示以模型请求准备为准。若目标在两次尝试间改变，需要区分已经交付的历史、已受理输入与每次准备时新的系统段。

## 第三轮 Recall 与计划，重试使用的目标正文

- 延续原目标。第二轮 f900743d6，已核对上游待推送集合，推送检查中。复读 03-control、06-provider 的普通请求与同前缀压缩合同、continuous-goal、12 月提示统一及准备后准入记录。全仓检索 assembleRequestSystemPrompt、TurnStepPrompt、diagnosticSystem、toolsPreResolved、systemPrecomposed、capabilitySurface、prepareStep 和准备、压缩、前缀测试。没有委托。保留并行 SessionSummary.summarize 及所有无关差异。
- SessionLoop.buildPrompt 在活动开始前已把实时目标绑定进最终字符串。处理器重试重新做预算与插件变换，却把同一份预组装结果当作不可变输入。上一轮在参数插件内更换目标的时刻晚于本次准备的系统装配，不能据此认定重试开始时已过期。本轮改为本地服务收到首次请求后、返回 503 前完成旧目标和新建目标，直接检查两份真实请求、活动、回复及目标用量。
- 若证实复用过期目标，普通步骤只向请求准备层传递同一份标注过的系统原料和当前轮的能力信息。普通与底层流共用已有组装函数，每次尝试按当前目标准备一次，保持同一份已受理输入、首次工具集、压缩预算、插件顺序和静态前缀。删除主循环里的重复装配入口及只供诊断的第二份系统数组，保留原始标注信息。摘要的预组装和同前缀模式维持原合同。风险包括重复系统头、标题与记忆作用域、角色工具指引漂移及跟踪标签错位。验证真实重试、同前缀和普通摘要、工作角色与精简工具、Task 诊断及核心循环。无队列、自动续轮、权限、接口、存储或界面变更。只处理每次准备前已经生效的事实，已准备后的并发变更不会改写正在发送的请求。
- 流式红测两次实际请求均为 Review draft，第二次准备开始前数据库已切到 Review final，931 词元归终稿。改后两次为草稿、终稿，单活动尝试两次且用量正确。复查 mockPreparedStream、prepared-stream、structured-output-base-budget、sota-harness-p0-p1-overhaul 和 controlled-streaming-provider。原测试模拟整个准备步骤后比较 input.system[0]，变更后这里只是第一段原料。且 memory 已常驻，查询它无法证明工具集发生了变化。用现有受控服务自动应答并精确查找已授权的延迟工具，核对流式请求、工具表变化、真实回执和实际系统前缀。此处只执行能力查询，不执行被查找的工具。原有需要手动控制请求的测试仍按原方式释放。
- 最终验收。prepared-request-budget、prompt/capability-bound-assembly、runtime/agent-loop、harness-convergence-intuitiveness-overhaul、sota-harness-p0-p1-overhaul 的准备、重试、压缩、提示与主循环共 15 项 77 断言通过。orchestrator-initial-task-render、capability/structured-output-base-budget 6 项通过，末项第一次超过其内置 30 秒，独立原样重跑 16.9 秒通过。加强为每次请求目标标识、版本、正文三项匹配后，连同延迟工具和流式服务控制 3 项 20 断言通过，确认为仅新增 browser_observe，系统首段相同，搜索结果持久化 completed。以上均为本地受控模型与后端验证。
- 文档、架构索引与模块拓扑通过。包类型首跑遇到并行 controller.ts 的错误类型谓词把其他助手记录收窄为 never。并行修正为布尔判断和显式非空校验后，本包重新执行类型检查通过。第一轮 a3b7e54ea 已在上游。第二轮推送通过检查后远端并发前进，重新拉取合并且无冲突，后续按最新提交集合重验推送。下一轮关注标题辅助流中额外的用户指令和目标执行上下文。

## 第四轮 Recall 与计划，标题辅助流

- 继续原目标，第三轮 7e2390797 已提交，推送检查进行中。复读 02-data 的首位真人和自动命名合同、06-provider、12 月 4 日开场命名及 12 月 13 日上下文真实性、2263dca93、432d345d3、fcf9ba6ff。全仓检索 ensureTitle、Generate a title for this conversation、titleEnsuredForOccurrenceID、setSessionTitleFromFirstUserMessage、isDefaultTitle、boundTitleLine、角色定义、标题模型解析、配置和请求、辅助流错误与重试、标题写回和改名竞态。独立工作，保留无关修改。
- 普通默认名称的根会话在主循环调用 ensureTitle。旧修复按 role=user 和 author=user 确定请求身份并对写入时的标题做条件比较。但传输内容额外合成了一条英语用户指令，且把真人输入前的控制器等历史当作标题素材。原测试替换了消息投影，只有活动身份的证据。标题角色本身已经完整定义生成任务。另外，流式结果按 100 个 UTF-16（16 位 Unicode 转换格式）码元硬切第 97 位，可能截断代理对，与现有自动标题共用的 80 码元上限不一致。需通过真实服务查看请求和数据库结果。
- 限定标题素材为首条真实人类消息的原始模型投影，保留身份、附件、语言、模型、取消、重试、计量及条件写回。命名复用 boundTitleLine，保留流式名称本身的首行语义，不把模型生成的标题当引用语法再解释。侧栏和 Mission 的本地命名、子会话跳过、用户自定义标题、目标创建和真实历史均不改动。执行目标有自己的自动命名，正常会话创建目标后已改名，是否有目标段污染实际标题请求尚未证实。暂不扩大到其他辅助角色。无持久结构、模块权限、调度或界面改动。使用隔离会话、真实控制与人类消息、受控流式响应、超长 Unicode 边界、原始历史与标题读回、重试及改名回归验证。
- 红测 `bun test --timeout 90000 ./test/session/opening-intent-title.test.ts -t 'the title stream receives'`。实际请求的三个 user 内容依次为英语命名指令、Controller context 和中文用户正文。第 97 码元位于第二个 🙂 的中间，数据库读回末尾为 🐮..。检查 Message.toModelProjection 还发现空消息会被跳过。移除合成用户指令后，空投影无需发起标题请求。标题活动旧测试模拟投影总为空，与实际输入不符，改用有正文的真实投影。
- 复测仅发送一条真人原文，末尾在首个表情前完整截断，读回 76 个汉字和三个点，三条历史记录逐项保持。opening-intent-title、title-activity 聚焦 7 项 16 断言通过，含原有标题活动重试、用户改名和取消。文档与架构索引通过。包类型检查报告并行改动的 snapshot/index.ts 中空数组推断为 never[]，需在其修正后重跑。未将并行会话比较纳入标题改动。新发现为具有连字符的兼容服务实际请求报告 providerOptions 命名弃用，下一轮调查签名重放和工具参数的一致性。

## 第五轮 Recall 与计划，兼容服务的参数和工具签名

- 延续原目标，第四轮 8897ff166。来自 title 流式回归的真实警告点名 local-title 的 providerOptions，应改为 localTitle。同类警告也见第一轮重复调用回归。在上游追上前一批提交后重新同步并检查了整组交付。并行快照生产者已补充类型，正在通过原检查复核。保留并行的模型图片准备和快照改动，无委托。
- 已读 06-provider、签名续传与工具策略记录，实际安装的 @ai-sdk/openai-compatible 3.0.68、Vercel [选项键计算](https://github.com/vercel/ai/blob/main/packages/openai-compatible/src/utils/to-camel-case.ts)和[流式聊天实现](https://github.com/vercel/ai/blob/main/packages/openai-compatible/src/chat/openai-compatible-chat-language-model.ts)。全仓查 ProviderTransform.providerOptions、sdkKey、usesDotSplitOptions、providerOptionsName、thoughtSignature、callProviderMetadata、providerID、兼容构造器、模型服务请求、中间件、版本控制提交消息与评判工具入口、回执落库与再投影及相应测试。当前库没有公开导出内部名称函数。
- 兼容适配器取配置名第一个点之前的部分，去掉两端空白，将连字符或下划线后的英文小写转大写并去掉分隔符。请求键同时决定模型工具签名的输出和重放键。现有请求只按点号截取。两个宣称需要按点切分的原生适配器早有固定键，分支无效。历史调用的元数据来自服务自身，原始签名按接收时的键保存。只改新请求会使同一模型重放历史调用时漏传签名。
- 计划把兼容服务的原名和当前传输键在一处确定，请求及消息/部件投影共用。只在传输边界映射保留的原始元数据，不双写、不改模型身份、用户配置、历史或数据库格式。固定命名空间、Azure、Gateway 及自带 Copilot 适配器维持原合同。验证含点、连字符和下划线的名字，工具所需的思考开关、受控服务返回签名后实际下一次请求、已落库工具部件、历史映射和原始对象。无界面、凭据、调度或发布变化。
- 修改前真实搜索调用已能转交签名，但存储键为 local-reveal，直接策略输出 alibaba-cn 和 team-east_cloud。修复后策略返回 alibabaCn、teamEastCloud，落盘工具签名采用 localReveal，下一次请求中的 extra_content.google.thought_signature 保留同一值，历史原始键也能重投影。验证 provider-tool-call-policy、llm/provider-instructions、opening-intent-title、controlled-streaming-provider 等 10 项 22 断言通过。两项超过各自时限，按原时限分进程再跑，sota-wave2-thinking-microcompaction-ast-worktree-lsp-eval 的 SQLite 签名投影 27.66 秒通过，sota-harness-p0-p1-overhaul 的真实延迟工具回放 31.58 秒通过，合计 15 断言。文档和架构索引检查通过。
- 并行快照数组类型补齐后，重跑包内 bun run typecheck 通过，覆盖第四和第五轮修改。复审发现长驻执行循环跨待命复用初始会话，后续输入可能重复生成标题，下一轮沿持久会话与唤醒入口核实。

## 第六轮 Recall 与计划，待命唤醒后的自动标题

- 按原目标继续。前四轮已核实在上游，8d9760f09 已合并上游、检查待推送提交并启动推送。复读 02-data 条件命名、03-control 执行轮次和待命、continuous-goal、先前标题与输入回归记录。全仓查 SessionLoop、SessionPrompt、SessionHarnessDriver、SessionInboxRunner、SessionWake、inbox-admission、titleEnsuredForOccurrenceID、ensureTitle、Session.getInProject 和给标题赋值的所有路径。保留并行的模型图像与工具改动，无委托。
- SessionLoop 的初始 session 会在等待唤醒和输入切换后继续使用，只有处理器准备时重新加载当前会话。标题助手在此之前执行。一次活动内用 lastUser.id 防止重复准备，另一次活动或第二条输入会重新尝试。标题条件写入能防止覆盖，不能防止发出浪费的模型请求。普通入口、命令行、控制、服务路由、Task 编排、Mission、委派和收件箱都进入共用循环。子会话通过父身份跳过，侧栏及 Mission 本地命名使用独立默认标题，已完成、失败与取消均由已有会话事实和执行清理负责。重启进入新循环会重读会话。尚未认定有重复调度，验证须区分助手的额外请求和用户输入重复处理。
- 计划沿原有端口用例对默认命名会话依次发首次输入、待命后输入、显式恢复的停放输入，观察完整模型请求、最终标题、每个输入、事件回放和队列。若重现，以数据库当前标题判断是否仍需请求，保留同消息内去重、重试与写回条件，避免新的缓存或流程控制。并核对同一隔离服务中重复的应答轮询，能用现有受控服务直接应答时删除。验证正常、重试、取消、重启、多项目和多条输入的真实结果。无数据结构、用户交互、权限与发布变更。
- 两次修改生产代码前的端口回归均失败。三条用户输入后有三个终态助手，持久用量行的 agent_id 依次为 title、coding、title、coding、title、coding，和本地服务六次请求一致。存储标题一直是第一次的 provider reply 1。复审表明标题调用在压缩和执行许可检查之前，直接挪到模型步骤会改变压缩前的命名语义和权限读取时点。仅对有真人输入且原本是默认标题的根会话，调用前用原项目和会话身份复核读取时的标题，写回事务条件继续独立处理生成期间的变更。已有测试五处每 25 毫秒循环释放所有请求，统一用 autoRelease 后保留队列语义和手动控制服务的独立回归。
- 真实回归现为一次标题和三次助手请求，用量账本、三条终态助手、首个标题和各轮事件回放一致。session/inbox-activity、session/title-activity、session/opening-intent-title 的五个应答场景及标题测试 11 项 59 断言通过。另测竞争接管、准备时切换归属、外部队列替换、待命与终态重试、跨项目并行成功和失败，7 项 32 断言通过。未更改执行调度。包类型、文档和架构索引通过。下一轮核对压缩读取同一份工具历史的物理投影次数。

## 第七轮 Recall 与计划，压缩的重复读取

- 延续用户的持续修复和轻量化要求。第六轮 aed8c18d4 已提交并启动推送。读过 03-control、06-provider 的同前缀与最终预算、12 月单步压缩、同前缀、诊断和按需附件记录，搜索 SessionCompaction.process、selectCompactionInput、estimate、dispatchAnchorMessage、Message.toModelProjection、CompactionCoverage、projectLatchedReceipts、readVerifiedReference、useSamePrefixRequest、systemPrecomposed 及全部测试。复审排除两个疑点。Session.messages 已投影历史裁剪回执，压缩角色的提示模式也固定为 none，不存在丢失自定义追加文本的问题。保留其他并行改动，不委托。
- 实际投影对程序化图像附件要打开并验证原件。待替换历史先按会话模型转换以计算压缩前词元，随后按摘要模型再次投影，尝试复用前缀时又将用户锚点与全部历史一起转换。即使两个模型相同也会重复读取。尾部选择先估完候选再从末尾回溯，超出预算后部分结果从未使用。旧的媒体处理缓存不代替对每次输入的独立验证。用真实压缩控制、本地流式请求和附件存储读取计数复现同前缀与普通转录两条路径。同时核对实际请求内容、摘要、落盘记忆和原始附件重放。
- 对完全相同的模型和选定消息集只做一次模型投影，复用其消息与工具结果。保留不同模型的独立投影。用户锚点独立序列化，保留整段历史的助手诊断覆盖与工具关联。尾部从最近的消息开始按需计价，保持完整尾部的原边界。预算候选直接带入最终请求，删除独立布尔标志与多处条件拼接，只有转录路径需要整理裁剪文本。保留原件校验、上下文预算、并行折叠、重试、原子检查点、焦点与恢复身份。不增加跨请求缓存、授权、数据库字段或界面。风险是锚点重复、错用其他模型能力、历史投影改变及不再需要的候选遇到坏文件，需用压缩完整性、锚点、单步、重启和回放验证。
- 两种模式起初两次耗尽单例 30 秒时限，未得到读取数。按原时限分进程重试后，改前观察到同前缀 3 次、转录 2 次，改后两条路径各验证 1 次。实测的是 tail_turns=0 时选定历史中的程序化附件，尾部候选计价或不同模型的独立投影另计。保留实际原件存取、请求文本和图像、用户纠正、控制消费、持久记忆与检查点回放。没有以墙钟耗时为性能结论。
- 删除全量轮次表、计价数组及对应类型，倒序扫描只计价最近一段和首段无法保留的历史。最终一起重跑 compaction-integrity 11 项 33 断言、harness-deep-hardening 和 harness-convergence-intuitiveness-overhaul 2 项 22 断言、compaction-recovery-boundary 与 session/compaction-single-step 7 项 65 断言，共 20 项 120 断言通过。覆盖助手与 Mission、完成与进行中、原始工具结果、预算与溢出、首次和重复恢复、并行分块合并。包类型、文档与架构索引检查通过。并行的文件变更台账已独立提交，复核剩余差异只含本轮的五个文件。

## 第八轮 Recall 与计划，流式适配器和历史投影

- 第七轮 5d3fca7c5 已提交并开始推送。沿原目标继续，未委托。全仓查 ProviderLLM、wrapModel（含评判依赖注入）、ProviderTransform.message、wrapGenerate、doGenerate、generateText、generateObject、streamText、选项映射、历史复用实现、连通性与用量记录。读 06-provider、历史前缀和工具禁用契约、运行时检查、provider/llm、transform、vendor-messages、llm/api 和各调用者、用量与实际传输测试。对照 [Vercel AI SDK 消息中间件](https://ai-sdk.dev/docs/ai-sdk-core/middleware) 中 transformParams、wrapStream 与 wrapGenerate 的分工。没有接入外部服务或凭据。
- 主会话、提交主题、指标评判及服务连通性均走统一流式封装。非流式结果校正只有 wrapGenerate 内部自用，协议适配器的接口定义并非调用方。现行架构图仍写早已删除的 ProviderLLM.stream。另有两个签名一路携带上游选项，消息转换最终忽略它。真正的请求选项由各调用方在 streamText 边界传入，插件可修改其值，旧参数会误导后续维护者。计划删独立结果分支和两层未消费参数，保留提供商接口、工具禁用和本地工具归属的流式处理，按语法树核准修改每个调用和对应测试。
- 历史经过工具结果标记、用户媒体检查、本地附件和命名空间投影时，普通用户正文、工具调用和结果在无改动时也会逐层复制。已存在的文件短路只省去异步工作，选项投影仍可能复制整段历史。先验证真实消息对象的复用数量、签名和重放内容，再让保持原值的部件共用原对象，消除相同的多次遍历和转发。风险包括错误地原地改写历史、内容顺序变化、媒体校验与工具裁剪丢失。保留处理顺序和原始事实，避免按会话缓存。用流式服务、数据库、用量、评判、提交主题、权限、前缀与工具回执复验。无调度、数据库、权限策略、产品界面或发布变更。
- 运行中新增诊断。sota-harness-alignment 首个双步用例在同进程和独立进程都触及内置 30 秒上限，有一次超时清理时调用栈还在 prepareUserMessage。读过 memoryProject、tmpdir、configureSynthesis 和该会话测试。临时记录隔离 Git 准备、配置、模型帧和处理时间，诊断后移除。保留原计时和真实会话路径，核对普通读工具被标为上游执行时仍在本地实际完成的持久结果。
- 改前只有助手调用需要改签名，四条原消息的复用数为零。改后系统、用户和工具三条沿用原对象，第二次处理沿用同一消息数组。合并工具元数据和不支持媒体的遍历，数组在第一次真正改变时复制，本地文件和规范化仍按顺序完成。移除未读取参数、转发函数、非流式结果校正与过期调用说明，缩小流式类型，禁用工具的请求跳过本地函数表填充。指标评判测试改在服务商选项处验证 store，维持四个调用方请求选项与计费身份。
- 限时诊断中独立进程 Git 初始化、配置、加入文件和提交占 22.404 秒，完成项目配置已到 31.472 秒，原 30 秒总时限未进入模型调用。移除临时计时并将双步和异常恢复用例的整体时限改为 90 秒，用会话自身取消信号从输入前起独立约束原有的 30 秒、60 秒，结束核验期限。补强上游误标 providerExecuted 的本地 read，确认数据库完成态和文件正文。两项分别在 27.97、22.10 秒通过。
- 最终聚焦 provider-tool-call-policy、mcp-tool-result-model-projection、tool-result-attachment-provider-projection 59 项 274 断言，流式用量、提交主题、评判及五种适配器 13 项 40 断言，sota-harness-alignment 2 项 28 断言，角色、真实延迟工具、插件前缀快照 3 项 56 断言，共 77 项 398 断言通过。观察到独立前缀用例只覆盖落库和重新取回，需追查对实际压缩发送时重复应用系统变换的影响。第七轮推送曾在签名切换中读到中间状态失败，同步后包类型、文档、架构索引通过并重新拉取、合并、审查和执行正常钩子。

## 第九轮 Recall 与计划，压缩请求重复应用系统变换

- 延续原目标。第七轮推送完成钩子时上游已变更，重新拉取合并、复核待推送提交后，与第八轮 a838b5681 一起推送中。无委托。复读 03-control、06-provider、12 月前缀生命周期及系统装配记录。全仓检索 experimental.chat.system.transform、experimental.session.compacting、composeSystemPrompt、assembleRequestSystemPrompt、systemPrecomposed、runtimeSystemMode、recordActivePrefix、activePrefix、LLM.prepare、分块折叠和测试。排除另一个线索，兼容服务在上游丢失结束原因时会发出明确错误，历史还有真实合法空回复，不能凭空正文判定失败。
- 运行中的普通会话在步骤调整后保存 system0 和工具表。插件追加系统指令后，这个已经处理的首段会在同前缀压缩时再次进入系统变换。旧测试只比较了主请求、快照与准备但未发送的步骤。普通转录和分块也先预算未处理的文本，发送各段时才各自变换，可能造成预算漂移。用真实扩展注册、流式请求、已保存的前缀和独立压缩控制核实。另见工具表在预算后可能再经权限过滤，保留全部过滤，下一轮单独审查。
- 将系统组装、插件变换及稳定分段置于同一次系统准备。只有真正准备完毕的请求才用 systemPrecomposed。普通尝试、重试及新辅助请求仍按当时状态准备。同前缀继承上一次已投影的首段，独立转录在预算前形成可发送段，各折叠与最终请求用同一组系统文本。保持压缩上下文插件、物理请求参数和头部钩子、预算检查、跟踪、工具权限及取消语义。风险是重复指令、动态系统段不一致、误跳过新请求的插件和改变持久事实。验证两种真实压缩、插件与延期、辅助角色、分块、溢出、预算及持久回放。无存储格式、调度、界面或外部服务变更。
- 红测观察到主请求与重新读取的前缀均为插件第 1 版，实际同前缀摘要出现第 1 版和第 2 版。分块请求与最终折叠分别出现第 1、2、3 版。普通转录只发一次，单独通过。复审同一准备函数还把已解析的 config 放回 Promise.resolve，经 Promise.all 后起名 cfg 只给追踪读取两处字段。直接沿用 config，不改实际配置源。
- 同前缀主请求和压缩首段相等，转录、并行分块和最终合并统一为第 1 版，保留单次选中附件读取及持久纠正与记忆。session/compaction-single-step 3 项 36 断言通过。原前缀隔离用例改成真正准备普通请求，分离项目准备时限后发现 Bun 1.4.3 的 toMatchObject 配合 stringContaining 会把请求对象中的原字符串变为匹配器，最小输入独立复现属性类型变为 object。改为直接检查准备文本和实际值，保留每次等候 10 秒，30 秒请求组计时独立于总时限 90 秒。压缩用例同样使用 90 秒总时限，保留流式请求的 20 秒及 30 秒限时。
- 最终 harness-round2、prepared-request-budget、harness-convergence-intuitiveness-overhaul、harness-deep-hardening 5 项 46 断言通过，覆盖插件、助手隔离、延期、普通预算、503 切换目标、转录与溢出。包类型、文档与架构索引检查通过。第七轮已在上游，第八轮推送期间远端更新，检查合并与待推送集后重试遇到连接中断，将再次同步。未改动并行的工具错误归并和呈现。

## 第十轮 Recall 与计划，前缀复用与当前工具可见性

- 第七轮已在上游，第八、九轮检查合并与完整待推送集后再次正常推送中。继续原任务，不委托。读过 03-control、04-extensions、06-provider、历史开关与同前缀实施、工具权限测试。全仓查 SystemPrompt.ActivePrefixSnapshot、CompactionPrefixContext、Session.getInProject、setPermission、Message.User.tools、SessionLoop 与 LLM 的 resolveTools、toolsPreResolved、visibleExecutionToolIDs、applyToolExecutionPolicy、CapabilityRules.merge 与 evaluate、工具选择禁用和脚本调用。未发现新的调度异常。前缀来自本项目会话中上次检查点之后的最近请求，凭据、数据库格式、界面和执行授权不变。
- 常规工具表在准备时由 surface-resolver 合并角色和会话权限，单条消息开关单独生效。压缩预算却按旧表计价，发送时 LLM.resolveTools 再按助手权限和当条消息过滤，未纳入会话规则。消息禁用会使实际工具表与旧系统段不一致，收窄会话权限也可能仍把旧定义交给服务商。工具调用已有禁用防护，需要分别核实暴露和执行。另发现前缀类型逐字段重复、SessionLoop 两个开关转发函数无调用且未由构建入口导出。删除不影响实际工具面，保留 execution-surface 中的统一策略。
- 用初次发送的真实工具定义和系统指令建立快照，清理内存后核实用户关闭、会话拒绝及仍授权三种请求。只有当前权限仍容许上次完整工具表才使用同前缀，否则直接按既有转录方式准备与计价。保留当前助手限制、单次输入开关与会话规则，禁止通过前缀授予能力。使用实际权限结果和同一份预算工具表，合并重复过滤实现，删除冗余声明。验证流式请求、持久化会话与开关、工具顺序、通配、脚本、溢出、检查点与回放。
- 实测原请求和数据库都有 read。消息关闭时发送旧首段配空工具表，会话拒绝时旧首段和 read 定义仍被发送。修复后两者都用新的摘要系统段与转录，正常授权时与原工具逐字段一致，tool_choice 明确为 none。尚无被拒工具实际执行的证据。相同的通配过滤检查原本在另一个混合测试末尾，重复构造四个模拟工具，并依赖真实 Git、附件和分发器先完成。复用已有独立工具顺序测试的输入，合并重复构造，保留原分发器、附件和冲突验收。
- 初跑分发、脚本测试各超出 30 秒，重试仍超时。首轮脚本伴随 Bun 清理子进程、Git 原生监督助手退出及清理阶段找不到 ready.json。复核 hostGit 与 taskGit、监督器启动与退出终验、服务启动恢复及测试隔离目录。普通命令和任务命令共用物理就绪校验，命令行和 shell 各有启动入口。请求清理时原标记已不可读，不能据此判定生产故障。当前并行工作在统一夹具的 Git 模板，本轮不改其文件。另跑原生快速退出正向契约，保留脚本和分发原有时限并复验。
- 最终 session/compaction-single-step 五项 75 断言通过，权限切换、普通、同前缀和分块均验证持久回放。原生快速退出握手返回真实退出码 7。脚本单跑原时限 10.16 秒通过，随后分发器、工具顺序与通配开关、原脚本、同前缀和溢出五项原时限组合 48 断言通过。包类型、文档和架构索引通过。未更改监督器、夹具或脚本执行超时，未能根据已清理的目录确定首次助手退出的独立原因。第八、九轮推送已确认 fd22077ec 到 77cc19a6d。下一步核查子会话恢复时读写约束和可见简报。

## 第十一轮 Recall 与计划，子会话恢复后的只读简报

- 第十轮 2a988395f 已提交，拉取合并后单笔推送中。继续原目标，未委托其他开发代理。复读 03-control、04-extensions、12 月委派档案、只读收紧、父级所有权、工作树及生命周期记录。全仓搜索 DelegateAgentTool、delegatedInstruction、read_only、mergeDelegatedPermissions、setPermission、SubagentRuntime 的创建与恢复、promptText、委派元数据、工具表与实际调用，查独立会话和分叉、隔离工作树、后台与前台测试。任务编排的 delegated-worker 使用另一种任务指令，不进入这个会话工具。
- 已知权限在恢复事务中只允许收紧，后续输入和再次打开仍继承限制。创建时交代工作范围，包括共享可写时的改动说明。恢复则直接发送后续文本，先前可写说明仍在历史中，模型只能从工具表猜测限制。旧测试验证工具表、权限和拒绝回执，尚未比较父级实际发送的后续简报与持久消息。创建和恢复还重复构造模型、权限、工具映射、取消、上下文、回调和运行回执。模型覆盖的长期继承规则证据不足，此轮保持现有行为。
- 用受控流式提供方核对普通创建后收紧、只读分叉、关闭重载、后续省略或显式传 false。按当前有效只读状态，在同一条可见父级简报内简短说明只读，原文保持完整。避免每次恢复重复整段创建说明，普通可写续跑保持原文。合并重复的执行输入与结算构造，复用 SubagentTurnExecutionInput。保留父子校验、并发拒绝、隔离路径、模型解析、持久授权事务、后台取消、回调、分叉身份、创建失败时的回收范围。风险是重复消息、历史失真、错误删除已有工作树和取消归属改变。验证实际请求与持久简报、可见工具、只读收紧、后台与前台、分叉、隔离、归属和重开。无授权放宽、调度协议、存储结构或界面变化。
- 普通和分叉两个真实用例在修复前的五条后续持久输入均只有任务原文，状态为 delegated-read-only、edit=deny。合并构造后 47 条断言通过，含每条持久简报及模型请求、输入拒绝后的第二步、重开和父级权限变化。发现另一个测试仍查已在此前工作中删除的旧短语，改为验证当前初始限制和任务正文。首次类型检查提示 Instance.provide 的泛型推导多一层 Promise，恢复显式异步解包后重查。
- 工作树测试两次耗尽 60 秒时只完成三项 Git 建库断言。旧用例先用带种子的 memoryProject 建一次仓库和提交，紧接着重新创建要验证的 marker.txt 并再提交。改用仓库现有 memoryDirectory 和未提交模板，只为实际文件做一次初始提交。为整个集成用例留出 Git 准备与回收时间，独立约束各次工具执行并增加普通可写续跑的持久输入核对。保留真实原生 Git、父级后续写入、隔离工作树和清理结果。
- 最终普通及分叉只读收紧、重开与拒绝后继续 2 项 47 断言，父子模型与项目隔离、运行时创建恢复分叉和取消 4 项 21 断言，真实隔离目录的写入、续读、可写原文和清理 1 项 21 断言，后台并行、等待、取消、归属及只读模型覆盖 2 项 29 断言，合计 9 项 118 断言通过。隔离目录用例各次执行独立传入 60 秒信号，集成总时限 240 秒，最终耗时 55.10 秒。后台用例首次超时，原时限重跑通过。包类型、文档及架构索引通过，第十轮已推送。下一轮核对新建和分叉标题的截断及后台续跑时的分叉身份。

## 第十二轮 Recall 与计划，委派标题和后台恢复身份

- 继续原目标。第十一轮 70f5ff048 已完成上游合并检查并启动推送。读过 02-data、03-control 的标题、委派和重开，12 月原委派、分叉硬化与本记录第四轮。全仓查 deriveTitle、boundTitleLine、委派前缀、创建与分叉命名、registerManagedRun、includeForkedFieldOnBackground、forked、readSessionDelegationMetadata、Session.setPermission、后台唤醒、等待和列表投影。未委托。保留其他任务改动。
- 直接创建截前 80 个 UTF-16（16 位统一码转换格式）码元，分叉截前 72 个，再附固定标识。可截断补充字符、混入后续说明，且最终超过公共 80 字符界限。当前请求内容、标题及持久身份需与重开列表比对。分叉事实已经保存在子会话元数据，注册和列表有此值。后台回执在恢复时用额外标志主动省略字段，模型和工具元数据不能从当前回执区分分叉和独立会话。现有独立回归只比对了前台后续输入。
- 使用共用标题投影，在选择首个业务行之后计入原有委派标识并整体截断。保留完整简报与历史标题。以实际句柄返回的委派记录提供只读和分叉事实，后台回执统一取登记结果，删除冗余参数。普通与分叉用真实流式请求、重新开库、后台恢复、单项等待、终态列表和输入全文复验。不改调度、取消、授权、数据库结构或界面。复审另见子会话先启动再登记的竞态线索，当前尚无重复执行证据，下一轮单独核实共有生命周期。
- 最初在原六轮权限场景末尾追加检查，两组总时限都先耗尽。撤回该测试试改，改成独立的两轮用例，一次实际创建和一次重开后的后台恢复。改前普通和分叉均复现，六处标题末尾损坏，回执与工具元数据的 forked 都是 undefined，重建列表和运行快照分别为正确的 false 或 true。两条实际请求的完整简报都含原文。保留原权限场景。
- 句柄取自创建、分叉或权限更新事务返回的会话，登记和通知直接读取它的委派身份。删除控制回执字段的布尔参数、重复的权限和分叉参数，已有后台取消控制器同时确定后台运行。共享标题投影先选择业务行，再对带标识的整行做一次安全截断。重开后的六个标题和四处身份一致。后台恢复 2 项 8 断言，标题投影 8 项 8 断言，原始目标、标题流和父子身份 3 项 12 断言通过。
- 包内类型、文档与架构索引检查通过。测试只在隔离目录注册本地流式提供方，不借用用户会话。原有两组只读多轮测试保持上一轮验证过的内容，无总时限变更。
