# 工具历史压缩后的原始复制保真调查

## Recall

用户要求本人持续按批次迭代OpenCorvus，不使用子agent、额外聊天、分支或工作树。最新纠正要求调查DeepSeek Harness（智能体运行框架）工具结果压缩；对应确定性历史剪枝已由f065f4877交付，不重复扩展出口截断或原文恢复工具。上一批dbb307a6d保留MCP（Model Context Protocol，模型上下文协议）错误事实，62项后端正向合同、三项真实Sol任务和八张截图已验收并正常推送。当前未发现历史剪枝算法缺陷；本批限定调查工具卡原始复制与规范原件的保真。

先完整根因和影响分析并落本规格，再修改产品。准确openai/gpt-6.1-sol、现有auth.json与完整models.json成对使用、不限流式请求已获授权，内容不进入提示、日志、规格或提交。仅操作本人隔离服务的用户可见GUI（Graphical User Interface，图形用户界面）应用内浏览器，原生页面交互、原始截图和本人视觉复核；不操作Windows桌面、用户窗口或文件选择器，不新增、修改、运行UI（User Interface，用户界面）自动化测试。

起始HEAD/status及候选文件零差异保存在私有opencorvus-iteration-20261211-tool-original-copy-fidelity。共享其它改动及原171个用户删除路径均保留。最新保护链来自上一批delivery-protected-manifest.json：29个数据库源和一个文件型初始化失败档案，2862条规范消息，永久只读，不重开、克隆、重新冻结；只复用辅助代码。本批基线/候选分别新空运行态、新公开输入，正常停止、原句柄实际join、授权副本成对退役和原字节核对、一次冻结。

沿已读benchmark-debug-template技能，活动超时按真实无活动180秒诊断，观察超时不重开。尚无本批业务/截图结果，不提前宣称修复或验收。恢复后先重读本Recall及最新真实回执。

当前恢复点：产品两处修复与全部本批真实验收已完成，Git提交/上游合并/push尚未完成。InlineToolPart规范原件/可读投影分离；ToolPayload普通JSON字符串和inline chips解析后清理ANSI；Raw/Copy保持同一canonical value，07-panel同步。28项后端正向合同78断言通过，最后产品后的Node原18498已join 0/241f3e、类型原93307已join 0/8cc04b，docs预检3f73e9/0。三新源均正常退出、原句柄实际join、授权副本成对退役且原授权字节相等、一次冻结：baseline原82319→b122ff/0，18流/11逻辑done/14消息；candidate原95995→4b606e/0，21流/13逻辑done/17消息；final原21051→79d82e/0，9流/7逻辑done/9消息。总48准确Sol流、31逻辑全done、6项真实业务。全部32数据库源+1初始化失败文件档案保护2902消息，永久只读，不重开/克隆/重冻。tab42/43/44已关闭，tab45为可见空白页，无浏览器活动或接管待办。候选两业务checker947f43/0、中文空闲重载三复制原件一致；候选Bash真缺口保留后已修。最终checker2128d2/0，真实A/JSON/Bash规范复制12991/296/115字节完全相等，另Raw JSON296字节亦相等；普通/多行/inline数组/0/false/null/空字符串及Bash可读截图本人逐张查看。final freeze111b17/0，最终93表/157文件/223trace/9消息。公开ZIP813292字节，12张未改动原始JPEG+7份公开源/真实剪贴板数据+review.json，导出逐字节一致；根/月/产物索引已更新。最后全保护原41649仍待实际join；更新交付段/文档、仅stage本人8范围文件（共享索引须只stage本条新增链接，保留其它脏差异）、清晰commit、fresh fetch普通上游merge、全待推集合审查/必要验证、正常push及独立远端包含关系为下一步。

## 已读资料与全仓搜索

已读当前06-provider历史剪枝、原件和错误事实合同；tool-context-pruning.ts/store、Message.toModelProjection、loop压力重计量、compaction元数据与精确证据reader；ToolPayload.tsx、InlineToolPart.tsx、tool-part.ts持久读取与不可变状态验证、clipboard.ts统一宿主写入及clipboard-copy.ts反馈；tool-payload-format.ts、现有英文和简体中文原始/可读/复制标签。搜索readToolPart、persistedPart、contextPruning、readableText、raw_payload、copy_payload、stripAnsi、相关定义和使用位置。

排除初始猜测：ToolPayload复制props.value；InlineToolPart先读完整持久Tool状态，contextPruning说明取实时props，不复制历史剪枝的5159字符视图。新结构化披露亦保留同一value，无需修改。当前没有调度、队列、唤醒、恢复、并发或终态异常；如出现立即横审全部生产入口、Task/Mission/Session执行轮次、正常/终态、重试/重启、串并行和多项目，不能按模型自述降级。

## 现象、直接触发、根因及影响

待真实确认：规范工具输出含ANSI（American National Standards Institute，终端控制序列）颜色字符，工具卡复制或切换原始内容时得到已删除控制字符的文本。直接触发为InlineToolPart.output()先stripAnsi(state().output)，随后该显示投影作为ToolPayload.value；后者原始视图和唯一复制动作都读此值，无法恢复规范原件。旧披露解决完整持久读取、JSON可读树及原始切换，但未区分原始正文与ANSI显示投影，因而未根治此保真缺口。真实浏览器剪贴板/粘贴是否保留这些字符、服务入口是否另外规范化，尚未知，以基线事实验证。

影响面为该组件的普通完成Tool正文及Bash/skill可读包装。应保留当前屏幕去控制字符、Bash去协议包装、skill解包、MCP身份与JSON展示行为；原始值供现有Raw/复制，显示投影供现有readableText，不引入第二复制器或平行状态。错误/运行中日志当前为明确显示投影而非本批已声称的原始完成结果，先排除扩大范围；代码块、导出器及生产原件文件入口维持其独立已声明语义，不无关清理。若真实基线不能确认缺口，不改产品。

不修改历史剪枝策略/receipt、模型请求、工具权限、配置、API（Application Programming Interface，应用程序接口）或数据库持久格式；无需迁移、版本更新和发布。无凭据、目录、私有请求或数据库进入提交。UI改动不写源码文案/DOM/组件/快照测试；既有相关核心后端正向合同只验证真实剪枝和MCP投影，不冒充视觉验收。

## 输入、验收与实施计划

1. 重新编写四份公开报告，每份64行、12991 UTF-8字节、12671 Unicode码点、132个真实ANSI转义字符，带独立随机receiptID。真实MCP HTTP工具逐次返回完整报告，不模拟规范Tool消息，不限制/隐藏重试。业务模型读取A/B/C/D并给出准确receiptID和rowCount，项目文件保持真实设置授权后的状态。
2. 官方Node.js构建基线，通过开发模式/ui声明launcher进入可见应用内浏览器，本人看原始截图后放行成对凭据、完整目录、准确Sol流式预检。原生Settings的Work仅配置报告MCP并保留四项默认skill，通用工具直接可用。真实Send业务，核对服务记录、规范Tool、实际Provider请求与压力剪枝回执。
3. 在真实完成工具卡点击复制；用原生浏览器粘贴到同一Work输入，发送带明确核对指令的真实后续任务。checker读取真实持久用户消息，与事先保存的规范报告逐字符对照；基线应准确记录规范原件/显示投影差异及实际转义数。此比较验证具体不可变工具原件经过真实剪贴板的数据完整性，非可变源码摘要验收。截图本人复核卡片、复制反馈及任务结果。
4. 若确认，以现有ToolPayload的value/readableText分离唯一原始值和显示投影；所有调用点与显示分支核对后实施，重建新候选，再执行相同真实业务和复制粘贴。目标：完整原始值逐字符一致，当前可读页面保持清楚、ANSI不破坏布局；中英文、原始/可读切换、空闲页面重载后复制再核对。历史剪枝后模型视图仍5159、规范原件仍12671码点。
5. 聚焦执行既有剪枝/MCP模型投影正向测试及相应类型、文档检查；不运行UI自动化。正常退役每个新源、原句柄实际join、一次冻结，复核旧保护链。公开归档只收本人已看原始截图与去授权事实；同步根/月/产物索引、docs:check，范围清晰提交、fresh fetch/上游普通merge、完整待推集合审查、正常push和独立远端包含关系。

## 基线已确认与唯一实现决定

官方Node基线原92261已实际join 0/bd66e4，可见tab42的真实空Work截图已本人查看后才放行预检。运行态10924、port61993，准确Sol凭据可用/完整模型目录投影/实际模型/流式均通过。真实Settings配置Work仅report加四项默认skill，调用前项目HEAD/index与预检一致。真实报告A的规范Tool正文逐字符等于事先公开源，12671码点/12991字节/132个ESC；工具卡实际历史receipt为12671→5159。本人原生点击Copy Output、Ctrl+V粘贴并截图查看，再经受支持的浏览器剪贴板只读接口捕获：12398字节/0 ESC，逐字符恰等于源去ANSI显示投影；直接确认根因，不凭源码猜测。四报告任务仍在真实流式摘要中，待结束才Send粘贴后续，不插入并发输入。

实现限定InlineToolPart完成正文：新增originalOutput直接读同一规范state.output；现有output继续作去ANSI显示。既有readableOutputText仍先复用Bash/skill语义投影，普通含ANSI结果则返回显示正文；ToolPayload.value改读originalOutput，现有Raw/复制自动共享完整规范值。没有新复制器、组件状态、翻译或后台模型路径；其它所有display/error/read/code调用维持原显示来源。两份任务输入均为新公开数据，没有引用旧运行源。基线启动时早于awaiting_visible_ui取地址的本地断言、textarea拒绝CRLF setValue均保留，分别等真实状态和使用原生paste继续，未重启或补造成功。

## 观察器误判的排除与更正

本人曾依据旧observe-work仅打印最后一条消息及较早Running截图，误报摘要后未续跑；这是观察不足，不能当产品调度根因。立即横读共享loop的普通/compaction控制/standby/终态、publishCompactionCheckpoint、控制lease、SessionStatus及共享模型流；实际持久事实显示四报告业务assistant在摘要前已stop且有完整四行正确JSON，9个逻辑活动均done，自动compaction控制已amended并consumed，摘要已接受。原prompt owner在standby保留是现有等待唤醒合同，不能据此断言泄漏。重新绑定同一活tab42（未导航/重载）显示当前空闲、唯一Send、无Running；原始idle-with-copied-draft.jpg本人已看。Task/Mission/Session正常入口共用该loop，控制消费/续跑与重试、恢复/串并行隔离并无本次新异常证据；本批仅两个独立项目、业务和预检会话，无Task/Mission执行，未假称覆盖其真实端到端。

修正私有observe-work分开报告已完成Work业务答复与最后维护摘要；不修改调度产品路径。原生粘贴草稿直到确认当前空闲后才点击Send。候选首个构建67029实际join 0/3f2d4b，末尾skill未匹配包装时的ANSI显示分支在其构建期间完善，因此以之后全新candidate-final-ui正式构建为验收来源，不用不确定编译时序充当最终证据。

## 基线收束

两次真实业务均完成：四报告JSON全部正确，原生粘贴A后的真实用户消息与实际剪贴板经现有ChatComposer authoredText.trim合同后逐字符相等；最终Work给出正确receiptID和64。首次checker所有功能断言已通过，仅结果构造处Python变量w被wire循环覆盖而KeyError；纠正后离线读取同一已捕获消息，未重跑模型。随后尝试从关闭源的outbox读非持久status无记录，本人没有伪造数据库事件；改明确引用正常停止前真实session/status响应的原工具回执17d71e（idle）作观察证据。最终完整原件、四次真实远程调用、实际准确模型流、每个模型输出投影及真实粘贴数据合同7ff718/0通过。旧失败回执保留。

基线原82319实际join 0/b122ff，18个物理流全部settled，11逻辑活动全done，0失败/终止/重试；成对副本退役且原授权字节相等。tab42已关闭，47e5bc/0已一次冻结，不得重开、重启或重新冻结。候选正式构建原11904实际join 0/cd6c9d，tab43新空Work已本人查看，随后才放行成对准确模型预检。

## 候选已验证的原件交互

候选预检后经原生Settings绑定Work，仅report及四默认skill；c8412b/0验证配置、项目HEAD/index，随后原生Send四报告。本人在默认可读视图点击Copy Raw Output，并截图readable-copy.jpg；真实浏览器剪贴板读取为12991字节/132 ESC，逐字符等于事先保存的规范A。再切Raw，raw-output.jpg显示真实控制序列；此时卡片已出现12671→5159历史receipt，在Raw模式再点击复制，第二份copied-pruned-raw.txt仍与规范A逐字符相等。917348/0对两份真实复制数据核对。返回Readable并原生Ctrl+V至已准备核对指令的草稿，未提前Send并发输入。没有DOM、组件、截图基线或像素断言；截图均本人实际查看。

候选补充一项影响内的真实Bash任务：用现成Node.js向stdout输出带SGR（Select Graphic Rendition，图形呈现选择）颜色的SHELL_COPY_OK，不写文件。其规范Bash结果保留原执行包装，当前可读视图仍只显示shell正文；在页面点击Copy Raw Output后对照同一真实完成Tool Part逐字符核对。这覆盖修改触及的既有Bash显示分支，不另建UI测试或复制器。先完成既有粘贴业务checker，再发送该任务，避免检查器把不同业务契约混在一起。

候选前两项真实业务947f43/0完整checker通过：四报告真实调用/规范原件/所有实际模型输出/历史receipt均正确，原生粘贴用户消息保留完整ANSI正文（仅既有发送边缘trim），真实Sol答复receiptID/64正确，当前session/status=idle。再原生切Settings→Appearance→简体中文，返回确认空闲后reload同一活页面；回看A原工具卡，复制原始内容：输出显示已复制，中文标签、原历史计量及当前布局已人工看原图chinese-reloaded-copy.jpg。第三份真实剪贴板仍逐字符等于规范A，12991字节/132 ESC。随后仅补充影响内Bash分支任务。

## Bash补测暴露的同源JSON可读显示缺口

真实Bash已经完成且最终正文SHELL_COPY_OK、session/status=idle；规范state.output为115字节，包含JSON字符串形式的stdout及原exit code包装，stdout在该JSON里使用字面\u001b转义。真实页面Copy仍逐字符等于该115字节规范值，复制合同通过。ToolPayload可读JSON解析后stdout成为两个真实ESC，原始截图bash-readable-output.jpg本人确认显示方框+[32m/[0m；因此不把Bash补测包装成全部验收通过。

根因进一步定位为JSON.parse在此前stripAnsi之后执行，转义后的JSON在清理时尚未含ESC；随后PayloadScalar及inline scalar array两条实际渲染分支直接formatScalarToken/字符串渲染，又重新暴露终端控制序列。shellCommandOutput只删除已确认exit-code后缀，没有解析JSON；不修改该共享工具语义。旧路径只处理序列化正文，未覆盖反序列化后叶值。这同样影响其它合法JSON Tool输出，不能仅按Bash名称打补丁。

已全仓搜索ToolPayload调用：InlineToolPart的input/metadata/output/read-note/read-reminder/live-output，以及CardParts第512行规范assistant structured响应。数据/控制流修复只在现有可读JSON叶值渲染边界共用strip-ansi库：普通标量和inline scalar chips应用同一个本地readableScalar；原始模式、value、剪贴板、持久字段、JSON对象键与公共技术身份均保留规范值。多行、空字符串、null/数字/布尔仍沿现有格式分支，清理发生在叶值解码后，不更改可读JSON结构。没有新配置、Schema、API或迁移，不修改模型输入/输出、剪枝、保存文件、Bash exit contract或调度；未发现新的调度异常。当前ToolPayload工作区无其它差异，允许限定修改，不清理其它组件。

补充最终验收：正常退役当前候选、原95995实际join后一次冻结；重新构建最终GUI并启动新的空运行态，绝不重开当前或旧源。真实任务调用一份13KB原A、一个新MCP JSON结果（嵌套字段、多行stdout与inline scalar array包含SGR）、同一Bash命令；截图分别核对可读叶值、Raw/Copy，复制逐字符对应真实规范Part，模型核对三个源字段。此测试覆盖两条JSON渲染分支，仍不新增/修改/运行任何UI自动化测试。最终构建、类型/文档检查及候选再验后才提交推送。

## 最终真实验收、原件与退役

最后源新预检通过后原生Send综合任务，A与JSON两次真实MCP调用、一次真实Bash均completed，六字段最终业务JSON完全匹配事先独立oracle。2128d2/0真实checker核对规范Part、明确MCP事实、实际准确Sol流式请求与五次模型Tool输出对照、源数据和三个真实剪贴板；末尾session/status=idle。A12991字节/132 ESC，JSON296字节，Bash115字节，均逐字符规范原件；Raw JSON再复制296字节亦一致。

本人人工查看final/plain-copy、json-readable、json-array-values、bash-readable-output、json-raw、completed-business等原始截图：普通message显示JSON_COPY_OK、多行LINE_ONE/LINE_TWO完整、标签ARRAY_COPY_OK清晰，0/false/null/空字符串样式与值仍正确；Bash stdout显示SHELL_COPY_OK，stderr空值、exit code0及原命令信息仍可读；Raw JSON仍显示原\u001b转义。没有用DOM/源码文案/组件/快照/像素断言替代UI验收。保留前候选真实可读ANSI失败截图，对应根因已有实际修复，未只写验收记录。

最后原21051实际join 0/79d82e，9物理流全settled、7逻辑活动全done，成对副本退役且原auth/models字节相等；111b17/0一次冻结93表/157文件/223trace/9消息。三源总48物理流、31逻辑done、6真实业务；未发生物理传输失败或逻辑失败/中止/重试，按实际退役回执核对。32数据库源及一文件档案共2902规范消息保护，旧源永远只读。当前没有未修产品调度异常；观察器误判、早期输入/检查器错误的原回执均保留并已纠正，未重开源补造成功。

[12张原始截图、公开输入/真实复制数据及去授权事实](../../artifacts/2026-12-11-tool-original-copy-fidelity-review.zip)已归档，813292字节、20项，导出后逐项字节相等。review.json的流数、逻辑完成、授权退役/原字节、最终答案均独立对照实际回执。未包含凭据、完整模型目录、私有请求、数据库或内部运行地址。未修改历史剪枝算法/策略、模型/工具权限、API/schema/迁移、版本、发布流程或无关UI；Bash保持原完成结果包装，原始复制不是恢复任意子进程尚未规范化字节。代码块读文件及导出器保持其原合同。

Git交付仍待当前实际回执：只提交两处UI、07-panel、当前规格、三索引本条及公开ZIP，不混入共享用户修改；自动fresh fetch/普通upstream merge、完整待推集合审查、必要验证和正常push，不创建tag、Release或PR。
