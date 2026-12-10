# 共享表格的具名阅读焦点

## Recall

用户要求本人持续分批调查UI（User Interface，用户界面）/UX（User Experience，用户体验）、功能与缺陷，先根因/影响分析并落spec（规格），再修复、可见GUI（Graphical User Interface，图形用户界面）真实交互、原图本人复核、必要正向检查和准确GPT-6.1 Sol流式验收、范围提交、最新上游普通合并及正常推送，直到明确停止。已恢复active，暂停已撤销；无运行中原命令。本人独立，不用子agent/委托/额外分支工作树；只用可见应用内浏览器，不操作桌面/系统对话框。禁止增改运行UI自动化、DOM（Document Object Model，文档对象模型）/组件/源码文案/快照/像素断言。现有auth及完整models目录成对使用、准确openai/gpt-6.1-sol、全部流式、请求不限已授权，内容不进提示词/日志/提交。

前批105f28a7a5b6bfa9bdf6f17477f16f4e65361211已修共享表格内容列宽，原推送66508→82e954/0，独立f38204/0证明当时HEAD/上游/真实远端一致、179原用户状态精确保留。13候选原图和1复用基线、12行七字段/真实下载2115字节、9次准确Sol物理流200/EOF及7逻辑done均通过；前源正常退役、配对副本退休、全部消息/结构/行/文件/目录/Git/trace一次冻结，保护链2382，永久只读。

恢复于2026-12-10，当前HEAD0788e2d4ba2c2ac7746de3531349c4c5fdcd9d18，上游0/0；期间六提交全在官网/README/spec，当前桌面及运行器依赖未变。原171删除、五索引修改、三个未跟踪目录保持；本批只保留当前实际基线，不回退他人已交付官网。根AGENTS.md、前批Recall/continuation-state、07-panel共享Table/原件Source/阅读退休合同已重新读取。

## 已读、搜索与实施前调查边界

TableArtifact唯一TanStack模型、三个生产入口InteractiveArtifactPart/ConversationArtifactInspector/ResourceTextPreview及共享messages.css已检索。表体scroll容器有overflow:auto、既有520px高度上限和内容宽度；没有显式tabIndex/role/名称，表头Button可原生聚焦。现不能据此断定键盘不可达：聚焦子按钮可能让浏览器原生方向/翻页键滚动其祖先，必须在真实页面验证。前批代码/截图只证明鼠标、滚动与控件操作，没有证明此键盘路径。

已读Conversation键盘滚动处理：仅event.target为主scroll本身时处理，不能凭出现ArrowDown判定抢走嵌套按键；main左右键命中是局部dock resizer。dom-utils的End跟随处理先检查嵌套纵向滚动目标。12-07-keyboard-page-boundaries修的是Combobox库翻页目标，不是本表格，不能照抄；12-06-source-code-table-return确认Source/Table退休同一只读阅读状态，不破坏其焦点/查找/换行恢复。原件实际使用ui/CodeEditor，不是不存在的SourceCodeView；一次只读检索目标错误已纠正，无产品更改。

参考[MDN overflow无障碍说明](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/overflow)和[Chrome键盘可聚焦滚动区说明](https://developer.chrome.google.cn/blog/keyboard-focusable-scrollers?hl=en)：浏览器默认焦点受可聚焦子元素影响；明确命名的可聚焦阅读区是可用primitive（基础组件），但只有实际现象支持时才落地。本批尚未决定添加属性或快捷键，不创建第二路scroll状态/监听器/host gate，不把缺少属性、标题或模型自述当根因。

若发现问题，实施前补全现象、直接触发、数据/控制流、旧路径未根治原因、同义定义/全部调用、公共契约、持久数据/测试/文档/交付及风险。UI修复只原生交互/截图人工验收；非UI能力才补聚焦正向契约。不扩展无关清理，发现调度/恢复/并发/终态异常立即按共享机制全入口/执行轮次/重试重启/多项目横向审计。

## 本批真实任务和验收方案

先对前批冻结源只读保护。新建空库及两个独立Git项目，仅放12行七列公共合成CSV输入，长技术ID/原时间字符串/整数/多行/tab/Unicode/长值；不复制旧DB、会话、输出或答案。桌面代码和依赖自上次正式Node构建未变，基线可复用原92368→fed44c/0的完整446资源和原字节收据，必须明确为复用、逐HTTP（Hypertext Transfer Protocol，超文本传输协议）全资源比较；若后续有产品修改，另正式构建并在原句柄实际0后准备新候选源。

保持可见应用内浏览器，截图本人看见后才放行模型预检，分别验证Provider凭据可用、完整目录投影、实际准确Sol流式请求。本人真实网页Send要求模型只读原资料、自然发布完整原生表和原件卡，不委托或改文件。正常本次允许本地发布，保持原授权模式。按180秒真实无活动诊断，观察超时不重启原源。

键盘路径实际使用Tab/Shift+Tab进入表头、方向键左右、PageDown/PageUp/Home/End阅读行内和展开表，截图比较当前可见位置与焦点，不用脚本读取几何量或UI断言。原件Source实际查找Unicode、多次命中、关闭返回、切Table再返回，核对原选区/换行位置；共享表筛选/排序/原下载作为聚焦业务正向路径。真实checker只比较规范消息、实际工具输入/结果、持久artifact、原CSV全部值/类型、附件下载和项目Git。不能将数据checker当视觉证明。

没有复现缺陷就继续调查关联的真实阅读流程，不为做提交而添加无证据修复；若已有本批spec文件，结束前仍做范围提交并如实列出实测与未知，持续目标不完成。所有自有源正常observer退出/健康检查/源退出原join0后，消息和全源只冻结一次、原授权文件保持且成对副本退休；证据安全归档和索引/当前文档检查，提交后fresh fetch普通merge、完整待推集合审查、正常hook/push及独立真实远端检查。

## 基线实证与实施前完整影响分析

新源30841/Bun30916、55196/ui，原图00可见后预检；6c0213/0证明凭据usable、完整目录projected、实际gpt-6.1-sol streaming和446份实际HTTP资源32417366字节。复用正式收据保留原92368/fed44c命令与全部字节，不伪称重新构建。北区Work ses_hk8FB4r3lr6QJIh42D6y/prj_hJR1wbLb5zV3lTPieKw5，南区独立空Work保留。本人一次真实Send，模型自然三次Read和两次本地发布，正常本次允许，最后Send恢复可用空态后才进行焦点体验。

原图02真实Tab从原生表筛选框进入entryId；03原生Right横向滚动，04 PageDown到第5至12行，05 Home回首行，06 End到末行，全部保持列头焦点和表内scroll owner。已排除“现有表格键盘完全无法滚动”的初猜，不增加键盘转发、修Conversation拦截或改变滚动模型。07原件查找CAFÉ Ω命中原Café Ω，08 Esc只关闭Find并聚焦原只读CodeEditor；09原件Table同一Tab流程也仅聚焦entryId。Shift+Tab回筛选/视图控件，再Left回Source，10确认原选区和换行保持。现有查找/退休路径正确，保持实现。

本批改进对象据此确定为正文的独立阅读焦点和归属名称：两张不同标题、同列名表实际都直接进入同名排序按钮；正文容器没有自己的可见焦点/名称，用户需要借排序控件维持阅读焦点。直接入口是Search后的原生Tab。数据/控制流为规范payload.title与rows→唯一TableArtifact→scroll div→排序按钮；容器没有显式焦点/语义，浏览器在存在可聚焦子元素时不默认把其作为另一阅读停靠点。旧列宽改动只改善内容尺寸，Notebook等阅读区已有命名焦点，但Table未接入；不是数据损坏、查找失败、权限或调度异常。

全仓Table入口和同义命名阅读区已检索：NotebookArtifact使用role=region、tabIndex=0及当前t的reading_region/title，Diagram与工具诊断采用同一原生做法。复用该做法：在现有Table scroll div添加一个原生可聚焦region，以中英新键artifact.table.reading_region和原payload.title命名；焦点可见样式与现有Notebook同一outline规则并列。只增加一个正文停靠点，Tab仍进入原列头，Shift+Tab仍返回筛选，方向/Home/End/Page键全部交给浏览器，无新事件监听、宿主分支、读屏消息、数据副本或状态。

影响面是唯一TableArtifact（原生、Inspector、ResourceTextPreview独立/嵌入全部调用）、共享样式、中英语言资源、07-panel公开阅读合同。原标题保留模型/文件身份，不翻译原值；前缀随当前语言。Source/Find、原payload/类型/排序过滤分页/导出/持久阅读状态/Provider声明请求和执行恢复不改；不涉及接口/路由/配置/数据库格式，迁移不适用。无本批可证死代码或无关清理。未出现调度/终态异常，不能扩大或规避共享机制审计要求。

风险为额外Tab步、焦点边框被overflow裁切、嵌入/展开所有者差异、两语言切换。候选必须新空库/真实模型任务及新正式Node构建；本人在原生与原件表分别验证Search→带原标题region→列头的正反Tab、直接区域原生滚动、列头排序保留、Source查找返回、中英名称/焦点边框和原件下载；完整数据checker与两项目Git保持。纯UI改进不增改运行UI测试；类型/构建/docs只是辅助，不能代替这些真实截图。没有运行完整读屏器或所有Task/移动端矩阵时明确排除。

## 实施和候选真实验收

实施只给同一Table scroll容器添加role=region、tabIndex=0及原title/当前语言的名称，焦点outline与现有Notebook共用规则；中英各一键，07-panel补充公开阅读合同。没有新事件监听、模型工具/流程修改、双源或持久状态。原件查找和Source/Table退休实现保持。已检索的Table纯数据/状态测试与CodeMirror EditorState搜索合同不渲染DOM，未运行它们冒充UI验收；未增改运行任何UI测试。一次查询不存在focus.css的只读检索失败已通过实际styles路径和Notebook规则纠正，没有产品故障或绕过检查。

基线数据checker5b9fb2/0，observer31392→108d46/0、源30841→bd3b10/0正常结束，9次准确Sol流200/EOF、7逻辑done；fb1830/0规范消息与388832/0全源一次冻结后，0b0395/0比较9条完整消息、92张表、162文件353921字节及全部目录/Git/trace保持，链2382→2391。成对副本退休、两个原授权文件全字节保持。

候选overlay类型44675→b35820/0，正式Node构建64810→14a9a3/0，446份32417656字节；原复制64883→e885cc/0实际完成后才启动新源，未重现先发依赖命令的准备错误。初次docs996d0b/0。新源56213/Bun45744、57791/ui；本人看见新原图00后放行预检，0af9b2/0核对凭据usable、完整目录projected、实际gpt-6.1-sol streaming和全部446真实HTTP资源。自然桌面截图宽度由基线1898变为候选1291/1319，高度1253；本人未设viewport或操作原生窗口，不做像素对齐或移动端声明。

新北区Work ses_h9RiMYt8Et5Z4Kcw8BU9/prj_hPcxY9O6GlLXcLPSeHYP。本人真实Send同一只读query，模型自然Read三次、发布原生表art_g0VdNmUjK00uULnxtrc0与原件卡art_g0VdNmoy600tpz0ulOPK各一次，正常本次允许、不建持久授权/委托。等待模型自然stop后才做焦点体验，主会话7条完整消息、5工具均completed，不将到达中的权限弹层误认焦点缺陷。

本人逐张查看14张候选原图：02真实Search→Tab到“原标题, table reading area”，有可见正文边框；03方向Right与PageDown直接滚动、04 Home回首行、06 End到原末行，具名正文焦点保持。Shift+Tab回Search、Tab回正文再Tab到原entryId；05 Enter沿既有文本Collator升序显示0a/0b/0c/01，未冒充十六进制数值排序。再反向经过正文与已启用Reset，用Enter恢复01开头原序。排序启用时Reset自然参加Tab顺序，不伪称永远直接跳到Search。

07展开原生作品仍用同一具名区域和完整焦点边界，Esc收回展开而保留正文阅读焦点。08原件Table有其自己的“records.csv：未修改的原始文件, table reading area”，09该区域End/Right读到5至12修订与末列。反向Tab回Search和Source/Table控件，再Left回Source；10真实CAFÉ Ω查找高亮原Café Ω，Esc回只读编辑区，11再切Table/Source后原选区和换行保持。12/13同一结果通过设置切中文，原生/原件各自焦点名称为原title加“表格阅读区域”，原标题/正文保持原文；两种宿主与两语言的边框均本人复核。

候选真实checker59f954/0从原2115字节CSV生成12×7有类型对象，逐项比较完整发布Tool input、持久artifact GET及消息归属、原字符串/换行/tab/长值/整数、真实附件全部字节，北南项目完整Git基线保持。另本人通过原件Download菜单完成实际浏览器下载records (2).csv，3d04a1/0比较原2115字节全部相同；未覆盖、移动或删除Downloads既有文件。此检查器是生产数据/文件合同，不包含UI断言。

候选observer38627→6c8107/0，健康检查后源56213→3328b4/0正常退出；9次准确Sol物理流全部200/EOF、7逻辑done、无重试，成对凭据/目录副本退休且两个原授权文件全字节保持。1a66d7/0规范消息和ba2c8d/0全源一次冻结后，7960de/0独立比较两新源各92表/162文件、基线353921及候选353922字节、18条完整规范消息/所有结构行目录/Git/trace保持，链2382→2400。全部旧新冻结源永久只读。

真实视觉覆盖两种表格、行内/展开、独立阅读焦点及正反Tab、原生滚动、原排序/Reset、原件查找与退休选区、两语言和真实下载。没有运行完整读屏软件、单独Task Inspector、全主题、50行分页边界、重启/调度/并发或移动端矩阵，不能据此泛称全部无障碍/端到端矩阵完成。当前没有新调度或终态异常。

[安全证据包](../../artifacts/2026-12-10-table-keyboard-reading.zip)共47项2923921字节，含基线11张/候选14张本人查看的原始截图、合成原CSV与请求、真实artifact GET、运行/构建/业务/下载/全保护收据及checker；8caa78/0逐成员回读原文件通过。凭据、完整目录、DB、原Provider请求与私有SSE均未入包。只提交四个UI实现/语言文件、当前架构、本文、证据和三索引链接，共十文件；原179用户状态和五共享索引正文由独立结束检查核对。最新fetch、普通merge、完整待推送集合、正常hook/push原句柄及真实远端结果在隔离scratch保留，不将本持续目标标记完成。
