# 排队正文多行编辑的原文保留

## Recall

用户要求持续本人分批调查UI（User Interface，用户界面）、功能与缺陷；先分析落盘，再实际修复、可见GUI（Graphical User Interface，图形用户界面）内Browser Use原生交互及原始截图人工复核、聚焦正向合同、准确openai/gpt-6.1-sol流式验收、清晰提交、upstream普通合并和正常push后继续。禁止子agent、桌面操作、额外branch/worktree、UI自动化测试、改动他人文件或退役源。现有Provider凭据和完整模型目录已授权，不限请求。当前inbox-runner.ts为另一修改者所有，始终保留，不修改、暂存或回退。

上一批979dd93d319b0d3f8e2e088e0edbb61176820d52已正常push、远端祖先核对；四个真实队列顺序/停止驻留/独立项目/显式恢复场景通过。42个数据库源、1份文件档案、3029条规范消息已原句柄join并永久只读，不重开生产API、迁移、克隆或重冻结。只复用helper代码、公开输入及保护清单。起点HEAD/status/index及涉及文件原件/差异在本批私有目录保存；保留原171项用户删除和全部其它工作区改动。

已读当前AGENTS、benchmark-debug-template、03-control Inbox公开契约、上批Recall与交付证明、原SessionInbox完整方案Recall、QueueDock全文、队列CSS（Cascading Style Sheets，层叠样式表）、Overlay store/service及后端SessionInbox.edit。已全仓搜索编辑控件、编辑定义/调用、HTTP（Hypertext Transfer Protocol，超文本传输协议）PATCH准入、text parts和现有键盘语义。当前检索产品路径未发现UI自动化测试；不扩扫、不运行旧UI测试。已读HTML（HyperText Markup Language，超文本标记语言）权威标准，Text input明确是单行并剥离换行，textarea才是多行原文控件：[input](https://html.spec.whatwg.org/multipage/input.html#text-(type=text)-state-and-search-state-(type=search))、[textarea](https://html.spec.whatwg.org/multipage/form-elements.html#the-textarea-element)。

## 产品修改前根因与影响分析

观察线索：QueueDock.entryEditableText从原text parts取全文并以空行连接，保存以当前editing.text.trim发送；编辑控件却是input type=text。浏览器给该控件设置多行value时会去掉换行，后续任何input事件把已经折叠的控件value写回editing；下一次保存可能将代码块、CSV（Comma-Separated Values，逗号分隔数据）、段落和逐行约束永久改成一行。仅打开并直接点击Save尚可能提交未被input覆盖的旧signal，不能用该路径排除破坏；真实基线必须至少编辑一个字符并核对原edited事件的完整正文。

直接触发是对含换行的待处理纯文本排队项点击Edit、原生输入任意字符并保存。数据流为规范Inbox parts→entryEditableText→单行DOM（Document Object Model，文档对象模型）value→onInput signal→service PATCH→SessionInbox.edit追加edited事件→后续claim/admit规范用户和真实Provider输入；存储和传输当前均支持完整字符串，去换行发生于界面控件。旧路径只按短单行编辑验收，未覆盖带行结构的真实正文；预览本来就可以压缩空白，不能把preview处理套到编辑原文。

影响共用QueueDock的普通Session/Work/开放Mission、两车道纯文本编辑；Task等没有Inbox编辑入口不受本控件影响。附件队列按现有editable=false明确禁止inline edit，不能为测试扩大为删除附件或重建parts。后端编辑本来保持字符串，不需改协议、错误、schema、迁移、调度/唤醒、权限、模型、DeepSeek历史上下文剪枝或配置。只读审查共享队列是为了界定边界，本例尚无新调度异常；若运行发现唤醒/终态异常立即按共享机制横向审计，不能归因模型。本批不触及受保护Runner及原loop差异。

目前代码与标准支持上述根因，但尚无真实基线保存事实，标记待证实；在失败基线和完整影响核对完成前不修改产品。风险包括textarea仍被旧固定chip高度裁切、默认Enter误提交以及IME（Input Method Editor，输入法编辑器）合成中的Enter；需要保留已有Enter保存及合成事件保护，新增Shift+Enter原生换行，Cancel保留先前已保存正文。保留单条/多条队列信息架构、紧凑行布局及已有Save/Cancel可达按钮，编辑区可以有界显示多行，不引入第二编辑器或新状态来源。

## 实施与真实验收方案

先用当前源码Node官方Vite构建静态assets，再由项目开发/ui服务启动新空隔离源、可见IAB。只复制完整授权auth/models到新源，页面本人看过后放行准确Sol预检，分别确认credential usable、catalog projected、actual model完全一致且全部请求stream=true。不单独启动Vite服务器、不无头、不操作用户窗口。Provider使用180秒真实物理字节无活动诊断，不以任务总时长作失败标准。

基线通过公开Inbox API（Application Programming Interface，应用程序接口）wakeup=false在本源投递公开多行采购任务，使其按当前合法驻留合同等待编辑；这是明确API准备数据，不能说成原生Queue按钮。随后的Edit、输入后缀、Save全部由真实页面原生操作，原图人工检查单行呈现，原SQLite只读核对edited事件及投影后的实际文本。若原文换行丢失，再补证实结论并按唯一方案替换textarea与对应高度/滚动样式；不改后端也不增加UI自动化测试。

候选使用另一新空源和相同公开多行输入。原生Edit显示保留空行与CSV行，追加字符、Shift+Enter加入一行、Enter保存，重新打开人工查看，再Cancel保留已保存版本。原edited事件、规范准入用户与准确Sol preparedInput均应包含同一完整正文；点击Resume all后真实计算TOTAL=82，核对原parent及真实finish。若需补充多次编辑，用同源新项/新会话原生重复，验证普通单行与多行的明确输出及有界编辑阅读，不以缺失断言或静态UI字符串代替功能。仅当前桌面语言，新增文案必须接现有en/zh语言面。

每阶段正常stop→原exec句柄实际join→授权副本成对退役并确认原来源字节相等→各一次冻结。旧42源及本批新源最终全链只读核对。UI只使用真实交互、原始JPEG（Joint Photographic Experts Group，图像编码）截图人工复核；typecheck/build/CSS token/docs为辅助检查，不宣称视觉或端到端。若没有后端变更，不添加镜像实现的后端测试；复用真实API/原库作为功能checker。所有spec/原图ZIP在根specs树，更新根/月度/artifacts README并执行当前docs:check。只暂存本批精确文件/共享README本批条目，提交后fresh fetch、普通merge、完整待推集合审查及正常push，不发布Release/tag/PR，随后继续下一批。

## 失败基线确认与最终实施方案（产品修改前）

Node构建原96226/8d051d实际0；基线原88192、PID42588、58078/ui、可见IAB页58，原始01启动页本人查看后放行成对准确Sol预检。公开API在ses_hxLu31f0LkTEqXfUhuI2以wakeup=false投递inb_g0VdTosXx00MbNhY5PQh，原始parts有8行，页面正确显示Paused。原生Edit后原02截图实际呈现单行，原生粘贴“ 已核对585”并Save，重新打开的原03截图仍为单行。真实API与原SQLite证明事件准确为enqueued、edited，edited正文等于原8行去掉全部LF（Line Feed，换行字符）后的完整字符串加后缀，原不可变item仍保留原8行。此为已证实的数据破坏，不能用只打开编辑器或短单行案例排除。

私有checker第一次已完成真实数据校验并写出proof，但stdout用Windows cp1252输出中文导致UnicodeEncodeError。修复的是私有输出编码：原proof逐项等值核对后复用，stdout采用ASCII转义JSON（JavaScript Object Notation，结构化数据格式）；重新执行原API/原库checker实际b85a78/0。不是以工具故障代替验收，也没有重写原始基线事实。基线仅执行2次预检流，业务任务保持驻留，没有计算交付通过的声明。原88192/a5e86c实际0，授权副本已成对退役且原来源auth/models字节相等。

进一步根因审查确认saveEdit还把trim后的文本发送到后端，而后端只将trim用于非空验证、实际保存input.text。这会另行剥离正文首尾空白；不应以新增textarea仍保留这个转换。唯一修复为：使用原生textarea与原信号；trim仅用于非空判定，提交当前原字符串；保持Enter保存与IME合成保护，Shift+Enter交由原生控件换行；复用原Save/Cancel及其当前语言的无障碍名称，无新增文案、状态或第二编辑器。CSS删除chip固定单行高度，使用3行原生尺寸、有界纵向调整和滚动，普通未编辑队列行布局保持原设计。

候选除首轮追加后缀、Shift+Enter新行、Enter保存并重开之外，再原生编辑加入首部和尾部换行，验证其确切正文；Cancel保留最近已保存版本，使用该原文的同一item Resume完成TOTAL=82。先确认实际API/原edited事件，再核对规范用户及准确Sol preparedInput完整字符串。只改变QueueDock、queue-dock.css及对应03-control契约，不修改后端、受保护Runner或loop。

## 实施中检查与已知基线问题

本批首个CSS检查原15687/387a92实际1，准确发现本人新增line-height:1.5没有使用既有字号角色；已修复为--ui-line-height-normal，最小高度从实际3lh推导。overlay类型检查原12713/1202a4实际0。首个候选构建原25067/bdac2f实际0，但运行于这次CSS修正期间，不作为最终页面源；当前重新执行独立candidate-node-ui-final构建并要求该原句柄join后才允许候选启动。

修正后全仓CSS检查原16830/b4fdec仍实际1，准确报告messages.css已提交基线的三处间距22px/7px/14px；该文件本批起点与当前均无工作区差异，不是本批QueueDock改动或检查器故障。该完整检查尚未通过，不能写成CSS全通过；先作为独立问题保留事实，本批不夹带无关消息布局修复，后续迭代按独立分析和真实截图再处理。当前原失败日志私有保留并纳入公开交付检查记录。

## 第一候选视觉返工（再次修改CSS前）

最终构建原47273/f9731f实际0，候选原99991、PID41624、49309/ui、IAB页59。准确Sol成对预检2个EOF均通过。原生Edit、追加后缀、Shift+Enter加入版本行、Enter保存以及再次原生插入首尾LF后点击Save，真实API和原edited事件均保留精确字符串，两个checker实际78a7df/0、2f2223/0。原图02/03是初始编辑器底部与Ctrl+Home顶部，04为新增换行，05为首尾LF，06为第一次实际拖动高度。

原07截图进一步拉高后发现底部裁切，故该候选视觉不通过，不继续当作交付源。代码深度核对：原队列list固定最大184px×scale且overflow-y:auto，新增editor独立最大min(240px×scale,30vh)在720px桌面可达216px，超过list可用高度；panel的overflow:hidden及原负边距贴合composer使末尾与resize把手被裁切。这不是模型、源码摘要或偶发绘制问题，是两个布局高度预算不一致。保存按钮当时仍可达，正文两次编辑已实际保存；但可达按钮不能掩盖编辑区裁切。

唯一返工方案是在当前QueueDock局部样式定义原184px队列高度变量，由list继续使用，同一editor最大高度引用该变量减去row上下padding及边框，明确border-box，让整个编辑行落在原list预算内；仍保留30vh桌面可用空间上界、3行最小尺寸及原生滚动。没有第二布局配置或全局策略，不扩大到messages.css。随后新final空源重新构建并原生重复编辑/首尾LF/Cancel/最大拖动/Resume与真实TOTAL=82；第一候选已正常停止99991/17d7a4实际0，成对副本退役与原来源字节相等，唯一冻结101表/255文件/150trace/2规范消息，不再重开。

最终计算验收仍使用同一8行原始采购输入；在关闭代码围栏之后先原生Shift+Enter新起备注行，再追加校对后缀和版本行，以保留合法围栏结构。早期基线/候选只作编辑与视觉定位、没有执行业务，其后缀直接接在围栏行的事实原样保留。最终checker明确按这次实际原生输入的完整字符串核对，不改写任何旧proof或原输入文件。


## 最终真实功能与视觉结果

最终Node构建原77812/2a19f7实际0，原运行37775、PID43108、55079/ui、IAB页60，当前架构的同一开发服务/ui。01原始启动页本人查看后放行完整模型目录与凭据成对预检，准确Sol/stream=true。公开API在会话ses_hF9FIqgDdSAY8GWNfOrY准备原8行采购输入，item为inb_g0VdTubFn009HpO6QICf；所有后续编辑、保存、取消、拖动与Resume都是原生页面动作。

第一轮原生Shift+Enter新起备注行、追加后缀、再次Shift+Enter加入版本行、Enter保存；真实checker 4dda6a/0核对enqueued/edited及完整10行正文。第二轮原生Ctrl+Home/End与Shift+Enter加入首尾LF，实际拖动至高度上界，Save按钮保存；随后原生追加待放弃草稿并Cancel，重新打开恢复最近保存版本，51bbd5/0准确核对同一item的enqueued/edited/edited及精确首尾空白。没有把预览压缩空白当作正文保存。

最终原图02/03展示原生备注换行与首尾LF；04在实际拖到上界后Ctrl+End，末尾版本行、空行、resize把手和Save/Cancel完整可见；05为同一高度Ctrl+Home，首部空行与原段落可见，正文只在textarea内部滚动；06为Cancel后重开最近保存版本。第一候选07的裁切失败仍完整保留，不能冒称最终通过截图。只验收桌面当前en-US，复用当前en/zh现有控件与ARIA（Accessible Rich Internet Applications，无障碍网页应用）名称，没有新增未本地化文案。

点击一次原生Resume all后，原edited正文在同一item准入为规范用户，并完整进入实际gpt-6.1-sol preparedInput。采购清单真实计算3×12+4×7+2×9=82，助手自然完成TOTAL=82，原parent准确对应这一规范用户。基线和首候选的业务均驻留未执行；只有最终源具有真实业务交付证明，不能把它们的预检算作完整任务成功。

实际业务证明：规范用户msg_g0VdTvKJ300Oxqb3wTYS，助手parent=msg_g0VdTvKJ300Oxqb3wTYS，输出TOTAL=82，Provider原请求=[{"pid": 43108, "index": 4}, {"pid": 43108, "index": 5}, {"pid": 43108, "index": 6}]；事件准确为enqueued, edited, edited, claimed, admitted。

## 原源保留与聚焦检查

- baseline：原句柄88192/a5e86c实际0；101表/255文件/71trace/2规范消息，2次准确Sol流，providerDrain={"allReadersSettled": true, "completedStreams": 2, "retainedTransportFailures": [], "logicalActivities": 1, "logicalDone": 1, "logicalFailed": 0, "logicalAborted": 0, "logicalRetries": []}。授权副本成对退役、原来源auth/models字节相等，各唯一冻结。
- candidate：原句柄99991/17d7a4实际0；101表/255文件/150trace/2规范消息，2次准确Sol流，providerDrain={"allReadersSettled": true, "completedStreams": 2, "retainedTransportFailures": [], "logicalActivities": 1, "logicalDone": 1, "logicalFailed": 0, "logicalAborted": 0, "logicalRetries": []}。授权副本成对退役、原来源auth/models字节相等，各唯一冻结。
- final：原句柄37775/adaf73实际0；101表/280文件/196trace/4规范消息，6次准确Sol流，providerDrain={"allReadersSettled": true, "completedStreams": 4, "retainedTransportFailures": [{"index": 3, "state": "fetch_failed", "status": null}, {"index": 4, "state": "fetch_failed", "status": null}], "logicalActivities": 2, "logicalDone": 2, "logicalFailed": 0, "logicalAborted": 0, "logicalRetries": [{"outcome": "done", "attemptCount": 3}]}。授权副本成对退役、原来源auth/models字节相等，各唯一冻结。

原42源及本批3源全链只读核对：45个数据库源、1份文件档案、3037条规范消息，schema、全部行、文件、目录、Git索引/refs与原trace均等于各自唯一冻结事实；没有重开、迁移、克隆或重冻结旧源。

产品改动只有QueueDock与当前queue-dock.css及03-control公开契约。没有后端、schema、调度、权限、模型协议、配置或工具选择门变更，不写镜像实现的后端测试。真实API/原库checker是具体输入→edited事件→准入原文→真实Provider输出的正向功能验证；原图人工复核是唯一UI验收，没有源码文案/DOM/组件/快照/Playwright自动化测试。

overlay类型检查实际0，Node基线、未采用候选和最终构建均按原句柄join；没有并行Vite服务。三个完整CSS检查的真实失败记录保留：第一个本人字面行高已修复，后两个/最终仅报告messages.css三处已提交基线间距；完整CSS检查尚未通过，列为下一批独立问题，不将辅助检查写成全通过。本批既有重点功能、可见GUI交互和实际业务证据如上。文档与正常推送钩子另按当前声明执行，未绕过任何hook。

换行验收使用LF文本，原生HTML textarea遵循标准换行规范化；本批证明行结构、首尾空白与实际编辑后字符串，不承诺原始CRLF（Carriage Return + Line Feed，回车加换行）编码字节一致。附件队列保持原editable契约，未扩大为附件编辑。受保护inbox-runner.ts与原loop差异由其它修改者所有，未修改、暂存或回退；当前服务来自共享工作区，未清空并行改动或创建额外branch/worktree。

最终阶段保留两次真实物理fetch_failed：原请求从0计数3/4，TypeError/ECONNRESET，未收到HTTP响应；准确错误事实由原response_reader.fetchError提取，transport-diagnosis实际0。连接由哪个中间节点重置未知，不猜测为凭据、模型或队列问题。既有SDK对同一逻辑活动执行3个attempt后done，本批没有新增host重试或轮询；两个逻辑模型活动均done、一次Inbox claim/admit、规范parent与最终输出正确。最终4个EOF和2个fetch_failed已结算，不能称作全部物理流成功。

公开证据：[队列多行编辑原图与真实验收](../../artifacts/2026-12-11-queue-multiline-edit-review.zip)，544229字节、39个条目、17张原始JPEG、10次真实准确模型请求（含已保留传输失败）。原图未经编辑、裁剪、拼接或转换，完整Provider wire/原库/trace/授权数据仅私有保留。

## 交付范围

只提交本批两个产品文件、03-control、此spec、单份原图ZIP与三个共享README的本批条目，保留原171项用户删除和全部无关改动。正常commit后fresh fetch、普通upstream merge、完整待推集合审查、必要验证和正常push；不发布Release/tag/PR。全仓CSS基线问题尚未修复，后续单独落盘并真实验收，不将持续迭代目标标为完成。


## 完整待推集合的补充核验方案（执行前）

本人UI提交198e1d459123c01a4bbcd0144723abd6327f8efa已精确8文件落盘。两次fresh fetch与普通merge后，origin/main仍为289032dff，待推还含另一修改者的6729ec393702167a6a435b6df134254c60914ffa。本人不修改该提交或声称由本人实现；按当前持续调查功能缺陷并交付的授权接手审查其现成改动，只有实际验证后才纳入这次完整待推集合。

已读该提交7文件scope、原Step01 Recall/根因/影响及新5项正向合同全文。其问题是通用system.txt混入本仓库未发布/双语/无条件memory假设，以及routine工具schema之外又维护52项并行guidance；当前修改只保留通用项目规则及直接使用已声明工具的两段恢复指引，routineToolRefs原交集逻辑保持，工具注册/权限/schema/HTTP/持久数据不变。新测试验证具体PromptCatalog输出与精确routine输出，属后端提示词合同，不是UI源码文案或组件测试。现有记录只有验证计划，不能把它当实际成功；本轮补跑新合同及相关修改的正向预算合同，正常push钩子再验证完整HEAD。

补充核验使用新pending空源，复用相同的最终静态assets和其原Node构建成功回执，仅复制helper代码和公开README；不重开、绑定、克隆或迁移任何退役runtime/project。完整凭据/模型目录成对投影，可见IAB查看后放行准确Sol预检，提取实际请求中的当前通用prompt和直接工具指引，reply OK只算请求装配冒烟，不冒称新的完整任务或工具选择质量验收。后台正向合同在该可见GUI保持打开时运行。最后原句柄正常join、授权成对退役、唯一冻结，追加保护清单和独立核验证据；已有45源/3037消息的原ZIP及交付事实不改写。


## 完整待推集合的补充实际结果

正式`bun run test ./test/prompt/system-and-routine-prompt-contract.test.ts ./test/capability/structured-output-base-budget.test.ts`原69584/c6d286实际0，7项/25正向断言，分组为5项/11与2项/14。后组通过真实SessionLoop/不可变revision-zero budget的局部模拟LLM流验证当前工具面、结构化输出与首步读取，不能冒称实际Provider工具调用。运行时53506/ui新IAB页61保持可见，01启动页本人查看后放行成对准确Sol预检，02原生点击并打开Reply with OK.对话，实际自然OK与当前模型名清楚可见。

真实wire提取checker 1b71e4/0确认同一个准确gpt-6.1-sol流式主请求包含目标仓库兼容/迁移通用原则以及直接使用已声明工具定义的指引。pending阶段2个物理EOF、1个逻辑done、无重试；只是请求装配冒烟，不新增全业务/工具选择质量声明。原83154/02112a实际0、成对授权副本退役与原来源auth/models字节相等，唯一冻结101表/262文件/62trace/2规范消息。

旧45源和pending全链只读核对实际通过：46个数据库源、1份文件档案、3039条规范消息，schema/行/文件/目录/Git/trace保持原冻结事实；原45源ZIP和历史清单不改写。当前最终保护清单为私有pending-delivery-protected-manifest.json；原delivery-protected-manifest.json仅为已提交UI验收时点的45源历史事实，后续批次必须沿用46源最终清单。

独立公开证据：[完整待推集合补充核验](../../artifacts/2026-12-11-queue-pending-commit-review.zip)，63234字节、8条目、2张原始JPEG。此前远端一次只读查询出现SSL_ERROR_SYSCALL，第二次fresh fetch与普通merge实际0；没有关闭TLS验证、修改凭据或绕过hook。正常push前将再次拉取、合并和核对完整实际待推集合，固定已经审查的main提交快照作为普通非强制refspec，避免并行修改者在检查后新建的未审查提交被混入同一次推送。未知后续提交仍保留，不能宣称已验证或属于本批。
