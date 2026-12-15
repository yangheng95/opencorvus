# Harness 文件观察与结果交付

## Recall

- 2026-12-15 用户要求「持续迭代挖掘、复现并修复 OpenCorvus Harness 中不直觉、不一致、冗余或影响正确性、效率与可靠性的问题」「先按 P0、P1、P2 落实本轮评审的 12 项」「把重框架按照可靠的等价的轻框架实施，积极做减法」。每轮需调查、复现、方案、根因修复、聚焦回归、复审、范围提交、安全推送，继续追查新问题，直到用户停止或出现无法自行解决的外部阻塞。
- 已读仓库规范、[首批和历史回验](2026-12-14-harness-semantic-contracts.md)、[指令交付](2026-12-15-harness-observation-and-context.md)、当前架构 03-control 的文件规则和重复保护、04-extensions 的脚本桥接。核对 35dbae54d、461a12364、74f1b54c4、2619be693、e0a0900ea。对照 [Codex 循环](https://openai.com/index/unrolling-the-codex-agent-loop/)、[分层指令](https://developers.openai.com/codex/guides/agents-md/)与 [DeepSeek Harness 工具执行](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/tool-execution-pipeline.zh.md)，关注下一次模型请求拿到的真实结果与文件操作所依据的观察。
- main 起点 e0a0900ea，已有其他会话并行修改目标、委派、提示、终端、文档与素材，保留原状。独立工作，无委托。仅用隔离临时项目、真实文件、数据库和本地受控流式服务。无外部模型凭据、界面、发布或持久化格式改动。
- 首批已在上述提交实现，按顺序复核。P0 覆盖读取进展、目录指令与回放、脚本开关和目标状态，5 文件 12 项 154 断言通过。P1 覆盖精确激活和预算、角色与结构、编辑器选择、委派隔离。P2 覆盖精简指引、角色验证、注册清单与定义预算、单一主循环。回归新发现单独追查。

## 第一轮 失败的读取能否允许覆盖

- 全仓检索 observedFiles、instructionStart、FileTime.read、recordRevision、assert、forkSnapshot、readObservedTextPage、同语义写入错误与测试。已读 read、tool、run-script、result-attachment-materialization、session/instruction、file/time、write、edit、apply_patch、engine/codebase-tools、session/prompt/parts、observed-file-revision 和流式工具测试。单读在返回页前、批读在组装所有页后登记文件修订。此后通用执行仍需处理附件与目录规则，规则引用读失败时模型只得到错误。批读已有的全批成功检查只保护了文件解码，未覆盖这个阶段。预期可触发首次覆盖获准，或外部修改后的重读把旧观察替换，造成写冲突漏报。实测待核。
- 所有使用原生 read 的会话与任务共用路径，会话分叉继承已登记版本。代码库专用入口在解析有效页后记录，用户附件另有独立的原件存储，写入、撤回和工作树提交更新实际字节，暂不改动。脚本是内层工具的实际消费者，成功内读应当支持同一脚本随后写入，外层汇总不应再次登记旧版本。保留按页读、目录和二进制语义、真实修订校验、既有写锁与会话隔离。暂无调度异常证据。
- 用目录规则引用实际目录触发读取错误，分别复现单读、混合批读及外部改写后的写入，断言真实错误、磁盘内容和重试后的写入回执。复现成立后，把原有读取阶段算好的文件键和修订在工具结果准备成功时统一登记，避免重读、回滚缓存或新增许可状态。使用既有流式服务核实工具失败回执、下一步输入与持久化记录，回归脚本内读写、任务和并行会话。包内 bun test --timeout 90000 选定文件及 bun run typecheck，根目录 bun run docs:check、bun run check:architecture-index，复审差异与上游后交付。

### 复现、实现和交叉验证

- 修改生产代码前，observed-file-revision 的单读和批读都失败。单读调用 write 意外成功。任务批读之前已有旧版观察，用户改写后再次批读因规则引用指向目录而失败，写入回执仍为成功，比较记录从 external change 变为 new。两处登记现已合并到工具输出准备末端，沿用读取原字节时计算的修订与文件键，不再分别登记。脚本内读成功就可以使用，外层只聚合路径。
- 把单读改为实际 SessionHarnessDriver 受控流式请求，第二次请求的工具内容和数据库错误都指向同一个失败的 guide.md。再次写入明确要求先读，批读保留 FileWriteConflictError 和外部内容。修复引用后重试收到完整指令，写入比较与磁盘一致。脚本内读写后新的提交版本仍有效。三项 19 断言通过。初跑脚本时并行修改中的 summary 引用了刚变动的 assistantAcceptsInputSql，复核导出后用新进程重跑通过。包内类型检查通过。
- P1 的精确激活、冷开、角色结构和编辑器 4 项通过。委派隔离独跑一次完成 22 条断言后超过 60 秒，保留原时限重跑 56.76 秒通过，确认了子会话对未提交改动的继承、独立写入、恢复与回收。P2 的清单、精简真实流式请求、角色验证、多步适配器和显式预算错误 9 项 383 断言通过。并行交付 78e8e66c2 涉及委派，未在本轮重复修改。
- 复核 read-tool-error-contract、04-extensions 的先读后写约束和 03-control 的指令交付。扩展回归中 11 项通过，覆盖正常规则、脚本开关、脚本重试、快照、连续分页、任务与并行会话。harness-logic-coherence-and-subtraction 的流式用例超过内设 30 秒，运行器报告结束一个子进程，Git 目录发现报缺少 settled.json。再次联跑触发清理钩子超时，read-tool-error-contract 的批读错误用例超时后第二次清理提示已有结算进行中。现场处理器占用 100%，无法仅据此推断产品慢的原因。
- 立即横查 util/git、util/process、process-facade、Windows 原生进程监督器、server-runtime、server、execution-settlement、测试预加载与 memoryProject。普通会话、使命与项目控制面使用宿主进程，任务执行按任务身份传入，终态核验与重启按实际所有者和执行轮次区分，缺失证明保持失败。持久化 helper 和 ready 对应同一请求 b58bce3c，测试进程 50752 和助手进程 35128 已退出。原目标编号 49288 的新进程启动于 18:58:35，晚于 18:57:12 的就绪记录，未操作该进程。此次报错在初始化项目时，未取得本次模型请求、任务或使命调度故障证据。控制面 5 项通过，含物理退出、证据缺失、孤儿恢复、任务配置及真实非零退出。
- 用包内 bun run script/run-with-inactivity.ts --inactivity-ms 150000 -- bun test --timeout 90000 分别运行上述两个文件，筛选 SessionHarnessDriver wait:false 和 hard failure after reading new bytes。保留 30 秒用例时限，19.17 秒和 12.72 秒通过，共 31 断言。文档 370 个操作与架构索引 20 份通过。后续继续使用隔离运行器。此次未测试其他操作系统和远程付费模型。

## 第二轮 Recall 与计划，批读首行超出分配的字节数

- 继续首段的持续迭代要求。第一轮 b6ed96a25。复核 04-extensions 的物理行、列和版本规则，12 月原文解码及批读记录，a5e142a99、3d541a9ac，全仓查 textFilePageCollector、readTextFilePageContent、readTextFilePage、renderTextFilePage、MAX_TEXT_FILE_PAGE_BYTES、entryMaxBytes、decodeUtf8Prefix、splitsSurrogatePair 及测试。涉及直接与脚本批读、任务字节读取、技能支持文件和代码库工具。读取总量、列定义、权限、完整原件校验、数据结构和界面均保持现有约束。没有调度异常迹象。
- 16 项时首项可分 3200 字节。用 1066 个「中」、一个 🙂 和 800 个「后」在生产收集器实测，第 1 列出发得到 0 行、提示 1-0、下页仍为 1 行 1 列；第 2 列出发提示 2-0，游标倒退至 1 行 1 列。整行超额就舍弃，在已有完整行时能前进，在第一行就超额时却形成空页。调用成功还可能登记没有可读正文的版本。原有用例的单页预算大于任何单行列窗，未覆盖多文件分摊。
- 保持已有完整行优先。仅当当前页首行无法放下时，以已有 decodeUtf8Prefix 截到完整 Unicode 字符，复用列续读语义。内部参数甚至放不下一个字符时给明确错误。移除重复的代理对边界计算与多余常量别名。用真实批读的落库结果和模型下一请求对齐，按提示续读并重建全文，验证流式与整块输入、指定列、换行、整行优先、字符边界和已有单页行为。沿用上轮检查。目录列表没有消费字节分配，另轮单独查证。

### 交付证据

- 生产改动前，真实本地流式 16 文件请求拿到的工具正文与数据库相同，首项预览为 0/1，只有 15 行正文却登记 16 份修订。5 字节窗口在文件流和整块解码时都原地踏步。生产代码改为按实际返回字符数更新列。两个加入页面的调用都受 needsNextLine 约束，删除 add 内的相同判定。移除 MAX_BYTES 别名和手写代理对判断，生产代码净减 7 行。
- 使用上轮隔离运行器测试 text-file-page 和 tool/observed-file-revision，真实 16 项批读、列窗口、完整行优先、首轮写入保护等 8 项 67 断言通过。首项 1066 个汉字，第 1067 列取得 🙂 和余文。四字节字符跨块、后续无效字节、二进制零、代理对、两个系列的技能支持文件及非法列等 10 项 60 断言通过。另用 readTextFilePageContent 组合 5 份混合文本、12 种字节数和 3 个行数上限，共 180 组、80028 页，逐页核对字节、列连续性、推进与完整重建。文档和架构索引通过。
- 第一轮推送通过全部检查后上游已从 b8c67a217 前进到 78e8e66c2，重新拉取合并，待推送 f900743d6（目标请求用量，见独立 15 项回归）及 b6ed96a25。首次第二轮类型检查发现并行修改的 controller.ts 把重试谓词的假分支收窄为 never。该文件后续已改为布尔判断并显式检查消息存在，未将其纳入本任务差异。

- 上述并行类型错误修复后，在 packages/opencorvus 重新执行 bun run typecheck 通过。复审两处扫描入口、单读、批读和技能工具。此轮未增加新的分页参数或第二套请求格式。

## 第三轮 Recall 与计划，目录窗口与批量分配

- 继续首段的持续迭代。全仓查 readDirectoryPage、entryMaxBytes、DEFAULT_READ_LIMIT、readType、decodeReadOutput、目录总数和首个未读取位置，读 read、read.txt、ls、execution-files、plugin-tool-files-host、transport-protocol、read-attachment-source、read-tool-error-contract 和 4d4221cdc。第二轮发现文件和目录都承诺有界输出，目录却只按条目数 slice。批读算出的字节配额只传给文本分支，目录在扣除本项的配额前已返回全部名称。目录自己设置 truncated，外层预览尊重生产端的游标，不能再靠通用截断恢复。
- 单读、批读、脚本、任务与会话共享目录分页。列表树工具另有深度和采集语义，附件原件不允许表示目录，均不需改动。以真实长中文文件名验证单读、混合批读的目录正文、模型下一请求、数据库和下一页拼接。用与文本相同的正文上限或本项份额，计算完整条目及换行的字节数，保留总数、排序、空页、目录后缀和现有的首个未读条目提示，不改变项目授权与文件版本。路径、输出标签和指令仍单独交付。复查目录映射的多余异步操作和重复上限别名。沿用上述隔离运行器、类型与文档检查。

### 交付证据

- 旧代码两项批读的第一项目录正文为 52139 字节，全部 220 个文件名及后一个文件正文已进入流式请求，数据库为 221 行、truncated=false。该目录的份额为 25600 字节。修改后单读 216 项，批读目录 108 项及后一个文件正文，分别从 217 与 109 续读并还原全部名称。目录和文本复用现有字节上限，删除 DEFAULT_READ_LIMIT 别名，普通文件和目录不再各自创建异步操作，只有链接需要查询目标。采用并行提交 7e2390797 引入的 autoRelease，删除测试轮询。
- 初版 10 断言通过。把末尾两项改为目录和目录链接后，首次联跑和单跑两次触发 90 秒限时。后者的隔离日志中 19:38:00 目录已写好，19:38:46 第一次模型流启动，19:38:55 已进入第二次模型流，19:38:56 清理时报告结算冲突。核验外层物理退出和输出结算为真。保持用例与时限单独重跑，37.96 秒、10 断言通过，验证后缀和两个完整窗口。联跑另外的批读列窗口和两项写入基线 3 项通过。read-attachment-source、read-tool-error-contract、session-repeated-tool-call-loop 的目录、缺失、混合附件与文件变化共 3 项 41 断言通过。后端类型、文档、架构索引通过。
- 已从远端核实 b6ed96a25。待推送 70c63fb33 及并行的工作树、目标提示和连续目标重试交付。核对各笔改动与测试记录，另独立运行 continuous-goal 两条新增监督与重试用例，2 项 17 断言通过。以上针对 Windows 和本地受控流式服务。后续线索为单个隔离运行记录中出现 96 次 config.load 和 config.verify，需按操作和诊断嵌套核实实际物理加载次数。

## 第四轮 Recall 与计划，工具声明与执行事件的配置开销

- 承接首段要求。第二轮 70c63fb33，第三轮 f3f0d47d6。重读 04-extensions 的扩展注册与事件顺序、05-config 的项目声明源和代次、12 月 11 日项目钩子信任及 12 月 12 日扩展宿主记录，核对 2a8553b43、35fb29afa、80ea87cf7。全仓搜索 PLUGIN_EVENT_MAP、dispatchPluginLifecycle、dispatchRuntimeDeclarativeHook、hasRuntimeDeclarativeHooksForEvent、registerHook、triggerHook、Config.getProject、afterSourceSnapshotRead。已读 hooks/index、runtime、plugin/index、extension-host、config、skill/read-diagnostics、工具声明与执行、主循环及相关测试。
- 7ZrQmy 的隔离 dev.log 中 96 条 config.load 是 48 个不同 spanID，各一条开始和完成，同时有 48 条实际读取配置路径的记录。日志本身无法归因到具体调用。扩展宿主以星号为声明式钩子注册所有事件，先取全局与项目配置，后查事件映射。tool.definition 每个工具一次，消息转换和服务方参数也走总线，映射中没有这些事件；getProject 每次重建只读配置并复核来源。禁用未受信任项目的读取会丢失应报告的跳过来源，缓存合并配置会混淆全局与项目归属，均不采用。
- 在真实 Plugin 宿主挂载通配扩展，记录精确事件顺序与配置来源的真实读取，另用受控流式请求核实工具交付与数据库。若确认额外加载，让内置声明式扩展按现有事件映射注册，删除重复目录解析与项目读取分支。保留自定义插件全部正常事件、先后顺序、工具参数变换、全局独占信任、跳过来源、当前项目匹配、无活动实例的生命周期调用和项目隔离。只用原事件映射和现有配置归属，保持协议、数据与权限不变，不新增缓存。复测扩展宿主、钩子、实际执行、类型、文档和上游检查。

### 交付证据

- 真实宿主按顺序发出两次工具定义、一次消息转换、工具执行前后以及聊天参数六个事件。改动前六次均读入项目声明。按映射键注册同一个处理函数后，通配扩展仍收到六个事件，项目配置读入两次，分别对应执行前后。全局信任与项目内联配置共用一处来源解析，三个生产文件净减 50 行。
- 隔离运行器选取 runtime/extension-host 和 declarative-hooks 中的事件顺序、实例释放、执行反馈、压缩上下文、未受信任项目与实际终止等 5 项 18 断言通过。重跑第三轮目录案例，临时在数据库和模型请求比对前调用 Log.flush 并汇总 config.load completed，两个模型请求、19 次加载及 19 条路径日志，目录续读 10 断言通过。已删除临时计量。作为对照，前一轮保留的 c6GF3m 最初红测完整两次流共 49 次加载，7ZrQmy 第二次流被时限终止前已有 48 次。目录样本与运行时负载有差异，不能用次数差推断等比例端到端提速。包类型、文档及架构索引通过。

## 第五轮 Recall 与计划，脚本与直接工具的声明

- 延续首段要求。前三轮已核实在上游，第四轮 f7da53fe9。重读 04-extensions 脚本自省、权限和插件契约，12 月 14 日批量工具、注册表调整和运行时自省记录。全仓搜索 ToolRegistry.all / tools / exactRuntimeTools / projectableRuntimeToolIDs、tool.definition、scriptBindings、buildAvailableToolDescriptors、resultConsumer、initialized、extractSyncJsonSchema、extractToolInputJsonSchema、canonicalToolInputSchema、bindReadOnlySurfaceTools / bindSurfaceTools 及调用与测试。已读 registry、surface-resolver、tool、run-script、脚本协议和工作线程、execution-surface、tool-manifest、provider/tool-execution-input 与插件定义。
- 注册表和技能工具各自初始化后调用 tool.definition，脚本声明和调用却直接使用原始初始化结果。宿主调用与工作线程声明分别尝试初始化，实际上只有生成全部描述后才会启动线程。两处同步读取参数结构的代码相同。另有 readOnly 命名的桥接接口和三个等价名称，实际已支持显式受控写入，两个测试各用一种名称。需保持挂载集合、动态提供方、权限和身份、参数还原、脚本专用完整输出以及检查原始参数的工具边界。无持久化格式、工具权限、调度和界面变更。
- 用真实插件为 read 添加说明和默认单行窗口，核对第一步流式声明、脚本的 tools.describe、tools.schema、实际读取行数、第二次模型输入和数据库回执。证实后让注册表、技能及脚本经同一初始化与定义处理，在同一脚本内只准备一次并复用，合并重复结构转换，收敛仓库内部的桥接名称。验证两种模式的明确结果与权限错误、动态扩展、提供方联合参数、批量及技能加载。若出现额外成本或契约分歧，优先保留实际已授权的定义与调用语义。使用前述检查与提交流程。

### 交付证据

- 同一隔离会话的第一步请求中 read 的说明已是项目声明，limit 上限为 4。旧实现的脚本却返回原始说明、9007199254740991、2 行和两行正文。真实插件没有为脚本提供预期的默认单行读取。修改后两次独立运行第一步均为插件定义，工作线程返回项目说明、4、1 和 first，第二次流式请求的工具结果等于落库内容，末次 27.04 秒。
- ToolRegistry.initialize 统一处理注册表工具、脚本和技能的声明。脚本保持专用消费方式，工作线程的有序描述与执行绑定在同一批准备完成，删除可选初始化、重复的同步参数转换、只读别名及多余错误分支。两种模式均在宿主按既有约束执行。5 个生产文件净减 76 行。声明在每次定义初始化时读取，未承诺有副作用或非确定性的插件跨多次初始化会生成相同内容。
- 五文件回归选取 run-script-thread、run-script-result-integrity、harness-intuitiveness-subtraction、sota-harness-deep-overhaul 和 capability/skill-reveal。9 项中 8 项先通过，当前消息开关用例超过内置 30 秒。按原时限独立重跑 18.90 秒通过，连同桥接错误分类 2 项 7 断言。覆盖真实 QuickJS 内部读写、联合参数、规则交付、扩展注册和受控写入、技能重建及精确拒绝原因。类型、文档及架构索引通过。第四轮 f7da53fe9 已在上游。

## 第六轮 Recall 与计划，压缩交接的真实文件事实

- 延续首段目标，第五轮 4c3b38e25。已读 03-control、04-extensions 的目录读取、写入比较、脚本进度和补丁约束，以及 12 月 13 日深度架构和 14 日执行账本记录。检索 extractDeterministicExecutionLedger、extractApplyPatchPaths、filesRead、filesMutated、missingIndexes、observedFileChanges、conversationAttachmentWriteChange、toolTextEvidence、Patch.parsePatch、run_script 文件回执和所有相关测试。复核会话压缩、消息、会话传输、工具事实、读取、补丁和脚本代码。并行工作涉及摘要物理投影，保留其变更。
- 目录批读允许部分成功。压缩汇总却把全部请求路径计入已检查列表，包括带 missingIndexes 的缺失项。补丁通过自行解析输入头和混合多种元数据拼接路径。脚本内已提交的写入或抛错前完成的变更能在真实比较中出现，汇总却只看成功的直接写和补丁；默认关闭快照时并无 Git 补丁可补足。压缩指令因此可能误导后续模型跳过核查或重复修改。需要以数据库实际工具结果与摘要请求验证。仅收敛已读和修改事实，工具失败与写入已经完成可同时为真。保留实时子代理、命令、重试、任务与使命的现有收敛逻辑，暂无调度故障证据。
- 使用隔离项目、受控流式服务、实际工具、关闭文件快照的会话及 SessionCompaction.process，验证混合缺失、脚本成功及写后报错，核对原件、回执、实际交接内容、摘要检查点。计划按实际读取位置提取路径，明确部分页和附件快照的语义。会话传输与压缩复用同一份已提交文件比较，含移动端点、附件写入和失败进度。仅在判断补丁失败目标时使用现有补丁解析。历史记录保持原状，缺失的比较不按输入推测，更新过期合成测试。无数据迁移、产品页面或额外模型请求路径。沿用隔离测试、类型、文档、上游和提交要求。

### 交付证据

- 生产修复前，三个流式测试均已执行到提交压缩检查点。混合批读在数据库标明 missingIndexes=[0]，旧账本却把 missing.txt 和 source.txt 都计作读取一次。脚本写入和写后失败两种情况，磁盘均为 recorded，工具回执都有一份文件比较，账本均为空。修复后同一组三项 15 断言通过。在真实摘要请求中只对返回的名称计次，明确正文可能是局部页或快照。两个脚本场景的实际路径均进入变更列表，写后失败的原始错误仍保留。
- 将会话传输的文件观察原样移到 Message.observedFileChanges，压缩读取同一组比较和移动端点。删除独立的补丁头正则与兼容字段猜测，失败归属使用 Patch.parsePatch，合并命令成功及错误分支。两项旧用例仅伪造成功且无比较，补齐当前实际比较字段。sota-harness-deep-overhaul、sota-harness-p0-p1-overhaul 和会话、附件传输回归共 8 项 86 断言通过。后端类型、文档 370 个操作和架构索引 20 份通过。测试所用摘要是本地受控回复，验收对象为请求与检查点，未评价外部模型的摘要文笔。
- 第五轮推送时上游已有新提交 e9a68e828，重拉并合并后核实 4c3b38e25 已是上游祖先。并行工作在同一 compaction.ts 中改变压缩保留轮次和模型投影，仅提交本轮导入与账本片段。下一步检查超过 40 个文件时优先保留的路径和失败归属。
