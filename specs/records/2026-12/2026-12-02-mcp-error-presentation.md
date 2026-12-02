# MCP 工具执行错误呈现调查

## Recall

用户要求本人持续按批次实际体验和调查UI（User Interface，用户界面）/UX（User Experience，用户体验）、功能与缺陷，先根因/影响分析和规格，再修复、聚焦正向非UI检查、真实桌面交互/本人截图复核、需要时精确openai/gpt-6.1-sol流式真实任务、清晰commit、fresh fetch普通upstream merge、完整pending ownership审查、正常hook push原进程实际0与独立保护后下一批，直到明确停止。现有凭据与完整模型目录成对授权，模型请求不限。禁止Codex子agent/委托、新聊天/分支/worktree、UI自动化/DOM（Document Object Model，文档对象模型）或组件/源码文案/快照/浏览器fixture/像素测试。不操作用户正在使用的窗口，不给冻结任务追加模型输入，不回写原历史。

起点main/origin/main 61b3cae573fa6026b24f1936c316ef7ef73411a7，0.1.58/schema15/Bun1.4.3/Node25.7。前两批3beb60f55修复MCP（Model Context Protocol，模型上下文协议）规范执行身份与Browser get_text声明；61b3cae57修复Artifact错误当前物理Turn范围，10正向用例63断言、原DB真实输入生产重放、真实110精确Sol/流式/HTTP200/EOF、Task11分57及Mission自然完成。前批17文件，15ZIP原成员911089B/ZIP701177B和两原截图；normal push92174/28b3eb→565b5e实际0、所有正常检查/secret0；独立2631/2881b3→ae0969实际0，remote/upstream/HEAD61b3、0/0/index空，用户178原状态/五indicesbytes保持。前批新895/899/903页都关闭，旧816绑定失效且旧服务0，用户页面未动。

全部旧原件冻结：上批6会话101消息/92表/736文件79652538B、4原runtime/observer/request/SSE trace、新原生下载8730/7471B（带(1)文件名），之前同名8503/6304B原件保持；更早3beb final6会话102消息/92表/740文件、baseline5会话83消息/42Project文件；更早主DB/三Tool表/6会话126消息/72历史、资源/记忆/下载和两个control DB完整保护。上批observer49067→f82ebd/0后service35799→41f1ce/0，110reader EOF、成对副本退休、原两权限来源bytes保持。当前HEAD/status和五indices原bytes保存在本批私有scratch。

已读：07当前panel/Tool显示及04扩展相关合同；前两批Recall与真实原101完整消息；mcp/materialize的元数据producer/schema/reader；overlay/utils/tool.ts的normalizeToolPartRecord/normalizeToolStatus/describeToolCall/Part、CardParts执行组计数、InlineToolPart状态与输出/附件、CardHeader、dialog/Card树调用点；当前运输协议中已交付MCP规范身份与deferred投影。已全仓检索现有mcpToolResultMetadata/McpToolResultMetadataSchema/metadata常量的定义和调用，尚未修改产品。检索仅生产UI源码，未运行UI测试。已读benchmark-debug-template/computer-use技能，仍不委托。

## 原事实、现象与未知

上批真实制作Session ses_hukUKwYcD7RJ44aq0yUD 的prt_g0VccK5z0008G9iLyMz3（message msg_g0VccK51g00xSmIFsojt）调用get_text，selector为#min-size-auto ~ dl:first-of-type/all=true，真实返回Element not found。原Tool state.status=completed，而producer metadata.mcp_tool_result.is_error=true；规范引用/default_mcp_tool_ref/provider_tool_name均保留。另有capability_search的真实tool-input-invalid failed Part prt_g0VccJshP00vF85pR0Cb，因此不能只见操作组1次失败便断言已计算MCP错误，必须核对准确组成员和该调用的实际图标/标签/原输出。当前只把原错误返回和代码缺口当调查证据，尚无本批专用页面与截图结论。

仓库materializeMcpToolResult以result.isError===true写唯一mcp_tool_result事实；默认、包MCP及普通Session/MCP App均沿该producer。现有严格McpToolResultMetadataSchema/reader可复用，不以wire名、输出关键词、最后错误或模型自述推断。UI共用describeToolCall只normalize(state.status)，CardParts按该display统计error，InlineToolPart也消费display.status。因此completed协议结果的工具错误可能被显示成功，需实际页面证实。原completed不是调度终态异常：Task和Mission均自然完成，MCP工具执行错误可以作为正常协议结果交给模型，不能为改颜色而重写Tool outcome或失败Task。

已查权威资料：[MCP 2026-07-28 Tools/Error Handling](https://modelcontextprotocol.io/specification/2026-07-28/server/tools#error-handling)。该协议区分JSON-RPC（JavaScript Object Notation Remote Procedure Call，JSON远程过程调用）协议错误和携带isError=true的工具执行错误。此次只核对这个结果语义，不升级协议版本或引入其余新能力。

## 调查与实施前约束

先启动本人独立、无凭据、零模型请求的开发/ui历史viewer，使用上批真实原DB的隔离副本，沿生产HTTP会话/完整Part/页面渲染；原Project资源只读，不制造Part/消息、修改原事实、给冻结Task追加入参或调用Provider。这个viewer呈现110次真实Sol业务产生的记录，不是合成网页/browser fixture或自动化测试。必须本人打开准确工具原始输入/输出、截图看实况，核对成功MCP与普通failed对照后再定稿。

根因/影响分析需覆盖default/package/project MCP全部producer和full/deferred transport；主会话/任务成员/折叠组/独立查看、正在执行/错误/取消/成功与重开；既有bash非零退出等结果语义不混淆。全部消费者只读取同一规范事实，不推断名字或文本。若只改展示，保留原Tool调用终态、原错误内容/附件/Protocol事件/模型输入输出、Task/Mission控制权威和持久格式，不新增schema/迁移、状态机、host gate或fallback。

风险：InlineToolPart目前把display.status同时用于状态装饰和已完成结果/附件/浏览器证据的可用性。若将MCP显示状态判为error，不能意外隐藏完成结果的实际内容或附件，也不能伪造ToolFailureCause。需明确原调用完成事实与显示错误事实，复用当前唯一primitive；先完整审计所有调用点，再选最小统一实现。不在当前分析未完成时直接补状态条件。

如果需要共享现有严格MCP metadata reader，先核对全部定义/调用和公共契约，优先移动或复用唯一实现，不在浏览器复制另一份schema、导入Bun/server或留下旧兼容导出。对非UI的共享数据合同变更执行聚焦正向测试；纯UI只用真实页面/本人截图、types/build等辅助检查，禁止新增或运行UI自动化。没有匹配的真实错误媒体分支时如实限定视觉覆盖，不以文本测试冒充。

所有原件和用户改动必须继续逐行/完整字节保持；viewer也要正常stop并join原进程0、实际模型请求0，不能只声称关闭。新spec/证据同步root/month/artifact索引并跑当前docs检查。结束前清晰commit/fresh fetch普通upstream merge/全部pending审核/normal push原0/独立remote0/0/index/证据与原件保护，然后下一批。当前实施方案未定稿，产品未修改，不能提前声明修复或视觉通过。

## 已完成根因、影响面与实施定稿

本人在独立57581开发/ui的真实完成Task中打开制作Session第二个11次操作组，展开准确selector输入并查看原Element not found输出。baseline-native-mcp-error.jpg明确显示该调用右侧成功勾；折叠后的baseline-native-group-count.jpg显示11次操作成功勾且未计错，第一15次组另有真实core错误1次失败。此证据证明此次MCP错误漏计，不能把第一组错误当作它已覆盖。baseline原exec89600实际exit0；receipt exited/exit0/0请求/无超预算尝试，未复制权限来源、未给历史输入。

根因有两处：materialize唯一producer已正确保存严格is_error布尔，但describeToolCall只投影state.status，组计数/成员/会话chip沿其判成功；大结果transport的boundedRecord候选键还遗漏mcp_tool_result，当元数据超过预算时可丢失该事实，导致折叠组和展开full Part呈现不一致。旧路径只修规范身份，没有消费独立的执行结果语义，故未根治。原未使用严格reader目前只有materialize定义，无其他调用/兼容要求，移动到host-neutral transport-protocol作为唯一实现，producer/UI/transport共享。

实施：1.原样移动MCP metadata常量/schema/reader到transport-protocol导出，materialize改import，不保留旧导出。2.boundedToolMetadata优先携带该严格小事实，再预算文件变化/其他元数据；full/deferred、历史/直播PartUpdated/Moved均覆盖；保持4096B预算及原Part字节。3.describeToolCall仅在原completed且严格is_error=true时投影展示error，取消只根据真实failure；命令非零合同保持。4.InlineToolPart继续通过已有normalizeToolStatus读取原调用终态，所有结果、完整raw、附件、浏览器事实、输入/输出折叠及真实FailureCause反馈条件保持；只有chip样式和公共计数使用投影展示status，不伪造失败对象、不把同一输出重复渲染成假异常。5.toolToCardNode移除重复终态switch，统一使用describeToolPart展示状态。

调用面：default/package/project/ordinary Session与MCP App共享materialize，无需改LLM wire/权限/队列/恢复/Task/Mission/occurrence或Provider请求；Message/ToolRequest/Progress/Outcome不改，无schema/迁移。消费者ExecutionEventRun/独立tool Card/成员摘要/dialog chip均沿同一display，pending/running/真实core error/取消/Bash非零仍原合同。底层完成结果内容可含附件，不能以展示error屏蔽。已审完Inline所有status分支，选择保留局部原status而非改所有payload分支；不存在新增影子持久状态。

验证：新增共享reader布尔正向合同；真实MCP client/server materialize用现有用例同时核对reader；修复已触及transport测试中旧content形mcp_tool_result夹具为真实is_error，参数覆盖true/false、小结果/大输出+大metadata、default/package及历史/live两事件，证明真实事实和字节上限。禁止UI helper/文案/DOM测试。跑聚焦非UI、三个相关types、Node Vite构建、docs；在fresh无权限副本viewer本人复核同一真实错误与成功、两组计数、中英文、重开与原文；真实错误媒体附件视觉分支没有原用例则明确未覆盖。原110真实Sol记录已足以重现此展示错误，本批不额外调用模型制造数据。之后正常关viewer/join0和完整旧原件保护，提交/同步/推送后下一批。

## 聚焦检查与真实基线

已通过61个正向非UI用例550断言：transport43/435、materialize16/109（真实MCP client/server）、共享reader2/6。首轮transport通过，materialize失败的直接原因是本人移动schema时误删该文件仍供Computer schema使用的zod import，backend typecheck也准确报告；两原失败日志保留，恢复唯一必要import后只重跑失败materialize和backend types，两者实际0。overlay/protocol types及Node Vite构建实际0（71895→e2e619/0，81秒），docs93c3b4/0。未运行UI自动化。baseline历史保护0525f9/0，92表/736文件/完整101消息/原下载bytes保持。

## 本人真实桌面复核与原数据结果

候选58313开发/ui（新无凭据DB副本），本人新Chrome915页：Task→打开制作成员完整Session→11次操作组。中文组明确1次失败，准确selector输入下仍显示原Element not found，右侧由成功勾变为出错，相邻实际成功get_text仍成功勾；英文Error/1 failed同样成立。展开输入、Raw/Readable切换、关闭成员页再打开、折叠组均实操；最终英文重开截图同时显示两组各1 failed。恢复简体中文，关闭915。baseline911页先前已关闭，用户页面未动。

final-native-en-raw.jpg首帧仍是Readable旧画面，只作时间线原件；重新读取准确状态后的final-native-en-raw-settled.jpg才显示真实Raw JSON，已本人查看。Copy Output按钮出现Copied反馈，但桌面工具Control_L+v明确报虚拟剪贴板没有数据，本批不据此宣称复制字节验收通过；输入框保持空且未发送。该工具限制不影响已有输出原文、Raw切换和公开接口的字节/数据验收。此修复不改copy实现，不用假成功记录覆盖失败。

生产HTTP（Hypertext Transfer Protocol，超文本传输协议）接口核验615f7a/0：58条制作完整消息与冻结MessageStore原数据完全相等；28个真实MCP结果全部经历史conversation及full Part核对，其中1个is_error=true、4个deferred。所有原完成状态和完整Part保持，错误Part精确prt_g0VccK5z0008G9iLyMz3。公开接口与桌面是同一独立候选服务。此处检查原数据合同，不是DOM/组件/UI自动化。

无媒体附件的真实MCP错误只有上述文本分支；媒体错误附件视觉未覆盖，成功媒体保持原生命周期路径并由已有真实MCP物化附件用例验证，不把它说成错误附件端到端。运行中/取消未制造新记录；共享状态投影仅completed+严格true，其他状态按原normalize/真实failure；本批未复验新的Task调度，原110精确Sol业务已完成且原件保持。两个viewer都未复制凭据或模型目录，实际0请求：baseline89600→0bfbc4/0，candidate62042→e07229/0，receipt exited/exit0/无超预算尝试。

## 提交前保护与范围

候选viewer正常退出后，全历史保护69432→c86608/0：上批全部92表/736原文件/101完整消息、原下载及trace，与更早baseline/final及主历史全部保持。final docs 696cd1/0，当前包文档检查354 operations；相关文件diff --check通过。21文件范围含共享唯一reader、两个后端producer/transport、三个UI消费者与两个聚焦测试文件/共享合同测试、两架构合同、调查与三索引及五证据文件；25ZIP成员原1583922B/ZIP1287924B和两直接原截图。共享三索引仅暂存HEAD加本批一行，保留用户活文件原差异；另两历史索引原bytes不动。此批仅修复真实错误呈现及错误事实传输，不更新版本或发布。
