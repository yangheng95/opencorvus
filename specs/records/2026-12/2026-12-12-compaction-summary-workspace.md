# 最终请求预算与压缩后的真实工作余量

## Recall

用户持续要求本人分批调查/修复OpenCorvus，根因与影响分析先落specs，真实可见GUI（Graphical User Interface，图形用户界面）Browser Use、原图人工复核、聚焦正向后端合同、准确openai/gpt-6.1-sol、LLM（Large Language Model，大语言模型）全流式真实任务，清晰提交、fresh fetch/普通merge/完整待推集审查和正常push后继续，直到明确停止。不使用子agent、新聊天、分支或工作树；只用IAB（In-App Browser，应用内浏览器）2，不操作原生桌面或用户进程。现有完整auth.json/models.json成对副本和不限请求已授权，秘密不进prompt/日志/spec/提交。禁止UI（User Interface，用户界面）自动化、流程gate（流程门）、伪消息、双事实源、fallback（后备路径）、强推/变基/跳过钩子。保留171删除、全部无关修改和inbox-runner.ts。

原要求包括调查DeepSeek Harness的工具结果压缩；已读固定源码调查`2026-12-10-tool-result-trimming.md`及原实现记录，当前06-provider架构已经删除压力附近的历史pruning writer以保留稳定前缀，不能恢复已删除双路径。本批调查摘要后的工作余量，不把出口50KB预览当作工具历史压缩。

前批57819b6620163f3c444924bc3fbe3c73edfc5ad2已正常push，原23836→d27bce/0，独立ls-remote精确该SHA，全部钩子通过。71项独立后端合同、准确模型首轮32步三附件和独立两轮bulk28步两附件通过；数量修正未通过。详见[前批规格](2026-12-12-compaction-user-chronology.md)和[原图/产物/未完成包](../../artifacts/2026-12-12-compaction-user-chronology-review.zip)。前批结束217状态、index空、本批产品文件干净，171删除保留。新私有compaction-summary-workspace目录保存起点。没有委托。

77数据库源、3档案、3860规范消息已完整保护核对，原56806→fa817a/0；tab106/107与所有退役源永久只读，不重绑/重开/克隆运行态/重新冻结。新实例只复制代码、公开输入和正式Node构建的静态UI；所有模型前先可见页面，再验证凭据usable、目录projected和实际准确模型/stream。

## 已读与搜索

已读现行02-data/06-provider相关合同、前批Recall、Message.filterCompacted/coverage与recent-tail选择、runtime/agent-loop的predictive/reactive预算消费、runtime/turn-budget、ContextBudget/RequestBudget、SessionLoop的三个生产消费点和控制消费者、compaction输入/相对缩小验收/buildPrompt、LLM.stream的最终容量检查与output reservation。全仓检索compactionThrashingOverflow、headroom、source统计、调用和测试；历史7ecb29dac→80feaaf3e将既有检查移到微内核。旧测试手工传两份summary，尚未证明过滤视图路径；不能把命名或模型自述当作根因。

## 当前证据和待验证根因

前批修正只有两个真实用户，第二用户原文、source parent、tail与7份actual preparedInput的覆盖顺序全部正确：3次未覆盖在摘要后，4次完整覆盖在摘要前，phase commentary。新工具ID和14个新增规范消息持续推进，原规范用户没有被队列重复投递。四次读取同一33行报告，另有CSV/JSON/README和目录各一次；报告仍是原值，目标north3377254/row7=25未产生。本人GUI Stop后所有80物理请求settled，79EOF+1人工中断，0逻辑failed/retry；它不是自然预算终态失败。

正式runtime.agent-loop WARN日志证明每个小读取后立即压缩，例62244/62388/61805>61440，threshold0.24、usable256000、完整43通用工具未缩减。最新摘要仍明确保存+4要求、预期值、已读报告、尚未写入；这些是输入证据，不能当作模型一定能继续的证明。最近的读取结果在无tail的再次压缩中被折叠；是否因失去编辑/计算所需精确内容而反复读取，仍是待验证假设。

`compactionThrashingOverflow`先数输入数组内同source有效auto summary，少于2立即返回；普通/反应路径传Message.filterCompacted后的视图，通常只剩最新summary。它可能漏看真实历史；但直接用规范计数恢复15%余量/工具数cap也可能将已经真实成功的32步/28步流程误判。必须同时证明检查的事实来源和判断合同，不能为拦住本例而加入主机工具/流程选择或将正常进展叫作thrashing。

当前摘要成功只检查完整stop和summary+保留用户小于替换历史；尚未证明它在实际continuation envelope下留出可用工作空间。compactor input预算用usable*0.85，不能直接当作普通执行threshold后的剩余空间。固定system/tools、不可压缩用户、摘要、最近read和reasoning各自预算目前未知。下一步新空baseline只读真实任务，以现有Log.init INFO记录正式context-diagnostics，先测量再决定方案。

## 影响与验收约束

这是Chat/Work/Task/Mission共用的预算、模型历史和控制恢复机制；审计覆盖全部生产入口、Session/Task/Mission执行轮次、正常/终态、重试重启、串并行与多Project。输入接纳与SessionEventLog因果、不可变Part和权限不改写。任何新接口/配置/持久格式须先全仓定义/调用/同语义/历史搜索，遵循单配置面和保数据迁移；当前不预设新增持久字段或第二状态。

先用真正writer/SQLite/生产filter/AgentLoop建立正向复现，验证明确预算输出/typed error/保留结果/控制状态，不写负向核心断言或UI自动化。模型验收仍保留原0.24与全部工具，不通过加阈值/隐藏工具/重写原件掩盖问题；原首轮三文件、数量修订新旧附件和独立两轮stdout恢复继续是端到端指标。GUI保持可见，真实Send/打开/下载、原图人工查看，独立全行/样本/HTTP字节检查。原件和旧运行态只读。

## 实施前状态（历史记录，来源现已退役）

新baseline（PID36196、port54018、tab108）只复制代码/公开输入，现有Log.init INFO；可见首页原图后才预检，准确Sol凭据/目录/实际流均通过。6102码元公开背景的只读任务由真实Send提交，5步自然完成，文件名和165068/165077字节原图人工复核。它是预算观察，不是盘点/数量修订验收。当时服务空闲，GUI保持可见；该来源最终已正常退役。

正式SQLite诊断33210→89fe67/0：两份有效auto checkpoint在规范历史可见，真实filter只投影最新一个；原检查分别报告completedAutoCount2/1。诊断仅证明计数来源不一致，不能把15%余量或工具数cap当作正确功能合同。

更直接的数据流缺口已定位：AgentLoop.executeStep先对SessionLoop.buildPrompt返回的调用方系统块计量；LLM.stream之后才composeSystem（代理或Provider提示、side-chat、continuous goal、verification discipline、observable narrative）、添加requestLanguage并运行system/params hooks和最终工具权限投影。早期判断并非最终请求。当前LLM硬容量检查是在最终完整数据上，而predictive压力检查在此前的部分数据上，二者口径不一致。

原生实际wire与Token估算器逐字节对应的首轮消息和正式日志证明：初始message序列6161字符/2211 tokens；早期system8871字符/2226 tokens，43 tools schema212194字符/53065 tokens，early fixed55291，total57502。实际发送system54037字符/13522 tokens，漏算11296。以已经准备的同一43工具schema加实际system，固定部分下界66587>原61440触发线，尚未加任何用户/摘要/工具结果。没有重构native协议schema来伪称精确供应商计费。测量先因Windows文本CRLF与网页LF归一化不符失败，保留原错误；按真实原用户LF字节核对6161字符后才推导，未删身份核对以强过。

因此，原0.24场景在完整估算合同下并非应当完成任务的可行预算。后续必须保留它，验证明确typed PromptBudgetOverflowError及完整分项，不能改阈值后声称原场景通过；另设有真实工作余量的独立公开任务压力配置完成业务/压缩验收，并公开二者区别。候选配置暂定max_context_tokens128000、threshold0.75（96000），完整固定上下文约66k后仍可保留约29k消息工作区；它是另一正向业务场景，不替代原61k拒绝合同。若正式完整估算给出不同分项，先更新此推导。

## 收敛方案方向（实施前记录）

让最终请求准备与真正发送共用同一个现有LLM数据流。拟将LLM.stream里SDK（Software Development Kit，软件开发工具包）调用前的准备抽成LLM.prepare，返回现有PreparedRequest事实和只使用该次捕获结果的start方法；stream成为同一实现的prepare→start简写，不重复compose/hook/鉴权/工具解析，不创建另一配置面或持久影子状态。最终prepareStep的实际覆盖容量检查保留。

SessionProcessor在原活动/attempt所有权内准备，真实发送前把最终system/messages/tools/capacity/output交给调用方的预算完整性检查；若需摘要或明确失败，返回显式deferred，正常释放准备活动，不制造空模型流、用户/工具消息、Provider失败或伪造finish。AgentLoop消费这个实际准备结果作唯一predictive判断，之后沿现有onPredictiveCompaction/stopWithBudgetError收敛。普通root可沿原精确空assistant移除合同，Task-root已接受来源必须保留；Processor须在任何默认stop封口、Part丢失检查和snapshot补写前处理deferred，不能把未发送请求当作成功模型回复。Reactive路径继续用同一次最终预算、真正Provider overflow分类与原控制因果。

旧两摘要/15%余量/工具数cap没有可靠的生产事实来源，且66587固定下界已证明它会拒绝此前真实成功流程，不能直接补规范计数令其生效。是否删除该无效启发式，并以准确完整预算/实际可恢复性判定替代，须完成全仓调用、测试和终态审计后落最终方案；不得为了拦住本例新增行为门控或换另一经验cap。

尚需核对：Processor的资源/finally/accepted Task-root路径、重试时每个attempt准备一次的真实身份、LLM.prepareMessages和prepareStep的现有调用、所有PreparedTurnStep生产及测试适配器、exact output hook容量、完整runtimeSystemMode、直接helper调用及旧预算测试合同。没有产品代码修改；以上是待完成核对的方案方向，尚不据此开始实现。


## 实施前最终方案与生命周期审计

已核对生产PreparedTurnStep只有SessionLoop实现，Chat/Work/Task/Mission统一消费；其它六处是后端合同适配器。SessionProcessor生产创建点为SessionLoop、compaction和permission-continuation，后者只接管工具续做，不新增Provider发送路径。所有SDK实际发送仍经LLM.stream当前封装；已有prepareMessages/prepareStep、system/params hooks、output reservation、权限解析和原生phase必须原样保留，禁止另起Provider调用。

确定实施：

1. 将LLM.stream的实际请求准备抽为LLM.prepare，返回已有PreparedRequest形状（system/messages/tools/capacityTokens/maxOutputTokens）和捕获同一次结果的start；stream保持prepare→start的单实现简写。语言/system/params hooks及工具权限解析每attempt只做一次。只有start进入SDK/真正request Trace；没有伪空流、隐藏消息或准备结果缓存。
2. SessionProcessor在现有withLLMActivity的真实attempt内prepare，然后执行调用方给出的纯预算完整性检查。检查要求摘要/失败时正常返回deferred；在默认stop、time.completed、snapshot补写和丢失Part收敛之前返回，由原AgentLoop完成控制或错误。现有清理/活动settlement仍执行；已有Task-root accepted来源不能被完成/删除。其他helper没有检查就直接start，旧process调用遇到不合法deferred须明确失败，不吞掉它。
3. AgentLoop将唯一predictive决定移到这个最终准备边界，完整system/实际授权tools/消息与最终output reservation共同计量；auto/config阈值及不可恢复typed error使用同一容量来源。检查只返回是否可发送，不教模型选工具。决定被Processor正常移交后，沿现有onPredictiveCompaction/stopWithBudgetError执行。真正Provider overflow、后结果压力、旧控制重放与新事件seq保持原因果。
4. 删除已经证明不可靠的compactionThrashingOverflow数量/15%/工具数启发式、SessionLoop别名和专用旧合同，保留实际完整请求在checkpoint后仍无法恢复的明确错误。它不是兼容路径或业务工具gate；不以计数替代真正容量。不调整工具集合、schema、持久格式、数据库版本或用户配置。
5. 先建立并运行原路径的聚焦正向复现：实际最终system hook改变压力、真实流式HTTP请求与准备内容一致、output hook容量、deferred保持Task-root/普通空occurrence合同、可恢复压力创建正确控制、固定前缀过小返回精确错误；所有旧适配器合同按最终准备边界更新。检索到的LLM.stream spies仅是局部Tool/Memory/Permission合同，必须更新准备模拟边界或换真实本地协议，不能冒充端到端或为了旧测试保留旧实现。真实SQLite计数诊断已保留为基线事实，不继续作为新产品启发式合同。

资源风险：prepare仍在实际activity和abort signal内，不在外部提前取Provider上下文；retry为下一真实attempt重新准备，start使用该attempt对象，不能跨Session/Project复用。准备中取消必须沿原activity取消收敛；0网络frame的正常deferred不得写成模型成功答复或Provider失败。messages不由预算回调改写；原Part/用户身份/queued输入分区与摘要phase原样保留。

公开文档须同步06-provider/02-data的完整预算和准备边界。没有新持久数据，迁移不适用；不发版本/Release/tag/PR。每项实现先聚焦后端合同和必要类型检查，再真实可见页面与原图复核。原0.24/256000保留为不满足固定预算的正向错误合同；另用独立128000/0.75、同公开6102输入、全部43工具，验证初次三附件、+4更正新旧附件及两轮完整stdout恢复。失败继续追根，不能把第二配置说成原场景通过。现有77源/3860消息继续只读；本baseline仍空闲可见，产品实施前源快照已保存在私有originals。


## 实施复核：准备期间取消的共享收敛

在把检查移到真实activity/attempt后，发现新的移交竞争：检查返回false与activity取消可能相邻，若catch已记录真实取消而仍优先返回deferred，会跳过error封口；kernel也不得在外部abort后新建compaction控制。这是所有Chat/Work/Task/Mission共用边界，必须同时覆盖prepare开始/完成、普通/Task-root来源、正常/终态、重试/重启与并发Project，不降为个别用例。已有effect/tool尚未执行，不能制造取消Tool事件；原accepted source仍由原owner取消/恢复合同收敛。

实现前决定：检查返回后先检查实际run.signal；只有没有assistant.error/真实failure occurrence的正常准备移交才返回deferred；kernel消费deferred前检查其外部abort。真实取消继续走原Processor错误/Part/终态路径，不能被预算决定覆盖。新增聚焦正向合同验证明确的取消错误/完成状态与有效budget移交，而非以“不调用Provider”为核心断言。代码复核发现，尚未用模型失败或UI现象冒充已验证根因。

首个真实本地流/SQLite回归原95020→311f21/1，最终system hook使完整压力超过153600但原路径仍finish stop；修改后该合同与7项原生phase合同原72894→ae39d9/0全部通过，初次类型原12831→a02219/0通过。后续异步start和测试边界更新仍需新检查；不能用先前8项代替后续验收。


## 真实页面复核：预算失败的重复伪正文

候选tab109在原0.24/256000下真实Send相同公开任务，2秒得到精确PromptBudgetOverflowError：69103>61440，system+schema266231字符。页面同时在正文和错误卡重复相同消息。全仓只有SessionLoop.stopTurnWithPredictiveBudgetError写入固定前缀的TextPart，并在同一个assistant.error存真实typed error；没有模型请求产出该正文。直接触发点为已移交预算错误，根因是旧host writer为错误再合成一次助手正文，造成双路表现且不符合真实参与者要求。

已核对completed-reply的规范SQL/JS与最终回复选择：完整error/finish/time/accepted-input身份即可终态，不要求TextPart。唯一修复是删除该TextPart writer及只服务它的message变量，保留真实error、finish、completed和Session.Event.Error。原Task-root来源/Part不可变，历史已写正文不回填改写；没有schema/协议迁移。原模型/工具内容不受影响。真实页面必须在新候选重新截图，不能把旧图当作修复后；聚焦错误合同验证规范error和终态，不能新增“没有正文”核心负向断言。

同时复核到触及的on-demand Git Snapshot后端测试把零调用/缺省snapshot作为重点。移除这些负向断言及专用spies，保留真实消息边界、完成的Read/Memory结果、并行写入文件内容和真实Git比较的正向输出；未新增或运行UI快照测试，Git Snapshot不是UI自动化。其余17份局部测试的49个stream spies和两个worker factory以共享准备替身迁到新API，旧body不改，实施前git diff为0，原件已保存。


## 新合同与独立运行准备结果

三个真实本地HTTP（Hypertext Transfer Protocol，超文本传输协议）/SQLite合同通过：完整system压力、最终output hook对应实际stream/max_tokens=20000，以及准备期间取消的MessageAbortedError和completed终态。第一次组合检查因本人误写native-continuation-phase文件名失败；保留原19492→bce75c/1，实际三个新合同均通过，已按真实compaction-continuation-phase路径启动完整触及回归。后端类型原36731→c281dd/0通过。没有把文件名失败当作产品失败或成功验收。

新final实例预检准确Sol/stream通过后，私有验收控制器错误预期初始化仅产生两个policy差异，实际当前terminal初始化会在已有project配置内追加terminal和schema，仍是三个文件。公开pressure配置被完整保留。原31917→d6131e/1正常配对清理，2规范消息一次冻结并永久只读；只修控制器预期，从代码和公开输入启动全新final2，不复用该源。它不是业务任务失败，也没有修改产品初始化逻辑。candidate原13411→e3cea8/0自然typed预算错误后正常退役，3流EOF、2逻辑done，4规范消息一次冻结及只读核对通过。


局部回归发现Memory organizer/title等helper直接消费LLM.stream，Bun spyOn修改namespace导出的prepare不会替换stream函数内的词法prepare绑定；把全部stream替身只迁到prepare导致这些helper走真实Provider解析，出现明确ProviderModelNotFoundError。根因属于测试边界迁移，生产stream单一实现正确。共享局部替身现同时覆盖两个公开入口，复用同一个mock factory/调用记录并成对还原；Processor仍先返回准备shape再由start调用，helper直接调用同一个factory。真实HTTP和Sol验收均不使用该替身。worker仅调用Processor，保持prepare替身。失败原日志保留，受影响Memory/title合同必须重跑。


final2真实盘点24步自然完成，三附件的实际HTTP 200/Content-Disposition/工作区字节、全部源明细/六样本及未改原件通过；UI真实点击三附件显示Download started，Explorer中MD/CSV/JSON均已打开、原图人工复核。首轮在96k触发线内未产生checkpoint，私有检查器不再把每个阶段必须发生摘要作为业务正确性门槛，按实际phases列表如实记录；corrected续聊仍要求实际checkpoint。界面两个More菜单、context信息面板及斜线草稿未提供可用手动压缩操作，草稿未发送并已清空。因此通过现有公开session.summarize API创建真实auto=false控制，再在可见页复核摘要和后续Send；不能宣称点击了不存在的GUI压缩按钮，也不能将手动控制冒充自动压力。


## 最终实现与正向合同

普通AgentLoop预算检查现在只消费Processor在原activity/attempt内取得的最终LLM.prepare结果，包含完整system、语言和system/params hooks、实际权限投影后的43 tools及最终maxOutputTokens。start捕获同一次准备结果，stream只作该单实现的简写；实际Trace和SDK发送仅在start发生，原每step硬容量复核保留。预测和reactive使用同一实际预算。正常deferred先释放准备活动，再沿原控制/typed error消费；准备期间取消优先保持真实错误终态。没有持久影子状态、模型路由门控或新配置。

删除已被规范SQLite/filter诊断证明不能可靠成立的两摘要/15%余量/工具数cap启发式，保留真实完整请求的不可恢复判断与明确尾段重建规则。删除predictive预算失败的host合成TextPart，只保留真实error/finish/completed/Session error。现有历史Parts不改写。02-data和06-provider已同步；无schema或持久格式变化，迁移/版本/发布不适用。

22个直接受影响后端测试文件最终共175项正向合同通过。正式检查器均为Bun1.4.3；原22文件批次44430→514e05/1中仅Project Memory文件因旧测试替身边界失败并污染该文件后续settlement，原日志保留。修复局部替身后Memory/Session Memory/title三文件91845→7a8dfd/0共41项通过；新增最终system、实际output hook与HTTP max_tokens=20000、准备期间取消、deferred后同assistant和accepted input身份真实流式恢复四项，与kernel五项79667→146fa9/0通过。受共享替身影响的四份Capability文件再以33014→ead2f4/0通过。其它受影响的Tool结果、权限、Task-root多step、producer/retry/midstream、native Mission持久化/重启/并发Project合同通过；局部模拟不冒充Sol验收。原文件名误写组合检查19492→bce75c/1单独保留。

原后端typecheck36731→c281dd/0、docs:check（362 operations/26 groups）5092b9/0通过；实际push钩子与提交SHA以本批交付回执和Git事实为准，不以先前单包检查替代。不运行UI自动化。触及的Git Snapshot测试改为真实消息/完成的Read及Memory输出和并行写入/Git对象比较的正向合同；kernel移除Provider零调用核心断言。

## 最终真实任务与原图复核

全新final2只复制代码、公开输入和已通过正式Node构建的静态UI，tab111/112/113均可见。预检分别证明既有凭据usable、准确目录projected和实际gpt-6.1-sol/stream=true；内容不写入本记录。P使用当前单一Project配置128000/0.75（触发线96000），Q保留256000/0.24（61440），没有修改产品默认值或减少通用工具。

- 主Work先以相同6102码元公开任务24步自然完成两仓盘点：各1500行，north3377250/south3387750，六个Unicode样本正确，MD/CSV/JSON三个真实附件。GUI逐一点击下载，Explorer逐一打开并查看原图；独立检查全部源数据、完整导出、文件内容及实际HTTP200/Content-Disposition/工作区字节。
- 通过现有公开summarize接口的auto=false控制产生真实流式摘要，原81040→8b45de/0；页面实际展示Compaction handoff。随后GUI Send真实+4更正，20步自然完成：north3377254/row7=25、south及其余样本保持原核对值，人工调整记入报告，三个新附件正确。旧三个附件仍返回修订前原字节；source和两份原始导出保持原样。主Work累计45步（含手动摘要），47规范消息，最终stop。
- 独立Work第一轮只读5步自然完成，第二轮直接一次node warehouse-export.cjs north，工具预览44262字符且truncated=true，保存的完整stdout165069字节与公开源加换行逐字节一致。恢复完整原件，按全部1500行计算north3377250和三个原始样本，生成bulk MD/JSON两个附件。第二轮实际完整预算96419>96000，自动auto=true/overflow=false摘要正常stop后继续，最终两轮累计22步、24规范消息、自然stop。真实GUI下载两附件并逐一打开文件预览，独立HTTP/内容/原件检查通过；主盘点三个更正文件在独立Work后仍保持同一实际字节。
- 独立Q以同一公开输入自然产生PromptBudgetOverflowError：69103>61440，system13522 tokens、43 tools。真实页面新原图确认只显示准确错误卡；它证明预算错误合同，不是原低预算下业务成功。该预算固定前缀已不可行，不能以P的通过替代Q业务结果。
- 原生实际请求对照规范用户/parent/tail证明主Work40份用户投影（20已覆盖在摘要前、20真正新输入在后），bulk6份已覆盖用户投影在摘要前，均保持原文身份及checkpoint phase=commentary。一般用户/模型消息和普通native phase不改写。

final2原64465→7616b5/0正常退出：74个真实物理请求全部HTTP200且读取EOF，69个逻辑activity全部done，0failed/aborted/retry；配对副本已移除，原auth/models文件字节相同。一次冻结102表、382文件、1009 traces、75规范消息后永久只读；不重绑tab111–113，也不重开/克隆/迁移该运行态。此前80数据库源、3档案、3874规范消息原11868→421f47/0全部保持；加入本源后的保护事实和交付范围如下。

原图、明确错误场景、八份业务交付、聚焦检查记录与独立复核见[本批证据包](../../artifacts/2026-12-12-compaction-summary-workspace-review.zip)。包内保留控制器初始化失败和旧低预算重复正文截图，不把它们当作成功截图。没有凭据、模型目录内容、数据库或原始Provider prompt。

## 已知边界与后续

0.24/256000原场景在完整估算下明确不可行，业务验收未达成；本批交付是准确拒绝及独立可行配置的真实工作恢复，不宣称降低固定工具成本或提升模型实际容量。估算不是供应商精确计费。此次检查没有用源哈希、缓存分数或模型自述替代行为验收。

横向代码复核另发现现存onReactiveBudgetOverflow仍写host错误TextPart；涉及真实Provider主错误与后续预算决定的occurrence归属，尚未完成独立根因/影响分析和运行复现，本批未修改该路径。下一批优先审计和收敛，不据此宣称全产品错误消息已统一。本批没有发布版本、tag、Release或PR。


## 只读保护与交付范围

此前80源完整核对11868→421f47/0与新增final2只读核对19053→9a1696/0共同证明81数据库源、3档案、3949规范消息保持完整。后者在一次冻结后比较全部102表schema/行、382文件、目录、Git状态与1009 traces，不重建期望值或改变来源；不是源码哈希门槛。baseline、candidate、final初始化失败及final2全部已退役，既有auth/models原件字节保持相同。

本批范围为7份生产预算/准备边界文件、其直接后端合同和3个局部替身、2份架构合同、本记录/3索引与证据ZIP。实施前17份旧mock文件的git diff为0，原件已保存；本批没有混入foreign过程/调度/OS改动或171删除，也未改inbox-runner.ts。触及的旧零调用/空列表核心断言已删除，保留真实消息身份、当前工具集合顺序、明确typed error、当前MCP catalog版本和完成结果；实际Git不可变对象比较保留为有效身份/完整性证据。

提交采用精确路径，Artifact索引只暂存本批新增行、保留原有并行编辑；按当前main/origin/main fresh fetch、普通merge、完整待推集合审查及正常push，不跳过hook、不变基或强推。实际提交与推送成功需以后续Git结果为准，本记录不提前声明远端完成。
