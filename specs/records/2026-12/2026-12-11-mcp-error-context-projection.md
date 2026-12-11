# MCP错误事实在历史工具结果压缩中的投影

## Recall

用户要求本人持续按批次迭代OpenCorvus，不使用子agent、额外聊天、分支或工作树。最新明确纠正要求调查DeepSeek Harness（智能体运行框架）的工具结果压缩；对应历史剪枝已由f065f4877交付。本批不得重新扩展工具出口截断或原文恢复工具。上一批31efcf007已正常push并独立确认远端包含关系，收束原文恢复实验，完成官方源码核对，属于有证据的范围纠正进展。

先完整根因/影响分析与本规格，再修改产品。所有LLM（Large Language Model，大语言模型）请求流式；准确openai/gpt-6.1-sol、现有完整auth.json/models.json成对使用及不限请求已获授权，凭据和目录不进入prompt、日志、spec或提交。只操作本人隔离服务的可见GUI（Graphical User Interface，图形用户界面）应用内浏览器，使用原生网页交互、原始截图和本人视觉复核；不操作桌面、用户进程或文件选择器，不新增、修改或运行UI（User Interface，用户界面）自动化测试。

起始HEAD/status已保存私有`opencorvus-iteration-20261211-mcp-error-context-projection/observed-head.txt`和`start-status.txt`；保留所有共享差异、其它已授权提交及原171个用户删除路径。全部旧26源/2835条规范消息已正常退役并冻结，永久只读；不重开、克隆或重新冻结旧运行态，只复用辅助代码。本批基线/候选分别新空运行态，未复制旧项目或数据库。

沿已读benchmark-debug-template技能：活动超时按真实无活动180秒诊断，不以观察超时重开运行器；保持原句柄等待、正常退出、实际join和一次冻结。真实checker与人工二次视觉复核并行提供证据，不把局部夹具当端到端验收。

当前恢复点：真实基线已确认模型收不到MCP协议错误状态，完成正常退出/一次冻结。message.ts与provider/transform.ts的唯一协议事实投影及06-provider已修改，新后端文件mcp-tool-result-model-projection.test.ts已落盘。修正SDK富内容承载位置后的新增15项53断言、附件27项106断言均通过；既有剪枝13项25断言、真实HTTP投影7项140断言通过，合计62个不同用例324断言。core-typecheck-supported-carrier实际0/4f5581，candidate-node-ui原12913实际join 0/c9946c，最终文档检查实际0/26ba06。候选三项准确Sol真实业务、必要摘要、图片、空闲重载和中文续聊均通过；原48229已实际join 0/7eb626，18流全部完成、13逻辑活动全done，授权副本成对退役且原字节相等，93表/157文件/804trace/17消息已一次冻结。候选tab40已关闭，可见tab41为空白复核页；不得重开任何旧源。当前总保护链2862消息，两个初始化失败源0消息亦已退役保存，最终完整保护检查实际0/965ff0。八张原始截图及公开review.json已打包896170字节，ZIP导出后逐项核对原始字节；索引已同步。Git交付以当前git及本批私有final-delivery.json实际记录为准，恢复时先核对本批是否已有清晰提交/远端包含关系，再决定剩余Git动作；不得重跑真实业务或重新冻结来补记交付。

## 资料、搜索与可观察疑点

已重读06-provider的历史剪枝/原件/错误事实合同、现有工具历史压缩与上一批范围收束规格，读取ToolContextPruning/project/store、Message.toModelProjection、SessionLoop预测与处理后剪枝、摘要transcript，以及对应后端正向测试。现有纯投影已覆盖text/error-text、多块文本、非文本保序、首次策略重放和附件文本；没有据此制造剪枝器缺陷。

全仓搜索mcp_tool_result、MCP_TOOL_RESULT_METADATA_FIELD、mcpToolResultMetadata、is_error、toolResultToModelOutput及prepareProviderTool。MCP（Model Context Protocol，模型上下文协议）materialize将实际isError写到唯一规范metadata；普通、package及default投影保留该事实。Conversation transport和Overlay工具状态读取该字段，协议完成与工具错误可以同时成立。现有projected-output-authority真实HTTP（Hypertext Transfer Protocol，超文本传输协议）测试验证元数据与生产预览，但尚未验证其进入真实模型输入。

模型转换中的静态缺口：Message.toolResultToModelOutput只取output/text/attachments，忽略metadata；Message.toModelProjection在completed结果重放时进一步只传正文或正文加附件，亦不传规范错误字段。原工具调用state.status=completed不代表isError=false，不能凭completed推断业务成功。现有error-text纯投影测试只证明已正确分类的错误能保留类型，未证明MCP错误进入该类型。是否被其它真实路径补充，仍需下述基线核对。

已查阅官方[MCP工具错误合同](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)及[官方SDK错误说明](https://github.com/modelcontextprotocol/typescript-sdk/blob/main/docs/servers/errors.md)：工具执行错误是正常协议响应中的isError=true，应提供模型读取；协议错误是不同事实。已读取当前安装AI SDK（Artificial Intelligence Software Development Kit，人工智能软件开发工具包）ToolResultOutput类型和Anthropic转换：error-text/error-json与content分别表达，不能为补一个错误标志而丢失原有图片/文件，也不能假定所有Provider原生传输相同。

## 根因、触发与影响分析

待实测现象是两个MCP结果正文相同而isError不同，界面能区分，模型却可能只得到同一正文；历史剪枝之后更不能从正文猜真实错误事实。直接触发是合法tools/call返回isError=true且不在正文重复该标志。候选数据流根因在规范工具元数据→实时模型编码与持久重放编码之间缺少错误事实投影；历史剪枝本身没有改变原件，但会继续传递已经遗漏状态的视图。旧出口提示中立性修复和元数据保存未覆盖这个模型边界。

公共影响面包括普通MCP、package/default投影、当前完整Tool原件、实时toModelOutput、跨轮/重载重放、所有合法Session kind共用的转换与剪枝、摘要目录及精确证据reader、最终Provider转换和完整请求预算。非MCP工具、原生失败ToolFailureCause、结构化JSON（JavaScript Object Notation，通用数据交换格式）、MCP富附件及成功isError=false均需保持现有事实。模型可见协议事实必须由原Tool自然产生，不能加虚假用户/系统消息或宿主工具选择gate。

目前没有发现调度、队列、唤醒、恢复、并发或终态异常。若出现，立即横审所有生产入口、Task/Mission/Session occurrence（执行轮次）、正常/终态、重试/重启、串并行与多项目，不按单例降级。当前无持久格式、数据库迁移、工具权限、模型目录或发布改动需求；若实际修复触及这些合同，先补全分析和版本化迁移，不能清空用户数据。配置仍使用现有compaction面，不新增平行策略。

## 真实复现及交付计划

1. 新写公开合成报告，四次调用使用相同完整正文而分别返回真实isError值；独立oracle在请求前保存。正文只含不透明receipt ID、记录和rowCount，不携带错误状态，也不把oracle或运行器文件暴露给模型。每个结果高于8192码点但低于生产保存预算；真实报告服务不禁止重试，仅完整记录每次远端调用。
2. 正式Node.js构建新基线界面，从开发服务/ui声明launcher在可见应用内浏览器实际打开、截图本人确认后，才放行成对凭据/完整目录/实际准确Sol全流式预检。真实Settings→Work绑定报告专业能力；通用工具保持直接提供。原生Send请求读取四次真实工具状态及源字段，标志不可见时允许明确null，不依据模型猜测判断实现正确。
3. checker对照真实服务响应、规范Part的metadata、模型工具输出及实际Provider请求；核对原件、首次剪枝回执、后续实际头尾投影和最终业务值。基线若已经有正确状态传输，则如实排除该根因，不为交付制造新协议。没有真实失败证据前不改产品。
4. 若缺口确认，先补全唯一编码方案、完整调用点、Provider能力与富附件/错误类型/预算/重放影响分析，再实施。复用既有规范MCP元数据及现有模型转换边界，不抛造协议失败、不重写原Tool状态、不丢附件，不以正文关键字猜错误或在多处添加独立状态来源。
5. 聚焦正向后端测试覆盖准确成功/错误事实、实时与规范重放相同、纯文本与富附件、真实剪枝前后、明确输入错误合同；进入当前生产checker，不新增或运行UI自动化。新空候选进行同一真实业务、多轮续聊/必要摘要、双语言工具卡和空闲重载人工视觉复核，具体覆盖取决于最终变更合同。
6. 所有新源正常stop、原句柄实际join、授权副本成对退役并核对原字节后一次冻结；旧26源/2835消息链只读保护。公开产物仅包含本人已看原始截图与去授权事实，不收完整私有请求、数据库、catalog或凭据。同步索引、执行当前docs:check，精确范围提交，fresh fetch/普通上游merge/完整待推集合核对/正常hooks与push及独立远端包含关系。未达成项如实列出，不宣称新能力或端到端通过。

当前只完成静态根因调查和真实基线计划，产品尚未修改，新模型编码方案尚未决定。

## 实际基线与实施前完整方案

正式Node构建23774实际join 0/84ddc5。保护检查首次外层与内层receipt命名冲突，内层已完成而外层记账退出1；改用独立命名重跑6501，实际0/0ead80，26源2835条消息完整相等。第一次脚本在清理try/finally之前仍引用本批不需要的business-seed，实际退出1/d03a4e，源runner-43096-ZUiknX未创建数据库、0请求；原授权全字节相等，副本已成对删除，源文件一次保存为setup-frozen-private。脚本初始化移入现有try/finally，去掉旧种子依赖。

第二次对重试路径的替换过宽，误改正式构建目录名，源runner-42848-FSuS2p实际退出1/f5f428、0请求、0消息，授权副本正常成对退役。此源93表/60文件/1trace已一次冻结；join/freeze在完成文件写入后因打印不存在的providerDrain字段退出1，已改为允许未开始请求时输出null，原文件未重写或重冻，独立verify-phase已通过。两个初始化失败均保留，不算业务通过。新脚本在读取凭据前先检查正式index.html和本批输入，后续只替换精确目录片段。

实际基线是独立新空baseline-confirm：PID50812，原句柄30513，port65092，原生可见tab39先载入声明launcher并本人查看原始截图后才开放预检；凭据usable、完整catalog projected、实际准确gpt-6.1-sol/stream=true。原生Settings→Work只新增report连接，四项默认skill不变，配置捕获75c5d6通过。规范Work为ses_hBlSNgilbctXeGJmPY8S，原生Send后真实四次调用各一次。

四次实际远端与规范metadata的isError均为false/true/true/false；四个规范正文同为29495码点且producer truncated=false。每条均有真实历史剪枝回执并在真实Provider请求中精确变为5159码点，但所有实际工具输出仅有正文，未带协议状态。最终模型四项isError全部null，明确声明不可见，receiptID和rowCount全部正确。checker 04af8f将此记为baseline_gap_reproduced/protocol_flag_unavailable，而非业务通过；判定有实际远端响应、规范Part、完整下游wire与独立oracle共同支持。本人截图看到B卡红色Error与29495→5159压缩说明，而最终四项null，证实界面与模型事实脱节。

基线页面已关闭，新的可见tab40保留候选入口。原服务正常stop、原30513实际join 0/ef075b，10个准确Sol物理流全部完成，8个逻辑活动全done；授权副本成对退役，原文件全字节相等，一次冻结93表/155文件/232trace/10规范消息。旧链加本基线累计2845条规范消息；不重开旧源。

修复边界已确认，实施方案如下：

1. 唯一事实仍为规范metadata.mcp_tool_result，使用transport-protocol现有严格schema/reader，不新增配置、平行布尔状态或持久格式。Message.toolResultToModelOutput将它作为ToolResultOutput.providerOptions中的同名暂态协议数据转交；live返回值和completed规范重放都走这个现有转换。重放只传已解析的该字段，不把其它私有元数据送入模型。纯文本isError=true分类为既有error-text，富附件继续使用content，不为适配错误类型丢弃图片/文件。
2. 所有真实流式请求都经过ProviderLLM.wrapModel→ProviderTransform.message。只在这个单一最终序列化点消费暂态字段，按实际true/false在同一个真实Tool/result正文编码`MCP isError=true`或`MCP isError=false`，再保留原正文/富附件。它是原Tool的真实协议事实，不是新消息、提示策略或工具路由。消费同名暂态数据后保留其它Provider options，再次转换得到同一结果，不靠正文关键字去重或猜状态。支持现有typed text/content、JSON/error与denied形态；结构化原值作为完整源值保留。
3. 暂态协议数据随ToolResultOutput spread经过现有剪枝，错误状态不属于可删除的正文中段。即使head/tail都为0，最终序列化仍编码真实状态。剪枝计数继续量度实际payload文本码点，协议字段与call ID等封装开销由RequestBudget共同计量；通过真实估算器验证消费暂态数据后的完整请求成本处于计量覆盖范围，不新增第二预算器或绕开容量限制。摘要目录已有规范metadata字段，继续用同一正文剪枝预览和原始精确reader，不再复制一份状态。
4. 已搜索所有toModelOutput生产定义：只有SessionLoop的共用默认转换及三个非MCP摘要专用reader；普通、package/default MCP均通过现有默认转换。原生失败ToolFailureCause、非MCP JSON结果、当前附件完整性与模态处理、原Tool完成状态、UI错误显示、首次不可变receipt与数据库合同保持。无需修改共享且已有他人差异的loop.ts；两个产品目标message.ts/transform.ts及06-provider当前无已有差异，修改前保存精确快照。
5. 聚焦正向测试直接调用现有live转换、规范Message投影、真实ProviderTransform.message与RequestBudget；覆盖false/true、空正文、富附件原像素、规范重放、剪枝后及零头尾、首次/重复最终编码的明确完整输出和完整预算。已有真实HTTP projected-output-authority后端检查重跑，不能把它冒充准确Sol端到端。禁止UI自动化测试。
6. 新空候选使用同一公开输入与独立oracle，正式Node构建和先GUI后预检，原生Send完成同一四调用业务；真实wire必须逐条精确含协议状态与当时正文/剪枝值，最终四个flag和源字段全部正确。追加真实续聊/重载核对规范重放，并覆盖可见中英文错误卡与完整原件。若真实业务或后端检查发现其它问题，追查根因后修复，不以模型猜对或单场通过抵消失败。提交前完成文档/必要类型检查及新旧源完整保护，正常上游合并和推送。

首次新增13项/43断言及既有13项/25断言局部检查均通过，但core-typecheck实际退出2，指出当前SDK的content根级没有providerOptions；不能用Bun运行通过代替公开类型/实际SDK接线。本次实施修正：text/error-text使用其受支持的根级options；含媒体的content只在第一个真实媒体块的受支持options携带同一已解析协议字段。媒体块由现有剪枝保留，零头尾也不会丢掉状态；最终编码器从该受支持位置消费状态并保留其它options，不添加空文本占位或伪消息。实时与重放仍由同一转换生成，新增局部检查按修正后合同重跑，并以候选实际图片请求补充SDK全链路验证。此为实施前方案的SDK形态细化，没有新增事实来源或持久格式。

候选补充独立公开视觉回执：在同一隔离报告服务增加真实emit_visual_receipt，正文仍高于剪枝阈值，独立新receipt ID；附96×64蓝色PNG（Portable Network Graphics，无损栅格图像格式），实际isError=true。模型请求只要求从实际状态、正文和图片读出字段，不给出期望状态或颜色。此为新增验收输入，未改变原四个emit_report输入及isError oracle；不修改已冻结基线或把新增视觉调用冒充其历史。目标模型目录已确认image=true。实际后续请求须保留正确协议状态、当前剪枝正文和原图片，最终输出准确状态/源字段/颜色，并在浏览器原工具卡人工查看。

候选首轮模型已准确返回false/true/true/false及全部源字段。首次wire checker（ea4cfc）对B的期望错误：它把error-text当普通文本比较。实际SDK openai/dist/index.js明确将error-text/error-json编码为JSON.stringify({error: output.value})；实际10460-10.json也正是该完整结构。checker已按实际输出类型采用精确单一编码期望，重跑同一initial消息/原wire，不新增模型请求或改动正确产品。一次只读诊断漏写UTF-8造成Windows cp1252解码错误，已显式UTF-8读取，未改源数据。

候选main checker实际0/9a29d9：四次真实isError false/true/true/false均进入实际请求，四条原件29495码点均按首次真实回执投影5159码点，最终所有状态与源字段符合独立oracle。可见候选tab40实际打开port50953 launcher并本人查看截图后才开放预检，准确Sol/copy pair/catalog/stream全部通过；Work连接仍由原生设置分配、c182d1核对通过。CUA（Computer Use Automation，计算机使用接口）内核曾因闲置重置，首次导航代码未执行，随后重新绑定同一tab40，未新建或重开旧源。

视觉业务亦已通过，原生Send、真实emit_visual_receipt只调用一次。实际剪枝70630→64150，仍超过61440，正常触发流式compaction；接受摘要后首个Work请求55287，mediaCount=1。实际10460-16请求包含同一call ID的typed input_text（正确true标志+5159码点正文）及input_image；图片解码270字节与新写公开PNG、当前规范Attachment API原件逐字节相等。最终准确返回true、独立视觉receipt ID、rowCount128及blue，checker 2a921c实际0。前四条规范Tool outcome与首次剪枝回执仍完全相等。摘要文字曾描述其覆盖头段尚未激活视觉工具，不能据模型自述判根因；checkpoint tail_start_id包含已完成视觉Tool，实际后续请求从该保留尾段重放同一结果并正确识图，没有第二次远端调用，控制流与当前保留尾段合同一致。

本人已看候选四项准确状态截图，以及同屏的红色Error、29495→5159说明、完整蓝色缩略图、原始正文预览、真实compaction handoff与准确视觉回答。首次展开截图图片被底部输入框遮挡，保留该原图但不作完整目标复核；原生滚动后的en-reviewed原图完整展示目标区域并本人确认。接下来只在当前仍在线候选上做空闲重载/中文界面/新用户续聊，不重开任何已冻结源。当前产品没有进一步改动；尚未完成候选收尾、公开artifact与Git交付。

## 真实重放、人工复核与收尾

空闲重载后，同一实际页面恢复原图片、错误状态、完整原件预览和持久剪枝说明。通过原生Appearance语言选择切换简体中文，产品导航、错误chip、说明、日期和数字均接入中文，用户/模型原文与技术字段保留真实内容；本人已查看对应原图。随后原生Send新用户核对请求，不给出期望flags/颜色/ID，实际准确Sol返回全部四报告与视觉回执正确字段。replay checker 515062实际0：五个规范结果及首次回执逐项相等，报告远端总数4、视觉总数1；实际10460-18请求仍携带正确true状态、5159码点视觉正文及同一270字节图片。本人查看中文最终五项结果原始截图，没有把后端检查当作视觉验收。

候选三项业务全部完成后，关闭本人tab40、保留可见空白tab41，再正常stop；原48229实际join 0/7eb626。18个准确Sol流均完整完成，13个逻辑活动全done，0传输失败/逻辑failed/aborted/重试。原授权文件全字节相等，auth/models副本成对退役，一次冻结93表/157文件/804trace/17规范消息。与基线10个完成流、8个done逻辑活动一起，本批28个准确Sol真实流（含预检、标题、摘要与业务继续）和21个done逻辑活动；不把两个0请求初始化失败算作业务通过。旧26源2835条加本批27条，累计2862条规范消息。当前两产品文件未再改动，未修改持久格式或版本号。

交付证据见[真实MCP状态、图片与摘要后重放复核](../../artifacts/2026-12-11-mcp-error-context-projection-review.zip)：仅收本人已查看的八张原始截图及去授权聚合事实，不收原始私有wire、trace、数据库、凭据或模型目录。Git交付按本批实际提交、fresh fetch/普通上游合并、完整待推集合、正常hooks/push及独立远端包含关系核验，不创建版本发布。

最终保护检查原51617实际0/965ff0：29个数据库源和一个初始化文件归档均与一次冻结的原件逐行/逐文件/目录/Git/trace相等，累计2862条消息。完整后续保护清单保存私有delivery-protected-manifest.json，后续不得遗漏本批10+17条及两个0消息失败源。首次打包误将截图文件名的.png当作实际编码，原始字节检查发现当前截图接口返回JPEG；改为使用既有Sharp读取真实格式、以.jpg导出相同原始字节，不转换或编辑截图。该导出检查不能代替已完成的本人视觉复核；蓝色回执输入仍为独立的真实PNG。
