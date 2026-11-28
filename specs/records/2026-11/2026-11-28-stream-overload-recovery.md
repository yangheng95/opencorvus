# 流式过载错误与恢复

## Recall

- 用户要求本人持续分批迭代至明确停止，无子代理/新聊天/分支/工作树；现有凭据与完整模型目录及精确openai/gpt-6.1-sol流式请求不限。先完整根因影响分析落盘，再有证据修复、聚焦正向后台测试、本人正常开发/ui真实交互和截图复核、范围提交/最新上游普通合并/正常推送并加入原句柄核实远端。禁止UI自动化、凭据曝光/刷新、发布/tag；不操作用户窗口或旧失联页。
- 最新0ba2ca7cb9eedaaaee3b4f7fc6126653f7fc8907新增原生XLSX列格式0/0.00与值/类型/格式核对、inspect cells、单一参考及schema revision3，已推送。92528原推送加入退出0，实际远端/上游/本地一致0/0、暂存空、177原差异保持。26计划/文件名例26断言、真实原生98520 1例8断言、26898类型检查通过；原生3PNG/真实业务3PNG及桌面3页本人查看。真实6441字节三表下载相等、6记录10数值金额0.00/4计数0/6文本编号、总17.65首次作者交付。旧原生横向分类中文裁切仍未修。
- 183原40471/184原27477均退出0并排空，成对副本清理/端口退役、五原生受管文件最终复核通过，自有564/568页关闭。旧23文件4357行75产物6表8输入2Task23引用59字节CSV保护通过；原9消息完整对象保持，最终22消息stop；记忆40/idle/0pending。新批prepare需重新捕获五表，不沿用4357总量；版本0.1.56/schema13、依赖保持，三个脏索引仅暂存本批新链接，十月及177差异保持。
- 当前调查来自原真实会话ses_h8KC4nM9krJkSaTnZKHm的首个失败：APIError.message是Provider过载原文、statusCode缺省、isRetryable=false；responseBody的结构化error.type=service_unavailable_error、code=server_is_overloaded，data保留原事件sequence_number3。通道HTTP200/EOF不等于业务成功；随后用户真实后续消息恢复并完成。不能根据标题或错误文案猜测根因，必须读原消息Part/真实事件与共享控制流。
- 已读ProviderError.parseStreamError/parseAPICallError、Message.fromError、activity的classify/RETRYABLE_CLASSES/Default与NonReplayable策略、processor进入activity的部分边界、当前provider-stream-error测试、transport解码器引用。初查parseStreamError把所有非overflow流错误硬记isRetryable=false；activity先把流错误统一分为provider_stream_error且不在许可集合。当前ClassifyContext只有HTTP/body/abort，未提供输出重放事实。旧策略明确保护已消费的流输出，不能不经分析就把全部流错误改成重试。
- 历史必须重读：2026-11-27-real-task-recovery-without-request-ceiling.md与2026-11-28-finite-composite-domain.md。前者真实SDK测试区分输出前APICallError503/server_5xx和输出后StreamProviderError/provider_stream_error，后者只补可读错误而刻意不改变不可重放合同。8c8326e5c858c99a71d80aeb1ec321d65d9c0564亦非过载恢复修复；禁止推翻历史决策而不审计已写内容/工具事实。
- 权威资料已查：[OpenAI错误码](https://developers.openai.com/api/docs/guides/error-codes)与[速率限制](https://developers.openai.com/api/docs/guides/rate-limits)明确service_unavailable_error/server_is_overloaded为暂时容量不足，按Retry-After和退避后可重试；收费/配额类不能靠重试恢复。这证明错误语义，不证明任何已产生输出的请求可安全重放，不据此新增消息关键词匹配。

## 修改产品前的共享机制调查与验收计划

1. 尚未完成根因/影响分析，禁止开始修改产品。先确认原失败是否已产生文本/推理/工具参数/工具执行/可见输出，原APIError的生成路径及实际SDK事件、attempt与终态事实。区分纯wire/step-start与真实已消费输出；现有liveness semantic与可重放边界不先假定为同一事实。不得通过删除原消息、重复工具、伪造参与者或新Provider旁路修复。
2. 按共享重试/终态机制横向审计全部生产入口：Session processor→LLM流、Task/Mission/ACP及专家入口的执行轮次/错误归属，collectLLMText的标题/记忆/提交摘要，以及使用NonReplayable策略的外部增量输出；正常/失败/取消/预算耗尽、beforeRetry清理、旧Part/工具状态、重试与重启恢复、串并行/多项目隔离。至少用源码、持久化原事实与真实运行排除共享调度/队列/唤醒/终态根因后，才可收敛为错误分类或尝试边界问题；未知项明确记录。
3. 完成全仓定义/调用/同语义/历史、公共类型/错误码/事件/配置、数据/迁移、测试/文档/交付与风险分析，补入唯一落盘设计后才实现。优先复用既有activity与结构化Provider代码、退避/预算和真实重放事实；禁止消息关键词猜测、无界重试、fallback Provider、第二个调度器或宿主教模型工具选择。
4. 正向后台测试使用当前共享分类/活动/processor检查器覆盖准确类别、事件/attempt、成功输出和终态；保留原诊断、部分输出/工具事实与quota/context/取消等明确合同。不运行UI自动化或无目标全量测试；遇到UI自动化按硬约束删除。记录真实Provider原payload的局部回放属于后台合同，不冒称真实外网重试端到端。
5. 正常开发模式/ui启动自有服务，分别验证凭据、完整目录与实际精确Sol流；用真实有用业务任务验收当前模型/工具/页面，保存并本人查看截图。自然遇到真实过载时验证恢复；如果未遇到，明确区分新真实正常任务通过与外网过载恢复尚未复现，禁止人为制造高负载或把mock/fixture-only说成端到端。可独立推进已证实的本地改进并如实记录边界。
6. 结束保护数据、排空/加入原服务、成对清理、自有页/端口退役，文档检查与范围提交/上游普通合并/正常push/加入原推送和实际远端核实后继续；不放宽前述真实证据要求，不改版本或依赖。

## 根因与共享影响审计（产品修改前）

- 新prepare捕获4465旧五表行（809/2284/648/648/76），不是旧4357。原文件23和两项目8输入/2原Task引用保持。prepare写第三索引时遭OSError22，立即比对实际文件与已保存原字节完全一致，其余两链接亦精确一致；没有重跑prepare或重置快照。随后用现存文件写入模式仅加入一条链接，逐字节证明为原文件加此链接，补全十月原字节备份，工具故障已修复。
- 原msg_g0VcHSKdU0083SOKzFx7的已发布Part只有prt_g0VcHSKt6006JAHCbV2b/step-start，未记录正文、推理内容或Tool。只读SQLite取得同一真实act_g0VcHSKsv00McqrDbTyK：一个request对应一个failed outcome、attempt_count1、error_class provider_stream_error；全会话19个活动19个已结算。原物理事件全部前缀未留存，不能宣称恢复了原完整wire事件。当前事实指向启动阶段过载被统一终止，未见队列丢失/悬挂/多终态；缺口按共享机制处理，不降为某个Work或专家问题。
- 直接触发是已成功建立HTTP200事件流后的结构化容量错误；唯一解码器正确保留code/type/message，故非认证或目录问题。ProviderError的流分类丢弃临时错误语义、固定isRetryable=false；activity又在HTTP分类前把全部非overflow流错误列为终态。即使只有start/start-step也无重试通道。旧路径理由是避免重复已消费的输出，该保护仍正确；缺少的是“临时错误语义”与“本次attempt已有输出/副作用”两个独立事实的组合。
- 不能只从heartbeat判断重放：processor的source分支会保存真实来源却明确不续semantic idle；外部onChunk在Part处理前已消费chunk。SDK还可在消费Tool-call前启动真实execute，当前已有toolExecutionStarted完整性保护。源/文件/未知非控制帧与真正执行必须同样使attempt不可重放，不能把非semantic当成没有输出，也不能伪造第二个tool-call心跳来标记执行。

| 入口/轮次 | 当前唯一生产路径与已核对边界 | 本批影响与验收边界 |
| --- | --- | --- |
| Chat/Work和Task Orchestrator/Worker、Mission | SessionPrompt.index只委托SessionLoop；loop主创建点1977、恢复点5051及compaction1118都进入同一SessionProcessor，实际LLM.stream无其他agent副本 | 共享重试改进，保留既有Task/Mission身份/activation；不另写局部流程 |
| ACP（代理客户端协议） | acp.agent1671调用同一sdk.session.prompt，再进入上述主路径 | 增量输出边界先于onChunk标记，不重放已外发内容 |
| 压缩/标题/项目记忆 | compaction使用同一processor；标题与organizer分别用collectLLMText，tools为空、缓冲文本每attempt重建 | 同一新保护，旧overflow/快照和记忆选择保持 |
| VCS（版本控制系统）提交摘要 | collectLLMText配NonReplayableLLMActivityPolicy及onTextDelta | 保持default0次数，即使启动过载也仍由该既有策略决定终止 |
| 正常与终态 | activity每ID一次started/terminal，provider-activity-facts写唯一request/outcome；真实原会话19/19，旧2Task完成/23引用已在184实API验证 | 新类别不改终态writer或旧历史；需正向验证成功/耗尽/取消的精确attempt/事件 |
| 同attempt重试及真实Tool执行 | processor beforeRetry等待原prepare/publish结清，检查toolExecutionStarted；SDK execute在消费前亦置真实标记 | 新标记在真正execute前立即保护；保留原UnsafeRetry拒绝作为最终完整性防线 |
| Task因果消息与普通消息 | cleanup对Task因果Message保留真实Part历史，普通未执行attempt按既有身份撤销自身Part；全程同assistant/Session/project | 只允许start/start-step阶段的过载进入原cleanup，不新增删除/隐藏真实输出路径 |
| 重启/恢复 | settleAbandonedProviderActivity由已证明owner失效的调用者写aborted；唯一outcome可识别晚到旧receipt | 新状态只在当前attempt局部存在，进程重启不持久化/重放它；恢复继续按原中断合同 |
| 串行/并行/多项目 | activity ID/attempt/计时/hold皆函数局部，lineage从Session.project和父链验证项目，provider事实核对Message所属session | 新输出事实亦局部单调，重试后新attempt复位，不增加模块缓存或跨项目状态；后台并行正向测试验证 |

- 全仓isRetryable消费核对：核心只有Message规范映射和activity策略；overlay/channel/plugin/util无自动重放消费，SDK只有既有布尔字段类型。当前APIError.isRetryable表达错误临时性，不能单独授权重放；activity将继续结合当前attempt事实及策略预算。原canonical已存错误优先原对象，不重算旧APIError。既有ProviderActivityOutcomeData.error_class为string，SQLite只约束outcome/attempt_count；增加类别不需改schema13、数据格式或历史记录，无迁移变化。
- 外部hook已检查：tool-hooks只在Tool输入/调用后捕获，integrity review-stream只对非空reasoning-delta外发；新保护必须先于这些onChunk。纯start/start-step是既有状态/步骤准备，不包含应用输出；error帧交分类保留原诊断。任何其余帧都按保守不可重放处理，包含source/file/raw/未知帧，不能因缺少当前UI呈现而误判为空。

## 单一实施方案与风险（产品修改前）

1. 在唯一ProviderError.parseStreamError按明确协议code=server_is_overloaded识别容量临时错误（允许当前嵌套type=service_unavailable_error或无type的合法flat事件，矛盾类型不推断），使isRetryable为boolean并保留同一脱敏诊断。其他未知语义错误/请求无效/配额仍保持当前终态，overflow仍专用分类。不得匹配人类错误文案，不盲信SDK默认retryable标志，不伪造HTTP503。
2. activity增加语义类别provider_overload，复用当前中央退避（2秒基数、30秒上限）、default5预算、总deadline/取消和单终态。classify仅在明确临时过载且ClassifyContext的当前attempt输出事实为false时授予该类；未知事实或已经有输出仍provider_stream_error终态。不增加另一个重试循环、策略面或Provider fallback。
3. 增加当前attempt局部的单调输出事实，通过LLMActivityRun的明确方法记录；唯一无状态chunk边界函数只把start/start-step/error视为启动/控制，其余均保护。collectLLMText及processor两个唯一消费者在任何onTextDelta/onChunk/Part处理前记录，SDK execute也在真实执行前记录同一事实。该事实与liveness心跳含义不同，不改变其定义、计时或源事件；每attempt新建，旧异步闭包不能污染新attempt，没有持久化影子状态。
4. ClassifyContext只传内部观察事实，不改公共API形状、LLM工具/路由、权限、模型选择或应用版本。Message保留真实Provider正文/结构化脱敏；旧消息及已完成产物全部保持。规范源保护扩大到本批4465行/76产物；原8输入及2完成Task/23引用仍比对，不将新真实代码验收产物混入主源码。
5. 风险验收必须覆盖：启动后原错误→同activity重试成功、部分文本/推理/来源/未知帧→明确保留原失败、真实Tool执行保护、默认预算耗尽/外部取消、VCS非重放策略、并行不同Session事实隔离。采用现有真正SDK/本地HTTP流和真实processor路径的正向检查，明确它们是后台合同；不把其叫作外网过载恢复。真实Sol正常任务将另用桌面在隔离项目执行有用的代码实现/运行验收，若自然出现过载再验证实际恢复；没有自然故障则保留该未复现边界。

## 真实SDK前置复现中的补充证据（产品仍未修改）

- 首个本地HTTP复现将metadata和过载帧即时发送，SDK正确转换为APICallError503，现有activity已按server_5xx重试并得到完整答案；仅新测试预期类别不同而失败。这不是所求缺口，不能据此宣称重现或修复。
- 随后读取当前安装的OpenAI SDK原始openai-stream-error.ts：throwIfOpenAIStreamErrorBeforeOutput在接受metadata后只有acceptedGraceMs=50的前置观察窗口，过窗会交还流；稍后过载才成为StreamProviderError。实际原失败约2秒且只持久step-start，与该代码路径一致，但原物理前缀仍标未知。后台复现改为真实HTTP先发metadata、100毫秒后发原结构过载，明确越过当前SDK窗口，随后需证明旧实现确实在provider_stream_error终止，再修改产品。这个100毫秒仅测试真实SDK既有边界，不改产品超时或人为增加外网负载。
- 第二次仅延迟response.created后错误仍为APICallError503；进一步核对调用处与isResponseInProgressChunk，启动接受事实明确是response.in_progress，response.created本身不启动50毫秒窗口。复现补入该真实协议事件再延迟错误；前两份失败仅证明测试前缀尚未进入目标边界，均保留，不算产品复现通过。
- 第三次原始检查退出1，真实SDK在response.created/in_progress后100毫秒收到原类型/代码，产生AI_StreamProviderError（SDK isRetryable=true，status503为其语义推导），当前activity立即failed/provider_stream_error/attempt0，未返回完整答案。overload-before-accepted.txt保存该确定复现；这与即时错误已正常server_5xx重试区分，现可开始既定修复。不把SDK推导状态写成实际HTTP状态；生产APIError仍保留真实通道边界。
- 输出事实最终命名replayUnsafe，避免把保守保护的未知帧说成已生成正文。Run.markReplayUnsafe只记录同一attempt单调事实；chunkRequiresReplayProtection单一函数供两个消费者使用，真正SDK execute另直接记录。ClassifyContext缺省/true保持终态，明确false才允许结构化过载分类；不改liveness定义、旧beforeRetry保护或NonReplayable零预算。

## 实施与验收结果（11月29日收敛）

- 已按方案修改唯一Provider错误解码、activity和processor。只对明确协议代码与匹配类型保留临时语义；同attempt输出事实在外部hook、Part处理和真实Tool执行前记录。provider_overload复用原有预算、退避、取消和唯一终态，旧部分输出与工具执行保护保持。架构06同步当前合同；版本0.1.56、schema13、依赖、UI与工具声明均未变化。
- 本地真正OpenAI适配器/AI SDK/HTTP事件流先进入response.in_progress并由消费者确认step-start，随后才释放过载，不再依赖100毫秒计时。旧实现确定失败与新实现完整答案/两次流式请求/一个done终态分别保留。该检查是后台合同，不是外网Provider端到端。新增检查另覆盖文本、推理、来源、文件、工具参数、raw/未知帧、真实副作用、预算耗尽、取消、NonReplayable策略与并行隔离。
- 原78939检查退出0：四个后台文件共51项/140断言通过（provider-stream-error、llm/activity、stream-overload-recovery、session/processor-llm-activity-retry）。其中6项现有真正SessionProcessor检查核对重试清理、提交发布等待和持久化Part。首次聚焦检查漏改了一项旧过载布尔预期，已按新明确合同修复并重跑；原失败保留。未运行UI自动化或全量测试。原73324最终核心typecheck退出0；文档354路由/26结构与架构20检查通过。
- 真实验收run185启动正常开发/ui，先独立验证现有凭据、完整模型投影和实际openai/gpt-6.1-sol流式请求，再通过本人桌面在北仓项目发送编程任务。实际ses_hVYtfOy07LweHRbtXreD共15条消息、14个immutable Provider活动均done/attempt1，最终stop；13个工具记录全部completed。模型真实新增reconciliation_tool下三个文件，实跑9项测试后自行检查Decimal指数范围并修复，再实跑10项测试和真实源文件命令，均退出0；不存在代理委托或本地项目Git提交。
- 本人独立执行交付测试10项及真实源命令，并额外通过BOM/中文引号逗号、负数/零/首次分组顺序和5种无效金额错误合同。真实输出6条/net17.65；普通订单3/23.65、退款2/-6.00、免费样品1/0.00。自检脚本起初错误要求可读原因超过4字符，把正确“金额为空”误判失败；已删除该无效长度要求、改核对明确错误合同及可读message并原样重跑成功，不将此工具故障算产品缺陷。验收程序仅归档为独立产物，不加入主产品能力或测试夹具。
- 本人实际查看运行、生成、最终交付与README预览截图，展开真实命令输出并从消息链接打开实际说明。中文内容、代码、实际结果和预览均可读。纯后台修复未改UI。项目选择时把已选编程用途切回通用的观察留待下一批读代码判定，不在本批混改，也未凭一次观察宣称根因。
- 17次实际请求均精确gpt-6.1-sol、streaming=true、HTTP200且Response reader EOF；业务成功由真实消息/活动/文件和独立执行证明。此次正常任务没有自然外网过载，不能宣称已完成外网过载恢复验收；原183物理错误前缀缺失仍未知，不补造。未重新执行Task/Mission或重启故障业务端到端；共享路径审计、原19/19活动及既有完成Task保护与本地合同按各自证据范围报告。
- 原服务2874已加入退出0，成对auth/models副本清理、reader排空、端口退役和自有578页关闭均通过。最终5个受管原生文件验证通过。旧23项目文件/4465五表行/76公开产物/6表格/8业务输入/2完成Task/23引用/59字节真实CSV保持；记忆41/idle/0pending。未归档凭据、私有配置、完整数据库或隐藏推理。
- 交付证据见[对应目录](../../artifacts/2026-11-28-stream-overload-recovery/README.md)。本批提交需仅包含3个产品源、2个后台测试、当前架构06、此记录、三个索引新增链接与专有证据，177原差异保持。普通上游同步和推送的实际结果以本批delivery-result为准，提交前不预称推送成功。

复验命令（仓库现有宿主Bun1.4.3）：

```text
# packages/opencorvus 工作目录
bun test test/provider-stream-error.test.ts test/llm/activity.test.ts test/stream-overload-recovery.test.ts test/session/processor-llm-activity-retry.test.ts
bun run typecheck
# 仓库根目录
bun run docs:check
bun run check:architecture-index
```
