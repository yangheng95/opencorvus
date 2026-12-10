# 工具完整原件的只读入口

## Recall

用户持续要求本人迭代OpenCorvus：调查根因与影响、先落specs、实施、可见GUI（Graphical User Interface，图形用户界面）真实页面交互和截图本人复核、聚焦正向检查、获授权的准确openai/gpt-6.1-sol全流式端到端验收、范围提交、普通上游合并及正常推送，然后下一批，直到明确停止。禁止子agent、新聊天、分支或工作树。只操作本人隔离开发服务的可见应用内浏览器，不操作桌面、系统文件选择器或用户进程。现有auth.json和整个models.json成对使用、准确模型及不限请求已授权，内容不能进入提示、日志或提交。

用户纠正的工具压缩指DeepSeek Harness式模型历史压缩。f065f4877已经交付统一策略、不可变回执、数据保留迁移、压力重新计量及必要流式摘要；8866044b已经交付工具卡首次接受时真实字符量披露。二者已推送，本批不重做或回退算法。上一批三次真实业务和13项正向合同完成；一次真实ECONNRESET保留并正常重试，不能声称零物理失败。所有旧源已正常停止、原句柄join、成对副本退役及一次冻结，2693条规范消息保护链永久只读，不重开、克隆、覆盖或重新冻结旧源。只复用运行器代码和公开合成ledger生成器。

本轮开始HEAD为09d27b978，上游差集当时为空；调查中并行工作已进入902c38116。完整起始状态保存私有opencorvus-next-start-status.txt，随后复制到本轮唯一私有目录opencorvus-iteration-20261211-tool-original-navigation。目标InlineToolPart、英中语言文件、06-provider没有未提交差异。其他聊天的改动与171条用户原删除集合保持；公共索引提交以HEAD加本轮精确链接构造，不暂存别人修改。

## 已读资料与全仓搜索

重读AGENTS、上一批Recall和最终验收、当前06-provider历史压缩及07-panel只读source-content/原件下载契约；读取InlineToolPart的持久Part懒加载、两处公共调用、ToolPayload、FilePart现有只读入口、SourceParts、file-workbench导航与保留未保存稿机制、FileEditorPane加载/只读/下载、File.readSource、PromotionJournal.resolveSourcePath及普通文件读取。读取Truncate.output的保存、权限及清理引用、Tool.define、SessionLoop外部工具和prompt-profile-resolver相同包装入口、compaction-evidence-reader原件定位。

全仓搜索outputPath定义/赋值/消费者、metadata.truncated、openSourceFileEditor、source-content、同语义工具结果入口与已有决策。当前生产工具包装均将保存原件路径发布为metadata.outputPath，读取器按truncated=true与非空路径消费；浏览器预览/设计输出的同名局部变量不是工具历史契约。overlay没有outputPath消费者。InlineToolPart相关UI（User Interface，用户界面）测试路径搜索为空；不扩展扫描无关UI测试，不新增或运行UI自动化。现有file-source-content及tool-context-pruning为后端正向合同。遵循已读benchmark-debug-template，实际checker、180秒真实无活动诊断、原句柄join、原始截图本人查看。

## 实施前根因与影响分析

可观察现象：上一批本人查看的真实工具卡有原件绝对路径文本，展开全文展示的是规范Tool Part里的生产预览，完整约835KB原件由模型Read和独立字节对照证实；不能把展开预览说成网页打开整个原件。本批新空基线仍需真实确认。

直接触发：长工具输出经过现有Truncate.output保存全量文件并返回有界预览，后续历史再按既有策略压缩。InlineToolPart在bodyReady后显示原预览和历史回执，但不消费保存路径，因此用户需自己复制路径或等模型产生来源引用才能阅读完整文件。

根因是已有生产结果定位事实没有连到既有只读文件工作台。旧路径只完成模型分页恢复和原预览披露，没有提供用户直接查看原件的动作。不是压缩阈值、原件丢失、凭据、模型目录或生产预览长度错误，禁止再次增加出口限长。

相关公共契约：metadata.truncated=true与outputPath来自完成的持久工具结果，必须等懒加载成功再读取；不能从显示正文、模型文本或文件名猜路径。Chat/Work/Task/Mission共用同一InlineToolPart；源身份使用selectedConversationDirectory而非当前工作区目录。openSourceFileEditor复用当前API（Application Programming Interface，应用程序接口）authority、未保存稿导航决定和只读absolute source模式；后端仍使用现有项目上下文、普通文件读权限和已提交项目迁移回执解析。这里没有增加模型执行授权、跨项目搜索或新接口。完整原件保留沿当前持久引用清理机制，不新建文件、附件、影子状态或保留期。

方案：仅在完成结果明确truncated=true、路径为非空字符串且所选会话目录有效时显示“查看完整工具结果”/“Open complete tool result”。点击准确路径进入现有只读工作台，路径保留真实值；按钮等待/保留稿状态及错误反馈使用既有组件和现有语言键。打开失败依当前工作台明确显示真实错误，不增加后备读取。该动作对所有已有保存原件的结果通用，不依赖历史是否已压缩；未保存文件的短结果仍通过原ToolPayload阅读，不另造物化文件。

数据/接口/持久格式/配置/模型调用/调度均不改变，无迁移及版本发布。本轮没有观察到调度、队列、恢复或终态异常；不修改这些机制。风险是大文本阅读成本、源已被外部删除、切换会话/authority和未保存稿导航。复用既有完整文本只读加载、错误/Retry、authority和导航机制，真实页面复核完整首尾与只读状态。范围内未发现需清理的死代码，不做无关重构。

## 输入、输出与验收计划

1. 新baseline-ui由正式Node.js构建，通过全新开发服务/ui提供；新空runtime及两个独立项目，不复制任何旧实际源。首次模型预检在本人查看可见页面并保存原始截图后启动。分别证明凭据可用、完整目录准确模型已投影、实际请求gpt-6.1-sol且stream=true。
2. 通过真实Work设置绑定公开合成ledger连接，全部预置通用工具保持可用，不用host路由或模型白名单教流程。业务必须通过真实页面Send：三地区各2105行，核对第1/1053/2105行id和amount原字符串。先保存独立整数分oracle。基线确认原件路径和预览实际入口，截图本人查看，再正常停止/join/成对退役/一次冻结后修改产品。
3. 新candidate-ui与新空源重新走同一预检、真实绑定和业务。本人点击完成工具原件按钮，在现有只读工作台查看完整首部、原件末行及行数，分别打开不同地区以证明准确定位；中英文、空闲重载后再打开，截图本人复核。使用原生页面搜索/定位控件，不能用DOM（Document Object Model，文档对象模型）或源码文案断言代替视觉。
4. 独立后端checker核对三份完整原件等于真实MCP（Model Context Protocol，模型上下文协议）输入、真实回执与实际下游Provider投影、预算压力前后和最终业务表。候选继续一个原件抽样任务，核对第7/2050/2105行，保留真实错误并调查，不用模型自述宣称成功。
5. 可见GUI保持期间运行现有聚焦后端正向合同与所需类型/文档检查；两次正式Node构建。禁止UI自动化测试。候选正常停止、原句柄join、退役、一冻；全部新源与2693旧消息保护链按schema/行/文件/目录/Git/trace复核。
6. 范围为组件、两语言文件、06-provider短契约、本记录、去授权公开原始截图ZIP与三个精确索引链接。审查完整差异，范围提交；每次正常push前fresh fetch、普通merge及完整待推集合检查，正常hooks，不创建Release、tag或PR（Pull Request，拉取请求）。

实施前状态：根因和方案已落盘，产品尚未修改，新的基线及候选尚未启动。截图不同于分析时先修正规格，不能倒填通过记录。

## 基线进度

正式Node基线构建22101已实际join为0/9e6619，构建1分36秒；初始文档检查0/bc4dab。新空源49504由原句柄10709持有，页面http://127.0.0.1:62030/ui/在新可见tab27打开，本人查看visible-ready.png后才写入GUI就绪标记，未操作任何旧页面或源。当前实际桌面视口1280×720，不覆写用户尺寸。聚焦后端合同14541已实际join为0/1a1160：13项历史压缩与1项精确绝对来源文件，共14项、26断言通过；没有新增或运行UI自动化。产品仍未修改，准确模型预检与真实业务尚待完成。

旧14个最近源保护99910实际join为0/3f97e4，加此前2479条保护链合计2693条规范消息，全schema/行/文件/目录/Git/trace保持。新准确预检凭据usable、目录projected、实际gpt-6.1-sol/stream=true分别完成；仅创建空Work，真实Settings中勾选ledger连接，44个预置通用工具保持；用户业务由原生Send提交。本人展开工具组并查看visible-saved-original-path.png，纯文本完整保存路径与预览尾段同屏，现有操作为Expand/Copy，没有另造测试按钮。真实压力76630→58172与70245→61015，三个原结果21970→5159的回执已出现，模型仍在正常Read继续；最终业务、原件HTTP（Hypertext Transfer Protocol，超文本传输协议）读取及源退役尚待完成，不先修改产品。

基线三地区业务checker 7c8fdf实际0，九处id/amount原文和2105行数一致；三份原件逐字节等于真实MCP输入，三条21970→5159回执与真实下游Provider投影、持久回执及预算事件相同。原件接口checker 033a89实际0，三个现有source-content HTTP200均返回完整文本且为现有只读内容合同，scope=source下载HTTP200完整字节及原文件名一致；这些是实际后端接口证据，不能冒充页面打开文件。本人查看visible-business-completed.png最终表，再关闭基线tab27，另建可见空tab28用于候选，没有重开旧页面。

baseline原10709句柄实际join 0/e99ea9，18次准确Sol物理流全部完成，16个logical done、0 failed/aborted/retry；成对副本退役、原auth/models全字节相等。一次冻结98f011实际0，93表、161文件、435 trace、18规范消息。重新确认四个目标文件没有并行未提交差异后才实施：唯一InlineToolPart在完成的持久metadata有效时提供只读按钮；使用所选会话目录、当前authority、原有保留稿导航、busy和错误反馈，路径字符串保持原值。新增一个英中键及06-provider短契约；当前尚未获得候选页面视觉结果，不提前宣称入口已验收。

## 候选启动目录调查与运行器纠正

候选正式Node构建66080实际join 0/e952bf，1分30秒；界面类型60437实际join 0/b37769。私有join记录初次填入了错误的回执编号，已在启动候选前按真实返回e952bf精确修正，真实退出码始终为0，没有伪造构建通过。baseline冻结后复核85d079实际0。

新候选44896由原句柄9682持有，服务随机选择50771。可见tab28首次裸/ui首页恢复到旧基线runner-25604-5On3An的p；立即停在GUI预检标记之前调查，没有发送业务。新源实际DB有本轮p/q及该恢复项目三条project记录，message=0、requests=0。只读核对旧运行器元数据证明旧基线地址也为127.0.0.1:50771/ui；源码settings.load沿browser settings记录恢复savedDirectory，ensureDefaultDirectory明确优先保存目录。这是随机origin（地址源）复用与运行器首地址缺少项目范围共同触发的正常偏好恢复，不是数据库克隆、模型串项或调度异常。

立即重跑该旧基线全部schema/行/文件/目录/Git/trace保护，b76510实际0，20条规范消息及冻结事实完全相同；未重开其服务或覆盖原件。保留新候选中的真实项目注册记录，不删除来伪装干净。最初运行器修正只追加directory参数，真实页面明确返回WorkspaceLocationError/Session location requires sessionID；该误用和原始错误截图保留，不能称目录纠正成功。重读workspace-location完整合同、init恢复顺序和main导航owner后，通过真实“New chat”进入产品自己生成的/ui/?launcher=chat&productPillar=work，无目录启动页截图已本人查看且错误已清除。helper同步替换为该唯一当前入口；只有随后现有完整Work链接携带sessionID/sessionKind/directory/experience，不能用孤立directory构造伪工作区。

当前候选沿原进程、零消息/零请求进入声明的无目录启动页，重新截图后才开放GUI就绪标记；不清空浏览器偏好、不另起源绕过问题。所有后续新批次首先进入此明确launcher再使用精确Work身份，禁止裸/ui恢复旧测试目录。初始错误target和截图保留为被拒绝的实际证据，不覆盖为成功产物。

候选预检现已完成：credential usable、完整catalog projected、实际gpt-6.1-sol/stream=true。真实设置页明确显示当前p属于runner-44896-xulQRp，ledger勾选后同一新Work经原生Send提交首轮三地区任务；没有向旧项目提交任何业务或修改其设置。当前产品未再修改，等待真实原件入口及完成结果复核。

## 候选真实交互与独立业务核对

本人从真实完成north工具卡点击英文按钮，现有文件工作台打开准确保存路径，首行NORTH-000001/1.37及Read only已截图查看；原生Ctrl+End显示第2105行NORTH-002105/2883.85。历史压缩通知出现后再次点击同一原件，按钮、21970→5159通知与完整末行同屏，既有阅读位置保持。再点south卡准确切换另一个原件，首部身份经实际阅读区核对，Ctrl+End截图显示第2105行SOUTH-002105/6125.55及只读。未扩大生产预览或增加文件副本。

候选首轮独立checker 61a10f实际0，三地区各2105行及九处id/amount原文通过；完整原件source-content及scope=source下载checker c88913实际0，三份全量文本/字节分别835874/836302/835950与真实MCP输入相等。候选真实首轮有单次Read以及一次9个只读RPC（Remote Procedure Call，远程过程调用）的run_script批量读取；不是子agent或伪造工具消息。本人查看visible-business-completed-en.png最终表。

通过真实Appearance控件切到简体中文，首轮已stop后空闲reload，同一持久工具卡重新加载完成。点击east的“查看完整工具结果”打开准确第三原件，中文通知、按钮、只读、首行EAST-000001/15.13及Ctrl+End第2105行EAST-002105/31848.65均已原始截图本人查看。该重载沿完整Work身份，没有裸首页恢复。所有产品改动仍为原三处界面源码，没有增加UI自动化。

第二轮由真实页面Send核对原件第7/2050/2105行，独立业务checker 94c1fc实际0；九条最终id/amount原文及地区/行号排序已在visible-follow-up-completed-zh.png本人查看。读取事实checker bd7b88实际0：模型实际选择两次完成run_script、各9个真实Read RPC；第一次返回九个完整Read响应，第二次再次读取并提取紧凑字段，均保留为真实规范结果，不把重复读取叫失败或调度异常。checker按这次实际生产工具结果核对准确<path>、offset/lines/totalLines及完整源行，并与独立原件一致；不能强迫它改走单次Read来迎合旧checker。

真实后续压力69776→66528先压缩两个历史script结果；后一步67090>66560仍需摘要，真实RetainCompactionUserText与ReadCompactionEvidence完成、流式摘要发布，主工作自动继续为54251并生成最终九行表。三份ledger原结果的首次回执与首轮深度相等，原始Part保持。当前候选尚待正常停止/join、退役和一次冻结，不能先宣称全部交付完毕。

## 最终验证与交付范围

candidate原9682句柄实际join 0/ca8e1c，18个准确Sol物理流全部完成，13个logical done、0 failed/aborted/retry，成对副本退役、原auth/models全字节相等。一次冻结c84eef实际0，93表、161文件、430 trace及16规范消息；冻结后复核18280实际join 0/9d9942。旧14源最终保护74383实际join 0/833a56，2693条旧消息全schema/行/文件/目录/Git/trace仍相等，包含复用origin所涉及的旧源，未重开、克隆或重新冻结。加本批baseline18与candidate16，累计2727条规范消息保护链。

本批共两源36个准确openai/gpt-6.1-sol完成流，所有实际请求stream=true；三次真实业务共27处记录及各自id/amount字段独立核对通过。本批没有物理传输失败，不据此改写旧批保留的ECONNRESET事实。14项现有后端正向合同/26断言、界面类型、两次正式Node构建及真实原件读取/下载均通过。没有新增、修改或运行UI自动化；人工查看了真实按钮、三地区准确首尾、只读、英中及空闲重载。

[11张原始截图与公开核对事实](../../artifacts/2026-12-11-tool-original-navigation-review.zip)同时保留产品改进、启动目录恢复、被拒绝的错误链接及正确launcher。ZIP保留原PNG字节，review.json记录真实Provider/业务/预算/原件/读取证据；未收录凭据、模型目录、数据库、完整Provider请求或私有trace。打包检查只核对不可变产物身份，不作为视觉或功能验收替代。1280×720下首轮宽表末列表头有水平溢出，值已本人查看及独立核对；这是既有通用表格布局，本批未扩大为无分析的顺带重构。外部删除保存文件时沿现有读取错误/Retry，原件查看不是新建的不可变附件快照。

范围仍为四个源码/契约文件、本记录、公开ZIP及三个精确索引，共九文件，无迁移、配置变更、模型工具路由或版本发布。最终docs:check、范围提交、fresh fetch/普通merge、完整待推集合、正常hooks和远端包含关系以本批实际Git回执为准；其他工作区修改和171个用户原删除路径保留。

## 待推集合审查：正向附件验收修正（实施前）

本批九文件已形成dcf7c4828a67438f757c6bbf02bd209da859df6f，正常提交hook通过。fresh fetch/普通merge后，完整待推集合另有85ff5ea4d132994e208ee72104cdc3e30a2d04fb（已授权的持续减法与稳定性重构第19轮）。已读取其Recall、根因、24项聚焦检查/全类型/8项健康检查记录及完整32文件差异；生命周期相关改动仅取消内部导出，没有调度行为修改，不能据文件名认定调度故障。生产修复覆盖附件名称/媒体类型/直接子文件边界、日志0行与stat清理竞争、空命令及Git死参数。与本批四源码/契约文件没有重叠。

审查直接发现新增round19-attachment-log-process-git.test.ts的一段循环仅对多种输入断言toBeUndefined，违反本仓库不得保留负向核心断言的硬约束；其弱validPath/toBeDefined也没有证明真实附件内容可恢复。旧检查聚焦路径拒绝，没有承担已保存原件成功读回的完整事实。目标测试文件目前无未提交改动，因此本次只替换这一段为实际AttachmentStore.write→nameFromUrl→resolveAbsolute→fs.readFile的正向闭环，核对规范文件名与已知完整字节，删除原负向矩阵。生产解析、权限、数据、配置、UI、其它测试及第19轮其它32文件保持。该变化是待推审查所必需的验收修正，不新增产品能力，不增加UI自动化或模型请求。

先完成这一实施前分析再编辑该精确测试，随后通过当前正式package测试运行器仅重跑该文件的7项合同，更新本节实际结果并创建单独两文件范围提交。原九文件功能提交与36次Sol真实任务、11张原始截图证据保持，不把后端测试当网页验收。再次fresh fetch/普通merge、完整待推集合及正常hooks后才能推送。

验收修正已实施，正式package运行器outgoing-positive-contracts实际0/4b7664，7项当前正向合同通过；规范名称定位并读回已知完整UTF-8字节的闭环成立。原负向矩阵已删除，生产解析和文件边界保持。此修正作为第二个独立两文件提交（精确测试与本记录），不混入原九文件功能提交；第19轮其它改动只纳入待推审查，不伪称由本批实现。
