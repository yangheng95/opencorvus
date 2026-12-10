# Markdown表头原文与宽表阅读调查

## Recall

用户要求本人持续分批迭代OpenCorvus直到明确停止：先调查根因和影响并落specs，再实施、可见GUI（Graphical User Interface，图形用户界面）真实页面交互与截图本人复核、聚焦正向检查及获授权的准确openai/gpt-6.1-sol流式真实验收、范围提交、fresh fetch/普通上游merge和正常push。禁止子agent、新聊天、分支/工作树；只操作本人隔离服务的可见应用内浏览器，不操作桌面、文件选择器或用户进程。现有auth.json和完整models.json成对使用、准确模型及不限请求已授权，内容不得进入prompt、日志或提交。

上一批属于progress：dcf7c482交付完整工具结果只读入口，a62411bd修正待推审查发现的负向附件测试，两笔已由独立远端包含关系证明推送。三次真实业务、36次准确Sol完成流、14项历史/文件合同与7项附件合同、11张原始截图已完成；2727条规范消息及所有旧源已正常停止、原句柄join、成对退役和一次冻结，永久只读。不得重开、克隆、复用旧运行项目/数据库或重新冻结；只复用运行器代码和公开合成数据生成方法。上一批随机端口复用触发浏览器偏好恢复，运行器已改为首先进入/ui/?launcher=chat&productPillar=work，预检后只用完整sessionID/sessionKind/directory/experience进入新Work；孤立directory链接不是合法工作区。

本批开始HEAD为ed45ed9de0503dc6cef55a2005efa2e80f811fd9（第20轮重构），当时比upstream多该一个其它已授权提交。完整初始status从opencorvus-table-investigation-start-status.txt复制到唯一私有目录opencorvus-iteration-20261211-markdown-header-identity。markdown.css、TextPart、markdown renderer和07-panel没有未提交差异。保留所有其它修改和原171个用户删除路径；索引只提交HEAD加本批精确链接。

## 已读资料与搜索

重读上一批Recall/最终验证、当前07-panel的原生Markdown内在列宽/CJK（Chinese, Japanese and Korean，中日韩字符）表头/键盘焦点/局部横向滚动、共享StaticTextPart与FileEditorPane预览合同、12月3日snapshot-content-width的真实裁切根因及不得仅凭边缘截图诊断的决策。读取TextPart→StreamingMarkdownPart→MarkdownBlock、Marked table renderer、FileEditorPane完整预览框架、markdown.css及workspace.css相关级联。

全仓搜索table布局、共享选择器、表头大小写、所有md-content实际消费者和现有历史。当前表格原生tabindex=0、max-content和自身overflow-x:auto为唯一实现；消息流默认msg-text，文件预览外框为md-content并嵌套同一StaticTextPart。其它实际md-content消费者为ArchitectPanel、专家团说明、更新日志及工具代码块（后者主要渲染代码，不据此声称有表格）。目标CSS/renderer相关路径没有发现UI（User Interface，用户界面）自动化测试；禁止新增、修改或运行DOM（Document Object Model，文档对象模型）/组件/源码文案/快照/浏览器fixture或像素断言。遵循已读benchmark-debug-template，真实checker、原句柄join和180秒真实无活动诊断；构建/类型/静态检查不能替代人工视觉。

## 实施前根因与影响分析

第一线索是上一批1280×720原始截图中宽表末列表头只显示一部分。现代码与当前架构明确要求内在列宽和表格自身横向滚动，尚未在本批新页实际向右阅读，因此不能将初始视口边缘当作内容丢失或立即强制压列。本批必须真实焦点/键盘滚到末列；若完整可达，则保留该正确策略并记录已验证事实。

第二线索是markdown.css的.md-content thead th声明text-transform:uppercase。直接数据流为真实文件内容→既有共享Markdown renderer（保留原表头文本）→文件预览的md-content祖先→CSS（Cascading Style Sheets，层叠样式表）强制变更可见字母大小写；后面的共用th规则没有取消它。消息流没有该祖先时显示原大小写，因而同一原文在不同现有阅读入口可能不同。iOS、pH、eBay或sourceUserID是原文技术标识，不属于需要界面翻译的控件。新空基线尚需本人实页确认，不能用静态字符串断言冒充已复现。

若实页证实，根因是早期表格装饰规则对作者内容采用大写，而后续共享列宽/焦点改动只承担阅读空间，没有修复该文字变换。最小当前方案删除这一个表头text-transform声明，使所有现有Markdown阅读入口自然保留原字母身份；不新增覆盖层、专用文件样式、表格实现、正文翻译或列宽策略。其它生成的界面标签/代码语言徽标不属于本次原文表头，不全仓删uppercase。

影响覆盖.md-content下所有原生表格，沿现有marked/th/td处理完整文本、对齐、链接/代码、CJK和局部滚动；不改变消息、文件、模型输入、配置、API（Application Programming Interface，应用程序接口）、持久格式、迁移或版本。风险是原先大写外观变化，但作者的大小写身份恢复是明确目的；须实页对照原文件和模型输出，中文/英文界面、普通消息/文件预览、窄桌面文件面板和末列完整可达均本人截图。源控件仍接当前语言，作者内容不随语言改变。

## 共享机制即时横审

调查当前第20轮代码时确认Lock.process旧路径在R1读者持有时，W1排队后取消，会因readers>0提前return而滞留R2；当前ed45已将读者计数限制放到实际等待写者分支，并在唤醒循环逐项重查新写者。不能据标题或单一测试将其降为某个工作流问题。本批立即全仓列出全部生产入口：Bun依赖安装、会话能力事务、Config全局/项目generation与peer/cache锁、Skill引用锁、日志生命周期、ProcessSupervisor及TaskArtifact catalog。

已读显式reserveWrite/cancel所在ProcessSupervisor的任务取消屏障、运行时mandatory门、checkpoint门及全部三类Task spawn读租约；其它生产入口使用只读或不可取消的Lock.read/write。Task mandatory/auxiliary角色按独立key，运行时mandatory门有意共用；需继续核对Task/Mission/Session的正常/终态/重试/重启调用与多项目scope，区分进程内排队和持久化执行事实，再决定是否存在本批需要修复的未完成问题。已有共享修复不重复编写，本批不伪称其由本人实现。横审与聚焦正向检查的实际覆盖另记，未实测分支不称完成端到端。

## 输入、输出与验收计划

1. 正式Node.js构建baseline-ui，全新开发runtime和p/q项目，通过开发/ui既有声明launcher展示可见页面。只复制授权原凭据与完整目录；首张实际截图本人查看后才写入GUI就绪标记，分别验证凭据usable、目录准确模型projected、实际请求gpt-6.1-sol且stream=true。移除本任务无关的ledger MCP（Model Context Protocol，模型上下文协议）夹具绑定，保持全部当前授权预置通用工具，不设host流程路由。
2. 公开输入case-ledger.md含一张八列表、三行原始记录，表头混合CJK及iOS/pH/eBay/sourceUserID，原样金额和交付末列标识；模型调用前保存独立期望。只创建空Work，真实页面Send要求读取该文件并原样输出八列表头、三行完整字符串，不委派、不改文件。独立checker核对实际Read/Provider与规范最终表及文件API完整字节。
3. 本人从真实文件入口打开该Markdown的Source/Preview，对照模型消息与源文件表头，焦点/键盘阅读首尾列，截图复核。先完成新基线与共享机制横审，再按实际结果修正规格；基线正常停止/join/成对退役/一次冻结后才改产品。
4. 若确认大小写问题，新candidate-ui和新空源重复完整预检与真实业务，真实查看原大小写、中文/英文、消息与文件预览、空闲重载、局部向右/向左和末列原标识；原文件保持。纯CSS改动不新增UI自动化或伪造后端单元测试。共享锁审计适用的已有正向合同在可见GUI期间通过正式package运行器执行，明确其局部合同与实际运行覆盖。
5. 类型、正式Node构建、docs:check辅助；两源正常停止、原句柄真实join、成对副本退役且原授权字节相等，一次冻结。旧2727条消息链和新源按schema/行/文件/目录/Git/trace复核，禁止可变源码摘要验收。
6. 预期范围仅markdown.css、07-panel、此记录、去授权原始截图ZIP及三个精确索引共七文件；已有第20轮重构在待推集合中另按完整差异和验证记录审查。实际需要的后续修正先追加根因/影响，再实施并单独范围提交。每次push前fresh fetch、普通merge、完整待推审查与必要验证，正常hooks，不创建分支、Release、tag或PR（Pull Request，拉取请求）。

实施前状态：产品没有修改；上述可见症状、新基线、共享机制剩余覆盖和候选均待实际证据，不能倒填通过记录。

## 新基线准备与后端证据

Node构建22919原句柄实际join 0/dfae86，1分36秒；新空源2068由原14343句柄持有。首先通过helper生成声明的无目录launcher，在新可见tab29查看visible-ready.png后才开放预检；界面仅有本轮p/q，没有重用旧项目偏好。准确Sol凭据usable、完整catalog projected、实际模型/stream分别验证，真实页面Send提交原文表格任务。产品样式仍未修改。

共享锁及原生checkpoint合同18611原句柄实际join 0/fe2c66：6项当前共享锁/代理/UTF-8（8-bit Unicode Transformation Format，8位统一字符编码转换格式）合同29断言，以及mandatory/auxiliary两角色的4项实际native进程合同14断言，共10项43断言。后者通过正式Task绑定、两个真实临时项目和真实命令检查checkpoint完成及原错误收尾、同Task后续准入和其它Task输出，不用模型自述代替。旧16个最近源保护13017原句柄实际join 0/1a98f2，2727条保护链全schema/行/文件/目录/Git/trace相等。初始docs:check 281d90实际0。

基线规范最终表已保持全部八表头及三行原字符串。第一次独立checker在比较源字节时失败：新夹具由Windows Python write_text默认写入CRLF（Carriage Return and Line Feed，回车换行），而JSON（JavaScript Object Notation，JavaScript对象表示法）中的逻辑source保留LF（Line Feed，换行），错误地把逻辑文本编码当作原件。真实项目文件尚未被模型修改。已将checker改为对照调用前生成的原始business-seed文件全字节，另外按原期望逐行核对语义；文件API也与真实输入的原编码/换行逐字相等，不从执行后的项目文件重算答案。原失败baseline-business记录保留，对同一规范捕获重跑baseline-business-corrected，不重跑模型或改产品来迎合检查。

## 实施前实页结论

baseline-business-corrected f8b1f0实际0：八表头、三行全部字符串、原源字节、真实Read结果、实际下游准确模型请求、file/content及原件下载全部核对通过。本人点击并聚焦真实消息table，首次截图中末列在视口之外；真实Right操作出现焦点边界并移动本表格，再连续向右键可看到完整末列表头及三个DELIVERED原标识。另从真实source-file入口打开同一case-ledger.md，文件预览的本地横向滚动亦能到完整末列。故初始边缘裁切是当前正确的局部阅读策略，不是内容丢失，不修改内在宽度、CJK表头或强压列。

大小写缺陷已由三个实际位置共同复现：消息表头显示iOS SKU/pH/eBay reference/sourceUserID；同一文件Source视图原文保持相同字母身份；文件Preview却显示IOS SKU/PH/EBAY REFERENCE及第2105行AMOUNT原文，表格正文的iOS/eBay仍保持原文。对应visible-message-table-initial、visible-message-table-keyboard-right、visible-message-table-last-column、visible-file-preview-uppercase、visible-original-source-case、visible-file-preview-last-column原始PNG（Portable Network Graphics，便携式网络图形）均本人查看。直接触发与CSS级联一致，原文件/API/模型输出未变，修复只删除.md-content thead th的uppercase声明。当时仍未改产品。

共享机制横审补齐全部生产调用：Config全局generation/peer/source-cache与按目录的runtime transition、Bun安装、日志、会话/Skill引用及TaskArtifact catalog没有显式排队写者取消入口；可取消写者集中在ProcessSupervisor，三类Task spawn共用同一读租约函数，取消屏障和checkpoint覆盖mandatory/auxiliary，运行时mandatory门有意跨任务共用。任务key为Task ID+角色，catalog为projectID+taskID；项目目录锁使用规范目录。Task API终态在物理停止与同一写租约下提交，Git checkpoint沿同一屏障；Session执行身份沿正式Session lineage和Task binding，Task内的Mission子执行不另建队列，普通会话Host进程走显式Host facade。

重试/重启没有第二套持久排队：Lock Map只存在于当前进程；持久恢复仍以session_prompt_owner、Task process binding、正式process occurrence及generation事实判断死亡/接管，不能把旧内存锁当执行恢复真源。既有2727条持久消息/全部表和文件已逐项保护，本批10项checker证明共享取消/新写者公平性、真实Task两角色串行与多项目并行、回调错误后的合法后续命令；新Sol业务另外覆盖真实Work Session正常路径。以上认定为共享Lock机制问题及现有统一修复，不降级为单用例，不重复编写修复或新增调度状态。没有宣称本批执行了完整Mission重启/取消端到端矩阵；该部分依据现有生产调用和持久公开契约审计，覆盖边界明确。

## 基线退役与实施

baseline原14343句柄实际join 0/f03457，5个准确Sol物理流完成、3个logical done、0 failed/aborted/retry；成对副本退役，原auth/models全字节相等。一次冻结226531实际0，93表、158文件、333 trace及5规范消息；随后baseline-preservation cd2b07实际0。本人已关闭基线tab29，保留新可见空tab30待候选，不重开冻结源。

重新确认markdown.css与07-panel没有其它未提交差异后，删除唯一表头uppercase声明，并在07-panel当前原生表格合同补充作者大小写保持；产品差异仅CSS删除一行、架构增加两行。没有改变列宽、焦点、原生滚动、模型输入、原文件、参数或持久数据。当前候选构建/类型正在原句柄运行，尚未完成候选视觉复核，不提前宣称通过。

候选Node构建41294原句柄实际join 0/9bbd59，1分22秒；界面类型8772实际join 0/9c7ae2。新空源43656由原65398句柄持有，在可见tab30首先打开声明launcher并查看原始visible-ready.png后才进入预检，准确Sol凭据/完整目录/实际流式模型通过。新Work与本轮p的完整身份一致，第二次同一业务已由原生Send提交；当前尚未完成候选表头/末列/中英文/重载的视觉结论。

## 候选真实结果与人工视觉

candidate-business 25f506实际0：八个表头、三行24个原字符串、真实Read至实际Provider后续请求、完整file/content与原件下载全部与调用前输入相同。本人聚焦消息table并用原生向右键到完整末列，原确认标识和可见焦点边界保持；从真实source-file入口打开同一文件，Preview显示iOS SKU/pH/eBay reference，源文件视图的原文一致。文件table自身的向右滚动展示两个amount原文表头和三行完整末列；向左键返回技术字段处可见sourceUserID原大小写。所有截图逐张本人查看，未使用DOM或CSS文案断言替代。

真实Appearance控件切换简体中文，Source/Preview及文件操作控件已本地化，作者表头/标识/金额仍保留原文。空闲reload后重新从相同持久来源打开case-ledger.md，文件预览首部仍为iOS SKU/pH；本地向右滚动后完整末列表头、三条DELIVERED标识和原金额均可读。对应visible-file-preview-case-en、visible-file-technical-headers-en、visible-file-last-column-en、visible-original-source-en、visible-file-preview-case-zh、visible-reloaded-file-case-zh及visible-reloaded-last-column-zh均已查看。visible-file-mid-headers-en实际是带焦点的左侧iOS/pH/eBay区域，不以文件名冒称sourceUserID区域；技术字段由另张真实截图证明。

候选尚待原输入最终保护、正常停止/join、成对退役、一次冻结及Git范围交付；不提前写成全部完成。

## 最终输入保护、退役与证据归档

candidate-post-visual-input 710ac5实际0：全部真实页面操作后，原case-ledger.md仍与调用前545字节原始种子及file/content响应相同。候选正常请求停止后，原65398句柄实际join 0/723640；准确模型五个物理流全部完成，三个logical均done，没有failed/aborted/retry，成对授权副本已退役、原auth/models全字节保持。record-source-join已记录实际句柄和完成chunk。

candidate-freeze、candidate-preservation与previous-final-preservation的持久回执均exitCode=0；一次候选冻结包含93表、158文件、337条trace、5条规范消息。旧16个最近源仍保持原schema、全部行/文件/目录/Git/trace，既有2727条保护链不变；加上本批基线5和候选5，共2737条。冻结后不再访问或重启任何旧页面、运行器或数据库源。

去授权产物为[Markdown表头原文验收ZIP](../../artifacts/2026-12-11-markdown-header-identity-review.zip)，包含13张本人已查看的原始1280×720 PNG、对应准确描述和review.json。打包器额外只读核对两源实际及冻结case-ledger.md均等于调用前种子、原始PNG归档字节相同；该身份核对不能替代上述真实功能/视觉验收。归档不包含凭据、模型目录、数据库、完整私有Provider请求或私有trace。辅助检查、正常Git提交及上游同步的实际结果在交付阶段另记。

最终docs:check实际0。交付范围为上述CSS、当前07-panel、本记录、原始截图ZIP及三个精确索引链接共七文件。提交保留原171个用户删除路径和其它并行修改；push前必须重新fetch、普通合并并检查完整待推集合，正常hook与独立远端包含关系的结果保留在私有交付回执，并由最终答复据实报告。
