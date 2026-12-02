# 图表异步渲染失败反馈与生命周期调查

## Recall

用户要求本人持续迭代直到明确停止，不用子agent/委托/新聊天/额外分支或工作树；现有成对Provider凭据和完整模型目录、准确openai/gpt-6.1-sol不限量流式请求已授权。先完成根因与影响分析落盘再改产品；聚焦非UI（User Interface，用户界面）正向功能测试，禁止UI源码文案/DOM（Document Object Model，文档对象模型）/组件渲染/快照/Playwright/像素自动化。真实开发/ui本人原生桌面交互与截图逐张复核，scopecommit、新fetch普通upstreammerge/完整pending审查、normalhookspush原exec实际0、独立remote0/0/index空/GitZIP原完整成员/用户bytes后下一批。无Release/tag/PR。

前批f1bf7e204226727163c35a1bcba3e932899afb56已交付各声明类型固定排序：实际number/boolean/date同稳定解析键组，string当前语言Intl.Collator，显式源比较器最高优先；合法原scalar不强转，排序不随filtered样本改变。26纯数据positive59assertions/真实native13number13bool13date+过滤10number9bool/types/独占Node446files32151739B/目标Table58864B完整served资源/renderer公开表面/docs354ops26组/架构20通过。真实426任务10消息8工具全成功、13条65原字段与JSON类型/原序/持久卡、JSON2348B/报告6303B、Copy与原生1212BCSV完整13条原序；两基线七最终实图本人逐张看。两服务426原65200/e71f510和427原91973/6cd1b50正常退出0，14准确Sol流全200EOF（End Of File，流结束）/settled/drain/成对清理；页742/746关后两inventory无，语言zh-CN恢复，无桌面操作活动或接管。

正常push原55495/6cbc4c实际0、secret0；独立原89486/a0549c实际0：remote/upstream/HEADf1bf、0/0/index空、13scope/44GitZIP原成员1403684B/ZIP958393B及两JPG原bytes；69完整生产MessageStore快照+原空会话/140记忆/111下载/150canonical/新6公共文件与原Git全保持，用户178状态/三脏indices各原bytes+ownlink及OctNov保持，added/removed[]。当前0.1.58/schema15/Bun1.4.3/Node25.7/OfficeCLI1.0.158。下一428只source正常退出427及前批独占final-ui，不重启旧服务或追加/重freeze旧69任务。

本批scratch vega-render-failure-feedback保存初始HEAD/status178/index空、五indices及8相关源完整before（Chart/Dashboard/Diagram/inline-vega-view/messages.css/双locale/07-panel），这些源初始gitdiff均空。没有产品修改。已读四相关组件及共享Vega异步owner、theme observer、CSS（Cascading Style Sheets，层叠样式表）hidden/minheight/workspace规则、Feedback/Disclosure成熟primitive、当前schema发布对象及已有中文/英语render_failed和hint键。已检索全部createInlineVegaView调用，生产仅ChartArtifact与DashboardView；Diagram另有Mermaid owner，异步catch都只直接输出原错误字符串。现vega-embed-policy.test.ts是冻结安全配置值契约、artifact-vega-locale.test.ts是原生Vega.locale纯格式函数，无源码文案/DOM/组件渲染断言；未运行也不改无关测试。

## 当前观察、候选机制与未知

代码线索：Chart host与Dashboard host都hidden=!!error，共享update一开始input.error('')，随后measure/compile/embed；失败catch再次error，size只成功后赋值。Chart观察host，Dashboard观察其parent。全局[hidden]明确display:none!important，Vega host失去几何尺寸，ResizeObserver可能因隐藏/取消隐藏触发再次schedule，形成失败反馈与布局互相唤醒。尚未在真实页面观察，不能把此推理或最后错误当已成立的循环，也不凭一次帧数/console clean断言。

[WHATWG hidden合同](https://html.spec.whatwg.org/multipage/interaction.html#the-hidden-attribute)描述Hidden不渲染；[Resize Observer工作草案](https://drafts.csswg.org/resize-observer/)提供实际元素尺寸变化观察机制；[Vega表达式官方合同](https://vega.github.io/vega/docs/expressions/)说明成熟受限表达式与formula transform。用明确语法错误的calculate表达式“(”产生真实编译错误，不注入执行代码/外部URL，不把作者错误改写为成功图。产品本应稳定呈现可读反馈，原诊断应保留，异步错误不能只留英语产品摘要；现ConversationArtifactInspector同步ErrorBoundary已用同Feedback/现render_failed/hint/完整details，Chart/Dashboard/Diagram异步catch绕过该反馈是另一明确呈现线索，仍须实页。

当前一条排除：Diagram SVG（Scalable Vector Graphics，可缩放矢量图）导出不嵌入字体是11月28日明确交付边界，不因代码没有字体就宣称新缺陷。本批不扩大为SVG字体/Office发布问题。Diagram props更新也不能仅凭onMount误判，因为实际publication为独立不可变artifact；当前没有此类更新失败证据。

## 本批真实业务输入与验收设计（调查阶段，不允许改产品）

使用当前已提交f1bf源码中的10个真实workspace包清单，独立统计dependencies字段声明数。先前用Git树固定3层只找到9个包，漏嵌套packages/sdk/js；已改用当前唯一bun.lock的workspaces键并读取该不可变Git提交各完整manifest原字节，886870/7d6b98实际共10包194条，SDK为2。按清单原顺序给模型源manifest和sources.json，不把私有期望答案交给它。不是合成订单或模型自述指标，不执行任何源码脚本/安装/测试，也不修改真实仓库文件。Bun lock仅作本仓workspace清单事实来源，产品能力不新增宿主绑定或平行配置。

将在新隔离项目保存只读输入input-repository（根manifest、10工作区完整manifest及来源receipt）、一个有效本地横向计数图规范、一个只增加明确语法错误calculate的原样规范、一个明确无效Mermaid源。请求准确Sol本人读取、统计、写独立精确JSON（JavaScript Object Notation，JavaScript对象表示法）/中文报告，并真实发布有效Chart、错误Chart、同数据有效/错误双view Dashboard以及错误Diagram，保留原诊断输入。所有数据为本地inline，无外部数据URL、其它会话/代理/新执行单元；合法统计和失效反馈分开，以原文件/实际tools/持久payload/真实页面判定。错误规范是明确诊断输入，不让模型故意谎称图渲染成功，也不以host gate教LLM（Large Language Model，大语言模型）选流程。

## 调查与后续实施门槛

1. 428沿正常退出427，分别预检成对凭据usable、完整模型目录projected与实际准确Sol streaming；完整GET前批本人独占UI（界面），目标Chart/Dashboard资源如有lazy分块额外原字节核对。本人真实输入任务，先看有效业务图，再看原样错误Chart、Dashboard错误view、Diagram。截图本人逐张看；可读console日志仅作频率/原错误辅助，不能代替视觉或写成UI自动化断言。不得运行DOM/Playwright/UI测试。
2. 若实际出现任何反复调度/恢复/终态异常，立即审计共享机制全部生产入口：Chart/Dashboard独立view、正常/错误/resize/theme/locale/source/data/关闭cleanup，所有Task/Mission/Session执行轮次宿主和多项目隔离、旧重开与新发布。必须以调用代码、持久事实及真实运行先排除共享后端执行根因，再限定为局部renderer生命周期；禁止以偶发/模型行为/一个图通过降级。共享Vega owner当前local pending/running/frame/size及现cleanup应全读，不能添失败摘要缓存/额外状态机或模型路由。
3. 真实错误与影响充分后补完整根因定稿、旧路径未根治、全调用/同语义/公共契约/数据/测试/文档/交付风险和唯一实现方案，落盘后才产品编辑。优先同一测量/布局owner切断反馈造成几何变化的触发，沿成熟Feedback/Disclosure及现语言键显示本地化产品摘要和完整原诊断，不增加兼容/后备渲染器或吞错误。若循环未成立只如实记录，不能为标题强造修复；有效业务图/统计不因错误示例被替换。
4. 非UI合同若改变，补聚焦正向实际checker；纯UI生命周期/反馈只类型/Node本人独占构建、必要i18n/样式/renderer/docs/架构检查和真实页面视觉。需要候选时正常停428/join原exec0/streamaudit，429最终构建重开同真实已冻结卡，重复稳定错误/详情/有效图/看板/中英恢复、原数据下载完整性，逐张看图，不能用bundle或console分数代替。一次freeze自然主任务，历史69快照/140记忆/111下载/150canonical/用户178状态/三indices/OctNov原bytes保护。
5. 安全证据只公开原manifest/统计/规范/截图/事实，不含完整消息/记忆/数据库/凭据/模型目录。当前spec/index只自身line进入Git；最终scope按实际根因限定，commit→freshfetch普通merge→全pending审查→normalhookspush原exec实际0→独立remote0/0/index/GitZIP全部原成员/用户原bytes后下一批，无Release/tag/PR。当前未有UI基线/产品修复/最终验收，不能宣称完成。

## 根因与影响定稿（产品编辑之前）

真实428项目prj_hZdhKH3pfiutmsAVChr7/session ses_h4GtlKFogxkYGyhWYGoF，本人通过原生Chrome提交；37条真实消息已自然stop，业务JSON独立解析10包194声明，报告如实记录失败边界。9次发布具有9个各异真实callID/持久artifactID，其中前三个是有效Chart/错误Chart/双view看板，6次Diagram是六个显式工具请求（不是一次调用被队列重放）。一次read AGENTS.md返回明确FileNotFoundError：隔离项目确实没有该文件，模型后续读齐全部清单，不是输入manifest丢失。四张基线实图本人逐张看：有效看板10/194及十包柱图正常；错误Chart/看板分别直接显示Unexpected end of input；Diagram显示完整英文Mermaid诊断，没有产品本地化摘要/详情层次。不能把成功publication当真实渲染。

根因A：Chart/Dashboard的共享异步owner和Diagram各自catch把原异常字符串写入组件signal，三处直接插入div，绕过ConversationArtifactInspector已有同步ErrorBoundary/成熟Feedback及chat.artifacts.render_failed/hint键。原先只处理同步渲染边界不能捕获已被异步owner消费的失败。影响所有宿主复用同三renderer的异步错误、inline和同挂载作品视图、中英语言；错误作者原规范与后端业务统计仍应保留。采用已有Feedback tone=error、现locale标题/hint、完整原message作为details，复用现class与native Disclosure；不翻译库原诊断，不增加新语言键/消息/渲染器/配置/自动修正输入。

根因B：唯一InteractiveArtifactDiagram.source使用z.string().trim()，工具声明规范化、canonical转换、publish持久化以及find读回均经过同schema，精确源码因此在边界被改写。实际原件为flowchart TD\nA[未闭合节点\n，九个实际调用中六Diagram的state.input与持久payload均缺末尾换行；模型读回原件后明确报告精确交付失败，不能直接把模型自述当原因，schema和持久事实共同成立。Code/Diff/Document源采用原字符串，不存在其它Diagram source trim定义。修复唯一schema：保留原字符串min1/max200000，非空白校验用refine只判定不变换；原始字符长度拥有上限。空白输入映射到明确路径/message，属于正向错误合同。历史已经裁掉的内容无法猜回，本批不回写历史卡或迁移；旧schema合法记录仍合法，新写/读保留实际数据库原source，不新增双读写或schema版本。

全仓检索publishInteractiveArtifact调用：标准Tool与AI（Artificial Intelligence，人工智能）Tool同canonical转换，work-artifact两处及MCP（Model Context Protocol，模型上下文协议）资源入口共用persist；MCP只产生mcp-app，work-artifact路径对应文件renderer，未另造Diagram。发布者要求真实SessionLoop消息ownership，persist以Message/Session/Project join确定project，每次真实调用单insert；只读GET以Project identity和实际Session/Message join读取。Chat/Work、Task/Mission、专家团/worker occurrence都投影同interactive-artifact part，renderer没有另发执行请求。fork在caller transaction复制实际payload，不作第二套文本处理。9次callID与对应publication逐一相等，任务正常stop，历史69任务/并行其它项目不变保护将继续真实checker。这些代码、持久/真实任务事实将重复发布范围限定为精确文本交付失败后显式重试，不是共享队列/唤醒/终态重放；本批不改Session/Task/Mission调度和多项目路由。

共享Vega生命周期横审：仅两生产调用，Chart测host，Dashboard测parent；源码/数据变化、locale/label、theme、ResizeObserver、IntersectionObserver统一schedule，running/pending/frame仅实例内；disposed取消frame、断observer/theme/toggle，finalize current并清tooltip。错误尺寸反馈循环目前只有代码候选，没有运行计数/时间线证据；真实页面可稳定操作并持续显示原错误，console辅助日志空也不能证明没有重试。**本批不宣称无限循环成立或修复，不修改inline-vega-view调度**。若成熟Feedback真实详情无法保持，另以实际交互证据补充根因方案后修改，不预先缓存失败/添加gate。

测试/文档/交付：新增Tool schema正向原文本用例，覆盖标准参数、canonical转换及完整公开payload，多行首尾空白/CRLF（Carriage Return Line Feed，回车换行）/有效与无效Mermaid；错误合同精确路径和message。扩展当前真实Server read identity checker，用既有内存数据库/真实publish、冷重开GET证明原文跨持久读回；不添加UI测试，原生MMD下载/Copy与实际新Sol任务验收同原件完整字节。更新唯一07-panel当前公开合同。UI只本人截图/交互，中英摘要/详情、正确图/筛选、原source下载和freeze后重开；类型/独占Node构建/renderer/i18nCSS/docs/架构仅局部辅助。候选429从正常退出428启动；旧失败任务冻结一次，新的独立项目/会话重新执行相同业务输入，新任务须只4卡且源保留。风险：库原错误仍原语种；作者错误不能被反馈修成有效图；旧已裁内容无法恢复；桌面验收不扩大到其它平台/移动端/发布。

## 实施与首轮复验

已按定稿仅修改schema、三Feedback调用与两现有非UI正向测试/07-panel；共享Vega调度及CSS未改。第一次错误合同测试把factored Tool两阶段产生的同错误条目数当唯一条目而失败，实际路径/message正确；修正为验证明确错误条目，原17712/991255实际1后正常重跑95394/4888c9实际0：11 tests/23 assertions，真实publish冷GET保留有效/无效Mermaid完整首尾空白及CRLF，owner/notfound现正向合同也过。Overlay原26633/3b66ba0、backend原38511/066fe10；renderer/i18n/CSS666e810，2locale3525keys；docs354ops26groups/架构20c345020。Node原82255/3a60e90，1m10s，独占446files32152097B；429实际完整GET index11931B、10资源（含三个目标renderer和共享View）/双完整catalog全部原bytes一致。

基线428正常stop，原Node owner的close事件process.json证实原child34548 exit0，runtime正常drain39准确Sol流全200EOF/settled/pairedcleanup通过。启动调用结果在上下文截断中丢失original exec handle，因此不伪称join该未知wrapper；已保留原owner真实close receipt。429原exec33573/0d9351持续持有，source仅正常退出428。新项目prj_hytWyfaN1sznzv0maH1m/会话ses_hhSd30pMOSnilvHddd1s、Gitcd5c6a44769d4fdc103391bb8e1157998ab44912，仍同16原输入，新的实际任务尚未完成时不提前宣布交付。

本人在429只读重开428冻结卡，原native click展开错误Chart和详情，run429-replayed-chart-details-zh.jpg已逐张看：成熟红色Feedback、中文产品标题/提示/详细信息，原Unexpected end of input完整可读且详情保持展开；不是无限重试的证据。无UI自动化测试。重开没有改变原业务消息/卡，页面757关后inventory无；最终任务754仍运行。保留“未证明持续循环”的边界，不改公共调度。

## 实页发现C与方案修订（共享owner编辑之前）

429新任务准确四次publication，实际diagram source已经完整保留末尾换行；原生Copy已复制并真实下载MMD。模型最后核对中的PowerShell围栏匹配命令出现转义错误，后续实际正确核对退出0；不把临时命令失误当工具链或统计失败，完整消息保留真实过程。

**新运行证据**：看板原生click详细信息628后AX（Accessibility，可访问性）立即报告expanded及Unexpected end of input；紧接run429-dashboard-error-details-zh.jpg本人截图看见控件已collapsed、诊断消失。后续完整AX再次collapsed602。此前595因节点被替换detached不能算成功点击。该图是失败中间证据，禁止记最终视觉通过。Diagram详情同时保持展开，旧Chart在稳定尺寸时也可保持；不能将此降级为模型或偶发。

直接触发是native details打开改变Dashboard observed parent真实高度。共享owner size仅成功后赋值，错误时始终undefined；任意ResizeObserver通知都schedule，update开头清空error，Show卸载Feedback/native details，新失败又重建默认collapsed。这是可证实的失败反馈→父高度通知→重试→错误组件重建/详情丢失，尚无计数证据证明无限循环，依然不作该额外宣称。Chart使用host测量，hidden导致零尺寸，因此不能只把error清空挪到成功而留下无法重试的Chart。

共享机制横审结论沿前节全部生产入口与正常/失败/终态/重试/重开/多项目：Chart与每个DashboardView唯一createInlineVegaView实例，各实例size/source/data/current独立；普通source/data/effect、theme/locale/label与真实几何变化仍走同schedule，正在运行的pending仍由finally一次收敛；disposed与late embed finalize/tooltip cleanup维持。Diagram另owner不经该ResizeObserver，已实际保留详情，不改其调度。Task/Mission/Session的持久卡读取与模型调用不会被原native details触发；429四个唯一toolcall及各一次持久卡、旧428九个显式call、两个任务自然stop/所有旧message及项目事实保护把问题定位在共享前端Vega几何owner，所有宿主同受影响，无新增后端入口/路由/队列。并行新业务与只读旧卡重开已经真实通过隔离，正常stop/430重开继续证据。

唯一修复方案：每次正尺寸测量在进入编译/渲染前赋值size，使失败也拥有最后一次实际测量尺寸；移除update起始清error，只在整个resize/runAsync成功后clear，再ready，失败保留原相同错误字符串/同Feedback实例/native details状态。Chart的observed和宽度/展开高度测量统一改为既有直接父body，inline仍原CSS minHeight/padding，故error隐藏host也能从同body取得真实尺寸并在source/data/theme/locale/作品视图/宽度变化时重试。Dashboard既有parent宽度/固定260测量保持，纯details高度改变不会改变其测量结果，自然不触发重新编译。无需failure hash/cache/额外state/gate/第二渲染器/新CSS配置；所有真实trigger/cleanup仍原实现。

修改后仅重跑相关types/Node新的独占final-ui-stable构建和真实430页面，不新增UI测试。429任务一次freeze保留精确统计/四卡，430只读重开同卡；用看板中文/英语native details持续展开、筛选变更后错误仍可读、恢复全部、Chart作品视图/locale、完整新MMD/Copy与原payload校验，逐张截图并标清429失败中间图。旧69+428+429消息/记忆/原文件与下载持续checker保护。未通过前不提交为完成。

429 task已一次freeze：28消息26tools全completed，4distinct call/4持久卡，10包194统计/JSON1226B/报告6823B/20公共文件及Git/2memory/1canonical。完整实际publishedsource为31B LF末尾换行，Copy与原生MMD均等于该source。原件物理33B CRLF经模型普通行展示后，在tool input已是LF；不能将其混写为原33B完整字节。本schema的CRLF正向cold API测试已过，但补第三个独立真实原文交接项目，模型读取bytes后JSON打印，准确source含原CRLF，再真实Copy/native下载；原429任务/输入/记忆均不变，也不回写历史。这是原文身份验收，不以无效摘要或换行比较代替业务统计正确性。430 source只已正常退出429，旧业务4卡只读重开；另新原文项目只一张实际diagram，无人工插入消息或预填工具输入。

## 最终真实验收与提交边界

430原35737/2b6ca4实际exit0正常drain7，429原33573/c867a5实际0正常drain30，428原childclose0/drain39（wrapper identity丢失已明确）。全部76准确Sol流200EOF/settled/pairedcleanup。430 raw任务5消息3成功tools一次发布，真实raw33B、两个CRLF与末尾换行经过模型实参/持久卡/Copy/原生MMD完全相同；429独立统计28消息26成功tools准确四卡，14总持久卡原payload实际SQLite读回完整一致。全部输入/统计/报告/Git/native文件checker过。

430最终六张本人逐张看：看板十包有效图与稳定展开错误详情，SDK 1/10和2依赖时错误仍完整展开，错误Chart作品视图中文及英语（详情保持），精确原文Diagram完整中文诊断，有效十包图恢复中文。原来屏外AX目标首次导致作品视图关闭的动作不算通过；重开后先截图确认边界/实际滚动使控件可见，再原生坐标点击详情，独立下一张截图和后续筛选均确认展开。run430-raw-diagram-details-zh.jpg为一次过渡帧，后续完整AX和run430-raw-diagram-final-zh.jpg确认稳定展开，前者不列最终合格。429看板截图明确是修复前详情丢失证据，不计最终通过。主题仅代码横审，未另作主题视觉结论。没有UI测试/DOM文本断言/像素检查。

最终Node原62198/21ac4b0，1m3s，446files32152150B；Overlay原39775/b0bad30。实际GET10目标资源（Chart1655B/Dashboard4634B/Diagram597600B/共享Vega793582B）、index11931B与双catalog完整原bytes对应本人构建。最终docs354ops26groups/架构20/renderer2fed490；原17958/ee4b2f0保护72完整快照+旧空会话/146memory/113download/153canonical/44新公共文件与各原Git，业务与源码checker通过。页面750/754/757/762/765均只本批创建，关闭后两次settled inventory无，zh-CN恢复。

交付范围8源码/测试/当前架构文件（schema、Tool正向测试、真实冷读取测试、Chart/Dashboard/Diagram、共享inline-vega-view、07-panel）、本规格、3indices各ownline、5安全证据文件，共17文件；无语言新键、CSS、新依赖、调度后端、持久格式、版本/Release/tag/PR。完整成员原bytes ZIP与两公开截图核对，保留所有用户178原状态、三脏index用户bytes及OctNov。后续普通commit/freshfetch/upstreammerge/完整pending审查/normalhookpush原exec实际0/独立remote0/0/index与原GitZIP验证才记已交付；尚未执行push时不提前宣称。
