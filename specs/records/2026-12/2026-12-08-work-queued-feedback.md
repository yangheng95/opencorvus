# 排队输入的可见反馈与接纳后消退

## Recall

用户要求本人持续迭代直到明确停止，不用子agent、委托、Codex额外聊天、branch或worktree。现有成对auth.json和完整models.json、准确openai/gpt-6.1-sol全部流式请求不限已授权。每批先全仓定义/调用/同义历史和根因影响分析落盘，再有证据修复、真实桌面原生交互/原截图本人查看、聚焦非UI正向测试（UI改动不新增/修改/运行UI自动化）、范围提交/fresh fetch普通上游merge/完整待推送归属/正常hooks push原实际join/独立实际remote与status后继续。禁止假消息、影子队列、host工作流gate、fallback、无效源码摘要门槛、粗暴回退、版本发布、tag或PR；保留用户和其它任务全部改动。

前批3959f1b0f4481c3ce44d90fcbc326e05604f964d已经完整交付：11文件204增4删，Project-memory提示明确本轮已投递对话权限，成功空回复完整响应不再误报投影失败。71准确Sol物理流全HTTP200 EOF、64持久logical done；真实两需求按各自accepted输入轮次先后交付，全量12/79.500及精确筛选3/15.375，另第三原生确认真实返回空正文并正常Idle，历史reload正常。24原PNG本人全看、四OS下载bytes相同；18项非UI正向断言、两端类型、正式Windows Node构建和446资源完整HTTP bytes通过。187成员2284333B白名单ZIP秘密值零命中并完整回读。commit0a16da/0、fresh fetch/普通merge且仅own pending848531/0、正常push原45884→61c325/0，b51ef6/0独立HEAD/upstream/实际GitHub严格3959、0/0、index空、180原status/171用户删除/五索引保持。最新全链只读保护原39267→ebfd0e/0，全部1833完整历史消息及SQL cells/文件bytes/目录/Git/trace保持。正常源53697/88639、observer47873/8304均原actual0，失败startup32579/1零请求和配对副本退役也完整保存；所有旧源永久冻结，不生产重开、恢复、复用或重冻。精确回执在前批delivery-joins.json。

本批起点main3959，原status180；保存五共享索引、171用户删除、当前其它发布任务的release-0.1.63记录和原三untracked，不把其它发布进度混入本批。用户自己的138页与所有用户进程不动；本人上一批171/172已关闭。恢复后先重读本Recall及随后进展。

## 已确认现象与调查范围

前批实际同Work原生追加时，后端canonical user.pendingDelivery=true，原SSE也确有该字段，前端泡泡只显示User和原文；候选3959同样见05原图。rg pendingDelivery packages/overlay/src没有消费点。其接纳后原字段在beginAssistantReply事务中去除，不能把Task/Session最新运行状态当作某条输入的队列权威。前批已经横审共享输入/owner/记忆通道并修复语义权限，真实输入没有丢失；本批以可见反馈缺口为目标，不重建队列机制。

已读当前tree-writer的ProjectedMessageFacts/MessageInfo、actualMessageQualificationFacts、metadata刷新、timeline regroup及变化比较；用户连续消息可能共用同一card，不能用“任一条曾排队”布尔值长期标整段。已读ChatBubbleIdentity、现有Badge primitive、SideChatPanel.SideMessage、projectSubagentConversationCard、两语言目录en-US/zh-CN、localeTag和当前identity CSS。三条卡片装配路径必须横审当前消息ID集合与规范info的关系；待定方案是从每卡实际user且pendingDelivery严格true的消息计数，live/full response/history/接纳清除共用真实metadata。公共接口/后端输入合同/SQL结构与执行状态不改。其它Task inbox的接收反馈有独立合同，不能按生命周期猜造本标记。

在产品修改前继续补齐所有定义/调用/同义历史、聚合/增量相等性、语言/无障碍、显示范围与风险，落盘唯一实施方案；本段不是已完成实施。所有旧事实仅只读。首次端到端进入新隔离recovered /ui，成对凭据/完整目录预检目标model与实际流。API仅建空Work/预检，业务输入由本人原生Send。

## 根因与唯一实施方案（实施前）

根因已经落实到三层事实：现象是前批真实pending原图只有普通User泡泡；直接触发为活跃旧轮次内提交新user，后端prompt/parts.ts写pendingDelivery，beginAssistantReply原子接纳后删除；前端tree-writer的actualMessageQualificationFacts既是live/full响应，也被两条history hydration MessageInfo装配使用，却没有保留这个现有字段，CardNode和ChatBubbleIdentity也没有呈现入口。因此旧路径只展示“已收到的原文”，无法表达尚待接纳，不是未入库或丢失需求。前批完整消息/原SSE/准确Sol请求及本批全仓源检索共同支撑，不能用泡泡的completed默认状态当执行/交付权威。

定义/调用/同义历史已读：Message.User schema/markPendingDeliveryIfTurnInFlight/partitionPendingDelivery/beginAssistantReply事务、当前02-data和07-panel的消息与Task Board队列合同；tree-writer三处actualMessageQualificationFacts、private MessageInfo、messageCardIDs所有权、regroup/projectedCardIsUnchanged、metadata刷新及公开只读ProjectedMessageFacts getter；该getter的file-change-summary消费者只按原accepted batch/步骤/工具判定，不应扩大其公共投影。SideChatPanel.SideMessage从真实info构造一消息卡；projectSubagentConversationCard用真实transcript合成展示卡，均需同一pending计数。当前identity、Badge primitive、两本地化目录与localeTag已核对。旧历史索引提到的2026-08-03 dated记录不在当前树，rg当前spec只得到本批文件，不重建已删除兼容路径；当前07-panel明确Task Board.queued的Composer通知是另一既有合同，本批不改它。

实施只有一个规范计数：现有message-part.ts添加纯显示派生countPendingUserInputs，严格统计role=user且pendingDelivery=true的实际info。原MessageInfo可选pending字段只留在私有projection；actualMessageQualificationFacts中央一次读该boolean，三装配路径复用，公开ProjectedMessageFacts及其getter保持原合同。CardNode加pendingInputCount显示投影；regroup从该段实际messages计算，并将count纳入增量相等比较；metadata刷新以当前card的精确session/messageCardIDs收集现有owners再重算，覆盖首条事件、聚合和接纳后清除，不加Map/队列缓存/影子执行状态。SideMessage和成员transcript卡从同一helper计算，不能用Session/Task状态或标题猜。

共享ChatBubbleIdentity用现有小号中性Badge显示本地化“{{count}} queued”/“{{count}} 条待处理”，数量按当前localeTag格式化；title和无障碍说明均为“已接收，等待处理”的当前语言正文，不泄漏内部ID。只有count>0显示，正常接纳的原message.updated移除标记后自然消退；不更改user.completed/agent status、原消息、工具、模型调用或host路由。现有布局primitive先用真实桌面和侧栏观察，只有视觉证据表明溢出才调整必要布局。rg证明identity中status/hasErrorReason两局部纯函数只有定义没有任何调用；在本次直接改动的header中删除这两行，影响为零执行/错误合同，不扩展其它清理。

公共wire、API、数据库schema和持久数据不改，故无需迁移。新helper/字段只服务UI（User Interface，用户界面）读取，不添加或运行任何UI测试；类型/i18n/renderer/docs只能作辅助，最终以真实native页面、截图本人复核及canonical真实pending→accepted ID事实判定。风险是多消息共享card计数、无可见内容metadata、part-first/full-response/history路径、快速两次追加的批次接纳、语言切换与窄侧栏，均纳入读代码/实际验证；没有新宿主配置或LLM工作流gate。若真实队列/唤醒/恢复异常出现，立即按Recall的全部共享机制审计，不凭一例UI通过缩小影响面。

## 当前实施进展

0285cc/0保存原状态与全部保护基线。八个overlay源文件及07架构按方案实施；类型72419→d9bca2/0、i18n 2cdf7f/0、正式Node31043→55d507/0、全部446实际HTTP资源全bytes校验0072ed/0。source原36045/P1420/62788仍正常在线，observer原72099；usable/projected/actual准确Sol均验证。本人173原生发送三条输入，同一User卡真实显示1 queued→2 queued，04原图已本人查看。另开174历史页AX也显示2 queued，但05截图视口未覆盖徽标，不作为视觉徽标证明。切中文返回时06原图显示追加已接纳并实际写筛选报告，不能算中文待处理徽标验收。accepted-current已自然Idle，三user、19assistant，共22消息/25物理请求；两追加在同一acceptedInputMessageIDs批次接纳。首次Read README发生明确FileNotFoundError并自然按建议读取README.md，保留原失败与成功，不伪称所有工具成功。

## 真实任务与最终验收

四份声明合成资料，原id前导零、仓库空格/大小写、引号/逗号/真实换行、Unicode与quantity字符串全部保留。原输入、两独立追加请求与独立原期望先落盘；原四记录精确数量总30，按“北仓 01”筛选一记录总3，source_record_count仍4，不把这些期望合计喂给模型。本人先发原请求，真实stream/tool进行时快速追加两真实需求，验证后台pending IDs及如实的每卡待处理数量；若未形成重叠或共卡则按真实事实记录，不伪造状态或时间。新输出均由真实Sol自己读/写/完整读回并发布附件，不host代做业务。全量与筛选JSON数据/原字符串/中文报告、真实全部附件和原输入/README/policy/Git由独立checker核对。

本人验证英语与简体中文、live接收、另一专用页面同一真实Session的历史hydration、接纳后自然消退及完成状态，保留与区域绑定的原图逐张看。不会操作用户窗口或使用UI自动化。候选正式Node build原join、全部正式HTTP资源完整bytes、必要typecheck/i18n/docs/架构检查；非UI合同若确有变化才新增聚焦正向测试。真实checker/API事实不能代替视觉。任何共享队列/调度/恢复/并发/终态异常立即横审所有Session/Task/Mission生产入口、occurrence、正常终态、重试重启、串并行和多项目；不能以偶发或模型自述降级。

自然结束后本人页关闭、observer原join0、source health200/全Provider排空/正常原exec实际0、配对副本退役/源authority保持；一次完整MessageStore/全表/原文件目录/Git/trace冻结并加入1833旧链只读保护。白名单公开、内存秘密值扫描/ZIP全成员bytes回读，范围清晰commit、正常上游同步与push/实际remote独立核对后再进入下一批。


## 补充中文实时复核（执行前）

中文切换发生在原两追加已接纳以后，现有06原图不支持中文排队徽标结论。因此继续在同一真实Work做只读交付复核：原生发送逐一完整读取四资料与四报告的核对请求，随后立即追加“用中文确认当前两组报告已交付”的真实请求。自然工具/模型执行期间观察中文待处理徽标，截图本人查看；另一专用同源页回读历史后复核，再等自然接纳/Idle。不给模型等待指令，不写假状态、不新增参与者、不改文件/队列；保留先前三条输入、全部已完成消息和四报告原bytes。此复核只增加真实用户请求，现有25物理请求与原消息不覆写；后续总数以最终事实计。四报告数据核对按原请求明确的record_count及quantity_total精确整数字符串；原oracle的record_count数值只代表数学期望，checker按实际原请求约束类型，source_record_count原请求未规定类型，接受等值整数或整数字符串。不因独立checker增加未约定的程序或CLI要求。


## 最终实施与真实验收

本批八个overlay源文件50增7删、07当前架构13行；没有后端调度、输入、API、SQL、持久格式或模型工具声明变化。canonical pendingDelivery仅在私有消息投影保留，一份helper统计实际user inputs；卡片所有权、三种消息装配、regroup/增量相等性、Side及member卡共用这一派生。共享identity用现有Badge和当前语言/数字格式呈现数量与可访问提示。两局部未使用纯函数按实施前影响说明删除，未扩展清理。类型72419→d9bca2/0、两语言i18n 2cdf7f/0，正式Windows Node31043→55d507/0，446正式资源真实HTTP全bytes 0072ed/0；交付前再次以全部八个源码完整bytes核对候选archive工作副本与当前产品一致，不用可变摘要替代行为。renderer af0698/0；docs与architecture在最终记录/索引后执行，原日志与result纳入白名单。

真实业务在标准recovered dev /ui，由本人173原生先发原请求，实际Read/tool期间快速追加两请求；同一User卡先1后2 queued，04原PNG本人查看。第二专用174页history AX也显示2 queued，但05原图没有覆盖标题，不宣称其徽标视觉通过。真实user原ID依次msg_f19d66ea-09b0-44a2-8fdc-d7aab413f3d7、msg_4a3a5f5d-356d-4c42-ae81-4b58229d539c、msg_ac37b539-0cb1-4999-acf8-f29bb4cb3256；两追加创建1796678691671/1796678692355，最终assistant msg_g0Vd9dKyB00Fgej4gMgy明确acceptedInputMessageIDs为后两ID同一批，首轮final msg_g0Vd9cwC100aDJbSMDcG单独属于首ID。原SSE完整记录两user各自pending true→false，完整实际Provider context与canonical助手归属相同，未注入业务Message/Part/模型输出/队列标志。

语言切换时06已真实开始筛选报告，不能充当中文pending截图。为补齐缺口，本人174再原生提交只读完整八文件复核及其补充，user msg_07d8f105-8d70-4d65-adad-c52fb1c252fe / msg_bfec1a18-ccd4-4bcd-a071-c460930412c4。07实际中文live“1 条待处理”、09实际重新加载历史“1 条待处理”原图全部本人查看；08仅加载骨架。接纳后16同一原user正文和“用户”标题、header空闲、可编辑Composer本人看过，标记自然消退；13也确认完整交付与空闲。14/15原图实际是报告区域，不凭文件名宣称覆盖用户标题。没有给模型等待指令、增加参与者或从host改执行流程。Side/member卡工厂已横审共用源与类型，但本批没有另建成员或窄侧栏运行，不宣称这些区域另获真实端到端覆盖。

真实checker ec2b05/0进入完整export、34条业务消息/全部Parts、真实工具input/output、原SSE和实际HTTP附件。五user、29assistant，accepted批次大小1/2/1/1，每个成功main物理请求都对应canonical parent及同一accepted数组；先前完成22消息完整保留。全量四原对象顺序/前导零/仓库空格与大小写/引号逗号换行/Unicode/quantity字符串保持，record_count为精确整数字符串“4”，quantity_total“30”；精确仓库北仓 01仅原0001，record_count“1”、total“3”、source_record_count“4”。两中文报告内完整JSON原对象与JSON报告相同。真实两次ApplyPatch只生成四报告，17次实际完整文本Read含README/四资料/四报告、只读复核再次八文件全部至末尾。四canonical附件分别587/1595/244/1539B，实际HTTP响应全bytes与原报告相等，完成后的只读复核保持全部报告原bytes。输入、README、三policy和Git head/index全保持；模型未代替host准备业务，未要求无关CLI或程序测试。

保留两类真实失败。第一Read README得到typed FileNotFoundError，工具建议README.md，模型随后成功完整读取真实文件并完成任务。初次checker 3118b0/1错误假定每个物理请求都有HTTP status；实际请求index3在fetch发生TypeError/ECONNRESET，没有HTTP响应，不能当HTTP200。检查工具修正为保留明确失败并分别计数：共37次准确Sol流式物理尝试，36 HTTP200 EOF、1 fetch_failed ECONNRESET；持久logical30全部done，其中一次attempt_count2重试完成，failed/aborted为0。来源和结果不能证明外部连接为何被reset，保持该上游传输根因未知；没有由此虚构队列丢失、调度异常或修改重试机制。

原生文件查看11/12本人看过实际全量JSON/中文筛选Markdown；最初直接点击未捕获可核对OS文件，因此不算完成下载。再次原生点击并被动等待真实download事件，实际C:\Users\hengu\Downloads\summary (15).json与summary (2).md，完整587/1539B对原报告相等，3ae49e/0；没有用API下载冒充原生下载。全部16张原PNG本人实际查看，manual-ui-review逐项区分loading/未覆盖目标和有效证据。没有新增、修改或运行任何UI自动化。

本人173/174已关闭，用户138与其余用户进程未动。observer原72099→cb8814/0，health200后source原36045→0ae7fb/0，全部Provider reader排空且logical终态完整，成对副本退役、原auth/catalog全bytes保持。一次MessageStore冻结8634cc/0覆盖两个实际Session的全部36消息（业务34+预检2），随后原件冻结401e8b/0：92表、152文件338191B、全部目录、两个Git和四trace；此后该源永久只读、不生产重开或重冻。0e58e0/0核对新源全SQL cells/原文件bytes/目录/Git/trace及消息对完整export，并接入已有actual0的1833历史保护，共1869完整消息。正常push后再执行完整递归只读保护，精确回执保存私有delivery-joins。

执行中其它用户授权发布任务独立提交3bed2d610e2215456fcd8ec807cc9edcf142b391（31个发布记录/证据文件），本批只读审查其范围，未修改或混入本批；原发布记录此时已与HEAD一致，保存当前bytes作为交付保护。五个共享索引始终保留用户原工作bytes，仅把本批三个新增索引行写入index；171原用户删除不动。范围15文件commit，fresh fetch/普通upstream merge/完整待推送归属复核、正常hook push原实际join、独立HEAD/upstream/实际ls-remote/status核对；不创建tag/Release/PR、不绕hook。具体完成事实以真实Git和delivery receipts为准，不以归档自引用摘要代替。随后进入下一批。

## 下一批调查线索

13原截图真实“文件修改·12条记录”把四个文件的路径事实、已保存比较与工具编辑分别排成三类行，读者难以直接判断实际改了几个文件。此处仅记录观察，尚未分析聚合合同或改产品；下一批先查定义/调用/权限与实际多源证据，再决定是否按文件合并呈现，不把当前本批范围扩大到文件变更面板。
