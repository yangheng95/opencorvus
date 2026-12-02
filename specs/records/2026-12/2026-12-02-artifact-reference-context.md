# 产物引用执行轮次与错误契约调查

## Recall

用户要求本人持续分批体验并调查 UI（User Interface，用户界面）/UX（User Experience，用户体验）、功能及缺陷，先根因/影响分析并落盘规格，再有证据修改、聚焦正向非 UI 检查、真实桌面交互/本人截图复核、精确 openai/gpt-6.1-sol 流式真实任务验收、清晰提交、fresh fetch 普通 upstream merge、正常 hook push 原进程实际 0、独立保护后进入下一批，直到明确停止。现有凭据与完整模型目录成对授权，模型请求不限。不使用 Codex 子 agent、委托、新聊天、分支或 worktree。禁止 UI 自动化、DOM（Document Object Model，文档对象模型）/组件/文案/快照/浏览器 fixture/像素基线测试；不操作用户正在使用的窗口或重开冻结任务。

起点 main/origin/main 3beb60f559ccc4e562faec72ff743af2901438b4，0.1.58/schema15/Bun1.4.3/Node25.7。上批26文件真实修复 MCP（Model Context Protocol，模型上下文协议）初始执行身份及六预置 Browser get_text 授权；58正向用例/431断言，真实基线91和final114精确Sol/流式/HTTP200/EOF，final Task12分37自然completed、Mission自然completed，真实中英文工具记录/Markdown与JSON预览/原生两文件下载及最终作品本人看。原observer68766→aed16e/0后原service8399→79882e/0，成对副本退休、原来源bytes保持。原normal push66756/96cdb3→f0dcde实际0，所有正常钩子通过/secret0；独立38335/a344c3→698046实际0，远端/上游/HEAD3beb、0/0/index空、用户178原状态/五共享索引bytes保持。17 ZIP原成员1358061B、ZIP1012446B及两直接原图均Git原件比对。

全部旧原件冻结：上批final6会话102消息/92表/740文件82161871B及两原生下载；baseline5会话83消息/92表/42Project文件，原服务0、初次私有observer关闭顺序失败1保留；更早主数据库/Tool请求进度终态三表/6会话126消息/72历史、资源、下载、记忆及两个control DB完整保护。前批所有新页已关闭，旧816绑定失效而原旧服务已退出，用户页面未操作。新任务只用新隔离runtime，不给冻结DB追加输入或重freeze。

已读：当前02-data、03-control、04-extensions的Artifact来源/同Turn事实与Task/Mission observation合同；artifact-read-facts、artifact-provenance-facts的scope/query/locator/read/selection及panel分支；artifact-catalog工具描述与调用；plugin artifact reference/schema；prompt-profile-resolver现有Artifact上下文；artifact-provider-reference-flow、artifact-read-facts-provider-input相关生产接口测试；前批原102完整消息和3条引用的真实来源。已读benchmark-debug-template/computer-use技能，仍不委托。检索到测试为非UI的数据/真实writer/工具合同，尚未运行本批测试。基线HEAD/status与五索引原bytes保存在本批私有scratch。

## 可观察现象与初步假设纠正

前批真实调度Session在独立审查结束后，artifact_select(ar_Rlk4XZleYJE11v1p)和随后artifact_read(al_GqUwx1a28ae2IpOd、al_3VSumt4nQbEo_tst)各得到ArtifactReferenceResolutionError，重新搜索/读取后恢复，Task/Mission均自然完成。两错误并不等于调度失败，也不直接证明模型误用或产品事实丢失。

初始“跨会话引用”线索已被原消息证据排除：三条引用都来自同一ses_-zUNNrIOQzzLz0m9r7YF早先成功artifact_search/read，原producer msg_hN4ttrT9gcoz1MejIbG7和失败consumer msg_hR8bpazseGETaOHhJ9My属于不同parentID的真实wake轮次。producer parent为msg_task-root-control_art_hfQStIIEYX3SLKEZr6vT_art_hfQStIIEYX3SLKEZr6vT，consumer parent为msg_task-root-control_art_hzQaMxQmSkMDGKDFsclk_art_hzQaMxQmSkMDGKDFsclk。不能沿用上批收尾的“非本Session事实”表述。祖先/worker中出现相同ref只是原消息证据读取，不是这两次失败的直接来源。

现有scope明确按Message.parentID限定同一物理Turn（同一真实用户或编排输入的一轮），并按当前Provider step-start限定更早已完成Tool事实；schema描述与选择/发布工具也写有本Session Turn。当前架构明确采用该限制。一般locator/read错误却仅写“not a prior persisted ... in Session ...”，没有说明同Turn的事实范围，在这次原记录中该字面描述与确实存在的Session历史不一致。究竟需要只修公开错误、补工具描述，还是还有实际模型投影/上下文缺口，仍需完成证据核对，禁止先改校验或放宽事实范围。

## 分析与实施前约束

先横向审计全部生产入口：worker/scheduler的artifact_search/snapshot/read/select/publish、包publisher来源读取，以及Mission panel query/read/accept/complete。核对正常路径、终态observation/accepted Task occurrence、重试与重启、串并行、多Project/Task/Session隔离及物理Turn/Provider step边界。当前尚未发现队列、调度、唤醒、恢复或终态收敛异常；若发现必须立即扩为共享控制机制审计，不能以某个专家团通过排除。

核对真实114请求中相关工具实际schema/描述投影；工具声明审计若只保存名称/摘要而无完整schema，明确未知，不把缺捕获当未提供。原raw Tool输出、消息参与者和权限权威必须保持，不能改历史、把旧ref重绑到新Turn、按字符串猜locator、增加跨轮fallback或用host路由/流程gate教模型工作。当前角色已授权通用工具继续直接提供。

若确认公开错误契约缺口，优先使错误准确表达现有Session/Turn/完整读取/Task observation范围，保留原错误类型与code及原引用；同语义生产入口保持一致。只补真实能力/事实合同说明，不添加运行器流程门。纯错误文案也必须用真实生产writer和输入映射到明确错误类型/code/message的正向合同验证，不用源码字符串或UI测试。涉及的过期合同按当前契约修正；其他无关清理不扩展。

实现前需补齐根因/全仓定义调用/历史决定/数据与公开合同/测试/文档/交付/风险分析。当前产品尚未修改，实施方案未定稿；不能把错误提示不完整当作权限、数据或调度根因。

## 拟定验收

以冻结真实成功producer→新物理Turn真实失败→重新发现/读取成功链作为问题原件。若实施，聚焦真实production MessageStore/Tool事实的同Turn成功、跨Turn明确错误与新Turn自然恢复；Mission panel保持准确Task occurrence及observation事实，包publisher保持原来源权威。真实Sol新业务通过开发/ui本人创建，保留原自然请求，检查实际输入输出及自然终态；本人真实桌面截图复核错误可见性和最终文件取用。没有实际出现的分支只按合同覆盖说明，不伪称模型端到端。

任何新隔离Provider启动须成对复制完整auth/models，分别预检credential usable、目标模型投影及实际gpt-6.1-sol stream=true；内容不进prompt/log/spec/commit。所有服务observer先stop/join0再关service/join0，保护全部旧原件及本批新原件、用户178状态/五indicesbytes。所有改动结束前清晰commit，fresh fetch普通upstream merge/完整pending集合ownership审查/正常push原0/独立remote0/0/index/证据原bytes保护，然后下一批。不发布版本、Release、tag或PR。


## 根因与影响定稿（实施前）

87081e实际0在全新隔离runtime复制前批只读原DB快照，以真实生产resolver重放原Part/Message/Session输入：早轮次原locator准确解析task_artifact_resource；同Session后轮次原locator/read均得到原ARTIFACT_REFERENCE_UNRESOLVED。两个真实parentID不同；没有打开原runtime、写原DB、启动Provider或制造模型消息。因此不是持久化丢失、编译投影失权或跨Session泄漏。完整114请求审计只保留工具names/schema_shapes而非完整描述，不能从缺捕获断言模型未收到schema。

直接根因是四个公开错误detail把已按physical Turn和Provider step裁剪的查询结果错误地描述为整个Session或Task范围。实际早轮次已存在这些持久事实，所以“not a prior persisted ... in Session”字面不准确。旧路径保留了正确的过滤，却未把这个过滤范围带进错误合同；选择/发布已有同Turn说明、plugin短引用schema已有Session Turn描述，不能据此增加新的授权或生命周期规则。一般read工具总描述未解释物理Turn含义，可在原描述中准确补一句该事实，让已有参数合同与当前公开错误一致；不重复写profile prompt，不加host流程门。

共享入口审计：worker和scheduler通用catalog/read/select走相同resolver；artifact_publish及feedback-revision的显式来源解析复用read resolver；architect和Plugin ToolHost读取同Turn已选择/完整读取事实，后者自身invocation内完整读事实合并沿原owner，未发现不一致。Mission panel catalog/read、接受/恢复的read引用解析也走同Turn动作边界，并额外检查Task observation。Mission final completion是独立的当前终态occurrence合同：允许同Mission较早输入的完整chunks，核对每个 supplied ref 的终态引用与完整覆盖，不按当前Turn排除。其completion schema已专门覆盖共享ref描述，当前07架构有明确记录，故不改全局ref schema、不把completion限为当前Turn，也不改其错误。active/terminal、正常/失败/取消后观察与重开均以原生命周期/observation事实保留。

串并行与恢复：assistantActionFactScope从当前原Message.parentID取输入occurrence，从更早step-start取当前模型步骤边界；同输入的多个流式assistant/tool步骤仍同Turn，下一真实用户/编排/wake输入是新Turn。持久事实在同parent的重启读取可恢复；新parent重新发现/读取才建立本Turn事实。并行调用各自Part且只读当前step之前已完成结果，不使用同step尚未完成的后发结果。Session/Task/Project隔离沿原Database Session谓词及现有Tool owner；不新增全局缓存、跨Project复用或另一套authority。未发现调度、队列、唤醒、恢复、并发或终态收敛异常，不能把正常新Turn误判为控制故障。

数据与公共合同：只改未来四类ArtifactReferenceResolutionError.message的范围描述，保留类型、code、reference及writer持久化规则；不存在状态、事件、路由、SDK字段、schema或数据迁移变更。新错误仍可同时表示未知ref、前轮ref、当前步骤不可见或未完整读取，不能误断言某一种原因；普通generic错误准确说当前physical Turn中的prior事实，panel read错误同时说requested Task observation。历史failed outcome.message保持原字节，不改写原前批证据。07/04当前架构只补错误范围与物理Turn定义，前批收尾一处错误“非本Session”结论按新证据改正并明确调查更正，其他历史不回写。

实施范围：artifact-read-facts.ts两处locator错误与artifact-provenance-facts.ts两处read错误；artifact-catalog.ts既有read描述一处说明physical Turn为当前用户/编排输入、后续wake输入需本轮ref。保留全部过滤、控制流、模型工具提供和公共错误代码，不增加fallback、重试机制、影子状态或新schema。通用工具已授权直接提供合同不变。无UI源码变化；技术错误由真实tool参与者原样可见，界面现有本地化摘要owner不新增文案。

正向检查以实际production writer、相同parent多个步骤、后轮明确错误类型/code/message/ref、后轮重新发现/读取恢复为中心；panel partial/observation不匹配映射明确错误，Mission跨输入当前终态完整读取仍成功。不添加不调用/不存在/旧路径不可用断言。重放原冻结DB副本的真实两错误应只改变范围文案，同Turn准确locator保持相等；真实原件数据库、原消息、文件、download全部继续直接比对。后续真实新Sol业务从本人开发/ui启动，核对实际新输出与自然Task/Mission完成；若没有出现新错误分支，明示该分支由生产接口合同/真实原事实重放覆盖，不能冒称模型现场错误截图。

风险：通用错误信息会变化，已全仓搜索相关断言并定位provider-reference-flow、artifact-read-facts-provider-input、feedback-revision、panel-terminal-authority；保留既有类型/代码/含义，更新触及的正向合同。真实模型可能仍尝试历史ref，不能把文案澄清承诺为完全消除所有模型错误。私有重放不是LLM端到端或UI验收；额外模型业务必须新runtime/成对原权限，全部流式/reader EOF并按先observer后service正常退出。没有发现需扩大删除的死代码或UI自动化，未改产品或测试，现以本节为实施方案。


## 已实施及聚焦检查

产品仅四个错误detail补当前physical Turn范围（panel read还说明requested Task observation），既有read描述解释本轮输入及后续wake。所有原query、writer、控制状态、终态验收、短ref schema和权限不改。04/07当前合同同步范围，前批收尾一处“非本Session事实”的初步结论按本批原证据更正，其余历史原件不变。

原33679/e1e833→bd4d07实际1：provider-reference-flow全部9正向用例/48断言通过，新增新Turn补齐真实catalog/read后成功发布；panel provider-input新增后轮Mission验收夹具因复制旧Message.orderKey到新ID被生产writer正确报orderKey drift。已改为通过真实writer建立全新user/assistant原身份，不改writer或放宽校验，原失败日志保留；只重跑受影响文件b183fa实际0，1用例15断言。累计10正向非UI用例/63断言通过，四类错误type/code/ref/message正确，同Turn跨步骤准确解析、后轮重新发现/读取成功、Mission较早输入的完整当前终态证据接受均覆盖。fixture/owner边界隔离仅证明局部合同，不冒充模型端到端。

原冻结DB副本重放：baseline87081e/0、final9310d2/0；a2276c/0直接逐对象核对原先同Turn准确locator、两轮scope和错误kind/name/code/ref全部相等，只有message补实际生效的current physical Turn范围。原历史服务未打开、原DB未写，不用源码哈希检查。后端types原51320/bf5b1f→6513c1实际0，docs/空白899a50实际0（354ops/26groups）。

## 新真实业务已启动

final原35799/adfb18，子PID33112，全新隔离root/project，51232/ui/；成对完整auth/models和精确gpt-6.1-sol预检已分别credential usable/catalog projected/实际streaming true，真实预检2调用。Provider审计使用成熟非空known-text probes，仅核对实际请求中read工具轮次描述、locator参数范围和selection既有范围的JSON pointer及匹配；不注入模型消息、不以body/source摘要代替行为，不用模型自述证明收到或遵守合同。完整请求仍私存并沿原redactor，不记录凭据内容。

只读observer原49067/aed210、子PID21688在实际UI提交前HTTP200开始，必须结束时先stop/join0后再关service。本人专用895从真实/ui多步任务表单，选择原新project/通用/默认Dynamic，用与前批完全一致自然请求及README，点击创建并开始；Mission ses_-zUNNgi5rzzuTJ9vqH4t，页面明确openai/gpt-6.1-sol、真实执行中，原生create/started截图本人看后关闭895。没有把getter、过期ref修复指令或预设流程塞给模型。运行期间源码保持候选，未向任何冻结任务追加消息；9请求时新Task尚在自然创建过程，不提前称功能通过。


新Task tsk_g00VccJX4A00J9fCn8Kr/epoch1自然active，wrapper ses_-zUNNgSeAzzHw0FX3eay，orchestrator ses_-zUNNgRJUzzpGlYTXweD，制作ses_hukUKwYcD7RJ44aq0yUD。24请求时全部准确Sol/stream/HTTP200，23settled/1reading。实际Provider known-text probes已观察新增read工具范围句13请求、既有locator参数范围21请求、selection范围13请求，匹配位置在真实/tools/*/description或parameters/reads/items/.../description；不以模型自述或源码字符串测试代替这个发送事实。它只证明合同确实传输，不证明模型一定遵守或Task完成。全部更早保护原42572/9aa085→1bda1c实际0。新原生下载之前已完整保存两份前批同名原文件，后续真实下载必须保留这些原字节并独立确认新文件路径，不能覆盖前批交付。


## 最终真实验收与原件关闭

同一自然请求的最终Task epoch1自然completed，实际11分57秒；Mission真实panel_complete_mission(prt_g0VccMxQC00ZFCPCgvac)自然completed。完整生产101消息/6会话中31次Artifact/panel调用均完成，本次未触发两类纠正错误，所以没有声称新错误分支的模型现场或错误态截图通过；该分支以真实原Part/Message重放和生产writer正向合同证明。模型110请求全部精确gpt-6.1-sol/stream=true/HTTP200/reader settled EOF。

文件独立检查e1850b/0：中文备忘录8730B、JSON来源7471B，8来源锚点均有真实navigate返回同一url，8短引均在实际成功get_text返回中精确定位；本人完整核对主轴/overflow/替换元素与尺寸建议、nowrap/收缩、外部假定尺寸/先分行后伸缩、wrap-reverse及建议边界。一次#min-size-auto ~ dl:first-of-type未匹配，MCP显式is_error=true、plain错误文本原样保留；初次私有checker把所有get_text都按JSON解析导致c10f74/1，已按真实is_error区分成功文本与显式错误，独立计入这次错误再完成原验收，不把错误输出当正文或掩盖。来源均由后续实际成功定向读取支持，不依赖该失败返回。其他生产路径未改。

真实Provider请求中已知工具合同的位置分别位于/tools/*/description和parameters/.../artifact_locator_ref/description；只用于证明实际发送，不以模型自述或source/body哈希作为正确性证据。所有实际消息与参与者保持自然，未追加修复指令、未改冻结旧任务。

本人专用899真实打开Task完成页、展开中文Markdown与JSON树并点击原生两份下载，保存原截图人工看；5c2736/0核对新Downloads分别flexbox-notes.zh-CN (1).md、flexbox-sources (1).json与outputs完整bytes一致，前批两份不带(1)同名文件完整bytes保持。903本人打开Mission完成页及最终作品，展开后第一截图仍是inline旧帧，只作为inline图；重新核对AX确实expanded后另取final-native-mission-expanded原图并本人看到完整作品，后者才是展开证据。最后复看制作执行记录的真实失败计数，不据未看到完整payload的画面推断新UI缺陷；903关闭。新建895/899/903全关闭，界面中文，用户页面未操作。无UI源码变动或UI自动化，继续用8d已验证candidate UI。

严格先关observer，原49067/aed210→f82ebd实际0，6506原事件；再关service，原35799/adfb18→41f1ce实际0，110reader正常EOF、失败0、成对auth/models副本退休、原来源完整bytes均true。新原件一次冻结：2ccca3/0生产6会话101消息，原72907/4bede7→9cfbf0实际0完成92表backup、736文件79652538B、Project Git身份/状态、4个原runtime/observer/request/SSE trace完整字节副本及两新原生下载保护。全部更早主DB、三Tool表、126更早业务消息/72历史、记忆/资源/下载、两个control DB、上批baseline83消息/42文件与final102消息/740文件继续保护，原42572/9aa085→1bda1c实际0。

交付限3个生产文件的4条错误及1条工具定义、2个正向测试文件、04/07当前文档、前批调查纠正1句、Recall记录/3条本批索引和证据。15 ZIP原成员911089B/ZIP701177B和两直接原截图逐原字节比较，完整业务资料/外部原文/请求/消息/DB与授权只私存。没有更改权限、路由、SDK字段、schema、迁移、版本或发布流程。现进入清晰commit、fresh fetch普通upstream merge、完整pending ownership审查、正常hook push原0和独立remote0/0/index/原件/用户178状态五indices保护；实际Git回执在步骤完成后私有保存，不提前称已推送。
