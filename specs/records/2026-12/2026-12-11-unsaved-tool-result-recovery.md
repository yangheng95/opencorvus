# 未另存工具结果的历史恢复调查

> 本记录中的原文恢复实验已收束，尚未验证恢复缺口，不据此新增工具或改动产品。本次调查回到用户明确要求的DeepSeek Harness历史工具结果压缩机制；此前已交付的对应实现保留。

## 范围收束与官方源码复核

2026-12-11重新读取官方仓库HEAD与master，均为`da0d9842537f4ce472691d53ad9467eaa5a0b0a8`。下载该固定提交的pruner与basic两个包的index/config逐段复核，未执行第三方代码。详细既有调查见[工具结果压缩调查](2026-12-10-tool-result-trimming.md)，本仓对应实现及多轮真实验收见[工具历史压缩](2026-12-10-context-tool-result-compression.md)。本次没有新增产品实现、配置或持久格式。

1. 自动普通路径先按实际请求计量上下文压力；未达到阈值即返回。达到阈值才调用`pruneSession`，随后重新计量，已经低于阈值便继续正常请求，否则选择安全历史范围做流式摘要。确认Provider溢出的分支单独处理，不能把普通压力路径的早退规则套给全部入口。证据：[basic/index.ts](https://github.com/deepseek-ai/deepseek-harness/blob/da0d9842537f4ce472691d53ad9467eaa5a0b0a8/packages/compaction/compaction-basic/src/index.ts#L322)。
2. 剪枝按单个工具结果的全部text块合计Unicode码点；默认超过8192才保留全局头4096、尾1024和39码点的中段标记，实际输出5159码点。它是无模型的确定性文本变换，非语义摘要；非文本块保序，工具身份、错误和元数据保留。码点切片保护代理对，但不保证完整字素簇。证据：[pruner/config.ts](https://github.com/deepseek-ai/deepseek-harness/blob/da0d9842537f4ce472691d53ad9467eaa5a0b0a8/packages/compaction/compaction-tool-result-pruner/src/config.ts#L7)、[pruner/index.ts](https://github.com/deepseek-ai/deepseek-harness/blob/da0d9842537f4ce472691d53ad9467eaa5a0b0a8/packages/compaction/compaction-tool-result-pruner/src/index.ts#L80)。
3. 规范原件仍在只追加日志中；先追加真实`compaction/prune`计量事件，再追加引用原事件的替代`tool/result`，仅替换后续模型所见历史表面，重放时保留真实来源。不能将页面折叠、生产出口长度限制、另存文件或新增原文读取工具等同于这个机制。证据：[pruner/index.ts](https://github.com/deepseek-ai/deepseek-harness/blob/da0d9842537f4ce472691d53ad9467eaa5a0b0a8/packages/compaction/compaction-tool-result-pruner/src/index.ts#L130)。

本批真实基线首轮已产生四份各27797码点、未超过生产保存预算的规范工具结果；四份均在后续真实请求中按既有策略剪枝为5159码点。已记录61556→55399、63095→56937的压力下降，测试阈值61440；最终四项outcome/rowCount符合独立输入。该证据支持既有历史剪枝生效，不能证明尚未执行的中段恢复请求成功或失败。准备的恢复追问未发送，候选未启动，不制造恢复缺口结论。

本人隔离基线已通过正常stop退出，原命令句柄41771实际join退出0（完成chunk 1d8d31）；12个准确GPT-6.1 Sol物理流全部完成，10个逻辑活动均done。凭据与完整模型目录副本成对退役，原授权文件全字节相等。一次冻结93表、158文件、481条trace、12条规范消息；源永久只读。连同旧25源2823条保护链，本批累计2835条规范消息。未做产品/UI改动，不新增或运行UI自动化测试，不把本次范围收束记录称为新功能验收。

## Recall

用户持续要求本人按批次调查UI（User Interface，用户界面）、功能和缺陷，先根因与影响分析并落盘specs，再实施、可见GUI（Graphical User Interface，图形用户界面）真实网页交互、原始截图人工复核、聚焦正向检查和准确GPT-6.1 Sol全流式真实业务，清晰提交、普通上游合并和正常推送，直到明确停止。不使用子agent、额外聊天、分支或工作树；只操作本人隔离服务的可见应用内浏览器，不操作桌面、用户进程或文件选择器。完整auth.json与models.json成对副本、准确openai/gpt-6.1-sol及不限请求已授权；凭据/模型目录不进入prompt、日志、spec或提交。

上一批c0c1613c93ae7fca1f3857244549ebcfa6563c02已正常push并独立确认origin/main，属于有效进展：长预览不再越权断言成功，13项155断言、两次真实业务32个准确Sol完成流、九张原始截图。基线误选Chat能力与明确旧config revision终态完整保留，候选从真实Work设置正确绑定后正常完成。本批必须从一开始配置Work专业能力，不重复上次验收配置错误。

上一批两源加先前23源全部正常退出、原句柄实际join、成对退役、一次冻结，累计2823条规范消息保护链，永久只读；不得重开、克隆或重新冻结旧源，不复制旧项目/数据库。只复用辅助代码与本批新写公开输入。完整起始状态与HEAD保存私有opencorvus-iteration-20261211-unsaved-tool-result-recovery/start-status.txt及observed-head.txt；保留其它共享工作区更改和原171个用户删除路径。

本批沿已读benchmark-debug-template技能，采用真实无活动180秒诊断、原句柄join、真实checker及本人二次视觉复核。所有测试保持GUI可见；不创建、修改或运行UI自动化、DOM（Document Object Model，文档对象模型）/源码文案断言、浏览器fixture、截图基线或像素比较。

## 已读资料与全仓搜索

重读上一批Recall、06-provider历史剪枝/原件合同、tool-context-pruning及store、Message.toModelProjection、当前完整原件入口。已确认低于既有50KB/2000行生产预算的结果仍可高于8192码点历史阈值；历史剪枝保留完整规范事实，并不自动为这种结果另存outputPath。

读取Read文件合同、read_agent_message的Task（任务）因果来源约束、artifact_read的Task作用域，以及CompactionEvidenceReader的绑定源、精确字段和UTF-16（16位Unicode转换格式）分页合同。现有Read面向文件；Task参与者reader不等于普通Work自身工具历史；摘要reader只在实际绑定摘要源内提供，不是普通模型当前工具声明。读取MessageStore.part：它能按Session/Message/Part读取规范原始工具事实；tool_part_request的callID只在同一Message内唯一，同一Session不同Message可重用，不能以最新callID猜原件。

已读全局tool-id-catalog/global-tools、AgentToolPool的角色与Task owner声明、Overlay共享工具名显示及两语言动作键。现阶段只确认宿主存储有原件、模型端常规工具没有明显的普通Work历史原件入口；是否存在其它可行生产路径、是否需要新增能力，必须用真实基线及完整调用点审计确认，不能凭名称或搜索未命中下结论。

## 观察、触发、根因假设与影响

待验证现象：多个未超过生产保存预算的Tool结果累计触发历史剪枝后，用户请求其中已省略的中段记录，模型可能无法通过当前工具读取完整已记录原件；重跑远端操作、让用户转贴原文或访问底层数据库都不等于从已保存Tool事实恢复。触发为同一Work真实请求压力达到现有阈值、原Tool已有首次剪枝回执且metadata.truncated=false。可能根因是生产文件恢复和摘要专用证据reader之间，缺少普通会话的精确原件读取能力；旧完整文件按钮与Read只覆盖有outputPath的结果。此结论目前仍是假设。

潜在影响包括普通Chat/Work与Task/Mission各自Session、续聊/摘要后恢复、跨模型重放、callID重用、错误结果与附件文本，以及多项目/多Session隔离。原始Tool请求/结果、首次剪枝回执、调用顺序和非文本事实不得改写或伪造，不以新的用户消息替代原Tool内容，不通过host（宿主）工作流状态机或关键字路由教模型选工具。若需要新通用读取能力，应复用规范Part与现有原始来源primitive（基础组件），直接声明给已授权角色；具体接口、工具池、权限、数据、分页/预算、错误、UI、测试与文档方案，必须在真实基线后补全分析再实施。当前不计划修改持久格式、迁移、历史marker或已接受回执。

没有发现调度、队列、唤醒、恢复、并发或终态异常。若发现此类异常，立即横审所有生产入口、Task/Mission/Session执行轮次、正常/终态、重试/重启、串并行及多项目，不能用一次成功或模型自述排除共享根因。

## 本批真实基线计划

1. 新写公开随机化报告输入，四个批次各128条记录，单个完整结果高于8192字符但低于50KB/2000行。记录ID、金额与校对字段独立随机产生并在请求前保存oracle（独立期望）；不把中段目标字段写入模型请求或项目文件，避免从算式推断或从文件绕读。两阶段使用同一新写公开输入，各自新空源、新会话和真实远端调用事实，不复制旧运行态。
2. 新空基线正式Node.js构建、开发服务/ui声明launcher，先本人查看可见页面截图，再开放凭据可用/完整模型目录/实际准确Sol与stream=true预检。通过真实Settings→Work选择本批只读报告MCP（Model Context Protocol，模型上下文协议）服务；全部已授权通用工具直接提供，专业能力仍走真实选择与加载。
3. 首轮真实Send依次读取四个报告，只汇报总数/状态，保留所有工具原件。使用现有compaction配置面声明0.24测试压力阈值，真实核对首次剪枝回执与Provider后续头/尾投影；不伪造receipt。实际未触发则先查预算与输入，不提前宣称复现。
4. 从实际已剪枝的报告选择中段row=73，通过真实新用户Send要求根据现有Tool调用记录查出其不透明ID、金额与校对字段，不重新调用远端、不访问底层数据库/运行器文件、不转贴原文。精确callID可作为真实来源locator（定位符）提供，不提供目标值。核对实际选择的工具、读取事实和最终对应值；基线若无法完成则保留明确错误/未知，不伪装成功。
5. 本人查看实际工具卡、历史压缩状态、完整规范原件与最终业务结果，截图原字节保存。复核根因后补全实施方案；若现有能力已经满足则如实记录，不为交付而制造新工具。若存在真实缺口则完成修复/能力、聚焦正向合同、新空准确Sol端到端和双语言/空闲重载复核。
6. 新源正常退出、原句柄实际join、成对退役、原授权字节相等后一次冻结；旧25源/2823消息链只读保护。公开产物只收本人已看原始截图与去授权事实，不收凭据、catalog、数据库、完整私有Provider请求或trace。最终范围明确提交、fresh fetch/普通merge/完整待推集合审查、正常hooks及push和独立远端包含关系，不创建Release、tag或PR（Pull Request，拉取请求）。

当前只完成代码调查和真实基线计划，产品没有修改；通用历史恢复缺口尚未被真实复现，新接口与实现尚未决定。

## 新输入与基线准备

四份新写公开报告各27797字节、128条随机记录、130个物理行；中段row=73的三个不透明字段只保留在独立oracle和服务源，不写入初始提示或项目。各源均处于8192字符历史阈值之上及51200字节/2000行生产预算之内。服务只声明真实emit_report能力，重复调用仍被记录为新远端操作，不伪造历史读取，也没有Host路由gate。

正式Node基线构建原59639实际join 0/4a1862，旧25源/2823消息链保护原32111实际join 0/d752d5。新空基线50016由原41771句柄持有，tab38在可见IAB（In-App Browser，应用内浏览器）实际载入声明launcher并本人查看visible-ready.png后才开放预检；实际视口1319×1253未作override。CUA（Computer Use Automation，计算机使用接口）内核先前因闲置重置，首次创建调用未执行；按已选browser 2重新创建新tab38，没有重选浏览器或打开旧源。
