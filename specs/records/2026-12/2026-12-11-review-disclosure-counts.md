# 审阅入口与摘要展开计数

## Recall

用户要求本人持续按批次迭代至明确停止，不使用子agent、委托、新聊天、分支或工作树；先根因/影响分析落盘，再修复、可见GUI（Graphical User Interface，图形用户界面）的Browser Use真实交互/原始截图人工复核、聚焦正向检查、已授权准确openai/gpt-6.1-sol不限量且全部流式验收、清晰提交、fresh fetch/普通upstream merge/完整待推集合审查/正常push。用户只允许Browser Use，不操作桌面应用；使用已选可见IAB浏览器2。禁止UI（User Interface，用户界面）自动化测试，包含源码文案、DOM（Document Object Model，文档对象模型）、组件/快照/截图基线/像素断言；不拿typecheck/build或后端checker代替视觉。用户明确inbox-runner.ts由其他修改者持有，始终保留，Loop/Processor及全部并行差异也保留。已有auth.json及完整models.json成对使用已授权，内容不进入prompt、日志、规格或提交。

前批41f412398a512902fd2c0e41eb3e793a453266e2已正常push原11730→95984e/0，独立交付检查原90084→b79ea0/0：12个本人文件、本人成果残留0、原171删除保留、远端8185012b9131b87969b2ff4c59e27d04b02a1197包含本批。29项正向检查通过/1平台跳过，真实60行总额480、CPU（Central Processing Unit，中央处理器）运行中Stop由18661ms降至247ms、独立项目120次HTTP200、同Session新轮次恢复均有实际证据。两源正常退出/凭据副本退役/原来源字节一致/一次冻结；此前50数据库源、3文件档案、3090规范消息永久只读，唯一清单为opencorvus-iteration-20261211-review-script-bridge/delivery-protected-manifest.json。禁止重开、绑定、克隆、迁移或重新冻结任何旧运行源、项目或页面，仅复用helper代码/公开输入/已核验静态构建。上一goal turn属于实际进展，目标仍active。

本批起点8185012b9；完整status/index/HEAD及10份相关原件和差异已私存，8个候选前端文件、07-panel及受保护Runner均无并行差异。私有初始化最终打印因CP1252不支持中文/emoji退出1，但此前全部写入完整；独立只读核对全部原件、输入与helper后确认，无Provider或运行源启动，不重跑覆盖初始化。后续文本IO明确UTF-8、结果打印使用ASCII JSON。未把失败工具包装成验收通过。

已重读AGENTS、前批Recall/交付事实、当前07-panel原比较/记录计数/来源与选择/Reading guide合同、12-07选择来源与12-08审阅导航的相关调查段落；读过两个摘要、i18n的t/tc/localeTag、Review focus primitive、FileChangesView选择/筛选/精确定位/旧event handler、ChangesPanel唯一生产调用、TaskDirBar及main注册；另读Read的真实长行续读/UTF-16列、现单一截断原件合同和Artifact output归属。全仓检索当前定义、两处show_more消费者、全部acceptance:focus-changes生产/历史调用；历史不可变artifact命中不当成当前实现。触及的当前检索未发现UI自动化测试，不扩扫或运行其他UI测试。benchmark-debug-template技能已在持续任务应用；不委托。

## 根因、影响与唯一实施方案（产品修改前）

可观察现象是前批真实画面中的Show 1 more items。当前ConversationArtifactSummary与ConversationTurnArtifactSummary共用chat.artifacts.show_more字符串，两者都用t并传未本地化的数字；目录只有复数items模板。旧路径只替换count，不选择英文one/other，因此任何隐藏1条记录/交付物的摘要都会显示复数。项目已有tc的单复数对象合同和localeTag数字格式，标题也已使用它们，不需要新增翻译策略或平行文案。中文保持相同语义；英文one为Show {{count}} more item、other沿用items，两处一起改用tc并传本地化计数，现同一key改为两语言one/other对象。不能改成“变更记录”专用文案，因为另一消费者代表交付物；保留共享items语义和原5条折叠门槛。

第二项是当前触及路径中的失效处理：TaskDirBar唯一生产者发送不带detail的acceptance:focus-changes，main只把它转发到已注册requestReviewPanel；FileChangesView的另一监听器却要求detail.sessionID，因此没有生产调用者能进入其会话定位分支。全仓只找到该生产者、上述两消费者及12-07历史说明，没有当前第二种payload生产者。现行精确记录导航已由review-focus的task/group/path与focusExactRow负责，且独立于这个旧事件。该死分支使组件保留多余可选prop和第二监听归属；不能为兼容未知旧payload保留它。TaskDirBar直接调用现有requestReviewPanel，删除main转发、ChangesPanel的focusEvent prop、FileChangesView对应prop/handler及仅服务它的onMount/onCleanup导入；不新增窗口event、fallback、第二选择状态或路由。

影响面为真实Chat/Work/Task/Mission共用摘要与Review视图，但本批真实模型验收限定Work单会话的正常两轮任务，不以它冒称全部Task/Mission端到端。现有记录顺序、每条原group/target/source/owner、重复路径的不同证据、nullable行数、筛选/明确选择/可见性、主UI语言和原文身份均保留。07-panel补充共享展开单复数与单一Review呈现入口。接口仅删除内部组件可选prop，当前调用同步删除；无后端API、schema、迁移、持久数据、凭据、工具授权、模型流程或消息变化。没有调度/队列/唤醒/恢复/并发异常证据；若新真实任务发现此类问题，立即按AGENTS横审全部入口与occurrence，不降为单例。

风险是遗漏另一共享文案消费者、目录类型与旧JS混用、菜单打开抢走筛选/选择、删除仍有效输入。已通过全仓搜索确定当前调用集合；只在新完整Node构建服务候选，旧源始终用原已验证静态assets；真实菜单及精确记录导航在筛选/隐藏列表/语言切换状态下复核。与此无关的Artifact发布/Task执行/语言引擎不修改，也不为获得截图合成消息、伪造artifact、运行UI fixture或增加Task/委派。

## 真实任务与验收计划

每阶段新空recovered开发服务/ui和新项目/Session，仅复用helper代码及基线相同静态assets；先可见原图，再分别核对Provider credential usable、完整catalog projected、实际gpt-6.1-sol/stream=true。基线前端与fe628原Node构建的frontend/shared输入Git树及工作区无差异，复用其已join的candidate-ui资产，明确不冒称新构建；候选必须按当前overlay package的Node Vite build进入私有新outDir，不另启动Vite服务。

公开590输入是120条含emoji/重音/中文备注的单行JSON，按id独立定义六个region、quantity与price，并有最后witness；私有独立预期不提供模型。真实原生Send要求run_script经tools.read按返回列位置完整续读、计算逐项金额，正常文件工具生成audit CSV（Comma-Separated Values，逗号分隔值）及report Markdown并复读；第二个真实用户轮次读取audit计算六个分区，新增subtotals CSV。独立后端checker逐项核对全部输入原bytes、120行输出/金额、120条归属、六分区合计、原witness、原canonical parent/自然stop及实际准确流式请求；只是非视觉合同。原始工具调用/实际续读次数由规范tool_part_request/outcome及Provider实请求核对，不只查询part表，不按模型自述定因。

真实页面人工查看隐藏1项/多项的展开收起、英文和中文、原生键盘操作、环境菜单打开Review、精确来源记录导航、搜索与清空、隐藏/恢复列表、Reading guide及当前/记录比较；截图绑定实际区域，未实际呈现的交付物列表或其它业务流明确不冒称验收。纯UI和死分支删除不新增后端镜像测试或UI自动化；运行适当类型/Node构建/当前docs:check和正常push hooks，各自只证明其范围。出现真实缺陷则先补根因/影响/唯一方案再修复与重新截图。

每新源正常stop、原exec实际join、成对副本退役及原来源字节一致后一次冻结；最终只读保护原50源/3档案/3090消息及全部新源。所有本批仓库修改结束前范围清晰commit，三个共享README仅stage HEAD加本人条目，保留原171删除、inbox-runner及全部并行差异；fresh fetch/普通merge/完整待推集合审查/正常push并独立核对远端后继续下一批。版本不变，不创建tag/Release/PR或发布。

## 实页新增发现与方案扩展（新增CSS修改前）

新基线在首轮真实完成后再次呈现6条记录/Show 1 more items；原03已人工查看。基线两轮后端checker已实际通过：120条逐项金额、TOTAL=960、末尾witness、六分区160/240/80/160/240/80、原输入及首轮两文件bytes保持一致。原生环境菜单可打开Review，初始截图中的Git clean/旧untracked值处于Loading，第二次实际观察已刷新为3 untracked，与真实git status一致；排除持续错误状态，不据此修改元数据路径。基线15个准确Sol HTTP200流均EOF结算，原34880→af318d/0正常退出并一次冻结15条规范消息。

首个候选的单数文案已正确显示Show 1 more item，但原生语义点击展开控件后仍为collapsed。原02/03/04及只读当前DOM命中诊断证明：展开按钮实框x378/y530.125/758×36，其中心实际命中aria-label=Scroll to bottom的conversation-scroll-bottom按钮。原05中点击左侧实际文字区域正常展开第六条Tool edits，随后真实空格键正常收起；所以不是展开状态或数据丢失，而是浮动控件截获指针。该DOM读取仅用于人工交互定位/根因诊断，不作为UI自动化断言或验收；原图均本人查看。

共享根因：Conversation唯一主生产挂载把滚动按钮Portal到solidChatComposer；conversation.css用消息内容中心和-40px绝对位置把32px按钮放在可交互记录之上，z-index及pointer-events使点击先落到它。旧12-11 DSH归位只把遥测HUD移到composer下方，未解决回底按钮与记录/工具交互内容重叠。影响全部共用主Conversation的Chat/Work/Task/Mission内容；没有调度/队列/恢复或终态异常证据，不改变滚动控制器、following/tracking、虚拟化、焦点或消息归属。全仓检索该class只发现当前Conversation/CSS与上述历史说明，当前相关路径未发现UI自动化测试。conversation.css当前无并行差异，原件已私存。

唯一新增方案是在既有消息末端留白内安置滚动按钮：在conversation-body把原32px尺寸提升为一份局部共享几何量，末端inset至少容纳按钮及两侧现有ui-gap-xs；起端仍使用原inline inset，防止新增末端空间意外扩大起端。按钮位于消息边缘外侧的同一末端留白，保留原与composer的垂直距离和native scrollbar通道；按钮高度消费同一几何量。宽布局现有留白足够时正文宽度不变，窄Review仅增加确实需要的末端安全空间。没有第二滚动状态、点击转发/坐标特判、pointer-events屏蔽、DOM/关键字匹配或另一套控件。不只把按钮移到不足32px的原22px边距以制造新遮挡。

CSS落地后必须实际新Node构建/新空最终源，不覆盖在用候选静态目录、不刷新或复用其页面；真实中心点击需可正常展开/收起，回底动作本身也需能实际使用，复核有/无右侧Review、筛选保持、键盘及两种语言。原候选完成第二轮后正常退役冻结；最终源重复真实任务，所有模型/原件/退出证据分别保留，不把初轮候选称为最终交付。

候选另有一次真实脚本错误，已通过原始input、错误及自然诊断Tool输出追根：22页正确读到第43857个UTF-16列，末页metadata.truncated=false，展示尾注为Showing line 1, columns 42001-43857. End of file…；脚本只删除以End of file开头的尾注，结果把合法展示说明拼入完整JSON之后，触发正确的SyntaxError: unexpected data at the end。最初页头换行/过度转义猜测均由原页帧/实际码点排除，未当结论。随后按真实末页格式/元数据修正的自然调用完成解析，独立120行/witness checker通过。不改Read/PTC/权限或消息，不把失败隐去，也不以模型自述直接定因。


## 候选第二轮与证据边界

候选第二轮正向checker实际74e5e6/0：120条逐项金额、六分区160/240/80/160/240/80、总额960、原输入及首轮两文件字节保持均通过。保留另两次真实Unexpected header：第一次在移除<content>包装前筛选数字行，因首行是<content>1:而漏掉表头，首个匹配实际为2: 1,1,2,3,6；第二次JSON.stringify整个Read返回对象后再按实际换行解析，处理的是转义展示值。实际调用input、failure、原Read正文前缀及自然修正后的结果已独立私存subtotal-parser-root-evidence.json。没有删失败part，也不把只读返回误报为文件损坏或权限问题。

候选共29个准确Sol/stream=true物理请求，全部HTTP200且EOF结算；25个logical activity均done，无失败/取消/重试。原17091→fb3c51/0正常退出，成对凭据副本退役且原来源auth/models字节一致；一次冻结实际6d96ba/0。原06截图保留原生第二轮最终回复及9条记录。它仍是第一布局候选，不能代替最终CSS的实页验收。

最终Node构建原58598→ec1f25/0；新空源原93435已启动，可见页面72先经原01/02人工查看，再释放模型preflight。实际凭据usable、完整catalog projected、实际gpt-6.1-sol/stream=true分别确认；从原生Send发起相同120行任务，未复用候选项目或消息。


## 最终实页与正向结果

原生页面72的04/05/06原图：Show 1 more item中心点击可展开第六条，空格可收起，再中心展开与真实Scroll to bottom各自有效，回底后摘要完整可见。07/08原图：Review窄布局仍可中心展开收起，32px浮动按钮处于正文右侧留白；环境菜单直接打开Review，精确已保存report记录选中，搜索report显示3/6，隐藏列表、关闭/从环境菜单重开后保留report选择及列表隐藏；恢复列表仍保留搜索。09说明popover实际呈现原记录与当前文件区别；10由真实Read current file打开磁盘文件预览，回到Review仍是原比较。

通过真实设置→外观语言控件切换；11/12中文再显示1项与中心展开正确，日期、导航、摘要/控件均使用中文，用户/模型原文和文件身份不翻译。第二轮完成后13中文再显示4项可展开，14英文Show 4 more items可展开；15精确选择新增subtotals已保存比较，16隐藏列表后六个真实分区160/240/80/160/240/80全部呈现且合计960。原始JPG均本人查看，无裁剪、图像变换、截图/DOM断言或UI自动化测试。candidate/03虽文件名含expanded-sixth，实际是被遮挡而未展开的失败画面；baseline/02是任务早期帧，不以文件名或瞬态声称通过。

最终后端checker原3bba80/0、fa81a7/0均通过120条逐项金额、原输入、末witness、原用户parent/自然stop、六分区和首轮文件字节。首轮常规checker在第二轮完成后执行，不能称作第二轮Send前的文件捕获；为独立证明首轮原件，已从真实成功apply_patch Add File的完整canonical input重建两文件，与第二轮进行中实际文件逐字节一致，再于末轮checker比较该canonical首轮版本。原8a31d5/0记录完整时序及1404/787字节，不以末轮自行重算的期望掩盖原件来源。

最终真实首轮仍保留一次末页说明拼入JSON导致的SyntaxError，第二轮保留一次<content>表头漏选导致的Header mismatch；两者均通过实际input、原Read帧、自然诊断及后续修正结果独立定位，parser-root-evidence/subtotal-parser-root-evidence与全部失败part保留。候选为3次、最终为2次真实工具错误，不能称全程工具无错。重复的展示包装解析困难列为后续可用性调查线索；本批不对Read/PTC增加未经方案与实证验证的平行数据格式。

最终21个准确gpt-6.1-sol/stream=true物理请求全部HTTP200且EOF，18个logical activity均done。原93435→b50b23/0正常join，成对副本退役、原auth/models字节一致，一次冻结e1213b/0，21条规范消息；基线/候选/最终分别15/28/21条。本批没有Task/Mission真实流程或六份声明交付物列表，不冒称相应端到端；共享消费者按同一tc合同一起修复并经实际类型与Node构建。


## 证据包与交付检查

只读保护原16840→f5622f/0通过：53数据库源、3文件档案、3154条规范消息。原有50源/3档案/3090加本批15/28/21条；全部旧源永久只读，没有重开或重新冻结。私有join收据首次手工填写了错误完成块1f2387，已在打包和交付使用前按真实原write_stdin结果修正为f5622f并保留修正说明；不冒用错误编号。

[原始截图与正向检查证据包](../../artifacts/2026-12-11-review-disclosure-counts.zip)包含27张未变换JPG、公开输入/任务、独立120行/分区checker及实际通过收据、保留的脚本失败根因证据、实际运行join/冻结事实和53源保护清单，共53成员；原图/输入作为明确不可变artifact逐字节核对，非可变源码摘要门槛。无凭据、完整Provider原始trace、私有数据库或伪造消息。版本不变；不创建Release/tag/PR。
