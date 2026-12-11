# 压缩拒绝的语义、本地化和原始诊断

## Recall

用户要求持续独立按批次调查、先根因与影响分析落spec、再实现、可见GUI（Graphical User Interface，图形用户界面）真实Browser Use交互与截图人工复核、聚焦正向合同、获授权准确GPT-6.1 Sol流式任务、清晰提交与普通上游合并后正常push，不使用子agent。上一批bceeeb3d36929b85af0b0985b3a7176056dfcb4f已实际正常推送，67例后端/8真实任务/31流/15原图完成，全部34数据库源+1文件档案/2933规范消息永久只读。本批不重开、克隆或重新冻结旧运行、项目或数据库，只复用helper代码和公开输入。171项既有用户删除和无关改动继续保留；六个拟改既有文件当前diff为空，原字节与全status已私有保存。

直接依据为前批人工亲见final/09-rejection-reason-visible.jpg：中文界面卡片标题“响应未完成”，正文宿主英文Compaction summary did not reduce...109>=108。规范错误是CompactionSummaryInvalidError(reason=not_smaller,finish=stop,sourceTokens=108,summaryTokens=109)，summary=false，manual_summarize控制已有failed事实事件；模型HTTP200流已完整结束，后续真实检索成功且idle。标题不是根因证据；实际typed error、代码预算校验与持久控制共同排除调度/队列/终态异常。本批不修改正确的摘要压缩校验，若出现共享机制异常立即横审所有生产入口/Task、Mission、Session执行轮次/正常终态/恢复重试/串并行/多项目。

验收指标：原始错误类型和结构原因决定提示，不匹配英文关键词；not_smaller与incomplete公开枚举都有对应中英文说明，数值取真实原始字段并按当前locale格式化，缺失的可选数值不捏造；默认正文明确压缩未采用及原对话可继续，完整原始诊断在现有Details和Copy可达。语言切换、历史重载保持同一来源与结果。普通Provider错误正文仍保留其原文，停止状态保持既有中性语义。不得新增UI自动化测试或以静态文案/DOM/打分冒充视觉验收。

已读：当前07-panel、前批Recall/真实错误事实、2026-12-08-work-stop-resume历史决策、message.ts的两枚举typed error和compaction.ts的估算/拒绝发布路径，utils/message-part、AssistantMessageFailure、CardHeaderChrome、CardParts、ChatBubble、SideChatPanel、tree-writer、store/card-tree以及subagent-conversation、conversation-search/export。全仓搜索assistantMessageFailure/messageFailurePresentation/response_failed_title/CompactionSummaryInvalidError/调用/字典/测试，确认共享投影只有一份，没有其它压缩专属本地化。error-details.ts属于通知/HTTP错误而非本消息路径，不改；检索到其纯错误、API传输及配置收据合同未运行，未发现当前消息失败组件的DOM/组件/源码文案UI测试。card-message-run为身份顺序合同，chat-message-acceptance为提交/传输合同，均不属于本次UI验证，不修改或运行。

## 根因、深度与影响面（实施前）

1. 可观察现象：完整结束但被数据校验拒绝的摘要被展示为“响应未完成”，中文主正文仍是宿主英文；操作者不能区分模型未完成和完成后未采用摘要。
2. 直接触发点：AssistantMessageFailure对所有非取消错误使用同一标题并直接显示props.reason；CardErrorReasonIndicator也直接显示该reason。
3. 数据根因：assistantMessageFailure从规范info.error抽取message，再仅把取消的完整JSON或其它错误的data.responseBody传进details。压缩校验错误没有responseBody，原name/reason/预算数值在此丢失，后续同一tree-writer/Side/member投影只得到不可分类的英文句子。旧取消修复专门保留了取消JSON和中性提示，未覆盖其它宿主NamedError；不能把取消的行为回退，也不能将结构化原因解析成英文关键词。
4. 唯一实现方案：共享assistantMessageFailure继续保留原reason，并统一在现有details通道保存完整规范error JSON；取消的既有原件格式不变。删除“只取responseBody”的丢字段路径，responseBody作为完整error内的原始字符串仍在，不新增metadata、store字段、双协议或消息。所有Main/逐Message/Side/member自动沿现有字符串投影与比较传播。搜索和导出消费reason原文且还保存原Message，内容不改。
5. 在一个共享只读显示helper中读取该规范JSON，严格按name及data.reason枚举投影压缩专属标题和说明；两组件共用它，翻译在渲染时执行，切换语言不依赖重新接收消息。只在完整结构匹配时解释宿主错误，普通原始Provider诊断仍保持当前读取正文。通用非取消标题改为准确的“响应失败/Response failed”，覆盖finish=stop但其它校验失败的合法情况。Copy继续原reason+完整原始details，Tooltip显示本地化摘要，Details显示真实JSON，不改写原件。
6. 公共影响：界面诊断契约由部分data.responseBody升级为完整规范NamedError，内含原HTTP响应；不会重写持久消息、模型输入、Provider请求、权限、队列、调度、配置、SDK（Software Development Kit，软件开发工具包）、API（Application Programming Interface，应用程序编程接口）、schema（结构）、迁移或版本。没有新增数据库格式和死代码清理。已读的compaction-integrity.test.ts有无关的工具顺序修改，本批只运行现存“publishes the ... contract through HTTP stream, processor and durable control”正向合同，不提交该文件。
7. 风险：不能把未知原始诊断当宿主错误；严格识别标准NamedError完整结构及公开枚举，不对reason文本启发式分类。可选数值需有限非负数字验证，不能渲染NaN或自行计算期望值。保留直接原文Provider错误与原取消格式，防止重演取消原文被当默认产品正文的历史问题。

## 实施与验收计划

- 六个既有产品/架构文件原字节已保存；新增一个共享显示helper，修改消息诊断投影、失败卡、错误Indicator及双语言字典；同步07和三个索引。
- 保持可见的应用内浏览器；Windows用Node官方Vite构建、真实开发/ui页面，不启动独立Vite服务。无UI自动化测试。现存核心四个typed compaction正向HTTP流合同仅证明后端错误与数据保留；真实模型与网页另行验收。
- 新空隔离运行，公共输入让真实用户自然Send一个仅需短确认的工作要求；先查看原launcher截图，再放行已授权auth与完整models成对副本。分别证明credential usable、catalog projected和实际openai/gpt-6.1-sol streaming，不输出凭据。随后从真实summarize路由对这段短历史生成摘要，保留实际HTTP、完整规范error及控制终态；不mock、造消息、改模型输出或降低压缩校验。若输出合法摘要就诚实记录，不能当拒绝用例或重启覆盖。
- 若真实短历史产生not_smaller/incomplete，人工在英文和中文查看默认错误卡、Tooltip、Details；点击现有Copy并从Browser clipboard读取原始文本，与规范reason+完整JSON逐字相同。重载自有页面、切语言应按当前语言展示同一错误字段。再真实Send短后续要求，确认可以正常完成并最终idle。
- 实际截图人工复核后必要时修复并新构建/新空运行复验；所有已退役源永久只读。退出服务原句柄真实join，auth/models成对退役并核对原始来源字节，再一次冻结；检查旧34源+新源原件全保护。
- 聚焦backend合同、overlay类型/i18n、文档/模块与正常push钩子按实际运行；范围清晰提交、fresh fetch/普通merge/完整待推集合检查和正常push。任何未通过或未覆盖指标原样列出。

## 执行记录

上述方案与根因分析先于产品改动落盘；以下为实际执行结果。

实施：统一完整规范error JSON进入现有details；新增唯一assistant-error-display读者，卡片与Tooltip共用；没有增加store或协议字段。原cancelled JSON格式与原reason复制保持，普通Provider正文不变。四个现有正向核心HTTP流合同原71793实际join0，4例35断言（其余17明确filter），无关工具顺序改动未纳入本批。overlay类型原22268、官方Node构建原86479均实际join0；i18n与docs退出0。精确句柄与完成chunk保存在各自独立join原件中，不用文字猜测替代。新空真实运行原32782随后在本人查看launcher后完成成对凭据/完整目录/准确流式模型预检。

真实请求原56696实际join0，HTTP500，模型源字节仍正常流式。本地只读checker首轮3f935d/1在读取规范消息前错误要求拒绝后立即idle；实际状态是terminal/error并携带79>=47的精确拒绝说明，这正是错误终态，不是未收敛。修正观察器为与规范error.data.message逐字相同的terminal/error合同，后续真实新输入完成后再要求idle；保留初次检查器失败，不重启或重发压缩请求，不改产品状态机。

本人已逐张查看01–12原始截图：03为英文默认正确标题/47与79，04英文Tooltip，05完整原始NamedError，06中文默认，07是复制后的卡片（当时未显示Tooltip，不能用该图冒称Tooltip证据），08通过真实键盘Left聚焦复制按钮实际显示中文Tooltip，09重载后的中文及完整原始JSON。原生Copy四次分别为英文、中文、重载后及续轮后，均实际447 UTF-8字节；原始内容需由独立checker与规范error逐字比较。原生后续Send已真实返回继续可用826，初次business-check退出0。

2026-12-11复核更正：此前将10/11两张原始图误判为“展开但JSON正文不可见”。重新直接查看这两张原始JPEG，两图均完整显示从左花括号到右花括号的NamedError JSON，12同样可见；收起再展开不是恢复缺失内容的证据。原生AX与447字节Copy和规范API原件一致，结合原图应得出本次续轮后详情保持可读的结论。撤回“共享Disclosure展开状态与可见内容偏离”的判断，不据此修改产品。更正及全新空运行的两次真实续轮复核详见[原生展开续轮复核](2026-12-11-native-disclosure-continuation.md)。

## 提交前交付复核

- 实现范围为五个既有产品文件、新增唯一只读显示helper与当前07架构；复用既有details通道和原Disclosure/Copy/Tooltip，无新state、消息、协议、持久格式、模型策略或配置面。只有规范错误类型与结构原因驱动本地化，完整原件仍可达。
- 原56696真实summary HTTP观测退出0：实际500/not_smaller，模型finish=stop、47到79词元不缩小，对应manual_summarize控制failed。首次观察器错误预期idle已明确保留并更正为准确terminal/error；后续自然Send严格返回继续可用826并idle，区分拒绝终态与后续继续，不编造成功摘要或调度故障。
- 原生Copy在英文、中文、重载、续轮四次实际447字节；delivery-business-check实际0，逐字等于规范error.data.message加完整原始error JSON，且原用户和失败Message全字段保持、项目HEAD/index/status与运行基线完全一致。实际model/stream及预检三项均独立验证；没有替换工具输出或合成消息。
- 四个真实本地HTTP流后端正向合同通过，4例35断言，只证明typed error/原始数据和控制终态；真实Provider GUI另由两真实任务/7准确Sol完成流证明。incomplete两种finish有后端合同，本次真实模型只产生not_smaller，不宣称另有incomplete Provider GUI截图。
- 12张本人亲见原始JPEG和公开任务、原压缩请求、两份checker证明、四份实际原始复制及review共22项，原字节归档为[视觉及原始诊断复核包](../../artifacts/2026-12-11-compaction-rejection-display-review.zip)，828261字节。截图未编辑/转换；未加入凭据、模型目录、数据库、私有wire和运行日志。10/11/12原始图均显示完整JSON正文；早先对10/11的“正文不可见”描述是人工复核错误，已撤回。原ZIP保持原字节，包内旧review对此的文字判断以本记录及后续复核更正为准。
- 类型、i18n、官方Node构建、docs均实际0，未新增/运行UI自动化测试。当前共享compaction-integrity测试的无关工具顺序修改，以及后来b1eff85f4的HUD布局交付，未纳入本批改动。
- 新源原32782实际join0，7完成流、4逻辑Provider活动均done，零传输失败/逻辑中止/重试；这不掩盖独立的摘要校验拒绝。两个凭据副本成对退役，原auth/models来源均逐字相等，再一次冻结：99表、155文件、373trace、7条规范消息。完整保护原52609实际join0，35数据库源及1文件档案/2940规范消息全部schema/行/文件/目录/Git/trace与已冻结原件相同。旧34源未重开、克隆或迁移。
- 不更新版本、Release、tag、PR；结束前精确提交本批12文件，三个共享README各一条链接，保留171项既有用户删除及所有无关差异。fresh fetch、普通merge和全待推提交审查后执行正常push及其原钩子，远端实际结果以交付checker为准。
