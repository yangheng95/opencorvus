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
