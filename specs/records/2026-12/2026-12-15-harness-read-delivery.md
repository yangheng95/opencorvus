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
