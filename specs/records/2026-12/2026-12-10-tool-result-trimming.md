# 工具结果压缩：DeepSeek Harness 调查与方案纠正

> 2026-12-10用户纠正：“调查deepseek harness怎么做工具结果压缩的，你误解我的意思了”。此前工具执行出口截断方案不代表该需求，已停止扩展；下面旧方案与实验仅作为可核对的调查历史保留。本文最初交付时只有机制调查；后续实现与真实验收见[工具历史压缩](2026-12-10-context-tool-result-compression.md)，不得将下文当时的“尚未实施”读作当前产品状态。

## 2026-12-11 重新核对与范围纠正

重新执行官方仓库 `git ls-remote`，HEAD和master仍同为 `da0d9842537f4ce472691d53ad9467eaa5a0b0a8`；重新阅读固定提交的pruner index/config与basic index/config。结论仍为：普通完整请求达到压力阈值，才对当前历史表面中的大工具结果做无模型剪枝；重新计量，足够即继续正常请求，否则才摘要。单个结果所有文本块共用8192码点触发阈值，保留全局头4096、尾1024，中间标记39码点，共5159码点；非文本块保序。原事件仅追加保留，替换结果引用原事件并持久重放。确认上下文溢出和显式手动压缩有不同入口，不能套用普通压力的全部早退规则。

当前OpenCorvus已有对应交付 `f065f4877c113174ac5078d9674e58a6357dc3ab`，不是本次新实现：`tool-context-pruning.ts`拥有唯一剪枝策略，`tool-context-pruning-store.ts`记录不可变决定，`Message.toModelProjection`重放模型视图，`session/loop.ts`在压力路径重新计量后决定是否摘要。已有版本16保留数据迁移及原件可读合同。既有真实验收包括工具历史21970→5159码点、压力75361→56902，以及剪枝后仍需摘要的66752→49378；详细原始运行证据和失败记录在上述实现规格，不用源码存在或模型自述代替运行证据。

本轮误偏到run_script返回说明和内部调用预算，并非该机制的必要实现。相关未提交产品/测试/架构差异已先独立保存、逐项审查，再仅反向应用本人这三个文件的精确patch；未改Read.txt，未回退f065或并行工作。已完成的真实实验和未执行项单独保留在[调用契约调查记录](2026-12-11-run-script-call-contract.md)，不作为历史压缩的新功能交付。重新核对官方机制未新增生产代码、配置、迁移或模型请求；不将保留原始运行数据误称为继续实施该偏离方案。

## Recall

最新目标优先调查DeepSeek Harness（智能体运行框架）如何压缩工具历史及与compaction的关系，不能再把单次工具output长度限制当作已完成。未获授权创建Codex子agent，本人独立调查。旧测试Task创建前已通过真实页面停止父会话：规范Part只有capability_search及panel_expert_squad_inspect，两者completed，助手error终态，没有Task创建调用。普通Work已自然完成；服务75106→fe86c0/0，18个物理流均settled/EOF，15个逻辑活动14done/1用户改向后的aborted，0failed/重试；授权副本成对退役且原文件全字节一致。后端27项、重复10项、扩展Task归属11项正向检查和类型检查均通过，但只能证明旧方向局部行为，不能作为本次正确目标验收。

纠正后的处理：保存并审查本人的精确改动，只撤回本批新增的工具出口裁剪实现、专用测试及对应架构说明；保留并行7ecb29dac及此后其它未提交代码/界面/协议修改。调查结论与新方案先落本记录，不修改当前架构事实；真实压缩实现、迁移分析和多轮验收仍待完成，不包装成交付完成。

用户新增明确要求：“我需要你加入工具结果裁剪的功能并进行多次测试”。本批优先实现自动处理长文本工具结果，在模型实际请求、原始结果保留和继续读取上完成多轮真实验收。沿用当前工具结果机制，不能因为已有截断函数就假称新功能已交付，也不能再造平行的裁剪器。具体阈值/设置或手动历史裁剪入口未由用户指定；先调查当前实现和真实缺口，再决定最小完整方案。

原持续目标仍active：本人按批次调查、完整根因/影响分析落规格后实施，保持可见GUI（Graphical User Interface，图形用户界面），只用应用内浏览器原生网页交互和本人查看的原始截图，不操作桌面/系统文件选择器；不用Codex子agent、额外聊天、分支或工作树。用户已授权现有auth.json与完整models.json成对使用，准确openai/gpt-6.1-sol、全流式、请求不限；不在prompt/日志/spec/提交中泄露凭据。禁止UI（User Interface，用户界面）自动化测试、DOM（Document Object Model，文档对象模型）/组件/源码文案/快照/像素断言，非UI改动须聚焦正向真实合同检查，不能用模型自述、mock（模拟）或fixture-only（仅夹具）冒充端到端。

前批76437daaf2180eac412063988c2e2dd64a81bd63已修两个交付列表丢失原路径，8文件、真实Task/程序/六资源/两下载、28原JPEG均验收；原push63167→340723/0。结束旧checker假定HEAD不并发前进，实际另一个已获用户“发布新版”授权的任务提交b3b185d63并推进远端。512398/0以不可变本批提交核对真实远端包含76437daaf、五用户索引文字/改动和本任务文件保持；并行发布在三索引顶部插入两行且统一CRLF（Carriage Return/Line Feed，回车换行），保留实际差异，不用换行差异要求回滚别人工作。首个严格HEAD和后续错误“仅尾追加”假设的失败回执保留，不能假称首次结束检查就通过。

开始基线b3b185d63d8788cba5d0a6fd5c88a0f3e8eb43de/upstream一致，版本0.1.64准备提交已变更版本投影及css-what/protobufjs依赖。旧0.1.63正式UI构建不能冒充当前依赖构建。工作区180条包含171用户删除、五索引、三个未跟踪目录和并行发布记录修改，原文/状态已保存隔离scratch；不改发布任务的文件、tag（标签）或CI（Continuous Integration，持续集成）发布流程。所有旧源正常退役并一次冻结，规范消息保护链2441，永久只读，不重开、克隆或重冻。

## DeepSeek 官方源码调查（当前结论）

以实际 `git ls-remote` 返回的master提交 `da0d9842537f4ce472691d53ad9467eaa5a0b0a8` 为锚点，读取8个官方源文件/文档共105979字节（f8eee3/0），包括pruner的index/config、basic的index/config/region/summarizer和compaction子系统文档。GitHub API（Application Programming Interface，应用程序接口）匿名请求遇403限流，改用公开Git引用及固定提交raw文件，不使用新凭据；没有执行下载的第三方代码。资料是官方deepseek-ai/deepseek-harness，不把第三方token-optimizer的能力归到官方实现。

### 1. 触发与两阶段流程

`compaction-basic/src/index.ts::compactPressure` 先用当前路由和完整请求envelope（请求封装）测量压力。只有达到阈值后才调用可选toolResultPruner；然后用同一个meter重新测量，回到阈值以下即返回，不进入摘要。仍有压力时才选择平衡历史区间，逐字保留近期尾部，并调用流式摘要器。故“工具执行完就按50KB截断”不是其机制。

确认 `CONTEXT_WINDOW_EXCEEDED` 的恢复是另一路：先剪枝、再按零保留预算选择最大安全平衡范围进行历史压缩；它没有照搬普通压力路径的阈值早退。显式 `compactNow` 也有自己的维护事务，不能把所有入口说成同一固定流水线。

源码：[压力与溢出入口](https://github.com/deepseek-ai/deepseek-harness/blob/da0d9842537f4ce472691d53ad9467eaa5a0b0a8/packages/compaction/compaction-basic/src/index.ts)。

默认普通压力阈值为 `floor(min(W*0.8, W-O-65536))`，近期保留预算为 `floor((W-O)*0.16)`，W为模型上下文容量，O为实际请求输出预留；可按精确Provider/Model覆盖。字符预算不等于token预算，最终是否继续摘要由meter的完整请求计量决定。不能仅凭结果文本长度宣布已解除上下文压力。

源码：[策略与预算](https://github.com/deepseek-ai/deepseek-harness/blob/da0d9842537f4ce472691d53ad9467eaa5a0b0a8/packages/compaction/compaction-basic/src/config.ts)。

### 2. 工具结果具体怎样缩短

官方pruner不调用LLM（Large Language Model，大语言模型）理解语义。它把同一工具结果中全部text块的Unicode码点数合计，默认超过8192才改写；保留全局前4096、后1024个码点，中间插入固定省略标记，标记只插一次。预算跨文本块计算，图片和其它非文本块按原顺序保留；调用身份、步骤、错误及metadata保留。码点切片保护UTF-16代理项对，但不保证组合字素完整。配置验证要求“头+标记+尾”不超过阈值，保证一次缩小即可稳定。

源码：[pruneContent](https://github.com/deepseek-ai/deepseek-harness/blob/da0d9842537f4ce472691d53ad9467eaa5a0b0a8/packages/compaction/compaction-tool-result-pruner/src/index.ts)、[默认预算与验证](https://github.com/deepseek-ai/deepseek-harness/blob/da0d9842537f4ce472691d53ad9467eaa5a0b0a8/packages/compaction/compaction-tool-result-pruner/src/config.ts)。

### 3. 原始事实、当前投影与重放

pruneSession扫描当前surface（模型可见历史表面）的tool/result节点。原始事件继续留在仅追加日志；每次改写先追加compaction/prune，记录精确被遮蔽节点及其旧token估价，再追加引用原事件的替换tool/result。替换只改变content，旧原文不会与预览同时送入模型。后续请求、重启重放和token计量都消费同一事件派生的surface；不是只改变UI（User Interface，用户界面）显示，也不是把历史原件删除。

较早节点改变会使该位置之后的KV（Key/Value，键值）缓存前缀失效。替换无法持久记录时明确失败，已提交的前序替换仍是事实，不能声称全扫描原子回退。这些是迁移设计必须考虑的真实代价。

源码：[pruneSession](https://github.com/deepseek-ai/deepseek-harness/blob/da0d9842537f4ce472691d53ad9467eaa5a0b0a8/packages/compaction/compaction-tool-result-pruner/src/index.ts)、[官方包合同](https://github.com/deepseek-ai/deepseek-harness/blob/da0d9842537f4ce472691d53ad9467eaa5a0b0a8/packages/compaction/compaction-tool-result-pruner/README.zh.md)。

## OpenCorvus 对照与重新定位（尚未实施）

已全仓搜索 `toolOutputMaxChars/compactToolOutput/projectPrunedHistory/prunableToolParts`。当前三种东西必须区别：

| 机制 | 当前真实入口与行为 | 与目标的差距 |
| --- | --- | --- |
| Tool出口Truncate | 原工具执行后按2000行/50KB生成预览并保存outputPath | 处理单次工具返回体积，不能代替压力触发的历史压缩 |
| compactToolOutput | Message格式化器有可选toolOutputMaxChars、70/30头尾文本裁剪 | 全仓没有生产调用方传入该预算；不能把定义存在当作运行能力 |
| projectPrunedHistory | 仅在已接受checkpoint的精确covered_parts范围内投影compacted标记 | 是摘要成功后的已覆盖历史清理，不是摘要前先缩小大工具结果 |

当前根因是能力所处层级与时序错误：旧方案改了生产者输出边界，没有改完整请求压力决策、当前历史投影、持久重放和摘要调用的数据流。用户要求的能力应放在现有上下文预算/compaction链路中。DeepSeek提供的是机制参考，不能照搬其新tool/result协议到本仓规范Tool outcome或再建立平行配置。

实施前需要完成的设计：复用当前RequestBudget和配置面，确定工具结果压缩的显式持久事实与唯一模型投影；原Tool Part/附件/来源/错误事实保持完整可读，压缩记录由真实编排参与者产生并在UI可查看。普通对话、Work、Task编排与worker、Mission和重启恢复必须消费同一投影。预检、实际Provider请求、流式摘要器和预算计量必须一致；若压缩足够，形成明确pruned决策继续正常调用，否则才进入既有checkpoint摘要事务。已有接受checkpoint前禁止删除历史的合同仍有效，不能把“删除原文”当预摘要压缩。

若新持久事实需要schema或数据格式演进，必须先按当前存储架构设计保留用户数据的版本化自动迁移；不能无迁移直接加标记，也不能只在内存记“已经压过”。配置参数和默认值需在此合同中决定，不先复制DeepSeek的8192/4096/1024或65K余量。

后续聚焦正向验收应覆盖：正常压力下完整原文；压力触发后明确pruned决策及实际请求缩短；仍超压后的流式摘要与已接受checkpoint；多text块/Unicode/富内容身份；连续多轮稳定投影；重启后同一投影及原件恢复；Session/Task/Mission执行轮次和多项目隔离；明确取消/持久化错误合同。真实页面必须可见并截图人工复核；多次准确Sol端到端请求须核对实际wire、预算与持久事实，而非模型自述。上述目标尚未实现或验收。

旧实验收敛：基线源20规范消息、92表、159文件、306trace已一次冻结；修复方向源18消息、92表、160文件、273trace已一次冻结，永久只读。原2441消息保护链实际91a61c/0，基线只读保护2843ec/0。一次冻结checker误把未生出commit的Git仓库当成有HEAD、一次保护checker的Windows路径排序假设失败，均修复工具后完成原事实全字节/全行校验，没有重跑旧业务源或重冻覆盖原件。

## 已撤回方向的历史调查（以下非当前实施方案）

### 已读、全仓搜索与现状

已读根AGENTS.md、benchmark-debug-template、前批Recall/最终证据/并行发布Recall，当前04-extensions、06-provider和task-control-plane相关工具结果、原件、执行轮次、Provider与活跃工具事实合同。搜索Truncate.output/定义调用、toolOutputMaxChars/compactToolOutput、projectPrunedHistory/prune、result.metadata.truncated、prepareProviderTool/toModelOutput、materializeMcpToolResult、wrapExtraTool/normalizeToolResult、Read的offset/column/limit及现有纯后端测试。

当前唯一Truncate.output位于tool/truncation.ts：默认2000行、50×1024 UTF-8字节，默认保留tail，可选择head；超限保存Session/Task所有权下完整文本，要求当前执行面有Read且允许读取目标路径，返回预览、完整路径及truncated标记。清理器从Tool request/outcome/progress和Permission执行结果读取outputPath引用，不应因裁剪丢失原件引用。Tool.define在工具自行声明metadata.truncated时沿其自身合同，否则调用该实现；普通MCP（Model Context Protocol，模型上下文协议）和三个Skill文件加载工厂也有现成调用，不得复制另一个策略。

SessionLoop.wrapExtraTool当前执行后仅normalize/materialize/stamp，静态看未接相同裁剪。这条投影/原生Task/扩展生产入口是否存在实际超限，需要真实调用确认；不能只按函数命名宣称缺陷。prepareProviderTool保留已有toModelOutput，默认才使用Message.toolResultToModelOutput；后者同时处理live和persisted replay，并将文本附件完整解码加入模型结果。需要核对实际模型收到的内容是否仍有旁路、是否与持久Tool Part及附件事实一致，不能仅看UI或metadata.truncated=true判断已裁剪。

现有行裁剪按完整行加入预算，单行本身超过字节上限时可能没有有效正文预览；Bash还有真实stdout/stderr/exit envelope及live预览，必须保留实际退出结果，不能把该显示缓存当最终结果。Read已支持1-based UTF-16 column及offset/limit，单行继续读取无需先发明另一个文件协议；恢复提示和实际模型声明须一致。历史compaction（上下文压缩）的toolOutputMaxChars和已接受checkpoint后的prune另有明确覆盖合同，本批不无证据地改写历史消息或把它替换成前置删除。

已检索shell-command-result、process-authority-runtime、tool-output-retention及tool-result-recovery相关后端合同；它们不是网页测试，不作为视觉验收。一次猜测不存在06-tools.md/truncation.test.ts的只读路径失败已纠正为真实文件，不代表产品失败。当前尚未实施产品修改、尚未开始本批真实模型请求；以上静态风险需要下面的实际checker证据。

## 功能边界与多轮验收计划

输入为真实工具产生的原始长文本/结构化文本及其当前执行身份、附件和权限。期望输出是明确有界、有实用正文的结果预览及可验证的完整原件身份；小结果保持原值，截断处不损坏合法Unicode，原始stdout/stderr/退出码与原件可读性保持。当前裁剪标记必须对真实用户与模型可见，不合成/隐藏消息、不写两套历史，不让host（宿主）按关键字替模型选择工具/流程，也不新增非流式LLM（Large Language Model，大语言模型）调用。复用已有阈值、权限、保存路径和读取基础能力；是否需要新增配置或公开接口尚未知，若需要先补全全仓影响分析。

先用隔离空环境/公开合成数据建立真实运行链路，使用当前开发服务/ui和新正式Node构建，保持可见应用内浏览器。模型任务启动前分别核对Provider凭据usable、完整模型目录projected、实际请求准确Sol/streaming。只可用API（Application Programming Interface，应用程序接口）创建空上下文与做预检，业务要求由本人原生Send产生；不注入模型消息或伪造工具结果。长结果可由实际本地进程或真实本地MCP服务产生合成资料，必须经过产品原执行、持久Part和下一次Provider请求，不能仅用夹具返回值声称端到端。

多轮至少覆盖：小结果/精确边界的正向完整值；超过行数的多行结果；超过字节数的超长单行及多字节/补充字符边界；同一会话多次调用和分离会话的原件恢复。按实际缺口覆盖普通内置、MCP/投影扩展、live与历史replay；若Task执行身份的路径受改动，增加真实Task及既有独立验收参与者路径，仍不委托Codex其它agent。每个真实任务以具体业务字段/金额/首中尾记录等独立oracle（判定依据）检验结果，模型声称“已裁剪/已读取”不作为通过依据。

聚焦正向后端检查验证精确输出、有效UTF-8、保存的全部原字节、metadata/路径/错误合同、后续Read列续读及真实Provider Tool结果与规范Part的一致性。若原件读取依赖更深的附件/Task所有权或公共契约，先审计定义、所有调用与当前架构，不用fallback（后备路径）、第二配置、影子状态或已被否定的旧协议。UI仅真实展开工具结果/原件、阅读、截图本人复核；不新增/运行UI自动化。多次真实流式调用与局部测试分开记录，失败须修复根因并重跑原验收。

## 实施前分析要求与未决项

当前可观察用户需求是长工具结果需要裁剪且多次实测；真实失败现象、直接触发、模型实际收到的超限位置尚未知。数据/控制流静态候选是投影入口接线、整行预算处理、custom toModelOutput与文本附件扩展；既有函数已覆盖部分路径，不能重复造截断器或把模型摘要当修复。实施前必须补齐实际样本、直接触发、根因、旧路径未根治原因及所有生产调用、公共合同、原件/持久数据/清理/测试/文档/交付与风险。无证据之前不改产品或默认阈值。

本批暂不涉及schema（结构）/持久格式、模型目录、发布和架构重构；这些若被实际根因触及必须另做迁移/原数据保留分析。当前无调度/队列/唤醒/恢复/并发或终态异常；一旦发现，立即横审全部生产入口、Task/Mission/Session occurrence（执行轮次）、正常/终态、重试重启、串并行与多项目，不能以单例/模型行为降级。

所有测试保留原exec句柄，依赖动作必须等实际退出0；按真实180秒无活动诊断，不将总运行时间设为失败或重启源。完成后正常stop observer/health/source及原join、成对副本退役和原授权文件全字节核对；规范消息/结构/行/文件/目录/Git/全部trace只冻结一次并只读保护。安全证据排除凭据、完整目录、数据库和私有请求；新增规格同步根与相关README及当前docs:check。范围提交、fresh fetch/普通upstream merge、完整待推集合审查、正常hooks/push和独立真实远端核对。并行发布可继续写其记录，结束核对以本任务准确提交与范围为准，不因其它已授权工作的HEAD或换行进展要求回滚。

## 实施前根因与影响结论

2026-12-10基线：独立当前0.1.64 Node构建43286→e7ac56/0后，原source99566保持可见应用内浏览器14、端口56295；完整成对授权与准确流式Sol预检通过。原生Send先遇本批MCP尚未分配给Work的明确installed_unbound合同；本人在真实Work设置中只勾选合成ledger连接，下一真实用户轮次加载成功。它是验收环境准备遗漏，不能当作裁剪缺陷或绕过权限。探针第一次因本人少写一个闭合括号失败，修正后baseline-probe-repaired=9d9099/0，保留失败日志。

真实147539字节/2105行MCP结果保存完整、Part预览51528字节（正文预算加恢复提示），下一实际Provider请求与Part逐字相等；247字节小结果亦逐字相等。真实240243字节单行MCP结果只剩339字节提示，正文为空；150010字节单行后端生产探针同样复现，原件逐字完整。直接触发为一行超过剩余UTF-8（Unicode Transformation Format，Unicode转换格式）字节预算；根因是Truncate.output只收整行，第一行即break。旧算法虽然限制了体积和保存原件，却完全丢掉这类常见压缩JSON/日志正文预览。修复必须用剩余预算保留方向一致的完整Unicode码点片段，累计真实字节和换行，保持原件全量及原有tail默认语义。

全仓五处现有Truncate.output调用覆盖Tool.define、普通MCP与三个Skill文件工厂；wrapExtraTool在相同持久结果入口只normalize/materialize/stamp，缺同一裁剪步骤，生产控制流证据明确。投影/原生Task工具可能返回任意长output，当前实际Task超限样本尚未取得，须后续真实Task和后端原生产wrapper检查；不将未跑场景写为通过。将Tool.define已有“工具自行分页时尊重metadata.truncated”合同提取至同一Truncate.result，投影wrapper复用它并传入已解析的同一Session执行权与权限面。保留已执行调用缓存、原MCP App结果及生命周期顺序，裁剪放在原件/附件物化之后、标准结果持久化之前；不改调度、重试、状态机或调用身份。

prepareProviderTool的custom formatter目前在真实普通MCP下一请求和历史重放未复现旁路，保持现状；Message文本附件使用现有MAX_TEXT_DECODE_BYTES=200000且经统一编码解码器，先前“全文扩展可能无限”的静态猜测已排除。用户上传/工具附件的多模态身份和现有20万字节解码合同不在本批标量output预算内，不创建第二原件或修改摘要/历史压缩合同。

公共Result/Options、阈值2000行/51200正文UTF-8字节、metadata.truncated/outputPath、Session/Task项目原件路径与Read授权/拒绝合同均保留。恢复提示补上Read现有column参数；单行大结果可按返回offset/column读取。数据与清理器仍只引用同一完整outputPath；不改数据库schema或持久格式，无迁移。新增纯后端正向测试覆盖小/精确边界、行数/字节、head/tail多字节切口、Bash退出包络、原件字节、连续轮次与多项目、标准工具/投影wrapper；真实页面另验收MCP和实际模型字段，不新增UI测试。文档更新当前扩展契约，索引/文档检查、限定提交正常同步推送。

风险：提示额外字节不计正文预算（既有合同）；部分行片段不应被误称完整JSON；UTF-8切口要收缩至码点边界，不能用replacement character补破坏；保留metadata.truncated已有自分页工具的合同，否则会制造第二原件和丢失原退出语义。没有新配置、非流式调用、合成消息或host路由。并行已授权engine提交7ecb29dac只新增其它控制段落，本批保留其全部代码，不将其测试/改动混入本批提交。
