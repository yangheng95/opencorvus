# 精确能力引用与空搜索词的统一输入合同

## Recall

用户持续要求由本人按批次调查OpenCorvus的界面、功能与缺陷，先分析并写spec，再修复、聚焦正向测试、可见GUI（Graphical User Interface，图形用户界面）真实网页交互与截图人工复核、已授权的准确openai/gpt-6.1-sol流式端到端验收，范围提交、fresh fetch/上游普通合并和正常推送。禁止Codex子agent、新聊天、分支/工作树及原生桌面操作，只使用可见应用内浏览器。当前不限模型请求，现有auth.json/models.json必须成对复制和退役，凭据不进入prompt、日志、spec或提交。

前批工具历史剪枝已在f065f4877c113174ac5078d9674e58a6357dc3ab正常推送并独立确认远端包含。65个正向检查、多轮真实业务及截图已通过，所有源均退役冻结，2559条规范消息永久保护，禁止重开旧源。本批从当前主分支工作；保留171用户删除、共享索引及其他任务正在修改的官网、发布和部署文件。

## 输入、现象与已读资料

前批retry的真实Tool Part prt_g0VdOp9sE004p06Q6W1l调用capability_search，传入完整授权ledger MCP（Model Context Protocol，模型上下文协议）叶引用、queries=[]及limit=1。Provider已生成真实调用，但AI SDK（Software Development Kit，软件开发工具包）按CapabilitySearchInput的queries.min(1)返回tool-input-invalid；后续纠正输入后工作完成，页面保留一次真实错误。2026-10-25-marketing-completed-revision也记录过相同输入失败，旧处理只将其认定为符合已声明schema的错误，没有修订精确引用操作与查询词数量的关系。

已读AGENTS、benchmark-debug-template技能、前批Recall和交付事实、capability-search-runtime、17-code-work-agent-platform、descriptor、catalog、reveal-owner、reveal-receipt、Tool定义及相关后端用例。全仓搜索CapabilitySearchInput、exact_refs、queries.min(1)、one to four及所有parse/定义/消费者；唯一输入定义位于capability/descriptor.ts。artifact批量queries属于独立合同，不改。当前函数没有额外capability-search.txt，以内联描述为准。

## 根因与影响分析

直接触发点是唯一共享输入schema要求queries至少一项；模型提交的完整exact_refs没有到达reveal-owner。精确激活与显式停用由exact_refs/deactivate_refs决定，本来不依赖查询词。catalog.projectCapabilityCatalogSearch将查询词去空白去重，以needles.every检查没有非空搜索词时的结构化浏览；空数组与已有[""]在这条真实算法中具有相同有界语义，仍经过调用者frozen Catalog视图、结构过滤和limit<=5。没有理由要求精确引用调用额外编造一个空字符串。

旧路径允许省略queries默认[""]，但显式[]被更早的schema拒绝；仅教模型纠正输入没有解决跨真实业务重复出现的合同缝隙。修复应在唯一声明中接纳零到四项，并明确描述[]的有界浏览语义；不加模型选择工具的host gate（流程门）、输入重写、容错分支、平行参数或新协议。

影响面覆盖所有使用同一CapabilitySearchInput的普通Work、Mission、Task编排器和worker，真实工具声明、Provider规范化及校验、catalog搜索、reveal-owner落盘与回放、receipt fingerprint重算。权限仍由原frozen Catalog/Harness、精确叶和materializer检查；本改动不增加可执行权限。未观察到调度、队列、唤醒、恢复或终态异常；原任务真实完成，当前范围是输入合同，不修改调度机制。

既有receipt的fingerprint包含解析后的输入，故省略queries时的默认[""]必须保留；不将[]重写成[""]，新请求的原始[]应原样写入与重放。旧合法输入的解析表示、持久格式、receipt版本和数据库schema保持原合同；本次只是增加可接受输入，不涉及数据迁移。旧失败Tool保留，禁止篡改历史将其伪装成功。

## 实施方案与验收

1. descriptor唯一queries定义移除min(1)，保留字符串上限500、数组上限4、默认[""]及严格对象规则。Tool描述同步[]和[""]的有界浏览合同。当前架构两处one-to-four文字同步零到四；历史调查事实保留。
2. 在现有后端正向检查中验证[]的有界搜索结果及四类caller一致，省略字段的完整默认解析、四项上界、超过上界的明确Zod错误；精确[]激活、[]停用、下一assistant step重建、相同调用重放保持真实输入和receipt。既有metadata/跨进程和多项目检查验证公共路径。仅将这些局部检查称为合同验证，不能冒充真实Provider端到端。
3. 先用目标正向用例取得当前schema的真实失败，再修改生产代码，重跑同一checker；测量真实Provider规范化后的搜索工具定义，遵守现有4000字符/1000估算token（令牌）预算。类型、文档和必要相关检查直接使用仓库现有工具，不无目标跑全量bun test，不新增或运行UI（User Interface，用户界面）自动化。
4. 新空隔离源复用已验证的Node正式界面构建及现有run-check、原生Provider审计/预检/结算基础组件。先打开可见应用内浏览器，再预检凭据、模型目录和实际gpt-6.1-sol/stream=true。只由真实网页Send提交公开合成业务；用本次真实授权MCP引用和queries=[]激活、读取登记原件并核对指定记录；在后续输入和独立项目验证引用所属本轮及真实重放。测试输入通过可见用户Message产生，不伪造隐藏消息或强制host路由。
5. 截图人工复核原工具调用、完成结果和后续输入。只读canonical消息/receipt/实际Provider审计共同确认[]真实到达生产路径、规范Part completed、当前能力成功执行及业务字段准确。具体样本以新源实际目录和真实引用为准，禁止复制旧Session身份。
6. 原句柄实际退出后才一次冻结数据库全部schema/行、文件/目录/Git和trace；成对退役凭据副本并核对原授权字节。全部旧源只读保护。更新本Recall/结果及相关索引，文档checker，范围提交、fresh fetch/普通merge、完整待推集合审查、正常hooks/push及独立远端证明，再继续下一批。

补充定义身份边界：本次schema和说明更新会改变规范化后的永久工具定义身份。catalog-binding.assertCurrent及SessionLoop.resolveTools已明确要求本轮冻结的permanent_provider_base_definition一致；旧进程中途换成新定义时保留既有StaleCatalogOccurrenceError合同，新权威输入从当前定义的revision zero开始。保留省略字段的[""]保证旧合法输入的解析表示不被改写，并不承诺让已冻结轮次跨定义漂移静默继续；不绕过该检查、不重写旧Catalog/receipt，也不把本边界误当数据库数据迁移。所有历史事实继续可读。

## 当前进度

基线正向checker empty-query-repro实际退出1（84680/f53fa5），8例中涉及[]的三例在同一min(1)处失败。可见网页原生Send同时复现：本次模型先用queries=[]、limit=5执行有界发现，尚未提交exact_refs即被tool-input-invalid拒绝，之后按原用户输入报告完整错误并结束；不能把这次调用描述成已经提交精确引用。前批保留的另一次真实失败确实包含完整exact_refs，两者指向同一共享约束。

baseline原句柄2719实际退出0（42fa7a），授权副本成对退役，freeze-baseline实际0；原页面错误及展开的[]输入已截图人工复核。源永久退役，不重开。随后仅修改descriptor的min(1)和Tool说明，保留默认值及其余约束；catalog四类caller正向循环、reveal-owner激活/停用和metadata跨进程/跨项目用例已同步[]。empty-query-contracts、empty-query-four-callers、empty-query-provider-budget均实际0，分别验证8+2、2、1例，共13个相关正向用例；没有运行UI自动化。

fixed启动时本人已打开可见GUI、准确Sol预检通过，在p/q两个隔离项目各自通过Work设置分配同一公开ledger连接。p的同一真实业务输入通过原生Send进入实际MCP执行及原件read；该源现已按下述结果正常结算并永久冻结。未发现本任务需要删除的死代码；未扩大无关清理、发布、技能或官网范围。

## 最终真实业务与保留事实

同一原生业务输入在fixed成功：p项目north第7条NORTH-000007/9.59、第2050条NORTH-002050/2808.50，总数2105。真实空查询有界发现成功，后续普通ledger关键词精确查找及queries=[]/exact_refs激活均有真实Tool Part和模型下一请求原输出证据。刷新闲置页面后再提交新用户输入，先用queries=[]/deactivate_refs停用，再用queries=[]/exact_refs激活，south第4条SOUTH-000004/11.64及第2099条SOUTH-002099/6108.09正确，总数2105。

q项目独立Work在p续聊运行期间由另一条真实原生Send启动。四次能力调用全为queries=[]，依次有界发现、MCP server过滤、MCP tool过滤、使用本轮实际结果中的完整引用激活；east第42条EAST-000042/635.46、第2105条EAST-002105/31848.65及总数2105正确。真实只读python调用逐行解析完整原件并保持amount字符串，未凭模型自述核验金额。

共9个成功capability_search事实，其中8个保留原始空数组，包含3次精确激活、1次显式停用。每个receipt的occurrence、call ID（Identifier，标识符）、revision、激活与停用引用均与真实输入/Message一致；两项目引用分别绑定自己的Session。实际下一Provider请求中的全部9个能力结果都逐字匹配规范Tool输出，三份完整登记文件与公开生成原件逐字节一致。business-contract实际退出0；页面展开完整引用与空数组、刷新后的表格、独立项目表格均已本人查看原始截图。

fixed原句柄83305实际退出0（a5018b），26次准确gpt-6.1-sol物理流式完成、22次logical done，全部reader已结算；授权副本成对退役且原Auth/models全字节相等。freeze-fixed实际0（97679/375d3e），冻结93表、185文件、505trace、26规范消息。baseline另保留5次物理流式、3次logical done和5规范消息，真实失败Tool仍是error，不修改为成功。总保留链为2590规范消息，两源verify-*-delivery均退出0，数据库schema/全部行、文件/目录、Git及trace均与一次冻结原件一致。全部源永久退役，不重开。

当前已取得13个相关正向用例及docs:check通过。第一次全仓typecheck因本任务范围外、尚未跟踪的tool/process.ts返回metadata推断不一致失败，精确错误为TS2322、metadata.count的number/undefined冲突；没有删除或混入该未提交功能。当前工作区随后为该Tool显式声明ProcessToolMetadata；按修正后的实际代码重跑原全仓checker empty-query-types-current，42676/d72203实际退出0，8个类型任务通过。最终empty-query-final-docs退出0；第一次真实失败保留，不伪装为通过。

[原始截图与去凭据聚合证据](../../artifacts/2026-12-10-capability-empty-query-review.zip)包含基线明确错误、真实完整精确引用与queries=[]、停用后重新激活的south结果、独立q项目的east结果。没有UI自动化、隐藏窗口或仅凭页面文案得出的端到端结论。最终范围提交、上游普通合并和正常推送以本记录所属提交与远端包含关系核对，不创建版本发布。
