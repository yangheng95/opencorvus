# 单个 Task 库存流水真实交付与任务体验

## 续轮结果及第二显示面的实施前分析

最终收敛已有原exec实际join：source65909→55b0ee/0，observer36019→c02085/0，candidate26250→baca0a/0，candidate2原98883→de13c2/0；源在observer退出后真实health200才正常marker停止。146准确Sol物理全streaming HTTP200 EOF，143持久logical全部done、无失败/中止/重试，成对凭据副本退役且源auth/models完整原bytes保持。e2c789/0仅一次MessageStore冻结全部六Session共130完整消息，包含Task root的零消息事实、真实control/developer/tester/parent/preflight，不把123条Task投影当完整数据库消息总数，不生产重开已冻结消息。

204d6b/1源事实冻结工具在任何DB backup/files/facts写入之前被uv cache的普通.git文件阻断，实际ee88ed日志为invalid gitfile format；不是Task程序或调度失败。此前工具将所有名为.git的文件当worktree指针，过于宽泛。现先只读枚举全部.git，Git目录与首部gitdir:正式worktree指针进入git rev-parse/完整HEAD/index/refs事实；其它普通marker保留分类列表并作为普通文件完整bytes冻结，不能把它称Git仓库、忽略文件或重开生产源。正式gitdir必须解析成功且留在已授权隔离根，错误仍直接失败。没有已生成facts/DB/files可覆盖，修正此分类后用新结果名重跑原只读源事实冻结；MessageStore不重跑。当前verifier同步核对marker分类与所有完整bytes，既有旧1608保护脚本不改。

实际公共Task第二轮completed，epoch2 terminal pev_g0Vd8zqNi00DqauFueof/1796669431010，previousTerminal完整保留epoch1。381c74/0实际读回123条Task transcript及146条物理请求，未把消息数等同请求数。c27473/0实际原生续轮唯一用户请求/同Task/新epoch/旧终态协议事实；c3821e/0在程序副本实际运行默认六项、六个原SKU、未知值明确exit2/UNKNOWN_SKU及另一有效CSV逗号/Unicode输入，原报告及输入全bytes保持。本人完整读新增程序diff和报告，筛选在完整验证/去重之后且保持全局12/10/2计数，选项总量正确；原生截图23终态和24实际JSON为BOX #4的100.000/-13.000/87.000。已从原先交付区和最终交付区分别原生下载两个程序版本及两个CSV，待最后全bytes联合核对。

横向显示面调查现已真实到达Mailbox：25为同Task两个真实完成通知，最新“刚刚”、首轮“31分钟前”；26持续打开后仍显示完全相同age，原两条通知正文/顺序/未读数不变。两个观察的实际毫秒时间保存mailbox-before-observation.json与mailbox-held-observation.json，未触发API伪消息/重新发送Task/改时钟。此新证据使Mailbox进入本批修复范围，替代前文“独立显示面尚未验证”的历史边界；其它组合native title调用仍未达到视觉证据，不能称已修复。

全仓定义/调用搜索和Mailbox历史已复读：MailboxPanel唯一可见time正文调用relativeTime(item().createdAt)，未显式订阅now；纯time格式化器默认Date.now不会使Solid重新计算。真实通知已完成且没有后续Mailbox invalidation，旧实现只在消息刷新时偶然重读当前时间，同样没有根治。App.tsx两种左侧活动均保持挂载，仅CSS切换；这保证Mailbox滚动/选项/展开/焦点，不能为时间更新卸载整个面板。现有唯一useNowTick有一Hz共享timer、窗口visibility暂停、引用计数和onCleanup，Mailbox每个已挂载面板使用一个订阅，将now显式传原formatter；不为每条消息启动timer、不增加轮询刷新或消息状态。此订阅随面板生命周期，与现有两种常驻活动合同一致；隐藏活动也保留一项共享订阅是明确代价，窗口隐藏仍按既有primitive暂停，不引入第二可见性源。

唯一改动为MailboxPanel import/hook及原time正文显式now，原createdAt/dateTime/title、本地化、消息身份、backend fact、read acknowledgement、筛选分页/排序/展开/未读数/通知发送不变；无API/SDK/schema/迁移/Provider/prompt/工具/依赖/模型/调度/持久化更改。07架构同步记录活跃相对时间及常驻生命周期。已读相关App挂载/07收件箱合同、Mailbox完整相关调用和request/cleanup控制流，旧ledger方案不改变。当前范围新增第三产品/文档文件，不借机改两个未视觉到达的native title消费者。

不得覆盖已供页面使用的candidate-ui。实施后建立独立candidate2 archive（当前基线只覆盖WorkLedger和MailboxPanel），Node正式构建原exec join及HTTP全资源资格，再开零凭据candidate2 host连接仍live原source。真实进入已有两条通知，保持页面打开跨实际分钟截图复核其age持续变化，关闭重开/展开原消息并核对原Task结果；没有UI自动化/DOM断言。既有纯clock测试验证唯一timer正向合同，产品新变更后重跑类型与正式build；保留两个候选host各自正常stop和原exec join，源不重启，不重开任何旧冻结源。若验证失败继续修根因，不能只更新记录或以build代替视觉验收。

## Recall

缩写：UI（User Interface，用户界面），API（Application Programming Interface，应用程序接口），SSE（Server-Sent Events，服务器推送事件），JSON（JavaScript Object Notation，数据交换格式），CSV（Comma-Separated Values，逗号分隔值），DOM（Document Object Model，文档对象模型），SDK（Software Development Kit，软件开发包），HTTP（Hypertext Transfer Protocol，超文本传输协议），PID（Process Identifier，进程标识），EOF（End of File，流结束）。SKU保留原业务标识。

用户要求持续迭代直到明确停止，不使用子agent/委托/新聊天/额外branch/worktree；准确openai/gpt-6.1-sol、全流式、现有auth.json与完整models.json成对使用且请求不限已授权。本人完成真实任务验收，发现真实问题就先全根因/影响分析落盘再修复、正向验证/截图本人复核/清晰提交/正常fetch merge全pending审查及push；不是只写验收记录。禁止UI自动测试/DOM组件/源码文案/快照像素断言、负向核心测试、可变源码摘要门槛、fallback/双源、假消息/host流程gate/隐藏通用工具，不操作用户窗口/进程，不发布/tag/PR。

上批PDF find修复52da033e7f65f12c1b91d22241e0117103135101已正常推送：原commit644533/0、fresh fetch普通merge及唯一own pending e7ca77/0、normal push原22460→672e4a/0、独立0b1bc3/0 HEAD/upstream/实际GitHub分支一致0/0/index空。十文件150新增21删除，187成员1719670B公开证据/30桌面原PNG+10PDF原页本人全看/四下载全bytes；23纯状态82断言、类型/正式Node和446完整HTTP资源/所有程序与PDF正向checker通过。22物理准确Sol streaming HTTP200 EOF、20持久logical done无失败/中止/重试；source原29849→677fb7/0、observer89277→303059/0、zeroProvider host19547→515739/0、本人163/165页已关。b4574c/0仅一次MessageStore两Session22消息；a67545/0新源92表159文件32700990B/目录/两Git/四trace；3490b3/0空host；f86ba3/0与旧1586合计1608全保护。准确回执在上批scratch/delivery-joins.json和post-push-verification.json，已本人核对。所有旧源永久冻结，只读SQLite/全原字节/Git/trace，不生产重开/恢复/复用/重冻。

当前工作区180行/171用户删除/五共享索引和并发release0.1.63记录修改及三原untracked保留；新批重新保存所有原bytes与HEAD，不采用无关修改。继续已采用benchmark-debug-template/computer-use，当前不生成PDF/电子表格/图像，不额外技能或agent。产品Task内部既有执行/验收参与者是被验收的原生产机制，不是委托Codex子agent；本人不spawn或让其它Codex聊天代做。

## 已读资料与当前调查

已读当前Task control-plane的事实/投影、accepted ingress、独立project owner/事务边界、全局及项目create身份/resolve snapshot/receipt、follow-up request replay等相关段落；task-runtime-directory所有权/路径与Git project识别段，continuous-goal owner/预算/显式意图段（本批不创建Goal）；17 Code/Work平台入口、07真实Task create/result及当前artifact renderer公开契约。源码已读task-api createTask/preflightTaskCreation/selectedTaskProfileID、panel.create_task的真实caller/model/productPillar/原request与自动selectedTask投影、primary-assistant Chat的直接常用panel_create_task声明。没有API替模型创建Task，不通过prompt关键词host路由。

当前Base builtin expert-squad.jsonc/selector已读相关定义：Base支持code/work，一个真实Task owner执行与现有独立验收；不要求动态生成专家、并行研究或子Task。本批原请求明确一个Task/promptProfile base、不转Mission、不建Goal。在最初调查阶段尚未创建Task；本批后续实际事实见下文；标题/最终错误/模型自述不当根因。若发生调度/队列/唤醒/恢复/并发/终态异常，立即横审全部生产入口、Task/Mission/Session执行轮次、正常/终态、重试重启/串并行多项目事实；不能以单例/模型偶发降级。

原生Task进程使用现有native-provider-audit-plugin/installProcessProviderAudit及audit-snapshot append-only publisher；已读其null请求预算/准确model/stream验证、copied OAuth不可刷新和每进程单audit合同。主checker与plugin共用同audit，子原生生产进程经已有plugin记录各实际请求；最新publisher快照用已有latestAuditSnapshotFiles读取，不制造重复请求计数。启动任务前分别验证成对凭据可用、目标catalog投影和preflight实际准确Sol streaming。初始计划须完成runtime接线与全physical聚合/drain checker资格，现均已完成；未经确认不能把父进程preflight计数冒充Task请求。

## 真实任务、输入输出与验收

新项目两个公开JSON原输入。stock-ledger六SKU严格区分SKU-007/SKU-07、件-α、BOX #4、sprocket/Sprocket；12条movement包含两次相同原id重放，实际10唯一、2重放。期末依次11.000/4.000/0.250/87.000/7.000/6.375，所有三位小数与十进制精度来自独立oracle。stock-contract明确现有bundled Python标准库、reconcile_stock.py、reports下JSON/CSV/中文Markdown、原字段/顺序/数量字符串/完整错误对象和路径契约。

本人在正式当前HEAD archive/Node构建/recovered development /ui自有隐藏IAB通过唯一Native Send发完整原请求。API只可建空对话或做预检，不注入业务消息/Parts、不代写程序/结果。真实parent自然panel_create_task、Task生命周期/可见参与者/真实工具/输出/后续消息均留原始事实；本人逐原PNG看Task入口/进行中/终态/结果和链接。只读AX/DOM事实辅助当前原生动作，不写UI断言或组件测试。默认桌面，不扩移动/平板。

独立实际checker核对原输入/README/policy全bytes、实际输出三文件和逐SKU/计数/小数/CSV及真实运行stdout；完整读程序和报告。复制原程序到新副本从第三cwd执行默认输入和另一个有效显式相对输入，实际读回输出；给相同id冲突/未知SKU/非法数量的明确输入，分别验证实际exit2/error.code和message的当前正向错误契约，不以不发生/不调用/不存在为核心。原程序bytes不能被checker修改。自然完成后从UI向同一Task发一次聚焦后续需求（具体追加内容先依据实际结果确定并落盘），验证同一Task真实续轮及新输出，不能API伪造执行或以旧输出冒充新结果。

无活动超时按真实SSE/Provider最后字节/持久活动而不是总运行时间，180秒触发调查而不kill用户/源或凭空标终态；观察器定时读取，不持续日志监听。真实Provider请求不限，但每请求准确Sol/streaming/原EOF或明确保留实际错误；最终正常stop+原exec join、全部logical终态、成对copies退役与源auth/models全bytes、当前源一次MessageStore/全表行/文件目录/全部Git/原trace冻结，旧1608只读保护。若Task managed worktree出现.git文件，同一冻结工具须先横审完整Git事实，不能只数两个初始Git。

## 修复与交付决策边界

## 实施前：实际侧栏相对时间停滞的根因与影响

真实库存任务已自然接受tsk_g00Vd8mwJD00xZwEd7zP，creator为实际prt_g0Vd8mtUa00IRGuhHBm0，原Work ses_hSrByjBSspCVPOu36sfS。本人原生Send仅一次，01/02草稿与真实Running原PNG本人看，03实际Task条目出现，04点击进入真实Task运行页，05实际开发活动，06原生打开完整worker会话可见输入/原工具/输出说明，无注入或Codex委托。07/08同一打开的侧栏提示框实证：07 Task Running11m41s、tooltip12m ago，08 Task Running13m1s，tooltip仍12m ago；04/05更早连续打开时Started30s ago停留到Task6m03s。重新打开07恢复12m，但持续打开又停止，绝对Started01:59不变且真实Task工具持续完成。标题/最后状态未当根因。

直接触发是WorkLedgerRowView的tooltipRelativeTime只调用relativeTime(timestamp)，默认Date.now是普通函数读取，Solid没有可订阅的时间依赖。row/time/locale不变时已经打开的tooltip JSX不会重新计算；重新打开由Kobalte presence重建才读当前时间。Task执行时钟另由真实SSE活动驱动，正常更新；不是Task卡死、调度/唤醒/恢复故障或服务器时间丢失。既有Tooltip只解决延迟/定位/输入优先级/卸载，原相对时间实现没有时钟订阅，不能靠更多业务刷新事件根治。

已全仓搜索relativeTime/fullStampWithRelative/useNowTick定义、调用及历史：唯一time.ts纯格式化器；WorkLedger唯一summary时间调用，Task取started、Chat/Mission取created；MissionBoard已显式传共享now，CardHeaderChrome/ProvidersPanel也已用现clock。Mailbox可见age及ConversationTurnControl/ScreenshotBrowserPanel组合native title另有静态调用，属于独立显示面，本批记录其风险而不称已视觉验证或全部修复，不以批次时间为由改动未到达的面。当前没有date formatter/API默认值变动，不构造第二时钟。已读当前07相关surface/原始事实合同、WorkLedger完整summary/调用/局部控制流、LedgerRowMainButton、shared Tooltip wrapper、services/clock及已安装Kobalte官方TooltipContent/Portal原实现；后者均以同一contentPresent Show挂载卸载真实子内容。历史检索未发现当前sidebar age有其它时钟合同。

影响是同一WorkLedgerRowView复用的项目组/Recents里的Task/Chat/Mission提示摘要，阅读者保持hover或键盘focus时会把旧age误认为当前。唯一实现方案：把现summary headline原markup移入本文件一个局部组件，在真实Tooltip.Content挂载时使用既有useNowTick，把now()显式传同一relativeTime。只在实际打开的tooltip产生共享订阅，关闭后按Kobalte owner卸载自动onCleanup；不为每个隐藏侧栏行启动订阅，不另起timer/轮询网络/持久化/影子时间状态，不改Tooltip触发与绝对Started/Created/ISO、标题/目录/位置/排布。旧relative helper随替换删除，无第二实现。旧1608源仅只读，当前Task运行/业务文件也不因前端修改重启。

只改WorkLedger.tsx与07当前架构，候选archive只覆盖该产品文件；现有services-clock三项是纯timer订阅正向测试，未渲染DOM/组件，不属于UI自动化，保持原测试内容；不新增UI断言或UI fixture。计划聚焦纯clock、类型/正式Node与完整HTTP资格，真实候选连接同一仍live原Task，开同一Task/Chat摘要并保持打开跨分钟，原PNG本人对照当前Started和实际时间；再确认关闭/重新打开、中文和原生键盘入口。控制流最大风险是把hook放到所有隐藏row造成无谓订阅，或在clock更新时重建tooltip/抢焦点；局部headline在原presence下挂载并只更新时间文本，使用唯一共享1Hz/visibility/引用计数primitive规避。没有HTTP/API/SDK/schema/模型prompt/Provider工具、依赖、版本变动，非UI业务/调度未修改。

真实业务产物已独立通过b34873/0：六SKU/所有三位小数/12来源10唯一2重放、JSON与完整CSV LF字节/原两输入README及初始化policy保持，采集四文件当时版本；ec20d6/0原程序副本从第三cwd默认、另一有效相对输入、绝对输入全部actual0，三明确错误输入实际exit2和MOVEMENT_CONFLICT/UNKNOWN_SKU/INVALID_QUANTITY结构/说明正确，原程序全bytes保持。cf1f5f/41646b本人完整读原程序：原SKU身份/原delta类型与原值重放、Decimal解析转整数千分单位精确累加、标准CSV与路径/错误清晰；bf5d87本人完整读报告，六原SKU/原值与总量127.875/-12.250/115.625和真实解释器命令正确。2d3de7/0来自实际Task Tool metadata.exit0与完整JSON stdout等于文件，唯一原用户全文和accepted Task完整原请求、当前四文件全bytes等于已独立检查版本；此检查明确不冒充Task已经终态，当前Base Tester仍自然执行。Task初次完整交付/候选UI/同Task后续需求/终态保护尚待继续。

224148/0新批准备，180原状态与五索引/并发发布spec完整原bytes保存；初始docs:check实际0（initial-docs-result.json）。原archive72484→f24b78/0，正式Node原26184→6e200e/0完成。95fce7/0接现成每进程audit primitive，父checker先installProcessProviderAudit复用同实例，native plugin在子进程原生记录；聚合逐publisher唯一pid/原请求下标，不把父preflight当Task请求。9c6ba6/0在源尚未启动前将请求明确为Work调用者创建独立Task（去掉与caller productPillar相冲突的Code形容），仍使用支持双pillar的base，不改模型或产品路由。此时尚未Task native Send或产品修改。

以下为实施前决策边界（当前已按前述方案修复两处显示）：只有真实症状/触发/数据控制流根因/旧路径未根治原因与定义调用/契约/数据/测试/文档/风险全覆盖后，追加唯一实施方案并执行。非UI改动用聚焦正向测试和真实checker，UI只原生交互截图本人看。无schema/SDK/Provider/prompt/依赖/版本发布变更预设。若当前Task全部真实通过，继续调查有证据的缺口，不凭空造修复或只因有验收记录就称完成迭代。最终公开原输入/实际checker/原PNG/必要事实，私有完整消息/DB/SSE/catalog/auth排除、内存秘密值扫描/ZIP全成员bytes读回；三索引和当前docs:check，清晰commit/fresh上游普通merge/全pending归属和必要验证/正常hooks push实际join与实际remote后自主下一批。

## 首轮真实完成、实施检查与续轮原需求

首轮17be14/0实读公共Task/board/transcript并保存完整私有快照：epoch1确为completed，terminalEvent pev_g0Vd8ryG200v6qf8SMe4/1796667554706；当时75物理准确Sol全streaming HTTP200 settled EOF，完整原用户和accepted Task原请求保持。当前程序/三初次输出全bytes仍等于b34873/ec20d6已独立实测版本；Git HEAD/完整tracked index等于原198aa402，模型没有提交。实际执行是native process mode同一主进程P15496，Task-native binding源码明确native/capsule区别，不把logical developer/tester误报成多个OS进程。Task中正常worker执行/独立Tester/Orchestrator完整引用与终态自然收敛，未出现需共享调度审计的异常。

按实施前方案只改WorkLedger局部headline+07架构，两文件28新增14删除。830d6b/0现有纯timer三项5断言；类型原25814→3aef4f/0；候选source原44742→24a742/0只覆盖WorkLedger；Node原30050→c1addf/0，f7ed4e/0完整HTTP资源全bytes资格。零凭据候选host原26250/P16860/59718接仍live原source56943，未启动新Task或Provider请求。候选后续真实验收已完成，见最终证据。

续轮输入先保存business-followup.md后才实际原生发送：在同一个已完成Task追加可选--sku精确原字符串筛选（大小写/前导零/Unicode/空格/#）。默认仍全量，筛选后JSON/CSV/items一项/报告该项总量，流水12/10/2计数仍全输入；未知筛选值明确exit2/UNKNOWN_SKU。保留初次reports三文件和两输入/README/policy全bytes，只改程序/新增filtered-reports三结果，实际用BOX #4生成示例，不创建新Task/Mission/Goal/测试文件/提交。独立checker将复验新程序副本默认/不同exact SKU/未知值/路径与新输出，真实Native Send、同一Task身份/新执行epoch/自然终态/完整消息和原终态事实均须有证据；不能只看新标题或模型自述就说续轮成功。


## 最终检查、证据与交付范围

本批最终只改WorkLedger.tsx、MailboxPanel.tsx与07当前架构；实际公开范围九文件，另含本记录、证据README/ZIP和三索引本批链接。没有新增UI自动测试或改服务端/执行状态机；两个真实Task轮次自然完成，无调度/恢复/终态异常。实际原Task而非Codex子agent完成标准开发/验收，所有完整参与者消息私有保存。

共享时钟830d6b/0现有三项纯timer五断言，最终类型33287→f0e53a/0；候选1 Node30050→c1addf/0、候选2正式Node62728→b4fd4d/0；候选2初次执行错误引用根node_modules/Vite，be0e45/1在构建前MODULE_NOT_FOUND，改回package既有路径完成同一原验收。候选2未覆盖candidate1，ac8351/0逐一HTTP200全bytes核对全部正式资源。两个UI host零模型请求、零凭据，与真实源分离。旧页166/167及候选2页168均本人关闭，用户页138未操作。

三十张1280×720桌面原PNG全部本人查看，具体观察及证据局限在manual-ui-review.json：10原名误写table，已改为original-stdout-partial；完整原生六项表是12。候选1同一tooltip保持打开26m→29m→30m且绝对Started不变，键盘/中文/Chat也实际到达。候选2同一收件箱9m/40m→10m/41m自动推进，键盘展开后2未读→1，中文重开11/42分钟前且1未读。没有DOM断言、截图基线或像素比较；没有把未创建的Mission或未到达的native title称视觉通过。

75679c/0最终Task checker实际读epoch2/previousTerminal/123条完整公开Task投影、唯一原生后续用户消息、成功生产命令stdout等于实际文件、四个最终不可变HTTP资源全bytes、最终程序/三新报告等于独立检查版本、首轮三报告/输入/README/policy及Git HEAD/index保持。原生四次下载分别197/7772/63/8573B，实际OS路径/副本/对应发布版本三者完整bytes一致，不能以同名文件冒充新版本。首轮六资源HTTP全bytes和实际table producer/原payload/六行oracle也已通过。

e2c789/0一次MessageStore六Session共130完整消息；f44889/0修正源冻结工具后一次源事实冻结：92表全部行、266原文件35505765B、所有目录、两Git完整状态、四原trace；uv缓存空.git按普通marker完整保护。ccad6e/0两空host同样冻结。9ae544/0只读保护新130与旧1608累计1738完整消息及全部原事实；所有源永久冻结，只读SQLite/字节/Git/trace，不再生产打开。146次实际准确Sol全streaming HTTP200 EOF与143持久logical done、零失败/中止/重试均从原audit/数据库验证，provider-stream-positive.json只公开逐请求必要事实；完整原消息、DB、SSE、catalog、auth和原audit快照不进公开ZIP。

待交付步骤仍须实际完成：当前docs:check与architecture-index、公开白名单/内存凭据扫描/ZIP全成员bytes回读、精确stage九文件、正常commit hooks、fresh fetch和普通merge及完整upstream..HEAD审查、正常push原exec实际join与独立实际remote/status核对。不得把此段计划当已成功推送；最终事实保留在本批scratch的delivery-joins.json/post-push-verification.json。完成后自主下一批，不创建Release/tag/PR。
