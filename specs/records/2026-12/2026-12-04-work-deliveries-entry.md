# Work交付入口与任务成果面板调查

## Recall

用户要求持续本人按批次体验、调查和改进OpenCorvus，直到明确停止；不用子agent（独立代理）。现有凭据和完整模型目录配对使用、精确 `openai/gpt-6.1-sol` 流式请求不限量；真实任务由本人发起、消费、核对。不把模型自述/静态源码/纯数据检查当桌面或端到端通过。非简单改动必须先完成根因/影响分析并写入spec（规格），随后实施、聚焦正向非UI（User Interface，用户界面）检查、真实桌面交互/截图本人复核、范围提交、最新upstream（上游分支）普通merge（合并）和正常push（推送），再进入下一批。不得创建额外branch（分支）/worktree（工作树）、发布、跳过hook（钩子）或操作用户现用窗口/进程；凭据不得进入记录。

上一批91b78360209c32cfb4b99a13f1ff868cd01cd666完成13范围文件、28成员最终归档，共享缓存10路径统一remember，9条错误淘汰已根治。32项/82断言分别在默认和真实Solid 1.9.14客户端store（状态存储）通过；真实卡片/原文/全文/主阅读位置/演示长备注跨对话本人截图。原件保护88627→ce439e、修正wrapper（封装检查器）6608→57385d均actual0，原92表/479文件9019385B/18完整消息/18精确流及全旧链保持。首次公开目录检查器4aab6b/1保留，真实ModelsDev资格5fee7a证明运行时正常生成的88提供方公开目录与生产bootstrap（初始目录）完全一致，0凭据/0模型请求；不复制目录与不生成公开目录是不同事实。

Git提交原3037→8ed60b actual0。首正常推送93760→e30925 actual1为并发远端更新，目标91b已由另一交付推入；重新fetch（拉取远端引用）/普通merge并完整复核后，正常重试7362→2cb122 actual0、全部对应钩子通过。802372独立确认当前HEAD（当前提交）/upstream/实际远端同a79884269eb5d3f552967349524764b411cca8ca、0/0、暂存空、91b可达、13文件/28成员、171用户删除/5索引保持。83dcf87f4de9075d55798b7d622dd44698678e6f是既有用户发布资格工作中的7文件DOMPurify 3.5.0更新，已核对完整差异/真实安装审计类型构建回执，a0b298独立解析3.5.0并审计1767包0漏洞；GitHub官方公告/Release确认版本。a798只更新两份发布日志6行，已审。完整发布CI（持续集成）及最终下载包Mermaid视觉仍属于发布任务，不能冒称已发布。

新批实际开始181状态项，除171删除/5索引、旧临时目录，还存在另一路用户发布资格记录/产物改动，全部保留。已保存原status（工作区状态）与五索引完整字节，输入仍是上批已真实交付并独立核对的8242B工作簿。所有旧原服务已退出/单次冻结，不得重启、追加或重新冻结。后续保护使用最新cache-update-retention安全wrapper传全新绝对输出目录；不覆盖旧保护或旧归档。

## 初步事实与调查边界

上批真实Work本人点击右侧“交付成果”后显示“未选择任务”；对话中已有真实原生交付。该现象是新调查线索，当时未单独保存该空态截图，本批必须重新实际呈现并截图，不能直接以命名断言产物丢失。main.tsx的goals页挂GoalsBoardPanel；Board.tsx中TaskScopePanelShell明确要求activeTaskID且匹配已接受TaskBoard。当前07-panel约4597行明确Requirements/Goals为Task独立面板，Session关联Task也不能把Session board当TaskBoard。因此旧壳是在执行现合同，不能把Task空态本身误报为执行/数据缺陷。

另有唯一createProjectDeliveries实现，TaskDirBar“环境信息”浮层当前挂其Inventory/Preview。该清单从同一cardTreeStore的正式Task资源及真实interactive-artifact（交互式产物）消息部分派生，使用当前Project/Session/Artifact规范读取，复用ConversationArtifactInspector与InteractiveArtifactPart；没有第二份注册表。RightDock catalog（右侧工具目录）却把Task Goals统一标为“交付成果”，是否造成当前Work产物入口难以发现，以及“环境信息”清单的实际可用性/完整性，须用本批真实业务及桌面观察判定。Task的Delivery Slice（交付分片）与验收事实、Work的出版产物是不同公共合同，不能因名称相似混成一份TaskBoard或用host（宿主）路由教模型建立Task。

当前尚未产品修改。已读Board/RightDock/main当前挂载、ProjectDeliveries唯一全实现与TaskDirBar调用/挂载、07-panel明确Task合同和出版阅读身份、既有真实业务运行器。实施前仍须补完全部相关调用/面板身份/本地化/布局/持久标签/Task-Mission-Session来源影响、旧路径未覆盖原因、数据/检查/文档/交付风险，选定一份当前实现后才修改。发现队列/唤醒/恢复/并发/终态异常立即共享机制横审，不能以单场景或模型行为归因；目前没有这类异常证据。

## 本批真实业务与验收方案

启动独立开发服务 `/ui/`，先真实配对复制授权auth（凭据）及models（模型目录），分别验证凭据可用、目标模型完整投影和实际请求模型精确一致且streaming（流式）开启，不限请求次数。使用既有短runtimeRoot/h与实际活动180秒无进展诊断，不用总时长冒充挂起。本人原生页面上传真实工作簿，单个独立Work自然要求可筛选/排序的完整六记录交接表，以及可下载的简短待确认资料/明日三步清单；保留编号、公历日期、负数/零/真正空白，单位分开、不推断缺失/换算币种，不给正确汇总答案或工具参数，不创建Task/Mission/专家团/子代理。

本人实际查看发布结果、筛选排序和下载，独立从规范输入/真实producer（生产工具）/完整消息与已注册出版记录核对，不凭模型最后总结判通过。再真实查看Right Dock（右侧工具栏）入口及“环境信息”产物清单，明确可观察现象与真实数据来源关系，截图本人复核。若有有证据的入口或功能改进，先补全上述根因/影响方案并更新这里再实施；候选沿同一真实任务的已完成副本，0凭据/0新模型请求，公开默认目录生成按既有生产资格核对，不改旧源事实。界面只用手工式真实CUA（Computer Use，桌面交互）和截图，不新增/运行DOM（文档对象模型）、组件、源码文案、浏览器或截图基线测试。

原观察器正常退出、健康200、真实Provider物理读取器排空与持久逻辑终态各自结算、原服务加入actual退出、成对副本退役/授权原字节保持后，完整生产消息/92表/文件目录/Git/运行记录仅冻结一次。新增规格/产物与三个索引同步、当前文档检查；精确提交与最新上游合并/完整待推集合复核、正常推送及独立真实远端/原件核对后继续。尚未知本次模型输出/入口体验是否有可确认缺陷，不能预先宣称功能或视觉验收已达成。

## 新真实业务已发起

基线Node构建60155→6b7792 actual0（1m19s），初始docs检查83eb57 actual0；最新完整旧链保护74680→405d81 actual0，0请求历史候选/88公开提供方原字节与10条探针及全部原件保持。原服务54432、pid35596、port62167、root=`opencorvus-test-run-85vCry/runner-35596-YXWvFg`，runtimeRoot=`root/h`；只读SSE（Server-Sent Events，服务端事件流）观察器80045。成对复制授权原源后，预检会话ses_hmxJANlfUXxvohK1E1OW真实确认credential usable（凭据可用）、catalog projected（目录已投影）、实际gpt-6.1-sol及streaming true，初始2流，不设请求数上限。

本人IAB（应用内浏览器）专用tab7上传8242B真实来源并仅点击一次Send。初次手工拼的仅directory/experience而没有Session身份的工作区链接被界面正确提示无法打开；通过真实New chat入口清除，再上传/发送，不尝试地址变体或把不完整链接算产品缺陷。实际Work为ses_hlE827EDckmY3hq7LQ3X，真实工作目录`root/h/data/projects/2026/12/04/2eb3e794-5c98-4ecf-aa1e-71d11c63b5fc`，原生地址保存native-work-url.txt。business-submitted.jpg本人亲见完整原始用户消息、附件、真实work回复、Inspect操作在运行、Stop可用及openai/gpt-6.1-sol模型；没有伪消息、接口代发或后台纠正。

db4ae6只读实际消息API取得7条消息：4个skill（技能）和1个work_artifact_inspect完成、work_artifact_author运行；当前9实际物理请求。模型指出原文编号/零金额/空白和来源未声明数量单位，并区分当前工作簿1900、公历文本和原1904追溯字段，未擅自改值。输出尚未完成，不能预先断定会使用table renderer（表格呈现器）或把原生Excel筛选与当前页面筛选混为通过。需要等真实交付后消费、核对并体验全部入口，再补完整方案；当前仍没有产品修改，也没有已确认的调度异常。

## 实施前根因、影响与当前决定

实际来源14条消息，两个规范interactive-artifact：表格art_g0VcnTVmF00kINFda0QO、清单art_g0VcnTcIr00zd7KBfGbc。5个skill、2次inspect、author/validate/read/publish/deliver各1均completed；原生清单DOCX 7227B、PDF 99687B；本人已下载完整1453B及筛选857B CSV。baseline-task-deliveries-empty.jpg和baseline-environment-deliveries.jpg本人亲见同一Work已交付两项、右侧Task空态、环境信息真实两项清单。baseline-table-reviewed.jpg、baseline-table-filter-sorted.jpg、baseline-checklist-fullpage-ready.jpg本人查看6/6行、北仓3/6行和完整一页清单。页内编号/日期/负数/零/空白/未知单位明确，下载CSV独立读取保留真实原序和公式文本安全前缀。

直接触发是用户在Work打开通用工具目录中名为交付成果/Deliverables的goals页。控制流固定goals→GoalsBoardPanel→activeTaskID；普通Session/Mission没有Task身份，所以正确进入Task专属空态。真实出版由现有ProjectDeliveries从cardTreeStore读到，但唯一入口在名为环境信息的运行状态浮层中，顶端视觉标签空闲不能表达产物目录。旧设计只新增浮层清单，未在共享工具目录表达它，同时把Task验收和可消费文件命名为同一Deliverables，故数据存在仍难以发现。分类为信息架构/入口缺口，非丢数据、执行失败或调度异常。

全仓相关定义/调用搜索覆盖RightDock目录及元数据、main的CenterWorkbenchPanel/顺序/element映射/TabPanel、App类型透传、TaskDirBar唯一createProjectDeliveries调用及Inventory/Preview挂载、共享conversation.css全部delivery选择器、两份语言catalog、BoardSource三类身份及Task切换resetConversationProjection、activeProjectDirectory，以及07-panel约4351/4589/5479/6538的现约束。标签为内存信号，未发现需迁移的持久工具标签协议；服务API/数据库/模型tool输入输出/消息出版身份不变，版本/发布不涉及。

选定方案：在唯一RightDock工具目录增加交付物/Deliverables固定页，现goals明确命名任务验收/Task acceptance。把已有ProjectDeliveries Inventory/Preview整体移动为唯一ProjectDeliveriesPanel，继续从同一cardTreeStore的正式Task文件与规范interactive-artifact派生；环境信息保留数据驱动的交付物计数快捷入口，直接打开该同一页，删除旧浮层Inventory/Preview及factory调用，不保留第二份目录/状态。行打开原Inspector/InteractiveArtifactPart，Dialog关闭回到真实连接的点击行；切换选择epoch清理选中预览。清单为空按当前身份显示选择会话或等待真实交付，Task加载/失败沿用实际board状态并提供现有重试；未把TaskBoard伪投影为Session/Mission。既有Task验收组件/正常loading/error/验收事实和连续目标保持各自公共合同。

影响：普通Work/Chat、Mission、Task共用已接受的当前消息投影；跨项目切换由既有选择epoch及投影清理隔离，产物/附件仍使用真实sessionID/artifactID/Task资源locator和activeProjectDirectory。目录元数据读取复用现有服务，没有新注册、镜像数据、消息合成或模型流程gate。原来的浮层专属bounded-list祖先样式不适用于新页面，因此仅移动本清单样式为独立可滚动面板；共享其他运行信息布局不变。需人工验证中文/英文、实际两产物打开下载、空会话/切回、任务验收专属空态、关闭焦点、长标题及面板溢出。没有新的非UI公共契约；现有纯状态/CSV正向测试与类型/Node构建/renderer检查只证明局部，不替代桌面验收。已检索纯数据test文件，不运行或新增UI自动化。

另发现表格点击金额排序后页面行序/箭头未变化，而实际当前结果CSV已按129.5/0/-9.5排列；baseline-table-inline-sort-clicked.jpg本人确认。真实出版数据及导出排序与可见呈现不一致，不能把排序判为通过。该新缺陷须单独追查TanStack Solid响应依赖与双阅读器状态，尚未知根因；本批先完成已明确分析的交付入口改进，后续紧接处理排序，不用新入口遮掩该问题。官方TanStack Solid适配器文档及本地8.21.3实现已读：https://tanstack.com/table/v8/docs/framework/solid/solid-table 。

## 原业务结算、候选复核与可核对边界

观察器80045→27140f actual0，健康200；初次执行范围检查7e62a7误把持久Session.kind期望为conversation，实际schema为assistant（conversation是UI/BoardSource术语），d6c638实际读取两独立assistant Session/parent_id NULL、engine_task=0；0136fb按真实schema核对后请求正常停止，54432→3b6acd actual0。16物理流均gpt-6.1-sol、streaming=true、HTTP200/reader EOF；14逻辑done，0失败/中止/重试。成对副本已退役，授权原auth/models完整字节保持。dc8548生产MessageStore单次冻结两Session/16完整消息；0b7925单次冻结92表、472文件8622773B、3个Git项目及4条运行记录，不再启动/追加/重冻。

0请求候选77683、pid32080、port64887，仅克隆已完成源DB/runtime与project；只投影clone内project.worktree/session.directory/附件数据库命名空间。原生Chrome 241808118真实操作：新7工具目录中交付物与任务验收分开；两真实条目打开、完整CSV/DOCX/PDF原生下载；关闭表格焦点回541行、关闭清单回544行；环境信息交付物2点击回同一页。切换真实预检Reply with OK对话后清单准确空态，切回真实Work恢复两项。设置页面仅修改候选隔离语言，英文标题/空态/说明/任务验收真实呈现，用户/模型原文不翻译。对应candidate-*.jpg均本人查看；首empty截图抓到操作前chooser，补拍candidate-empty-conversation-zh-ready.jpg才确认稳定空态，不能用第一张算通过。

候选原生下载：完整CSV1453B与(1)逐字节一致，DOCX7227B/PDF99687B与(1)均和AttachmentStore.readVerifiedReference真实返回一致；当前结果CSV857B实际北仓3条按129.5/0/-9.5导出。53e2c3原工作簿→已注册表格→下载CSV逐字段核对6条、216.00、未知单位/原始编号/日期/追溯字段；真实DOCX OpenXML（Office Open XML，办公文档结构）包含6编号/明日2026-12-05/三步/待确认及分仓120.00/96.00。排序页面可见行序与该下载仍不一致，visibleSortAcceptance明确false。

候选页面关闭后健康200，77683→6d3c8a actual0，模型请求精确0。无授权凭据副本；ModelsDev真实生产bootstrap资格d75c80 actual0：正常公开目录88提供方2004073B，与bundled bootstrap深相等，保存私有实际目录原字节用于保护而不归档。53526→c32c1c完整原件保护actual0：本批92表/472文件/16完整消息/16流/原生下载/全部旧链保持。新独立文件与当前spec归档不含auth/models、整库、完整私有消息、请求或事件流。

局部正向检查fe9b1c actual0：4个纯状态/比较/CSV/导出服务文件79项121断言、browser条件，不含DOM/组件渲染/文案或截图断言，不称为网页验收。24918→27a888类型检查、78754→7df1b1 Node构建actual0；初28924→f84638缺localeTag导入失败已保留并修正。df4992 docs354ops/26groups及renderer检查actual0。随后只整理新增emptyMessage和JSX排版，4541→89c9a1类型actual0，另建final-ui复核最终源；不覆盖候选构建/截图。Task/Mission真实运行未在本批创建，既有Task资源/Task验收加载与失败逻辑依据代码合同复用，本批真实端到端范围是普通Work及另一项目Chat，不能宣称Task/Mission运行或完整应用全量验收。

## 最终交付前核对

最终Node构建67102→c183f7 actual0，最终视图46368/pid37904/59991/Chrome241808122使用final-ui。本人再从真实工具目录打开双产物页，切到实际另一项目预检对话重开准确空态；final-deliveries-panel.jpg与final-empty-conversation.jpg本人复核（实际桌面1707×835，不主动改用户窗口尺寸），自建tab已关闭。健康200后46368→240f21 actual0、0模型请求；f69b8c再次核对最终公开目录88提供方与真实bootstrap一致。1289→90f5ba最新完整保护actual0，当前/候选/最终读者与全部旧链原件保持。

最终归档53成员2652983B未压缩/1919165B ZIP；be55f6读取每个成员与实际源逐字节比较、真实ZIP完整性检查及授权原auth/models内实际凭据值逐项扫描，0凭据匹配；不使用可变源码摘要代替验收。42d635新增规格/产物三索引后docs354ops/26groups通过。全部7产品文件与07-panel实施前无其他改动，已保存原字节和空差异；五份共享用户索引精确保持其初始字节加本批各自追加链接，171用户删除与发布记录/产物WIP（Work in Progress，在进行的改动）不纳入本批提交。下面记录最终Git提交/同步回执；排序缺陷按上一节明确留待下一批，不包装为全功能通过。
