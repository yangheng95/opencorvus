# Harness 行为一致性与持续问题挖掘

## Recall

- 原始要求「相比于流行的deepseek harness，codex等等，当前harness的那些逻辑是奇怪的，不符合直觉的，需要改进的？」「都做了吧，按 P0、P1、P2 的优先级全部落实，彻底解决根因，能做减法的地方尽量做减法。然后定goal迭代」「我说的是完成问题挖掘和修复的迭代，不只是当前这一轮任务」「重新写goal」。2026-12-14 已重新设置持续目标。每批先调查、复现和记录计划，再改动、验证、复审、提交及核验上游，首批之后继续挖掘。
- 范围与约束遵循 AGENTS.md。独立处理，未委托。保留并行任务的原有修改，尤其是正在调整的能力继承、工具清单、沙箱、输入队列和微压缩。开始时 main 位于 d354f5830，领先 origin/main 一笔存储修复。不得打包他人差异。使用隔离的真实文件和数据库、流式执行路径、聚焦正向测试，禁止界面自动化。无外部凭据、发布、产品界面或新数据库表需求。
- 已读 specs/current/architecture 下 03-control、04-extensions、05-config、06-provider、continuous-goal、capability-search-runtime 及 12 月 sol-loop-reliability、harness 深度收敛、运行时上下文和按需加载记录。全仓检索 InstructionPrompt、ToolContextPruning、RepeatedCallTestHooks、continuousGoalSystem、createToolExecutionSurface、resolveAvailablePtcTools、reduceCapabilityRevealCandidate、preferredPrimaryEditToolForModel、supportsTrailingSystemMessage、renderCapabilityBoundGuidance、VERIFICATION_DISCIPLINE 及对应测试。设计参考 [DeepSeek Harness 的工具执行](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/tool-execution-pipeline.zh.md)、[系统段](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/core/system-prompt/README.zh.md)、[Codex 执行循环](https://openai.com/index/unrolling-the-codex-agent-loop/)与[目标续轮](https://github.com/openai/codex/blob/main/codex-rs/ext/goal/templates/goals/continuation.md)。

- 用户维护的最新目标增加「把重框架按照可靠的等价的轻框架实施，积极做减法」。以相同可观测行为和恢复证据为依据，逐批删除旁路。已查到脚本工作线程接受可选清单并在缺失时推测全量工具，唯一生产入口始终传入已计算清单，删除该分支并把清单设为必填，避免声明与实际调用再分叉。首轮类型检查还发现并行清单的字符串数组丢失工具名联合类型，脚本实现使用实际工具映射的键收窄，复审清单边界。

## 首批原因、范围与验收

### P0

1. 同文件逐次改变首行，limit=1 第四步警告、第七步终止，完整两行连续八步正常。read 拒绝比较分页结果，processor 把缺失比较证据算作停滞。以实际返回页和文件修订作为进展，明确未知结果，保留同批去重、真实无进展的周期保护和进程游标。检查 SessionLoop 所有共享入口（普通对话、Task、Mission、委派、重试），同轮跨步与用户切换、并发会话和进程重启的边界。无证据表明队列本身停转。
2. 附件路径提前领取嵌套规则却只记录 loaded，长读取 17977 字符微压缩把规则开头裁掉，路径去重继续抑制补发。为真实读取结果的指令段保留单独的持久化边界，统一单文件、批量、快照的交付与去重，压缩仅裁观察正文。验证下一步模型投影、压缩恢复和失败重试。既有历史保留原文。
3. 当前消息关闭 glob 时主工具清单与脚本 tools.available() 不同。脚本从原始角色授权补充已过滤定义。以当前实际生效的集合统一脚本声明和调用，继承当前开关，权限继续由统一权限服务处理。覆盖显式关闭、动态工具、只读与写入分工。
4. 已暂停或阻塞的真实 goal 仍收到推进指令，极简模式引用未挂载的工具。控制器已按状态阻止新续轮，根因在系统段组装。基于持久化状态、所有者和有效工具生成状态指引。核对活动、暂停、受阻、预算耗尽、完成及子会话。

### P1

5. 精确名字仍自动激活相邻搜索项，跨轮并入基础清单会重置增量预算。两次精确查询实测工具 17→21→24，定义估计 5260→7502→8103 词元。分离精确和模糊查询，跨轮共用准入预算，保留同轮顺序、权限和完整请求预算，复查重启。
6. 传输层为前缀复用把易变系统段拼到末条用户或工具内容，结构化结果变为文本。仅在支持尾部系统消息时移动系统段，其余保持前置身份，验证请求、缓存断点及重放。
7. 默认编辑原语、写入说明和修订检查各自选择。统一从可用定义与显式模型配置确定编辑提示，保留修订校验，核验读取前后补丁行为与模型别名。
8. 后台委派被列入只读并行建议，但默认共享可写。分离调度、工作树与只读契约，核对新建、续跑、只读及隔离模式。

### P2

9–12. 精简模式存在悬空工具指引，通用验证段过度承担交付角色要求，工具元数据与预算口径分散。沿现有注册、最终工具与角色能力装配提示，删除重复规则，把业务决策留在会话适配器，核心循环只消费通用执行输入。统一常驻、继承、新增和总预算口径及架构记录，检查普通问答、工作、任务、辅助角色的实际请求。风险包括提示变化和缓存效率变化，不能以缓存替代内容正确性。

## 迭代记录

- 基线隔离复现见以上各项。聚焦运行 session-repeated-tool-call-loop、harness-convergence-intuitiveness-overhaul、sota-wave4、sota-harness-p0-p1、harness-round15 对应五例通过，旧测试未覆盖这些组合。后续使用 packages/opencorvus 的聚焦 bun test、bun run typecheck，以及根目录 bun run docs:check、架构和拓扑检查。发现遗漏时在此追加下一轮调查与验证记录。

### 2026-12-14 首批 P0 回验

- 实际改变同一文件首行，分页与整页各连续 8 步正常。新增用例再让页外内容改变至第 16 步并稳定到第 22 步，验证真实停滞的告警和终止。不可比较的观察重开周期。服务方流式返回的工具结果与错误也进入同一比较器。单文件、批量和快照都能携带目录规则，压缩回放保持 3 份完整规则。脚本的可见绑定和实际调用共用有效清单，消息开关传递到委派。
- 首轮 72 例中 2 条旧契约失败（不确定的后台输出和未挂载工具的错误分类）。更新为可观察结果及准确拒绝原因，补齐已有浏览器与桌面授权在角色测试中的期望。8 文件回归 102/102 通过，聚焦目录回放和模型投影 6/6 通过。并行清单修正类型后 opencorvus 的 bun run typecheck 通过，根 docs:check 与 check:architecture-index 通过。实测为隔离文件、数据库和本地流式服务，未调用付费模型。
- 并行提交 a933c4f12 已带入本轮共享文件里的指令段保护、命令结果比较、有效开关传递、脚本输入清单必填和两份索引。复核已落差异后仅提交其余本轮代码和文档，不重复提交并行实现。

### 2026-12-14 首批 P1 回验与 P2 修订

- 已从远端跟踪分支核对 P0 提交 35dbae54d 已推送。相同隔离 coding 会话先查 browser_observe 再查 get_continuous_goal，再普通问答，实测 20→21→21→21 工具、5909→6221→6221→6221 估算词元。精确匹配只挂载本名，通用目标控制首轮可用，代价是新会话常驻增大，下一批压缩声明。模糊候选支持显式激活。会话继承与新增共用额度。原本系统段折入结果的分支已删除，工具结果保留原类型。编辑器按模型显式选项或原生适配器选取，工具提示写明读取前置条件，后台和工作区独立。
- 能力准入与重放 23/23，模型转换与目录规则 6/6。回归发现低层直接流式入口缺少工具指导，按过滤后的实际工具组装，两个旧测试在插件已挂载后才切换环境变量，现按档案重新挂载隔离实例。两个委派测试补全真实执行表面。重跑 9 文件 47/47 通过，后端 typecheck 通过。
- P2 全仓复核：providerInputProjection 唯一生产调用总是传空 dynamicContextText，运行时另有真实持久化上下文。删除这条空路径和测试专用投影，直接调用 Message.toModelProjection。AgentLoop.runTurnCycle 只有 SessionLoop 一个生产入口，其余 loadMessages 和内联 TurnStepAdapter 双分支来自测试；统一为 beforeStep/executeStep/afterStep，保持单步、重置、中断、压缩和终态语义。脚本手写工具映射重复注册清单，工作线程已改为必填绑定；下一步从当前注册表与声明派生可用绑定。普通问答继续保留验证和来源约束，交付专属验证要求仅绑定交付角色。检查上下文、压缩、工具、工作树、流式、循环和拓扑。

### 2026-12-14 首批 P2 回验

- P1 提交 461a12364 已正常推送。P2 在 11 个生产文件中新增 110 行、删除 356 行。移除无生产入口的双轨循环、空的动态上下文投影、重复提示装配、手写脚本工具映射及衍生列表。脚本从实际挂载的工具注册表按声明选取，读写同时受脚本模式和具体工具声明限制。普通交互使用精简验证约束，任务交付保留完整约束。工具清单复测 5703→6015→6015→6015 估算词元。与基线相比，最终减少 2088，首轮多 443（目标工具直接可用）。没有估算实际账单。
- 本轮回归发现既有补丁移动测试缺少真实 read、提示测试漏算共用系统头、任务首轮测试未跟进已授权的浏览器和记忆工具。按生产契约修复后，脚本、提示、投影等 9 文件 95 项通过；后续完整任务、执行循环和压缩等 9 文件 86 项通过，2 个首轮测试期望修复后最终聚焦 5 文件 51 项通过。opencorvus 类型、文档、架构索引和死代码检查通过。另有下轮的 Windows 真实隔离问题，保留失败证据。

## 第二轮 Recall 与计划：Windows 低完整性命令解释器

- 用户最新目标要求持续主动挖掘、等价轻量化和真实回归。首批回归中 harness-p0-p1-p2-deep-convergence.test.ts 的 P2-3 在一次实际文件读取返回 66。隔离验证独立运行曾连续 40 次通过，另一次 12 次出现一次相同错误。启动自有普通 Git Bash 同时运行低完整性 Bash，连续 3/3 失败。标准错误是 MSYS 运行库初始化 NtCreateDirectoryObject 对同一 BaseNamedObjects 目录返回访问拒绝 0xC0000022，命令尚未开始。同样条件下用现有 ProcessSupervisor 运行原生 Windows PowerShell，读回原文、写返回 PermissionDenied。参考 [Windows 强制完整性控制](https://learn.microsoft.com/en-us/windows/win32/secauthz/mandatory-integrity-control) 与 [内核对象命名空间](https://learn.microsoft.com/en-us/windows/win32/termserv/kernel-object-namespaces)。
- 检索了 Shell.acceptable、Sandbox.resolvePolicy、shellScope、permissionDescriptor、BashTool、SystemPrompt.environment、PersistentShellRegistry、PtyHost、ProcessSupervisor 及 Rust 命令参数、系统安全架构与既有沙箱和终端测试。问题与同一安装版本的进程共享对象有关，跨用户轮次、项目和并行参与者均可能触发。Task 进程胶囊另有进程执行权威；暂未发现队列或消息调度异常。旧路径依赖通用首选 Shell，低完整性进程与普通进程可能争用系统对象。启动前按有效策略确定只读 Windows 工作区的原生命令解释器，保持声明、作用域、缓存、前后台和持久执行一致。不降低现有隔离强度，不重试副作用，不干预用户进程。核实伪终端对受限令牌的支持。非 Windows 和普通模式保留现有解释器。用户影响为该只读模式使用 PowerShell 语法。隔离测试要求存在自有并发普通 Bash 时真实读取成功，写入返回明确权限错误，并回归现有沙箱与命令检查。
- 第二轮追加验收。初版 7 文件 73 项通过后，同一真实进程用 Get-Content -Encoding UTF8 读取「中文读写🪶」和直接 Write-Output，均返回六个问号、退出码 0，控制台为 IBM437。全仓查到仅 persistent-shell.ts 的持久工作线程配置了无字节序标记的 UTF-8（8 位 Unicode 转换格式），普通命令和后台单次命令都从同一个 runnableCommand 传给按 UTF-8 解释字节的管道。验证在 PowerShell 内设置输入、输出和原生命令编码后两个样本均原样返回。计划共用启动设置，保留原始参数作为权限与审计对象，避免改写全局控制台、工具封装或磁盘文件编码。工具说明按能力声明伪终端。新增真实并发读取与权限作用域、环境投影的正向检查。
- P2 的 74f1b54c4 已推送。第二轮通过实际 Windows 并发读、权限解析、环境与工具声明、受限写 PermissionDenied 和伪终端 SANDBOX_UNAVAILABLE 检查。前台、持久会话和后台实测正确返回「中文读写🪶」，跨次变量原样返回「持久会话」。后台通过 process output 游标回读。Windows 低完整性普通管道使用原生 PowerShell，使用交互伪终端会失去所需令牌限制，故明确拒绝。7 文件 73/73 通过，后端类型检查首次暴露初始化上下文类型推断为 unknown，显式使用现有 Tool.InitContext 后重跑通过。未实机覆盖 macOS、Linux 或独立 Task 进程胶囊。

## 第三轮 Recall 与计划：脚本读取与目录指令

- 沿持续目标复查首轮 P0 的读取入口。隔离真实会话、QuickJS 工作线程、内置 read、嵌套 AGENTS.md 和本地文件，分别执行只返回正文长度、读后抛错和返回 64000 字符。实测第一种模型仅收到 Result 419，第二种收到错误，第三种收到截断预览。三者同消息随后直接读取的 loaded 都为空。脚本的中间计算还被目录规则污染。命令推送前已完成检查，第二轮提交为 a547b3abb。
- 全仓查 InstructionPrompt.resolve/loaded、instructionStart、resultConsumer、Tool.define、run_script、fileSource、工具附件物化与微压缩路径，复核 04-extensions、脚本完整性、指令去重、上下文投影、历史记录。直接和桥接读取共享 ReadTool.execute，旧逻辑在该处取得当前消息的领取权，早于脚本结算和宿主预览。脚本只转交快照、媒体与脚本选择的正文，没有转交这个领取事实。微压缩和恢复也只识别 read。内层调用失败、重试、并行扇出都会受同一提前领取影响。普通对话、Task、Mission、委派共用工具入口。消息内去重有实例和消息边界，回放来自完成部件，不涉及运行队列、唤醒策略或数据库格式变更。
- 由宿主成功读取的源路径产生临时证据，聚合复用现有按调用序保存的脚本证据，用户脚本的返回值、日志和扩展输出均无权提供路径。内层工具只交付原始页面和事实。仅在最终模型预览成功后按同一规则交付、记录和压缩保护指令，保留分页、快照与原件保存契约。脚本汇总未必展示规则文件正文，故不能因脚本恰好读过规则文件就跳过它。覆盖脚本筛选、自身读取、批读、并发、失败后同消息重试、保存原件、微压缩及模型回放。检查工具通用层的导入依赖和无关工具开销。新代码不回写旧消息。
- 第二轮已推送并通过全部推送检查。第三轮实测 64000 字符脚本结果保存原件且预览保留完整目录规则；读后抛错可在同消息重试，筛选只返回数字时模型仍看到规则。以脚本、普通、批量和附件四条实际结果构造回放，压缩三条后四份规则完整。聚焦 6 文件 68/68 通过；类型检查揭示目录结果仍直接创建 loaded，改为同一路径的空观察集合后通过。重跑脚本、预览、投影与工作线程 5 文件 56/56 通过，文档 369 项、架构索引 20 篇通过。

## 第四轮 Recall 与计划：按实时可用能力核算跨轮额度

- 按用户持续目标复查首轮 P1。使用隔离数据库、Session.updateMessage/updatePart、真实回执构造与读取器，写入 13 个既往用户轮次共 65 个已下线的模拟工具。再经 SessionLoop.resolveTools 真实激活 browser_observe。记录读回共 29 条消息，工具由 20 增至 21（6005 估算词元），下一轮回落至 20（5693），本次仍授权的工具丢失。仅历史工具名单是模拟数据，不依赖在线服务。
- 已搜索 priorSessionRevealedCapabilities、capabilityRevealBaseDefinitions、activeDefinitionState、assertCapabilityToolDefinitionBudget、hasExecutableCapabilityGrant、resolveToolSurface、admitProviderToolName 及测试和当前 capability-search-runtime 架构。历史扫描在授权、配置档案、开关、常驻过滤前按旧大小计费并按名称去重，65 个下线条目占完前 64 个位置。旧尺寸与实时定义之间的差异也会使基础清单膨胀，在收纳当前回执时才报超限。当前和跨轮挂载注册表、运行时、扩展、模型上下文协议（Model Context Protocol，MCP）叶子的两段装配代码高度重复。当前回执的完整性错误仍应有精确错误契约。
- 计划让历史只提供按顺序去重的候选身份。相同名称不同所有者先检查当前授权，按当前权限、消息开关、档案和实际可用定义，使用同一额度规则在写入工具表、名称所有权、脚本绑定与生命周期之前核算。失效或超额条目不扣费，后续能放下的定义继续处理。合并两段重复挂载，保留常驻在前与同轮已提交回执校验。覆盖会话、代理、用户轮次、压缩边界和缓存、同名换源、新旧尺寸、64 项边界、热更新与重放。无数据库迁移、用户界面、调度或模型传输协议变更。风险是额外准备定义及异常情况下的顺序变化，关注准确计量与加载次数。
- 第三轮 228943aae 已推送。第四轮基线补查：模拟替换同名旧所有者，仍可恢复当前工具。9 文件初跑 44 项通过，5 项失败。3 条路径共用过期工作角色工具表，并在目录中仍要求已退役的浏览器和桌面 MCP 服务。技能测试重复相同常驻清单。另一个手写模型流以裸 zeta/alpha 模糊查找后主动发出尚未挂载的 mono_zeta/mono_alpha，且省略真实提供方的无效调用或执行结果，触发 ProcessorLostPartsError。核查 exact 规则、生产工具流、stream fixture、执行器与热加载用例后，为有序激活测试使用实际提供方名，统一常驻正向预期，去掉已退役服务的旧预期。另行通过真实本地传输复核非法工具的终态，保留生产完整性保护。

- 第四轮复测 29 条持久消息，实际清单 20→21→21，最后一轮仍有 browser_observe，旧授权和同名退役所有者均不占当前额度。10 文件 58/58 通过，后端类型、文档、架构检查通过。真实本地流式服务返回未挂载的 retired_probe，持久化部件为 error，下一条模型请求含 tool-input-invalid 和 AI_NoSuchToolError，第二步 stop。说明前述手写流缺少真实错误事件。首个临时探测目录清理时有文件占用，自动审批阻止了清理。改由独立进程持有完整受控模型目录与数据库后重复验证，进程退出和外层测试清理都成功。未访问外部模型。

## 第五轮 Recall 与计划：浏览器运行包与旧 MCP 入口

- 用户追问「这个browser工具不是退役了吗为什么会出现在这里」「对应的mcp包是不是删除了？」。d329780ab 删除 src/mcp/browser 下 16 个文件。e05f5de24 清除 browser-mcp-node 构建外壳。现行 builtin:browser-use 由 BrowserUseExtension 注册四个工具，browser_observe 属于该原生扩展。之前的激活验证只调用 capability_search。git check-ignore 确认本机 dist 下有旧的 overlay-server 构建产物，属于用户现有输出，不删除或改写。当前没有依据判断外部包注册表或已发版本的状态。
- 全仓搜索旧目录、命令、环境变量和依赖，核对 build.ts/build.local.ts、build-artifact、node-sidecar、package-native-binary、check-release-assets、runtime-executable-contract、install、命令参考、04-extensions、05-config、Config.migrateLegacyBuiltinMcp 与 12 月清理记录。打包和运行都需要 browser-runtime-node 下的 Node 可执行文件、worker.mjs 与 Playwright 依赖。旧安装器在本地与下载路径共用 install_bundle，却仍要求并 chmod 旧文件。两种语言的命令手册和当前架构还宣称有旧命令和保留 MCP 身份。配置迁移仅处理能识别的旧内置项，用户自定义服务器与授权时打开网页均是独立用途。历史方案和测试样例名不是安装入口。
- 复现使用隔离目录、当前源码经 buildArtifactBrowserNodeBundle 生成的真实 worker、channel-runtime 固定 Node、copyRuntimeNodeModules 安装的 Playwright 依赖及本地现有二进制。用户界面入口只作为安装目录样本。Git Bash 运行 install --bundle --no-modify-path 返回 1，明确缺少 browser-mcp-node/node.exe。计划统一安装检查、可执行权限及当前文档。以 requiredNativeBundleFiles 产生安装验收输入，运行真实安装器并独立验证安装后的真实工作进程能响应 ping。仅使用自有临时 OPENCORVUS_HOME，不进行发布、浏览器操控或用户安装升级。检查同时覆盖含空格路径与项目现有打包契约。安装、包内通信与文档是本轮交付范围。
- 第五轮回验。当前源码工作进程与原生运行依赖使用同一隔离安装流程，修复前提示缺少旧目录，修复后 Git Bash 返回 0，安装目录内的 node.exe 启动 worker.mjs，ping 收到同一请求编号与 ok=true 并退出 0。脚本语法、打包与安装测试 16 项通过，1 个仅适用类 Unix 文件权限的用例在 Windows 跳过。文档 369 项、架构索引 20 篇通过。测试在含空格的隔离路径完成。本轮仅核对本地包，不代表远端已交付新安装器。命令参考为中英文文档内容修正，未做站点线上视觉验收。
- 第四、五轮 2ac0a13c5、00b704210 已推送，包含已单独核验的并行浏览器视口修复 cd2d3a79a。推送前类型检查 8/8，拓扑 1209 模块、10 个独立导入通过。

## 第六轮 Recall 与计划：代理仍搜索已退役的浏览器 MCP

- 沿用户对旧 MCP 包的疑问核对实际模型指引。全仓检索 Browser MCP、Browser Model Context Protocol、browser click、mcp_tool、browser_screenshot_source 及原生清单。当前 advanced 共享能力的五个角色获授四个 tool-registry 原生工具，视觉审查适配器和共享方法却要求查找 browser click 且限定 mcp_tool。隔离持久会话经 capability_search 执行该查找，20 个工具保持不变，active_refs 为空。相同权限下查询 browser_act 且限定 tool 后激活一项，21 个工具。核实的是工具声明与模型请求，未执行网页操作。直接截图提升仅接受 browser_observe、browser_act 的同会话已完成工具部件。
- d329780ab 已改清单与多处注册逻辑，遗漏角色、方法、Multica 导入提示、预览说明和打包错误信息。检查了 04-extensions、05-config、能力注册、视觉审查、导入后原生授权、打包与版本生成器、同角色验收和测试。真实外部 MCP、WebMCP、登录浏览器和历史测试样本不受影响。回验工具搜索、角色权限、原件、修订与载荷一致性。删除重复的发现流程，让角色遵循当前工具清单，只在需升级为证据时明确直接原生截图来源。按已有生成器处理 advanced、frontend-replica、squad-sdk 的版本和打包载荷。基线 122 包待更新列表为空，不改现存 Task 冻结副本、用户安装包或发布部署。风险是误改未涉及的包或误扩大工具权限，复审最终生成差异与实际投影。本轮不触及界面布局或浏览器执行逻辑。
- 第六轮修订只涉及上述 3 包，版本均为 2026.12.14.1。CHANGELOG 的未发布区记录影响。普通对话目录的 discoverable_by 与任务不同，不能用对话会话推断任务可见性。隔离真实项目建立 5 个任务、锁定修订、调度来源、工作者轮次和运行时契约，检索身份均为 task_agent。旧查询 5 次结果均为空，按 browser_act 查询 5 次均返回 tool / tool-registry / visible。修正旧测试将所有内置项错误声明为运行时投影的问题，改用实际默认工具投影并检查所有者。6 文件 21/21、更新日志 13/13、专家团拓扑和 122/122 包能力校验均通过，再运行修订计划 0 项待变更，文档与架构通过。未启动页面操作或发布。
## 第七轮 Recall 与计划：运行配置和缓存生命周期

- 继续检查真实执行路径的配置变更。隔离环境下在同一个用户轮次切换 workspace-write → read-only → workspace-write。第二步系统段为原生 PowerShell，传入同一表面缓存时 bash 工具仍显示 Git Bash，去掉缓存时正确。另一个持久会话先后精确激活 browser_session、computer_session，再在后续轮次切换两者 enabled 为真、假、真。关闭时旧清单仍显示两者，对浏览器做无窗口的 status 查询仍成功。没有操作浏览器或桌面。
- 全仓查 createTurnToolSurfaceCache、ToolRegistry、builtInToolProviderState、providerEnvironment、InitContext.config、BrowserUseTools、ComputerUseTools、run_script、服务层配置、SessionLoop、EffectiveConfig 和任务角色授权。阅读 04-extensions、05-config、历史缓存方案与重放、角色权限测试。每一步已取新会话配置，但缓存标识只有目录、工具名及模型，缺少有效解释器。两个原生扩展的工具执行闭包持有初始化时的配置。脚本桥接不传初始化配置，导致同一工具走不同配置来源。providerEnvironment 在注册与角色两处都只是空对象。配置更新不改变工具注册表版本。应区分角色可以授予的声明与当前步骤真正可调用的项，关闭某项不应导致整个专家团失效。
- 计划移除空环境包装，工具注册表用当步配置过滤启用状态，缓存按实际解释器区分；原生扩展改为静态定义，执行时按所属会话解析生效配置，使缓存旧引用和脚本同样遵守关闭状态。保留独立服务的显式配置接口与会话外健康查询。核对同轮启停、上一轮继承、不同会话、重启、系统与工具声明、禁用错误、正常重启用和稳定缓存命中。覆盖会话、任务、Mission 共用入口，不改变持久协议、工具权限所有者、用户现有进程或页面。风险是额外配置查询，避免将整个配置或敏感选项写入缓存键和日志。
- 注册表减法复核。materialize 只有 tools（未传 agent）和 exactRuntimeTools（一定传精确清单）两个调用，通用模板凭 agent.tools 再过滤的分支不可达。exactRuntimeTools 先调用 ids 再调用 all，两次读取动态注册表，重复判重并在装配后再排序比较第二次取得的结果。已核对全仓调用、实际未知工具错误契约和扩展移除测试。改成同一份注册表快照完成身份检查和装配，保留未知、重复的明确错误以及原有顺序，按 provider 状态区分 deferred（延迟加载）技能。外部接口保持稳定。
- 第六轮 1db955538 已推送。第七轮实测相同用户轮次内只切换沙箱时，缓存与不使用缓存的解释器一致。再次关闭浏览器和桌面后实际工具表回到基础清单，已获取的旧引用执行 status 返回 BROWSER_DISABLED、COMPUTER_DISABLED，重新启用后回到原顺序。双项目测试的第一个项目及其子会话均关闭两项，第二个项目浏览器状态成功且桌面关闭，回到第一个项目仍正确。初次双项目探测在当前实例作用域内释放另一个测试项目引发清理异常，改为由外层统一持有两者后重跑退出 0。配置来自会话所属项目，配置协议不允许单条用户消息覆盖这两项。注册表切换为单次快照装配，删除不可达的模板分支及重复技能过滤。39 项能力与脚本等回归、2 项动态注册和缓存复用、后端类型、文档与架构检查通过。并行桌面服务与技能修改未纳入本提交。
- 第七轮 0ac483392 已推送，推送检查 8/8，拓扑 1209 模块 10 个独立导入通过。

## 第八轮 Recall 与计划：长错误被误判为无进展

- 沿持续目标回到主循环。隔离会话使用本地 OpenAI 兼容流式端点、真实工具管道和脚本线程，在每次请求修改同一个状态文件。模型重复以同一段脚本读取并抛出约 5300 字符的错误，末尾含依次变化的 iteration-N。后续请求中能读回不同的值，第 4 次起出现无进展警告，第 7 次触发 RepeatedToolCallHardBreakerError。全仓查 failureComparisonKey、recordFailure、recordCompletion、recordSettlementTime、guardDecisions、providerCalls、toolFailureCauseFromUnknown、renderToolFailureCause，核对 03-control、12 月 wave3 和 round20、工具管道与重复调用测试。
- 已有代码会序列化结构化错误，却在比较前只保留前 4096 个字符，持久化和模型读取保留后文。命名错误的结构化代码也未参与比较。服务方流式错误调用比较器后丢弃警告，批执行一份决策另分三个回调表；settlement 只在没有 failure 回调时才读，两个回调总是同时创建且同时注册，分支不可达。审查了本地、推测和服务方执行、取消与会话重建；Task、Mission、普通与子会话共用处理器，调用顺序按单批输入，状态保持在单轮执行内。没有持久化队列或跨进程调度变更。
- 计划比较完整错误内容和可观察的类型化数据。避免比较堆栈、独立调用编号或自己追加的提醒；保留声明独立进展的轮询及同批保护。只留一份决策记录，统一服务方和本地的提醒、元数据与错误持久化。验证 8 次长错误尾部变化的真实传输和持久化、稳定报错的提醒与终止、结构化数据和并行批次；无配置、界面或迁移。代价是长错误按完整长度计算，历史仍只保留固定大小的比较值。
- 第八轮回验。相同脚本和本地流式服务，8 次各异的长错误均持久化为 tool-execution，连续 8 次在下一请求读到实际尾部进度，第 9 步正常 stop。对照组保持尾部不变，第 4 至 6 次警告，第 7 次持久化为 repeated-tool-call-hard-break。命名错误正文相同但行号变化时允许执行，行号稳定后恢复警告。处理器减少 30 行，删除三个派生映射和未命中的单独结算回调。重复工具、批管道、恢复和事件边界 4 文件 60/60，后端类型、文档和架构通过。测试用提供方标识 doom-loop-local 仍有现成开发包参数名弃用警告。
## 第九轮 Recall 与计划：目标工具的持久调用身份

- 根据持续目标复查 Chat、Mission、Task 与委派的身份。隔离聊天会话经本地流式提供方传回 243 字符的工具调用编号，使用合法参数调用 create_continuous_goal。助手最终 stop，持久化工具为 error，requestID 被 200 字符上限拒绝，目标不存在。Session 工具调用编号是外部不定长字符串。原生工具把消息号和它拼接作为目标的请求身份，Task 调度器已经使用宿主分配的持久化 ToolPart.id。原生工具还在外层参数校验后的内部重复构造请求。上限是公开请求契约，不应扩大以容纳内部拼接。
- 全仓检索 ContinuousGoalTools、createContinuousGoalAiTool、goalOwnerForAgent、请求与事件存取、ToolPart、ensureToolPart、调用作用域、权限恢复、委派的 requestID、目标测试及 continuous-goal 架构。Session 工具在真实执行前已经持久化 ToolPart 并将其编号送入上下文。脚本仅能读取目标，不能变更。子会话仍受所有者约束。委派取消中的请求编号是独立追踪字段，消息与工具另有身份，不承担目标重放。目标的历史 request_id 是不透明字符串，事件重放读取原值，无须改写旧事件。没有新增事件、持久格式或调度行为。
- 统一原生变更与任务调度的请求来源为该次持久化 ToolPart.id。只读查询不需要变更标识。保留用户请求长度、版本冲突和目标所有权校验。用长外部调用编号复查创建与更新，验证相同持久部件的重复请求、独立请求及跨角色隔离与进程恢复。确认公开接口不变。旧会话中已经失败的调用不会自动重发。
- 第八轮 872bbb0a6 已推送。第九轮回验通过。真实本地提供方发送两个 244 字符的调用编号，工具部件保留原编号，创建与暂停均 completed，后继两次模型请求收到 active、paused，数据库终值 paused。Chat 和 Mission 分别校验同一部件重放及新部件旧版本冲突。目标独立性、跨进程恢复、模型阻塞与服务接口等 7 文件 53/53，文档与架构索引通过。外部模型与用户真实目标未参与测试。
## 第十轮 Recall 与计划：按会话归属查询目标

- 持续目标要求用可靠的轻量实现替代重框架。隔离同项目内写入 8、32 个无关的已完成聊天目标，测量真实 inheritedContinuousGoal，每组 8 次、重复三组。没有历史记录时每次约 0.46–2.11 毫秒，32 条后为 22.11–30.82 毫秒，子会话继承自身目标约 24.37 毫秒。这些是本机对照数据，不作通用性能承诺。
- 全仓查 projectGoalOwners、goalScopeSessionIDs、inheritedContinuousGoal、captureContinuousGoalUsage、sessionLineageIdentity、missionTaskBinding、missionTaskConditions、协议事件索引和连续目标用量的全部写入与读取。已读连续目标架构、用量与恢复、任务归属、账本、配置和对应测试。组装提示与每次提供方请求捕获用量都读继承目标，原实现先扫描项目所有创建事件，再逐个加载完整事件流、关联状态和用量，最后比对会话范围。重复读取无关已完成项，独立目标的异常也可能影响不相关的请求。用量关联按目标编号写入 stream 聚合，现有查询却只在事件正文中匹配。全项目恢复枚举仍有独立用途。
- 计划在请求路径先按持久化会话祖先、对应 Task 和明确绑定的 Mission 缩小候选，再按原有范围与归档授权验证，使用现有聚合索引。把已复用的 Mission 任务绑定读取移到任务数据层以避免引入界面和工作台依赖。统一重复的不可用所有者处理，保留控制器的全项目恢复、归档和独占边界。用量关联使用既有 stream 聚合与历史用量事实。无需新索引、缓存、模式或任务状态。验证直属、委派多层、同项目无关多个目标、跨项目、Mission 下 Task、归档、迟到用量、并发与重启，重跑隔离对照和真实检查器。风险是漏掉祖先或已归档父目标，不改变已有目标附着与预算口径。
- 第九轮 fa3165fa7 已推送。第十轮同一脚本重新采样 32 个历史目标下 0.37–0.38 毫秒，第二次运行 32 个时 0.32–0.36 毫秒、64 个时 0.33–0.45 毫秒，子会话命中目标分别约 2.23、1.78 毫秒。三个各有嵌套子会话的独立拥有者按 31、47、53 词元精确入账。连续目标与账本共 10 文件 65/65，后端类型、文档、架构通过，覆盖实际进程退出重启。另测恢复候选查询在同项目有 32 个历史目标和一个活跃目标时约 33.63 毫秒，仍有项目级重复读开销，继续审查。
## 第十一轮 Recall 与计划：目标恢复重复遍历

- 继续沿目标与恢复核实上轮暴露的项目级开销。32 个不同已完成目标下，真实 projectGoalExecutionCandidates 空选三组约 17.37–26.18 毫秒，增加一个活跃目标后选中该拥有者，平均 33.63 毫秒。Scheduler 每秒先找活跃目标所在目录，每个目录再查项目内所有创建事件，重复投影已结束、用户暂停和已阻塞的目标。latestGoalContinuation 也为同一次规划重读当前目标与事件，存在前后读取不同目标身份的窗口。已查 controller、store、协议表索引、独立项目初始化、恢复测试与  continuous-goal、03-control。原有最新决策子查询只按事件正文中的目标号匹配，漏用所属聚合的索引。
- 生产入口包括进程启动后周期恢复、显式协调、Chat、Mission 唤醒和 Task 根输入。复核用户输入、已接受未回答、运行中、重试、等待、终态、归档、独立实例与多项目。调度器按目录读取提示，只在重新核验拥有者与执行事实后初始化。已达到预算的目标如果有未回答的已接收输入仍须恢复。保持计划、授权和事务准入各自重新检查，不在这些边界间缓存。控制器诊断、全局扫描共用同一份候选筛选，按目录传递拥有者，明确隔离同项目多目录，过滤用户已显式停用的意图，保留运行时边界复查。目标和上次续轮从同一份事件读取，避免误用新目标的请求。验收包括多角色、不同状态及替换目标、进程崩溃恢复与实际预算归属。无持久格式、发布或用户界面变更。
- 复审还发现，已接受的上一条输入恰为最新用户消息时先按编号查一遍消息，再按会话查同一条，正常已完成的请求又计算两次相同的执行边界。这些查询之间没有异步等待。保留对已接受未回答消息的核验，只有执行边界未就绪且存在上次续轮时需要核对最新消息，使用一次执行边界结果。实际交付的事务内复核独立保留。
- 第十轮 3ce683cb2 已推送。第十一轮空候选 32 个历史拥有者实测 0.26–0.63 毫秒，另加一个活跃目标的选择从 33.63 毫秒变为约 4.24 毫秒，均属同机样本。按同一会话先后创建两个目标，旧目标的续轮不会参与新目标的计数和身份，新目标第一轮请求重复准入返回自己原有的请求。目标恢复 8 文件 61 项、后端类型与文档检查通过，删除重复边界读取后 4 文件 33 项复跑通过。实际退出恢复只保留一个控制输入和一个后继回复，目标为 budget_limited、turnsAccepted 为 1。
## 第十二轮 Recall 与计划：Task 空目标的返回值

- 继续检查各角色看到的目标。当前 get_continuous_goal 公开约定为目标对象或 null。隔离 Task 通过 EngineService、调度器真实运行时契约、权限作用域、工具注册与 provider 封装查询未设置的目标，返回 output 为空字符串、title 为空字符串、metadata 为空对象。聊天与 Mission 路径将 null 序列化为字面量，附带连续目标元数据。全仓搜索 createContinuousGoalAiTool、ContinuousGoalTools、normalizeToolResult、wrapExtraTool、resolveCoreProjectedTaskToolExecutionScope、原生目标工具消费者及规格。
- 根因是目标操作虽已共享，原生工具仍在最外层单独生成结果，调度器直接交给通用规范化，原始 null 在那里表示空正文。把既有目标结果封装放到共用执行边界，保留投影所有权、权限与持久化校验。不变更其他工具对空值的语义，不调整数据库、调度、调用编号或公开接口。验证任务两种现有绑定的空目标、可解析内容与持久回执，直接工具与目标生命周期回归。
- 第十一轮 118e21708 已推送。第十二轮同一隔离 Task 重新执行，空目标正文为可解析的 `null`，标题 get_continuous_goal，metadata.continuousGoal 为 null。接着创建目标，第二次读取返回相同目标编号和完整 objective。两条会话工具记录均为 completed，正文分别为 null 字面量和目标对象。真实投影与直接注册两种权限路径、独立目标、Mission 传输与编排器工具共 4 文件 50 项通过，后端类型检查、文档和架构索引通过。

## 第十三轮 Recall 与计划：权限执行成功前核验结果可读性

- 继续追踪工具完成与恢复的同一性。隔离项目经授权、真实 SQLite 事务和 validateCurrentPermissionLedger 复现。四次依序返回 undefined、null、普通对象和带有 toJSON 且返回 undefined 的对象。前三次写入可读结果，第四次写入只有 kind=json 的外壳和 execution_succeeded，执行方收到原对象，账本检查器报 execution_result_invalid。原写入只检查序列化外壳是否为 undefined，外壳本身必为对象，内部 value 被整体省略却能进入成功事务。若先前已写入这种损坏记录，原值无法由空外壳还原，保持明确完整性错误。
- 已核对 02-data、security-permission、权限决策与恢复历史，检索 durableExecutionResult、resultFromDurable、completeExecution、authorizeAndExecute、PermissionExecutionResultTable 及回执、工具完成与恢复测试。聊天、Task、Mission 的直接和投影调用、脚本与外部协议均经权限层。即时策略放行且无需结果账本的路径不涉及该写入。需持久结果的新执行、远程任务恢复都汇入同一写入点。权限回放、会话中断恢复、完整性检查已共用解码。以精确 Project、会话与调用划分，在成功事务前检查实际序列化后读回的载荷，复用既有解码，移除无效检查。保留原始运行时对象以及真实 undefined 和 null 的不同语义。不可持久化属于已开始执行后的存储失败，必须保留原始启动证据和所有者，继续由既有租约、重启与重试流程判定结果未知，禁止重新执行。无新增数据库格式、权限策略、界面或发布改动。
- 验收含原有大整数序列化失败、被省略的载荷、可读值、进程所有者、并发与多项目、恢复和账本检查器。另查到 dispatcher 内一个旧附件函数仅由测试和两处再导出引用，当前生产统一用 materializeToolResultInlineAttachments，下一轮单独核实后做减法。
- 第十二轮 a287ec3ca 已推送。第十三轮原脚本重跑，正常三份值对应 undefined、json null、普通对象，被省略的载荷抛出 TypeError，三个最近事件按顺序为 requested、allowed_once、execution_started，真实 validateCurrentPermissionLedger 通过。权限两种模式、账本、工具回执与中断恢复、快速策略路径 5 文件共 50 项通过，覆盖多项目与同一协议任务的恢复。后端类型、文档及架构索引检查通过。未扫描或修改用户库。

## 第十四轮 Recall 与计划：统一附件识别与写入

- 持续执行原始目标。真实隔离会话的 Session.updatePart 单独接收 Hello 的非空内联 Base64（二进制转文本编码）数据时报 InlineBase64InPartError，前面加上空的 `data:text/plain;base64,` 和分隔文字后却把 60 个字符原样写入，读回仍有完整字节串。同一文本走 finalizeStandardToolResult 则得到正确的附件引用。诊断层将后者降为普通数据链接，丢失了媒体类型与载荷长度。
- 全仓核对 02-data、附件来源与单遍物化记录、findNextInlineBase64DataUrl、inlineBase64DataUrlMatch、片段标记和写入、MCP、工具及恢复调用。普通字符串写入附件库的扫描会跳过空头部，存储校验、钩子后检查、附件媒体核对与诊断层则各自依赖只看第一个头部的匹配，另有正则再次计算负载长度。准备统一使用现有非空区间，将媒体、位置和长度直接来自该区间，保持诊断替换回调的当前位置，普通文本允许空头部，结构化附件要求单一完整地址。保留 MCP 文本独立的附件列表、阈值和顺序规则。所有写入入口在同一层核验，恢复沿用现有物化边界。不改数据库和外部协议。
- 全仓 materializeToolResultAttachments 只在 dispatcher 定义，surface-resolver 和 SessionLoop 再导出，仅测试重新处理已落库附件。它单独解码且只看第一层附件，生产实际走 materializeToolResultInlineAttachments。删除旧函数、再导出、无调用的导入和仅测试旧函数的断言，保留实际项目和字节读回检查。验收通过真实 Session 写入错误、处理前后正文、附件库内容、插件与诊断、工具恢复测试及类型和文档检查。
- 重跑同一隔离会话，混合内容和单独的 Hello 载荷均得到 InlineBase64InPartError，位置分别为 52、23，媒体类型为 text/plain，载荷长度均为 8。空头部原样存储，工具物化后再写入的文本保留前缀，取出项目引用读回 Hello 原字节，结构化拼接地址得到明确错误。诊断回调区间、临时项目附件写入、并发与跨项目、工具恢复 25 项，另有分派与 MCP 各 1 项，共 27 项通过。类型、文档和架构索引通过。7 个生产文件删除 90 行、新增 18 行，保留一个扫描入口。第十三轮 917e7c494 已推送。

## 第十五轮 Recall 与计划：准确区分退役的内置 MCP 与用户配置

- 用户追问「这个browser工具不是退役了吗为什么会出现在这里」「对应的mcp包是不是删除了？」。已确认 d329780ab 删除内置包装和命令，e05f5de24 删除构建外壳。原生 browser_observe 属于 browser-use。继续排查删除后的配置迁移。当前 mcp.browser.open.failed 是外部 MCP 授权页面打开失败事件，与内置服务无关，保留。
- 读 04-extensions、05-config、12 月 13 日原生替换与历史减法决策、原版本 BrowserMCPBuiltin.command、ComputerMCPBuiltin.command、构建可执行文件名、McpConfigSchema、配置分层、项目写回与相关测试。全仓检查 migrateLegacyBuiltinMcp、parseEffectiveConfig、parseSourceLayer、snapshotForProject、旧命令和禁用写法。旧版本内置命令来自 OpenCorvus 可执行文件或 Bun，桌面工具的源码形式使用 Bun 和绝对 stdio.ts 路径。服务端已移除，存量用户配置的迁移仍需保留。
- 隔离只读真实项目快照中，acme mcp browser、vendor mcp computer 和第三方多参数命令会丢失，尾部相同或含某个路径就被识别为内置。另在父层声明启用的外部本地与远程服务，下层只写 enabled=false，结果两个原生开关都关、两个外部服务都开。只设原生 mode 或 agent_cursor 且同层用旧简写禁用时，设置字段使旧开关被丢弃，最终两个原生开关均为 true。未启动外部命令或访问服务器。
- 在源层合并前一次识别历史命令与无外部归属的禁用简写，按源层补齐 enabled，显式原生开关优先。有效配置边界仅校验已合并配置，避免重新解释继承后的外部声明。保留第三方命令及其配置，以实际启用状态为准。仅更改现有配置迁移的识别，不增加运行时、双读、数据库格式或发布变更。风险是历史自定义改名的可执行文件无法仅凭尾部辨认，按外部服务保留。网络与程序启动不在验收范围，使用本地源、有效快照和无关写入后的再读取检查，覆盖平台路径、原生优先、全局配置与项目覆盖。
- 首次修复后四套本地命令、父层本地与远程覆盖、新旧开关的快照正确，配置 34 项与单项旧配置迁移检查通过。追查承诺的写回时，实际项目写用户名后，第三方命令、timeout 和 disabled 均保留，旧内置键却仍存在。再依次设置开、关、null 清除覆盖，最终磁盘原生 enabled 已删除，项目源与有效值却仍显示 false。原因是带注释 JSON（JavaScript Object Notation，对象表示法）直接向原始文本打补丁，旧条目下次投影重新提供禁用值。已复核 05-config、writeConfigFile、patchJsonc、migrateCanonicalConfigText、mergeWithNullDelete、全局与项目 writer、MCP 字面写入及锁。补充计划在同一写入锁内依据源层迁移的实际变化精确替换旧字段，先转换作者文本再应用补丁，候选同样规范化，保留注释、无关字段及原有字面量校验。普通只读快照不写盘。正向测试覆盖初次显式写、清除覆盖和恢复父层启用值。
- 复验四套启动路径以及两个外部服务继承、原生字段部分设置和开关显式覆盖。真实配置首次保存迁移旧值后依次切换 true、false、null，重新读取有效值依次为 true、false、true，清除后回到父层。原有第三方命令、timeout 和启用状态保持原值。原项目的旧禁用声明与命令通过隔离 Server.App 的 /mcp 写入同名第三方服务，均返回 200 和 disabled，快照与磁盘一致，原生开关均为 false，未连接或执行外部命令。配置分层和写入 35 项、迁移 1 项、服务名称与字面投影 2 项、后端类型、文档与架构索引通过。第十四轮 f980394f0 已推送。

## 第十六轮 Recall 与计划：助手引用已退役服务导致项目加载失败

- 第十五轮 e29f99190 已推送。对同一用户疑问继续沿授权入口测试。d329780ab 前的配置会自动添加 browser 和 computer，旧项目无需本地声明即可显式引用。实际隔离快照中同时读取旧 mcp_server_refs 和新 mcp_servers 的旧内置名称，validateConfigCandidate 报 ConversationCapabilityInvalidAssignmentError，chat 引用未知的 browser。旧包装退役和服务配置迁移没有处理引用，留下悬空授权。在另一个项目配置两个仅首尾空格不同的服务，直接写入 work 启用带空格的名字，校验成功却指向另一个服务。能力路由已拒绝这种输入，配置层却先 trim 改变名称。
- 已核对 05-config、04-extensions、配置迁移与 12 月 13 日决策、原始默认注册、JSONC 保留约束、ConversationCapability、capability-transaction、isConversationMcpRef、配置候选校验、启动、工具声明与能力规则、NativeAgentOverride、PrimaryAssistantRegistry、两种主助手及测试、公开接口和生成脚本。工具归属在工具池中声明，权限由现有 agent.permission 解释。Work 已经有同一权限解释器，但配置只接受 chat，Work 不允许编辑提示。只暴露 work.permission，复用同一权限类型与工具编号，禁止引入第二套开关。
- 在现有源层迁移时按实际 MCP 名称归属清除悬空内置引用，外部同名服务和其他引用保持原义。旧启用引用转为现有原生工具可用性，不新增授权。旧显式禁用通过该角色原生工具的 deny 规则保留，独立于另一个角色，继续遵守已有显式原生规则。持久化复用明确写入边界，已有原生规则和外部服务不得因保存而改名。输入校验复用已有精确名称规则，Skill 的名称规范不变。验收包括配置文件和路由的相同错误、旧数组与当前列表、原生权限、真实同名外部服务、无关错误、项目加载与保存、生成客户端和类型检查。只做本地后端验收，无付费服务、发布或界面改动。
- 角色验证另有实证。原生助手在输入 {"*":"allow","read":"deny"} 时错误地允许读取。已声明字段与 catchall 合并时重排了键，原本后匹配优先的规则逆序。还用两个方向的 browser_observe 与 *、嵌套 read 下 docs* 与 * 分别复现。即使解析顺序正确，缓存也把两种顺序算作同一配置，依次返回 deny、deny 和 allow、allow。已检查 Config.Permission、CapabilityRules.fromConfig / evaluate、NativeAgentRegistryCache、各角色注册器、配置刷新 runtimeConfigsEqual、文件写入与缓存测试。保留规则顺序与仅允许简单动作的字段限制，缓存和刷新使用原有规则解释器产生的有序序列。其他普通配置对象仍不计键顺序。回归需要真实相反顺序和不同决定，禁止以摘要本身验收。当前发现的旧缓存测试含无效摘要断言，删除并保留已有实例复用与刷新验收。
- 持久化验证使用旧禁用 chat 的 browser、work 的 computer 和 read。首次解析和保存后，按 browser_observe、computer_observe、read 顺序，Chat 得到 deny/allow/allow，Work 得到 allow/deny/deny。隔离项目实际搜索中，Chat 从 21 项增至 22 项，仅加入 computer_observe。Work 从 22 项增至 23 项，仅加入 browser_observe。两组各自持久化搜索结果，未调用浏览器或桌面。带空白的引用返回精确到 enabled[0] 的配置错误，其他未知名称保持 InvalidAssignment，真实同名外部服务正常通过。三组键序互换的权限决定分别为 deny/allow、deny/allow、allow/deny。
- 修复旧测试将原生 browser、computer 作为已连接外部服务的模拟，改用实际目录与授权，旧数组的外部同名用例显式声明真实外部归属。首次跑发现缓存隔离和移除的共享 spyOn 导入问题，修正后 5 文件 49 项配置、权限、写入和缓存测试，2 文件 9 项实时会话与能力路由全部通过。权限结构的交叉校验保留只接受简单动作的字段，已重新生成 OpenAPI（开放接口描述）与 SDK（Software Development Kit，软件开发工具包），客户端构建、后端类型、文档及索引通过。

## 第十七轮 Recall 与计划：存量迁移不得改变新授权的归属

- 延续当前目标。第十六轮 8120b8f45 已推送。回归用隔离项目、真实 Server.App、配置文件及重新读取的权限复现。对未配置的普通服务禁用返回 400，换成 browser 却返回 200 并写入 chat 的 browser_observe 拒绝规则。项目删除仍由 work 引用的 ordinary 返回 400，删除同样被引用的外部 computer 却成功，原生 computer_observe 从未声明变为 deny。全局提交同样复现，且添加同名服务会把原来的原生拒绝改成外部引用。写入后真实重新读取已确认。命令行的 writeMcpConfigEntry 在旧禁用配置上直接覆盖 browser，丢失原生开关及助手拒绝规则。实际 POST /mcp 更新同名本地服务后保留了上一份定义的环境项和超时，换成远程类型返回 500。全部使用禁用的独立测试连接，不使用用户凭据或外部服务。
- 已查 04-extensions、05-config、2026-11-12 的写入展开和确切命名记录、历史内置注册、全仓 parseSourceLayer、loadState、writeConfigFile、resolveProjectCandidate、commitGlobalProjectCandidates、Config.getProject、writeMcpConfigEntry、literalField、ConversationCapability、权限与凭据结算、真实路由、项目配置与全局多项目检查。源层解析既负责存量引用迁移又被当成新候选解析器；项目补丁应用前后和提交校验期间重复迁移，导致真实校验看不到悬空引用。全局更新用新父层解释磁盘原字段，项目自己的授权含义发生变化。命令行独立改写文本，注册接口把完整连接当递归合并。旧实现的多重读入和两类写入造成了这些分歧。
- 计划将旧引用转换限定在已存储源和既有作者文本。新增授权或删除连接使用未改名的新候选，由既有校验给出精确 InvalidAssignment；同时清除引用的合法操作继续成功。保留只读加载中实际合并的项目源，复用它做全局前后同名归属核验，避免跨文件隐式移动授权和未授权改写其他项目。只在会改变已保存授权或禁用归属时按既有配置候选错误返回项目和服务。项目和全局的命令行写入共用同一文件所有者、候选校验与结算，完整定义按原名替换，普通 JSON 合并补丁语义不变。删除仅供已不存在的非 JSONC（带注释的 JSON）目标使用的写入分支及未使用钩子。验收包含旧配置、同名服务、真实路由、启停与身份、项目和全局、层级覆盖、原有并发与重启、静态类型和文档检查。不涉及用户进程、发布、产品界面或数据库变更。
- 边界复审发现读取优化的回归。原 Config.getProject() 的管理语义读取项目拥有的真实定义，MCP 启动核对待结算凭据和项目服务状态均依赖它。先在隔离项目写入 reports，再设 OPENCORVUS_DISABLE_PROJECT_CONFIG=1，优化版返回项目目录与生效目录均为空，恢复为 0 后二者才都有 reports。显式管理读取在禁用时仍应解析同一代的项目文件，只保留源投影，严禁把它并入运行配置。第一次多项目测试只创建了文件，未取得项目身份，因此没进入已注册项目集合。改为实际注册并检查两份原始授权再提交全局候选。
- 验收结果。相同隔离环境重跑，新建未配置的 browser 授权和单独删除已引用的 computer 均为 400，原文件保留两项服务与原授权。同步清除引用和服务返回 200，两项原生工具仍按自身权限允许。全局新增和移除会转移授权时均得到 ConfigCandidateValidationError，显式保存项目后新增同名外部连接可正常完成。命令行写入保留 native false 与聊天拒绝选择。注册接口本地、换命令、转远程三次为 200，第二次只保留 beta 与禁用值，第三次返回正确远程定义。管理读开关两种情况下都得到 reports，运行时只在加载项目配置时出现。生产代码 83 行新增、124 行删除。
- 真实连接注册、凭据提交与进程恢复、能力路由 4 文件 26 项，配置分层、项目文件所有权、多项目和进程间收敛 4 文件 53 项，技能替换与命令行并发提交、进程退出恢复 1 项，共 80 项通过。后端类型、文档检查和架构索引通过。测试使用项目的隔离临时目录和本地样本，未读写用户凭据、连接真实外部服务或改动运行中的用户实例。

## 第十八轮 Recall 与计划：中途收紧的委派权限跨轮保存

- 持续目标转入子代理。第十七轮 8dfc2429f 已推送。全仓检查 delegate_agent 的定义、默认与只读 profile、子会话归属、Session.setPermission、Session.fork、readLiveInTransaction、SubagentRuntime.spawn / resume / fork、登记与持久重建、PromptRuntimeHooks.beforeLoop、所有测试和 03-control、04-extensions、12 月 12–13 日隔离与权限收敛记录。只用临时项目、本地流式提供方接收真实请求，返回固定完成文本。相同子会话连续创建、续跑并设置 read_only=true、续跑省略参数。实际请求中探测 read、bash、edit、write 这四个声明，结果依次为四项、只读、四项。权限 allow/deny/allow，运行记录 false/true/false，磁盘始终为 delegated-default。工具描述承诺续跑保留限制，重启恢复同样依赖未更新的磁盘委派数据。
- 根因是首次创建或分叉已经原子保存权限与委派元数据，续跑只更新权限，后续从旧委派元数据重建。内存运行状态遮蔽了磁盘差异。之前为抵消单轮开关覆盖会话权限写的 beforeLoop 现已无对应覆盖行为，仍对每一轮在输入持久化后重复写入旧权限。仅此一处生产调用，另有四个测试文件模拟它。删除回调、无效重写及测试内专用触发，保留实际输入持久化、取消与生命周期钩子。
- 正常入口仅 standalone coding / chat / work，Task、Mission 与专家执行不进入该工具。复核共享委派运行时的前后台、共享目录、隔离目录、子会话克隆、等待/取消/丢弃、实例释放后重建、失败和并发。计划复用当前 Session 权限事务，重读存活会话与精确父级、项目、委派身份，防止陈旧续跑放宽已收紧权限或覆盖丢弃状态。权限、profileID 和 readOnly 同步，保留其他元数据，运行句柄使用事务返回值。子会话仍结合当前父级权限和工具开关。已有格式承载所需字段，无新表、无工作树创建或用户进程操作，不从此前已丢失的历史意图猜测授权。聚焦测试及真实流式复验创建、持续只读、显式尝试放宽、重新加载、父级隔离与普通续跑。
- 真实流式闭环复验已能跨实例保持只读。组合测试触发已注册跨实例消息桥对 ses_other 的实际归属查询，报无法解析项目。检查 message-bridge 的全局错误订阅和测试可知旧测试发布到两个虚构会话。改用同一隔离项目的两个真实会话和对应时间线标识，保留精确的错误路由和代际回执检查。
- 进一步重跑旧 forked read-only 用例，工具上下文缺少必填 executionSurface，模拟提示入口自己合成回复，且与新加的真实本地流式检查重复。全仓核对无外部脚本绑定旧标题，计划合并至统一流式检查，保留父历史、分叉、持久查看/等待/取消、模型、交接和工具禁用合同，删除 200 余行旧模拟。独立进程再读已验证读取完整委派状态。
- 复验四次实际流式请求。初始探测的工具为 bash、edit、read、write，切换为只读、下一轮省略参数、再传 false 后三次都只保留 read。四次均 terminal_success，后三次当前配置均为 delegated-read-only，权限 deny，列表只读。另用独立进程 14768 完成前两轮后正常退出，进程 24356 从同一临时数据库重建 completed、readOnly=true，第三轮仅得到 read，两进程退出码均为 0。未使用外部模型或委托其他开发代理。
- 委派运行时、角色与归属 16 项，取消、并发、并行和重试 5 项，真实流式创建、分叉、关闭重开及陈旧写入 2 项，共 23 项通过。后端类型、文档与架构索引通过。本轮未创建工作树，隔离目录入口通过共用权限写入路径审计。

## 第十九轮 Recall 与计划：等待中的模型循环沿用旧权限

- 第十八轮 61f643c4d 已推送。持续目标下，下一轮让父会话在子代理已经只读后再禁用 read。真实委派结果中的当前权限为 deny，但流式请求第三步仍列 read，本地提供方按声明读取隔离 sample.txt，工具结果和下一次提供方请求都得到特定的 LOCAL-READ-17，数据库为 completed。普通 coding、chat、work 同一会话分别按 allow、deny、allow 改变 read 权限，9 次实际模型请求中 read 全部可见。未执行外部连接或操作用户文件。
- 仅做观测的本地跟踪显示 promptPhase 在交接后始终为 open，延迟后再请求仍复现。每次新调用即使读到最新 Session，输入也可以由原有待命循环处理。磁盘规则 34→54→55→55 条，实际 surface-resolver 合并时四次都收到最初 34 条。声明层和执行层均消费该旧对象，上一轮只读开关通过独立消息遮蔽了差异。全仓查 SessionLoop.loop / enterLoop / processTurn / Step 执行、Session.getInProject、EffectiveConfig、任务模型绑定、resolveOccurrenceHarnessGrants、Skill 与工具分派、会话开关和旧会话快照、等待和唤醒测试。已读 03-control、04-extensions、05-config、06-provider、工具与权限和调度历史。
- 涉及所有复用循环的助手、子代理、Mission、任务根和 Worker。检查同步与并行输入、待命唤醒、步骤继续、压缩后重入、取消、提交后重试和进程恢复。既有 Session 只固定身份、工作目录与调度归属，准备模型步骤时按原项目和会话重读当前存活记录，统一传递给授权、提示词及工具准备。保持已准入工具的执行生命周期、任务已固定合同和模型选择、一次性工具开关语义。避免引入轮次缓存、额外调度或专用子代理检查。验证当前和后续实际请求、收紧和恢复两个方向、委派、多项目、等待唤醒、取消、任务与 Mission 回归。无数据库或界面变更。
- 复验三个独立会话在相同待命循环连续处理三轮，读取按 allow、deny、allow 变化。Coding 实际工具数 20/19/20，Chat 为 21/20/21，Work 为 22/21/22。委派只读后第三轮禁用 read，清单从 10 变 9，显式发出同一 read_probe 得到 AI_NoSuchToolError，持久工具结果为 error、tool-input-invalid，随后恢复为 10 项。正式测试同时验证 read 与 glob 交替可用，普通与分叉各 7 个模型步骤，含真实过期工具请求与跨实例恢复。共 2 项流式、47 项共享执行轮次、唤醒、取消、Task、Mission 和执行权限回归通过，后端类型、文档及架构索引通过。已准入的在途请求继续沿原有生命周期完成。
- 后续问题实测，单次 EffectiveConfig.effective 通过 Session.get 读根会话 5 次，子会话深度 1、5、10 对应总读取 7、15、25 次。下一轮合并同一次解析内的重复回溯，不跨模型步骤复用权限。

## 第二十轮 Recall 与计划：单次配置解析共享根会话

- 延续轻量化目标。已实测四种深度各 6 次 EffectiveConfig.effective，仅读取次数为 5、7、15、25，根会话单独占 5 次。全仓检索 EffectiveConfig.base / overlay / directory / capabilityProjectDirectory / effective、任务和会话根解析、resolveAgentModelRef、Prompt 与工具调用、SessionContext、Session.getInProject、固定模型选择及测试。读 05-config、06-provider、历史配置分层与模型归属、任务目录和会话覆盖设计。原实现项目配置与覆盖并行解析，两遍回溯同一祖先，又凭编号多次重读根会话。既增加成本，也使同次解析可混用不同时间的记录。超深链条达到 64 步后仍有父级时会错误采用中间层。正常会话创建本身受深度和项目边界约束。
- 目标在单次调用内取得当前所属根会话并按原项目核对祖先，直接读取根上的覆盖与项目目录。保留显式任务与会话的绑定校验、缺失任务根的模型错误、无显式目标的环境根语义、任务执行目录与项目工作目录的区别、当前真实配置与模型选择。避免引入持久缓存或跨请求复用，上一轮模型步骤的权限重读独立保留。验收使用隔离项目、根与多级子会话、显式与环境来源、覆盖修改、真实任务、错误任务组合、流式工具及现有回归。无数据库、界面或发布变更。
- 第十九轮 09a95dcfd 已推送。对相同的 0、1、5、10 层会话重复 6 次，每次配置解析合计通过 Session.get 和 Session.getInProject 读取 1、2、6、11 个会话，根各一次。原 5、7、15、25 次。同机每次平均 12.76、11.46、15.08、17.57 毫秒，作为运行样本，不设耗时门槛。真实 Task 组合验证中，当前环境模型 other/model，任务根及其两层后代配置均解析为 firmware/gpt-5，错误的显式会话组合得到 MissingModelConfigError。独立执行子目录与配置项目根分别验证，修改根覆盖后下次读取可见。
- 配置层、Mission、会话创建、侧聊与压缩 55 项、任务绑定及冲突 2 项、真实流式委派 2 项，共 59 项通过，类型检查、文档与架构索引通过。调用方检索发现 tool/external-directory、webfetch、code-intel、edit、write、apply_patch 等路径在显式会话读取失败时捕获全部异常并改读环境配置。下一轮需用真实项目核验影响与失效边界，不把代码线索单独当作运行故障。

## 第二十一轮 Recall 与计划：已删除会话的工具执行

- 上一轮 d2e06579a 已推送。独立临时项目创建会话，通过 resolveSessionExecutionAuthority 取得真实归属，EngineService.deleteSession 返回 physically_deleted，显式 EffectiveConfig.effective 报 NotFoundError，持原上下文的 WriteTool.execute 却返回 Wrote file successfully，实际文件读回隔离样本。仅在直接调用公开工具边界的隔离重放中验证该问题，不推断删除过程中完整调度分派仍会放行。
- 全仓检索 assertBuildWriteDirectory、assertExternalDirectory、Tool.sessionOptions、EffectiveConfig.effective 及异常处理、executionFiles、shell、真实工具测试。已读 security-permission、03-control、05-config 与 12 月 10 日沙箱记录。原检查吞掉 Session.get 错误，无法解析会话就失去 build 身份。目录/沙箱读取还有降级到当前进程或环境配置的路径。普通写入、附件、编辑、补丁源和移动目标均走同一层。补丁逐路径查相同配置，写入后语言服务又重新获取并回退。网页和代码查询也重新选择配置，shell 本身读显式配置但路径检查重复查询。
- 复用现有会话和项目读、沙箱、任务进程边界及 Tool.sessionOptions，在每次工具调用前拿到对应会话和有效配置。各路径仍逐一校验，诊断复用本次配置。普通/任务/委派、单路径/多路径、跨项目、已删除/恢复共享该入参合同。保留工具流、权限账本、原事务与已启动操作的取消机制，不增加主机决策、持久化结构或缓存。校验聚焦失效会话、真实文件写入与诊断、补丁、沙箱、命令和外部读取，旧的无会话测试按现有执行上下文补成真实会话。无界面或发布工作。
- 复审发现两处旧测试仍直接导入已移除的路径检查，另一处语言服务用虚设编号，已改用真实会话。后台命令回归 39 项中 1 项失败，background-command-receipt 的 process(input) 期望分页结果第 4 次发出提醒。核对 35dbae54d、ae08301d4、ToolRepeatCallPolicy、process、maxRepeatCycle、会话重复测试与 03-control。首轮已把比较器返回 undefined 定义为证据不足并从下次重新计数，历史测试沿用此前行为。独立子进程每次输出递增编号和 300 个字符，连续 8 次得到 hasMore、256 字符、计数 1。相同脚本完整回复固定在第 4 次提醒、第 7 次中止，交替在第 8 次提醒，持续进展 8 次全部执行。补齐分页页长、状态和计数正向断言，保留其他三组对照和运行策略。
- 第二十一轮回验。原隔离重放在物理删除后得到 NotFoundError 和磁盘 ENOENT。write、edit、apply_patch、bash、code_intel、webfetch 分别核验到包含原会话编号的 NotFoundError。独立正常流程实际读回 start、middle，移动并更新和新增的双文件补丁只解析一次有效配置，磁盘分别是 finish 与 side。项目切到只读后同一个写工具收到 SANDBOX_WRITE_DENIED。build 会话的目录链接越界得到明确拒绝，合法子路径读回 inside build。测试涉及直接调用的前置验证，未声称中途撤销已通过检查的操作或重放完整调度删除竞态。
- 真实会话、文件格式、附件及修改冲突 42 项，补丁、语言服务、回滚和重定向等 9 项，命令与网页读取 39 项，独立分页与不完整结果 2 项，另有沙箱、目录与网址 3 项，去重 95 项通过。重新运行变更后的会话和目录套件、后端类型检查均通过。生产路径删除 97 行，增加 52 行。落实同一次调用内共享配置，不跨调用缓存。
## 第二十二轮 Recall 与计划：删除后的授权和读取

- 第二十一轮 9d080abdf 已推送。复用同一隔离库重放法，分别删除普通会话和有 globalChatStart 的保留历史会话。两类删除各自返回 physically_deleted 和 tombstoned，已发放的上下文调用 read 单文件和批量、list、glob、search_code 均成功，读到临时文件名或样本文字，FileTime 重新出现修订。保留历史时 resolveSessionExecutionAuthority 还能从保留行签出新的 conversation 权限。物理删除后单独用 sessionDeletedInTransaction 实查仍为 true。均是直接工具契约重放，尚无完整调度竞态证据。
- 查 02-data、03-control、security-permission、12 月工具与路径记录，全仓搜索 resolveSessionExecutionAuthority、sessionDeletedInTransaction、sessionNotDeletedSql、pendingSession、Tool.define、assertExternalDirectory、bypassCwdCheck 及相关测试，核对普通、Task、Mission、子会话和脚本入口。删除先清算运行，再逐会话保留 session.deleted（包括物理删除）。会话正常读取检查此事实，历史事件归属遍历允许保留行，执行授权直接读表也接纳该行。ToolSurfaceResolver、流式循环、工具适配、Shell 与输入物化按会话解析权限，已有工具上下文可在后续直接或脚本调用中复用。工具公共执行层只验证参数。对所有读取要求必须已落盘会误拒新任务调用前刚准备的工作会话，agent/runner 和 prompt/parts 明确在落盘前物化输入。历史投影、阶段调度、队列、删除事务及运行中取消语义不变。
- 实施时在执行权限解析的已有查询中使用当前有效会话条件，保留历史归属查询。待建身份与已签出工具在入口复用现有删除事实，返回准确 NotFoundError。每个带执行归属的内置调用检查一次，不按文件逐一查，不新增缓存、旁路标志、存储格式或模型决策。覆盖两类删除、保留历史、新建工作会话、真实读写、跨项目并行、脚本、用户附件、语言服务、流式输入和重启事实。涉及共用工具入口，复核引入查询的影响。
- assertExternalDirectory 的 options 已完全忽略，调用还传递类型及 bypassCwdCheck，读文件在检查之前已访问文件信息。删除无效参数，把任务真实路径检查移到 stat 前。prompt/parts 对文件和目录重复构造相同的上下文，额外查出的模型只传入无人读取的 extra.model，合并为一次读取实现，保留模型预检、范围、截断、附件和指令输出。无界面、发布或凭据变更。
- 身份交叉核验补充。把已签权限与同项目另一活动会话编号组合，或在独立项目中传入完整原权限读取相对路径，都返回了文件内容，后者读到另一项目同名文件。前者还可混用已删除会话权限。执行入口必须比对已签权限、当前会话与当前项目，单查上下文里一个编号仍不完整。真实调用方使用所在项目派发，托管工作树仍有原项目身份。全仓找到 8 个测试文件缺 projectID、sessionID 或仍用 standalone，均已有真实会话，换成统一的实际解析，不放宽运行时合同。增加同项目错配、不同项目隔离与原归属成功的对照。删除事实沿用已有索引，未引入存储变更。
- 第二十二轮回验。两类删除后单读、批读、目录、匹配与搜索全部得到附原编号的 NotFoundError，读取修订未重新登记。保留行重新授权及把旧身份作为待建会话传入也得到同一错误。独立进程 29716 在隔离数据库完成物理删除与保留删除后，24568 打开同一项目复核，两者的已签权限检查和新申请均为 NotFoundError，另一个正常会话仍为 conversation。真实任务工作会话提交前读回 Pending worker input，提交后得到正确任务编号和工作目录。错配会话及跨项目原上下文重放都报告身份错配，各项目正确归属分别读取同名文件的 first 和 second。
- 共享入口每个已绑定调用多一次按会话编号的删除事实读取。当前库查询计划在会话投影使用 protocol_event_session_deleted_idx，单独读取使用 protocol_event_aggregate_seq_idx。隔离小库的千次连续检查样本为 56 至 295 毫秒，不外推大库收益。无跨调用缓存。生产新增 40 行、删除 52 行。最终按当前入口完整重跑，工具授权与文件 28、流式输入 7、删除和恢复 7、脚本 6、旧夹具关联 13、委派 3、搜索 4 共 68 项通过，后端类型检查通过。仅覆盖在调用前已提交删除或错配的情况，未改变在途执行的清算。
## 第二十三轮 Recall 与计划：冻结的系统指令与实际读取去重

- 上轮 e34c77172 已核对在 origin/main，持续目标转向指令和压缩。隔离真实会话在 library/AGENTS.md 写唯一规则，打开系统前缀再读取 library/item.txt。在初始配置、会话中移除该路径、先冻结再加入、由根 AGENTS.md 用 @ 引入四种情况下，系统和 read 合计分别出现 1、2、0、2 次。另起本地流式服务复现根引用，首个请求系统内 1 次，第二个请求系统和工具各 1 次，持久化工具 completed、loaded 记录已在系统的子规则。文件读取本身正确。
- 全仓查 InstructionPrompt、renderInstructionFile、systemPathKeysForMessage、引用解析、sessionSystem、工具投影、loaded、清理、微压缩与压缩入口，核对 03-control、12 月 instruction round7、round15、logic-coherence、parity、既有 Recall 与直接测试。框架冻结的是渲染后正文。临时去重却逐消息按当下环境重扫顶层路径，丢弃引用身份，且空文件当作已展示。子目录独立递归可能重复导入同一文件。系统路径扫描还重复查询 SessionTable，未落盘时默默转环境配置，仅有虚设测试依赖此行为。生产 sessionSystem 在活动轮次已校验会话后使用，工作会话落盘前的自带文件输入只走实际读取，不应触发远程系统加载。压缩摘要里的配置路径是另一处独立调用，后续按实际模型请求核对，不变更既有压缩回执或数据库。
- 用已有 LruCache 和单个在途 Promise 同时保存本轮实际渲染的本地文件身份与文本，包括嵌套引用。取消消息级系统路径重新发现和独立登记表，保留按消息领取、失败后重试、显式清除、并行读取、根到叶顺序与跨项目隔离。仅在系统实际构建时按有效会话取配置。目录引用与系统共用渲染机制，按文件登记已经交付的来源，沿用原 metadata.loaded、instructionStart 与微压缩保留契约。核验配置双向改变、空文件、递归引用、真实流式请求和持久结果，重跑脚本、附件、并行加载、重试、压缩及远程读取测试。无界面、外部凭据或发布变更。
- 第二十三轮回验。原四组系统与工具总份数从 1、2、0、2 变成 1、1、1、1。真实本地流式模型首步要求 read，次步看到原文件正文和一份系统规则，数据库 completed、loaded 为空，结束 stop。配置双向修改、配置空文件补入、循环和并发共同引用、实际会话冷加载、超出 256 个会话淘汰、清理时仍在下载、失败重试、工作目录层次、微压缩回放与检查点刷新共 9 项，脚本 4 项、附件 7 项通过。远程读取重试在同一有效会话中实测，下载暂停改等待真实请求到达。正文和来源跟随同一个有界快照，无新持久化字段。清除或淘汰后由下一次系统构建重载。
- 下轮证据。甲会话正常请求前两次只带甲的 owner_rules.md。在乙项目环境下将甲的历史和编号交给公开 SessionCompaction.process，隔离流式服务收到第三次请求仅列乙的 other_rules.md，压缩还返回 completed。SessionCompaction.TestHooks.runtimeContext 单独重放一致。尚未证明正常调度会混入其他项目，继续核对控制创建、执行、历史权属、重试和配置的共同边界。
## 第二十四轮 Recall 与计划：项目归属应覆盖公共端口和压缩执行

- 延续跨项目压缩重放。全仓核对 SessionHarnessDriver、Plugin.openHarnessPort、createHarnessEventStream、createHarnessLiveEventStream、SessionCompaction.create / process、runtimeContext、SessionControl、SessionLoop、SessionPrompt、SessionWakeHub、SessionInboxRunner、Session.getInProject 与服务端、命令行、插件、测试及 03-control、12 月 control/loop 收敛记录。用真实持久化用户输入与事件在甲打开端口，从乙打开及复用端口均返回甲的标题，events 得到 user_input，stream 得到 event。乙提交 compact(wait=false) 返回控制编号，甲的 SessionControl.pending 确认新增 manual_summarize。与上一轮的独立项目压缩实际请求相互印证。仅在隔离端口及压缩入口复现，未据此断言已有服务路由发生跨项目访问。
- 路由多数预先校验当前项目，公共端口各分支按全局编号读取，两个事件入口重复定义相同持久读取与订阅，流真正执行晚于取得迭代器。手动压缩在创建控制前还会清理倒带。模型循环主入口及压缩控制创建按编号读取，压缩执行只验证父消息类型，运行时指令路径又隐式读取环境配置。普通、工作、委派、Task、Mission 的手动、自动、验收检查点和恢复共用创建/执行。同步与异步输入、引导、打断、授权、分叉、子代理、双事件流均需在执行项目中验证。恢复唤醒已按项目查谱系，运行时转入登记目录。保留历史查询、已进入运行的清算、租约申领和释放、空闲等待、正常终态复用及并发赢家语义。
- 复用 Session.readLiveInTransaction 与 getInProject，在每次端口操作和开始迭代时核对当前项目，保持 interrupt 同步派发，合并流的共同来源。直接循环、压缩创建和执行在副作用之前验证项目。压缩复用本次已求得的会话配置，移除隐式配置选择。用两个独立项目、失效端口和正常端口核验命令、快照、事件和控制，验证实际压缩提供方请求、回放及恢复。不改变数据库和线上接口。另留意压缩的传入历史和重新加载的原件是否可以从同一读取产生，单独实证后处理。
- 回验。第 23 轮 44f98c4e0 已推送。乙项目新开端口或复用甲端口的快照、持久流、实时流及提交均得到甲编号对应的 NotFoundError。另测先在甲创建迭代器再从乙启动也得到该错误。回到甲后只登记 1 条本项目 manual_summarize，两条流回放同一控制编号。原跨项目压缩返回 NotFoundError，流式端点只收到甲的两次原始请求。留在甲执行的对照组完成压缩，三个请求均列 owner_rules.md。仅在入口核对项目，已开启的流及在途操作仍沿用原有生命期。
- 压缩恢复、单步、待命、开放消息、尾部恢复五个文件 34 项，项目归属 1 项，端口操作、权限、异步结算、真实事件流、压缩账本和记忆 12 项，共 47 项通过。类型检查通过。并行浏览器和队列改动不纳入本轮。
## 第二十五轮 Recall 与计划：压缩只消费目标会话的持久历史

- 两个同项目真实会话，用甲的已落盘请求、工具、回复和乙持久化的一条 assistant 消息构造混合数组。在隔离项目直接调用 SessionCompaction.process 传入甲编号和源消息，本地流式请求前两次不含乙的唯一标记，第三次压缩收到乙的原文，返回 completed 和 summaryMessageID。未发现正常循环自行拼入其他会话，只在可独立调用的执行入口证实混用。另按生产调用方式保留所有原函数并记录调用栈，普通压缩发起 3 次 MessageStore.stream 和 3 次 projectLatchedReceipts，来自循环准备、内部重新读取和 SessionMemory.read。
- 全仓检索 SessionCompaction.process、filterCompacted、projectLatchedReceipts、SessionMemory.read、CompactionCoverage、CompactionRetainedUsers 和测试，核对 02-data、06-provider、12 月单步压缩、用户顺序与当前控制合同。唯一生产调用先读取和重放，process 再重放，生成保留用户描述和 MEMORY.MD 又分别重读。跨步新增内容、重试和检查点完成时可能观察不同集合。Session.messages 已按会话返回原始时序和一次微压缩回执，覆盖检查不把 contextPruning 计入原始内容。filterCompacted 消费逆序、生成交接顺序，原始时序仍用于保留用户输入。脚本和各提供方不直接调压缩，普通、任务、工作、子会话和 Mission 共用控制入口，自动、手动、预测、溢出、并发重放、待命、重启都要按所属会话取证。
- 删除调用方传入的 messages，预先验证项目再读取目标会话一次。同一批原始消息生成历史投影、用户保留和记忆，独立读取记忆仍流式查找到首个有效检查点。保留父消息、内容覆盖、控制释放、检查点提交、后到消息与尾部的校验。没有持久化结构变化。复核顺序、外部输入、旧检查点、真实请求、历史读取次数及模型恢复。一次遍历不等于跨分页长事务，仍以现有提交检查为准。
- 复审发现同一来源的检查点选择在 runtime/turn-budget、SessionCompaction.process 和 repeatedCompactionInput 中分别实现。后者先建全量用户映射，再扁平化所有摘要再按唯一父编号过滤，最后从存在的摘要下标切片又判断头为空。已核对调用方先校验 parent 为当前投影中的用户消息，按下一用户边界截取，故可保留原两个查询范围，复用 completedCompactionForSource 判断，直接按摘要对象位置切片。全仓核对主循环、预算、恢复、TestHooks 及 chronology 测试。初次并行回归四项测试超过运行器默认 5 秒，连带出现清算错误；按原入口单独重跑并检查实际事件。
- 复查跨行调用还找到 compaction-stress 与 compaction-policy-case 使用旧 messages 和当前 process 已不接收的 prepareProviderTool 第二参数。均属压力或策略验收脚本，非运行时主循环。同步删除多余参数，以本机可控的流式策略用例走真实 CompactionPolicyCase；真实外部提供方压力脚本需要单独授权，未调用外部服务。
- 策略回归额外暴露 4 项旧预期与 ContextBudget.capacity 输出不一致。已核对配置、compaction-window 和 0abbe9bba 后的 wave3 合同，显式设置 max_context_tokens 时返回 hasExplicitCap=true。本地流式真实输出与配置均证实两条路径都显式限额。三处完整对象断言补全字段，仍逐项检查常规 256000、压力 19000、原始与压缩后的实际上下文，不改预算或恢复策略。
- 完整策略、原生引用与预算组 27 项通过，剩下的两轮中断恢复用例 5054 毫秒被测试运行器在 5 秒截断。第一次运行耗时 4981 毫秒已到边界。核对同文件单轮 60 秒、三轮 90 秒和五轮 180 秒，仅两轮未声明运行器预算。统一用相邻单轮的 60 秒上限覆盖启动、落盘、重开、两轮真实传输和清理，保持产品等待、操作超时、重启、轮次和所有结果断言。其他并行超时用例按原默认值串行回验成功，未调整。
- 第二十五轮回验。第 24 轮 69977c8a8 首次 GitHub 连接中断，重新拉取并复核集合，重试成功。最后一次独立真实流式联合重放，在输入对象附带旧历史和乙的消息，甲的全部三个请求只引用甲的规则，乙独特正文的出现次数依次 0、0、0，正确生成 completed、stop 和摘要编号。按生产位置调用并保留原函数，历史流和微压缩回执处理从各 3 次变为各 1 次。已测公开压缩入口与本地提供方，未将直接构造的错配输入描述为已观测到的线上调度行为。
- 最终压缩完整性、诊断、恢复、开放消息、单步和待命 61 项，同前缀及溢出等 5 项，记忆 12 项，消息顺序 10 项，原生引用、策略和预算 28 项，共 116 项通过。前述并行超时的四项在原默认上限下分别为 1259、4326、4063、2857 毫秒，随后清理通过。单独调整两轮中断策略测试上限后整组通过，保留 1057 条检查。后端类型检查通过，生产代码增加 25 行、删除 58 行，收敛相同来源检查点选择。独立检查点读取仍使用原有逆序流，跨页读取未增加长事务或更改覆盖校验。
## 第二十六轮 Recall 与计划：重复控制请求与重复唤醒

- 继续用户的持续挖掘目标。上轮 883c61090 已核对在上游。真实隔离数据库中用相同用户输入及控制编号并发提交 3 次 SessionCompaction.create，结算失败后按同一编号重试。只有 1 行请求，返回的结果是 failed，session_event 却为 created、created、created、failed、created。控制监听器及事件监听器分别收到 4 次和 5 次通知。再以同一编号提交 consumed，返回 failed 却在日志追加 consumed，形成互相矛盾的终态。
- 已读 02-data、03-control、step13 事件唤醒、压缩恢复记录及相关测试，全仓检索 SessionControl、SessionControlRecordTable、SessionControlEventTable、SessionEventLog、SessionWakeHub、SessionCompaction、控制租约及唤醒来源。写者用 immediateTransaction 固定跨进程赢家，但冲突忽略后仍按传入状态追加日志和通知，创建还能为已有 pending 请求写入跳过 consume / fail 的终态。正常创建或结算本已在同一事务中发布会话事件，两个订阅控制通知的生产入口（等候其他进程的所有者、待机等待输入）同时订阅会话日志，未区分控制通知来源。事件按原始 seq 决定检查点和控制因果，已存旧日志保持不可变。
- 横向检查普通会话、Task、Mission 验收的确定性编号与独立失败重试、手动和自动压缩、消息捆绑的已消费唤醒（调度、恢复、收件箱）、共享租约成功和失败、退出后重放、串并行和项目隔离。仅新插入的请求记录其实际动作。重复时比对不可变请求和明确要求的终态及错误，同义请求返回真实当前状态，冲突报已有身份错误。仅 consume / fail 能结算已存在的 pending。删除冗余控制监听表与订阅源，统一依赖事务提交后的会话日志通知，保留跨进程数据库通知、租约释放、等待期限和终态判断。无持久化格式、迁移、外部接口、界面或发布变更。验证控制事件次序、重试、冲突、隔离、待机唤醒及恢复。另测 500 条已消费控制及 1 个待办，pending 和 list 各构造 502 次查询，下一轮处理读取成本。
- 任务根回归直接关联本轮唤醒。首跑控制、预测和外部租约用例受 5 秒运行器限制。单独给予 45 秒重跑后，手动、外部租约、提供方溢出和不完整答复正常，五个用量和预测场景均完成主请求但得到 compactions=0。核对 compaction-task-runtime、agent-loop、context-budget、wave3 与 0abbe9bba。旧场景按 256000 预算准备 240007 用量和长正文，模型声明 1000000、输出 16000，不指定上限时可用 984000，默认 90% 阈值为 885600。仅为需要压缩压力的场景显式设置 256000，阈值 230400，同时给多次真实模型请求和任务清算独立测试预算，不改变实际运行参数。检查提供方请求识别、控制回执和 Task 消息身份，不依据计数单独判断。
- 第 26 轮回验。隔离重放只记录 created、failed 及两次事件通知，重试得到既有失败回执，冲突的 consumed 或不同错误返回原有身份冲突。独立写进程 35328 和 20836 返回同一控制编号，结算后 35492 重开读取同一 result_summary_message_id，事件序号 2 和 3 分别为创建及消费。该重开测试验证的是回执绑定字段。独立后端双进程另验证真实摘要、无可压缩材料、同一终态失败。仍保留原来的租约释放和数据库跨进程通知。
- 事件、待机、重试与验收 38 项，所有者及公共重放 6 项，独立进程 3 项，实际 Task 入站 9 项，公共摘要和恢复 3 项，去重 59 项通过。包括同一次待机的多路控制、失败、已消费和租约释放，显式预算下真实提供方请求与任务根消息、工具标识一致。类型、文档与架构索引通过。已交付的历史会话日志保持原样。
## 第二十七轮 Recall 与计划：控制记录按需读取

- 隔离项目中创建一个待处理手动压缩并陆续写入 100、500 条已消费的 wake_reason，各轮包裹真实数据库 select 方法计数并保留实际调用。pending 返回 1 条，请求查询从 2 增至 102、502 次，末次 72 毫秒。list 全部 501 条也构造 502 次查询，约 60 毫秒。主循环每步和待机检查均走 pending。旧实现先载全部事件历史再逐请求查事件，最后才滤掉终态。get 单项先读请求再读事件，结算另按空载荷或失败分两次判断终态。
- 已核对 02-data、session.sql、storage/ddl、control-state-redundancy-check、control-lease、会话历史决策、控制恢复和待命测试，全仓查 SessionControl 全部调用、记录及事件表、terminalExists、SessionLoop、Mission 验收和消息控制捆绑。普通、Task、Mission 共用投影。列表需保留 amended 对载荷的替换、failed 的合并与 consumed 的时间，不能按“有事件”推断已结束。既有唯一终态索引以 consumed、failed 种类判断。隔离库试查询计划命中 session_control_session_idx、session_control_event_terminal_idx、session_control_event_control_idx。
- 计划单个带连接的语句按请求及回执各自创建时间与编号排序，统一从事件生成记录。待办在数据库过滤明确终态，单项和全量共用投影，结算在原写事务中复用同一状态判定。避免逐项读取、分块大参数或派生状态，创建和重放仍验证初始身份。覆盖 500 条以上、跨项目、并行进程、重启、终态赢家、同毫秒顺序和补充载荷。不碰表、历史数据、租约或工具权限，保留现有提交及事件语义。
- 第 26 轮 d2e473cba 已推送。第 27 轮用实际 SQLite prepare 调用计数（包含子查询的完整语句），0、100、500 条结算历史时 pending 各 1 次，末次返回 1 个待办耗时 1.235 毫秒，list 1 次返回 501 条耗时 6.200 毫秒。小库实测不设时间门槛。两个独立项目并行各写 515 条，分别读回自身 515 条、各自的成功编号与错误和顺序 0、3 的两项待办。36692 和 34336 并发创建同号控制，36536 重开读取原消费编号，事件只包含创建与消费。
- 事件与投影、同毫秒补充、待机、压缩恢复、Mission 验收 39 项，跨进程摘要 3 项，真实任务根压缩 9 项，共 51 项通过。双项目尾部用例并行检查中 5109 毫秒超过默认 5 秒，原预算串行重跑 2730 毫秒。类型、控制状态冗余检查（57 表）、文档、架构索引通过。生产减少 24 行。下一轮沿事件读取核对，503 条历史只要求 1 条时两种端口仍各取出 503 条，读完第 6 条发出 abort 后下次 next 仍交付第 7 条。

## 第二十八轮 Recall 与计划：事件回放的上限与取消

- 隔离真实会话在一个事务中追加 503 条工具事件。HarnessPort.events 和 stream 在 maxEvents=1 时各载入 503 条，afterSeq=5 时先返回 6，取消后下一次仍返回 7。给 0 时持久流交付 503 条。实时流等待消费者继续期间取消，事件订阅仍在，显式 return 才释放。用真实 SessionEventLog.list / subscribeWake 记录返回行数及订阅生命期，不替换业务返回值。
- 全仓核对 HarnessEventStreamSource、HarnessLiveEventSource、createHarnessEventStream、createHarnessLiveEventStream、SessionEventLog.list、SessionHarnessDriver、Plugin、命令行、服务端流式路由、调用测试、02-data、03-control 和 12 月 Harness 协议与实时流记录。两个生成器各维护完整数组、通知、计数、空闲结尾补读。旧实现先全量投影、生成整批时就增加计数，交付期间不复核取消。命令行经端口，服务流路由自己检查信号但已发生加载，插件直接使用端口。普通、Task、Mission、子代理共用同一序号和提交后唤醒源，重启按 afterSeq、同进程按事件和状态、其他进程按数据库版本唤醒。未启动的迭代器仍在开始消费时核对项目。无调度写入、数据库结构、传输协议形状或界面变更。
- 统一跟随、过滤、交付计数、空闲后末次补读和取消清理。存储层以现有序号限定每轮回放范围，分页并把剩余额度传到查询，保持非跟随只读初始范围，避免长会话一次投影全部。先注册实时监听再补历史，按到达顺序交付，持久流默认不跟随、实时流默认跟随。每次恢复迭代先检查取消，暂停时取消也立即释放订阅。显式 maxEvents 为 0 返回空流，负值或非整数明确报错，省略才不限总数。测试有限额、多页、筛选、并发追加、取消、游标恢复、两项目隔离、空闲结束、跨进程与真实流式路由。确认临时快照只在读时使用，保持历史表唯一事实来源。
- 第 27 轮 e3b763868 已推送。第 28 轮合并两套迭代逻辑，生产代码净减 117 行。503 条真实记录下两端口限 1 均查询并交付 1 条，未指定上限时单次至多 128 条。读完序号 6 取消立即完成，暂停时取消同步释放订阅。有限额的 0、负数与小数、521 条中筛选、页间追加、实时取消和空闲退出已写入聚焦测试。数据架构同步记录游标和总数契约。
- 进程 27400 追加 291 条，36468 的两个跟随端口都被唤醒并顺序交付 1 至 129，23528 重开交付 130 至 291 共 162 条。两个项目同时回放 311 与 312 条，分页中途各写 17 条，恢复精确返回各自的 17 条，末尾为 328 与 329。事件、项目归属、控制、待机、真实回环流式工具调用与服务端事件路由共 7 个文件 14 项通过，类型、文档 369 项、架构索引 20 篇通过。仅使用隔离数据库、进程和本地流式服务，无外部模型或发布。

## 第二十九轮 Recall 与计划：非法回放游标和缺值选项

- 第 28 轮回归后继续核对事件恢复。隔离数据库有 5 条提交，两个端口在 afterSeq=-5 时分别重放 1 至 5，2.1 时重放 3 至 5，NaN、Infinity 和超出安全整数时输出空流。使用真实命令入口 src/index.ts 在独立项目目录读同一数据库，--after-seq 3 --max-events 1 返回 4，--after-seq -5 返回全部，--after-seq foo 退出 0 且空流，--max-events 缺值退出 0 且返回全部。参数解析器对未赋值的选项给默认值或 undefined，对显式空串转成 0。恢复错误因而会伪装成从头重放、无限制读取或已经读完。
- 全仓检索 afterSeq、--after-seq、--max-events、HarnessEventStreamOptions、createHarnessEventStream、SessionEventsCommand、session.harnessStream 与对应测试，阅读命令行、服务路由、生成的接口定义、02-data 和 12 月协议记录。服务已有整数区间 0 至 9007199254740991。插件和命令行通过同一会话端口，原 Math.max 只能截掉负数。普通、Task、Mission 与子会话跟随、回放、重启恢复均使用该端口，独立的原生控制与子代理进度订阅完全使用内部已提交序号，既有项目和会话归属校验仍在读前执行。无写入、表结构、调度、重试、权限、界面或网络接口形状调整。
- 计划由协议统一校验起点和上限，省略使用默认，显式无效值在开始迭代时投递带字段的 RangeError。命令行保留原始参数到数值转换环节，缺值、空白与重复参数明确报错。保持零、合法边界、大于已有末尾的未来游标、过滤与限额语义。用两个端口、真实命令行、流式路由、项目隔离和跨进程恢复验证。
- 首次命令行复验修正了退出码，但实际标准错误先报告意外失败并指向空日志路径。全仓核对 FormatError、index、overlay-server、run、Log.init / file、yargs 18.1.0 的参数转换与错误定义。解析器在日志初始化前同步将转换错误包装成 YError，固定名称有定义，包未公开该类。共用的终端错误格式化按该错误类型展示参数诊断，避免依赖错误文案或推断日志文件。字段用用户实际传入的选项名。第一次测试将同步抛错当作异步拒绝，改为直接核验解析后交给格式化器的诊断。
- 直接访问实际会话服务流式路由，afterSeq 省略返回 1 至 5，3 返回 4 和 5，负值、小数、非数字、重复和越界返回 400，但显式空字符串经 z.coerce.number() 转为 0 也返回全部。已查服务验证器与公开协议生成器，使用真实 Hono 生成对比，预处理非空文本再校验整数与原有 schema 生成同一 0 至 9007199254740991 范围。将命令行和路由的文本转换共用一处，和端口共用数值范围，维持已有传输结构与 400 错误响应。追加路由正向错误契约和实际 Server.openapi() 检查。
- 并行回归暴露两处待机验收偏差。第一项以写库之前的时钟当作提交后唤醒起点，耗时 184 毫秒超过 80。第二项用不跟随的 events 测 stopWhenIdle，包含建项目和模型回合超过 5 秒。按原预算单独重跑两项分别 1579 与 3022 毫秒通过。横查 SessionLoop.waitForUserMessage、waitForPeerPromptOwner、SessionWakeHub、事件事务、消息提交、SessionInbox、会话轮次和待机测试及 Step 13 记录。普通、任务、任务组与子会话的提交后通知共用唤醒源，跨进程另有数据库通知。无证据指向新的调度或持久化失败。四轮真实观察都先发布、再唤醒、最后进入下个事件循环，唤醒时已可读本次提交，跟随至空闲分别读到 2、4、6、8。首次写入至发布 54.214 毫秒，发布至唤醒 21.965 毫秒。计划把混合耗时断言改为检查真实通知与唤醒顺序和当时读到的确切提交，空闲测试显式跟随并核对整个序号范围。保留测试运行器的挂起保护，不改待机生产路径。其他配置诊断中一个请求在 5 秒被测试框架中断并与其后清理交叠，独立重跑核对。
- 第 28 轮 320677cac 已推送。第 29 轮实际命令入口九组验收，省略参数返回 1 至 5，限额为零返回空流，游标 3 限 1 返回 4，实时游标 2 限 1 返回 3，五组非法选项退出 1 且标准错误直接指明选项。服务流路由省略与游标 3 分别返回 1 至 5 与 4 至 5，非法七组均返回 400。Server.openapi() 的参数与已提交定义一致，运行生成器添加示例并序列化后，整条路由和事件定义均与 packages/sdk/openapi.json 相同。插件端口对两参数的负值、小数、非数字、无穷和非安全整数投递字段错误。跨进程写至 296，跟随从 5 起连续返回 6 至 134，另进程从 129 重读 130 至 296。
- 事件、待机、流式回合、项目归属、服务路由 15 项和配置诊断 24 项串行通过（本次运行使用 30 秒超时，未更改仓库默认超时）。再次以原预算重跑两项待机和 24 项配置诊断均通过。类型、文档、架构索引、路由清单通过。保留并行任务在同一个测试文件内的文件写入用例差异。

## 第三十轮 Recall 与计划：压缩点与回放历史的原子读取

- 上轮 602377f86 已推送。继续用户要求的根因挖掘、轻量化与实际验收。全仓核对 listAfterLatestKind、SessionEventLog.list、Database.use、SessionEventTable、持久事件写入、项目记忆、技能基线、系统前缀、微压缩、控制复用、压缩完成与清理、02-data、Step 13、第 12 和 14 轮、同前缀压缩方案及测试。未委托。其他任务正在修改 loop、历史微压缩和工具清单，本轮不接管其差异。
- 两个独立进程使用同一份隔离 SQLite。18832 在会话写入历史 1、压缩点 2、旧基线 3，在第一条实际读取语句执行后由 31176 在一个事务提交压缩点 4 和新基线 5。真实读数为 [3,5]，随后重读为 [5]。用连接 prepare 统计和安排写入时机，不替换查询结果。两个有效快照分别只能是 [3] 和 [5]。Database.use 在已有事务内复用连接，普通读取没有事务快照，两次查询窗口会混入不同轮次。历史方案的索引和过滤下推仍跨两个语句。冷启动前缀、技能、记忆和历史微压缩共用该路径。Task、Mission、Session 和子会话共用压缩完成写入和恢复入口，提交后同进程清理前缀，其他进程仍可并发读取。终态、重试和重启都应按所属会话已提交的最新压缩点确定范围，控制按特定标记比较和端口分页另有自己的读取规则。
- 计划用同一条查询的标量子查询取得该会话最近压缩序号，没有压缩点时使用已定义的起始序号 0。保留两个明确的读取契约，共用种类、排序、映射和限额实现。技能读取去掉多余存在性检查和二次压缩点搜索，按现有 ecd007b2c 起持久化的 agent:toolID 筛选，仍校验载荷。事件外键与整会话级联删除保证不存在的会话读不到基线。不变更存储、迁移、配置、外部接口、模型调用和调度。验证交错写入、执行计划、检查点前后、种类、引用、限额、同毫秒、重启、两个项目、真实压缩与记忆。单条查询解决读取内的混合视图，另查进程内缓存跨提交时的正确性。
- 复验进程 36376 读取时 31108 提交新压缩点和基线，同一交错时机仅返回 [3]，随后 [5]，查询次数 2 降至 1，执行计划内层覆盖索引与外层范围查询均命中 session_event_kind_idx。首个诊断脚本额外准备的执行计划语句未释放，关闭时出现 SQLITE_LOCKED，改用 finally 结束诊断语句后完整重跑退出 0。双项目并发各 519 条，首个有效序号分别为 253、254，精确恢复 267、266 条与各自的技能基线。检查 4 个文件 13 项及项目记忆、进程重开、真实压缩 3 个文件 30 项通过，生产净减 39 行。
- 文档 369 项与架构索引 20 篇通过。共享工作区首次类型检查出现并行分支修改导致的 purpose 联合类型不一致与 task-api 中 sessionNotDeletedSql 未导入。以 602377f86 的 git archive 和本轮两份生产文件在隔离临时目录执行同一 typecheck 通过。继续通过正常推送钩子检查共享工作区，不改写并行任务。复查实际前缀读写时发现同一会话另一进程提交后本地仍读旧前缀，下一轮追查。
## 第三十一轮 Recall 与计划：主请求前缀的唯一来源

- 第 30 轮提交 33741c738，首次推送共享检查因并行的 task-api 缺少 sessionNotDeletedSql 导入停止，继续按原钩子复验。按持续目标审计同前缀压缩。已全仓查找 recordActivePrefix、activePrefix、ACTIVE_PREFIX_CONTROL_KIND、LLM.prepare / stream、SystemPrompt.clearSession、SessionCompaction.process、sessionActivePrefixState、SessionEventLog、入口与测试，已读 06-provider、02-data、第 2、14 轮、压缩连续性方案和本地模型库 prepareTools。并行修改的会话分支、工具、微压缩、导入导出不纳入本轮。
- 隔离进程 30036 写 A，34736 读 A 并写 B。30036 仍返回 A，再次执行 A 被错误去重，清理内存后返回 B。事务内记录临时前缀并回滚，内存返回临时值，重开却是 B。另一组 28300、25496 直接写 A 而未预热，日志为 [A,A,B]。旧缓存先于提交更新，局部清理仅覆盖当前进程，且依据缓存去重。冷读遍历窗口内所有控制事件，热读完全绕过数据库。旧测试用不存在的会话验证 256 条内存淘汰顺序，依赖吞掉写入错误。错误会影响重开、进程接管、重试、压缩模型与原主模型相同的系统段和工具表选择。标题、记忆和压缩等辅助请求不参与主前缀写入，任务、任务组、子会话与普通会话共用同一主模型步和会话级序号。
- 删除前缀缓存、淘汰、独立恢复与吞错路径。沿用已有的持久载荷、工具顺序和显式布尔 strict 语义。按最新压缩点及控制种类逆序限一，读写使用同一条投影。写入在已有即时事务中比较当前持久化前缀再追加，避免并发重复与回滚泄漏，保留未开始和辅助请求行为。生产调用验证实际持久会话，使用真实会话替换仅模拟缓存的测试。验证同值重入、跨进程并发首写和交错写、回滚、同值跨检查点重新发布、重启、工具和模型实际请求、项目隔离、摘要和事件唤醒。无新增存储、迁移、外部协议、配置或界面操作。技能基线进程内缓存另查。
- 修复后进程 18932 先写 A，27196 直接写 A 仍为一条，再写 B 后原进程读回 B，重新写 A、重开、回滚、重开都得到已提交的 A，日志为 [A,B,A]。25904、22940 并发各写四次同一前缀均读到序号 1，35720 写压缩点与相同前缀，19944 再开，最终只有快照 1、压缩点 2 和快照 3。并行两个项目各使用 50 个带独立工具结构的定义和 123 条其他控制事件，十次相同请求各耗时 14 毫秒，均保持序号 124。修改读回对象后再读仍为原文，布尔 strict 两种值、顺序、各自模型和系统段均正确。
- 事件、真实前缀与技能、辅助请求隔离、工具调用与遥测 17 项，工具参数、原生回放、超时取消 4 项，真实本地流式压缩 8 项，共 29 项通过。文档 370 项与架构索引 20 篇通过。用当前提交归档只应用本轮生产差异，隔离类型检查通过。保留并行的分支缓存亲和、导入导出与其他变更。实际调用数据来自隔离数据库及回环模型服务。
## 第三十二轮 Recall 与计划：技能基线跟随回复一起提交

- 第 31 轮提交 654927527，工作区推送检查仍受并行会话分支改动影响，保留该任务全部文件差异。已读 06-provider 的稳定系统段与可见增量、02-data、12 月上下文、技能连续性、第 14 轮和预测压缩记录。全仓核对 SystemPrompt.skills / sessionSkills、deferPersistBaseline、commitBaseline、newlyMounted、baselineNames、saveSkillSurfaceBaseline、loadSkillSurfaceBaseline、diffSkillCatalog、SessionLoop 的预算预检/提交、Session.beginAssistantReplyWithCommit、upsertMessageRow、控制事件和实际调用测试。没有委托。
- 真实会话重复提交同一个已准备目录生成两个 alpha，另写压缩点后热读仍为 alpha，清理内存重开为 beta。事务提交 beta 后回滚，热读为 beta，重开为 gamma。两个候选 gamma、delta 分别准备再依次提交，同一窗口写入两份，热读 delta，重开 gamma。缓存与即时提交分支绕过事件的唯一性，正式执行又先接受回复再独立提交技能，进程中断会留下已接受输入与缺失基线。仅生产调用是 SessionLoop 延迟写入，直接写分支、newlyMounted、未用的角色入参与 256 条伪会话淘汰仅有测试依赖。正式目录变更使用已有的可见目录和 diffSkillCatalog 计算添加、撤下和更新。
- 删除独立内存目录与立即保存分支，统一由解析完成的技能面生成一个规范有序目录，供首轮系统段和持久基线同时使用。准备只读取，接受回复时与助手消息、输入消费、项目记忆同一事务写入。相同候选重试幂等，若两个准备并发且基线不同，后写的陈旧输入要以明确错误退出并回滚该次接受，避免向模型交付与已保存前缀不一致的主请求。保留旧数据中的名称和结构化条目，继续按会话、角色、技能工具和压缩点隔离。Task、Mission、一般与子会话使用共同入口，预测压缩、取消与失败不提前落盘。核对实际接受、重试、回滚、冷开、双进程、不同会话、空表、同名描述更新、压缩后刷新与可见目录。其余运行时分片在接受之前写入的原有逻辑另查。本轮没有界面、配置、数据格式、外部服务协议或持久表结构改变。
- 修复后重复提交 alpha 只产生一条。进程 21392 与 27116 各准备并写入，进程 32440 读到 alpha，25480 写压缩点与 beta，32440 与 31760 都恢复 beta，最终 [alpha,checkpoint,beta]。两个项目同时各接受普通与任务组技能，项目一普通基线 first，项目二为空，实时目录均变更为 third，任务组基线分别为 mission0、mission1。通过真正的 Session.beginAssistantReplyWithCommit 注入提交中断，用户待处理数仍为 1，随后冲突也为 1，重新准备并接受后变为 0，回复与原输入编号绑定。强化回归覆盖同一条事务提交、失败及重试。
- 首轮技能、前缀和事件 14 项，运行时上下文、输入不可变、队列与真实压缩 44 项，强化接受测试后重跑前 14 项通过。隔离类型、文档 370 项、架构索引 20 篇通过。命令行测试输出一个本地模型适配器选项的弃用警告。生产写入和测试都没有使用外部凭据。仅暂存 loop 中技能相关变更，其他同文件更改保留给并行任务。
## 第三十三轮 Recall 与计划：持续目标归属与会话存活检查

- 第 32 轮提交 5e1d05169。共享检查再次指出并行任务删除分支的 sessionNotDeletedSql 依赖缺失。核对同一模块对会话可用性的既有检查时，发现任务停止通知、持续目标归属和侧聊列表都在读取会话后再逐个查其删除事件。全仓检索 sessionNotDeletedSql、Session.deletedInTransaction、resolveGoalOwner、goalOwnerForAgent、goalOwnerBoundary、create/update/requestGoalContinuation、listSideChats、取消结算与协议通知；已读 continuous-goal、02-data、03-control、Session 保留查询、Task 与 Mission 终态、调度消息端点、存量恢复、跨项目与停止测试。未委托。
- 在一个真实项目写入 25 条独立侧聊，列表共 27 次查询，Chat、Mission 的工具归属分别 7、6 次。边界查询接受错误的项目。用真实会话 A 的目标编号和 B 的会话标识创建时，目标归属是 A，返回会话却是 B。创建与更新丢弃事务内 resolveGoalOwner 返回值，后续预算、范围、重放和标题使用传入值。续轮只核对目标与版本，未核对当前归属和传入快照。真实线上是否发生过该组合未知。任务代理通过编排器子会话映射到任务根，继续保留该约束。普通通知仍由协议核对任务、项目与 Mission 身份。任务停止与正常完成消息的既有区别、Mission 删除期间的抑制、已删除所有者历史恢复与计费范围不变。
- 计划把会话存活条件下推到同一条查询，统一代理与请求的目标投影。目标创建、更新和自动续轮在写事务中解析并使用当前项目和会话绑定，拒绝错误绑定，所有者归档、关闭、停止与幂等请求沿用既有错误和事件契约。侧聊保留独立项目范围与时间排序。任务停止时用同一存活条件取代存在性与删除状态两次读取，只修改该分支和必要导入，不提交并行的分支删除规则。测试正确归属、冲突、版本与重试，真实停止与通知、进程重开、双项目隔离、侧聊查询次数及既有服务接口。无协议结构、数据库、配置及界面改动。
- 原有目标创建可把 A 的目标和 B 的会话同时返回，现以同样的持久化输入返回 ContinuousGoalError / owner_unavailable。重复请求、错误项目、错误续轮会话及目标、陈旧目录回正、暂停与重放均有正向契约。路由直接提交身份，在写事务内只做一次解析。25 条独立侧聊从 27 次查询变 2 次（含来源会话校验），Chat 的工具归属 7 变 3，Mission 6 变 3，错误项目边界从 2 次变 1 次。任务停止在同一条存活查询中决定是否发通知，专门的已删除回执仍读保留行。
- 第一次共享类型检查提示路由枚举与已解析身份联合类型不匹配，改为身份键或完整绑定的输入类型后原检查通过。目标与接口 26 项，真实停止和侧聊 27 项，独立目标与跨进程恢复 26 项，共 79 项通过。加强幂等重试后又重跑归属和输入前沿 3 项。直接任务停止通知关联真实结算事件，两项目并行停止与冷启动恢复通过。流式进程退出后原输入恢复，交付一次回复，轮数为 1。类型、路由、文档和架构索引通过。并行分支任务已补齐存活查询的导入，当前任务中通知也需要同一导入，只提交这一个共用导入及自己的通知查询，保留对方删除分支修改。复审 06-provider 中第 31、32 轮前缀与基线说明，需同步修正其中旧的内存清理描述。
## 第三十四轮 Recall 与计划：回复接受和输入上下文原子提交

- 上轮 33741c738 至 8abb45c6c 均已推送，隔离源码快照在单独构建 Windows 原生进程监管器后 20 项回归通过。本轮继续用户要求的持续问题挖掘与轻量化。复读总 Recall、第 32 轮、06-provider、02-data、12 月上下文真实性、预测压缩和当前任务分支记录。全仓核查 SessionLoop、AgentLoop、SessionProcessor、beginAssistantReplyWithCommit、beginAssistantReply、upsertMessageRow、appendRuntimeContextPart、writePartInTransaction、buildContextPart、任务根不可变约束、消息与分片发布、项目记忆与技能基线写入、日历投影及调用测试。未委托。保留并行会话分支在 session/index.ts 的改动。未使用用户凭据、外部模型或图形界面。
- 隔离库建立前一日的待处理用户消息，进入真实 SessionLoop.loop，以临时 SQLite 触发器在写 assistant_turn 时中断。实际错误为 cut assistant admission。中断后用户输入仍待处理、会话日志只有 user_input、流式服务收到 0 个请求，但日历分片已落库且总线已发布。构建和写入分别产生 prt_g0VdlkaAt00Bnb3MVZYd 与 prt_g0VdlkaBJ00QIF46kWns。移除触发器后重试会沿用前次孤立分片。旧代码在接受前按分片独立启动事务、再次分配标识和手动发布，随后才写回复、消费输入并保存基线。前轮仅将技能基线并入事务，未覆盖分片。
- 普通、Task、Mission、子会话执行共用 beforeTurn 与 ensureTurnAdmitted。已被接受的历史、任务根因果输入和已打开的助手受既有不可变约束。用户新建时的日历和中插输入、工具完成时的上下文已有各自的事务，保持原路径。手动摘要、任务等待、Mission 关闭和检查器的无附加分片接受路径继续可用。预测压缩、预检错误、启动前取消、最终请求延后与恢复分别核查，后续若发现接受以后未发送的上下文问题另立轮次。并发写入仍由即时事务串行校验，分片须归属回复会话和末条已接受用户消息。
- 计划一次构造实际可见的上下文分片，预算投影与提交共享其身份。复用 Session.writePartInTransaction 的内容校验、历史同步和提交后发布，在同一事务中先写输入分片再插入助手消息，最后消费待处理输入并提交技能、记忆和唤醒状态。删除独立追加入口及重复查询和重复发布逻辑，改写仅覆盖旧入口的测试。验证临时故障、事务回滚、重试、跨进程和跨项目、归属错误、不可变历史、日历、技能和记忆的持久事实与实际流式请求。无数据库格式、外部协议、配置、版本或界面变更。
- 用实际 Session.beginAssistantReplyWithCommit 复审新接口，给生成的日历分片手动指定同一用户消息已存正文的分片编号。原文 Preserve the original prompt 被更新为 current date。通用 updatePartRow 对流式文本允许原位修改，以前独立追加入口自行生成新编号而未暴露该输入。已全仓核对 writePartInTransaction、TransactionPartWriteOptions、工具回执、标题与任务根调用。给写入器增加显式只新增语义，依据同一事务内已有的分片和工具编号查询拒绝冲突。仅在写入待接受上下文时选择此语义，旧的流式更新与工具完成正常运行。验证编号冲突、错误父消息、多个分片和跨进程恢复。
- 扩大到普通聊天代理的最终请求预算测试时，3 项报 nextPendingRuntimeParts 未定义。旧的回合内目录计算还依赖预览前的临时描述数组；此前日历真实测试的 coding 路径未触及该分支。回合内目录直接读取已经装入预览分片的 turnMessages，统一使用 latestVisibleSkillCatalogFromMessages，不保留额外判断。全仓再次核对预览临时数组引用，重跑预算与队列套件。
- 更正临时数组后剩一处旧测试把单步回答时的工具表断言为空。实际请求保留 22 个可调用定义。查阅 AgentLoop.executeStep、最终请求准备、运行循环与两组同前缀测试、旧决策 b93ba4030 和上轮前缀实现，当前契约保留请求工具定义并用 tool_choice=none 约束最后一步。以实际回环请求的工具声明、选择方式、流式回答和持久化活动前缀核对替换过期断言，不重新清空工具表。
- 验证后故障进程 28832 只留下待处理原文与 user_input，重新打开同库的 36988 首次成功发出一条流式请求，预览、入库和发布的日历编号均为 prt_g0Vdlm7Dy00SkU3JuAlN。改用已存正文编号会收到 HostProcessingFaultError，原文完整。两个项目同时提交日历、技能和记忆均按预览编号读回，归属错误时仍待处理，成功后完成消费。5 文件 29 项输入、记忆与预算测试，3 文件 34 项队列、轮次与等待测试，2 文件 33 项压缩与运行完整性测试通过，共 96 项。后端类型、文档和架构索引通过。修正旧变量前启动的自有隔离测试进程 36972 超时后停止，自动审批策略拒绝清理其仓库外临时目录，保留该目录。未操作用户进程。

## 第三十五轮 Recall 与计划：按真实可见的上下文和消息顺序恢复

- 延续总 Recall。第 34 轮已提交 516150b47。首次推送时工作区并行开发中的 background-wakeup.ts 和 bash.ts 类型检查失败，保持原样并在下一次推送前重新检查。已读 06-provider、02-data、12 月 13 日上下文真实性和可预测性、14 日轻量化设计。检索全部 runtime_context、runtime_context_updates、skills_delta、formatSkillsDeltaText、announcedSkillNamesFromMessages、normalizeToolResult、SessionRuntimeContext 调用及当前测试。核查 MessageStore、Tool 请求与结算、重试、权限继续、用户持久化、压缩边界和 fork、前缀顺序、任务、任务组与子会话共用的 SessionLoop 和 SessionProcessor。未委托。
- 隔离库把带日历键和技能扩展键的普通用户正文 Original text only 写在会话次日。读取仅一个用户正文，目录却为 not-actually-delivered。正常工具返回 actual third tool body 经过 normalizeToolResult、真实写库和消息读取后也冒充该目录。在另一条消息写入顺序为 prt_z_old、prt_a_new 的 11 月 12 日和 13 日两个日历。MessageStore 返回 12、13，日历读取器返回 12。再用 prt_x1、prt_x2 的两个已完成工具，同样返回 12。实际显示按请求的创建时间和标识排序，日历读取却按文本标识或确定性派生的结算标识排序，遗漏角色、文本来源、类型、工具成功状态。旧的回合准备还额外扫描所有历史相等值，可能错误阻止 A 到 B 再到 A 的更新。
- 统一识别用户消息上的系统上下文文本，原始工具结果归一化时剥离宿主专用的两个键，保留业务字段。工具只有助手已完成结果参与恢复，按最新到最早读取。日历在同一读取事务中以活跃窗口、消息时间与标识、实际分片时间与标识选择有效元数据。过滤后只取小型日历元数据，避免读出大块工具输出。删除多余去重和仅两个测试仍引用的旧增量格式器与技能名并集，不修改历史协议，不改变授权或真实搜索回执。覆盖用户中插、截断和保留的压缩历史、同步日期与目录、真实流式工具、同消息顺序、重启与项目隔离。无界面、配置、表结构、版本或外部请求变更。
- 独立风险待复现。带权限执行结果的结算会用 resultAttemptID 取回原始正文，需验证宿主追加的可见提醒能否随真实请求和历史一起读回。保留权限回执的原始权威，另轮追查存取。
- 复测普通用户消息读到原文和真实系统日历，两次目录读取均为 baseline，工具自有字段为 kept。文本和工具日期均按实际时间线取回 11 月 13 日。持久化上下文、技能动态替换、不可变输入、项目记忆共 14 项和同工具双上下文 1 项通过。后端类型检查当前只报并行会话唤醒文件的 13 个错误。另用真实文件单次读取确认权限回执仍有被遗漏的宿主提醒，下一轮处理。
- 查询计划复审。SQLite 对文本分支优先使用全库 part_type_time_idx，先取每一个 text 再按消息标识过滤所属会话。隔离库 EXPLAIN QUERY PLAN 对比显示，显式从会话消息 CROSS JOIN 到分片，先按 message_session_time_idx 选本会话，再按 part_message_idx 精确取分片。按此顺序限制开销，沿用工具分支原有会话、请求和结果索引，重跑真实路径和文档检查。
- 两项目并行建会话、各自原子接受后读回 calendar0、calendar1，实际计划均从会话索引开始。重跑上述四文件 14 项通过。工具结果归一化、真实写入与重启后权限继续另 3 项通过，本轮合计 18 项不同测试。文档与架构索引通过。

## 第三十六轮 Recall 与计划：权限回执与可见工具提醒

- 延续总 Recall。第 35 轮 b4781f8a3 已提交。再次推送时仍在并行任务的未提交 background-wakeup.ts、code-intel.ts 类型检查失败。已读 02-data、06-provider、12 月权限一次交付和工具未保存结果恢复记录。全仓追溯 resultAttemptID、ToolPartOutcomeTable、tool_part_outcome、completedToolExecutionResult、completedToolOutcomeOutput(s)、assembleToolPart、persistCompletedToolResult、normalizeToolResult、withSystemReminder、attachToolMetadata、resolvePendingSkillCatalogUpdate、处理器两种工具结果入口、批次与单条投影、权限继续、来源证据、分支、导出导入和恢复测试。保留 processor.ts 中并行抢占与重复调用改动。未委托。
- 先由真实授权读文件产生一次回执，给完成请求附加本地日期。处理器接收 466 字符，回执和消息都是 268 字符，元数据记载 calendar，待更新为空，模型输入零提醒。再从同一本地流式服务向真实 SessionLoop 返回 write 工具请求，在首个请求抵达后将隔离库会话起始日调整为前一日，项目内写入 live.txt。直接执行和 ask 一次授权各两次请求，文件都是 live36。前者为行内结果，第二请求有一条日期提醒。后者用事实回执，工具文字只剩 Wrote file successfully.，第二请求无日期提醒。
- 根因是处理器把宿主提示拼到工具正文，权限结果却只允许引用已提交的原始回执。写入层只能保留元数据，原始回执也不能被更改。日期、技能目录和重复操作提示都经过同样的拼接。Task、Mission、普通会话、串并行与子代理共用同一工具结算和历史投影。完成前中断仍按权限结果恢复，完成后的历史、批量读取、投影事件、分支和重启不应重新执行。错误、未完成和自提交工具没有此类成功正文扩展，保留原合同。
- 计划由宿主把确实附加的提示以版本化键写入现有工具可扩展 metadata。普通结果和回执结果各自只保存其原始正文，均从真实内容与提示生成可见输出。原始工具不能伪造保留键。导出保留原始值和已有附加元数据，导入统一投影；分支复制已投影的文字时移除已展开键。适用现有元数据契约，表、列、持久化格式、权限账本、原始产物和传输接口保持原样，历史事件原样读取，不回填不确定的旧提示。验证真实受控流式写入、授权回执、导出导入、重启与分支、重复调用、技能、来源和工具恢复。不触及产品界面、发布或外部服务。
- 复测 ask 场景，下一次流式请求有一条日期提醒，原始回执仍为 Wrote file successfully.。原会话、导出重放和分支各读到相同的 222 字符正文和一条更新。关闭数据库后由两个独立进程 34464 和 29084 同时重开，各读到一条完成记录、一条提示和同一真实回执。首次套件运行恰逢并行任务引用 ephemeralHandlesUpdate 而实现尚未写入，2 项技能测试报错。实现写入后重跑技能与运行上下文 12 项通过。重复执行与遥测 35 项、回执结算与退休、并发恢复、来源、产物、事件导出等 40 项通过，共 87 项不同测试。共享类型检查只报告并行改动的 background-wakeup.ts 与 code-intel.ts，继续验证提交快照与正常推送。已注意并行新增的瞬态句柄上下文使用自己的元数据键，须另行检查其与助手接受边界的集成。

## 第三十七轮 Recall 与计划：接受可见上下文与读取特定快照分离

- 延续总 Recall。第 36 轮 a12b8169a 已提交，重跑重复调用、遥测及技能 39 项全部通过。推送检查仍报并行任务两个文件的类型错误。已复读 06-provider、12 月上下文真实性、并行开发的 wave2 句柄对账方案。全仓核查 beginAssistantReplyWithCommit、inputContext、Message.TextPart、SessionRuntimeContext.readContextPart、SessionPrompt 文件上下文、运行时元数据、全部声明和生产调用、现有接受批次及附件测试。开始时根仓库有独立开发中的 runtime-context.ts 尾部与 loop.ts 改动。只暂存自己的变更，未委托。操作 Git 时固定在根目录，另在 packages/opencorvus 发现无提交的嵌套 .git，创建者未确认，不改动。
- 第 34、35 轮把某一类快照解析成功当作回复能接受任何可见系统上下文的前提。隔离实测用并行任务新建的系统句柄文本写入真实待处理输入，报 Invalid runtime context Part，用户仍 pending=1。并行测试只验证产生和去重，未进入实际接受。已交付的 local_file_context 也采用独立键，当前从用户创建入口入库。真实主体、所属会话与父消息、只新增、非空系统上下文文本及其结构是共用约束。具体元数据的含义由各生产者和读取器负责。
- 计划拆分类型与可见性检查，提交时校验完整文本协议与系统来源，保留已有 runtime_context 键出现时的严格解析。内置日期、记忆和技能只读自己的类型。避免写入层枚举每个新键，也避免重复接受入口。用已有本地文件上下文和无效来源做正向契约验证，再经实际句柄生产者验证。覆盖原子回滚、跨项目、接受后不可变、已接受助手复用、压缩与重启。任务、任务组、子会话与普通会话仍共用同一事务，排队策略、唤醒策略、数据库、界面和传输协议不变。并行任务尚未提交的生产者与它的测试保持原状。
- 第 36 轮提交 a12b8169a 的独立源码快照冷启动原生进程监管器后，运行上下文、技能、不可变输入、记忆与预算 20 项及后端类型检查通过。第 37 轮原始复现现在返回 pending=0 和完整两条文本。再用一条隔离的历史后台进程事实执行两轮真实本地流式请求，运行中的句柄对账生产者首轮插入可见上下文，第二轮沿用同一条，两个请求各含一次提醒，两个输入均已消费。两项目并行接受后各自读回 calendar0、calendar1。接受、运行时上下文、记忆和附件 12 项测试以及文档、架构索引通过。未打包并行任务的句柄生产者和测试。

## 第三十八轮 Recall 与计划：跨时区恢复日历前缀

- 继续用户要求的多轮问题挖掘与减法。上轮完成 516150b47、b4781f8a3、a12b8169a、77718f0be，最新快照独立类型检查通过。根仓库 main 比 origin/main 领先 8 笔，推送时共享工作区仍有其他任务的 background-wakeup.ts 与 code-intel.ts 类型错误。复读总 Recall、02-data、06-provider、12 月 13 日上下文真实性、Wave4 日历、14 日会话分支、早期日历缓存设计。全仓检索 SystemPrompt.calendar、sessionCalendar、sessionCalendarBaseline、sessionCalendarState、formatCalendar、current_time_reminder、latestActiveCalendarInTransaction、SessionEventLog 读写、activePrefix、fork、重放和测试。保留 loop.ts、runtime-context.ts 其他任务改动，未委托。
- 隔离库同一 1797244726038 创建时间，上海、洛杉矶、巴黎三个独立进程重算出的时区均不同，后两个均判断无需更新。进一步使用真实本地流式服务并跨进程连续执行，37928 首次提供上海，35644、38352 重开后系统段变成巴黎，与首次正文比较均不同，三次均无任何日期提醒。根因是日期和时区由当前进程解析，仅时间戳持久化，系统提示和历史缺少更新时的比较值一起漂移。旧内存缓存只有两处测试调用，重启清空，也未进入生产。此前验收只在同一时区修改时间，跨日说明也错误假定变化总是到更晚的日期。
- 计划复用既有 session_control，在准备第一份提示时按会话创建时间生成文本，首次接受时和回复、输入、记忆与技能同事务写入 calendar_baseline。并发同值幂等，冲突回滚。已有记录通过事件引用索引读取，系统与当前可见日历比较共用文本。压缩仅改变活跃更新窗口，分支复制初始基线，导出导入沿用事件。过往无结构化记录的会话在首次新接受时冻结，不能从自由格式系统提示猜测旧时区。删除只供测试使用的日历缓存和包装器。保留环境缓存。改变时区只在隔离测试进程内操作，原测试通过改已发请求的会话时间模拟跨日须换为真实时区变化。
- 普通、Task、Mission、子会话与续轮均经 SessionLoop 组装，用户创建、中插、排队、跨轮等待、工具跨日结算与恢复分别检查。预测压缩、未接受前取消不能生成基线，空历史无回复的会话按首次准备时间所在时区解析创建时间。核对跨进程、同值竞争、冲突回滚、重放、跨项目、压缩及实际流式请求。无新增消息、数据库布局、配置、用户界面或外部凭据变更。
- 修复后独立进程 22536、38700、23724 先后用上海、巴黎、巴黎运行。同一会话三个真实流式请求系统正文逐字相同，提醒计数依次为 0、1、1，数据库仅一条巴黎更新和一份上海基线。两个并行项目各自预备两个不同基线，冲突回滚后仍为一条待处理输入、一条原文，同值重试后待处理数归零且只保留各自的事实。复核测试全仓引用还发现 kv-cache-prefix-architecture 对已删除包装器的调用，改用唯一格式化函数。首次重写跨日用例误删 day1Evening，恢复时间变量后重跑运行上下文、事件、预算等 22 项，真实最终步骤与跨日重开 2 项，分支与环境 2 项通过。文档、索引通过。并行任务修正 background-wakeup.ts 后重新运行后端类型检查通过。

## 第三十九轮 Recall 与计划：待交付消息不能提前消耗当前轮的日期提醒

- 延续总 Recall，第 38 轮 44118a708 已提交。已读 03-control 输入双车道、06-provider、既有队列调度与跨时区记录。全仓查阅 SessionPrompt.prompt、createUserMessage、markPendingDeliveryIfTurnInFlight、SessionInboxAdmission、SessionPromptOwner、partitionPendingDelivery、SessionLoop.beforeStep 和 buildPrompt、SessionProcessor、buildUserMessagePartsInTransaction、pendingCalendarUpdate、latestActiveCalendarInTransaction、Session.beginAssistantReplyWithCommit、任务根因果输入和相关测试。并行任务已暂存 loop 与 runtime-context 的句柄对账部分，保持原样。未委托。
- 先直接持久化另一条 pendingDelivery 消息，再通过两个真实 SessionPrompt.prompt 请求复核。在本地流式服务收到上海首轮请求后将测试进程时区切到巴黎并提交第二条用户消息。第二条实际已排队并包含巴黎日历。首轮真实写入工具经一次授权成功，回执存在。三条请求中的第二条只有前轮正文，日期提醒计数依次为 0、0、1。末次消费后 pending=0。根因是用户写入无条件合成日历，工具结算和请求准备按数据库全部分片读取最新日历，而当前请求在 partitionPendingDelivery 已排除了下一轮输入。只过滤数据库仍可能让下轮出现同一份提醒两次。
- 普通用户、子会话、命令、任务和编排入口共同检查。直接重叠消息会标记 pendingDelivery，SessionInbox 在安全边界才物化已认领消息，Mission 重开和编排器显式 skipPendingDelivery 仍沿用现行已接收路径。已冻结任务根、恢复的旧助手、失败重试、终态等待不改历史，既有分片继续可见。计划仅延后待交付消息的日历合成，保留中插说明。工具和新输入数据库比较只采纳已交付事实，主循环复用实际可见消息与冻结基线。技能与日期共用一处按显示顺序的读取，删除重复查询。验证排队、同一批次、授权工具、跨时区、重启、任务、压缩和项目隔离。无数据库格式、外部协议、界面、调度和发布改动。
- 复测两条重叠的真实直接请求，排队时只存用户正文，三条请求的提醒数依次为 0、1、1。第三条请求包含第二个用户的完整输入，待交付清零，原始写入回执和一条可见提醒共同保留，分支与重放一致。另以 37180 在上海建立第一轮，巴黎时区入队，36768 在洛杉矶重开并完成该消息，36956 再重开。三次系统段相同，后两次都只有一条洛杉矶提醒。上下文与技能、接受 13 项，输入队列、执行轮次和任务等待 34 项，后台唤醒与工具批次等 7 项，共 54 项及文档与架构检查通过。第 34 至 38 轮已由正常推送 6d419ffec..44118a708 在远端确认。

## 第四十轮 Recall 与计划：进展取自实际工具结果

- 延续总 Recall。前轮 2af16384a 已提交。复读首批分页进展、03-control、并行 92fc7eaa1 的重复调用设计与验收。全仓检索 SessionProcessor.TestHooks、RepeatedCallTestHooks、normalizeRepeatComparisonText、resultOutcomeStatusTag、failureComparisonKey、evaluateRepeatedToolCall、wouldSkipOrBreakRepeatCall、comparisonOutput、bindToolRepeatCallPolicy、重复签名与历史、BashTool 前台、持久、伪终端和后台、shellResultOutput、通用读文件与进程进展策略、授权恢复及对应测试。未委托。工作区保留其他任务改动。
- 隔离执行真实判定器。通用工具分别只改变事件时间、11 至 18 毫秒的延迟、十六进制业务编号，命名失败只改变结构化时间字段，四组都在第 4 次警告、第 7 次硬停。绑定真实 BashTool 策略后，同一退出码 1 的诊断只变日志时间和结束耗时，8 次都放行。真实流式服务连续返回 8 次相同 bash 调用，隔离脚本落盘计数 8，9 次请求。持久终端结果实际有标准输出、标准错误两路结构化文字以及退出元数据。现有测试传入 undefined，跳过了工具自己的比较规则，且只在第二个测试钩子里暴露规范化函数，未证明真实命令语义。
- 原因是通用处理器对任意正文、错误数据做全局替换，连有意义的时间、延迟与标识一起吞掉；自带比较策略的命令则走另一条分支。移除通用文本替换与仅供测试的重复导出，保留状态、退出码和完整命名异常数据。仅前台命令已确认失败时由其比较器处理日志记录边界的时间与耗时，成功输出、正文内业务数据、拒绝和退出状态均保留；不修改实际交付文本和失败回执。沿用真实工具绑定和已有签名算法、同批拦截、同一输入等待、重复周期和子会话隔离。验证真实流式命令和普通工具、状态变化与持续停滞。无模型引导、权限、数据库、持久格式、界面和发布改动。
- 初版实测，真实普通终端、持久终端与流式工具均在第 4 至 6 次提醒，第 7 次停止。复查构造 Retry in 1s 至 8s，单独的 in 仍会抹去重试倒计时。另在通用结果同时存在 exit 与 mcp_tool_result.is_error 时，前者优先返回导致后者变化完全丢失。已查 transport-protocol 的 mcpToolResultMetadata、mcp/materialize、输入投影和调用点。收窄耗时到明确的日志计时字段和结束计时尾部，保留无计时标记的数据，组合两项状态并复用现有结构化读取器，复测真正的命令和协议状态变化。
- 扩展到工具协议后 65 项通过，4 项 MCP（Model Context Protocol，模型上下文协议）二进制附件与文本结果投影测试在建立裁剪策略时失败。复查 06-provider、ToolContextPruning、Message.toModelProjection、Session.messages、历史事件读取及全部 MARKER、project、policy 引用，失败用例仍使用已退役的版本 1 和固定标记，64 字符也容纳不了版本 2 的省略说明。其中所谓持久化重放只在内存直接调用 project。计划换用可容纳真实标记的预算和足够长的 Unicode 输入，为历史用例落盘有效的版本 2 控制回执，重开后经真实会话与供应方投影核对省略字符数、错误位和原始结果。保留附件原始字节校验，不更改生产裁剪规则或重新启用自动裁剪。
- 收窄后 Retry in 1s 至 8s、本体毫秒、事件时间、标识、命名错误数据均持续放行，协议错误状态改变后重复序号从 4 回到 2。独立前台和持久命令实测首次三次执行，第 4 至 6 次执行并提醒，第 7 次硬停；再次用本地流式服务验证 7 次请求、6 次命令实际执行、3 份提醒和一次硬停，原始输出仍有每次不同的时间。协议结果、附件、历史裁剪、遥测与重复调用 81 项，绑定真实命令策略的长间隔测试 1 项，共 82 项通过。文档和架构索引通过。两个本地流式测试供应方的命名触发运行库 providerOptions 键名弃用提示，未影响结果。第 39 轮 2af16384a 已确认在上游。

## 第四十一轮 Recall 与计划：历史裁剪回放只查需要的事件

- 延续总 Recall。第 40 轮 ac4080928 已提交。复读 02-data、06-provider、历史减法、上下文真实性和第十二轮数据库读取记录，全仓核对 SessionObservationMicroCompactor、loadLatchedReceiptsFromEvents、projectLatchedReceipts、DEFAULT_POLICY、ToolContextPruning、控制事件引用、历史导入、Session.messages、SessionLoop、分支及测试。未委托。
- 隔离会话在最新检查点两侧各写入一份真实版本 2 裁剪回执，检查点后通过 SystemPrompt.recordActivePrefix 写入 60 份不同的系统前缀。实际查询接口每次返回 61 条事件，仅 1 条需要，5 次共在应用层加载 27,000,550 个无关正文字符。前一轮仅在数据库筛选了最新检查点，又在进程内扫描检查点和控制类型，漏用已经提供的 controlKind 查询能力。普通会话、任务、任务组、子会话都经相同的历史读取与请求装配。控制事件导出、基线复制、时间线和任务生命周期仍需各自原始数据，本轮改动限定只读回放入口。
- 计划在同一条查询中限定当前会话、检查点之后及 observation_micro_compaction。删除无其他调用的预加载参数和二次事件遍历。只在待投影消息含有可处理的工具结果时读取回执，保留原始工具内容与各分片已有回执。默认策略已无生产者，仅四处测试使用，移入共享测试夹具。06-provider 仍称可回放版本 1，与 OCV2 清理记录和 b27d6054d 明确删除的旧契约冲突，按版本 2 现状更新。核验命中行数、重启、分支、跨检查点、模型投影、中文与附件。无格式、运行时策略、配置、权限或产品界面改动。
- 同库同样本复测，读者取回的有效标识仍为 new。5 次实际数据库读取向应用层返回 5 行，先前为 305 行，无关的系统正文字符从 27,000,550 降到 0。小样本墙钟先后为 32 毫秒和 38 毫秒，仅证明减少行数和应用层反序列化，不外推耗时收益。历史规则、跨检查点、分支与投影 4 项，协议结果、裁剪和事件 36 项，共 40 项通过。文档和架构索引通过。

## 第四十二轮 Recall 与计划：分支继承与压缩窗口

- 按总 Recall 继续多轮问题挖掘和减法。前轮已实测上游 7c367d46e 与本地一致。已复读 AGENTS.md、02-data、03-control、06-provider、第 32、38、41 轮与会话分支设计。检索 Session.fork 的普通对话、侧聊、子代理、面板工具、驱动与 rewind 入口，taskIDForSession、Mission 所有权、settledOnly、closeSettledHelperDependencies、persistMessageBundleRows、SessionEventLog 的控制事件和检查点生成与重放、loadSkillSurfaceBaseline、projectMemoryUpdate、日历、历史裁剪及所有对应测试。未委托，当前目录另有并行任务，保留无关修改。
- 隔离数据库中先写入两份同一角色、工具的技能和项目记忆基线 alpha、beta，导出后导入，原会话读回 alpha，普通分支及二次分支均为 beta。原读取器选取窗口内首个有效值，分支按升序遍历却用最后一次覆盖。既有测试使用不符合当前契约的 block、hash 和引用名，只断言事件种类，无法证明新分支的提示内容正确。
- 另用真实用户、回复、压缩摘要和标记分别写入前后两组基线 alpha、gamma。完整分支激活 gamma，直接按排他边界在压缩前截取读到 alpha，但由完整分支按同一位置再次截取，两份均未定义。包含式分支会按已有依赖规则闭合相关摘要，保留这一行为。根因是只在复制完全部消息后迁移最后一个窗口，丢掉了所有早期窗口。还发现重放导入没有重映射裁剪回执的嵌套编号，另轮单独查证。
- 计划在现有即时写事务内只查询可继承的控制事件与压缩点，以复制后标记身份分组，把首份合法技能、同目录记忆和原始日历放回对应窗口，按所选分片重映射合法裁剪回执，跳过范围外记录。日历跨窗口保留一份。原会话与分支共用有效性判断。验证重复记录、跨检查点、全量与截断、多级分支、子会话、任务和 Mission 的侧聊、重启、原始分片和不同项目隔离。不会改用户历史、父子关系、排队、授权、配置、数据库格式或界面。已有分支中已丢失的历史不可凭空补造。
- 复跑重复数据的导出导入，原会话和两个完整分支均使用 alpha；带真实压缩标记的源与完整分支使用 gamma，直接和二代截断均恢复 alpha。两个项目并行执行，分别读到 chat0/coding0、chat1/coding1，跨普通与子代理分支保留，最早的错误角色与后续重复记录不干扰选择。原测试的失效字段换为真实基线事务和当前协议，并加入导出、导入、重开、压缩前截断的回归。分支 4 项、运行时与记忆 19 项、原子提交与 32 代复制等 33 项、侧聊与技能 11 项，共 67 项通过。后端类型、文档和索引通过。原验收清单里压缩分支用例的目录不正确，已按实际 test/compaction-fork-lifecycle.test.ts 路径独立运行。进一步实测导入时原始 8,000 字符工具结果的 202 字符历史投影失效，下一轮处理。

## 第四十三轮 Recall 与计划：导入记录的本地身份与历史投影

- 继续总 Recall 与第 42 轮回归发现的问题。已读 02-data、03-control、06-provider、事件日志与重放导入方案。全仓核对 exportJsonl / importJsonl、hydrateRolloutMessagesInTransaction、事件生产者、消息存取和排序、toolOutcomePartIdentity、Session.updatePart、压缩覆盖、上下文裁剪、分支与事件统计的定义、调用与测试。导入是同步内部入口，现有命令行导出与纯事件追加也要保持。未委托，保留其他任务改动。
- 实测源会话 8,000 字符工具输出，历史回执使模型读到 202 字符，导入与再分支变为 8,000 字符。assistant_turn 的 parent_id 仍指旧会话。导入的 tool_result.outcome_id 为 prt_hBWV0B3YVazdYnrrXjtI，结算行是 prt_g0Vdm6yXU02SUZkAKigp，按新请求推导应为 prt_hOaOCVrLVgMrUnxdy7Xa，原结果同值重试被拒为不可变回执冲突。同毫秒的工具 prt_a_call 与文本 prt_z_body 从工具在前变为正文在前。原实现只重映射了顶层消息与分片两个字段，工具请求和普通分片各自分配标识，忽略了混合时间线、派生结算身份与嵌套映射。
- 在同一导入事务里按混合时间线分配标识，复用正常写入器派生的工具结果身份。将分支与导入都用到的历史裁剪回执解析和重映射移到无数据库依赖的 ToolContextPruning，避免事件日志与投影循环依赖。事件引用按已知类型映射 parent_id、outcome_id、anchor_id、tail_start_id、裁剪键和 sourceMessageID。保留外部调用身份、工具原文和不可变来源，纯事件导入不创造本地消息。验证先后次序、重复写入、模型投影、导出导入再分支、不同项目和重启。无数据库布局、凭据或界面修改。另发现 covered_parts 的读取分支使用过时字段，下一轮单独复现并检查内容和诊断绑定，避免只做编号替换而漏掉覆盖完整性。
- 复测源、导入与再分支三组均保留原始 8,000 字符、模型可见 202 字符、正确父消息和裁剪来源。一次导入中事件、结算行及正常写入器统一为 prt_hghiOTZVGv3EQcUlMglr，原结果同值重试返回 completed。时间相同的记录重放后仍为工具、正文，作者文字中的旧编号原样保留。混合工具、分支与历史回执 6 项，协议结果、裁剪与会话事件 36 项，共 42 项通过。后端类型、文档和架构索引通过。第 42 轮 21f1c9441 已推送。另用真实的开放助手消息生成检查点并补录新证据，导入后出现 CompactionCoverageIntegrityError，下一轮单独修复覆盖引用。

## 第四十四轮 Recall 与计划：被摘要覆盖的消息导入

- 按总 Recall 沿重放、压缩和恢复继续。第 43 轮 2b1ca9a50 已推送。复查 02-data、06-provider、开放消息压缩、分支与故障证据记录。全仓检索 CompactionCoverage、covered_parts、AssistantDiagnostics、MessageCopyEvidence、assembleToolPart、SessionEventLog.importJsonl 的定义、调用、公开类型和测试，核对消息存储的分片投影、工具请求与结算、摘要发布和会话导入事务。未委托。普通会话、任务与 Mission 的会话读取同一检查点，导入为内部同步事务，不更改运行调度、权限、发布、数据格式或界面。
- 隔离库中对开放助手消息的工具分片发布摘要，写入新正文并完成，原会话能读取摘要和晚到正文，导入后检查点仍指旧工具分片，读取报 CompactionCoverageIntegrityError。另一轮将晚到的失败从分支导入，失败锚点中的会话和消息都指旧行，两个复制来源的本地引用也都失配。旧代码处理未使用的 partIDs 和 diagnostics 字段，真实契约是 parts[].partID 与摘要覆盖指纹、failureOccurrence 和 copySources。仅替换编号会让带本地工具引用的来源和失败诊断重复进入上下文，直接按最终内容重算又会错误隐藏晚到结果。
- 计划共用分支的 CompactionCoverage.copy、AssistantDiagnostics.rebind 与工具分片投影，按被覆盖消息核验原分片归属，只为当时已覆盖且至今一致的内容绑定新身份。保留后来变化的工具与诊断、原始来源链，拒绝损坏的覆盖并使整个导入回滚。运行开放、已完成、晚结算、已摘要故障、重复压缩、分支、重启、跨项目及模型输入回归。旧导入已丢失的映射不能猜测，保留源记录并用新逻辑重新导入。不修改既有检查点或迁移。另核实非空目标和无消息的事件追加语义。
- 复测原始分片和映射后的检查点逐一匹配，模型只收到用户问题、摘要和晚到正文。跨项目再次复制仍匹配，失败锚点的会话、消息与两份本地证据均可解析。对话和 Mission 的真实流式压缩、重复压缩和晚到故障、检查点检查器、错误导入后原目标重试、分支、消息顺序和工具事实 7 个文件共 66 项通过，后端类型、文档、架构索引通过。复审发现导入中的工具搜索回执键已过时，以及非空目标能追加悬空检查点，接下来分两轮处理。

## 第四十五轮 Recall 与计划：工具搜索回执在导入后失去归属

- 按总 Recall 继续。复查 capability-search-runtime、02-data、03-control、06-provider、先前退役与激活额度修复。全仓核查 CapabilityRevealReceiptV3、CAPABILITY_REVEAL_RECEIPT_METADATA_KEY、旧键、priorSessionRevealedCapabilities、persistedPriorSessionRevealedCapabilities、sessionRevealedCarryForward、工具授权、分支与导入。实际使用写入器重新检查，未把手填旧字段的探测当作验收。独立处理，保留并行变更。
- 在隔离项目通过真实 capability_search 精确搜索原生 browser_observe，再把记录导入另一项目并分支。原会话下一轮 22 个工具，内存和持久读取均得到 browser_observe。目标和再分支各 21 个工具，两条路径均为空。控制面初始化需要与测试预加载相同的默认工具装配，已补上并重跑。未打开浏览器或连接外部服务。当前写入键为 opencorvus_capability_reveal_v3，导入一直改写另一字符串键，因此回执中的用户消息身份与新父消息不匹配。分支使用正确的常量，但已导错的编号不在映射中，不能再纠正。
- 计划把回执复制归入现有 reveal-receipt，导入与分支共用当前模式和映射。两条历史读取只保留各自选取范围的职责，合并来源、调用、版本排序、候选去重规则，继续以目标角色、工具开关和实时授权决定实际工具。覆盖跨项目、重启、检查点和再分支，复查会话、任务、Mission、并发及重试。不会改变搜索协议、授权范围、工具定义、数据结构或界面。旧错误记录的映射不能靠推测修补。另实测同份完整历史重复导入从 3 消息 8 事件变为 3 消息 16 事件，次个检查点不属于该会话。另轮处理。
- 使用当前真实搜索回执的原会话、跨项目导入和再分支均为 22 个工具，两种历史读取各返回 browser_observe。把搜索放入开放消息的压缩范围后，模型仅接收用户输入、摘要和晚到正文，下一轮仍保留工具。回归覆盖目标项目关闭再开启、65 条历史的有效额度、进程重启、跨进程结算竞争及独立项目。修正旧测试将裁短模型历史等同清空持久授权的错误预期。21 项能力与分支、2 项历史恢复、类型收窄后重跑 4 项、后端类型和文档检查通过。第 44 轮 48ec7db89 已推送。

## 第四十六轮 Recall 与计划：完整历史和纯事件追加

- 继续总 Recall。已查 02-data、06-provider、事件驱动唤醒、12 月 14 日完整会话恢复设计、第 12 轮纯事件分批追加。全仓核对 SessionEventRolloutLineSchema、_rollout_hydration、exportJsonl、parseJsonl、importJsonl、命令行导出、事件唤醒和覆盖读取。命令行生产入口为导出，直接导入调用为内部接口与回归。会话、任务和 Mission 共享事件序列与控制记录，事务内追加后统一唤醒；控制事件可改变当前上下文。核查事务、终态与中途消息、分支、重试、重启及多项目。未委托。
- 真实 3 消息 8 事件（含检查点）导入再重启重试后，目标为 3 消息 16 事件，两个检查点中一个仍指向原会话。将导出中的父用户行时间设为空，旧解析器略过整条消息，却写入余下两条和全部 8 事件。旧代码看到目标已有消息时直接返回空映射，调用者仍追加所有控制事件，结构损坏也被当作纯事件。仅检查行外围版本不保证嵌套记录完整。导出多次查询用 Database.use，没有同一读快照保证。
- 只在真实存在完整快照时校验版本、唯一来源、消息和分片行、局部引用。在即时事务中核对目标既有消息和事件后决定完整写入或返回明确错误，原目标保持可读，纯事件继续按现有顺序追加。导出共用同一读事务，避免跨进程写入使事件与消息错位。覆盖重试、缺失行、受损结构、重复标识、跨会话拼接、错误后再次成功、分片晚到、角色和 150 条事件追加。保持版本、文件结构、授权与产品界面，无新表或用户数据重写。历史已错配的会话不可凭空推回原映射。本轮不改交互产物文件打包协议。
- 追加复现：只移除快照的工具结算，保留真实结束事件，重开会话后同一工具在消息是 running、事件是 completed。核对 Session.removePart、removeMessage、工具调用与结算唯一生产入口及 interrupted-assistant-recovery，恢复器会处理运行中工具，不能用事件猜测正文。对快照仍保留的请求核对完成事件对应的归属、结果和编号，并用工具状态协议验证输入。历史已删除整条请求的事件保留审计意义，不能合成丢失的分片。
- 修复后重启再导入收到 target_not_empty，仍为 3 消息 8 事件，唯一检查点绑定本地消息。损坏父行和缺失结算均为 invalid_bundle，原目标保持空，测试用相同目标再次导入合法数据从序号 1 成功。独立进程以 100 次事务写入用户消息及事件，主进程导出 138 份真实快照，范围从 1 到 101 条，每份消息和用户事件的身份、数量与顺序都一致。首次探测 SQLite 打开参数缺少 readwrite，未写入，修正隔离脚本后重新验收。最终事件、开放消息压缩、工具结果、运行上下文、分支 43 项与跨项目激活、150 条事件追加 2 项通过，后端类型、文档及架构索引通过。第 45 轮 77e3f6da4 已推送。下一轮检查完整导入对交互产物引用及工具附件的处理。

## 第四十七轮 Recall 与计划：导入后展示与附件归属

- 按总 Recall 接续第 46 轮。已复查 AGENTS.md、02-data、07-panel 的产物、附件及分支契约，12 月对话导出、压缩、重放和历史调查。全仓搜索 SessionEventLog.exportJsonl / importJsonl、_rollout_hydration、工具请求和结算、Message.FilePart、交互产物的发布、分支、生命周期、工具绑定与下载、AttachmentStore 读写、模型投影、裁剪覆盖和对应测试。命令行导出与内部重放共用入口，任务、Mission、对话和派生会话使用相同消息与工具事实。无委托。保留并行的附件显示名、屏幕捕获和其它改动。
- 在 b904782aa 重新运行隔离复现。真实工具交付一份分数 37 的表、同消息两处展示和一份逗号分隔原件。源和普通分支均有两处可读展示，删除源会话并重开，导入和再分支均为 0。原始快照有两份展示编号，却未查询 interactive_artifact，导入还过滤了所有这类分片。工具附件只复制外层请求，分支与导入内层的所有者仍是原消息，跨项目定位仍指向原项目。影响历史显示、下载和模型重放。只保留分片会形成悬空指针，按编号回查原库无法独立恢复。
- 方案：首行内嵌消息包升级为版本 2，外围逐行事件版本不变。导出时同一读事务选取真实归属且被引用的快照，对结构化文件、工具附件、展示资源按规范地址去重，复用附件存储核实源项目和原字节。采用异步导出导入，更新命令行与全部调用点。每份文件只在导出载荷保存一份，不持久化到事件或消息。导入先检查完整性和项目，再复用唯一附件写入器物化目标项目原件。禁止从新版记录访问源路径。旧版仅按版本做一次内存升级，依赖本地资源时严格核查当前项目、已有引用和可读来源，无法恢复的明确报错。保护原始工具结果、作者文字与证据链，不按任意文本搜改路径。
- 复用产物发布校验、分支去重和检查点覆盖，目标会话的消息、展示、结算和事件在同一即时事务写入，异步准备后重查目标空状态与归属。工具附件的局部引用与分支共用一份绑定逻辑。事务外发布的完整原件由附件存储保留，重试可复用，不能删除其他会话共享的字节（第 48 轮核实后更正）。不增加表、界面、执行授权、发布或新调度。验收覆盖跨项目删源、重启、再分支、工具结果、手动文件、同一产物两处展示、下载、损坏和重试、并行导入、旧记录及纯事件，复跑第 44–46 轮聚焦用例、后端类型和文档。以真实数据、后端读取与模型输入为准，不涉及界面自动化。
- 复审新格式时再造一组同地址的两份手动文件和工具附件。第一份手动记录的媒体类型损坏，最后一份正确，导出成功生成 6475 字符，随即导入被拒。去重时最后一份掩盖了冲突。计划把按地址分组与引用一致性校验合并，两端共用，只读一份字节，拒绝相互冲突的类型、产物长度及身份。
- 结果：以真实命令行 session rollout --output 生成归档，删掉源会话、关闭数据库，另一项目导入和再分支均两次展示分数 37，绑定各自的请求和消息。实际下载的二进制为 0、1、2、255，文本预览、手动索引与工具附件共用同一目标地址。把表格及附件覆盖入检查点后再补正文，导入和再分支的模型输入保留摘要、晚到正文和目标项目文件索引。第 1 版有来源时升级，缺失来源或字节损坏有明确错误。并发导入一份成功、另一份目标已占用。同址冲突在导出时即被识别。产物与事件 17 项、开放压缩和消息投影等 34 项、跨项目与纯事件及命令行契约 3 项、子代理恢复 1 项共 55 项通过，后端类型、文档和架构索引通过。新包覆盖结构化文件与展示，原始正文中的地址不做搜索替换，完整导出体积会随原件增长。另观察到 read 来源使用本地文件绝对路径，下一轮核实跨项目后是否可打开。

## 第四十八轮 Recall 与计划：附件型文件来源的可移植性

- 沿总 Recall 复查第 47 轮。全仓核对 origin=attachment、ReadTool、fileSource、sourceId、Message.SourceFilePart、来源持久化、模型压缩、来源卡片的打开入口、File.readSource / openDownload、PromotionJournal.resolveSourcePath、项目身份、AttachmentStore 存储和生命周期、02-data、07-panel、12 月表格与引文记录、对应测试。未委托，保持无关改动。实际操作均在隔离后端。
- 在项目甲真实执行 read，读取 scores.csv 第 2 行后仅持久化结果和真实来源。原摘录为 2026-12-14,37。导出文件清单为 0。导入乙及再分支能读到原文，但 nameFromAbsolutePath 核对均不属于乙。旧读者是通过甲的物理地址读原件，离开原目录就失效。结构化引用中除了文件分片和展示，还存在明确声明为附件的文件来源，和一般项目文件、HTTP（Hypertext Transfer Protocol，超文本传输协议）来源不同。历史工具输入、自然语言、普通工作区路径不应被猜测或替换。
- 使用同一第 2 版文件清单，按现有项目及数据库命名空间验证导出端附件，处理已正式迁移的路径，同一原件只保存一次。导入仅按附件型来源与归档内已核验的内容地址匹配，绝不从导入包读取原绝对路径。以目标项目的真实存储地址和已有 fileSource 生成路径与范围身份，保留标题、摘要、范围、提供方与工具绑定。缺少可验证原件时显式报错。验证来源独有原件、与手动附件复用、跨项目、删源、重新打开、再分支、模型压缩与来源读取，无界面、权限、数据库结构或工作流修改。
- 复核附件回收器发现第 47 轮方案对残留文件的说明不准确。sweep 保留任何完整发布且有元数据的原件，只清理无发布记录的过期残片。应尽可能在所有输入检查后再实际写文件，不能擅自删除已发布共享资产。本轮把清单内容校验前移并更正文档，继续核实写入失败边界。
- 实测 read 的单独来源导出由 0 变为 1 份文件，删掉原目录后新项目及侧聊均打开真实内容与原文件名。带手动索引复用同一原件，第二次导出仍是 1 份，两次导入与中间分支的路径都属于当前项目，模型索引指向本项目。文件名、行号、摘录与新路径关联的来源身份一致。来源持久化、read、项目迁移、完整导入和事件共 47 项，类型、文档和索引通过。第 47 轮 bf58c2c30 已推送。对带文件的消息包另做故障注入，移除父用户后报 invalid_bundle，消息为 0，文件由 0 变为 1 且清理后仍保留 1 份，下一轮把消息结构校验也提到文件写入前。

## 第四十九轮 Recall 与计划：损坏记录的副作用和导入临界区

- 按总 Recall 延伸第 48 轮的真实孤立文件问题。复读 02-data、07-panel、原件保留与发布合同。全仓查 hydrateRolloutMessagesInTransaction、materializeRolloutResources、validateInteractiveArtifact、validateEmbeddedGltf、附件规范身份与写入锁、项目变化、压缩覆盖、读写驱动与测试。无委托。第 48 轮先核实文件清单，仍在写文件之后才计算消息映射、引用归属和压缩覆盖。工具及分片归属错误会让当前会话事务回滚，已发布元数据会留在目标项目，还可能影响后来同字节原件的文件名及媒体类型，不能在失败后按名称删除。
- 保持一个附件发布器和一个产物校验器。把已有附件地址生成提取为无写入的描述步骤，产物校验直接消费已核实的原始字节。导入先准备资源、映射和检查点，验证可在提交前确认的输入，再写入内容寻址原件，最后在短事务中复核目标与提交消息、事件。正常原件发布与归档共用身份和校验，避免再次读取 3D 模型。压缩、重启、完整导入重试、同一目标并发和跨项目路径都走同一机制。保留应用数据结构与工具可见性，不改权限、界面或调度。
- 正向验收验证坏父消息、损坏展示和覆盖在同目标上可用真实正确原件重试，合法发布拥有首份规范名称与内容，复查压缩、附件、导入和工具投影。文件系统与数据库独立，写入期间外部存储失败或目标并发变更仍可能保留已经发布的内容寻址原件，不承诺跨存储事务或清除已完成的发布。
- 结果：同一缺父消息归档仍返回 invalid_bundle，写入后核对变为 0 文件、0 消息，重试成功后为 1 文件、2 消息。已损坏的覆盖返回 CompactionCoverageIntegrityError，0 文件、0 事件，重试后跨项目与再分支均保留 2 处展示和模型可见的新证据。测试还核实前次错误文件名不会占用合法发布身份，以及有效内容地址的错误模型版本在发布前拒绝。附件和产物 31 项、会话与压缩等 43 项、事件追加与跨项目恢复 2 项，后端类型、文档与架构索引通过。第 48 轮 8fc2112b0 已随已验证的并行记忆提交到达上游。复审发现普通分片的内嵌数据写入校验没有覆盖重放，下一轮继续查证。

## 第五十轮 Recall 与计划：工具源码输入、产出与导入校验

- 继续总 Recall。已读 02-data、04-extensions、06-provider、工具结果附件物化、权限回执及先前来源对账。全仓检索 InlineBase64InPartError、assertPartHasNoInlineBase64、assertPartDataHasNoInlineBase64、cloneToolInputForPersistence、materializeToolResultInlineAttachments、工具和普通分片行读写、流式处理、重启恢复、分支、进度与现有测试。Task 根消息迁移仅移动身份与时间，普通和工具事实的内容写入入口是 Session 与导入。运行中及终态、串并发与多项目使用同一消息和工具事实。没有委托，无工作区外部发布、界面或新格式。
- 普通文本含非空内嵌 data URL（Uniform Resource Locator，统一资源定位符）时，直接持久化返回 InlineBase64InPartError，外部重放却原样写入，分支再失败。反向实测，调用 cloneToolInputForPersistence 保留含图片字面量的源码，实际写 running 与 completed 均报 InlineBase64InPartError，工具输入事实消失。处理器需要精确记录执行参数以便恢复对账，结果物化器则必须把二进制产出存为内容地址。旧代码对整条可见工具消息做扫描，同时导入直接写行绕过了同一数据契约。原测试只覆盖克隆或个别消息写入。
- 计划让普通分片、请求、结算共享持久化校验。保留不可变请求原文，扫描请求其余字段、结果和普通分片，直接校验待写入的数据形状，不二次拷贝整条大参数。沿用公开错误和现有数据网址识别器，分支、导入和正常写入一致，原始归档文件区独立校验。验证流式 write 的真实落盘、权限回执、重开后原样恢复、导入再分支与明确错误身份。不改变授权、输入参数、工具执行策略、数据格式或用户历史。单独核实进度事实是否也需要结果物化。
- 修复后正常工具请求先写 running、结算 completed，重开后原会话、导入、再分支都读回原样参数。普通文本、工具结果和请求元数据中违规载荷在导入期返回 InlineBase64InPartError 与源分片编号。受控本地流式调用 write 写入带 data URL 常量的源码，修改前只有两次请求，修改后三次请求及一次权限回执、实际文件、重启后参数和日历投影正确。6 文件共 54 项、后端类型和文档检查通过。第 49 轮 be56e0632 已推送。另实测两个进度行的运行中工具，导入后进度由 2 行变为 0，标题与中间输出均丢失，直接分支只保留标题；失败结算后导入保留停止状态但丢失最后观测值。下一轮沿工具进度和独立结算处理。

## 第五十一轮 Recall 与计划：复制工具请求时的进度与最终结果

- 继续总 Recall。已查 02-data、03-control、04-extensions、任务控制面、12 月 2 日工具身份记录、ToolPartProgressTable 的全部生产读写、触发器、Session.messages 和 MessageStore、消息批量投影、分支范围与权限、失败恢复、组合消息写入、导出导入、活动视图、投递与工具输出保留。读过实际失败和重开测试。普通会话、任务、Mission 和侧聊共用工具事实；任务与 Mission 仍由各自调度入口管理，复制不会取得调度权或创建新的工作项。独立处理，保留并行提交。
- 实测同一请求连续写两次进度，源标题 processing 2、输出 observed 2、两份进度事实，导入均未定义、0 行，分支有标题但没有输出、0 行。随后显式失败带 phase=stopped，源输出为 observed 2，导入只有 stopped。失败分支把投影合并值写进终态而未保留中间事实。真实读取规则是运行中取最新进度，失败时叠加显式终态字段，成功由终态负责。导出没有读取进度表，分支从投影反推工具请求与结算。终态触发器禁止后补进度，必须重建正确写入顺序。
- 计划在既有投影与复制路径中分批读取原进度，导出按请求嵌入有序进度事实并保留时刻，旧快照没有记录时按空集处理。分支在同一读快照内捕获原请求、独立失败和进度，沿现有范围选择和写入器复制；在目标真实请求后、结算及消息完成前原子写入新编号。重放覆盖校验用正确运行中进度，进度不重复发布成新工具事件。验证运行、停止、成功、同毫秒、重复分支、从旧包恢复、模型可见部分输出、重启和跨项目。不改表、权限、执行截止或生命周期，不把普通读取改为全进度扫描。发生在进度生产端的单独数据物化问题另核实。
- 追加核查 shell 的进程所有权。查 SessionShell 持久化、SessionRoutes 指令体身份与 convergeShellExecution、控制租约、调度活动与派发读取、跨进程写入夹具。只在隔离脚本中记录当前测试进程身份，未启动用户命令。源会话读取的子进程与所属请求推导出的租约匹配，导入和普通分支的请求编号已变，processOwnership 却仍返回同一子进程，租约不匹配。公开路由另有输入身份核对，未观察到副本执行原命令。将已有租约派生收口到一个函数，并在解释物理所有权时同时核对分片与调用。保留历史进度与原始工具参数，不迁移或复制活动租约。跨进程测试夹具原先自创租约编号，改用生产派生，验证原主执行与副本的明确身份集合和真实重放。
- 复测真实进度与导入、分支均为两份，停止后仍读 observed 2 与 stopped，显式失败字段独立。跨项目同毫秒 205 行经过导入、子代理和再分支均最后读到第 205 条，旧记录没有凭空生成进度。摘要前已见进度在三处均被覆盖，后写 observed 2 在三处都保留。真实子进程只归原请求，公开路由与跨进程测试均通过。首轮侧聊测试漏了工具调用步骤后的实际终态回复，依据 isSettledReplyToUserMessage 修正场景，保持既有边界。最终进度、来源与侧聊 38 项，原子分支、压缩、事件、输出保留等 34 项，批量读取与 Mission 活动 3 项，进程重放 16 项，共 91 项，后端类型和文档检查通过。第 50 轮 9c1b1a2eb 已推送。另在 progress.metadata.output 写入内嵌数据网址并结算为失败，失败投影携带进度后复制报 InlineBase64InPartError。下一轮回到进度产生与写入边界处理原件。

## 第五十二轮 Recall 与计划：直接命令的输出、进度与结算

- 按总 Recall 继续。已确认第 51 轮 bfbad01df 上游一致。复读 AGENTS.md，02-data、03-control、04-extensions、脚本执行、输出累积与控制租约记录，前 11、19、50、51 轮。全仓核对 SessionShell.shell、SessionPrompt.shell、SessionRoutes 的精确重放与用户中止，任务与宿主的进程监督、Mission 公共操作归属、子进程所有权、续租、存储与恢复，ShellOutputAccumulator、BashLiveOutputAccumulator、Bash 普通/持久/伪终端、进程交接、ToolLiveMetadataSink、Tool 结果物化、shellResultOutput、进度读取与测试。未委托，保留其他工作区修改。
- 在当前代码的隔离项目执行真实子进程。39 字符的内嵌数据网址正常退出并提交 exit=0，工具及助手却为 error，失败原因为 InlineBase64InPartError。另一次命令输出 128,000 个字符，进度表 16 行、累积 1,048,000 字符、单行最高 128,000，终态正文 128,081。早前同输入另两次为 553,536 和 584,000 字符，取决于分块。每次追加都在有界输出对象之外拼接原文并串行保存整个前缀；最后直接绕过工具结果物化写库。子进程成功后保存失败的路径会把真实成功误记为执行失败。直接入口与 Bash 多个运行入口有三份相似的进度时钟，伪终端还经参数传递同一套函数。
- 计划合并为共享输出累积器，存储标准输出与错误流、原始字节计量和安全有界预览。首个非空样本、已有时间或字节阈值与结算前最后一份进度由现有主机机制处理，复用元数据写入和排空契约。消除额外的无界字符串、手写 Promise 链和重复采样，保持启动前子进程提交、真实结束与错误处理顺序。直接命令最终正文用原项目附件存储物化合法数据，保留两个流、退出码和实际输出计量，终态元数据只保留有界内容。验证退出 0/非 0、分块及多字节、取消、故障、真实流式工具、并行项目、重启重放和复制。无界面、权限、数据库结构或凭据改动。历史已写入进度的特殊数据另行调查。
- 已将首次可解码输出、之后每新增 65,536 字节或 5 秒有新输出的采样，收敛到一个累积器。直接命令首个子进程凭据单独提交，关闭时排空退出进度，最终正文进入工具结果物化。复测 39 字符数据网址的子进程及助手同为成功，原件按项目读回且逐字节一致。同一条 128,000 字符命令保留 128,081 字符的终态正文，4 行进度含一份进程归属，合计预览 12,288 字符。重启重放、停止、并行项目、后台交接、退出 7、多字节、截断、同项目导入与复制等聚焦测试分组 25、4、2、44，共 75 项通过，后端类型和两项文档检查通过。下一轮查工具结果文本产生的附件是否也随会话跨项目迁移。

## 第五十三轮 Recall 与计划：让工具正文生成的原件随会话迁移

- 延续总 Recall，依照第 47、48、50、52 轮原件、工具存储和命令合同。已读 AGENTS、02-data、04-extensions、FilePart、attachment-index、Tool 物化与分发、命令执行、权限结果恢复、工具结算、模型投影、压缩和归档校验。全仓搜索 materializeToolResultInlineAttachments、stampSessionToolParts、materializedMcpAttachmentsToFileParts、copiedToolResultBindings、toolResultToModelOutput、AttachmentStore.readVerifiedReference、exportJsonl/importJsonl 及现有测试。未委托。
- 79f0baaf9 实测在隔离项目 A 真实执行退出 0 的命令生成 test output 原件，工具正文有地址，结构化附件 0 项，导出没有原件字节。导入项目 B、再分支、关闭数据库重读，模型输入均只有 A 的地址。按 B 的权限读取均报项目归属不符。第 47 轮的归档器按结构化原件核实，原本已声明的工具附件随项目迁移，文本物化器只返回字符串地址，丢失了写入时已知的绑定。Task、Mission、Session 普通工具、脚本、插件回调与权限制品恢复共享该逻辑；原生协议的显式附件保持其投递语义。进程与执行调度、终态写入、重试及归档器均无需增加分支。
- 计划在真实工具结果物化时保留正文产生的文件，用已有 FilePart 及 attachment-index 表达只投递引用的文件。每份原件只新增一项，保留工具主动声明的完整附件；诊断、任意文本里写的历史地址没有生成文件的权限。原命令和工具正文保留证据，跨项目重放时通过索引提供当前有效地址，禁止把普通输出里的原件自动解码成模型文本或图片。复用原有归档校验、分支和项目绑定。删除直接命令本地初始状态永远为 running 的分支判断。无数据库格式、界面、外部凭据或发布变更。验收覆盖真实命令及普通工具、重复引用、显式附件、跨项目、再导出和重启后模型输入。旧结果若没有结构化文件，不能仅凭文本确认哪些是历史记录、哪些由本机产生，继续保留原文。
- 实施后复测同一真实命令，归档包含原件，导入、再分支均只有一个目标项目引用，可按目标归属逐字节读回 test output。真实模型输入构造器保留生成时的正文并列出当地有效地址。回归另外覆盖删除源会话、再次导出、数据库重启、Bash 把同一份文件发两次、已声明附件与显示名归属。聚焦 34、29、52、1 共 116 项、后端类型与两项文档通过。第 52 轮 79f0baaf9 已核对推送成功。另实测标题缺省的 hello、hello、world、world 进度四次都落库，带内嵌内容的失败历史仍会中断分支，转入下一轮。

## 第五十四轮 Recall 与计划：工具进度的去重、顺序与历史重放

- 依总 Recall，已读第 50 至 53 轮、12 月工具执行身份和活动记录、02-data、03-control、04-extensions、数据库不可变约束、标识符时序、即时事务和事务内事件。全仓检索 appendToolProgress、ToolPartProgressTable、toolProgressHistory、assembleToolPart、insertCopiedProgress、redactToolDiagnosticValue、assertToolFactsStorable、jsonEquivalent、引擎活动与投递、进度和恢复测试。未委托。Task、Mission、Session 共享同一运行中请求写入器，直接子进程先提交租约，普通工具报告实时活动和截止时刻，扩展工具报告绑定，分派工具按成员写检查点并重读。活动时刻、分支、恢复和终态依赖这些事实，旧失败投影会合入最新进度。
- 隔离数据库复现无标题 hello、hello、world、world，四次均 persisted=true、四行；缺省标题入库为 null，调用侧是 undefined，元数据也可能有序列化后被省略的属性。普通工具据此四次更新活跃状态。再经真实表插入一份时间领先本机一分钟的已提交进度，连续追加 newer、newer、finish，返回的三个投影全是 older。最新按时间和编号选取，写入只用系统时间。不可变进度禁止就地更新。最后，直接报内嵌数据的进度，经失败后导入能重读内嵌原文，分支却抛 InlineBase64InPartError。仅普通模型工具在上游清理诊断，原先的校验跳过进度，导致部分生产入口、旧行与导入结果不同。
- 方案使用共享存储形状规范化标题与元数据，按实际序列化结果比较，只让新事实触发事件并保持插入时间与编号组合单调。保留下一轮同毫秒真实采样、原始输入、进程所有权、成员检查点、故障原件和显式结算。重放旧行时只对确有内嵌载荷的诊断做现有省略投影，导出、导入及再分支也使用安全值，原有不可变历史不更新。删除即时事务中永远到不了的事务外重复发布路径。验收跨重启、时钟回拨、同一时刻、隐含空值、重复写、取消、终态、交接、项目隔离、不可变旧行、归档和并发分派。无新增持久化结构、权限、凭据和界面改动。
- 复审进度写入发现每次提交后还要重新查询相同请求的终态及全部历史的最新一行。运行态分支已在同一即时事务内确认终态为空，复用 assembleToolPart 按实际待写入列直接投影，终态仍从原始事实读取。聚焦测试使用的 default/mcp/browser/tool/get_text 是手写的外部协议示例名，未加载服务或执行，改用同一研究资料来源的默认与包连接分别验证身份，避免与已下线的内置包装混淆。
- 第 53 轮 4c39f4771 已核验上游。复测四次同值与变更依次 true、false、true、false，只有两行。快一分钟的前序行后再写入返回 newer、newer、finish，落两份新事实，归档和分支恢复共三份。内嵌数据进度进入诊断，失败后的复制、导入、重启均保留显式停止字段与原输入。聚焦失败及复制 25、分派与部分恢复 11、进程重放与输出保留 26，共 62 项，后端类型及文档检查通过。沿活动读取发现 Mission 自身请求、实时进度与结算均未推进游标，下一轮对照子任务的公共读取器调查。

## 第五十五轮 Recall 与计划：任务组与任务的持久活动

- 延续总 Recall 和第 54 轮。已查 02-data、03-control、07-panel-reactivity、12 月任务游标与重启记录、任务与会话表、所属关系、Mission 真实路由、命令行和客户端、任务证据主机、模型工具请求、不可变进度和结算、协议交互归属。全仓核对 readMissionDurableActivity、readTaskDurableActivityScope、activity-cursor、DurableActivityCursorSchema、工具批量读取、inactive 证据、诊断脚本、基准观察器和现有正向测试。未委托，其他任务正在修改原生浏览器执行，保留其文件。
- 真实 ensureMissionSession 后，单独提交助手消息与工具请求、进度和成功结算。数据库有三份独立工具事实，后三步和重开时的游标却都返回之前的助手消息。再写 245 条真实请求与进度，最新时刻应为起点后 544 毫秒，实测仍在起点前 516 毫秒，同环境连续读取 359、138、169、260、98、75、66 毫秒。两个活动清单各自拼写，Mission 根及直属会话只纳入会话、消息和普通分片；Task 还纳入三类工具事实。同属根会话子树的 Task 会话与普通分片又重复计入。已查串并行任务、普通回复、进度、失败、重试、重启与归档，问题在读侧，与执行权、唤醒和工具选择无关。
- 方案抽取唯一会话活动列表，按来源和标识合并重叠树。保留任务归属、协议入口、终态、证据与原有同毫秒排序。只在证据请求确需可见分片时调用现有批量工具投影，移除游标读取中逐请求重复查询及逐次查找结算。现有活动协议的字段不变，组成记录变化会使已保存的观察值刷新一次。既有交互请求先查全部再投影的问题另行隔离调查。验收真实生产路由、根与子会话、子任务、并行项目、重开、失败、连续工具和批量读取；使用活动行、时刻和返回的实际分片作验证。无界面、数据库结构、凭据或发布变更。
- 第 54 轮 0ed88732b 已核验上游。相同命令复测三次游标都为对应工具分片的真实编号，重开仍为同一结算。245 条请求的最新活动为起点后 544 毫秒，七次读取为 16、6、6、9、127、9、8 毫秒（本机中位数从 138 到 9 毫秒，不作时限承诺）。新增生产路由回归初次缺少助手词元总数，补全真实必填字段后任务组根与子会话、子任务及工作会话 4 项和终态、交互证据 2 项通过，类型和两项文档检查通过。下轮检查交互投影和活动检索在任务与项目之间的隔离性。

## 第五十六轮 Recall 与计划：按真实任务归属隔离交互读取和恢复

- 延续总 Recall、第 54、55 轮和 02-data、task-control-plane、连续目标合同。已全仓检索 projectInteractionRowInTransaction、EngineInteractionRequestTable、interaction.requested、listInteractions、pendingInteractionCounts、reconcileRecoveredPendingWaiters、collectReferencedShas、readTaskDurableActivityScope。已读引擎交互写入和来源投影、事务内协议事件、恢复分页、入口结算、项目启动、任务证据、工作列表与选中行、Mission 投影、目标续轮、权限和问题、渠道和附件引用回收，以及来源任务被删除后的身份、跨重启问题、恢复、任务和交互相关测试。无委托，保留并行改动。
- 实测两个隔离项目各创建真实 Task，B 经交互写入器留下一份缺少问题来源的请求，A 有效。重开数据库后 A 的项目恢复、任务交互列表、待处理数、空任务集合、活动读取均抛出属于 B 的 incomplete immutable request authority。B 自己的错误应保留。现有实现先投影全库交互再按任务或项目筛选，恢复的逐行异常处理又在投影之后，导致任何坏行阻断整个批次。来源型请求物理 task_id 为空，真实归属来自同一事务的 interaction.requested 事件。任务入口恢复已有两份相同的连接逻辑，证据主机重复投影已经还原的交互。
- 方案先按不可变事件筛选所属任务，再调用原始完整性校验和状态投影。按项目恢复、项目范围的附件读取通过现存任务约束归属，直接按任务读取保留已经删除的可变任务行的历史。工作列表只取该页及所选任务，空集合直接返回。保留跨项目身份检查时明确要求的全库扫描。按项目分页后把损坏来源纳入逐条报告，不编造外部编号或终态；同项目普通读取仍严格校验所属行。合并分发入口的同义查询，去除证据主机重复投影。验证跨项目故障、同任务报错、同项目后续健康行、空集合、重开、旧任务来源、交互等待和终态、目标续轮、会话列表与附件。无调度策略、持久结构、界面、外部操作或发布变更。
- 第 55 轮 cc309255f 已核对远端。第 56 轮同一复现 A 项目重启恢复通过，任务返回 Question、待处理 1、空集 0、活动归属 real-question，B 的原交互仍给出精确错误。真实两项目回归另确认 B 的一份缺失来源单独报告，跨两页保留同项目其他任务的 65 份请求，A 的原件仍列于引用集合。已移除遗漏的一段重复错误日志并重跑类型检查。交互恢复 11、持续目标 8、列表与交互结算 21、任务活动及证据 6，共 46 项通过，后端类型、文档和架构索引均通过。全库项目身份引用审计保持完整读取。未改动其他项目原始交互数据。

## 第五十七轮 Recall 与计划：活动游标服从同一次调用的结算顺序

- 依总 Recall 和前两轮。复查 02-data、task-control-plane、即时写入、不可变进度、时间与分片编号排序、恢复和分支、Mission 路由、Task 证据及测试。全仓核对 ToolPartOutcomeTable、ToolPartProgressTable、latestActivity、activityDigest、DurableActivityCursorSchema、last_activity、readTaskDurableActivityScope 和 readMissionDurableActivity。未委托。
- 对真实 Mission 工具请求写入一份领先一分钟的历史进度，再真实追加进度，二者时刻相同、编号按提交递增。当前会话读出最新进度，活动游标却返回第一份，真实结算时刻落后 59,970 毫秒，重开后游标仍是第一份。上一轮修正了采集范围，但所有行都平等参与选取，同毫秒的文本编号升序与进度顺序相反，跨进程时钟回拨还会让过期行长期遮住结算。影响同源 Task 的停滞证据、Mission 及其串并行子树。与进度原件、消息和终态事务、执行重试及唤醒策略无关。
- 计划保留所有不可变事实的时间和内容，一次请求仅由结算、最新进度、请求中当前生效的一份参选。沿用持久化进度排序和不同请求间的既有决胜顺序。去掉选取一行时的完整排序。验收根及子会话的成功、失败、同毫秒、回拨、真实路由与重开，核对任务证据和正常并行活动。无数据库格式、界面、外部服务或授权变化。
- 已验证第 56 轮 c031f0be1 上游一致。复测同毫秒的 initial、running 两份提交后取到 running；结算的原始时刻落后 59,968 毫秒，重开前后均取真实结算编号。生产路由与证据 6 项、持久化与历史进度 11 项，共 17 项，后端类型、文档与架构索引通过。不同请求的时间及并列决胜保持原合同；未推断不同进程之间的真实物理时序。

## 第五十八轮 Recall 与计划：协议工具的正文原件和结算

- 延续总 Recall，核对本轮起点 988e39553 与上游一致，含第 57 轮 3ea1951bb。已读 AGENTS、第 18、19、34 轮外部工具与输出历史、第 50–53 轮、02-data、04-extensions、06-provider、工具输出截断及附件合同。全仓查 materializeMcpToolResult、materializedMcpAttachmentsToFileParts、materializeToolResultInlineAttachments、findNextInlineBase64DataUrl、数据网址检查、权限恢复、服务身份、协议标志、会话持久化、归档、重放与测试。未委托，继续保留其他任务差异。
- 隔离实测 MCP（Model Context Protocol，模型上下文协议）工具正文、资源文本与结构化结果共同引用一份文本，1、5、45 字节的原件均没有转换，提交抛 InlineBase64InPartError，46 和 48 字节成功。仅放在 metadata 的 5 字节同样报错。资源明确声明原件又在正文引用同样的 48 字节时，生成两份附件，模型重复收到两次完整文本。协议路径按编码后 64 字符起步，写入或解码失败时吞掉错误；会话检查覆盖全部非空数据，旧 19 轮断言还要求重复输出同一图片。影响默认和包工具、会话直连、脚本读取与交互产物调用，Task、Mission、会话共享结果进入同一存储。调用归属、授权、重试及结算逻辑无需改动。服务名和来源分片参数从未被此转换器读取，图片文件名参数没有生产调用者。真实服务身份由执行绑定保留，原生截图来源由自身工具处理。
- 计划删除第二套文本扫描、长度过滤和静默吞错，复用工具结果物化和文件绑定。显式媒体继续并行写入、保留声明顺序及真实资源名称。正文生成的引用在现有附件索引里只出现一次，显式交付优先；元数据保持可存储且不扩大可见附件。删除失效参数和过期测试约束。验证短、长、混合结果与错误、真实本地协议请求、会话重开、重放、显式附件、跨项目归档、工具原有合同、类型和文档。无界面、持久化结构、外部凭据或发布变更。
- 复验 1、5、45、46、48 字节均可结算且一份原件，已声明资源和同内容正文只投递一次，单独的 metadata 成功持久化且模型附件数为 0。新增真实本地服务测试初次用同毫秒的起止时间，改为协议请求前计时再结束，通过原有严格结算约束。短文件在原会话保留 isError，经跨项目导入、重开后读取目标原件和模型索引。协议与模型重放 34 项、历史合同 2 项、工具结果与原件恢复 41 项，共 77 项及后端类型、文档、架构索引通过。另在大输出预览实测跨项目导入仍指向源项目文件，转下一轮处理。

## 第五十九轮 Recall 与计划：归档保留截断结果的原件

- 延续总 Recall、47–53 和 58 轮。复读 02-data、04-extensions、06-provider、时间线、截断原件保留与压缩复制记录。全仓检索 Truncate.output、outputPath、toolOutputDir、materializedToolOutputPath、authoritativeToolOutput、assertToolOutputFiles、引用回收、Permission、任务目录、Project 迁移、SessionEventLog、归档资源、压缩覆盖、分支来源、read_agent_message 等实现及测试。未委托。仅修改后端、后端测试及原有规格，不改界面、权限决策、服务配置或发布。
- 在隔离 A 中经真实截断器写 55,722 个字符，预览 10,327 个字符，原件中间记录只在源文件里。导出、导入 B、再分支、关闭数据库后，两份 metadata.outputPath 均等于 A 的文件，模型提示仍指向 A。源项目恰好可用会掩盖错误，迁机后读取和压缩都失去证据。归档只搬运结构化附件与展示，跳过工具原件；普通分支共享同项目原件符合原合同。Task/子代理与对话/Mission 的正常及恢复结算均从同一份完成事实导出，终态引用可能来自权限结果。失败和进行中进度只是诊断，不能推断完整结果。
- 计划在首行消息包按版本新增工具原件清单，外层事件版本不动。只认完成结果的正式字段和本项目运行目录，防止任意路径、链接越界、重复、遗漏和损坏。导入新包不用源路径读取磁盘，以目标任务或会话目录原子写入唯一原件；准备完整消息、引用与压缩覆盖后才发布。旧包仅在本项目存在可验证的原会话与原件时升级，否则明确报告缺失。保留历史输出内容，只重绑生产预览器生成的精确读取提示与结构化定位，不替换用户或模型原文。验证实际截断、跨项目删源、重开、再导出及分支、原件读取、模型重放、损坏重试、同项目历史、任务与普通会话。复用现有保留与清理机制，数据库无新增表或字段。
- 横向复测保留器已有的 Windows 大小写和分隔符等价路径。先用同一 55,722 字符结果的标准定位导入和分支，目标目录与读取提示一致，实际中间记录能读到。仅将 metadata.outputPath 改为大写和正斜线，导出误报越过项目存储。改用项目现有路径比较规则验证真实范围，读取提示只处理生成器边界上的当前原件，避免定位相同而文字大小写不同导致悬空。继续保留原始工具参数和正文中的其它路径。
- 第 58 轮 3149564d9 已核对上游。复测两套路径拼写均在本项目读回目标原件与中间记录，模型提示和读取器指向相同文件，原命令参数保持原路径。新增测试从真实截断输出建立归档，旧包同项目可升级；删除源原件后，源会话缺失与新包损坏分别返回明确错误，原始新包成功导入目标任务工作会话、再导出至对话、分支并重开，逐字比对全文。项目内的普通同名文件明确报越界。归档和压缩复制 36 项、任务工具权限与长行 19 项、保留及命令与协议 28 项、末次聚焦 2 项（含一项复测），后端类型与文档检查通过。归档现在包含敏感工具原件，体积会随完整文本增长。另实测 5 份命令退出 0，其中省略媒体类型和残缺样例导致 4 份结果失败，转下一轮处理。

## 第六十轮 Recall 与计划：普通输出片段与明确的附件声明

- 延续总 Recall、工具原件和第 18、50、52、53、58 轮。查阅 [RFC 2397 第 2 节](https://www.rfc-editor.org/rfc/rfc2397.txt)，媒体类型可省略，缺省基础类型为 text/plain，也可只提供字符集。已读 02-data、04-extensions、06-provider、附件存储身份、严格解码、工具参数和命令结算实现，查 findNextInlineBase64DataUrl、assertRawBase64Payload、decodeRawBase64Payload、decodeDataUrlBase64Bytes、普通工具与协议入口、声明和通用字节入口的全部调用、进度与会话写入和相关测试。未委托。
- 五条真实命令均提交退出码 0。内嵌数据无媒体类型、仅声明 UTF-8 字符集都报缺少类型；一字符的残缺示例、完整数据与残缺示例混合均报无效编码，工具和助手记为失败。明确声明基础媒体类型的一条成功。正文扫描捕获的候选被当成保证合法的附件，不完整片段阻断整个结果；同一错误会影响普通工具、脚本结果、MCP 正文和权限恢复。Task、Mission 和 Session 均沿用相同写入器。明确声明的媒体、图片等入口必须继续按严格协议验证，错误不可掩盖。
- 计划共用严格标准编码判定，将文本中的候选与正式数据字段区别处理。合法省略类型的正文按既有基础媒体类型契约保存 text/plain 字节；不完整候选用已有省略诊断替换并继续处理其它原件。明确声明的附件、存储故障继续传递精确错误，界面、数据库、文件身份和执行策略不变。验收真实混合命令、首尾、嵌套元数据、无效声明、合法原件、载荷写入失败及重开重放。
- 已核验第 59 轮 649830db7 远端一致。五条原命令均正常完成，混合输出保留合法原件、说明文字与残缺片段诊断。对标准编码两位、三位尾部和不同填充、边缘输入做 536,588 组逐字节及接受条件对照，通过。正式声明损坏、类型不符、未知项目仍报精确错误。聚焦 39、2 项通过，末次整理后重跑 6 项亦通过，类型与文档检查通过。另以直接在命令里书写这三类字符串复验，执行前均因用户文字的二进制启发式判断报 InlineBase64InPartError，数据库零条消息，转下一轮。

## 第六十一轮 Recall 与计划：保留用户亲自输入的代码和命令

- 依总 Recall、50、52、60 轮。复查 AGENTS、02-data、04-extensions、用户输入归属与历史检索、消息/附件、Session.shell、公开重试指纹、Task 与 Mission 入口和恢复、权限校验、导入复制、工具结算与测试。全仓搜索 assertPartHasNoInlineBase64、assertPartDataHasNoInlineBase64、Session.updatePartData、所有 PartTable 写入点、UserInputProvenance、isEligibleUserTextPartData、user_content、context、shell 的 userPart 与原始 command。未委托，保留同时变动的其他记忆实现。
- 在隔离项目原样输入包含数据网址的命令，完整、残缺、默认类型均在真实子进程前拒绝，零消息。另直接提交一段源码提问，缺省和显式 user_content/source=user 都抛 InlineBase64InPartError。上次仅排除了不可变工具请求里的真实参数，而相同原文作为用户输入在关联消息前就被全字段扫描。后续基于作者和来源的历史索引已有明确判定与独立脱敏，不能用记忆开关或命令关键字授予例外。上下文、系统、模型、工具结果、附件与额外字段继续严格按原约束。
- 方案把会话历史已有的用户正文识别移到输入来源模块。存储和导入使用已验证的父消息角色、作者、分片类型与来源，只略去真实用户 text 字段的二进制产出检查。统一普通写入、增量更新及重放；保留工具请求和结果的区分。移除无外部调用、缺少父消息事实的旧校验函数。验证命令精确重试、普通文本、元数据与系统来源、消息导出导入、分支、重开、历史索引与任务不可变性。无新持久字段、界面或凭据变动。
- 第 60 轮 47797578f 与上游一致。复测三条真实命令均正常完成，用户和助手两条消息完整。相同示例的缺省与显式用户正文均逐字持久化并经导入和分支重放，系统上下文、MCP 应用与元数据仍返回原存储错误。公开路由重复操作两次只产生一次命令效果。实际本地流式模型请求收到用户原文，助手正常停止。两项新增场景、输入不可变性及历史与归档 23 项、命令和工具进度等 44 项（含两项复测）通过，后端类型、文档、架构索引通过。再让本地服务流式返回同一示例，助手文本落库仍触发 InlineBase64InPartError，终态为 error 且文本为空，转下一轮。

## 第六十二轮 Recall 与计划：流式助手原文的落库和重放

- 延续总 Recall、50、60、61 轮。核对 AGENTS、02-data、用户输入、工具产出与附件规范，检索所有 InlineBase64InPartError、普通分片持久化、Message 文本和推理分片定义、SessionProcessor 流式增量、收尾和中止、模型输出及重放、复制来源、检索脱敏、SessionHarnessDriver 与本地流式服务调用。无委托。工具文件、请求参数、元数据、系统上下文仍分别走既定规则。
- 实测经过完整 user_turn，第一条服务请求确有原始代码，流式开启，普通回复可结束。令隔离本地服务在三块中返回相同的源码示例，增量含完整 data 网址，落盘抛 InlineBase64InPartError，助手结束为 error 和空字符串。流式调用已有实际响应，重复执行不能解决。读写、结束、取消与重启经共同校验；Task、Mission、Session、子代理复用同一存储，未发现调度或授权错误。上轮只区分用户输入，未区分助手文本流与二进制结果。旧导入测试将助手正文的一行字面量当成损坏。
- 方案只在明确的助手普通响应流和助手推理文本字段保留原样字面量，控制内容及上下文、额外字段、文件与工具结果沿用现有严格检查。共用同一存储规则，保持模型和消息同源。扩展真实本地流式协议回归，验证分块、结算、重开、归档、分支、模型重放和无效上下文字段。无新消息、界面、存储格式、权限、外部模型或凭据改动。
- 复测原分块输入，实际本地流式请求一次，助手明确 stop，完整示例在数据库、导入、分支及重新构建的模型消息中一致。助手元数据和系统上下文的违规载荷均返回指定分片错误。复用本地协议服务的分块回归、消息归档 12 项，压缩、工具、进度 33 项；整理分块生成器及增加第二类文本分片后前 12 项复验，另通过实际读文件后继续回复的多步工具回合。后端类型、两项文档检查通过。模型验证以受控本地流式协议和实际 Harness 为边界，未连接外部供应商。

## 第六十三轮 Recall 与计划：流式正文和推理在结束时丢失尾部字符

- 延续总 Recall 与 62 轮。已读数据、任务控制面和插件契约，全仓核对 trimEnd、experimental.text.complete、reasoningDeltaHasSemanticContent、SessionProcessor、增量与分片写入、重试、模型重放、归档、分支、受控服务及相关检查。独立执行。普通会话、任务、使命和子代理经 SessionLoop 共享处理器，压缩和权限续轮也直接使用它。重试按物理尝试持有分片，留存与移除仍遵循原有归属；本问题来自每次调用局部的收尾，和项目隔离、串并行调度无关。
- 真实隔离本地流式服务返回分块正文及推理。正文尾部的制表符、空格与两对回车换行、推理尾部的制表符、空格与换行在数据库重开、导入、分支和下一次实际请求里均已丢失。上轮只修复校验，普通结束、工具批次和剩余推理在五处自行 trimEnd，异常正文收尾却保留原文。增量与持久消息因此不同。已丢字符无法从旧快照推断。
- 方案删除五处裁剪，共用正文和推理结束时间与写入逻辑，保留活动所属信号、取消后的最终落库、显式正文完成插件和语义心跳边界。用已有受控服务直接发送协议分块，在本地请求、落库、重开、导入、分支、真正的下一轮请求上检查原文，并回归取消、重试和工具。无需界面、存储迁移、外部凭据或发布。
- 同一服务复测，正文与推理分别完整保留尾部字符，数据库、导入、分支和下一轮模型请求逐字符一致。原文与受控服务共 12 项通过。首次处理器回归 22 项通过，1 项仍要求移除模型单独发出的空格。已按真实输出修改该预期并保留语义活动计数，连同中途恢复、取消和重试共 27 项通过。后端类型、文档和架构索引通过。独立验证另一条 Responses 协议路径暴露交错正文丢失，转入下一轮。

## 第六十四轮 Recall 与计划：交错正文按提供方编号分别收尾

- 延续总 Recall、62 和 63 轮。复查数据与控制面、06-provider、原生响应引用和压缩阶段记录，全仓检索 currentTextStreamID、reasoningMap、reasoningDeltaBuf、开始及结束事件、流式写入与订阅、处理器调用点、重复编号、草稿延迟发布、撤销和重试测试。已核对本地安装的 OpenAI Responses 适配器，按每个输出项独立发出带编号的事件。独立执行，无外部调用。
- 本地 /v1/responses 真实 user_turn 以 A、B 顺序打开两段并各发首块，再按 B、A 顺序发尾块和结束。实际 stop，但 A 在数据库重开、导入和分支均只剩开始时的空串且没有结束时间，下一轮实际请求也是空串。63 轮已保留字符，却只有一个活动正文指针。B 覆盖 A，随后 A 的增量与结束被判为不匹配。推理使用普通对象，成员判断会把继承的名字当已有分片，缓冲逐项反查；正文结束还会清空所有草稿的待写标记。
- 计划按消息处理调用隔离正文与推理，分别用编号索引，统一开始、增量和结束中相同的数据流。只投递待更新的分片，单个结束只等待所属写入、移除自身标记，整轮取消、工具前收尾、重试及终态仍须汇合活动写入。保留插件、工具锁、重复开始拒绝、事件计数、语义心跳和消息顺序，删除冗余查找和清理。普通会话、Task、Mission 及子代理、压缩与续权共享该处理器；串行重试按照尝试归属清理，项目与并发调用不共享分片表。另查已有因果消息保留尝试的语义，避免混入通用处理。聚焦验证交错与反序收尾、重名、取消、草稿、重试、重开和模型重放。无持久格式、界面、发布和授权改动。
- 修复前新增的正常与取消两例均失败。修改后同一实际 Responses 交换先后收尾，数据库重开、导入与分支内两项内容及各自编号、结束时间均齐全。使用分支实际再发一次请求，两个 assistant 项按开始顺序逐字符一致。两项交错测试还验证重复开始、同编号推理、元数据和另一项的中间写入。处理器、归档与多步 Task 共 42 项、221 个断言通过，类型、文档、架构索引通过。处理器净减 42 行。继续让推理增量订阅者延迟返回，复现后到增量需等待结束才能发出的独立问题。

## 第六十五轮 Recall 与计划：慢订阅下推理增量失去后续发布

- 延续总 Recall 和 63、64 轮。核对 task-control-plane 的传输与语义活动边界、消息分片事件、Bus 发布与订阅、HarnessDriver、协议桥、订阅传输、处理器重试及关闭、相关测试，全仓检索 reasoning_delta、reasoningDeltaHasSemanticContent 和异步写入调度。无委托。Session、Task、Mission 及子代理共用主写入器，压缩、权限续轮经相同入口，辅助模型不写此分片。项目、会话和每次调用已有独立缓冲。正常结束与取消需等待发布，重试必须先回收旧尝试，重开读取的是最后存下的分片。
- 隔离实际流式请求先发 early，增量订阅者处理 650 毫秒时发送 -latest 并等待，服务保留连接 2400 毫秒仍只见第一条。发送结束后才收到第二条并完整落库。定时操作运行时到达的推理进入缓冲，原操作结束时未检查新工作。正文和工具草稿有另一套定时器，已对这个情况重排。多段推理逐条等待时还可能把后到文本当作先一批增量的累计值。
- 方案统一处理器内部两处定时与在途等待，保持独立队列、200 毫秒节奏、原有异常策略及取消信号；推理批次一次取齐增量和对应的累计文本。通过慢订阅、交错更新和实际请求在服务结束前检查后到增量，并验证取消、工具和重试。无存储、接口、权限、外部供应商、界面与发布变更。
- 新增的双推理流测试先在旧实现复现，第一批中增量 other 的累计值已经是 other-later，第二批两条未能在流中抵达。修复后订阅者在服务结束前收到 early 和 -latest，累计值分别为 early 和 early-latest，结束落库完整。双流回归、慢工具输入、取消、重试、归档、多步任务共 43 项、223 个断言通过，后端类型与两项文档检查通过。另复现只有分隔字符的增量会被完全丢弃，下一轮按 07-panel-reactivity 的分片与累计值契约处理。

## 第六十六轮 Recall 与计划：按增量拼接时保留独立的推理分隔符

- 延续总 Recall 和 63 至 65 轮。核对 07-panel-reactivity、02-data 与 task-control-plane 中增量、累计值、语义活动的不同职责，全仓检索 reasoning_delta、message.part.delta、PartDelta、agent_thought_chunk、推理心跳检查和处理器各收尾点。Agent Client Protocol（ACP，智能体客户端协议）连接直接传递 delta，实时会话使用 value。无委托。共享范围包括 Session、Task 和 Mission 的模型步骤、子代理、压缩与权限续轮；各调用、项目、重试不共享增量进度。工具和正文有独立的消息语义。无需界面、持久格式、授权或发布改动。
- 实际本地流先返回 early，间隔 670 毫秒把换行、空方括号、空格和制表符隔成独立批，再发 -latest。前两轮修复让累计值和库内终态完整，但实际 delta 只有 early 与 -latest，逐段拼接永久缺字。原因是定时清空缓冲后才检测有没有语义内容，另一段结束也会清空所有缓冲。
- 方案每段仅存首次待发的字符位置，直接从已累积的原文切片。单纯分隔符不启动周期发布、不更新语义计时。新有效字符或自身收尾时带出原文，其他分片不能夺走该位置。定时器只响应新增工作，与在途发布串行，重试回收旧位置，取消和正常结束发布最终片段。验证跨段结束、流中增量拼接、末尾字符、实际慢订阅、重试取消与纯框架字符的语义超时。
- 独立分隔批、其他推理结束、自身尾部回车换行在旧回归中分别缺字。修复后第一条仍为 early，第二条带出全部分隔符与 -latest，末尾也可逐段还原。重跑原本地服务，分隔符独立抵达时保留上一条进度，下一条 delta 与累计值完整；慢订阅仍在真实服务结束前追上。六个文件 58 项、261 个断言通过，含持续方括号帧按期超时。首次类型检查发现空数组被推断为 never，改用现有消息事件参数类型后类型检查与两项文档检查通过。

## 第六十七轮 Recall 与计划：任务根重试保留的分片没有收尾

- 延续总 Recall 及 63 至 66 轮。核对任务控制面与数据架构、SessionLoop、入口激活租约和写入校验、Session.isTaskRootCausalMessage、updatePartImpl、MessageStore、withLLMActivity.beforeRetry、SessionProcessor 的各路径、任务与工具恢复、重试及多项目流式前缀测试。全仓检索相关定义、调用、因果消息保留与旧回滚决策。独立执行。项目和每个物理调用隔离；主循环、压缩、权限续轮、Task、Mission 及其子代理均复用同一处理器，依据消息实际归属决定保留，不按角色名分流。
- 隔离本地流式服务、实际 Task 创建记录与激活租约。收到第一段正文后断开该测试连接，下一次请求正常 stop。订阅到的原文含制表符和空格，数据库重开却是空串且缺结束时间，成功的第二次回复完整。实际普通会话作相同对照，只保留完整重试回复，符合草稿回滚。之前禁止删除已被引用的助手分片，但在保留前取消定时写入、清掉增量并丢弃活动引用，留下开始时或上次定时写入的旧值。当前任务激活仍持有写入权，助手完成前允许原正文与推理更新。任务引用禁止删除，激活失效不得绕过校验。
- 计划收拢物理尝试的收尾与清理。保留历史时在重试前结清原分片，保留真实中断内容和结束时间，不伪造模型结束事件。普通重试仍丢弃失败尝试，已有工具执行时维持原有禁止重放与最终落库路径。复用现有任务激活夹具，验证同编号复用、推理与正文、终态、重开及普通重试；回归取消、工具、激活释放、并行项目和断线场景。历史上已丢失的内容不可推断，无需修改存储格式、界面、外部模型、权限或发布。
- 新增任务回归先在旧代码确认，第二次物理调用开始时两个旧分片均为空且无结束时间，修复后两个分片在后续请求前已完整结算，同一流编号可重新使用。原本地断线实测 Task 两次请求，丢失的首段（包括尾部制表符与空格）与第二段均有各自结束时间，重开一致；普通对照仍只存成功回复。真实重试、取消、已执行工具、已释放租约、双项目和多步任务 21 项、100 个断言通过，后端类型和两项文档检查通过。重跑交错 Responses、导入、分支发出的第二次真实请求也逐字符匹配。63 至 67 轮处理器合计净减 83 行。上述协议服务均为本地独立进程，未使用外部模型或用户凭据。

## 第六十八轮 Recall 与计划：工具调用编号必须与载体对象的成员独立

- 延续总 Recall 和 64 轮。已核对扩展与模型协议、消息和工具分片、处理器及工具锁、执行进度和截止时间、工具结果事实与重新投影、受控服务和多步检查。全仓检索 toolcalls、partFromToolCall、priorToolPart、preserveSelfCommittedToolPart、受控服务的调用方和旧编号。无委托。会话、任务、使命、子代理、权限延续和批处理共享每个处理器内的索引，持久层按消息及调用编号定位。现有锁、重复调用记录和持久投影已用 Map，活动工具分片使用普通对象。无证据说明恢复或项目调度出错。
- 本地真实流式 user_turn 请求 read 读取隔离目录的实际文件，服务给出字符串调用编号 constructor。处理器从对象继承成员中误取同名值，首次 tool-input-start 进入 preserveSelfCommittedToolPart 时对不存在的 state 取 status，收到 UnknownError，只有一次请求。64 轮只改了正文和推理。另有两处在 priorToolPart 之前重复查询同一索引。
- 方案将活动工具分片移到已有 Map 用法，统一查询和删除，去除两次重复读取。保持真实编号、执行锁、权限、重复投递、工具结果、取消和重放契约，不引入保留字名单或改写编号。扩展现有真实多步读文件检查，核对存下的调用编号、完成状态、文件内容及第二步模型输入。无需界面、持久格式、外部模型、凭据及发布变更。
- 验收补查：独立真实服务完成两次请求，工具及回执编号和内容正确。异步多步检查已运行 9 个断言但清理超时，另一个并行运行的任务跟踪检查超过 30 秒。检查器在释放第二次请求前做断言，异常时释放与异步提交归还可能互等。已核对事件协议、SessionHarnessDriver 的 wake 订阅、忙状态、服务生命周期和检查器，先让实际请求正常结算再断言载荷，独立复测。若仍异常继续核对调度和各入口。
- 将释放放在断言之前后，测试 7 秒内完成流并明确报出检查失败。实际收到的 messages 在首个嵌套匹配后变为 {}。本机 Bun 1.4.3 独立命令重现，toMatchObject 配合 arrayContaining 直接改写输入的 messages 字段。后续读取看不到子目录规则，旧检查顺序还阻塞了请求释放。改为直接提取第二次请求里的工具消息，对编号和两项内容分别做正向断言；63 轮同类请求断言用副本，保留原始记录。原事件退出和忙状态断言照常执行。
- 原实际请求复测返回 read completed，下一轮工具结果的 tool_call_id 仍为 constructor 且包含原文件内容，模型 stop。子目录版本也经实际模型流复核。按顺序复跑多步异步会话、6 文件处理器及恢复、分支模型回放，共 40 项 172 个断言通过，沿用原有超时。任务跟踪同一用例本次通过，先前单次超时的精确耗时原因未知。生产变更后的后端类型、文档和架构索引通过，最终检查还包括提交推送钩子。本轮处理器净减 9 行。

## 第六十九轮 Recall 与计划：重复投递一个工具调用触发多次执行

- 延续总 Recall 和 68 轮。核对 AGENTS、02-data、06-provider、任务控制面、本地已安装的兼容流和 Responses 适配器、活动与工具管线、分片请求和终态、重复调用提示与自提交工具的既有决策。全仓搜索 activeToolParts、pendingBatchToolCalls、streamSettledToolCallIDs、speculativeStepExecutions、executeCollectedToolCalls、reconcileToolRequestFact、重复投递、重试、并发工具与写入前后钩子。无委托。未触及产品界面或外部服务。
- 实际本地流式 user_turn 对照。兼容流中两个不同位置的调用由适配器分配不同编号，属于两个独立执行。Responses 中同一输出项、位置、call_id、参数的 done 重发一次，read 的真实前后钩子各从一次变成三次，数据库重开和后续模型请求始终只有一个完成结果。持久层区分消息与调用编号且拒绝冲突，但通过校验后无条件入队。后一个预读覆盖前一个，批次再为第二份请求执行。串行变更也存在重放风险。这和模型以不同编号重试同一工具的提示策略不同。
- 计划在不可变请求核对之后以调用编号维护唯一的待执行批次，流内终态直接移出队列。阻止同一已接纳调用重复启动预读或进入串行执行，已完成和失败的调用按持久事实处理，保留同编号不同输入的明确冲突。正常任务、使命、会话及子代理、压缩与权限续轮共用处理器。批次限当前物理尝试，失败回滚后清空，重试和不同项目不共享。保留执行锁、真实工具结果、工具权限、终止与工具执行后的恢复合同。复测实际请求、读写次数、不同编号、回执、冲突、取消与重试。无新配置、存储格式、发布或模型凭据。
- 已用独立写入对照确认，旧实现在同一编号重复完成时 write 两次。真实 read 修复后 3→1，write 2→1，重开及后续请求的单个结果完整。变更 offset 的重发仍经原有 HostProcessingFaultError 报出输入冲突。原新增追加测试从 first、first 修成 first、second，随后 7 文件中 76 通过 3 失败，分别是该测试偶现 second、first 和两项 30 秒超时。复查 bindToolExecutionMode 及 ToolPipeline，测试用的自定义追加工具没有声明写入串行模式，按默认普通并行执行。按实际文件写入契约声明 serialized 后复验，不改变生产调度。
- 串行声明后原组 79 项加自提交重放 1 项全部通过，共 430 个断言；两个先前超时项原时限复测通过，首次超时精确原因未知。生产代码的后端类型、文档与架构索引通过。后续独立探测在两段参数之间重发开始事件，发现实时草稿被置空，另轮处理。

## 第七十轮 Recall 与计划：重发参数开始帧清空正在显示的输入

- 延续总 Recall、64、68、69 轮。已读任务控制面、06-provider、07-panel-reactivity、当前流式库声明、llm/api、LLM.prepare、Processor、工具索引与锁、MCP App 生命周期、Bus、单独文本收集与诊断计数。全仓搜索 tool-input-start、tool-input-delta、tool-input-end、inputTextDelta、chunkHeartbeatKind、createLLMStreamObservation、collectLLMText 及手写流和测试。未委托。生产主循环及辅助模型读取 SDK（Software Development Kit，软件开发工具包）的文本事件流，参数开始和增量使用 id 和 delta；另一套工具草稿字段属于 SDK 的界面消息流，实际生产入口没有这种转换。正式 tool-call 和结果仍以 toolCallId 标识。MCP 应用控制器已有逐编号缓存。
- 真实本地 Responses 同一项参数前后两块之间重发 added，实际快照从空到文件路径前半，再回到空，最后只剩路径后半；最终通过完整请求仍能读文件。已有编号仍重建 pending，造成参数丢失并错误更新语义进度。前一轮只收拢完整调用，草稿、活动判断和计数器仍多处自行选择字段。复查 Task、Mission、Session、子代理、压缩、权限续轮、辅助收集、正常关闭、取消、重试与重开。草稿由物理调用和项目独立持有，重试丢弃，已落库请求和结果另由既有不可变合同核对。
- 方案在同一工具锁内只为新编号建立草稿和开始生命周期，重复开始按现有 duplicate_start 记录，完整调用仍核对真实输入。删除三处界面流字段旁路和类型绕行，按生产类型修正手写事件，保留数据完整性校验及进度规则。验证重复开始、并发草稿、诊断与心跳、取消、重试、原生扩展和真实流。无界面测试、外部模型、凭据、持久化格式及发布变更。
- 复现的参数开始重发、取消、诊断三项在修改前均失败。原本地服务重跑，草稿长度从 0 到 18 再到完整的 141 个字符，执行前后各一条真实事件，落库和重开结果完整。处理器、重试、活动和诊断 46 项，原生扩展过期身份 2 项，合计 154 个断言通过。后端类型和两项文档检查通过。下轮调查逐调用读回整条消息的开销。

## 第七十一轮 Recall 与计划：精确查询一个调用却读取整条历史

- 延续总 Recall、69、70 轮。复查数据和工具的现行合同、12 月 MessageStore 批量投影记录、工具请求唯一索引、单个与批量投影、权限结果引用、排序、会话恢复及分支。全仓核对 persistedToolPart、priorToolPart、MessageStore.parts/part/get、loadedPart、projectToolPartInTransaction、ToolPartRequestTable 和同义查询。独立执行。普通与任务、使命、子代理、压缩和权限续轮共享处理器；工具调用按所在消息和提供方编号唯一，重开按持久事实读取。已完成工具可能从权限回执投影，不能只返回请求行或增加缓存。
- 本地真实流式 user_turn 在一轮请求中对 12 个独立文件各发起一次 read。后续请求包含 12 项正确结果，重开后 12 项完成。观测 MessageStore.parts 的真实返回值与调用位置，处理器的逐编号查询命中该全量读取 24 次，累计返回 234 个分片，工具输出累计 411142 字符。每次按编号查找都要解码、排序、组装所有既有结果，随同消息调用数增长形成二次开销。历史批读修正解决了单次读取内部的多次查询，未消除调用方重复全量读取。
- 方案直接按消息与调用编号走现有唯一索引并限定会话，沿用单项投影，归并单项、批量和活动结果里重复的次序构造。全量收尾、故障核验和回滚仍需核对集合，本轮不改其语义。验证直接查询与原查询、导入、副本、分支、活动和结果状态的一致性；重复同一 12 文件的模型调用，对照实际读取量和 SQLite 执行计划。无新索引、数据库结构与迁移、缓存、界面或外部写入。
- 原实际模型流复测：24 次按编号查找得到 12 条目标记录，读取目标时无其他工具正文，重开数据库后与 12 项完整结果的身份、顺序和正文逐项相符。SQLite 查询计划走 message 主键及 tool_part_request_call_idx 的两个字段。首次独立进程计时受负载影响，未据此推断性能。改在同进程的同一已结算消息上预热并交替执行 9 轮，每轮逐项验收 12 个调用，中位数为原全量投影 43.65 毫秒、精确查询 13.28 毫秒，仅代表该样本的查询时间。工具重放、处理器与重试 49 项，混合批量投影 1 项，通过 277 个断言。后端类型与两项文档检查通过。另两次终态检查仍读回全部 29 个分片和 74752 个工具正文字符，留待专项核对。

## 第七十二轮 Recall 与计划：收尾时只查询待结算调用

- 延续总 Recall、67、69 至 71 轮。已复查 02-data 与 task-control-plane、工具请求和唯一结果索引、进度及权限回执投影、消息写入、丢失工具分片的错误、异常收尾和恢复后的最终核对。全仓检索 openToolParts、failOpenToolParts、convergeOpenToolParts、ProcessorLostPartsError、ToolPartOutcomeTable 及同义的左连接、当前动作、恢复和失败测试。无委托。普通 Session、任务、使命、子代理、压缩和授权续轮共用同一处理器，受消息和会话身份限定。并行结果由持久事实判定。重试先区分是否已执行，未验证输入只是实时草稿，重开依靠请求和结果，不从进程内活动表推断终态。
- 71 轮 12 文件真实请求的结果已经齐全。两次正常收尾为查找尚未结束的工具，仍完整投影 29 个分片、74752 个结果字符。若发现遗留请求还会为同一个错误立即再读一次整个集合。已验证完整调用以 tool_part_request 入库，tool_part_outcome 对请求唯一；现行投影仅在缺少结果时将调用视为 running，pending 从不写入该表。既有权限恢复和最终错误核对必须继续处理实际未完成的请求。
- 方案由持久层按会话和消息精确获取没有结果的请求，使用同一批量投影读取最新进度并保持排序。在同一读事务获得一致视图，异常收尾仍逐一尝试成功结果恢复、失败结算和真实结果回读核对。正常遗留检查与处理复用同一组请求。验证混合结果、进度、缺失结果、主动停止和重试、多步工具与真实批量调用。不改运行时权限、持久格式、界面、发布或外部凭据。
- 2026-12-15 复测。混合场景先持久化两条运行中和一条完成请求，首项再追加两次进度。实际收尾只针对两条运行中请求按原次序返回 ProcessorLostPartsError 并持久化对应失败，保留首项最新进度和中间已完成项的原文。原 12 文件真实流式请求两次收尾均返回零项，执行计划使用消息和结果索引，重开后 12 个结果与顺序一致，下一轮 12 个回执均匹配。8 文件 73 项、374 个断言通过，含取消、重试、多步、失败进度、权限成功回执恢复。后端类型、文档及架构索引通过。

## 第七十三轮 Recall 与计划：权限恢复只取目标调用和所属消息

- 2026-12-15 延续总 Recall 与 71、72 轮。已核对 02-data、security-permission、任务控制面、扩展与故障恢复记录、SessionLoop、Mission process-recovery、权限审核与退休、MessageStore、Panel 工具、权限所有权与真实流式测试。全仓检索 permissionInvocation、resumeExactContinuation、resumePermissionContinuation、approvedMessageContinuations、MessageStore.get/part/toolPartByCall、getInfo、requirePanelToolIdentity、调用者消息及对应测试。独立执行。第 72 轮已推送，当前分支与远端 fe7ed6143 一致，保留已有 171 个删除和未跟踪文件。
- 隔离项目同一助手消息批准并实际读取六次文件，一次已结算，五份成功回执待落库。关闭重开数据库，按真实 SessionLoop 恢复后再重放。读取各执行一次，下一轮实际本地流有六个回执。权限入口为匹配单个调用却整条读回助手消息 8 次，合计 56 个分片、45287 个输出字符。另有 7 次枚举返回合计 36 个审批项，后续单独查明。Panel 多个控制操作也为当前调用身份整条读取，调用者只需父消息编号时重复读取。前轮精确查询只接在执行器内。
- 计划抽取无分片的消息信息读取，按原 sessionID、messageID 校验，在一致事务里结合现有按调用编号的投影；权限恢复和 Panel 身份核验共用。保留角色、项目、工具名及原错误、锁、回执与完整上下文来源。普通、任务、使命、子代理均保留原分派；重试、并行及接管后重新读当前事实，不做跨请求缓存；用户附件仍读取完整原消息。验证已完成与尚待审批并存、重启和并发、已释放所有者、项目隔离、Panel 调用及六项真实恢复对照。不涉及界面、迁移、外部凭据或发布。
- 复测六项批准、重开、恢复和再次核对，8 次精确查询均匹配原消息和调用编号，期间全消息分片读取从 8 次降为 0。各文件实际执行一次，待恢复数 6→0，下一轮真实请求为流式且含 6 个工具结果。Panel 唤醒两处复用同次读取的父消息身份，删除重复检查。权限恢复、退休、所有者释放与并发共 35 项，Panel 建立、重放及终态 9 项，共 268 个断言通过。后端类型与两项文档检查通过。

## 第七十四轮 Recall 与计划：审批恢复逐项重复核验同一批已处理请求

- 2026-12-15 延续总 Recall、73 轮。已读 security-permission、02-data、12 月权限恢复抽取及所有者释放窗口记录，全仓检索 approvedMessageContinuations、resumeExactContinuation、retireMessageContinuations、resumeApprovedContinuations、requestedRows、continuationReady、readPermissionRequestFacts、任务授权来源与精确执行回执。内部枚举在生产中只有恢复循环消费，其他调用均在权限测试。单一账本读取器已经验证请求、源授权、决策、执行、结果、退休。无委托。
- 同一六次受控审批，实际代理 SQLite 的 prepare 计数且所有读写走原库。只在枚举候选期间就有 193 次账本查询、72 次执行结果查询，七次枚举合计返回 36 项，循环选出五个同消息的其他候选。每轮先完整收集再找首个未处理请求，核验完的事实又重新查开始、结果和请求。调用数量增加会放大查询。相同消息内按收到请求的顺序处理，已处理编号属于本次恢复；不能缓存提前查到的授权跨越异步执行。
- 方案把内部枚举改为逐项读取，先略过已处理编号，取用时才核对当前账本。复用同一次完整事实中的批准、执行与终态，只在真实外部任务场景查询仍在执行的协议任务。当前批次处理后复查新增批准，释放所有者后再查，保留跨进程占用、项目与消息隔离、出错分项处理和 Mission 单独恢复。迭代器只持有不可变请求行，不跨异步持有数据库事务。同步修正枚举检查及过时的空集合断言，验证执行次数、授权时间、回执、并发和释放窗口。无持久格式、凭据、外部协议、界面和发布变更。
- 相同六个实际批准请求，恢复再重放后各执行一次，唯一流式请求带全六项结果。相同计数条件下，枚举候选的账本 SELECT 从 193 到 8 次、执行结果 SELECT 从 72 到 5 次，实际消费五个同消息的其他调用。测试还覆盖枚举过程中到达的审批、释放窗口、跨进程占用与真实启动、权限状态和来源、投影恢复、旧账本校验。5 文件 40 项、账本 9 项、权限恢复与委派入口 2 项共 272 个断言通过。类型及两项文档检查通过。仅变更内部消费接口，固定空集合和无调用检查按仓库要求改为实际决策、退休身份、成功回执和明确错误。下轮处理已复现的不同项目待审批列表混列。

## 第七十五轮 Recall 与计划：待审批列表混入其他项目

- 2026-12-15 延续总 Recall、73 和 74 轮。已读 02-data、security-permission、项目路由、会话投影、服务端权限列表与回复、客户端及命令行与频道调用、9 月权限传输和 12 月待办查询记录。全仓检索 PermissionAuthority.list/pendingForTask/getRequest、requestedRows、openContinuationRequestedRows、pendingRequestedRows、pendingPermissionsForConversation、权限客户端和对应测试。无委托。先前的决策索引预筛解决历史全量核验，三个读取器复制项目条件与请求去重，所有入口的项目参数仍可选。列表直接调用时缺少条件；会话客户端再按编号筛选会掩盖混列。回复、历史和已批准恢复另有所有权检查，未发现跨项目执行证据。
- 隔离的两个独立 Git 项目各产生一条真实等待授权的写入请求。第一次探测错误地在活动实例回调内释放实例，按已有夹具改为回调外释放并修正临时脚本后复验。关闭重开数据库，两个项目各自的历史只有本项目请求，但各自在进程内和通过真实 GET /permission 都返回两个项目的请求。项目不同、请求和编号不同、服务响应均为 200。未对用户项目、凭据或远端服务进行操作。
- 方案收拢三个候选查询，项目身份必填，保留消息和任务筛选、持久请求次序、重复记录去重、决策索引与完整账本校验。待审批列表与任务视图显式用当前项目，恢复按调用项目，消息退休仍按实际归属。核对普通、任务、使命、跨项目、并发、终态和恢复。将既有实际客户端测试扩展至两个项目，验证运行中、实例释放和数据库重开后的每份请求及协议投影。更新架构归属说明，无格式、迁移、外部凭据、界面及发布变更。
- 原服务路由检查在修改前实收另一项目的请求。修改后两个独立项目在运行时及关闭实例和数据库后均精确返回各自请求，两个待执行都返回 PermissionPausedError，客户端、历史与会话协议一致。7 文件 45 项、276 个断言以及后端类型、文档、架构检查通过。继续核对授权撤销和过期，发现两个独立项目中的临时授权归属和重复结算问题，下一轮修复。

## 第七十六轮 Recall 与计划：按项目结束授权，保留首次结论

- 2026-12-15 延续总 Recall、74 和 75 轮。已读 security-permission、02-data、权限账本完整性、项目删除、服务器错误与权限路由、命令行和客户端、权限双模式测试。全仓查找 grant_created、activeGrant、permissionRequestOwnerBelongsToProject、revoke、expire、过期事件及同源判断。未委托。保存的授权由 requested 记录归属，撤销与过期通过 source_event_id 关联；历史与项目删除已按项目筛选，撤销和单项过期却各自只按授权编号查找。二者都在写事务中校验来源，但没有检查此前的终态。正常调用还重复读取一次同一组终态。
- 两个隔离测试项目用本地样例执行建立一个真实授权，不联网读取、不使用用户授权或凭据。重开后在另一项目走服务端撤销检查，原实现返回 200，授权所属项目的有效记录由 1 变成 0。再重复提交两次后，重开仍有三条撤销。上轮仅修复待办查询。命令行、客户端和服务路由共用该入口，普通会话、Task 与 Mission 的后续授权捕获共用账本。项目删除在已持有的写事务按指定项目执行批量过期，保持原归属。
- 方案合并两种单项终止写入，按真实项目所有者查询，沿用公开的 404 NotFoundError。当前授权捕获与终止共用完整账本的来源及终态校验，重复、并发及重启后的后到请求复用最早事实，保留原操作者与原因。历史数据不改写。验证多项目、过期与撤销交错、重开、重新请求及删除后的授权。无新增表、迁移、界面、外部写入和发布。
- 修复前新增的两项聚焦验证均失败。修复后 19 项测试、101 条断言通过，含授权重获、迁移、项目删除、撤销与过期交错及重启。隔离服务复核另一项目收到 404 NotFoundError，原项目仍有 1 条有效授权；原项目同时提交两次均收到 200 true，追加过期并重开数据库后只有首次撤销作为授权终态。后端类型、文档、架构索引与差异检查通过。

## 第七十七轮 Recall 与计划：回复与失效沿同一项目查询请求

- 2026-12-15 延续总 Recall 和 75–76 轮。核对 security-permission、02-data、12 月 HarnessPort 统一协议、权限完整性、错误映射、任务交互与记忆重放。全仓检索 getRequest、pendingRequest、settleStale、replyValidated、replyUser、permission_reply、请求归属和失效事件。未委托。两个独立项目各创建一个待批写操作，释放运行时、关闭数据库再重开。服务实测回复另一项目编号及未知编号均为 500 UnknownError。内部 settleStale 在第二个项目成功终止第一个项目的请求，原项目历史为 stale、requested，待办清空。前者是公开入口，后者全仓仅有测试直接使用，未发现从外部调用后者的路径。
- 75 轮已限制列表。按编号查找仍先加载全局记录，路由在查不到当前目标时绕过会话端口直接写回复。内部写入虽拦截归属冲突，却产生与声明的 404 不同的错误。失效处理从全局待办和结论分支分别多次加载，无归属限制。会话端口需继续核对同项目跨会话归属，Task 与 Mission 使用任务交互当前项目校验，直接内部写入须保留 request_owner_conflict 完整性证据。取消、删除、重启恢复通过其他显式归属路径，保留终态竞争的唯一决策槽和原始事件。
- 方案复用按项目筛选的请求查询和完整账本校验，路由、会话端口和失效处理共用必需请求语义，未知与其他项目在公开入口统一为 404。删除直接回复支路、重复回读和单独的全局待办查询。以双项目重开、同项目跨会话、并行决策、真实流式请求和任务投影复核。无外部提供方、界面、迁移或发布。另行核查未知执行结果的归并。
- 新增的真实服务回归在修复前收到 500，修复后 26 项、194 条断言通过。独立双项目复测其他项目与未知编号均为 404 NotFoundError，内部失效同样返回 NotFoundError，原项目仅保留 requested 直至本人处理，重复处理的事件编号一致。覆盖真实本地流式读取、跨会话审批、任务投影和交互记忆重试。后端类型、文档、架构索引和差异检查通过。并行任务调整的按显式会话所属项目读取列表保留在其独立提交。

## 第七十八轮 Recall 与计划：未知执行的人工结论归属与回执

- 2026-12-15 延续总 Recall、76 和 77 轮。已读 security-permission、02-data、执行所有者恢复 406、授权决策恢复 408、12 月权限快路径、权限表、租约、项目启动、控制所有者检查及测试。全仓检索 reconcileInterruptedAttempts、reconcileExecution、execution_reconciled、outcome_unknown、outcome_slot、appendEvent、appendEffectOutcome、LedgerEvent、权限重放与结果消费者。未委托。内部人工补记入口在仓内仅有测试直接调用。生产启动恢复按项目查找、验证原开始与物理进程、租约及任务，普通会话、Task、Mission 共享；仍在运行和持有协议任务的执行分别保持原有租约和交还语义。恢复负责判定未知，人工审计另走按执行编号全局查询，分开读取既有结论、写入，缺乏归属和原子性。
- 在隔离运行目录由真实子进程取得一次许可、向本地文件追加一次，返回无法序列化的整数后自然退出。另一个项目恢复 0，所属项目恢复 1，原始记录为 outcome_unknown。另一项目却可抢先记为失败，重开后读取其结论，原项目的实际文件与结论不符。独立重跑由本人先记成功，首次返回未通过 LedgerEvent 校验，同编号重复提交及重开后均能通过。原因是追加事件直接把插入参数断言成完整行，缺少库中保存的空列。
- 计划用唯一结果槽、项目所有者和完整账本定位来源，在同一立即事务内复用按写入顺序的首个补记或新增一条，始终返回实际入库行。保留现有历史。校验器规定补记只能引用未知结果，另占结果槽的分支不可达，删除该分支。两个真实失败写入点都有租约且都只记录 execution_failed，收口重复参数，消除虚假的未知或人工结论写入类型，保留失败落盘和租约释放的原子性。复核同项目串并行、另一项目、重开、真实失败与重放、协议任务交还和进程死亡恢复。无合成工具结果、外部调用、界面、结构变更及发布。
- 旧代码的跨项目回归收到了成功。改后 31 项、167 条断言通过，含协议任务归还、执行失败和原回执重放。独立真实子进程复测仍仅追加一次文件，另一项目在补记前后均为 NotFoundError。所属项目两次并发补记和重开后第三次补记均为同一编号、首位操作者及成功结论，三份回执均通过 LedgerEvent。持久历史中一条补记引用原未知结果。后端类型、文档、架构索引、租约所有者和差异检查通过。后续双调用复查发现先到的协议任务重试未感知租约交还，转第 79 轮。

## 第七十九轮 Recall 与计划：协议任务并发续接不能只等最终回执

- 2026-12-15 沿总 Recall 和 78 轮。已读 security-permission、task-control-plane、server-runtime-readiness、恢复 406、权限双模式、项目启动、会话删除与控制租约规范。全仓检索 authorizeAndExecute、callToolWithTaskRecovery、recordMcpTask、acquireEffectLease、abandonEffectLease、subscribeControlLeaseRelease、awaitExecutionSettlement、cancelPendingForSessions、SessionWakeHub、运行时存活检查和协议续接回归。未委托。工具表面、脚本、任务工具、投影扩展和交互应用汇入同一权限执行器。Task、Mission、Session 都可发起。客户端依据持久任务编号决定查询还是发起，退出时活动协议任务交还精确租约。普通失败提交终态，原进程死亡但任务存在由精确重试接手，跨进程和并行项目均依赖各自请求与尝试编号。删除与取消在审批竞争时必须等最终结果，不能接手协议任务。
- 原串行重试通过。隔离数据库中两个同时调用操作同一受控 MCP（Model Context Protocol，模型上下文协议）任务，先写任务，再接纳第二个调用，再让原调用交还。第二个调用耗时 11573 毫秒，恢复次数 0，报会话删除等待超时。账本保持 mcp_task_created、execution_started、allowed_once、requested。再次提交原请求立即恢复相同 taskId。原因是竞争失败后调用会话删除的等待器，执行最多千次仅查结果槽，忽略交还和进程退出。任务为受控协议数据，租约、进程和账本走实际后端。
- 方案用同一等待循环按调用目的核验结果或竞争原任务的租约。复用同进程提交后的租约释放通知，定时重读跨进程持久事实及原执行者生存证据，防止无通知的物理退出。保留原约十秒的等待预算和删除期限，普通调用超时明确归属。合并首次与恢复执行、失败、成功路径，删除递归重查和两个分支的任务终态判断。仅有授权、相同任务且原执行者明确交还或已死亡才能接手，删除只认最终结果。测试提前到达的并行重试、正常完成、串行重放、归还后重开及删除。无外部服务、数据格式、界面或发布变更。
- 复审执行提交点。首次和重试现在都只有带有效租约的一个成功调用点，completeExecution 的可选租约分支和未读取的 toolPartID 参数已无对应路径。成功、失败都使用相同的原事务核验与释放，统一由租约提供执行编号，移除可与租约分离的第二个编号。保留原结果序列化失败后只有开始记录的语义。
- 两个提前到达的重试在原实现的交还分支收到会话删除超时，同场完成分支通过。修复后两个分支都返回相同结果。独立单等待者的本地复查交还后 53 毫秒续接同一任务一次。两项目真实子进程主动交还和自然退出分别在 234、378 毫秒完成一次续接，重开仍返回原结果。首次子进程探测在测试数据写完前读取，改用临时文件写完后原子改名再完整复测。以上耗时仅为本次观测。
- 本地协议复核用官方开发包内存传输连接实际协议客户端和受控文件服务，经 MCP.callToolWithTaskRecovery 创建任务并在首次查询模拟连接中断。两个等待者和重放均读得同一文件内容。服务端方法序列为 tools/call、tasks/get、tasks/get、tasks/result，三个任务查询都是原编号，文件恰有一行。账本从一次开始到一次成功，有对应协议任务创建与状态事实。未联系外部服务。37 项、180 条断言通过，覆盖跨项目、物理执行者、租约、持久重放、删除期限和取消。后端类型、文档、架构索引、控制租约和差异检查通过。

## 第八十轮 Recall 与计划：并发等待和重放保留失败依据

- 2026-12-15 延续总 Recall 与第 79 轮。全仓核对 execution_failed、outcome_unknown、ExecutionAlreadySucceededError、重复执行错误、Permission 请求与历史路由、协议任务状态、toolFailureCauseFromUnknown、内联内容及提供方敏感字段脱敏、权限与数据架构和现有正向测试。未委托。隔离协议服务确认首次中断后远端报告 failed 或 cancelled，拿到执行权者知道具体状态和原因，另一等待者和重放只收到 already ended as execution_failed。每次只写入了一行，任务终态和失败原因已经入库。再以五个等待者和两次连续中断复测，确认同一任务可再次交还，工具仍只发一次。
- 原重放只取 event_type，把失败原因丢弃。Session、Task、Mission 普通执行、重试和重启沿同一结果槽；终态失败不进入启动续接，成功与未知结果有单独语义。受控取消或失败的协议状态保存在 status 事件，失败摘要保存在同一尝试的 reason。直接抛给发起调用方的原异常类型、堆栈和取消语义需保留，重放无原异常对象，不猜测类型。reason 可为空且历史文本可能含敏感内容。既有执行失败写入直接拼接错误名称及消息，不能直接扩大其展示范围。
- 方案沿已验证的请求和执行编号返回失败和已保存的原因。使用既有敏感字段与内联数据清理逻辑处理新增执行失败摘要及旧数据的错误重放。未知结果与成功重放保持原约束；人工补记、其他事件、存量数据、首次原错误和公开接口结构保持原样。新增同一调用的失败重放和脱敏断言，复核本地协议服务并发、失败、取消和重开。无用户凭据、外部网络、界面、迁移和发布。
- 首次回归在旧写入点复现带模拟字段的原始失败文本进入 reason。修复后 37 项、169 条断言通过，含原异常对象、确切脱敏文本、重复执行状态、提供方诊断和账本。隔离数据库写入一条旧格式的模拟失败事实，重开后展示执行编号、原失败依据与 token=<redacted>，原记录保留，重放执行计数为 0。受控协议服务复测 failed 和 cancelled，两个并发接收者及重开后的调用均读到各自原任务状态与实际原因，每个服务始终只有一次 tools/call。后端类型、文档、架构、控制租约及差异检查通过。

## 第八十一轮 Recall 与计划：取消等待执行权的调用

- 2026-12-15 延续总 Recall、79–80 轮。上游与本地 a7f916c76 一致，已有 171 项视频或产物差异及未跟踪属性文件保留。已查 security-permission、03-control、04-extensions、任务控制、0.1.60 的协议取消决策及恢复 406。全仓检索 authorizeAndExecute、withTaskToolInvocation、InvocationIdentity、acquireEffectLease、awaitExecutionSettlement、协议调用与中断、原始进程和会话删除、任务取消及测试。独自执行。协议客户端能收到调用者的 AbortSignal（取消信号），但权限执行器只收到身份与闭包。普通工具、投影、脚本桥接、交互应用均有此断点。Task、Mission 共用 Session 执行器。原交还修复只唤醒结果或所有权改变，不感知调用本身已取消。
- 隔离服务通过标准 MCP（Model Context Protocol，模型上下文协议）内存传输，先写一行，保持任务查询打开，第二个精确重试接纳后取消。400 毫秒后仍等待，释放原执行者后才退出，回调从 1 次增至 2 次。客户端挡住了这次协议查询，另一正常重试可以继续，但已取消者先获得了租约。重试等待和撤销整项审批属于不同权威，某个本地等待者退出不能终止其他调用者，也不能取消原始任务。删除只认终态和原有期限。另一个独立实验确认成功状态后的结果读取中断会记成永久失败，列为下一轮。
- 方案将原信号独立于持久身份贯穿各生产调用入口。执行前和等待时校验原信号，唤醒时清理订阅与计时器，晚到取消在恢复执行前归还已获得的租约。审批等待的持久结论仍由授权、取消与退役权威负责。验证取消后在原执行者未交还时即收到原原因、其他等待者与原始任务归属、交还、重开、删除与任务取消。无新增策略、迁移、外部连接、界面或发布。
- 验证扩大了本轮影响面。公开关停原用例在隔离服务 41532 上失败。17:09:07 UTC 出现真实 read 许可，关停写入 process-execution-interrupted，工具部件终态为 error，消息没有完成时间，账本只有 requested，原请求连接已断开。服务等待会话结束失败，清理阶段再等 77082 毫秒超时。记录 scope-final 后超过测试期限仍驻留，核对创建时间、完整命令、隔离目录、进程编号与失败记录后仅结束本次测试运行器。已复核 403、engine/writer、cancellation-scope、SessionPromptState、消息完成写入、Instance 释放、Task/Mission/Session 取消及权限终态。关停先通知所有实际所有者再等退出，消息完成且工具已有结果后才从真实取消来源结束 pending。原等待逻辑只被审批或实例释放唤醒，实例释放又等待提示请求退出，存在循环等待。旧等待逻辑在读取已决事实或发布错误时还会清掉其他同编号等待者。
- 计划补足同一调用信号到审批等待的链路。注册当前调用的等待者，审批就绪后统一由原账本解析结论，取消或发布失败只移除自己，保留同一请求的兄弟等待者。暂停与关停保持原权威，不写合成决策。补充同一请求多等待者的局部取消测试，复跑公开关停、重启晚回复、任务取消与删除。
- 原组复测时公开关停已通过，独立服务停止耗时 242 毫秒。工具中断、消息完成和 process.shutdown 取消结论在重开及原编号晚回复后保持一致。另有两个问题。其一，我拆分通知函数时把目录读取移到了发布之后，冷释放回归报 closing instance cache lease。复核 Instance 释放和 lifecycle hook 的显式项目目录合同后，改回在首个异步点前捕获已有目录传递给通知。其二，另一项服务验证初始化时，已枚举的 dist-vite 临时产物在读取前消失。已核对默认目录与冻结逻辑，保持原服务和原测试，待本机并行构建完成后复跑，不改界面或跳过检查。
- 复测结果。原组 42 项、扩展与脚本等 11 项，共 53 项 503 条断言通过。真实协议调用直接入口和任务包装分别约 4 和 5 毫秒返回取消原因，原调用尚未交还，回调仍只有一次，正常接手者随后取到同一文件回执。独立关停、原整组关停、冷释放及跨页 67 条任务权限均通过。check:permission-modes 完整检查通过，断开重启后工具实际调用 1 次，查询 2 次，结果 durable-task。后端类型、文档、架构索引、控制租约与差异检查通过。

## 第八十二轮 Recall 与计划：统一协议任务的完成、结果与校验

- 2026-12-15 延续总 Recall、79–81 轮。已核对 security-permission、04-extensions、恢复 406 和权限模式检查器。全仓检索 callToolWithTaskRecovery、callToolStream、recoverMcpTask、getTaskResult、terminalTaskStatus、recordMcpTask、McpTask、协议客户端创建与输出定义，检查已安装的 @modelcontextprotocol/sdk 1.32.0 中请求、流式任务、状态轮询、结果和 Ajv 校验实现。参照官方[任务协议](https://modelcontextprotocol.io/specification/2025-11-25/basic/utilities/tasks)与[工具结果契约](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)。未委托。目录、精确投影、脚本、应用、普通会话、Task 和 Mission 复用同一执行边界。一次调用有唯一的执行租约。启动时保留原协议任务，后续查询和重试须沿它继续。跨项目与并发沿前两轮真实证据和原租约检查。
- 三组隔离客户端与协议服务实验均通过真实传输及权限执行器。第一组文件已追加一行，tasks/get 为 completed，首次 tasks/result 中断，两名等待者和重放都收到永久失败，账本写 execution_failed。第二组声明 count 为整数，返回字符串。正常路径收到参数错误，改成首次查询中断后续接，完全相同的非法内容被记为 execution_succeeded，重放仍是该错误结果。第三组任务设置 2800 毫秒查询间隔，首次查询后中止，2739 毫秒才退出。另见第 81 轮的审批取消与执行权交还实测。
- 原路径分别使用开发包的首次任务循环和项目自己的恢复循环。前者验证输出却要等到轮询结束才看取消，后者能中断却只验证通用结果结构。两条路径均把远端操作完成误当成已经收到工具结果。任务创建回执只提供身份，结果单独读取。已接收结果后的校验、处理或插件失败必须如实落失败终态，防止反复执行处理。远端 failed 与 cancelled 继续保留实际状态和原因。
- 方案沿用开发包原 tools/call 的 CreateTaskResultSchema 与 task 选项，只将首次创建与已持有的任务编号区分。后续统一使用开发包任务方法，保留取消信号、超时、服务指定的查询间隔和 input_required 的结果通道，按工具声明使用开发包同一校验器。只有尚未收到结果且任务仍可取回时交还原尝试，记录本次调用的结果交付边界，不另存状态或结果。普通工具和所有模型流不变。验证真实任务调用次数、并发取结果、断开和重开、校验错误、取消、失败、应用生命周期与仓库权限模式检查器。不引入外部连接、新依赖、迁移、界面或发布。
- 第一次实现后并发回执中断恢复正确，声明的整数返回字符串在两条路径均为 -32602，长轮询取消从 2739 降至 9 毫秒。再测服务返回无效文本部件。开发包在交给调用者前按 CallToolResultSchema 解析，导致首个读取与两个等待者、重放累计四次 tasks/result，账本仍开放。改用开发包 ResultSchema 接收原协议结果对象，明确本次调用已收到响应，再用 CallToolResultSchema 和输出定义校验。格式错误属于已交付的失败。保留结果读取断线的恢复能力，补测格式错误和结果后的处理错误。
- 复测无效文本部件只取一次，执行落 execution_failed。单个部件的原始校验树实测 3293 个字符，工具错误和重放复写整棵树。复核已有 Zod 格式化用法后保留协议错误码和精确位置 content[0]，以正向回归约束。
- 修前 3 项新测试中 2 项准确暴露结果丢失和无效结果变成功。修后 41 项、184 条断言通过。调整格式后再跑 8 项、43 条断言，覆盖精确路径、恢复、处理失败与交还。原权限模式检查器两次通过，实际调用一次、查询两次、启动恢复 durable-task 成功。隔离并发实验仅 tools/call、tasks/get 各一次，tasks/result 首次中断、重读成功，两个等待者与重放结果相同。无效内容只取一次。后端类型、文档、架构索引、控制租约与差异检查通过。下一轮追踪重复状态和旧执行者迟到的状态写入。

## 第八十三轮 Recall 与计划：协议任务状态只能由当前执行者推进

- 2026-12-15 延续总 Recall 和 79–82 轮。已读 03-control、security-permission、02-data、406 执行拥有者和控制租约检查器。全仓检索 executionContext、mcpExecution、currentMcpTask、taskFromEvent、mcpTaskEvent、currentTaskForAttempt、recordMcpTask、状态事件、租约持有者、授予、交还、心跳和终态写入。未委托。生产端只有统一协议任务入口写状态。Task、Mission、Session 与客户端重放均沿授权执行，重开从该请求的精确尝试读取最后一条，项目隔离由持久请求指纹和尝试编号承载。账本与执行结果保留原样，权限历史显示每条写入，未发现依赖按查询次数计量的消费者。
- 隔离服务实际轮询 25 次，原始任务和状态共写 26 条，完整任务对象只发生 3 次变化。另由第一执行者在异步上下文中留下一个待唤醒回调，归还租约后让下一执行者写入 completed 及成功结果。唤醒旧回调后，最新记录反而为 working。直接调用受控接口可复现，尚无外部服务在真实用户项目触发的证据。原回调通过异步本地存储保留尝试编号，即使在同一进程交还、被接管、已结束之后仍能访问原请求。只有成功与失败回执核验了租约，状态写入仅比任务编号，且每次查询都追加。
- 方案在本次回调存活期内使用真实租约，读取、接收与写入必须仍持有原执行权。核验租约、读最新任务、核对任务编号与状态、追加变化放在同一写事务，使用已有深度比较只折叠连续相同的完整任务。保留进度文字、轮询参数、时间等一切有效变化。共用执行租约参数，移除只被自身封装调用的 currentMcpTask 与中间读取包装。测试延迟回调、持有中被合法替换、正常交还和重启、并发、相同与不同进度。无迁移、外部服务、界面或发布。
- 原两项回归都失败，开放回调在租约交还后仍能改写进度。修后 43 项、204 条断言与权限模式检查器通过，含实际任务恢复 1 次调用 2 次查询。独立服务仍查询 25 次，持久状态由 26 条减为 4 条，即初始、两种进度及完成。延迟写入返回 ControlLeaseFenceLostError，重试取得的完成状态与唯一成功回执保留。后端类型、文档、架构、控制租约及差异检查通过。后续复查共享持有者排序发现同一毫秒交接时可能宣布错误的持有者，将按所有生产入口审计。

## 第八十四轮 Recall 与计划：同一毫秒租约交接的一致胜者

- 2026-12-15 延续总 Recall 和第 83 轮，按调度共性问题复核。已读 task-control-plane、02-data、03-control、server-runtime-readiness、控制租约与授予表、不可变触发器、自动化运行准入、过往调度和进程恢复决策。全仓追踪 acquireControlLease、事务入口、显式 leaseID、supersedeLeaseID、当前租约查询与批读、time_activated、任务入口归约和测试。17 个生产文件 24 个申请点覆盖任务入口、任务取消与调度、分派、Mission 保留和恢复、Session 控制与删除和 shell、频道、工具执行、消息总线、协议、构建清理、运行进程、自动化与事件。支持普通过期、同轮显式交还、明确取代、重试和重启。独立处理，未委托。
- 同一隔离库和同一毫秒用真实生成的两个编号，先申请较大编号再交还。申请较小编号返回成功，当前所有者却仍是首位，新所有者立刻收到 ControlLeaseFenceLostError。关闭重开仍是首位，下一毫秒第三个执行者又取得租约，库里留下两个有效期交叠且被宣告成功的后继。单独的任务入口案例按 Z、a 后缀同一时间先后合法取代，数据库选 a，JavaScript 归约用语言环境规则选 Z。两者均可重复。实际生产撞到此时间窗口的频率未知。
- 根因是申请只检查旧持有者及期限，允许返回一个在索引中不可能成为最新记录的候选。数据库、自动化触发器、协议投递、消息总线和重开都按时间及编号二进制降序读取，现存契约与索引一致。进程内递增编号不保证跨进程严格递增。按同一目标和编号判断，保持原标识和真实时间，显式取代也不豁免。不能推进该顺序的候选沿用原竞争结果及当前记录，后续新时间仍可用原编号重试。不伪造时钟，不给未取得所有权的请求写入授予。合法的同毫秒后继仍能立即交接。
- 计划提取纯顺序比较供两个已证实的内存判断复用，Task 入口单遍选取替代复制及按地区排序。正向检查过期、同毫秒、回拨、明确取代、重新申请、持有者验证、重开和命名空间隔离。执行控制租约、Task、调度与执行者回归。保持存储合同和历史取舍，既有异常记录不重写。无数据迁移、界面、对外操作或发布。
- 首轮三项回归全红。使用普通竞争结果后，原场景在下一毫秒可用同一编号申请，重开与断言都指向新所有者，第三个申请被拒。Z 与 a 的真实数据库和内存投影都选 a。进一步复审覆盖 24 个申请点：Session 的普通竞争返回 leased，Mission 返回 owned，Task 入口还会把仍为 ready 的拒绝视为 fifo_deferred 等待其他事件。已释放的行不会再发布释放通知。因此修正方案，把有其他有效持有者的竞争保留为原响应，已具备交接资格但编号或时刻过旧的请求以现有 ControlLeaseFenceLostError 明确失败。该错误可沿现有控制驱动的故障重试重新读取，避免通知或过期时间已经失效却被当成活跃持有者。不修改调用时间和身份。
- 明确错误后重新运行 13 文件 65 项、222 条断言通过。覆盖同毫秒与触发器、真实双进程消息投递、协议、频道、Session、Task、Mission、事件与自动化的并发、终态和恢复。隔离数据库内旧申请收到 ControlLeaseFenceLostError，原编号于下一毫秒成功，核验与重开均指向它，同时其他申请得到该持有者。持久化只有原记录和合法后继。后端类型、文档、架构索引、控制租约及差异检查通过。继续按时间与标识排序横查时另发现入口前驱选择被完成时间反转误导，下一轮处理。

## 第八十五轮 Recall 与计划：按实际前驱续接任务入口

- 2026-12-15 延续总 Recall 和 84 轮。已读 task-control-plane、03-control、2026-08-15 task-root-fact-reduction-kernel、任务控制消息身份、编排器、会话运行合同与任务重试、崩溃恢复、压缩及接纳测试。全仓检索 predecessorFor、predecessor_id、taskIngressPredecessorID、orchestratorControlOccurrenceIdentity、acquireTaskRootIngressLease、readTaskRootIngressEvidence、evidenceFor、turns 和所有租约返回值使用处。未委托。任务与承载在其上的 Mission 经同一 Task 驱动和编排器进入。普通 Session、独立 Mission 的运行时、等待和重试使用各自独立的身份路径。首轮前驱是入口编号，后继控制消息由入口和前一助手消息唯一决定，真实数据已包含全部边。
- 在隔离项目用真实调度驱动和数据库建立两条相连的失败回执，受控执行器把第二次完成时间设得比第一次早，第三次接到第一条助手编号。探测在错误复用控制消息前主动报错，持久状态仍为 ready。实际故障是按完成时间及语言排序挑选前驱会回到旧节点，时间相同或回拨都可能触发。执行时又单独读一份证据，租约在另一写事务重读后仍使用旧值。此前只验证每段边和唯一父消息，未沿链确定末端。
- 方案在已有事实读取中复用前驱映射，从入口沿真实控制边线性恢复轮次，未完成的最后一轮仍由原物理所有者恢复。重复、断链、循环沿现有完整性错误处理。获得租约的事务直接交付当时的末端编号，移除独立排序、冗余事实读取与重复投影，保留接纳前对事件来源的验证。回归控制时钟倒退、并发恢复、原始决策、终态拒绝、跨项目、任务与 Mission。无新表、持久指针、外部模型、界面或发布。
- 倒序前驱在旧路径另由原始任务回归复现为重复修改不可变控制消息。修后独立执行三次前驱均正确并落 resolved，含断链故障的 27 项、4 项队列活性及 9 项真实压缩场景已通过。追加的 mission-streamed-recovery 失败，测试的受控模型发起 artifact_publish 后 15 秒仍查不到约定标签，故注入测试错误，随后目录没有该报告，任务在 75 秒无进展后退出。隔离库只有第一轮开发者，工具请求有输入，权限账本只有创建任务及派发，尚未执行到前驱重试。已查专家团工具投影、04-extensions、发布实现、开发包 7 的 model-call-end、LLM 包装与测试历史。最小相同流在 finish 后执行并能读到已提交结果。计划只在隔离诊断过程中记录实际工具名、声明及发布调用结果，查明是否为工具契约漂移，诊断输出不进入交付代码。
- 诊断确认开发者请求工具中含真实 artifact_publish。SessionProcessor 把不含执行回调的工具定义交给模型，只有前导无副作用读取允许提前执行，发布始终要等流正常结束。mission-streamed-recovery 仍在同一未结束流中等发布，形成测试自锁。普通最小流与实际工具管线的差异解释了原先矛盾。测试临时诊断已移除。第 85 轮任务前驱检查、真实压缩九种触发、类型、文档、架构、控制租约及差异检查通过。Mission 断流检查尚未完成，转第 86 轮按当下管线更正并重验。

## 第八十六轮 Recall 与计划：在实际发布回执之后中断 Mission 模型流

- 延续第 85 轮失败证据。已读 03-control、06-provider、12 月版本检查历史、runtime/tool-pipeline、SessionProcessor、LLM 请求、权限和产物工具定义、开发包模型流及 Mission 回归。全仓检索 model-call-end、projectWireToolsForStream、executeCollectedToolCalls、isSpeculativeStreamReadOnlyBuiltin、artifact_publish 和同类断流。未委托。直接向开发包传执行器时 finish 事件可触发调用；生产会话只投影声明，写操作在完整流结束后执行。06-provider 后段遗留相反说明，本用例保持流打开 15 秒等待生产写操作，导致人工异常取代预期的真实断流。开发者请求的实际工具清单含发布，隔离数据库与两个独立运行一致。原有权限、回执、申请编号、Task 调度和恢复均无需改动。
- 计划删除自锁的轮询与中转流。第一个真实模型步骤交付发布请求并关闭，下一次请求从真实工具消息与任务产物核验唯一提交，再由受控流中断。继续走生产重试、过期来源校正、独立复核与双轮终态。原调用清单保留，额外一次流式请求对应精确的故障注入阶段。核查实际消息与保存的回执、完整用例、相关工具管线与文档检查。修复相互矛盾的提供方架构表述。不增加真实模型调用、外部请求、界面或迁移。
- 改后独立 Mission 复测 1 项、36 条断言通过。按原失败命令重跑，队列活性 4 项加 9 个压缩触发和同一 Mission 集成检查共 14 项、173 条断言全部通过。开发者新流实际接收到原工具回执，断线前原标签唯一。恢复、过期派发纠正、独立复核、双轮终态与 3 份已完成发布保持原断言。工具声明及正常流结束后执行检查 1 项、8 条断言通过。后端类型、文档、架构索引、租约及差异检查通过。模型和断流由受控传输提供，真实项目会话、任务、持久工具和服务端检查均在隔离环境，无联网模型或视觉验收。

## 第八十七轮 Recall 与计划：隔离权限回归使用的模型与审批配置

- 延续上一轮联合回归。先运行公开关停、再运行双模式权限、租约结算和 Task 对账时，第一个用例服务、模型流和实例已正常关闭，后续独立项目却在等待人工批准。进程 40948 隔离库中的 `permission_ledger` 接连留下 3 条 webfetch 和 2 条 count 的 ask 请求，涉及交还、并发和结果恢复。原顺序通过不足以证明跨文件隔离。已读 03-control、05-config、06-provider、项目实例与临时库清理、Config 文件写入及权限裁决。全仓检索 updateGlobalPatch、updateProjectPatch、controlled-streaming-provider、浏览器和桌面开关及公开权限入口。未委托。
- 关停、批准和拒绝用例将审批、模型端点和可用提供方写入进程共享配置，后两个项目即使分别启动服务也共享了提供方。另有消息恢复用例同样写入全局模型。实例清理和数据库重建不会撤销文件写入。正常权限模式是按项目合并后由会话捕获，等待本身符合契约。第 81–86 轮已覆盖 Task、Mission、Session 的正常、终态、重启、重试和并发生产入口。此次待办出现在实际执行之前，使用了前一测试的配置，须以反序和多项目运行确认隔离效果。保留专门验证全局配置切换及其回收的用例。
- 计划将三个公开权限用例的同构配置合并为临时项目级设置，改用原生 browser、computer 开关；消息恢复仅改为写入项目。正向核对局部审批与全局有效值，重跑原失败顺序及批准、拒绝、恢复和双项目用例，验证类型、架构和权限检查。避免在下游强制改模式、延长超时或在结束时回写全局配置。若存在项目级配置约束，依现有写入契约处理。仅调整后端测试，不改生产默认、协议、调度、持久格式、迁移、界面和发布。
- 改后关停优先的最小四项重放 36 条断言通过。原顺序完整四文件 55 项、255 条断言通过；批准、拒绝、双项目读、消息恢复三文件 18 项、118 条断言通过。包括相同临时项目关停重开、跨进程持有及并发审批。项目补丁返回 ask 和精确模型，全局保留原模式，新项目按默认 full_access 给出真实结果。后端类型、文档、架构索引、租约和差异检查通过。修改前进程在默认模式用例中仍保存 ask。组合命令的最后一步独立权限检查器在监听启动时遇到清理竞争，进入下一轮复现，并保留整条命令待重跑。

## 第八十八轮 Recall 与计划：监听启动失败时归还同一次关停的结果

- 延续第 87 轮权限检查器。独立进程 40516 在真实协议任务恢复后进入 transport:start，随即在 finally 报 Runtime execution settlement is already in progress。最初异常被覆盖，原始触发条件未知。另用独立运行器预占自己的回环端口，只将检查器真实监听的端口定向到该地址，实际监听返回 EADDRINUSE（52335），最终却仅抛出关停冲突；原服务仍返回 owned port。已读 server-runtime-readiness、03-control、Server.bind/stop、CLI（Command Line Interface，命令行界面）启动恢复、RuntimeExecutionSettlement、权限检查器与运行器。全仓检索 ListenerStartupError、settleCurrentProcessExecution、acquireSettlementGate、listenPrepared、Server.listen、同类脚本及传输阶段输出。未委托。
- 启动失败已有 ListenerStartupError.settled 持有异步清理。生产服务与命令行启动等待它，运行期关停会并入本次取消和监听退出。检查器传输层成功调用 stop 后，外层还会再次发起进程关停；绑定失败则两个清理并发，后者遮蔽前者。生产入口的 Task、Mission、Session 各轮次、跨项目取消、重开与重试共用既有进程结算；此次只在检查器外层存在重复所有者，保留共享互斥和取消边界，另跑实际占用端口和重绑的生产回归。独立程序的首个随机绑定错误不可从现存记录还原，不能据定向复现倒推。
- 计划让检查器主流程持有监听。成功绑定只由 server.stop 收尾；绑定失败等待原承诺；未进入绑定阶段才执行普通进程收尾。业务失败与收尾失败同时存在时保留两个原因。清理完成后才能发布成功证据。以同一回环端口冲突验收 ListenerStartupError、原始错误码和原服务可用性，再重跑整个权限组合及真实检查器。无新开关、重试、超时、迁移、界面、外部模型或生产调度改动。
- 同一受控冲突复测，真实端口 63638 返回 EADDRINUSE，检查器先完成原监听清理，再向外传递 ListenerStartupError 及其完整原因，原服务仍答 owned port。运行时启动恢复两项、5 条断言通过。按原命令 `bun test --timeout 120000 ./test/server/permission-retirement-reply.test.ts ./test/permission-two-mode.test.ts ./test/control-lease-settlement.test.ts ./test/task-control-reconciliation.test.ts`，55 项、255 条断言、140.85 秒全部通过。随后 `bun run check:permission-modes` 成功，任务执行 1 次、查询 2 次，两个客户端核对相同请求，第三个核对工具调用，实际文件为 transport-approved。cleanup:runtime-settled 先于 passed。后端类型、文档、架构、租约和差异检查通过。
- 第 87 轮修改前的旧进程 40948 单独保留。原日志证实十次审批等待超时，随后清理处于仍活跃的实例回调；隔离库中 count 和 webfetch 各 5 条未决。02:22:00 后超过 5 分钟无任何文件或数据库变化。核准原证据进程号、启动时刻、精确命令与无子进程后仅停止该旧测试进程，保留隔离数据，未计入通过。未操作用户进程。另在此库发现任务恢复按 activationID 查消息会扫描全表并临时排序，后续需验证实际规模与当前数据库升级契约。

## 第八十九轮 Recall 与计划：按执行编号定位任务恢复消息

- 2026-12-15 延续第 85、88 轮。已读 02-data、task-control-plane、03-control、12 月 13 日数据库基线重建记录及 a85ee66da、SQLite 打开与迁移、派生全文索引、任务事实和触发器。全仓检索 `$.activationID`、message_session_time_idx、SCHEMA_DDL、DATABASE_MIGRATIONS、user_version、迁移检查、升级和回滚用例。未委托。SQLite 对[表达式索引](https://www.sqlite.org/expridx.html)要求匹配查询表达式，[部分索引](https://www.sqlite.org/partialindex.html)可将索引限定到有值的行。以仓库运行的实际查询计划为准。
- 在第 87 轮保留的隔离库只读检查：入口证据的多编号 IN 查询为 SCAN message 和临时排序。把该表结构、索引和一条助手数据的结构复制到内存，生成 250 个会话共 25000 行、每会话一条带编号，连续读取三个编号 30 次，原计划用 1072.69 毫秒。内存试建非空执行编号的非唯一表达式索引后，计划为 SEARCH message USING INDEX message_activation_idx，用 0.38 毫秒，均读到 msg_63、msg_24763、msg_24963。数值仅为该次合成数据观察，不设时间门槛。
- 根因是入口、失效与重试接管依据执行编号跨会话核实权威事实，已有索引以会话为前缀，无法加速全局查找。Task 根入口、Mission 下任务、Session 消息的普通及过期读取、重启、串并行、多项目和清理触发器共用此字段。按会话过滤会遮蔽异项目或错误归属，唯一索引会改变矛盾事实的错误契约；保留关系校验、原始排序和终态语义。排序仅处理匹配行。普通消息不需要索引项，写入会评估非空条件。保持事实与执行权单源。
- 方案在现有 OCV2 版本 1 的建库语句之后仅追加一份建索引语句，版本 2 由当前开库事务自动升级，历史基线内容不变。按当前注册表生成新库结构，禁止复制全量结构、回填业务数据或绕过版本与独占备份。在直接使用最后一版完整结构和固定版本的测试处改用当前建库定义，真实旧库检验升级、独立备份、数据、执行计划、重开身份。运行迁移、权限、Task、Mission 与类型文档检查。风险是首次升级需要旧连接释放、备份空间和一次建索引扫描，保持已有失败与回滚合同。不操作用户数据库，无界面或发布变更。
- 先写旧库开库回归，第 1 版的消息匹配正确，实际执行计划为 SCAN message，测试按预期失败。使用非唯一部分索引后，真实等值和多编号查询均以 SEARCH message USING INDEX message_activation_idx 定位。第 1 版完整建库语句保留，增量和新库共享索引定义。原来直接取末版完整建库语句的测试改为核验当前结构和实际回放；两套历史版本说明已明确区分。
- 真实文件库以版本 1 建立 5 个项目、250 个会话和 25000 行受控消息。经正式 Database.Client 首次开库升级（本次 620 毫秒，含备份和原有派生索引调和），同一组三个执行编号 30 次合计从 2974.84 毫秒降至 4.89 毫秒，均返回 63、24763、24963 号消息。版本 1 独立备份和版本 2 现库均为 25000 行，重开为 validated、数据库身份保持。
- 额外核对两份自有旧测试库的隔离副本。第 87 轮故意保留的损坏用例含一条 historical-owner 的 grant_created，关联编号只有这条授权，与双模式用例构造吻合。升级正确报 request_owner_missing 并回滚，现库和备份均为第 1 版，与原库结构、身份、项目、会话、消息、105 条权限记录、执行结果和 110 条租约逐行一致。另一个真实检查器的副本成功升级，初测读取身份时才发现源库尚无身份行。改在首次取身份前核对全部七张表，6 个会话、15 条消息、49 条权限记录、7 条执行结果、484 条租约及其余行与备份和原库相同，首次生成的身份重开一致。重复执行完整建库语句成功。没有连接或更改用户数据库。
- 按当前最终文件再次执行：数据库迁移检查从 1 回放到 2 与当前结构一致。存储、迁移、权限及调度 6 文件 55 项、199 条断言，Task 入口、租约、对账、Mission 恢复 4 文件 32 项、128 条断言通过。独立权限检查器的跨进程恢复与多客户端核对通过。后端类型、文档、架构索引、控制租约和差异检查通过。模型仅用本地受控流；未使用外部凭据或真实用户数据库。

## 第九十轮 Recall 与计划：恢复时只读一次工具结果与模型请求

- 2026-12-15 接续总目标、第 85 和 89 轮。起点 d3381dabc 与上游一致，180 项原工作区差异属于并行任务，保持隔离。已读 task-control-plane、02-data、03-control、12 月 14 日消息批量读取记录、请求和结果表、工具投影、回复终态和派发决策、租约与恢复用例。全仓核对 projectToolPartInTransaction、projectToolPartsInTransaction、readTaskRootIngressEvidence、TaskRootIngressEvidenceReader、活动结果及 reducer 所有调用，未委托。
- 通过隔离运行器复用任务恢复用例的真实项目、入口和助手，保留有效租约，分别用 Session.updatePart 落库 32 组工具请求与终态，并通过 recordProviderActivityEvent 提交共 33 组开始和结果。记录 Drizzle 实际查询并逐条比对请求、执行编号和结果身份。只有一条模型请求时读 16 次，增加一组模型及工具调用为 20 次，32 组时 144 次（热读 29.14 毫秒），其中 34 次消息、64 次工具终态、33 次模型终态。第 89 轮只优化了消息定位；这里对已知助手的每个工具重新查消息和终态，投影后又读一次终态。每个模型请求还在全部消息中两次查找并重新解析，再查询结果。普通只读在两次结果读取之间可能遇到并发提交，造成界面状态和裁决依据不一致。
- 计划让工具批量投影同时交付已读取的请求到终态映射，同一次读取供状态、回执和决策使用。消息、持久活动、单项入口和直接测试按同一返回值取所需部分。任务证据复用已核验的助手与会话身份，模型请求通过唯一结果关系左连接，待完成请求仍有原始身份。保持真实完成值、权限外置结果、失败、待定和多派发语义。场景包括 Task 与 Mission 的 Session、正常完成、重启、接管、同轮多工具、并行项目和终态。其他未关联的租约、消息、交互查询分开量测，避免修改恢复顺序和可见性。以混合状态、原查询探测、重启恢复、公开流与类型检查验收。只改内部投影，数据格式、权限、模型、用户界面和发布不变。
- 首次复测读取已降至 16 次，全部 65 个请求与结果身份一致。复审发现批量投影会跳过无法识别的工具请求；直接遍历投影可能把损坏的历史请求当作空集，旧逐项读取则会访问空值。补验缺少调用编号的原始记录；若实际库可接纳，任务应报告既有 host_fault / evidence_violation，避免按空活动推进。通过真实接管确认模型及工具未决的两条请求仍保留各自归属。
- 已确认旧库允许缺调用编号的请求，直接遍历投影时误判 ready。按原始请求逐项取对应结果后，损坏行精确返回 host_fault/evidence_violation。65 个请求和结果逐项相符，热读 16 次查询、6.93 毫秒。混合投影与故障、并发接管 3 项 103 条断言；消息活动、任务和 Mission 持久活动、同轮助手 19 项 97 条；任务对账、入口、进程中断、压缩、活性与流式 Mission 75 项 286 条通过（含前述两项重放）。后端类型、文档、架构、租约和差异检查通过。另用两个真实连接在一次读取中提交完成与交还，复现 leased → ready → resolved，进入下一轮处理快照一致性。

## 第九十一轮 Recall 与计划：一次入口判断只使用一个数据库快照

- 接续第 90 轮，已核对 02-data、03-control、task-control-plane、continuous-goal、数据库同步事务与嵌套保存点、任务扫描、权限与激活证据、压缩、调试和任务接口。全仓检索 taskRootIngressFactsInTransaction、TaskRootIngressEvidenceReader、projectTaskRootIngress、taskRootIngressDebugProjection、readTaskRootIngressEvidence、classifyTaskRootIngressWake、领取和终态写入。未委托。
- 在真实隔离数据库保留有效的任务入口、助手和已完成模型活动，第一次诊断为 leased。借助 Drizzle 记录实际语句，在读取模型活动时用第二个 SQLite 连接在同一事务内写完助手且交还租约。诊断却得到 ready；下一次读到 resolved 和原助手编号。只有这一次写入。另一组把写入置于已读入口策略、尚未取消息时，正在进行的读取就提前见到完成。只读 Database.use 没有固定快照，证据先读租约编号、后读助手，事实末尾再读租约，组合出了从未提交的状态。此前的批量读取只解决了单组工具结果的一致性。
- 共享范围覆盖 Task 扫描和持续目标、Mission 中的子任务、根与编排 Session、进程接管、重启及串并行项目。领取和最终处置都在独占写事务内重新核验，尚无重复业务执行证据。公开诊断、调度读取与测试恢复入口用同步读事务收口，写事务保持原语义；不跨异步、进程检查、模型或调度等待。租约一次读取后同批供证据与归约，独立取证也沿用同一读取函数。去掉单独为截止时间读取完整事实，改取当次判断的不可变策略。以相同跨连接插入点、双连接正向回归、压缩、目标续轮、并发与终态测试验收。风险是持有读快照覆盖整次诊断，下一轮检查目标调用范围。协议、持久格式、权限和界面保持。
- 双连接正向回归改前在同次读取提前见到 resolved，改后当前为原 leased、下一次为原助手 resolved。用两处原始插入点复测时，第二连接均能在读事务中完成提交，进行中的读取仍返回同一租约；后续重新取证均为预期助手。恢复、租约、跨进程派发与唤醒 7 文件 79 项、200 条断言，持续目标、断流重启、压缩与 Mission 4 文件 33 项、300 条断言通过。后端类型、文档、架构索引、租约与差异检查通过。第 90 轮 398cc8d07 已推送。持续目标仍逐条解读已确认的历史，详见下一轮。

## 第九十二轮 Recall 与计划：持续目标只核验尚无可续轮回执的任务输入

- 延续用户长期目标、第 91 轮和 10 月目标调和准入决策。已读 continuous-goal、03-control、task-control-plane、任务观察、停止批次、调度扫描、归约器、目标重试、调用关系与数据库唯一约束。全仓检索 goalContinuationFrontier、taskRootIngressDebugProjection、taskRootIngressReleasesHeadOfLine、task_root_ingress_disposition、latestTaskIngressFrontierInTransaction 与执行纪元排序。未委托。
- 在隔离项目用真实任务、已接收输入、操作者处置、停止请求和结算事件、不可变回执及正式目标控制器取证。257 条 operator_abandoned 历史加一个新入口，结果等待，1819 次查询、约 640 毫秒。另 257 条随停止已结算的历史，结果为最后入口，1812 次查询、约 831 毫秒。原因是每次扫描与正式准入都为取一个编号构造全量诊断，重复解析各入口策略、租约、生命周期、消息和工具。数据库已经按任务及入口唯一保存不可修改的结论。另有相同的缺失回执判定在队列、项目恢复、任务观察和取消中写了四次，最新输入在停止、活动和驱动等路径各自查询。
- 方案将最新输入和按处置筛选未覆盖入口的查询收口。目标判断在一个同步读事务内，按纪元和序号取最后入口，resolved 和 terminal_inapplicable 的已证实记录直接采用，其他入口仍用原归约器。只有这两个状态允许续轮；保留无输入 start、异常与拒绝阻塞、耗尽后被新停止事实覆盖、无回执但已完成、当前待处理和跨纪元顺序。使用有序查询按需核对，避免将阻塞历史全部装入进程。诊断保留完整详情，领取执行权、取消、调度和目标请求身份均保留原先语义。共享查询必须保持 Task、Mission、Session、并发和多项目隔离，尤其不向活动摘要加入额外字段。无数据库结构、模型、界面或外部请求改动。用真实回执、缺回执、最新挂起、阻塞旧史、重启和两组 257 条历史复测，再验收观察、停止、调度、续轮、活动与类型检查。
- 原样复测：已结算 257 条时 1812 → 14 次查询，约 831 → 10.49 毫秒，匹配相同末尾输入。257 条操作者处置加 1 条当前输入时 1819 → 21 次、约 640 → 8.40 毫秒，仍等待。两组以真实状态为准，非固定耗时保证。初测向新任务直接提交第二纪元被正确拒绝；改用旧库留存第二纪元的原始事实，后续仍用正式接收入口。核验空任务、无处置但已停止、跨纪元、同批部分已处置、再次收到输入、已解决和修复后仍待操作者介入。
- 目标独立项目、跨进程、断流恢复、对账与扫描等 6 文件 58 项、337 条断言；取消、活动、任务事实、Mission 扩展和终态等 7 文件 59 项、192 条断言通过。后端类型、文档、架构、租约及差异检查通过。第 91 轮 2c67dcb5c 已推送。发现队列读取中版本与条目可能跨提交，另有空闲子会话逐个读取，继续沿共享读取路径处理。

## 第九十三轮 Recall 与计划：队列调度状态与版本同快照

- 已读 03-control 的 SessionInbox、02-data 事务、12 月 11 日队列与停止交接方案、SessionInbox.reduce、loadStateInTransaction、会话适配器、消息主循环、批次工具中断、唤醒运行器和连续目标。全仓检索 SessionInbox.state、view、updateAfter、hasPending、hasPendingNextStep、loadStateInTransaction 与认领、恢复及并发用例。未委托。
- 双连接实测：从空队列开始，在条目读完、事件读取时由另一真实 SQLite 连接原子提交一个用户条目与入队事件。SessionInbox.state 的版本与条目依次为 0/空、1/空、1/原始条目。事件归约找不到同批条目时跳过处理，却照常推进版本。公开 view 已使用读事务，调度 state 仍以 Database.use 在两次查询间允许切换版本。该问题可能影响 next_turn 准入、next_step 抢占、终态交接、停止后唤醒和自动续轮，尚无持久消息实际丢失的证据。
- 共享审计覆盖助手与 Mission 的入队、停止、重启认领与回收，Task 及其子 Session 对目标礼让、并发项目、普通和终态分支。写入与接管已在原写事务内，updateAfter 先读尾游标再取完整 view，按新版本返回。计划把调度 state 收口至相同同步读事务，不引入状态、锁、补偿或重试。测试在首条数据真实解码时由独立连接提交替换，验证读取中的版本与原条目、下一次的新版本与新条目；另跑独立空队列探测及真实两车道流式调度。无模型、接口、数据库结构、界面和发布变化。
- 通过监测现有条目列的真实解码时机触发第二连接，在一个事务中持久化删除和新插话。改前返回第 3 版、两个车道均空；改后同次读取为第 1 版原始条目，下一次为第 3 版新插话。独立的空队列路径重放为 0/空、0/空、1/原始条目，目标此时等待。3 个文件 23 项、160 条断言覆盖助手和 Mission、公开路由、中途插话、交接、停止、恢复及并发提交，后端类型、文档、架构索引、租约和差异检查通过。队列状态只增加已有的同步快照边界。

## 第九十四轮 Recall 与计划：目标续轮按真实会话活动取候选

- 延续第 92、93 轮。已读 continuous-goal、03-control、02-data、10 月续轮准入方案、范围解析、提示执行者、队列及事件归约、任务和 Mission 目标入口。全仓检索 goalScopeSessionIDs、goalContinuationFrontier、admitGoalContinuation、SessionInbox.hasPending、unfinishedAssistants、activeExecutionForObservedOwnerInTransaction、standby 与活性调度。同一范围还用于重叠检查、归属和用量，不能缩窄。未委托。
- 真实隔离 Chat 只有根会话时返回 start，6 次查询。在相同项目通过 Session.create 增加 96 个闲置子会话后为 390 次；再由 SessionPromptOwner.acquire 取得 24 个真实待机持有者为 510 次、约 130 毫秒。每个会话都要两次查所有者，并分别取队列原件与事件，即使没有任何执行或排队事实。待机者还先做进程存活观测再确认没有未完成助手。新增队列条目后正确等待。
- 计划保留完整的项目递归和 Mission 根范围，在递归结果上按用途选择候选。原有未完成助手查询结合持有记录，仅用于缩小需按原逻辑复核的执行集合。队列事件是进入现有队列归约的必要条件。候选仍核对进程活性、持有代次和真实排队状态，不能直接以候选或历史事件判忙。活动目标与已接收恢复均使用该筛选，保持二次准入、重启、预算、人工阻塞、待机、未知存活和跨项目语义。写入、持有与归约契约不变。验证空闲祖先下的活动子会话、已排队输入与清空、独立会话、开销探测、Task 和 Mission 目标与进程恢复。不改界面、持久格式、权限、模型或配置。
- 过滤在同一项目递归完成后执行，复用 SessionPromptOwner 的未完成助手查询和队列事件索引。相同隔离场景：根、96 个空闲后代、再加 24 个真实待机持有者均为 start 且各 2 次查询，最后一组约 3.02 毫秒；真实用户消息入队后 5 次查询并等待。新增三层后代用例核对完整归属、待机、活动、无关会话、停驻和清空，独立通过 9 条断言。
- 目标、独立项目、预算、进程恢复、模型阻塞、公开控制 6 文件 54 项、355 条断言，调度活性、占用和队列等 3 文件 9 项、15 条断言通过。后端类型、文档、架构、租约和差异检查通过。第 93 轮 24f55b590 已推送。发现当前目标文档关于重开纪元的描述早于无状态任务合同，进入下一轮与新输入接收一起核对。

## 第九十五轮 Recall 与计划：任务输入在接收事务里定位一次

- 已读 task-control-plane 的无状态 Task 与输入来源、continuous-goal 的恢复说明、第 92 轮、引擎创建入口、任务消息与等待、目标提交、数据库表和保护触发器。全仓检索 acceptTaskRootIngressInTransaction、AcceptTaskRootIngressInput、persistTaskRootIngressInTransaction、sourceForEvent、stableInlineSource、OrchestratorEventSchema、执行纪元、等待身份与重放测试。未委托。
- 受控实例和正式数据库中第一条内联事件执行 11 条语句，其中 6 条涉及入口表。再追加 32 条为 352 条，内联事件解析 96 次。重放 33 条为 132 条、解析 99 次，原始来源及序号稳定。持久化入口先读当前纪元，接收时再查纪元及最大序号，插入后又按编号读取。身份和持久载荷都重新解析已严格校验的事件。现行任务契约不再重开执行纪元，目标文档与两处注释尚称重开，实际目标、操作者、Mission、定时等待和恢复均按当前纪元提交。历史较高纪元和显式期望仍需严格校验。
- 方案由接收事务一次查询当前纪元和序号。动态事件明确请求当前纪元，显式创建或已固定来源保留数字校验；数据库、回执、等待校验接收的始终是数字。保留来源唯一、跨轮拒绝、策略碰撞、项目校验和并发保护。使用插入直接返回原行；事件身份和内联载荷共享同一个严格解析结果，保持原有来源算法。补足重放与持久次序断言，校正目标和任务注释。运行原查询探测、创建、来源、目标、等待、跨进程和任务恢复检查。无用户数据变更、迁移、配置或界面影响。
- 第一条实际内联输入语句 11 → 8，其中入口表从 6 条降至 3 条。随后 32 条从 352 → 256，解析从 96 → 32；33 条重放的原始来源、序号和内容全部一致，重放解析 99 → 33。保留原始键次序不同的同一事件和旧纪元拒绝回归。等待、消息投递、租约边界和入口 7 文件 41 项、218 条断言，另有任务创建、取消、Mission 扩展、目标与对账 5 文件 45 项、270 条断言通过。后端类型、文档、架构、租约和差异检查通过。
- 批次复审：第 94 轮 5d306e233 已推送。在第 91 轮租约复用后，原 65 组请求复测为 15 次查询。跨过 200 条分块边界，205 次工具与 206 次模型请求共 411 组逐条匹配原始回执，工具结果两次查询，合计 16 次。负载下原规模热读亦观察到 36.58 毫秒，耗时不是固定保证。没有访问外部模型、用户数据库或操作用户窗口。

## 第九十六轮 Recall 与计划：只展开当前队列需要的原始输入

- 2026-12-15 延续总目标与第 93、94 轮。开工时本地及远端 main 为 4a36ad3e8，上一批 6 个提交已核实。原 172 项视频、产物及未跟踪属性文件保持原状。已读 02-data、03-control、continuous-goal、12 月 11 日 SessionInbox 和停止交接、队列声明与约束、UserInputProvenance、会话主循环及准入、运行器、任务和 Mission、服务路由及测试。全仓检索 SessionInbox.reduce/state/view/hasPending/hasPendingNextStep、SessionInboxItemTable、SessionInboxEventTable、loadStateInTransaction、itemRowToEntry、认领、归还与编辑。只有本模块组装状态时调用导出的 reduce，外部只使用状态与认领契约。未委托。
- 用真实隔离 Session 的 enqueue 与 remove 依次处理 128 条约 8 KiB 输入。Drizzle 原始列解码及查询观测：空队列仍解码 128 条正文共 1053074 个编码单元，追加一项解码 257 条，认领插话转下一轮时 390 条，重试旧请求 130 条、516 个事件。归还后 2 个待处理项的视图读取全部 130 条。根因是历史入队首先加载所有原文、附件和模型选择，逐条解析并生成预览，随后才应用移除、准入、清空；每次修改再读历史。队列状态已有同步事务，解决了并发快照但没有减少读取。
- 方案保留同一事件归约器、同一数据库快照。先按同会话条目标识和有序事件还原位置、车道、有效编辑及当前认领，再按当前标识一次读取正文。调度的布尔查询直接用相同位置结果，避免展开正文。保留原请求身份、跨会话隔离、编辑原文与溯源、顺序移动、执行中清空和崩溃归还。内部归约函数只供本模块使用，无已发布接口或存储格式变化，历史原文与事件不删，不添加缓存和迁移。事件历史本身和重复加载后续单独量测。风险包括未关联的旧入队事件、编辑后归还、历史键重放与大批量绑定。用实际列解码、原序列探测、两车道运行、并发项目、目标和重启验证。没有界面、凭据或发布改动。
- 首次试改已把 128 条原文解码降至 0，但有在队项时先取编号清单、再取事件和正文使读取由 2 次升至 3 次。改为有序事件左连接同会话原始条目，只在入队事件解析编号，保持丢失或不同会话的原件不能加入队列，同时保留事件版本。待处理、认领正文通过单一编号列表参数取回。原跨连接用例仍在真实解码阶段提交，并验证前后版本。
- 新增列解码回归改前实读三条，改后准确命中待处理与认领中两条，保留多行编辑和记忆溯源；旧请求仍按原提交重放。原隔离长输入复测：历史正文共 130 条、1069530 个编码单元仍在，移除 128 条后读取空队列为一条查询、正文 0 条；两条在队为两条查询、正文 2 条。追加解码 1 条，认领时 6 条，重试 2 条，顺序及版本 262 准确。最终五文件（两车道、公开路由、目标和跨进程流式恢复）48 项、312 条断言通过，后端类型、文档、架构索引、租约及差异检查通过。重复读取事件的成本仍在，进入下一轮。

## 第九十七轮 Recall 与计划：事务内只重放一次队列历史

- 已复核 03-control 和第 96 轮，查全 appendEventInTransaction、loadStateInTransaction、prepareTurnQueue、原请求指纹校验、编辑与重排、后台唤醒的前缀清理、Mission 的 admitNew、双车道认领与归还、会话退出和跨进程恢复。未委托。真实隔离项目按 15 个操作依次执行新建、延后插话、整理、编辑、提升、移除、按请求前缀清理、认领、清空、归还与旧请求重放。每次返回和独立读取都一致，重开为版本 19，但共查询了 32 次完整事件历史。长历史的单次认领实际读取 780 个事件。原因是每次追加前后独立还原队列，新增、重排及恢复写入又分开维护序号，原请求重试也重新找入队车道。
- 计划将位置归约提为同一条事件的应用函数；事务进入时按历史构造一次，接受新写入后只在本次调用内应用同一个事件。按初始入队事件核对重试、按当前顺序返回视图。执行中的批量移动遍历原顺序，清空不能清掉在途认领。读入原件只供必要的编辑、前缀清理及完整返回；不保留事务外缓存。保留停止让位、跨项目/会话隔离、回滚、重启、死持有者归还、原消息和接收回执的持久契约。检查 15 步每步回读、重开、原长输入、真实服务与流式交接。单独核对认领准入后的发布，避免改变事件时序。不改存储、模型、界面与配置。
- 第 96 轮 d7dc46e85 已推送。第 97 轮真实 15 步的历史读取从 32 次降至 15 次，所有操作返回与独立回读均相等，关闭再开准确保留版本 19 及第四条原请求。长历史单次认领的原件与事件读取依次为 2 条和 259 条（第 96 轮前 390 条和 780 条）。不把条数作为耗时结论。会话、路由、持续目标四文件 48 项、318 条断言通过，后端类型、文档、架构索引、租约、差异检查通过。继续核查认领后到实际准入之间的持有者交接。

## 第九十八轮 Recall 与计划：输入写入要属于当次执行

- 延续总目标。复查 03-control、12 月 11 日输入队列及交接记录。全仓检索 SessionInbox.claim、claimAndAdmitSessionInbox、admitClaimedInboxBatch、markAdmittedInTransaction、ownerGeneration、currentInTransaction、recoverDeadOwnerClaim、SessionPromptState、Prompt 持有者的获取与释放、Mission 关闭及恢复、重试与并行压力用例。未委托。真实隔离项目以同进程两个不同代次模拟交接，在第一代认领之后与写入之前替换真实持有者，旧代仍写入一条规范用户消息和 admitted，第二代拿到空队列，旧代甚至可以认领后续输入。证明持久边界允许这一时序，尚无用户现场频率证据。
- 主循环每步从可变化的当前会话读取代次，未绑定自己的取消信号。常规本地启停已有互斥和终止等待，跨进程接管需要死亡证明。现有认领只把传入的代次写入事件，异步准备后的提交只核认领编号，恢复路径的检查无法约束这两个写点。普通对话与 Mission 的新轮及中途插话共用写点，Mission 重新开启、消息和准入同事务。任务根与工作代理使用不同入口，主循环按同一执行信号运行。停止、重试、崩溃回收和同项目并发不得把旧批次覆盖到新认领上。
- 方案沿用持久持有者与唯一代次，主循环匹配自身信号，认领和提交的写事务均核实本会话当前代次与本进程身份，复用获取阶段的身份比较，不在锁内探查外部进程。失效返回明确错误，失败批次按原认领编号有条件归还。只保留生产的统一准入入口，清理测试中虚构代次，验证交接、同批顺序、重新认领与真实消息、停止、任务并行及跨进程恢复。无持久格式、外部凭据、界面、配置与发布改动。
- 回归新发现。五文件首次 32 通过、1 失败，专家团并行压力脚本中断前未触发压缩。核对 12 月 11 日恢复压力、13 日对齐记录、0abbe9bba、ContextBudget、CompactionOverflow、会话处理器与同数值的任务测试。旧版默认把已知大窗口封顶在 256000，后来仅在无声明时使用该数值。任务专测显式设置上限，专家团场景则仍向声明百万窗口的模型报告 240000。实际预算函数以当前测试配置返回可用 984000、阈值 885600、原压力判定 false、920000 时 true。计划仅把该压力脚本的第三步流式用量调至 920000 并同步合计，保留百万窗口、生产阈值与原本的压缩、恢复证据和四名工作代理各一次的验收要求。
- ddb793f3d 已推送。交接回归改前旧代成功提交，改后同样的两条插话按序归还，新代分别写入并核对两条持久消息的输入身份。独立数据库探测收到 SessionPromptGenerationLostError，记录为 enqueued、claimed、returned，新代接手才写入 claimed、admitted 和唯一消息。另一时序在旧代回执前已重新认领，旧代失败后新认领编号仍正确。旧代再次申请也收到相同明确错误。五文件最初通过 32 项，包含五项跨进程与真实流式交接；调整压力输入后重跑压力文件两项、37 条断言通过，合计覆盖全部 33 项。后端类型、文档、架构索引、租约及差异检查通过。后续处理回滚与准入的通知时序。

## 第九十九轮 Recall 与计划：只发布已提交的队列版本，唤醒跟随提交

- 延续总目标，复核 02-data、03-control、12 月队列及停止恢复记录。查全 SessionInbox 的 enqueue、move、promote、edit、remove、clear、claim、admitted、return、recover、publish、updateAfter 和订阅，SessionInboxRunner 的输入、立即发送、恢复、调度与停止，后台进程和子代理唤醒、会话驱动、服务路由、SessionWakeHub、Session Mirror、消息完成、项目归属及 Database 的事务、保存点、effect 与 Bus 临时和持久事件。未委托。正常生产的路由和驱动直接调用运行器，未证实每个入口都会隐式嵌套。Task 根与工作代理不消费会话队列，工具及子代理的结束通知走父会话；Mission 和普通对话共用入口，活动变化允许同版本再次通知。保留断连快照、跨进程版本检查和重启后显式恢复。
- 隔离数据库的真实外层回滚后再次提交，订阅者读到两个不同文本的版本 1，等待者也看到两条，其中一条已经回滚。持有本地执行权期间，显式恢复及终止收尾阶段各回滚一次、提交一次，共唤醒 4 次且全部在事务中；已回滚输入也能使原有驻留项消费到恢复标记。另一实验在真实准入事务结束和消息补全之间调度新输入，数据库为 1、2、3、4，临时事件为 1、2、4、4，合计重放历史 4 次。直接原因是内部保存点完成被误认为外层提交；准入丢弃了事务内已经生成的视图，异步补全、标题和触碰会话后再读，发布会丢版且依赖无关的后续步骤。
- 方案复用 Database.effect 和现有临时事件，统一在最外层提交后发送队列视图和唤醒，丢弃回滚效果；提交时的准入视图直接通知，删除额外回读。运行器的延后唤醒、启动及恢复也跟随提交，复用相同阶段判断，普通非嵌套路径保留同步语义。验证回滚与重试、真实订阅事件和唤醒、持有者释放、跨项目与同会话并发、连续提交、服务及跨进程路径。无新表、后台持久通知、协议、界面、配置、外部凭据或发布改动。
- 第 98 轮 36e72c088 推送期间并行提交先到远端，重新拉取合并，核对其为远端 ea843baed 的祖先且本地与上游差异 0/0。第 99 轮新增回滚回归修复前多发一份已撤销视图，改后通过。重做两种交错：版本通知由 1、2、4、4 变为 1、2、3、4，与提交顺序一致，认领、准入和新输入的历史读取从 4 次降至 3 次。原本在事务内 4 次唤醒改为事务后各唤醒一次，只有实际输入留下恢复标记。会话、路由、并行压力及跨进程五文件同次 34 项、270 条断言通过，包含完整复跑的第 98 轮用例。后端类型、文档、架构索引、租约与差异检查通过。

## 第一百轮 Recall 与计划：目标续轮为在途认领让位，调度忽略正文编辑

- 延续总目标。已读 continuous-goal、03-control、12 月输入队列、目标和前几轮记录。全仓检索 SessionInbox.state、hasPending、hasPendingNextStep、recoverDeadOwnerClaim、publishCurrentView、队列事件与读写归约、goalScopeSessionIDs、goalContinuationFrontier、计划、reconcileContinuousGoal、admitGoalContinuation、SessionWake、Task 投递、Mission 准入与重启恢复。同项目目标从当前根及所属任务向下递归，候选已覆盖有收件事件的会话。待机持有者没有未完成助手行，不算活跃执行。队列在 claimed 后会先从两条车道移除已认领项，直到异步准备完成才生成真实用户消息。此时目标既看不到排队输入，也看不到执行和消息，写入前的复核沿用同一判断。未委托。
- 真实隔离目标分别对同一会话、子会话和无关会话执行新建、提交、认领、归还、移除，核对持久版本及目标回执。前两组结果为 start、waiting、start、waiting、start，在途时原计划经实际准入函数写入 accepted（探测事务随后主动回滚），无关会话始终 start。另一个隔离项目同一条约 8 KiB 输入编辑 64 次再追加插话。每次仅检查任一车道或下一步都解码 66 个事件、529824 个编码单元，检查失主还解码两条原文。认领恢复后视图为第 64 次编辑，清空后仅查询排队状态仍解码 69 个事件。
- 计划让新目标续轮和退出时的未结判断包含在途认领，保持可投递车道、既有已接受唤醒的异常恢复、领取时序和空闲待机语义独立。复用同一归约器，查询排队与认领事实时不载入只改正文的 edited 事件、原文或附件，不把裁剪后的版本用于写入或发布。恢复写事务和前端视图仍按完整历史核对。仅剩停止和退出使用 publishCurrentView，清掉准入切换后失去调用者的活动覆盖参数。验证根、后代、同项目无关会话与跨项目、提前计划的提交冲突、待机、两车道、死持有者、停后恢复、压缩与预算回归。无存储格式、配置、界面、凭据或发布改动。
- 三项聚焦回归改前均失败，改后 17 条断言通过。真实续轮探测中，同一会话与子会话在认领期间均为 waiting，预先规划的写入收到 revision_conflict，归还仍等待，移除后才回到 start。无关会话保持可用。调度只解码 2 条入队事件、169 个编码单元，检查当前持有者无需解码原件；实际失主归还时仍用完整版本，视图版本 68、编辑稿第 64 版及顺序准确。没有以次数推算延迟改进。
- 真实运行联验使用隔离数据库、SessionInboxRunner、实际独立项目主循环、目标、订阅者与本机可控流式服务。先整体回滚再提交一条，得到入队、认领、准入三次提交后通知，一次流式调用和正确用户、助手父子关系。另一次在同一事务提交的两条输入之间回滚嵌套写入，收到版本 1 至 6，六次通知时目标均等待，模型按序收到两次流式请求，两条规范用户输入各自绑定唯一完成回复。最后可续轮位置等于第二条助手回复编号，自动续轮计数为零。未接触线上服务、用户数据库或凭据。
- 第 99 轮 a6bccd05c 已推送。第 100 轮同次执行持续目标、收件活动、会话双车道、服务端路由和中断恢复压力五文件共 55 项、386 条断言通过。覆盖跨项目、Chat／Task／Mission 预算边界和既有请求恢复、抢占、并行和压缩。后端类型、文档、架构索引、租约与差异检查通过。完整视图和写入仍按历史事件数增长，调度削减只针对与排队无关的正文，不引入持久快照。

## 第一百零一轮 Recall 与计划：明确清空时处理尚未准入的批次

- 2026-12-15 延续首段要求。上轮为有效推进，已核实本地和远端同为 ba9325338，开工时另有 173 项视频、产物、并行记录与未跟踪属性文件，均保留。复读 03-control、continuous-goal、12 月 11 日队列与停止、13 日主循环和 14 日收敛记录。检索 clearInbox、SessionInbox 的 clear、claim、returnClaim、recoverDeadOwnerClaim、驱动 snapshot、interrupt、原生跨进程转发、Session 路由、Prompt 的本地所有权、取消屏障、准入、唤醒与压缩恢复。未委托。
- 隔离项目内使用 SessionHarnessDriver、实际持有者与消息准备、两条中途更正和一条后续输入。明确停止清空后活跃和已失主两种情形都恢复了已认领的两条，清空时点后追加新输入则三条并存。默认停止正确保留三条。单独清空失主队列仅报告清除 1 条，恢复又出现 2 条。已有中断测试只含未认领项。普通清空只应影响等待项，活跃认领仍应继续；停止清空应包括本次中断所针对的尚未准入批次。
- 原因是认领从两个车道摘走，清空只数车道，之后取消回调和崩溃恢复仍会归还。不能在等待释放后再清空，否则抹除刚提交的新输入。计划沿用既有 returned 和 cleared，同一写事务先归还无主或本次明确中断的本地代次，再记录完整清除清单，只通知最终视图。共用持有者核对，未知存活、其他代次以及继续执行的批次均保留原权限。按目录读取当前本地代次，不创建空状态。不改消息、任务根或子代理的独立取消入口，Mission 的停止和恢复继续服从执行关闭约束。覆盖普通清空、明确中断、默认保留、新输入、重试、跨会话和进程级恢复。存储、权限配置、界面、外部凭据与发布均无变化。驱动快照低估失主输入另行核实。
- 复测。新测最初因没有配置模型而停在预检，改用既有本机流式服务，随后确认改前确实在取消后多出两条输入，失主清空回执为 0。修复后两项 7 条断言通过，并核对了持久化标识。独立六组探测：活跃或失主时停止清空均完成归还及清空，停止收尾接受的新输入单独保留，默认取消按序保留三条。单独清空失主批次计数 3、版本 6。原普通清空保留有效认领的回归继续通过。收件活动、双车道、路由与原生跨进程中断四文件 32 项 211 条断言，驱动中断与分叉原验收 1 项 21 条断言通过。后端类型、文档、架构索引、租约与差异检查通过。下一轮核对驱动快照和实时等待边界。

## 第一百零二轮 Recall 与计划：事件流等待已接受的输入

- 延续总目标。复查 03-control、12 月 Harness 主循环与流式合同、现有收件与恢复记录。查全 SessionHarnessDriver、HarnessSessionSnapshot、pendingInboxCount、stopWhenIdle、streamFrames、activeAsyncUserTurns、activeDrains、SessionWakeHub、SessionStatus.markContinuingPromptGeneration、事件订阅及远端提交、SessionPromptState、等待和待机、双车道运行器、Session 服务、Task 根与工作代理、Mission 恢复、原生转发和测试。未委托。原停止策略要求空闲待机可以结束跟随，不能因单有物理持有者或暂停条目就保持忙碌。
- 隔离运行 SessionHarnessDriver.submit(steer, wakeup=true) 后立即取快照并跟随到空闲，本地流式请求仍在执行时订阅已退出，首次实时 0 条、持久 7 条，待机后第二次实时 0 条、持久 3 条。另测持有者退出后两条在途、一条等待，驱动快照只报 1。原因是实时与快照各自只检查助手状态和异步 user_turn，漏掉已持有的排空任务与唤醒后到首个模型步骤间的交接。队列计数还展开了全部正文却忽略未准入认领。
- 方案共用驱动忙碌判定，直接读取现有驱动的生命周期，已注册的本地待机持有者接续工作时复用现有 continuing 语义，结束通知借用 SessionWakeHub，保证错误、取消和空闲边界也能结束。队列快照通过同一轻量投影计数，包括尚未准入的认领，不在只读查询里抢占或恢复。校验首次、再次、失败、已停和无关项目，以及实时流和重放逐条对照。未改变模型、持久格式、协议字段、界面、权限或发布。第三次 wakeup=false 仍触发待机执行，以及远端待机如何接收显式唤醒，纳入下轮共享机制排查，不能仅靠关闭本地通知。
- 已核实 e7fb38a33 推送。第 102 轮两项新回归改前均失败，修复后 13 条断言通过；首次及待机接续的实时事件与重放逐条相同，分别 7 和 3 条。未配置模型的启动失败也会结束订阅并保留原输入。双车道、活动、路由及事件日志 41 项 323 条断言，真实多步工具与空闲检查 2 项 33 条断言通过，类型、文档、架构索引、租约与差异检查通过。复核发现跨进程还有第二个问题：提交进程把无未完成助手消息的远端待机当成无持有者，重复启动排空；真实接手者已完成第 10 个事件并空闲 3 秒，提交者仍等待物理持有者退出。新忙碌判断会暴露这笔旧的漏结算。下一轮处理该问题与非唤醒输入，联验后一起推送。

## 第一百零三轮 Recall 与计划：区分排队和唤醒，交由已有持有者接手

- 延续总目标。已复查 02-data、03-control、continuous-goal、12 月输入队列和主循环记录、真实开库与迁移器。全仓检索 SessionInboxRunner、enqueueAndWake、SessionWakeHub、waitForUserMessage、waitForPeerPromptOwner、beginStandby、SessionStatus、HarnessPort、wakeup、session_prompt_owner、SessionPromptOwnerTable、数据库定义生成、DATABASE_MIGRATIONS、OCV2 与测试及旧决策。未委托。普通会话与 Mission 的两条车道、后台进程和子代理结果、原生操作、外部数据库提交、启动与停止交接走这些入口。Task 根与工作代理另有直接消息和控制唤醒；保留其执行、重试、终态、压缩和控制租约判定。
- 复现证据：同进程第三次明确只排队时已有待机持有者，实际流式请求仍从 2 次增加到 3 次。两个真实进程共用隔离项目及数据库，外进程只排队也使主进程请求从 1 次增加到 2 次。主动提交时持有者已完成，提交方读取相同的最终事件 10 后再等 3 秒，仍持有排空任务，未退出。原因是非唤醒选项只控制是否另起驱动，入队始终通知、待机又把任何排队项当成唤醒。远端持有者待机时没有未完成助手行，提交者误启动无指定回复目标的第二个循环，随后等到持有进程退出。只过滤本地事件会被跨进程变更和其他通知打破。
- 方案保留队列唯一事实，给已有物理持有者增加 inbox_wake_seq，记录该代次明确要求处理到的队列序号。只有新主动提交、提升或显式恢复能申请，异步重试复用先前事实。待机检查当前代次和请求范围，保留执行中按安全边界接纳两车道的能力，停止释放和进程更替时不转移旧唤醒权；无主时沿用本地排空入口。对已确认的远端持有者只发一次数据库唤醒，不再新建等待其退出的排空任务。继续核查空闲跟随、失败和跨进程请求期间的状态。禁止靠轮询时延、预置提示或全进程标记辨别意图。
- 存储使用 OCV2 版本 3 增量加列，旧行初值 0，既有不可变队列历史、消息、所有权和项目均须保留。修改前已保存实际 v1、v2 建库脚本，核对原版本输出及真实旧库自动备份、升级、再开、换代与数据。只操作测试库。验收包括首次和待机、主动/被动、外进程重开、显式恢复、连续输入、停止交接、压缩与目录隔离、迁移及当前检查器。不变更外部协议字段、界面、用户数据库、凭据和发布。
- 版本 1 与 2 建库脚本分别保留 338749 和 338910 个编码单元，逐字与改动前一致。两版本旧库都由正式开库器完成升级、重开、数据库身份与原文和事件保留，物理持有者仍是同一代，新增游标归零，自动备份可读。迁移与数据合同 48 项 186 条断言通过。持有者竞争测试最初期待旧整行，按实际默认序号修订后同项目身份回归共 4 项通过，身份比较仍仅采用原代次与进程。会话回归初次 59 项通过，新增恢复用例误引用局部变量，改为实际会话目录后六文件 60 项 415 条断言全部通过。类型、文档、架构索引、租约、迁移回放和差异检查通过。
- 单进程保持待机时仅排队输入保留，已有 2 次请求。双进程同时使用同一真实项目数据库和本地流式服务，持有者已待机：仅排队保留一条且实时与持久游标都在 7；显式恢复收到事件 8、9、10，主动送达收到 11、12、13，实时与回放完全一致，均正常退出，双方空闲。第 102 轮 29b5b1d3e 已经由并行推送进入上游。继续实测两进程同时从无主会话启动，均读到 10 个事件但提交竞争失利方等到 21 秒才被探测器取消，入队时尚未存在对方持有者。下一轮收敛实际争用。

## 第一百零四轮 Recall 与计划：两个进程同时启动同一会话

- 延续总目标。复读 02-data、03-control 和 101 至 103 轮。检索 SessionPrompt.loop、SessionLoop.loop、LoopInput、SessionPromptState.enterLoop、admitStart、acquire、waitForPeerPromptOwner、resume_existing、SessionInboxRunner、控制与成员调度、摘要、Shell、权限恢复、执行结算及测试。未委托。指定用户回复、摘要来源和控制号的等待方要等原始结果，队列启动只需一位持有者接手。本地与远端不能分别持有，已有取消和准备结束屏障须先结算。项目身份和会话种类沿用同一入口。
- 两个真实 Bun 进程同时提交同一个尚无主的隔离会话，分别跟随到空闲。双方获回执时均已有两条输入、序号为 0。实际只有两次流式请求、两个有效助手终态，队列顺序为两次入队和两对认领准入。失去竞争的一方已经读到最后的事件 10，排空任务仍未结束，跟随到 21 秒后因探测器取消才退出。原因是唤醒时各自判断为无主，稍后真正申请执行权时已有另一持有者。原入口走 waitForPeerPromptOwner，队列没有绑定要等的回复或摘要，只能等对方进程退出，正常待机不会退出。本地争用也可能挂接没有特定回复目标的回调。
- 计划在同一主循环入口区分队列启动和等待结果。取得持有权时在同一事务读取队列最新序号，为本次明确安排的队列驱动登记处理范围，使其他订阅者在助手出现前也能看到接手。队列驱动遇到已有执行者时返回明确交接结果，不附加等待，也不二次启动。正常回复、手动摘要、重试、指定执行轮次、同进程残留与真正死亡接管保留原约束。覆盖待机、同时启动、空闲退出、回复与摘要、取消清理、跨项目和重启。复用第 103 轮列，无额外持久格式、公开协议、模型、权限或界面变更。
- 修复后交换先后顺序各跑一次。A 或 B 均能成为唯一物理持有者，两种顺序各 2 次流式请求、2 个完成回复、2 对认领和准入。双方实时跟随均自然停在序号 10，排空承诺都结算，待机进程和无持有者进程均为空闲。补充本地交接和新持有者接管版本、变更代次的竞争回归。六文件 42 项 312 条断言通过，含原跨进程指定回复、摘要、失主接管、失败历史与收件测试。类型、文档、架构索引、租约与差异检查通过。第 103 轮 85015d12a 已推送。下轮核查回执至持有者接管之间的停止。

## 第一百零五轮 Recall 与计划：提交回执到持有者接管之间的停止

- 延续持续迭代目标。复查 03-control、收件、停止交接、跨进程与运行时结算记录，检索 RuntimeExecutionSettlement.reserve、SessionInboxRunner.scheduleDrain、activeDrains、bindSettledPromptCancellation、activeAsyncUserTurns、notifyAsyncTurnWake、SessionHarnessDriver、SessionPromptState 的预检及取消、abortSession、原生控制转发、SessionWake、Task/Mission/Session 入口、队列重放和恢复。未委托。运行时关闭已有预留取消入口，但用户停止只核对本地已建立的 Prompt 持有者。队列驱动只留完成承诺，异步 user_turn 只留数字，预留未直接参与会话停止。工作代理、Task 根、持久唤醒与 Mission 关闭有各自的精确执行收据，不能按全局种类取消。
- 同一隔离项目经真实 HarnessPort 及本机流式服务，拿到回执立即提交中断，执行阶段均为 absent。队列一条、两条分别仍执行 1、2 次。清空后附加的被动输入被已取消的旧驱动执行；异步 user_turn 两种停止都仍发出一次请求，停止回执说 aborted 但 interrupted 为 false。已进持有者时由原屏障处理；重复中断、取消后新提交、清空时点以及不同会话和项目需要隔离。
- 方案将两处已有本地后台工作记录合并为按会话、目录持有实际预留与完成承诺的集合。启动前停止只取消已接受的那些预留，取得执行权前复核取消信号，释放时只删除本次记录；保留已有持有者的取消屏障及停止后主动输入的显式恢复。复用 SessionWakeHub，删除额外计数和异步监听表。默认停止保留输入，显式清空保留之后的被动提交，直接消息身份仍可读。检验启动、停止后恢复、连续两次提交、直接用户消息、取消交接和跨项目服务，单独复核先前未回答的规范输入对下一轮的影响。无存储升级、凭据、界面或发布改动。
- 修复前三项聚焦回归均失败，改后三项 11 条断言通过。独立四组队列实验：默认停止保持原输入并空闲，明确清空时结束，清空后被动追加保持驻留，后来主动输入才按顺序提交原输入与新输入。一次回执后立即停止的直接消息在默认和清空两种情形均保留唯一用户行、零模型请求，连续两次排队立即停也保留两项。多步异步与空闲两项 33 条断言，其余会话、事件、路由与跨进程控制五文件 48 项 359 条断言通过。类型、文档、架构索引、租约与差异检查通过。第 104 轮 2f3b13407 已推送。早停直接消息后再唤醒队列，会独立重答上一条输入，下一轮对照直发解决。

## 第一百零六轮 Recall 与计划：队列启动不单独重答早停输入

- 延续总目标。复查 03-control、早停与批量输入记录，检索 SessionHarnessDriver 的 user_turn、steer，SessionPrompt.prompt 的 noReply、pendingDelivery、deliveryLane、currentUnacceptedInputBatch、failedAcceptedInputBatch、partitionPendingDelivery、collectLoopState、isSettledReplyToUserMessage、SessionPrompt.drainInbox、tryAdmitNextTurnInbox、指定回复、摘要控制、运行时契约与重试测试。未委托。直接消息的真实用户行应完整保留；已准入过的队列输入、待交付重叠消息、有明确回复目标和执行控制的轮次不能被合并或抢占。
- 实际异步 user_turn 回执后立即停止，再用队列发新输入。首次请求只含早停消息且生成单独回复，第二次请求才看到新输入，总共两次。相同条件第二条走直发，实际一次请求携带两条消息，规范回复 parentID 是第二条，acceptedInputMessageIDs 包含两条原编号。根因是主循环只有在历史没有用户行或上一条有已结束回复时才优先取队首，遗漏队列启动之前已持久化却尚未获得任何回复的直接输入。模型回复前的取消不应凭空产生一条助手消息。
- 计划沿用相同的批次判定与真实消息，在队列启动的第一步允许历史末尾未绑定回复的普通直接消息和本次队首一并交付。仅在当前队列是启动来源且暂无直接投递、指定回复或恢复控制时采用，保留已认领轮次、跨会话待机和正常工具链的边界。不改变原始历史、持久格式、模型请求方式、公开协议、界面或权限。验证对照中的消息与请求编号、连续两次排队、早停后显式恢复、原待交付、失败重试及压缩。
- 新用例改前读回用户、助手、用户、助手四条，改后为用户、用户、助手三条，7 条断言通过。独立本地流式请求正文与直发一致，均为一次请求，两条输入编号均保留，回复的父消息精确指向新队首。再次对照跨进程被动、显式恢复和主动三轮，分别保持 7、跟随 8 至 10、跟随 11 至 13，真实回放和即时跟随相同。两进程同时启动再次验证完成两项，双方自然停在 10。第 105 轮 7e5111113 已推送。
- 活动收件、直接待交付、双车道、会话执行轮次、失败历史、单人与并行恢复压力、压缩待机唤醒七文件共 66 项、360 条断言通过。后端类型、文档、架构索引、租约和差异检查通过。全程使用隔离项目和本地服务，未启动用户程序或外部模型。

## 第一百零七轮 Recall 与计划：停止期间的跨进程输入交接

- 2026-12-15 延续首段要求。前轮有实质进展，本地与远端均核实为 33fa057c9。开工 179 项无关面板、产物、记录与属性文件保持原状。复读 02-data、03-control、continuous-goal、12 月队列和本记录的第 98 至 106 轮。检索 postCancelWake、deferSteer、scheduleDrain、SessionPromptOwner 的获取、回收和释放、beginTermination、cancelMatch、finish、SessionInbox 的准入、恢复、计数、队列排序和唤醒、SessionWakeHub、用户、后台进程、子代理、控制转发、Mission 关闭、Shell 与权限恢复、Task 根、迁移和测试。未委托。
- 隔离项目先提交 earlier，再以真实取消收据保持旧持有者尚未释放，另起 Bun 进程经同库提交。两次实验中本地新请求可恢复并完成两轮，远端提交后的游标确已从 1 到 2，持有者释放后却停在两个 enqueued，真实模型调用为 0。跨进程 resume 的游标与停止前相同，也未被接手。跨进程 next_step 更正还保留在中途车道，会抢到旧输入之前。本地正确顺序为 earlier、after。被动提交应保持两项驻留。
- 根因是待机用持久游标，而停止仅使用按会话的进程内集合，释放删除游标。另一个进程看不见 closing，同一代次不能区分停止前的 1 和停止后的显式再请求 1。不能简单重放所有游标，会自动重启停止前的工作。计划加入当前持有者的关闭状态，关闭边界按代次原子清除旧游标；主动提交按库中状态安排车道，释放原子带出仍属于该代次的新唤醒。在原项目发起一次接管，范围限定到仍在队的原序号，保留失主显式恢复和新持有者隔离。删除全局集合和可选回调，旧驱动正在退出时仅在对应工作上保存再次调度请求。会话删除以及强制清理不重启。Task、Mission 独立取消与终止授权不变，活动控制、重试、目录和停止后被动入队均需复验。
- 通过 OCV2 第 4 版增量加列，保存了旧版 1、2、3 的真实脚本，升级保留原身份、游标、队列、消息和备份。验收比较单进程与双进程的主动追加、更正、显式恢复、被动提交、重复停止、回滚、换代、真实流式请求、待机及既有删除与项目隔离行为。仅用隔离库和本机服务，无用户数据库、权限、模型接入、界面或发布改动。
- 已按代次原子关闭及删除并读回，移除进程内 postCancelWakeLatches、回调注册、调用端 deferSteer 和旧循环末尾重试判断。等待本地驱动释放的补发只附着于该次预留，释放前再次检查队列范围。正常收尾、重复停止、强制释放与新一代持有者区分处理。放入重试测试的故障点随原子释放入口迁移，保留两次尝试与完整资源状态验证。
- 相同隔离双进程回放普通输入从 0 到 2 次，跨进程更正与本地均产生 enqueued、enqueued、moved 及两对 claimed、admitted，规范消息请求依次 earlier、after。重复序号的显式恢复从 0 到 1 次。被动追加、二次停止、删除原请求再被动追加分别留存两项、两项、一项，均处于暂停。旧版 1、2、3 的建库语句与事先保存文本逐字相同，生产开库与数据回放 49 项、项目及持有者 4 项、队列与路由等 49 项、Harness 2 项和故障释放重试 1 项通过。后端类型、docs:check、架构索引、控制租约和数据库迁移检查通过。
- 另跑执行取消、两个项目各自的失败历史回放和独立进程执行权竞争、死亡接管与摘要控制等 13 项全部通过。复核找到另一个时间窗，驱动已登记但尚未获取执行权时单独撤回条目可能带走后来的仅排队输入，转下轮处理。

## 第一百零八轮 Recall 与计划：启动期间撤回输入

- 延续首段问题挖掘与减法要求，上一轮 caa38a3f7 已提交。复核 02-data、03-control、连续目标、上述停止交接与第 103 至 106 轮。全仓检索 drainInbox、enterLoop、admitStart、SessionPromptOwner.acquire、withPromptOwnerCapture、SessionInbox 的 membership、remove、removePendingByRequestPrefix、clear、requestResume，及 Harness、后台进程、子代理、控制器、Task、Mission、Session、调度器与路由的实际调用和测试。状态干净限本轮文件，无委托。
- 使用真实 Harness 提交、原数据库写入与本机流式应答。启动已回执，持有者尚不存在，清空、移除单条、按后台请求前缀撤回后，仅排队的新输入均单独调用模型 1 次、被写入规范历史。正向对照为编辑后发送 edited、重新唤醒发送 later wake、显式恢复发送 park this 各 1 次，仅排队再主动唤醒发送两条。问题可在每个独立新项目复现。
- 之前只在登记驱动和停止时检查范围，异步工程初始化、等待上一代释放后，持有权事务仍以布尔值读取最新事件序号，把后提交的被动项认作原始唤醒。计划移除该次查询，使用该驱动的有效唤醒序号，登记后启动前的新主动请求可扩展范围。在原执行权事务内按不可变入队序号验证，撤回时结束本次启动。编辑不换身份，新提交、显式恢复、失主接管、已有本地和远端持有者交接及先前停止授权继续生效。重用队列成员和事务，保持正常运行中的安全边界消费。独立 Task 和调度激活、Mission 开启、重启后的显式恢复及直接消息不从此入口自行取得唤醒。核对同会话合并、不同会话和项目隔离、停止、清理与重试，无新存储格式、界面、外部依赖或发布。
- 结果。持有者事务调用本次驱动的 inboxWake 核对当前队列，直接登记该次请求范围。撤回时回滚这次准入，取得执行权后才分配本地目录状态。七种原序列再跑，清空、单条移除、前缀撤回各保留原位的 park this，调用从 1 到 0。编辑、重新唤醒、显式恢复分别交付 edited、later wake、park this 各一次，被动再主动按原顺序各一次。新增三种撤回后按原条目标识显式恢复的正向回归。队列、路由、持有者、失败恢复、跨进程等 47 项和故障释放、收尾 2 项通过，类型、文档、架构、控制租约与迁移检查通过。第 107 轮已推送。

## 第一百零九轮 Recall 与计划：按实际发送的流式请求判断压缩

- 延续问题挖掘与轻量化目标。复核 03-control、05-config、06-provider 的有效输出、自动压缩与最终请求容量、12 月 13 日准入和估算复用记录、14 日 Harness 对齐、当前第 99 轮附近大窗口调查，以及 0abbe9bba 和 3aca5861a。全仓检索 ContextBudget、CompactionOverflow、MAX_CONTEXT_TOKENS_DEFAULT、PreparedRequest、capacityTokens、requestState、beforeRequest、admitTurn、SessionProcessor、LLM.prepare、predictiveCompactionDecision、maxOutputTokens、实际 usage、最后一步与注入流适配器。无委托。
- 真实 SessionProcessor 与本机流式应答服务，模型组合窗口 120000、目录输出 100000，参数钩子将实际 max_tokens 设为 20000。核实发出请求为 20000、准备后可用 100000，存储用量 84900 输入和 100 输出，处理器却给出 compact。对照输出 30000 时可用 90000，同样用量确应压缩。实测数 89999、90000、90001 时只有等于阈值的预测 skip 与实测 true 不符。三文件原测 21 过 1 败，缓存计量 231000 在当前百万窗口不足 90%，沿用了过期默认上限。
- 原因是准备、预测、服务端完成和反应式终止分别重算。处理器单独异步重读配置，用目录输出而非请求输出。预测使用向下取整后严格大于，实测在达到时触发。计划由 ContextBudget 形成一次请求的可用容量、自动开关及达到阈值的最小整数，最终预测、实测和诊断共同消费。保留准入前的初步判断和相同内容只计费估算一次，保留显式硬上限与 auto=false、已压缩来源防重、摘要作者、计费累计及最后一步契约。删除单调用者 compaction-overflow 包装和无引用旧别名，更新测试适配器。测试两档真实输出、实际用量、精确边界和非整阈值、显式缓存窗口、工具预算和流式回归。没有新的数据库、调度、外部凭据、界面、依赖或发布要求。
- 同步复核发现 prepareMessages 仅剩内部字段定义与自调用。461d9856a 引入，3f77d9c03 已移除唯一调用方。删除该旧分支，锁定准备时的消息数组，保留估算、实际调用和逐步复核使用同一数组的契约。上轮推送检查期间工作区正在切换接口，首次类型检查拦截调用方与旧字段，完整改动后需重新运行。
- 最终请求按实际参数生成 contextBudget，自动压缩关闭时仍保留硬容量，达到阈值时预测和实测按同一整数触发。处理器直接读该对象，删除旧包装、无人调用的消息回调及旧别名。控制服务真实收到 20000、30000 两档输出，均存储 84900 输入、100 输出，总计 85000。对应处置为 continue、compact；20000 输出下用量达到 90000 和 91000 均为 compact。89999、90000、90001 两条判断一致。修复过期缓存测试，在显式 256000 容量核对 230400 触发值与实际 231000 用量。
- 预算、流式准备、工具上下文和主循环等 46 项，估算复用 1 项，完整性与跨项目恢复 32 项通过。后端类型、文档、架构、控制租约与迁移检查复跑通过。后续调查发现，长输入可能在运行参数钩子之前即按较小的目录预算触发预准入压缩，将单独检验。

## 第一百一十轮 Recall 与计划：按最终请求准入，避免压缩唯一输入

- 延续首段目标。上轮 4e194678f 解决完成时的重算，开启执行时仍有预判。复核 03-control、06-provider、12 月 13 日准入与估算缓存记录，查全 admitTurn、ensureTurnAdmitted、preAdmissionSnapshot、beforeRequest、deferred、SessionProcessor 的错误与重试、Session.beginAssistantReplyWithCommit、SessionCompaction 的输入选择、Task 根消息、Mission、Session、权限恢复、摘要、请求适配器和相关测试。无委托。
- 真实单条用户输入、本机模型、组合容量 120000、显式上限 120000、90% 触发。初次未配置摘要模型，补齐后按两种目录默认值复测。相同 84690 词元请求和相同 20000 输出钩子，目录 100000 时在钩子之前按 81000 触发，0 次请求、历史仅用户、报 SessionCompactionMaterialUnavailableError。目录 20000 时钩子执行 1 次，实际输出 20000，历史为用户和成功回复。91690 在两档下均触发错误，但仍能放入 100000 容量。原来先以不完整的消息及输出估算，提前决定是否准入，再在请求准备后第二次判定并补删空回复。另一个原因是压缩首条用户锚点之后的历史，而预测没有检查锚点之后是否有材料。
- 计划只在最终准备后判断一次，消除旧预判断、请求比对、快照及预写再删。真正发送前在原事务接纳回复与用户上下文，保留预算错误与准备失败的真实终态，未发出请求的准备重试不写空回复。保留已进入执行后的重试清理和既有 Task 根因果消息。预测和压缩共享首条用户之后的材料判定。没有可替换历史的单条消息，在硬容量内正常发送，超显式硬容量给出预算错误，无显式上限仍由服务端裁决。人工摘要请求、已有摘要与保留尾部、活动线程和独立项目需复核。验证最终请求实际参数、事件顺序、失败与取消、主循环、重试、任务和多项目恢复，保持流式、无新持久化、界面或发布。
- 首次实跑在参数钩子之前按真实错误终止。追到 withLLMActivity 在准备前发出 started，recordProviderActivityEvent 当时找不到尚未接纳的助手。复核 activity.ts、provider-activity-facts、02-data、task-control-plane、恢复与跨进程写入测试。保留原活动的真实开始事件和身份，实际发起前且接纳成功后落库一次，原活动内的重试复用，只有该请求配对原终态。准备阶段让位给压缩时没有物理请求，失败由真实消息终态承载。保持激活校验、记录不可变性和执行前写入。
- 修复后同样三种长输入，84690 和 91690 各执行一次参数钩子并以 20000 发起一次流式请求，均留存用户和正常结束的助手消息。105690 超实际容量 100000，返回并保存 PromptBudgetOverflowError。普通准备异常保留助手真实错误；钩子期间停止返回 ExecutionCancellationError 并保留未接纳的原用户输入。模拟 ECONNRESET 后，独立重试用例显示钩子执行两次，本机服务收到一次请求，存储一条 done、attempt_count=2 的配对记录，助手接纳原输入。原错误文本 connection reset 与实际 ECONNRESET 的分类不同，重试实验以现有活动分类识别的错误完成。
- 核验。预算、准备与主循环 35 项，最终估算次数及压缩前真实事件顺序 2 项，跨进程请求记录、重试、摘要完整性与尾部恢复 41 项，Task 真实入口、权限与取消 24 项，队列交接 4 项，物理准备中断与跨进程摘要、死亡接管 4 项全部通过。增加准备重试的持久回归后重跑流式文件 8 项通过。第 108、109 轮重新检查并推送成功。
- 最新后端类型、docs:check、架构索引、控制租约与数据库迁移检查通过。下一轮跟进同一个连接错误在结构化错误码和英文消息下分类不同的现象。

## 第一百一十一轮 Recall 与计划：连接错误的实际重试与消息记录

- 续首段要求，ee93e3253 已提交。沿上轮控制实验复核 06-provider、task-control-plane、activity、stream-activity、Message.fromError、ProviderError、processor、真实传输观察、流中恢复与诊断用例。全仓查 transportErrorFacts、isTransientTransportErrorCode、STREAM_ERROR_CODES、ECONNRESET、EPIPE、UND_ERR_BODY_TIMEOUT、DefaultLLMActivityPolicy.classify、withLLMActivity、APICallError 及 c9d463b6b、735c0d5f3 等历史。无委托。
- 实际隔离流式回放。参数钩子抛出带 code=ECONNRESET、文案 connection reset 的异常，只执行 1 次准备，请求 0，助手保存 APIError。改为值为 ECONNRESET 的文案则执行 2 次准备，真实请求 1，响应成功。独立调用 Message 与重试策略确认，带结构码的连接重置、响应体超时和 EPIPE 都投影 retryable=true，运行器却为 unknown、不可重试。真实关闭的本机临时服务产生 ECONNREFUSED，文案被识别，作为正向对照。
- 原因是传输诊断和消息投影读错误码，实际执行只用消息文本的一部分匹配。计划复用现有只取自身数据属性的 transportErrorFacts 及同一错误码集合，让消息、诊断、重试策略共享结构化语义。保留服务端类型和状态、明确取消、主机错误、证书、流协议及已有文本错误的独立优先级，检查嵌套 SDK 调用、已有工具效果、同一活动内的恢复与结果。范围覆盖共用活动的模型调用，不修改重试次数、退避、任务调度、数据结构、界面、外部服务或发布。
- 复用 transportErrorFacts 的自身数据属性读取并直接调用已有错误码集合判断，删除重复类型断言和消息边界单独读取。重放不含错误码的原始英文消息和相同 code，准备从 1 次失败变成 2 次后成功。服务收到 1 次流式请求，库内为原用户、1 条完成助手、done 且 attempt_count=2。准备前用户取消与非网络错误分别维持 ExecutionCancellationError 和助手 UnknownError。实际本机连接拒绝、三种结构码和嵌套调用的活动策略均为 network、可重试，与消息事实一致。活动、输入准备、工具执行后恢复、取消与诊断 28 项及特殊错误映射 1 项通过。
- 传输诊断、真实本机拒绝和取消 5 项、服务超时和证书策略 1 项及后端类型、文档、架构、控制租约和数据库迁移检查通过。第 110 轮已确认推送至上游。

## 第一百一十二轮 Recall 与计划：投递前的执行事件冻结后续输入

- 2026-12-15 延续首段目标。上轮已实质推进，开工核实 main 与 origin/main 同为 e0e8bef96。181 项既有队列编辑、面板、产物等变更保留，无委托。复读 02-data 的批次接纳与不可变性、03-control、06-provider 的准备顺序、task-control-plane、12 月 12 日视觉审计缺陷 12 及第 110、111 轮，追到 cadef2799、b068fd9af。检索 pendingDelivery、beginAssistantReplyWithCommit、beginExecutionOccurrence、SessionStatus.set、verifiedOccurrences、status-publication、session-delay、待机、重试、持有者与控制中断、Task 根、Mission、子代理、Shell、进程重启和多项目测试。
- 在隔离库和本机流式服务中先完成一轮回复，保持原持有者再提交。普通短回复正常。第二条输入在准备期间遇连接重置，准备重试成功却发出 0 次请求；或先触发 97729 词元的预测压缩，摘要已完成，回复失败。两次同为 session/index.ts 清除 pendingDelivery 被 task_root_source_message_no_update 拒绝。实查用户仍 pendingDelivery=true，protocol_event 已按本条 inputMessageID 分别写入 retry、streaming 后又写 terminal。没有 Task 也会发生，触发器按关联事件冻结真实用户内容。第三组 503 后改输出上限则另有未完成的助手与 done 记录，留下一轮独立解决。
- 旧修复仅移除了循环提前发送 streaming 的一处调用。状态层把持久存在等同于可发布，缓存了尚未接纳的身份。摘要处理器或准备重试先发状态仍能冻结输入。计划在共用身份验证处仅缓存可发布的输入，待投递期间保持物理持有者连续活动，正式接纳事务后重新验证，并保留已接纳者的状态、终态与隔离。已投递状态不会逆转。保持真实消息、数据库不可变约束、模板与调度策略，不提前消费或绕过触发器。验证实际双轮输入、重试、预测摘要、取消、正常与终态、多项目、同进程及跨进程恢复，无界面、发布和迁移。
- 统一以当前库中同会话的真实用户消息读取时间与投递标记，只有已接纳的时间线身份才进入原缓存。未接纳时保留物理持有者活动，下一次发布按提交后的消息复核。无需新增状态表、放松触发器或另写事件。短回复、重试与历史摘要的跟进输入均由原编号接纳，投递计数归零，协议为 streaming、streaming、idle。重试完成活动 attempts=2，摘要后的正常回复为 1。保留的长用户原文在摘要后仍估算 97729，消除写入错误后暴露了过早的 PromptBudgetOverflowError，另轮解决。
- 新测试最初同一用例创建再销毁两个相同 Git 身份的项目，第二个复用已清理的根路径，改为两个独立测试。类型检查指出通用消息存储类型未保留用户字段，改为在同一查询只取投递标记与时间并核对身份、角色。后端类型、文档、架构索引、控制租约与迁移检查复跑均过。高负载下首个单步流式测试耗时 35 秒触发其 30 秒限制，保留原限制重跑 12 秒通过。投递、预算、Mission 31 项及状态和唤醒 3 项全过。任务根与多项目取消 24 项通过。
- 真实跨进程死亡接管通过，另外两个场景在与其他检查并行时均触发总计 90 秒的测试限制。降低并发后，重复请求与排队同一持有者交付 1 项通过，独立重跑跨进程待机摘要 1 项 13 条断言、77 秒通过，保留原 90 秒总限制与逐阶段限制。没有降低检查要求。

## 第一百一十三轮 Recall 与计划：物理重试不能撤销已发送的回复

- 延续首段目标，复核 02-data、03-control、06-provider、task-control-plane、前两轮及 12 月 13 日准入与压缩方案。全仓查 AgentLoop.executeStep、beforeRequest、requestState、LLM.prepare/start、applyRequestHooks、recordValidatedBudget、prepareStep、SessionProcessor 的 pendingStart、requestDeferred、admit、原活动重试与中止、恢复事实、Task 根和 Mission、Session、单步摘要、已保留尾部、控制消息及回归。无委托。
- 同一真实会话先完成短输入。后续长请求第一次实际发出，本机服务返回 503。第二次准备时钩子收紧输出预留到 30000。84729 只超过新自动线 81000，95729 还超过新硬容量 90000。两种均在同一次物理重试前转为预测压缩，最终都发出 3 次请求，已发出的原助手却没有结束时间、正文或错误，活动标为 done、2 次。参数不变时有两个物理请求、原助手正常终止。初次单输入也能正常重试。
- 根因是每次物理准备都能返回 deferred，外层据此把已发送的活动当未发送的空操作，活动层按正常返回写入成功并跳过助手收尾。计划仅在本步骤首次准入前考虑预测压缩，重试继续执行实际参数钩子、精确预算和最终硬容量检查，沿用已接纳的消息、活动与正常失败或反应式压缩路径。未发送前的准备重试仍按最终请求预判。检查外部取消、含已执行工具、真实 503、跨项目重启、独立 Task/Mission 的执行归属与确认溢出。无界面、授权策略、存储格式或交付改变。
- 仅在活动尚无已放行请求时判断预测压缩。每次实际重试仍按最新参数完整估算、记录预算、验证硬容量。回放相同服务的四组请求。超自动线保留同一助手并实际发出 20000、30000 两次，1 条 done 回执标记 2 次尝试。超过硬容量时最新请求在最终检查发生 ContextOverflowError，原助手以 error、完成时间、failed 和 context_overflow 结算；之后一次摘要与一次回复正常终止。参数不变及首条单输入也各自完成原助手回复。两组 503 与主循环、取消、延后准备共 9 项通过。另 12 项涵盖真实 Task 溢出、重试、已执行工具、外部停止、跨库重开、项目隔离和尾部恢复。
- 后端类型、文档、架构、租约、迁移检查通过，第 112 轮已推送。在下一轮追查新会话和已有完整摘要时同等容量不同判断。

## 第一百一十四轮 Recall 与计划：摘要后的自动阈值与硬容量

- 续首段目标。复核 06-provider、02-data、任务控制面、压缩窗口与尾部恢复记录、最近三轮验收。检索 predictiveCompactionDecision、alreadyCompactedPromptBudgetError、compactionAnchorIndex、hasCompletedCompactionForSource、hasPostCompactionMaterialForSource、hasUncompactedRetainedTailForSource、SessionCompaction.process、基于真实活动的重试、Session 控制重放及单步错误用例。无委托。
- 第 112 轮修复待投递的数据库错误后，隔离同一模型和实际输出 20000 对照。新会话的 97690 可正常发送，已有短回复的会话对相同用户输入先成功生成一份摘要，但压缩前后仍估算 97729，随后只写 PromptBudgetOverflowError。两者可用上限 100000，自动触发线 90000。105690 和 105729 两组均超硬上限并正确拒绝。另一历史有大量助手正文，94769 可压缩为 11779 并完成回复。
- 原因是不可再次压缩时有两套不同判断。只有首条原文时看实际硬容量；已有完整摘要后无论实际容量是否足够，仅凭配置过上限就终止。计划合并无可替换历史时的预测处理，区分已完整覆盖与有新材料、可压缩的尾部。平台报错后的反应式终止仍据真实错误处理。保留固定系统与工具声明本身过大时的错误、显式上限和自动开关，复验真实流式新会话、摘要、跨项目尾部恢复与 Task 根控制。仅修改预算判断与测试文档，不动持久层、配置、权限、界面或发布。
- 已合并预测和反应式判断所用的完整覆盖条件，保留新材料和尾部的可压缩性。重复四组流式请求，97690 与 97729 均正常回复，后者先生成一份可复用摘要。105690 与 105729 均按真实容量返回 PromptBudgetOverflowError。所有助手和活动均已结算。预算、主循环与尾部跨项目恢复 33 项、真实准备与请求 7 项通过。Task 六种触发场景中三项初次超出测试框架的 45 秒限制。分组复测后服务端溢出 37 秒、工具用量 33 秒、预测 20 秒分别通过。六种均按原条件完成。改动后执行的后端类型、文档、租约与架构检查通过，第 113 轮已确认推送。

## 第一百一十五轮 Recall 与计划：执行事件按输入和持有代次收敛

- 延续首段持续目标。复核 02-data、03-control、06-provider、task-control-plane、12 月 12 日投递事故和 14 日状态缓存记录，查 SessionStatus 的三个按会话保存的表、beginExecutionOccurrence、set、finish、历史终态、取消与替换、SessionLoop、SessionProcessor、Task、Mission、子代理、Shell、调度唤醒、跨进程、重启接管、前台等待、protocol/store、message-bridge 及 2e95db440、b068fd9af 与相关测试。无委托。
- 库中普通请求的协议事件为 streaming、streaming、idle，真实 503 为 streaming、streaming、retry、streaming、idle。首两行同一 user、相同 task 归属，完整载荷逐字相同。真实持有者实验连续两次发布相同 streaming 和相同 retry，订阅和落库各 6 次。第一代 terminal 后释放，第二代接管同一真实输入，发布 streaming、idle 后本地读取仍连续 terminal，第二代新增事件 0。这会使界面和等待者把重试执行当成已结束。
- 原因为持有者、已验证身份与状态分存，换代只按输入标识清理状态；仅合并正在发布中的活动或连续 idle，已完成的同值 streaming 会再次落库。计划按原会话和输入、持有者的执行轮次集中保存时间线身份和状态。保留预准入待投递校验，合并同一轮同任务的相同状态，真实重试和恢复、换人和历史结算保持可见。发布失败只回退原对象，防止旧异步回调覆盖新轮次，维持重入订阅的无环等待。复核真实协议序列、跨代、多个会话、清理、任务生命周期、重试、终态与并行取消。无数据迁移、界面改动或发布。
- 已将输入身份、持有者、验收后的时间线顺序、任务归属及状态集中到原执行记录，移除另外两个按会话保存的表。当前轮同一归属的同值通知复用正在进行的发布，已完成时直接返回。只按同一状态对象恢复失败，重入时更新原发布对象，避免旧发布重新占用新发布位置。
- 同一隔离真实输入第一代订阅与落库同为 streaming、retry、streaming、terminal，第二代恰为 streaming、idle。再将第一代发布延迟到第二代已经开始才抛错，原调用得到 first publication failed，持有者和状态仍为第二代 streaming。实际连接重试序列 streaming、retry、streaming、idle，准备阶段重试为 streaming、idle，对应活动均为 done 且 2 次尝试。队列输入已接纳，未完成助手 0。
- 执行轮次、历史终态与任务活动初跑 12 项通过，跨项目隔离与全局事件流两项在 30 秒总时限中断，分离后按原限制通过。状态、唤醒、Mission、取消、双轮准备与重试 11 项通过，平行取消初次在 30 秒限制中断，和新增的延迟发布、换代回归一起再跑 3 项均通过，平行取消 15 秒。
- 补录回归后再次通过后端类型、docs:check、架构索引、控制租约及数据库迁移回放检查。

## 第一百一十六轮 Recall 与计划：异步订阅回调与并发结算等待

- 2026-12-15 续首段需求。上轮有实质进展，本地与远端 main 均为 f7b11b1c4，工作区 173 项既有删除或属性文件保持原样。复核 02-data、03-control、task-control-plane、上轮记录、12 月 12 日取消与状态审计和 ca57fe69d、388b73f01。全仓查 SessionStatus 的 set、executionOccurrence、代次切换、release、publishSettledSessionTerminalStatus、Bus 分发、项目活动与上下文、message-bridge、Mission 终态、Task 恢复、调度、Shell、子代理、控制唤醒、串并行输入与取消、重试、重启与跨项目测试。无委托。
- 实际隔离项目、真实 Bus 和 protocol_event。订阅者先让出一次异步执行，再对同一输入调用 set 并等待，streaming、retry、idle、terminal 四种均只能靠实验中的 150 毫秒探针打破循环。外部相同调用应继续等待。当前输入触发旧输入的历史结算，历史订阅再确认当前输入也出现同样等待。并发结算旧输入两次且在订阅中确认一次，产生三行完全相同的历史终态。并发恢复调用遇到尚未发布完的当前终态则直接返回成功，外层稍后真实失败并恢复到 idle。
- 发布表起初的已完成占位只解决同步栈，异步回调拿到的却是等待该回调本身的完成承诺。历史输入没有进程内当前状态，重复确认错过合并；恢复入口还绕开了对在途终态的等待。计划用项目现有 Context 记录嵌套发布的精确身份，订阅链内确认祖先直接完成，外部仍共享真实发布及错误。并发历史结算复用原发布，不改变当前输入。恢复走同一状态入口。保留持有者隔离、项目租约、正式协议桥与真实失败重试。验证同步及异步、内外调用者、嵌套、跨代、未接纳消息、任务和项目隔离。无需数据迁移、界面改动、凭据或发布。另需复核桥接已成功但其他订阅失败时再次发布会否造成持久化重复。
- 修复后四种状态的内层确认均直接完成，外部同时调用者直到订阅放行才完成，协议中按序各有一行。嵌套确认正常返回，旧输入三次并发及嵌套确认只写一个终态，当前仍为 streaming。人为让真实订阅失败，两位独立调用者收到同一个错误，内存恢复 idle。三份测试首次在类型检查并行期间 17 项通过，两项更正超时并有一项排队超时。按原时限单独重跑三项均通过（16.3、12.9、10.7 秒），未修改超时或队列行为。后端类型、文档、架构索引、控制租约与迁移检查通过。桥接先写入而另一个订阅失败的跨进程重试另立下一轮。

## 第一百一十七轮 Recall 与计划：重试与重启复用同一执行终态

- 继续首段目标，第 116 轮已提交 8698bcf1c。读 02-data、03-control、task-control-plane、316350c5f、02b0e3ec3 和历次恢复决策。全仓检查 publishSettledSessionTerminalStatus 两入口、SessionStatus.set、latestSessionOccurrenceEvent、协议写入及事务、事件订阅、输入接受和项目归属。涉及 Task 取消、根输入、worker 交付故障、协调失败、子代理、独立命令、Mission 调用回执、连接恢复、会话唤醒及串并行执行测试。未委托。
- 隔离数据库中真实协议订阅先落库，再让另一订阅失败。同一输入重试后从 1 条终态增到 2 条，另起两个进程恢复后变成 4 条。第三进程提交 completed，原来的 error 被覆盖为第 5 条。随后同输入新持有者正常发布 streaming 和终态。内存只认当前输入且会随进程退出释放，历史结算和重启跳过了原回执检查。部分 Task 入口事前检查最新事实，跨进程在写入前仍能同时读到空值，桥只保护序号分配，无法保证同一事实只占一个序号。还有返回值问题，期间切到另一输入时再读当前状态会把已成功的终态读成 idle。
- 方案在订阅仍在途时共享完成及失败，在恢复入口依据会话和输入读取已提交终态，核对 Task 归属，保留首次真实结果。没有终态才走既有 Bus 和协议桥，写事务取得锁后再核对回执，复用追加实现，不重复发协议副作用，不吞并发冲突或错误。历史恢复不替换当前输入，新一轮真实执行仍可开启。验收同输入并发、订阅失败后重试、独立进程重启与竞争、Task 和独立 Session、已接受输入归属、跨项目与物理新代。保留历史行，既有矛盾记录按照当前投影读取，不猜测改写。无需结构迁移、前端、外部凭据或发布。
- 两个全新进程从空记录同时恢复，修复前同一输入两条终态，首次修改后为一条。额外用真实 SessionPromptState.start 建立同输入新持有者，首个状态直接为 aborted，首次修改会把它当成与前代 error 冲突的重试。SessionLoop 在接纳之后、开始输出前仍可取消。补充区分真实持有者的首次发布与事后恢复，使用已有发布上下文携带这一事实，不修改事件载荷，不要求合成 streaming。验证不同输入切换、无中间输出的新代及真实协议写锁重试。
- 再用真实持有者让首个终态的另一个订阅报错，保持同一个持有者直接重试，布尔型“首次”误判恢复后的空状态，写了两条。改成只在首次即终态的真实代次上，于写事务内记住进入这次发布前的回执身份（也包括空），失败回滚重试时只有同一前代回执能被新代替换。这个临时身份随原执行对象成功交接后释放。首轮 17 项测例中一项只创建 AbortController 未按实际入口注册持有者，写入被正确拒绝。改用真实 SessionPromptState.start 与 finish，不放松持有者校验。
- 同一输入在进程甲已结算 error，进程乙再真实执行 streaming、completed。甲再次恢复时仍返回内存 error，数据库已经是第 3 条 completed。继续让在途发布独占本次等待，在途结束后用最新持久终态校准旧进程的已结算状态，保持本地真实活动不受历史输入影响。
- 复验首次失败再直接重发只保留一行，两个新进程恢复同一终态和之后不同建议都读回原 error。新代首事件为取消时持久结果 error、aborted 各一条，真实新代运行后为 error、streaming、completed，旧进程恢复和内存都读到 completed。另让两个进程在读空后均停在真实订阅内，双方就绪才各自继续，分别提交 error 与 completed。仅一条协议终态，另一进程得到指向已提交事件的冲突，双方重试均返回该事件的 completed。未改写既有数据。5 文件 23 项、103 条断言全过，含两项目真实命令与停止、历史结算、故障 Task 与健康同级任务、序号和回调交接。后端类型、文档、架构索引、控制租约和数据库迁移均通过，第 116 轮已核验到达上游。

## 第一百一十八轮 Recall 与计划：Mission 调用方绑定和并发回执

- 2026-12-15 继续首段用户目标。上轮两笔提交均在 c57385557，远端一致，49 项回归通过。开始时 174 项既有差异，四个目标文件无差异。独立执行。已读 02-data、03-control、task-control-plane、1447c5afd 的紧凑身份约定、8 月与 10 月恢复记录、Session 读写、消息事务、Panel 创建事实与数据库约束。全仓查 attachMissionCaller、recordMissionCallerReceipt、Mission 参与者投影、状态总线、终态调用、冷启动、工作者与命令结算、创建和恢复、草稿更新、项目迁移、测试和既有身份决策。
- 实际隔离项目、未联网的本地模型目录，直接经过正式配置、调用方、数据库和会话投影。四次相同并发回执只有一次成功，三次错误地报告身份被占用。已发回执后改绑另一条真实用户消息成功，正式投影因原始父消息与调用记录冲突而失败。两个不同调用同时绑定均被允许，后者覆盖前者。未落库消息、同项目其他会话的消息和跨项目绑定也被接受。另在绑定请求发出后立即保存草稿，绑定完成后草稿已消失。双项目探针起初在项目活动内提前清理，移至两项目活动退出后重跑，结果相同且正常退出。
- 根因是调用归属先按外部快照构造，再把过时的整个 mission 对象写回。原子顶层合并不能保护嵌套的调用方、草稿和回执。回执只在异步准备前识别等价重放，最终写锁内只查占用，不认刚由另一执行者提交的同一事实。首次 Panel 创建和进程恢复共用绑定入口，常规入口已有父消息校验但跨事务。Session、Task、命令、新旧代和项目取消均走相同状态总线，只有绑定调用方的 Mission 进入本回执。任务恢复与独立命令自身不据此改写 Mission。计划用现有读事务和立即写事务核实当前项目、目录、正式用户请求与创建身份，等价绑定复用，冲突保留首个绑定。复用同一回执校验，在取模型前和取得写锁后检查，使用当前元数据和原消息事务提交。保留角色、时间、文本、正式指针与来源的严格匹配和错误类型。移除本测试里多余的模型桩及写入拦截，使用真实并发、冲突和重放。复验跨进程、草稿、取消、聊天与工作会话、真实参与者投影和启动恢复。无新增存储、迁移、界面、外部凭据、模型调用或版本发布。
- 四个同进程调用和两独立进程加一次全新进程重放已共用一条消息及一个部件。首次组合检查 7 项通过，有一项测试复用旧消息的排序标识创建另一消息而被正确拒绝，改为按正式输入新建。沿排序标识查到另一真实故障，将前一个调用方消息时间置于当前时钟后 60 秒，回执的创建时间为 1797295286213，完成、正文和指针均为 1797295226305。四个等价调用再次只有一个成功，重读也冲突。会话的追加写入会在同毫秒或时钟回拨时将创建时间推进至前一消息之后，回执却独立使用墙钟。全仓检查 upsertMessageRow、会话复制、批次与摘要写入、消息事件、接纳顺序、Task、调度、命令、回执时间比较，未发现另一通用分配入口。补充在 Session 提取当前事务内的追加时间计算，回执在最终写锁内据此构造完整消息、时间与指针。保持旧行更新和分支保留原时间语义。旧的异常持久回执没有可靠信息授权改写，保留原有严格校验。
- 修复后同进程四次并发和重读共用正式消息。两个独立进程均就绪后同时提交，第三个进程重启后重放，三次返回同一消息、部件与时间，实际各一行。不同绑定、错会话、其他项目、缺失父消息均返回明确身份冲突，原投影保持 Mission 作者和 Work 所有者，草稿完整。最后时间复验五个字段均为 1797295390126。回执与创建恢复 8 项、分支和草稿重开 4 项、三个实际中断进程恢复场景 1 项，共 13 项、69 条断言通过。后端类型、文档、架构索引、控制租约和数据库迁移检查通过。复核发现会话主循环异常路径虽等待发布函数，发布函数内部却没有等待真实订阅完成，下一轮验证执行者释放与回执顺序。

## 第一百一十九轮 Recall 与计划：主循环异常终态等待与物理释放

- 继续首段目标，第 118 轮已提交 972fce1a4。复核 03-control、task-control-plane、会话和调用回执历史、ee93e3253、ef3d31e7d、最近两轮及聚焦测试。全仓查 SessionStatus.set 和 finishPromptGeneration、Prompt.finish、waitForFinish、runAcceptedTurn、发布重入、订阅、活动租约、唤醒与消费失败、终态标志和回滚。入口含一般会话、排队更正、Task 根和子执行、Mission、压缩、待命重入、命令、重启恢复及项目取消。独立实施，目标文件原先干净。
- 本地隔离流式服务真实接收一次 local-loop-stream、stream=true 请求，SDK（Software Development Kit，软件开发工具包）写入正常回复。让 idle 的一个订阅失败，并暂停随后的异常终态订阅。放行前 waitForFinish 已返回，实际持有者已消失，消息协议已有 streaming、idle、terminal/error 三行。首次失败和永久失败均只投递一次，失败恢复为 streaming，进程里已经没有执行者。用户答案已提交，故其调用返回 stop，不能将后续通知异常编成一次新模型执行。
- 内层虽 await publishTerminal，函数丢弃真正的状态发布承诺并立即报成功。外层把临时内存状态当确认，错过重入重试。完成代次没有清理仍属自己的执行状态。上轮避免了重复持久化，不能替代等待实际订阅。计划合并异常与中断发布，等待订阅后才交还执行权，保留原始错误和一次已有的重入机会，明确记录发布异常。发布失败回滚和物理退出只清理原持有者的残留活动，唤醒精确等待者。保留有类型的取消由既有取消回执在物理释放后处理，保留当前及新代终态。验证暂停、一次和连续失败、串并行队列、原消息与数据库状态、项目隔离和取消。无新增历史事件、数据迁移、界面、外部模型或发布需求。
- 进一步验证持有者释放与上限回收。查看 12 月 14 日第 13 轮状态上限决策、pruneSettledSessions、项目释放、活动监控和等待者。四个真实会话把订阅暂停至释放后，streaming 确认、streaming 失败、终态失败这三项的本地状态已是 idle，却分别在强制回收上限为零时返回 0，已结束会话累计 3 个。只有成功终态能回收。释放时有在途订阅，应当保留，最后一份确认或失败到达时旧代码没有重新判定实际可回收性。补充统一发布收尾，按当下实际持有者、等待者、活动和在途项重新计算，保护新一代和已删除记录。
- 同样按真实工具管线注册 withStreamActivity，令活动观察器最后撤回。成功终态后撤回，回收上限零仍释放 0 条。检查 llm/activity、runtime/tool-pipeline、SessionProcessor 和第三方调用点，撤回函数只移除监控。增加同一回收资格复核并共用存在性判断，防止无会话的单独监控被登记为已结束会话。
- 复验三组本地流式服务，终态订阅暂停时 waitForFinish 均保持等待且原持有者在位。首次交付中断后第二次仍带原 error，仅一次流式请求，数据库仅一个终态。持续中断也保留实际协议错误，释放后本地 idle。四个晚到发布场景和最后撤回监控均分别回收 1、保留 0。完整主循环 13 项，增加撤回复核后针对性重跑 3 项，原回收合同 1 项、取消及生命周期 27 项，后端类型、文档、架构、控制租约和数据库迁移通过。第 118 轮已到达上游。另在真实已登记 Task 的编排器发现一次唤醒先失败后仍可重启并结算成功，后续处理。

## 第一百二十轮 Recall 与计划：编排器每轮唤醒只结算一次

- 继续首段目标。119 轮 e33da3ed8 推送时并行界面尚在编辑，类型报错。核实同一类型定义已补齐，单独运行界面类型检查通过，重新拉取、检查待推送集合并重跑推送。读 03-control、task-control-plane、8 月 12 日编排器唤醒串行恢复决策、压缩待命记录、运行时契约与资源持有测试。全仓查 SessionRuntimeContractStore、runOnce、armWake 和 notifyWake、consumePendingWake、waitForWakeConsumed、清除与销毁、取消、待命和交付入口。范围文件原先干净，无委托。
- 隔离项目、真实 Task 记录、编排器会话、调度投影和正式工具所有者。一次已激活唤醒失败，事前等待者得到原始错误，但仍为 pending，再报订阅失败后晚到等待者得到另一个错误。原对象仍可重新激活、消费并返回成功。另一轮已消费后调用 dispose 完成，事前等待者 125 毫秒后仍挂起，事后等待者报身份已变，新一轮安装被旧的未结算状态拦下。当前等待者、已消费映射和成功、失败、激活三个集合各自写入，消费另造一份合同，清除与资源关闭分别清理不同对象。已完成回执还先于会话归属检查返回。
- 真实入口是 Task 编排器的原始参与者、控制消息、操作员与调度输入、Mission 验收恢复和后台待命。普通会话、独立命令和投影工作者没有单次唤醒，不另建队列。持久顺序、启动恢复和跨进程所属由既有任务入口与投递负责。计划将一次性回执绑定实际安装的不可变合同，等待者共享其唯一完成结果，消费后保持原对象身份，已结束的唤醒不能再次激活。清除与资源释放走同一结算路径，不影响新一代。原有 armWake 与 notifyWake 仅同值使用，合并为一个参数并删除消费时的重复安装和身份序列化对比。回归验证并发等待、失败后重入、成功、跨会话、销毁、新合同和真实待命唤醒。无数据格式、界面、外部凭据或发布改动。
- 真实 Task 探针复验，先等、迟读、反复报告和再消费均保留同一原始错误，失败后 pending=false，重新激活得到明确错误。消费并关闭后早晚等待者获得同一清除错误，下一轮可安装。runOnce 是安装时声明，唤醒是否待处理只读该次回执。正式待命与控制消息 20 项、调度持久输入及取消 11 项、真实根输入连续流式回复与下一轮模型切换 1 项，共 32 项、124 条断言通过。后端类型、文档、架构、控制租约与迁移检查通过。第 118 至 120 轮按名称去重共 79 项聚焦测试，全程使用隔离本地服务，无外部模型请求。

## 第一百二十一轮 Recall 与计划：重复唤醒不能释放先到请求的运行时

- 2026-12-15 续首段目标。开始时本地和远端同为 1294a1984，工作区 171 个旧删除和未跟踪的属性文件保持不动。已读 03-control、task-control-plane、8 月 12 日编排器唤醒顺序、前轮及 753280819。全仓检索 SessionRuntimeContractStore、set/clear/dispose、两层合同转发、声明与释放调用、过程取消、运行时恢复、消息写入、实际 Task 入口、普通和 Mission 编排、工作者、权限恢复及测试。七个目标文件起初干净，独立执行。
- 在隔离数据库以真实引擎创建 Task，经本地流式服务暂停操作员输入，按同一已领取入口、激活和前驱再次进入 Orchestrator.processTask。第二次安装报占用，退出却把第一轮合同和唤醒同时清空。正式协议中原回复 stop 且仅一次模型请求，原等待者收到 cleared before pending Orchestrator wake settled。另在普通 Session 流式请求期间 clear 直接返回，持有者和 streaming 仍在。第一版实验在正常待命时等整个会话退出，运行器按不活动上限回收，已核实持久消息 stop 和 idle。改为结束自己的隔离待命后重跑，复现一致。
- executeStep 中 using 作用域返回未等待的 processTurn，模型和工具执行尚未结束就释放；安装和回收只按会话号，失败分支无条件清除、关闭别人的连接，还把竞争当作启动失败。计划覆盖完整的异步步骤，给占用明确错误类型并交由现有入口处理，不为未接管的请求结算原任务。清理要求本次安装的同一合同，连接只由其持有者关闭。去掉仅编排器使用的 SessionPrompt 与 SessionLoop 安装、激活、等待和释放转发以及无人调用的释放函数，统一使用原存储，保留其他读取者。验证相同输入并发、真实流式回复与下一轮、取消、待命、跨项目和恢复。控制面已有持久领取，不新建队列、数据表、界面或外部服务。
- 另在实际调度投影取得使用权后，clear 被拒绝但 dispose 直接关闭资源并使活跃回执失败。异步销毁涉及工作者和权限运行时的所有权，下一轮单独追查并验证，避免在取消与资源等待之间引入循环。
- 范围另含原待命合同测试，按精确身份清理后验证前代对象不能删除下一轮。修复后同一激活重复进入、流式执行期间直接清理均得到 SessionRuntimeContractBusyError，原合同与 pending 保持，原输入一次流式请求、stop、settled，后续模型切换和不同消息关联通过。主入口、压缩待命与取消 20 项、89 条断言通过。后端类型、文档、架构索引、控制租约和迁移通过。

## 第一百二十二轮 Recall 与计划：统一合同资源关闭和执行中的使用权

- 继承首段要求与上轮证据，121 轮 74cf31958 已提交。已读 task-control-plane、03-control、MCP（Model Context Protocol，模型上下文协议）作用域关闭、合同状态、消息写入、模型步骤、命令、子执行取消和协调、任务和 Mission 编排、权限恢复与工作者物理结算。全仓搜索 claimOperation、claimMessageWrite、setAndClaimMessageWrite、dispose、clear 和重建入口，核对 d48f487b8、82b5a60d7、生命周期及取消测试。目标文件清洁，无委托。
- 独立项目真实 Task、调度合同与底层连接生命周期。正在执行时同步清理明确报忙，异步关闭却可在使用权释放前撤销当前回执。让连接在 onClose 暂停后，消息写入仍可进入。两个关闭者调用同一底层关闭，后者误报“关闭期间合同变化”。首次关闭报错时连接已停止服务，原唤醒仍挂起，新写入仍被接纳。权限恢复两个关闭回调及工作者释放只带会话号，迟到清理能误关后继。
- 设计在现有操作登记处保留每次取得的实际使用权。关闭请求等已登记的操作退出，关闭中的新申请明确报忙。并发关闭加入同一次完成，失败唤醒收到真实错误，保留原连接供现有清理机制重试。只对本次实际安装的合同执行关闭。编排器改用统一的异步释放，删除上一轮已限定身份但仍先摘后关的同步入口。权限恢复在既有或重建的合同下持有工具执行使用权，退出时先归还后释放。工作者仍在物理提示结束后关闭，不能因取消调用已取得使用权而中断，清理身份不进入运行日志。核验暂停关闭、并发、失败重试、旧代晚到、模型与工具、取消和跨项目、启动恢复。只涉及进程内生命周期，无存储格式、界面、外部凭据或版本变动。
- 进一步确认实际安装返回值只供 runner 使用。将安装结果和消息写入权一起交回，避免从可变会话重读。工作者关闭时以单独参数传递合同，不把连接、投影和工具信息带入结算失败日志。单一调用点的物理结算包装合回失败处理函数。
- 用真实关闭钩子制造失败时，一次隔离探针在任务创建前被 assertTaskProcessBindingCreation 拒绝。当前待命测试和探针都分别读取两次时钟填写同一创建事件的 now 与 timeCreated，契约要求二者相同。复核创建管线和绑定声明后改用创建时的同一读数，不动生产校验，重跑故障案例。
- 真实引擎中首条任务输入已正常回执，随后使同一会话上的连接关闭钩子仅首次失败。再次通过 handleTaskMessage 提交不同输入，底层关闭次数仍为 1，合同仍在，入口出现 cannot change during resource closure，第二条消息还在 Task 根且只有前一个模型请求。生产端没有主动重新申请之前的关闭。补充在编排器、工作者与权限恢复的正式准入前复用同一关闭承诺，仍被使用时报告占用，已无使用者时接手未完成的关闭，再次失败则保留原因、禁止误结算新输入。工作者后续消息写入明确要求尚未安装合同，原来预取并复用旧连接与此条件冲突，旧连接被并发释放后还可能误用，改由本轮独立建立并提交。读取与取消不隐式启动新一轮。
- 复验初始关闭等待使用权释放，仍可读取正在使用的连接目录，最后一次写入退出后实际关闭一次，两位关闭者都获确认。关闭期间新申请返回明确占用；首次关闭失败时等待者得到原始失败，重试完成。真实同一 Task 上再次提交用户输入，关闭尝试从 1 变为 2，第二条正式用户消息移动至编排会话，两个输入各一次流式请求。加入下一轮入口恢复后重跑，编排入口、合同和待命 15 项，工作者和 Mission 进程恢复 3 项，权限恢复和取消 14 项，实际命令、并行项目和主循环退出 8 项，共 40 项、243 个断言均通过。后端类型、文档、架构索引、控制租约和数据库迁移通过。第 121 轮已核验推送成功。

## 第一百二十三轮 Recall 与计划：编排器按当前会话读位置和压缩窗口

- 继承首段持续目标和约束。第 122 轮 aed0c6a35 已核验推送，随后子代理准备、提交回滚、同批成功与迟到失败隔离 6 项 62 个断言通过。独立完成，实施前目标文件清洁。已读 02-data、03-control、06-provider、任务控制面，复查 878744c42、398cc8d07、82b5a60d7、f598232a1、649830db7、事件表索引与历史导入和分支、检查点提交、消息顺序、编排器准入和错误结算。全仓搜索 latestCompactionBoundaryID、sessionHasCreatorMessage、hasSessionCreatorMessage、latestSessionMessageID、latestSessionUserMessageID、hasUserMessageAfter、projectMemoryWindow、SessionEventLog.latestSeq 和 compaction_checkpoint。目标控制器需完整用户数据、任务观测跨子会话且限定助手回执，不替换这些不同查询。
- 隔离数据库中由真实引擎连续提交两个不同的任务输入，本地流式服务各收到一次请求。在第二次输入时只记录数据库驱动解码消息数据的调用位置及语句形状。收尾共 9 条消息，查最近消息解码 12 行，取压缩边界解码 14 行，查创建者解码 6 行。前者还按 50 条一页加载分片，后两者逐次读出整个会话。单步准备前后重复查询边界，另按作者与完成标识猜测检查点，未使用与项目记忆、技能相同的提交顺序。
- 方案沿用事务中发布的 compaction_checkpoint 和现有会话、种类、序号索引。latestSeq 支持在当前会话限定事件种类，编排器首次真正生成系统段时才按检查点序号取得原有基线，后续跨检查点时重新建立，项目记忆同源。复用待命查询的时间和编号投影，限定用户角色或全部消息，按创建时间和编号倒序只取一个位置。创建者存在性直接查一行，保留用户角色及两种来源标识的原有语义，入口及事务内校验共用。正常、取消、重试与异常收尾、Task 与 Mission 的控制输入、并发会话、重启及分支的隔离边界不变。无调度策略、持久格式、用户界面、版本或外部服务改动。
- 验收关注同毫秒顺序、不同会话与不同事件种类、检查点前后、控制消息和创建者、分支、压缩、实际流式请求和错误恢复。复跑同一隔离探针并查查询计划，核验类型、文档、架构与提交检查。
- 同一任务第二次输入复核，仍累计 9 条持久消息，两次模型请求均为流式，各命中对应输入一次，原回执正常结束。三个目标查询在应用端完整消息解码从 12 + 14 + 6 降至 0，核对实际数据库语句分别只取时间与编号、事件序号、一个创建者编号。查询计划使用 session_event_kind_idx 覆盖索引和 message_session_time_idx，时间相同时仍由数据库排序编号。首个计划探针退出时 SQLite 报表锁，探针等待写入副作用结束、显式释放查询后原验收通过。
- 首轮 24/25，待命测试对相同请求时间预期有误。复查 nextMessageCreatedInTransaction、upsertMessageRow、历史导入与分支写入，正常追加的第二条时间按契约加 1 毫秒。保留同一请求时间、校验实际持久时间。独立导入两条真正同毫秒的历史消息并分支，重开数据库后两会话都按编号取到第二条。重跑事件日志、编排器根输入、待命唤醒 25 项 195 个断言，分支、单步压缩、运行时上下文、首次控制输入和创建者 24 项 138 个断言均通过。后端类型、文档、架构索引、控制租约和数据库迁移通过。
- 再经真实任务三次输入、本地流式供给、SessionCompaction.process 和既有控制执行测试入口核验。第一次极短历史的摘要 559 对 557 估算词元，触发 not_smaller。分别用更长原始回复及更长摘要复测，在第二次输入前通过正式接口改任务标题。检查请求系统段，第二次标题变更在增量中。成功压缩后检查点由 0 变 18，第三次请求以新标题作基线、增量为空；摘要被拒时检查点仍为 0，第三次仍以原基线加标题变更。两组均为三次任务流加一次压缩流，输入都在对应编排会话。

## 第一百二十四轮 Recall 与计划：按已受理的输入复用实际回执

- 继承首段持续目标和约束，123 轮 e72f7771d 已提交。核对 02-data、03-control、任务控制面、12 月 12 日 sol-loop-reliability、048db2ddd、1c1343c7c、fc8d49858、公开请求重放测试与真实工具控制。全仓搜索 completedReplyToUserMessage、completedAssistantReplyForUserMessage、completedReplyPredicateSql、isSettledReplyToUserMessage、advancedFailedReplyForAttachedInput、acceptedInputMessageIDs、工具控制及消费者。目标文件无改动，独立处理。
- 在隔离项目经 Session 的实际写入路径准备 55 条更早的用户消息和一次具有公开请求身份的输入，提交具备 immediate_park 控制的工具请求、结果和 tool-calls 完成。实际调用公开会话消息路由。公共读取器解码一整页 50 条；同身份重试虽返回 200 及原助手，却累计解码 109 行、执行 3 次 session_prompt_owner 写语句。路由手写条件把所有工具调用排除，强迫已停驻的结果再走一遍主循环；失败重试另有无界数组记录所有新消息，只用来判断有无更新用户。
- 公开提示和命令走同一已成功回执查询。复用调度器现有存储条件，限制同会话、目标用户之后的真实受理记录，按消息时间和编号取最新符合条件的助手，读事务内只加载该条分片。失败推进判定共享受理身份与完成时间，保留带错误但缺结束原因时的原判定，复用 123 轮的用户位置。正常步骤、暂停、交接、批量输入、失败业务回执、运行中断和终止各守原合同。覆盖跨进程所有者等待与本地重入，Task、Mission、会话唤醒、工作者、目标、公开重试、跨项目和分支恢复。命令行外壳单次执行身份与任务权限不改。无数据库变更、界面、外部凭据或版本影响。
- 先验收同一隔离回放，补持久工具回执正向检查，再跑真实流式调用、公开重试与并发、工具控制、失败后较新用户、唤醒与工作者、类型和文档检查。
- 第 123 轮推送检查全部通过。另一进程已经把同一 e72f7771d 推到 main，第一次本机推送遇到引用并发更新。重新抓取、合并、复核待推送集合为空，远端明确指向 e72f7771d。
- 124 轮复测相同公开停驻回执，直接查询从解码 50 条到 1 条，路由从 109 条到 3 条，返回 200 和原助手编号，所有权写语句从 3 到 0。实际执行计划按原输入主键定位，按会话和创建时间索引缩小范围，控制请求和结算各命中对应索引。另复验真实任务三次输入与一次压缩均走本地流式请求，第二次标题变更按增量提交，成功压缩后第三次使用更新的完整基线。
- 公开输入和主循环执行 26 项，工具协议 4 项，调度边界与真实权限流 4 项，工作者与 Mission 进程恢复 3 项，串行和部分失败恢复、操作员取消及手动触发重放 5 项，合计 42 项 232 个断言均通过。后端类型、文档、架构索引、控制租约、迁移检查通过。

## 第一百二十五轮 Recall 与计划：Mission 的恢复消息与执行权共用回执

- 继承首段持续要求。第 124 轮 6893769fd 已在远端核实，持续目标 8 项 58 个断言和任务恢复 6 项 32 个断言补验通过。当前分支 main 起点 44d5ba76d，目标文件无差异，无委托。已读 03-control、task-control-plane、server-runtime-readiness、continuous-goal、a8d8617d8 和 048db2ddd，核对全仓 SessionPromptOwner.acquire、recoveryFencePreflight、RecoveryFenceError、MissionProcessRecoveryWakeReason、readActionableMissionProcessRecoveryWake、listGlobalMissionProcessRecoveryCandidates、completedReplyPredicateSql、settledRecoveryReplyPredicateSql、执行关闭、主机启动与心跳、调度及目标唤醒、工作者、普通会话和命令入口。
- 用隔离项目创建独立 Mission 和已打开的执行轮次，开场走现有测试执行器，恢复消息与回复通过正式存储写入，再重开数据库。普通工具结果时全局发现与单条读取均认为待恢复，竞争者却取得 Prompt 所有权。批量接受恢复输入和另一输入并以后一输入为 parent 时，两种读取均已结算，竞争者却得到 SessionPromptRecoveryFenceError。已提交停驻、进程中断和普通错误三组行为符合原合同。首轮清理时发现项目恢复驱动也开始实际扫描，重验以现有生命周期租约隔离竞争，不改调度器。直接原因是 048db2ddd 更新了发现和单条读取，执行权准入仍单独检查已完成的 parentID，绕过了受理集合、最终步骤及摘要判定。
- 计划把当前轮次或指定打开事件的恢复输入条件放在已有恢复事实读取器中。全局发现、关闭原轮次、重新启动、普通或持有唯一许可的执行权申请共用同一回执条件。只在有 Mission 归属的会话读取恢复事实，在申请事务内按严格原因核对所属 Mission、当前打开事件和许可。保留原有多条冲突、项目目录、物理所有者与租约校验。Task 按根输入结算，Session 与工作者共享物理准入而无 Mission 根事件；不把任务或目标业务条件合并进来。另查目标控制器已接受输入遇到物理中断的恢复，留作下一轮独立复现。无数据迁移、界面、外部凭据与版本变更。
- 验证普通工具步骤、批量终态、已提交控制和错误，运行单条、全局、跨项目、真实子进程死亡接手及关闭、待命与目标检查，再核对类型、文档、模块依赖、提交和上游。
- 通过生命周期租约隔离后台接手，探针为记忆请求配置本地流式服务，重开数据库前后重复核验，探针日志无错误。普通工具步骤和物理中断均由发现和单条读取选中，竞争准入返回 SessionPromptRecoveryFenceError；批量成功、已提交停驻和业务失败均交回普通申请者。任务和普通会话申请也省去一次无关的 Mission 查询。新增恢复回归起初复制了前一条消息的 orderKey，写入校验准确拒绝，按既有分支复制规则交由新消息分配顺序，未改校验。
- 正式 Mission 恢复、删除和关闭 5 项 15 个断言，真实进程写后退出与同轮再次接手、关闭接手、存活项目接替 3 项 5 个断言，目标、待命和调度回执 10 项 84 个断言通过。后端类型、文档、架构索引、控制租约和迁移检查通过。

## 第一百二十六轮 Recall 与计划：已接受的目标输入跨连续物理中断恢复

- 继承首段持续目标。第 125 轮 b73db40f6 已提交。已读 continuous-goal、03-control、任务控制和恢复合同、118e21708、5d306e233、ba9325338、048db2ddd、6893769fd，核对目标控制器、存储、候选扫描与 Mission 打开事件、协议调度、SessionWake、SessionPromptOwner、助手中断收尾、主循环、工作者和自动化。全仓检索 goalContinuationFrontier、reconcileContinuousGoal、projectGoalExecutionCandidates、deliverContinuousGoalMessage、settledSchedulerWakeReplyExistsInTransaction、settledRecoveryReplyPredicateSql、retryFailedReply、ProcessExecutionInterruptedError 和相关测试。目标文件无差异，独立执行。
- 隔离 Chat 的自动轮预算为 1，经控制器提交第一条真实目标消息，先由测试入口停在激活处；向同一输入写半条助手，执行正式的物理中断收尾并重开数据库。已接受一次、只有一条用户输入、上一回复明确为 ProcessExecutionInterruptedError，候选扫描却跳过，手动 reconcile 返回 settled_control，本地模型请求 0。第一次崩溃只有未完成助手时能接手，接手后再次崩溃已留下上一次的物理中断回执。控制器把任意完成错误视作终态，恢复入口也没有让主循环重试已记录的中断。调度与 Mission 独立恢复已经识别该区别。
- 方案将调度的已结算回执判断收归会话回执模块，目标扫描与交付共用，不再加载整条含分片的助手。Chat 与 Mission 恢复同一已受理输入，沿现有重试入口续跑，在物理所有权准入时再次核对当前输入、已结算回执与原 Mission 准入。正常回复、合作停驻、交接、业务失败和取消仍保留终态。Task 继续沿原始根输入和执行轮次，不改预算、用户暂停、目录隔离、任务终态和外部副作用合同。去除重复等待与只为读取数据库而引入的异步包装。无持久格式、界面、发布或私有凭据需求。
- 扩展现有真实流式崩溃回归，连续退出两个测试私有进程，在第三进程确认原消息、目标与已接受次数。核验单次中断持久回放、失败和取消、多个项目、调度、目标界限、Mission 恢复以及类型、文档和上游。
- 125 轮 b73db40f6 已推送。扩展原有独立进程检查后先用原逻辑验证，首个进程接受输入，第二个发出恢复流后退出，第三个已启动调度器却在 60 秒内未再发出请求。修复后两次独立验收都收到第三次流的 provider reply 3。原目标、原请求编号、唯一控制器输入及父消息匹配，turnsAccepted 仍为 1，状态为 budget_limited。真实 Chat 与 Mission 的独立探针都从物理中断选中原输入，获得一次本地流式 stop，Mission 仍处于原打开事件。一次探针收尾误用未传取消来源的调用，改用现有测试的等待态释放后完整重跑通过。另在激活前由竞争者写入业务失败，原申请得到 revision_conflict，后续扫描为 settled_control，保留原业务失败。
- 单条调度和会话目标共用受理范围查询，取消重复读取、等待与并行包装；物理准入在原事务中复核最新输入和已结算事实。主循环及预算规则保持不变。持续目标、结构化输出、调度边界 28 项 191 个断言，调度协议交付、Mission 关闭与跨项目恢复 6 项 36 个断言，连续两次退出后的真实接手 1 项 4 个断言，共 35 项 231 个断言通过。后端类型、文档、架构索引、控制租约、数据库迁移通过。

## 第一百二十七轮 Recall 与计划：切换目标时保留旧历史和新目标的执行权

- 继承首段持续目标及 126 轮约束。5b7669f4d 已推送，另补验 Mission 接手期限及取消来源 3 项 5 个断言，目标跨层归属和迟到用量 10 项 78 个断言。当前 main 从 42c2f7053 开始，目标文件清洁。已读 continuous-goal、03-control、任务控制、12 月目标收敛和 11、125、126 轮记录、5b7669f4d、ba9325338、5d306e233、4e1fc3d2f，核对控制器、目标事件流、SessionWake、Prompt 所有权与待命、消息批量受理、实际系统段与用量捕获、Task 根输入和 Mission 打开事件。全仓检索 goalContinuationFrontier、readGoalExecutionState、admitGoalContinuation、requestGoalContinuation、ContinuousGoalWakeReason、goalContinuationIdentity、deliverContinuousGoalMessage、continuousGoalSystem、captureContinuousGoalUsage、projectGoalExecutionCandidates、恢复和更新测试。无委托。
- 独立项目经实际控制器提交一次预算为 1 的真实自动输入，写入未完成助手，经过物理中断收尾后重开数据库。通过现有激活测试点，在选择恢复和获得执行权之间由用户完成原目标、创建新目标。原恢复返回 recovered，本地真实流式请求同时带有旧自动输入与新目标，回复指向旧输入，新目标为 active、turnsAccepted=0。改为暂停同样会在暂停后取得新的执行权。把完成并替换提前到扫描前，新目标却返回 waiting，候选为空且请求为 0。原测试只写请求事件，未保留对应的已中断输入。直接原因是准入时只核对最新消息及物理结算，未核对当前目标是否还是本次准备执行的意图；新目标沿用上一条输入必须有成功助手的判断，遗漏显式完成也是旧目标的终态。
- 方案在现有物理所有权准入交易里核对当前目标、请求和允许继续的状态，共用首次与恢复入口。已启动的正常流仍按原合同结算，已接受的预算末轮保留恢复能力。新目标首轮允许使用旧控制器输入所属的显式完成事件作为起点，核验同一拥有者、严格唤醒来源、受理事件、版本和真实消息身份。保留原记录、普通人类输入、任务等待、明确工具停驻、待处理队列、其他项目与子执行的优先级。Task 由原有根入口与不可变处置推进；Mission 沿原打开轮次和准入；普通会话不引入额外状态或合成回执。无存储格式、外部服务、界面、版本或凭据变动。
- 复验两种切换时机、暂停和恢复、跨项目、普通失败和工具停驻、连续进程中断、真实流式请求中最终输入与用量归属，再跑类型、文档、架构及提交检查。
- 扩展验证发现，若旧目标已写真实自动输入但物理请求尚未开始，替换后的首次真实流式回复会将新旧消息都列入 acceptedInputMessageIDs，查询旧回执也返回新 stop。再以真实待命所有权让旧消息带 pendingDelivery 后释放，替换入场时旧标记仍为 true。检查 currentUnacceptedInputBatch、failedAcceptedInputBatch、partitionPendingDelivery、markPendingDeliveryIfTurnInFlight、消息原子受理与状态发布、MessageStore、分支复制、输入队列和初始目标身份所有调用。无助手时批量规则将上一助手以后的用户角色都算入本轮，原队列标记只有回复受理时清除；目标完成没有处理尚未开始的本目标消息。新增文件范围均清洁。
- 补充方案把续轮标识计算及已完成目标来源核对放在目标事实模块。完成时同事务释放该目标最后一次受理且仍待投递的控制器输入，复用已有标记清除、时间校验与完整字段发布路径。在 Session 新回复的批次计算中，以相同事实排除已完成的历史控制器输入，不改已受理的失败重试集合和通用循环，不删除历史或伪造回复。补验未开始、待投递、交接中断、用户输入以及真实最新助手绑定。
- 实现复审发现初版为剔除已完成的历史输入又遍历了一次整段消息。已核对批次函数、主循环调用、会话与运行时测试及依赖约束，改由已有筛选轮次读取可选的既有结算事实；通用循环不知道目标协议、不选择模型行为。原助手批次、当前末条和待回答的人类输入处理保持不变。
- 性能复审用实际数据库 prepare 统计已接受中断目标的单次 projectGoalExecutionCandidates。初版将尚在执行的本目标也当作历史候选，读两次完整目标事件流、两次取消边界。历史控制器只可能为替换目标的首轮提供起点。计划和事务准入复用已有目标计数，已受理过本目标的扫描只走当前轮次合同。另在普通非控制器输入上先核验来源再读工具结果。
- 实施后复验，切换与暂停中的旧申请均收到 revision_conflict，替换目标被选中，暂停目标保持原状态。显式恢复后发出一次流，原消息获 stop，轮次计数仍为 1。切换提前到扫描前时，Chat、Mission 本地真实流都保留原有消息历史，系统段只含当前目标，最终输入来自新目标，回复父消息与受理集合都只绑定新输入。原 Mission 打开事件保持一致。未开始与待命排队两种输入都保留历史，待投递数量归零。普通人类输入与已提交的工具停驻均先为 waiting，原输入写入真实终态后新目标可被选择。单次扫描的完整目标历史和取消边界各由两次降至一次。
- 持续目标、阻塞恢复、队列和主循环 55 项 248 个断言，同身份请求、并行与批次重试、Task 根输入 12 项 42 个断言，真实连续两次中断后恢复 1 项 4 个断言，合计 68 项 294 个断言通过。后端类型、文档、架构索引、控制租约和迁移检查通过。

## 第一百二十八轮 Recall 与计划：目标负责人、可用工具和最后一次获准的自动轮次

- 延续首段目标。第 127 轮 29300432d 推送成功。已读 continuous-goal、03-control、任务控制面、提示组装、目标原生工具和 Task 工具映射、执行会话归属、独立权限与前缀检查。全仓检索 goalOwnerForAgent、continuousGoalSystem、inheritedContinuousGoal、captureContinuousGoalUsage、goalPrompt、CONTINUOUS_GOAL_TOOL_IDS、提示原文及工具名，核对 3a7e1f22f、118e21708、5d306e233 与 126、127 轮决策。目标文件无并行改动，无委托。
- 隔离引擎创建真实 Task，开启目标后通过 handleTaskMessage 进入真实编排会话，本地流式请求实际带创建、读取与更新工具。工具入口认定是该 Task 的负责人，发起请求的会话与 Task 根会话不同。前两次请求的系统段却指示仅完成委派工作并向负责人汇报，第三次达到自动轮上限直接指示等待预算决定。同一问题也在 Chat 最后一次受理输入的真实恢复流出现。控制器消息要求继续推进，系统段要求等待。原因是提示用会话号相等代替角色与任务归属，且混淆了后续新续轮预算和当前受理工作。另有控制器正文无条件点名更新工具，早于实际运行能力确定，授权缩减或重放时仍会保留原提示。
- 方案将 Task 归属与编排角色判定提取到目标工具和提示共用的位置，Mission 下的子任务即使运行编排器也仅继承上级目标；工作者保持委派身份。自动预算只禁止新续轮，明确已接受工作含恢复可结算。控制器保留可见的身份、目标、进度与证据要求，具体工具指导归入按实际常驻工具生成的系统段。原目标、计数、权限、调度、原始历史、暂停与阻塞条件不变。无数据库、界面、发布或凭据变动。
- 以 Chat、Task、Mission 在负责人、子代理、最小能力、预算边界和历史恢复时的实际请求及正向回归核验；复测普通提示与工具声明、前缀稳定、类型、文档与上游。
- 工具权限组首跑 4/5，通过的包括目标角色实际读取和修改。失败项是 execution-authority-tool-surface 共用预期在五个角色的 search_code 后均漏了 list。复核工具目录、角色合同、tool-pool-data、global-tools、tool-manifest、ListTool 实现、实际目录与脚本测试、35dbae54d 和现有改动，只有该测试仍将 search_code 与 edit 相邻。按当前合同补回独立的正向预期，保持生产授权与实际声明不变。
- Chat 与 Mission 的真实重开数据库恢复均在预算 1 的第一轮保留原输入，按新预算说明发出流并 stop。Task 直接触发真实目标续轮，根会话与实际执行会话不同，模型得到授权的 get 和 update 指导，预算末轮正常请求。子任务继承 Mission 与普通工作者均得到委派范围。cli-minimal 的实际恢复流只带 8 个基础工具，系统和控制器消息均按精简权限生成。首批临时探针只等消息落库便强制释放私有会话，发现回调尚待待命收尾，出现 SessionPromptLoopFinishedError；修正探针等正式待命后按有来源的取消关闭并等待结束，三组复验日志无错误。
- 目标归属、末轮预算和稳定前缀 18 项 161 个断言通过，角色工具组加目录实测 6 项 18 个断言通过，后端类型、文档、架构索引、控制租约、迁移通过。额外的真实流式提示检查复现同一个 list 漏项，真实崩溃回归通过。目录工具的相关测试、配置手册和提示统一放在第 129 轮独立提交，完成后重跑此组。

## 第一百二十九轮 Recall 与计划：精简工具声明和文件读取提示

- 继承用户持续目标和 128 轮目录工具复现，目标提示已提交为 02df2a01c。已读 03-control、04-extensions、05-config、role-contract、routine-tools、extension-host、tool-pool-data、global-tools、tool-manifest、ListTool、提示组装、派生画像和真实流式测试。检索全仓 cli-minimal、7-tool、FILE_TOOL_IDS、PARALLEL_READ_TOOL_IDS、并发提示、原生浏览器和桌面配置、相关历史 6d419ffec、461a12364 与 35dbae54d。各目标文件除本任务已落盘的角色清单修复外清洁。
- 128 轮追加回归中 capability-bound-assembly 的第 302 行再次期待 7 项，实际请求为 bash、edit、glob、list、process、read、search_code、write。独立 cli-minimal 目标恢复流也确认 8 项。原生 list 已登记为只读，文件提示和并行读取提示却用两份手填集合，均遗漏 list；配置手册、继承检查和若干样本还称最小画像固定 7 项。两项后台测试还拿旧 MCP（Model Context Protocol，模型上下文协议）配置禁用浏览器和桌面，不能代表现有原生扩展。已有自定义 read、glob 和 bash 三工具调用仅按真实子集生成说明，不应添加目录工具。
- 计划以一份文件读取说明生成可用文件工具和并行读取提示，保持实际工具集合、编辑器二选一与权限不变。按现行原生配置隔离测试，更新独立正向合同和架构说明，删除同用例中只断言空发现清单及过期数量的重复检查，验证声明、派生画像、两种编辑器、有限子集、真实目录、真实请求和前缀稳定性。无界面、数据、版本、依赖或外部服务变更，未委托。
- 本地流式模型请求确认 cli-minimal 与 review-minimal 各收到同一批 8 个工具，目录提示与真实声明一致。单独授权 list 时仅生成目录提示，read、glob、bash 的独立请求只提示前两项可并行，完整会话到末步综合仍沿用稳定前缀。提示、派生档案和角色授权 12 项 49 个断言通过，并行读取与稳定前缀 2 项 14 个断言通过。重跑上轮失败的原命令 2 项 9 个断言通过，含一项重复流式检查及真实进程两次退出后只结算同一原始输入。后端类型、文档、架构索引、控制租约与数据库迁移通过。

## 第一百三十轮 Recall 与计划：同轮搜索回执按当前授权和实际工具重建

- 延续首段持续目标。上一轮有实质进展，8f2870e93 在 main 与上游一致，目标文件清洁。读当前 capability-search-runtime、03-control、04-extensions、05-config、12 月 13 日画像方案以及本记录第 4、7、45、129 轮。全仓查 routineToolRefs、excludeTools、resolveOccurrenceHarnessGrants、SessionLoop.resolveTools、resolveToolSurface、capabilityRevealOccurrenceParts、foldCapabilityRevealReceipts、createCapabilityRevealOwner、hasExecutableCapabilityGrant、active_refs、执行和权限续跑、脚本、投影任务、测试及提交 2ac0a13c5、0ac483392、8ea494382、77e3f6da4。画像改变常驻清单，角色授权及消息开关另外决定可执行范围，不以画像代替授权。
- 隔离项目真实 Session、ToolPart 和 capability_search 同时激活 browser_session 与 computer_session，工具 21→23，活跃定义 28666→31284 字符。相同输入和步骤缓存中撤回前者的执行授权，仍声明 23 项；单独用消息开关或项目配置关闭前者，实际 22 项但投影和后续搜索仍称两项都活跃，计量仍为 31284。未操作浏览器和桌面，证据只说明暴露与计量失配。首次独立探针遗漏测试预加载器安装的控制面装配，补用仓库 installDefaultControlPlaneToolLoaders 后成功。
- 根因是跨轮候选按现行授权筛选及绑定，同轮却先由所有持久回执生成投影和额度，再直接加载登记项，最后只删被开关和权限禁止的对象。搜索准备和事务提交又分别按历史重算。共同路径涉及对话、子代理、Task 工作者和编排器、Mission、控制入口及权限续跑；重启、导入、分叉重新组装时同样受影响。旧实测只检查实际名称或跨轮授权，未比对同轮回执。原有搜索并发事务和顺序须保留，其他项目仍由会话目录和角色决定授权。执行调度、消息队列及终态不改。
- 方案区分不可变的回执顺序与当前可执行的定义。复用精确目录、可执行授权和实际绑定，按顺序计量当前工具，只有获准且成功绑定的条目进入本轮投影。下一次搜索及同一事务的修订核对共享该轮事实并重新核对当前目录，不把不可用项计入额度。同调用重放仍返回原始结果，重启和重新授权可按原顺序恢复。合并原有跨轮与同轮重复绑定，删除搜索入口从未读取的项目和模型参数。风险覆盖加载器、同名不同所有者、扩展、变更声明、额度边缘、并发提交与进程恢复。无用户数据、回执版本、配置、界面、外部服务及发布变动，未委托。
- 验证按消息开关、授权收窄、配置热变更、搜索前后、重新打开数据库、跨项目、技能与外部协议、并发和真实流式请求核对工具顺序、实际定义大小、活动引用和原回执。运行聚焦后端、类型、文档、结构检查，范围提交并核验上游。
- 初步回验。隔离本地流式服务 6 次请求严格匹配当前工具名及顺序，依次为 21、23、22、22、22、23 项。三种收窄都只保留 computer_session，计量 29702 字符。新搜索只返回该项，原调用重放保持原回执，重新授权恢复原先顺序。搜索和并发 20 项、同轮与跨轮 8 项、压缩和派生配置 3 项通过。类型、文档、架构、控制租约及迁移通过。架构原文同时声称压缩重置与跨压缩保留，以持久化查询、实际检查及历史决策为准明确跨压缩保留，当前可用项按步筛选。
- 扩展验收中 38 项通过 32 项，native-mission-transport-base 的六个断言都仅缺 list。另单跑 catalog-index 的百专家团搜索在同一名单失败。已比对两份独立数组逐项完全相同，检索全仓 missionRoutineNames、workRoutineNames、panel_multica_catalog、含 read、glob、search_code 的名单，以及 35dbae54d、65c78d8f6 与 6d419ffec。agent/tool-pool-data 中 missionExecutionGlobal 确认包含 list。按独立正向期望将两份重复清单与 workRoutineNames 一起放入共享测试文件，补 list 后重跑两组原命令，保留实际开关、权限和激活结果检查。新增三个目标文件事前无差异。
- 百专家团用例越过旧工具清单后，完整 metadata 比对又暴露缺少工具自行提交标志和 tool_budget。核对 reveal-owner 写入、execution-mode 读取和 capability-search-runtime 协议，改为校验同一份实际目录版本、模型所收定义的常驻和总额度、携带和新增用量及提交标志。移除仅判版本字符串形状和重复数值类型的断言。
- 两组原命令中 Mission 等 38 项 346 断言通过，百专家团目录版本出现真实分歧。独立隔离工程用原百团集合记录 RuntimeCapabilityCatalog.snapshot 三次实际入参，执行授权、各所有者及视图修订完全相同，142 个视图、201 个声明均一致。首次 42 个执行工具，后两次额外混入 mission_skill 资源 general。检查全仓所有 liveCatalog、projectableRuntimeToolIDs、Routine 和 resolveTools 入口、12 月 14 日第十八批、权限检查脚本、测试装配、会话和权限续跑、项目配置、目录版本生成。生产路径把所有非登记表资源的 local_ref 当作工具；测试和权限检查分别手建目录再注入生产，权限检查还传空权限。旧记录只优化注入分支内遍历，未统一来源。两处新增目标文件无改动。
- 补充计划在同一修复内删除可选目录注入口和重复的工具枚举。只投影 tool 与 mcp_tool；技能、服务器等仍保留各自授权与发现入口。已解析的常驻工具信息附上本步实际目录。测试和权限检查直接读取它及实际激活投影，删除重复目录、重复还原回执和手工基线计算。权限检查原始会话写入与专用角色处理保持不变，独立清单同时校验实际执行工具输入。复查百团的 3 次真实目录、原组、权限检查器和所有受影响的后端契约。
- 删除目录注入口后，独立探针三次均保持 42 个工具、142 个视图、201 个声明、相同授权与目录版本，general 继续归属于 mission_skill。百团回归通过 1 项 5 个断言。真实本地流式服务复验 6 次名称顺序均与工具对象完全相同，三次收窄均比实际双工具状态释放 1582 字符，恢复后与原声明一致。check:permission-modes 真实检查通过，受控协议任务调用 1 次、查询 2 次、结果 durable-task。统一入口后的搜索、并发进程、技能、重启、导入、分叉和产物发布 29 项 227 个断言，权限续接、派生配置、压缩和历史额度 8 项 28 个断言通过。后端类型、文档、架构索引、租约、数据库迁移通过。
- 目录统一后的 Mission 传输、默认和受管协议、投影工具、角色与工具预算原组重跑 38 项 346 个断言通过。最终四组相互独立的运行结果共 76 项 606 个断言。回归均为后端检查，启动本地流式服务和隔离协议进程，不使用外部模型、浏览器页面或用户正在运行的进程。

## 第一百三十一轮 Recall 与计划：历史搜索的单一来源

- 继承首段用户目标与第 130 轮。同轮修复已提交 48272ed2d，推送检查正在进行。核对全部 priorSessionRevealedCapabilities、priorCapabilitiesFromSearches、persistedPriorSessionRevealedCapabilities、sessionRevealed 缓存、Session.removeMessage/removePart、MessageStore 时间排序、回执事务、分叉和压缩测试，复查 02-data、03-control、capability-search-runtime、12 月 14 日跨压缩及分叉方案、2ac0a13c5、6d419ffec、77e3f6da4。目标文件原无其他未提交修改。
- 隔离项目真实 capability_search 激活第二个编辑器 apply_patch。下一输入 22 个工具，含 edit 和 apply_patch。经 Session.removeMessage 删除上一助手，持久化回执已经随消息删除。相同输入用当前消息加原缓存或仅传入较早的消息快照，仍为 22 个，传最新记录或重开数据库为 21 个。模型可见历史被压缩、复制、插件处理或持有旧快照时，工具声明不应依据这些副本还原已删除的回执。这里用户消息本身没有新授权变化，不涉及执行许可绕过。独立删工具 Part 时存储拒绝 immutable request fact，合乎请求事实不可变合同，调用方收到原始数据库错误另追。
- 原先为纯内存测试而保留的扫描与持久查询始终合并，数据库读取失败还被捕获为空结果，且缓存只看当前输入编号。真实搜索先在同一事务完成回执，所有生产会话、Task、Mission、权限恢复和复制的主键都已持久化。保留一条按本会话、角色、输入边界的持久事实读取，移除消息副本拼接及整份候选名单缓存，不把持久层错误当成空记录。保留历史回执合法性检查、定义和技能缓存、当前步骤授权过滤与顺序。使用真实会话和数据库回归旧快照、复用缓存、重开、分叉、压缩、授权变更和跨项目；关注重复读取性能。非调度变更，不改数据库、历史数据、配置、界面、凭据或发布，未委托。
- 原探针四条路径均回到 21 项，第二条搜索保持有效的新回归与分叉压缩等首跑 33 项通过。长历史成本探针将现有归档用例扩至 100 个输入，每个 5 项，描述各 1300 字符。每次实际合并校验读到 500 条，12 次中位 27.2 毫秒。既有的整表名单缓存无法判断行删除，直接移除后同一步骤中会重复解析旧定义。补充方案在原有单轮缓存中仅记忆逐条不可变回执的精简解码结果。每步仍由当前数据库返回的行及顺序决定资格；按该行实际内容寻址，不保留历史定义和原文。每次检查所属用户消息、调用和执行授权，原有 clear 释放解码结果。成本对照使用相同记录、原检查和多次热读，不用摘要代替行为验收。
- 第 130 轮 48272ed2d 已确认推送。相同 100 轮 500 条模拟归档能力的探针，首次读取 60.0 毫秒，12 次复用中位 9.4 毫秒；为隔离样本，不能推定生产延迟。真实项目和本地流式请求实测搜索后 22 项，删除上一条助手消息后用原缓存、早期快照、最新消息与重开数据库均为 21 项，5 次实际发送的名称及顺序与声明一致。双历史用例只保留另一消息激活的工具。最终搜索、恢复和事务 24 项 201 个断言，分叉、压缩、权限恢复和配置 9 项 35 个断言通过。后端类型、文档、架构索引、租约和数据库迁移通过。

## 第一百三十二轮 Recall 与计划：拒绝不可变的消息片段操作

- 延续用户目标。前轮 edb2b4a9a 正在推送。已读 02-data、03-control、Session 消息与片段读写、ToolPart 请求进度结果三表、触发器、processor 重试、交互产物上下文、公开会话路由、错误映射、接口定义、客户端公开类型与文档、请求冲突和受理输入测试。全仓检索 removeMessage、removePart、updatePartData、writePartInTransaction、assertTaskRootMessageMutable、part.delete、part.update、相同错误、调用和历史决定。目标文件清洁，无委托。
- 第 131 轮隔离实验中 removePart 尝试直接删除工具请求，触发数据库不可变约束。用同一实验的真实服务分发请求，删除已完成的搜索片段返回 500 UnknownError。更新文本时正文和路径片段号不符也返回 500。相同会话正常删除文本返回 200，再删为 404，重开数据库原工具记录和回执仍在。根因是删除普通片段无结果就转而直接删独立工具请求，成功路径被已交付数据库触发器无条件禁止。部分公开输入冲突和内部宿主错误未区分，路径校验直接抛普通异常。Task 根消息和已经完成的助手写入也有同类显式不可变判定。Processor 的未完成工具流草稿有自己的丢弃逻辑，删除 API 不能替代请求结算。
- 方案删除不可达到的工具请求删除分支，按同消息身份区分受保护工具和实际缺失。对可确定的不可变内容冲突赋予宿主错误子类型，保留内部故障诊断、重试分类和原有存储约束。只在直接消息及片段变更入口按现有 BadRequestError 返回 400、稳定原因和字段，正文与路径冲突同样返回 400。不向调用方泄露工具载荷和内部异常。缺失对象、普通修改、幂等重放与真实故障保持原契约。无数据库、路由地址、客户端协议、权限、队列、界面、凭据或发布变更。验证真实请求、重开读取、任务根约束、冲突识别、流式恢复和文档。
- 初跑 35 项中工具写入接口和故障分类通过，已受理输入分支及类型检查发现 assertTaskRootMessageMutable 位于 Session 命名空间外，首次引用缺少限定名。修正并增加已受理消息接口用例。复验公开请求，删除已受理父消息、删除其输入和修改片段均以 immutable_message 指向 messageID，冲突工具请求和结果返回 immutable_tool_request 或 immutable_tool_outcome，正文身份不符返回 part_identity_mismatch。普通文本修改与删除各为 200，缺失为 404。相同结果重放为 200，数据库重开仍有原始已完成调用。内部冲突保持 HostProcessingFaultError 的分类，不改变数据库触发器。第 131 轮 edb2b4a9a 上游已确认。
- 修正后重跑工具事实、受理保护、任务归属、宿主错误与权限退休 35 项 246 个断言，流式重试边界、搜索恢复和重试诊断 34 项 219 个断言通过。后端类型、文档、架构索引、租约、迁移、路由清单通过。

## 第一百三十三轮 Recall 与计划：结构化会话回放中的归属与幂等

- 延续首段用户持续目标。第 130 至 132 轮已推送，开始时 main 与上游 fdfd224a5 一致。保留并行页面、记录和视频等改动。未委托，目标文件清洁。已读 02-data、03-control、task-control-plane、capability-search-runtime、会话导入导出与分叉、MessageStore、Task 根转投、Mission 回执、共享消息及片段写入、事件日志、存储约束、权限结算和重试测试，核对 29300432d、972fce1a4、f598232a1、77e3f6da4。全仓查 upsertMessageRow、initialMessageForPartWrite、persistMessageBundleRows、updatePartRow、updatePartData、importSnapshot、saveMessage、beginAssistantReplyWithCommit、MessageOccurrenceClaimConflictError、MessageTable/SessionTable 写入、归属和公开重试处理。
- 复现一。在隔离真实项目写入用户与已完成答复，按公开导出合同构造原始会话快照。相同已受理文本提交返回 400，原样完整重导、重开数据库后重导和用户包重放均报不可变；助手原样 200，仅调换嵌套元数据字段顺序 400。原因是普通片段写入先禁止已受理用户，再按字符串顺序比较对象，而局部写入和消息比较先核对结构等价。已有正文和顺序身份校验必须保留，真正改变值和数组顺序仍应拒绝。先校验真实身份，再用同一结构等价判断区分无变化与变更，不将不变内容重新写回。删除整条消息的既有授权不扩大。
- 复现二。隔离双会话以相同消息编号向另一会话写入新角色数据，写入成功且原会话 user.agent 从 coding 变为 work。另一双项目实验中，两个消息包携带不同父消息或会话的片段，实际写到无关消息两次。外会话的助手可引用已登记的其他会话输入并使之冻结，快照还可以把项目甲的原会话改到项目乙，关闭重开后标题和项目均变化。原因是 upsert 按全局编号读记录却用调用参数复原会话，冲突时只改正文；消息包只约束控制记录，没有约束每一片段；导入直接覆盖项目和改写嵌套编号；部分普通消息写入口未核对被引用的输入归属。前次的路由校验覆盖不了直接持久化、静默保存和导入。
- 方案在共享写入事务内核对既有消息所有者，冲突复用原消息占用错误。普通消息与快照共享片段归属检查，快照不代替分叉重映射，也不得替换已存在的会话项目和父归属。既有答复的角色和接纳身份固定，新增答复核对输入归属。显式接纳保持真实输入存在及同会话要求，普通历史写入口保留只有父编号而未包含完整输入的独立历史记录语义。专用 Task 根投递继续由原事务移交消息，Mission 回执的跨会话元数据提交、显式分叉与事件重放维持原授权；依据实际记录而非环境项目判定。验证含真实流式回放、终态与未终态、跨项目、串并行、重开和失败后原始事实、合法复制、授权与检查器。无数据库结构和格式、页面、版本、外部服务或用户进程变更。
- 扩展复现。隔离运行中先发出正文 Draft，再分别经消息包与快照提交同一助手的终稿与 stop。两条路径都先把已存在的助手写为完成，然后写最终正文被自身的不可变校验拒绝，重开仍是 Draft。核对上层流式提交、普通和静默写入、失败结算、消息权限退休、重开、Task 激活、专用工具结果和压缩覆盖入口。直接单行更新与壳命令的原子消息写入已经先定稿正文，复制路径创建临时未完成记录。当前两条组合路径分别实现两次消息写入，且已有草稿的终态通知可能在首次无通知写入时被消耗。测试 permission-message-retirement 明确要求终态普通包不能代替专用工具来源写入。
- 追加方案让消息包与结构化快照共用有事务的消息及片段写入，既有草稿完成时先提交流式文本和推理，再按原通道封存消息及权限，其余片段保留终态下的既有约束。新消息先建立外键，完整输入、上下文、控制、历史索引、来源和事件仍在原事务。普通包真实变更后发布，快照维持静默。扩测已有草稿终稿、已完成重放、撤销、重试及并发进程。前一轮静态检查提示 InfoData 未声明 pendingDelivery，继续交给原用户消息解析及清理操作判定。
- 修复后，原探针的已受理正文、相同助手和仅重排对象字段均 200，真实修改保持 400。原样导入、用户包重放和数据库重开后再次导入均成功。跨会话消息得到原有 MessageOccurrenceClaimConflictError，原记录仍为 coding。错配片段、外部父消息、快照嵌套错配与项目重绑定均在事务中拒绝，重开原项目和标题不变。消息包与快照由同一写入逻辑封存 Draft finished 和 stop。保留已有历史缺少父消息正文且未显式列出批次时的独立载入语义，未重写既有数据。
- 本地真实流式服务接受两次请求，使用目标 session-prompt-owner-model，21→22 个工具，真实 capability_search 完成后返回 stop。按命令行导出合同写入临时文件并通过原导入模式解析，重放两次且中间关闭数据库。三个消息、工具状态及逐条事件与导出前完全一致。聚焦新增与复制等 10 项 91 断言，权限结算、待处理权限、Mission 回执、Task 投递、流式发生轮次 52 项 325 断言，另有并发进程、公开聊天与分叉 8 项 30 断言通过（含重复的 3 项分叉检查）。类型、文档、架构、租约、迁移通过。

## 第一百三十四轮 Recall 与计划：构建重试恢复原件，保留消息事实

- 延续用户持续目标及上轮片段写入审计，7f29373a8 已确认推送。读 02-data 中 Build Input Evidence、03-control、04-extensions、Task 控制面、附件首发和权限记录、轮次 17 与 19、bf625be35、be56e0632、4cdc96a61、85ff5ea4d。全仓搜索 build/agent、orchestrator/build-tool、repairManagedBuildSessionStagedFileParts、Session.updatePartData、ToolPart 请求和结果、MessageStore、collectRuntimePathRefs、stageToWorktree、filePartsFromStagedReferences、AttachmentStore 的读取与真实发布、侧车、回收及源码测试。目标文件清洁，未委托。
- 独立临时项目发布 report.txt 后以相同长度的错误内容模拟受损原件。真实 stageToWorktree 返回成功并将错误字节交给 references。真实 Build 会话保存已完成 read 工具、附件、路径和 stop 后移除隔离库中该附件原件，保留确切工件。重开数据库后运行原私有修复函数，仅在临时探针加载时为原函数增加导出，实际 checked=0、repaired=0，原件仍为 ENOENT。
- 构建先读元数据再复制并早于重试修复。修复仅查普通 PartTable，该表已禁止保存工具状态。对失效内容只检查文件是否存在，对旧回执却试图重写普通片段及已完成工具数据。此前专用工具结果表、首发元数据和不可变约束已各自生效，构建仍持有旧存储假设，且在第一项缺失时中断后续检查。filePartsFromStagedReferences 和相应说明无当前调用，实际模型接收暂存清单并用工具读取。直接任务及受管工作区共用暂存，受管已有会话额外修复。保持用户文件、项目、任务与工作区归属。无界面、历史数据格式、发布与外部凭据变更。
- 方案把输入准备独立成现有 BuildAgent 供运行与后端验收共用的函数，由真实持久化消息读取器投影普通和工具结果附件。按项目和真实工作区边界收集可用来源，重试先核验原件，有问题时仅用与规范项目地址和内容身份匹配的实际字节经唯一发布路径补回，保留首发名称、显示名和历史消息，不再调用片段更新。缺失项产生可见逐项提示，其余继续。暂存从同一次校验返回的字节写入，名称冲突沿用现有命名合同。删除不可达的旧扫描、重写和未使用的反向转换。测试实际存储首发、同长度错误、文件重名、跨项目、有效和失效来源、重开、再次重试、工具附件与原消息，复测附件和类型、文档检查。
- 修复后同长损坏触发原件摘要错误。原探针使用临时项目根作为会话所属工作目录，重开后恢复 1 个工具附件，内容为 artifact only，消息逐项一致。现行消息投影按页合并普通文件与工具结果，按规范地址汇集来源。有效输入仅校验读取一次，重试仅在引用失效时从候选中补回并重读。复用 Filesystem.writeAtomicIfAbsent 原子发布，避免在用户目录建立锁或暴露部分写入。两处生产文件合计减少 372 行。
- 隔离验收覆盖重名与并发、相同长度损坏、已编辑文件保留、另一项目的引用和指向另一项目的目录联接、错误候选后正确候选、普通文件及已完成工具附件、显示名不同、首发媒体与文件名、部分缺失、再次重试和数据库重开。6 个后端文件 63 项 303 个断言通过，另通过类型、文档、架构索引、控制租约和迁移检查。
- 使用本地受控流式服务，临时项目先暂存，修改原件后按已存 Build 会话实际调用输入准备，恢复 1 份并列出 references/report.txt。SessionPrompt 以同一清单执行真实 read，第二次流式请求收到正确原文，两次实际请求均为 session-prompt-owner-model，最后 stop。范围限生产输入准备、持久化和模型读取链路，未运行完整 Build 调度、申请额外工作树、调用外部模型或修改用户已有产物。

## 第一百三十五轮 Recall 与计划：删除仅剩测试调用的片段写入口

- 按用户持续迭代、相同可靠性下做减法的要求复核 132 至 134 轮。未委托。读取 02-data 的 Session writer、03-control、Session 与 PartStorage、消息路由、事件总线、任务受理、终态、会话删除、历史检索、内联附件和相关测试。全仓检索 updatePartData、UpdatePartDataInput、updatePartImpl、updatePartRow、assertTaskRootMessageMutable、assertTaskRootAssistantActivationFenceInTransaction、assertSessionDeletionAdmissionInTransaction、syncPartInTransaction、Message.Event.PartUpdated、65d0bfc98 与 9685becc5。目标文件无其他差异。
- 构建的最后一个生产调用随 9685becc5 移除，现余四个后端测试文件引用。旧函数仅凭片段标识收未验证的 data，在事务中自行实现正文改写并更新历史检索，不经过标准事件发布。在隔离项目用真实 Session、MessageStore、Bus 验证。初写 before 后经旧入口更新，持久化为 data-only，订阅仍只有 before，随后经 updatePart 写入 full-part，订阅为 before、full-part。未发现现行生产入口仍触发旧路径，因此按内部冗余处理。
- 删除内部旧入口、重复事务及其独有的删除测试分支。其余测试使用现行片段身份和正式更新操作。标准写入按会话与消息归属、任务输入冻结、助手终态、删除和执行租约校验，历史与可见事件使用同一次写入。验收订阅和历史检索同一正文、受理后错误、删除期拒绝、内联数据错误及真实流式回放。无公开路由和传输格式、数据库结构、历史数据、界面、发布或外部凭据变更。
- 回归补充。首跑 retained tombstone，消息和事务均按预期拒绝，权限断言出现不同错误。核对 744fd4b72、EffectiveConfig、权限账本 requested 的事务与恢复分支、读会话查询和删除保护。独立 Mission 删除返回 tombstoned 并保留历史，配置读取、webfetch 与 read 都由 Session.readLiveInTransaction 给出同一会话的 NotFoundError，直接申请事务仍为 SessionDeletionFenceError。权限入口已统一先解析在用会话所属配置，旧测试假设直接进入写入步骤。将该断言更新为实际错误名及被删会话标识，保留事务和并发结算验证，不在生产权限路径增设重复判定。
- 删除 57 行重复生产逻辑。相同持久化与订阅探针依次收到 before、data-only、full-part，各步均与 MessageStore 一致。检索、受理、附件、终态写入和构建重试 35 项 459 断言，删除事务与并发结算、公开路由重放、跨项目与独立执行目录权限 7 项 12 断言通过。类型、文档、架构、控制租约、迁移通过。再次运行隔离本地流式服务，两次请求均为 session-prompt-owner-model，工具从 21 到 22，capability_search 完成后 stop。二次导入跨数据库重开，三个消息及事件逐条一致。

## 第一百三十六轮 Recall 与计划：模型读取同一份已验证的附件

- 继续原持续目标，上一轮为有效进展。重新核对远端与本地均为 ef0d8a5d5。未委托。保留 171 项删除、并行的 write 工具及协议、04-extensions 和预览记录变更，目标文件无差异。已读 02-data 的上传、回放、Build 原件、06-provider 图像准备、04-extensions 工具、07-panel 原件和第 134 轮。全仓检索 AttachmentStore 的 read、readReference、readVerifiedReference、requireReference、stageToWorktree、dataUrlFromReference、inlineFileParts、renderAttachmentInventory、partition、能力判断和输入类型，Message、ProviderTransform、Agent Client Protocol（ACP，代理客户端协议）、SessionPrompt、执行项目上下文、工具、首发、Task 引用、公开资源、历史压缩及其测试，核对 65d0bfc98、c8cbd9470、9685becc5。
- 隔离两个实际项目，持久化 32×32 红图，另一个项目保存蓝图，各 3193 字节。原件正常时用户、工具结果和模型适配都解码到红色。原地址等长替换为蓝色并重开数据库后，MessageStore 历史用户输入、ProviderTransform、按名称读取和内联转换均解码到蓝色，只有工具结果报告摘要冲突。错误媒体声明只有工具结果拒绝。直接以另一个项目的规范地址作为文件输入时，三条模型路径都读出了外部蓝图。复现限内部投影入口，正常用户入口已用会话项目约束，未据此推断外部用户可跨项目操作。
- 直接原因是用户回放、通用模型转换仍由 locator 指定 owner 且只打开文件，工具结果虽验真却把 locator 的项目作为预期项目。第 134 轮已收紧规范元数据，消息层还单独解析一遍名称摘要。ACP 图片、Mission 传递、专用 read_attachment 和截图提取各有同类问题或重复校验。存储层约 200 行旧清单分类及内联组装无生产调用，只有一组旧分类测试。与现行附件索引、可见读取和模型投影重复。通用 read 经执行文件权限和分页解码、Task 引用入库及图片派生另有独立物理读取，在后续轮次单独实测。
- 实施将模型的用户、工具和直接文件读取交给同一 readVerifiedReference，使用实际执行作用域的项目、原媒体声明、完整地址、元数据和同一次读取的字节。ACP 通过对应会话目录绑定，Mission 通过调用会话绑定，截图保留工具证据的来源摘要比对。专用附件工具只在创建时绑定当前项目，去掉冗余可覆盖项目参数，保留规范引用与裸名。按名存储读取同样验真。删除失效组装、重复摘要解析和相应旧分类测试。保留模型内联数据、索引、首发显示名、完整媒体参数、空原件和已授权通用文件访问合同。无需表迁移、历史改写、界面、外部凭据或发布。验收同长变更、参数化媒体、跨项目、真实流式输入、重开、并发、有效及失效原件与聚焦回归。
- 扩验交接时读取 panel-creation-occurrence-recovery、panel 两个目标的首次及恢复、SessionWake 和 mission/execution-closure。两入口共用文件读取，旧例未含文件。为原有后端测试补入真实原件，验证交接后的引用和字节。Mission 接受指纹当前包含转交时的内联表示，本轮保持该承诺。
- 交接扩验改变方案。隔离库使用真实提问确认、目标创建、SessionWake 及原件，测试仅替代后台执行循环。首次 Mission 在 assertOperatorWakeMessageBundle 发生 MissionExecutionWakeInputConflictError。Work 恢复后同一条用户消息持久化两个不同片段标识，指向相同原件。两条路径把规范原件另转内联数据，Mission 捕获内联输入后与 SessionPrompt 规范地址比较必然冲突，Work 每次重建未带片段身份的输入，已有确定消息、正文和控制标识却无受理前核对。保留内联表示的原计划与实际受理约束冲突，予以修正。
- 立即审计全部 wakeWithReceipt、resumePersistedWakeWithReceipt、PersistedWakeReplay、Message 归属和 SessionControl、SessionWake 循环完成与取消、panel 首次和恢复、07-panel、panel-creation-fact、Mission 执行闭包与进程恢复、全局聊天、Task 全局创建和 Session 投递、continuous-goal、scheduler 的 automation、event、protocol 及相关测试，核对 82b5a60d7、9f2699b6e。Task 创建和全局聊天使用已受理的完整输入及附件标识，全局聊天事务校验未认领。Mission 公共路由已用规范附件及入口指纹，在事务中验证消息和同轮次；重启可恢复原输入。目标、事件、协议与自动化附带原生唤醒控制和各自执行轮次，未找到这些入口生成任意附加文件的调用。Work 当前重复拼装两套相同唤醒入参，事务允许对同一消息写新片段。尚未以运行证据排除其他问题。
- 调整为原项目规范附件交接，保留显示名和展示类型，补齐首发名称。Work 合并首次与恢复调用，在既有消息写事务检查同一目标、控制和唤醒原因，确认后沿已有 PersistedWakeReplay 复用，不重新赋予旧输入或额外发消息。使用既有删除、终态及项目边界，跨轮次不共享回执。保留原有业务标识和数据格式。验证真实文件、同名和空文件、并发恢复、控制及片段稳定、终态与删除、进程重启，补测共享入口。
- 合并回归发现 Global Chat 在 Mission 用例之后返回 500。保留相同入口与顺序，仅在独立测试进程内开启错误日志。两个请求的具体错误都是 Scheduler Message Session wake port is already bound to another implementation，调用栈指向 project/bootstrap.ts:223 和 protocol/scheduler-message.ts:712。全仓查绑定与替换、90933a42e、SessionWake、聊天首次认领、并发入口、其他提交屏障。调度必须持有同一函数；仅该测试在实例启动后替换全局唤醒函数，单跑未触发。把测试并发时序放到两条真实用户输入的持久化边界，在首个助手受理后再放行第二次提交。保持生产绑定和测试的双请求、单次执行及 202 应答断言。日志另见 Mission 人工插入无执行者助手时拒绝自动接管，执行记录来自该用例直接写入 running 消息，单独复核真实进程恢复。
- 修后重跑原图探针。用户回放、直接适配与工具结果均在本项目读出红色像素，错误声明得到媒体冲突，另一项目引用得到项目冲突，等长替换并重开后得到摘要冲突。显式项目按名称读取同样校验原字节。底层显式按项目读取本身不决定调用授权。ACP 使用真实协议、服务及本地流式模型检查用户图片、双项目并行和工具图片即时通知与重载，保留参数化媒体与原资源。未接入外部模型、运行界面或实际浏览器捕获。
- 交接测试实际传一份正文与一份零字节同名附件，显示名异于首发名并显式索引展示。Mission 和 Work 各自首次受理后并发恢复两次、持久化终态后再恢复、再删除目标。两份原件与控制回执及消息身份完整稳定。进程隔离验证覆盖面板目标、Global Chat 竞争和两处中断、目标续轮连续两次执行者退出、Mission 保持活动执行者及其退出后同进程接管。原组合 500 已修正，原样回归及改变文件组合再验均通过。未重写历史数据，已存在的重复附件不会自动去重。
- 后端检查分组为附件与投影 78 项 611 断言、ACP 5 项 43 断言、交接和存储 4 项 59 断言、Task/Mission 与 Global Chat 等 17 项 54 断言、进程恢复 3 项 44 断言、独立 Mission 4 项 13 断言、回收与公开资源及 MCP 22 项 162 断言，共 133 项 986 断言。另取其中 16 项重新组合通过 70 断言。类型、文档、架构索引、控制租约与数据库迁移通过。七处生产文件净减 252 行，保留并行的 CLI 读取、通用 read 及界面变更。

## 第一百三十七轮 Recall 与计划：任务追加、资源绑定与可见名称

- 依持续目标从上轮 Task 清单审查进入下轮。566a79326 已推送并核对远端，当前并行 8530fe253；目标文件清洁，未委托。已读 02-data 的 Task/Build、04-extensions、06-provider、创建请求合同、原件存储、Task 声明及事务、接收与全局创建、聊天和 Mission 上传、提示词与设计工具、资源清单、渲染产物投影、任务原子提交、并发写入及适配器测试，复查 ea8ec4fa1、a1ff21fce、9c4f592ca 和 2026-09-08-founder-operations。全仓搜 TaskFileRef、TaskInputFileRef、prepareTaskAttachmentAppends、两个追加和替换入口、EngineService.handleTaskMessage、materializeApiAttachments、materializeUserUploadParts、system_artifacts、resolveAttachmentBindings、DesignResourceManifestFileRef、designResourceManifestFileRefs、attachmentPromptSection、摘要及地址去重和文件名比较。未触及工作区其他变动。
- 隔离项目创建真实 Task，测试运行器仅接管后台编排，不替代受理和持久化。同一内容以 note.txt 与 note.md 两个不同地址和媒体创建时 Task 有两份。改用并发同请求后续追加，共享同一受理消息，实际消息保存两份但 Task 仅剩 note.txt，按地址查找结果为 true、false。先以 published.txt 首发再以 note.txt 提交，追加清单名称又变回首发名。保持创建时的别名则设计绑定拒绝 metadata is not canonical。后者以临时进程仅为现有私有 resolveAttachmentBindings 增加导出后运行。真实清单对 Text/Plain; charset=utf-8 报不支持，正常 text/plain 保存 typed.txt 但投影到下游为 undefined。
- 旧并发修复保证在写事务内合并，但追加按摘要丢掉同字节不同资源，且同批逐项查整行再重写。首发名称、调用方显示名与硬身份混淆。设计清单把名称从 region 改到 label，下游又丢弃 label，仅有此一调用。Task 和 Chat/Mission 重复实现用户上传的相同解码与核验。保持既有创建请求和已接受消息身份、历史行、系统产物按 intent 替换、数据库及协议格式。无界面或发布、凭据及迁移需求。
- 方案复用上传的唯一写入与规范原件读取，Task 保留中性来源标签，后续在消息的原事务读取当前项目行并按完整地址一次合并新增引用。保留同址首次登记显示名和每次消息各自名称。独立写入与设计绑定核验项目、原件、摘要、长度和完整媒体类型，保留当前清单别名。设计清单只在分类时规范化媒体，投影直接生成带名提示引用，移除无人消费的转换。独立验证真实创建和并发追加、相同地址重试、受理回滚、跨进程写入、系统替换、原件损坏、绑定、清单和执行器收到的参数。
- 复审补充。全仓检索 entry.region、source.region、rendered_design_source、reference.png，派生图片沿用来源名称作为区域，但实际附件名称追加 .reference.png。若直接把 region 作为所有附件名，图片会被标为来源 HTML。把已有生成名称算法与清单投影共用，保留原 region、双向关联、原件及既有存储格式。新增后端纯数据合同验收，不运行或新增界面自动化。
- 复测原探针。创建及并发追加的 Task 与消息均保留 note.txt、note.md 两个地址和媒体，两条任务绑定查询均为 true。首次存储名 published.txt 保持不变，设计绑定正确读取 note.txt，Text/Plain; charset=utf-8 归入 markdown 且原名、原媒体声明传到下游。另用生产适配器和实际 Task、消息、存储、设计清单核验同长受损原件被拒绝，修复后提供 palette.txt 给分析入口。工作者结果由后端受控参与者生成，未运行真实外部设计模型或网页渲染。派生名称在数据层验证。
- 任务原子性、原件与设计投影 12 项 41 断言，聊天、Mission、交接、提示选择 9 项 54 断言，跨进程任务并发写入 3 项 93 断言。共 24 项 188 断言通过。类型、文档、架构、控制租约及迁移检查通过。生产 6 文件净减 99 行。没有对旧消息推断意图、补录旧清单或合并历史用户选择。

## 第一百三十八轮 Recall 与计划：通用 read 从实际读取字节确认原件

- 延续用户持续目标，上一轮为有效进展。开始时本地和远端 main 同为 3ea78beac。保留 171 项删除及并行预览、文档和属性文件改动。未委托。复读本记录 Recall、第 134、136、137 轮，02-data、04-extensions、05-config、sol-loop-reliability、8530fe253、c8cbd9470、bf625be35、4a36ad3e8，以及原件、权限、FileTime、混合批量、工具错误、文本分页和执行目录测试。全仓查 readAttachmentReference、readSnapshot、readObservedTextPage、readTextFilePage、contentRevision、resolveAttachmentPath、resolveReadLocator、AttachmentStore 的原件校验、extensionFor、目录解析、permission/invocation、assertExternalDirectory、isSessionOwnedToolOutputTarget、Task 执行文件适配器和脚本调用路径。目标文件清洁。
- 在隔离项目以真实 Session 和索引附件运行 ReadTool。note.md 与 photo.png 的用户显示名为 budget.txt 与 figure.dat。单读和批读都退回首发名。把 19 字节的 accepted/confirmed 改成 19 字节的 accepted/corrupted，重开数据库，真实文本回执出现 corrupted，仅第一页及混合批次也成功。显式快照生成了另一个地址，前述文本读取将最后交付的编辑版本替换为受损版本。
- 旧实现先读原件元数据，文本仅计算包含物理路径的编辑版本，二进制又将文件从磁盘当成新上传。两者都没有将实际读取的完整内容同原件摘要核对。快照重新按扩展名生成地址，又迫使标题丢弃与原始后缀不同的会话别名。前轮修复的直接模型投影和构建暂存已核验，但该工具单独走执行文件能力。批读与单读各自解析、授权和取文件状态，祖先路径解析还在 external-directory 重复实现。
- 计划让存储层同一原件校验支持流式块和整份缓冲区，复用文本现有完整遍历及 Task 文件代理返回的原字节，在生成回执和登记编辑版本之前核验大小与完整摘要。保持正文分页和原媒体解码、权限、Task 原生及隔离执行、单项外部授权和批量工作区限制。同项目使用核验后的原引用，按会话上传名展示；普通文件、明确允许的跨项目输入及图片裁剪仍经原件写入器发布。整合重复解析与授权调用，保留混合缺件及错误契约。后端验证有效别名、同长损坏、末页与批次、文件夹伪装、截取和权限，并运行本地真实流式工具回放。无用户界面、存储版本、历史记录修补、凭据或发布变更。
- 原探针修正后用户别名为 budget.txt 和 figure.dat，保持同一规范资源及首发。普通、限行、显式快照和混合批次均返回原件摘要错误，最后有效编辑版本保持。真实本地流式模型两次独立运行，均为 session-prompt-owner-model，均两次请求、21 个工具、stop。正常回执 completed、标题本次读数.md，后续请求有首行原文；另一次在首个请求到达时替换末行，工具持久化 error，后续请求得到摘要错误。
- 回归补充 read-file-snapshot 的普通及原生 Task 真实文件、跨多个块的页外损坏和目录占位，permission-two-mode 通过权限系统实际授权匿名临时项目复制，保持原始字节、名称和执行项目归属。6 文件 68 项 585 断言和权限、脚本与会话归属 11 项 60 断言通过，覆盖裁剪前核验及恢复后的原裁剪结果。类型、文档、架构、控制租约和迁移通过。生产净减 30 行。未运行外部模型或实际容器执行器，隔离边界错误已通过后端合同复测。

## 第一百三十九轮 Recall 与计划：预览和缩略图只消费已核验原件

- 继续用户持续目标，107d7d349 已提交并在推送。未委托。读取 02-data、06-provider、07-panel 的原件、图像表示、模型准备及错误边界、2026-11-08-image-rendition-error、2026-11-19-attachment-image-display、12 月实机记录、bd21a49ca、636e098f8、f05238d60。全仓搜索 imageRendition、imageRenditionResponse、derivedImageName、DerivedAttachment、.derived、两种表示、原件与展示路由、图片准备、LruCache、trimToWeight 和后端测试。07-panel 有并行写入说明，已查看差异，与约第 1006 行的缓存合同分离。其余本轮文件无已有差异。
- 在隔离真实服务上传红色原图，暖缩略图后替换为相同 4729 字节长度的蓝色原图。公开原件返回 500，首次预览却生成蓝色并以 200 返回，缩略图也返回旧的缓存结果。原地址重新发布健康红色原件，原图变回红色而预览仍蓝色。临时缓存截成 1 字节后仍返回 200、不可解码。实测限本地附件服务和二进制解码，无界面自动化。
- 两个 variant 只查看文件状态，再由 sharp 重开原件。SVG 展示即使已经核验也会重开。派生文件按存在性命中，原路径独占创建不能保证读取者只看见完整结果。旧文件无可靠输入来源证据或完整性凭据，继续信任会把损坏时生成的版本带到原件恢复之后。仓库除后端路由和直接测试外没有派生绝对路径调用。派生表示是可丢弃缓存，不是用户原件或持久数据合同。
- 计划合并表示读取并始终先核对规范原件，以校验时返回的字节生成。取消可被改写和错误复用的磁盘中间文件，使用不可变 Blob 和已有按最近使用时间淘汰的有界异步缓存，复用模型图片准备的并发合并、失败清除和尺寸策略，按数据库命名空间、项目原件和表示隔离。每类缓存最多 16 项、32 MiB，单项超额直接交付。代价是新进程首次请求需要生成，旧缓存留在原处不再读取。保持公开地址、尺寸与编码、原件下载和错误合同。改用真实原件损坏验证存储错误，解码失败保持 AttachmentImageRenditionError。验证冷暖缓存、同长损坏后恢复、并发、数据库重开、新旧表示、文件名、失败后成功以及模型图像投影，不改用户数据和前端。
- 修正后在同一隔离服务重做原探针，原件、冷预览和暖缩略图在损坏期间均为 500 UnknownError。恢复首发原件后三条响应均为 200，预览为实际红色内容。关闭数据库后同一路径遗留的 1 字节旧缓存也被隔离。读取契约仍对可验证但无法生成图片的源返回 AttachmentImageRenditionError。6 个后端文件 60 项 474 断言、独立缓存 3 项 13 断言通过，覆盖并发、重试、内存预算、两种图片、原件下载、损坏后修复、模型投影和存储。类型、文档、架构、控制租约及迁移通过。四处生产代码净减 42 行。测试边界为真实服务与本地二进制数据；未运行界面或清理客户端既有缓存。

## 第一百四十轮 Recall 与计划：文件路径与附件地址交付同一份原件

- 继续用户持续挖掘和减法要求，107d7d349、59068461a 已核实远端。未委托。读 02-data、07-panel、12 月文件交付与读取上限记录、51da9853e、de8f34a40、b3c196d60、d7d72b0c2、file/index、server/routes/file、PromotionJournal、AttachmentStore、util 的媒体和文本解码及文件测试与检查配置。全仓核对 File.readSource、openDownload、readResolvedContent、attachmentFileDisplayName、nameFromAbsolutePath、readVerifiedReference、requireReference、MAX_INLINE_READ_BYTES 与错误调用方。工作区有并行任务，本轮六处路径初检无差异。
- 隔离真实项目发布 8 字节 brief.txt，原位换成同长 replaced，项目读取、绝对来源读取、下载均交付替换内容。声明 windows-1252 的 Café 被识别为二进制，声明纯文本的 notice.png 被识别为图片。文件内容按物理后缀及普通文件默认编码先读，元数据只参与项目显示名称和只读决策。来源路径只做提升映射，下载另开句柄。前两轮修复只约束工具和附件路由，文件接口仍有独立入口。
- 计划按当前项目、数据库和真实物理路径识别规范原件，来源先按已提交的项目提升事实定位再解析目录别名。预览和下载在返回字节前复用一次存储核验的结果，媒体类型和字符集来自同一首发元数据。超过 16 MiB（兆二进制字节）的预览只投影元数据与大小，保持内联预算。下载用核验后的整份缓冲区交付以防二次打开时内容变化，增加每个在途附件的内存和首字节等待，取消信号传到存储读取及响应。普通文件继续使用打开的文件流。保留项目路径约束、来源只读、元数据缺失诊断、普通副本和旁文件可编辑、原始下载字节及文件名。无数据库、前端、模型、调度与发布改动。
- 先写聚焦回归并复测基线，再验证声明冲突、字符集、超限、同长损坏与重新发布、两种路径及目录别名、取消、真实路由和现有普通文件合同。执行后端类型及文档、架构、租约、迁移检查，审查本轮改动后独立提交推送。
- 回归驱动的补充计划。基线 21 项通过、5 项失败，包括打开后替换。核验后的单块下载在第一个读取请求就交付 16777217 字节，无法中断，已改为根据流的读请求分片并传递取消。两个独立隔离测试又在 file-attachment-editability 第 29 行的写入上超时，两个临时数据库目录中同一文本原件的 .txt.lock 持续续期，后续清理由未退出的首项阻塞。只结束本轮两个已确认的卡住测试进程。核对 withProcessLock、withKeyedLock、共享事实锁和文件入口，File.writeText 在持有物理路径锁时调用 readResolvedContent，新增的附件读取经 withAttachmentPairLock 二次申请同一跨进程锁，争用策略会一直重试。该写入只有文件路由生产入口，未关联任务、使命、会话轮次。附件发布、读取、元数据和回收都在各自锁中走内部直接操作，不嵌套公开读取。其余生产跨进程锁的目标是目录、配置、认证等独立事实。不同项目及数据库的锁路径独立，重启后没有新增持久操作。计划在写入取得真实物理路径、通过授权后即按规范原件身份拒绝编辑，保留普通保存的锁内身份重验、版本冲突和提交后回读。复测并发、别名、多项目、故障重试及写入错误，不改共享锁重试策略。
- 最终隔离复验项目和来源分别返回 Café 与 actual text，普通文件流和原始编码保持。真实回环服务对同一份已损原件的附件地址、项目预览、来源预览、两种下载均返回 500 UnknownError，同时另一个项目五次成功。重新发布后五次均为 200，正文与下载逐字节复核。并发重新发布、五入口读取及写入时，保存立即返回 400 FileInvalidPathError 和只读诊断。超限下载返回 16777217 字节，与原件相同。取消探针从首块交付全部改为首块 16384 字节并能以 AbortError 结束，零长度和提前取消均复核。新下载会在首字节前保留一份已核验的原件，单个请求的额外内存量随原件大小增加。
- file-attachment-editability 和 server/file-download 共 27 项 113 断言通过。来源、普通文本、文件读写身份、分叉恢复、文本媒体、附件下载、媒体归属和发布保留等 9 个文件先完整通过 89 项 682 断言。最终复跑其中 88 项通过，file-read-identity 的嵌套路径检索超过内置 30 秒。日志显示连续冷启动查询依次成功，在 06:44:06（世界协调时）开始的 /find/file 进行中，06:44:07 测试超时清理开始全局实例销毁，06:44:08 报 Cannot enter an instance while global instance disposal is in progress。独立按原超时与断言重跑该文件 10 项 101 断言全过，原用例 13.42 秒。并发运行下冷启动耗时波动仍需关注。最终类型、文档、架构、租约和迁移通过。未运行产品界面或外部模型。

## 第一百四十一轮 Recall 与计划：文件索引按需读取与失效期间的并发搜索

- 继续用户持续挖掘与减法目标。上轮三笔已在上游，本轮从 b6d446c7f 开始，未委托。重读 Recall、03-control 的项目驻留、04-extensions、07-panel、第十二轮缓存方案、51da9853e 和 b3c196d60。全仓核查 File.init、file.init、File.search、readProjectIndex、目录树、计时和失效逻辑、项目启动配置、身份路由、实例状态及清理、文件事件和命令监督器、原生项目索引构建与测试。六处源码、检查与架构文件和本记录起始无差异。保留并行任务的工作区。
- 前轮嵌套搜索的真实日志在 06:44:06.202 开始请求，06:44:07.356 启动超时后的全局销毁，06:44:08.085 进入实例被拒绝。测试助手对所有请求先销毁所有实例，双项目的检索与打开循环强制冷启动 16 次。生产身份租约按目录复用，项目边界和空闲回收由 Instance 管理。保留明确的冷态路由验收，连续检索与打开应走真实复用路径。保持原超时和逐项合同。
- 真实 cli-minimal 启动两个隔离项目并分别创建持久会话，初始化后才各自在磁盘写入同名 journal-log.txt。第一次调用 /find/file 两次都为 200 空列表，销毁实例重建后才读到 west 和 east。根因为所有配置在插件初始化之后立即等待 File.init 和原生目录扫描，独立文件监听器更晚才按配置挂载。某次测量启动额外等待 129 毫秒。首次搜索可能命中初始化时的旧数据，且首次扫描错误被捕获后在一次查询内重试。全仓该初始化只有一个调用方，去掉后保持原生索引程序及调试目录树按需执行。
- 第二个实验在真实原生扫描已完成且子进程已释放时延后一次结果返回。依次将 marker-alpha.txt 改名为 beta 和 gamma 并发布目录成员变更。并发的新查询均返回 gamma，较慢的 beta 结果回到调用方后，后续两次服务请求却都回到已经移走的 beta，实例重建后返回 gamma。旧刷新先覆盖 cache 与时间戳，代次判断只控制 dirty 清除。当前结果已被清洁标记，故旧扫描能污染它。只有故意错开完成顺序是受控操作，磁盘、数据库、项目、原生进程、事件与请求均真实。
- 横向核对：生产查询入口是调试命令和 GET /find/file。任务、使命及会话通过 InstanceBootstrap 共用提前扫描，但查询结果并非执行轮次事实，也不写队列或终态。工具写入、编辑、补丁和文件路由通过 File.Edited 或 FileWatcher.Updated 发布，原生目录树调试入口直接读取，不复用索引。缓存属于项目实例，正常释放、清理、失败重试和重启均不需要跨项目共享。保持项目租约、公共响应与排序、根目录和主目录特例、原生程序部署、缓存到期 5 秒与事件语义。不改数据库、外部模型或界面。
- 实施时删除启动扫描及其公共空壳，首次搜索时才订阅并扫描。每个实例只保留当前的一份扫描承诺与完成后的有效期。失效直接放开当前引用，旧请求可以取得其已扫描结果，但旧成功或失败只能影响其自身。验证首次搜索、逆序结束、同轮复用、主动失效、重试、超时到期、重建、目录别名、两个项目、真实请求及现有文件事件用例。以正向集合替换已有缓存测试中对空列表的依赖。复核类型、文档、架构、租约、迁移和推送前的完整提交集合。
- 两个新增回归在修前均失败，分别得到空列表和旧文件。修后原探针启动扫描为 0，真实原生进程在首次搜索时启动。两个项目第一次查询便分别读回 west、east，释放并同时重建后相同。受控逆序实验中旧调用仍拿到自己的 beta，两次并发新搜索共用一次扫描，后续直接查询与两次服务请求均为磁盘上现存的 gamma。额外注入一次索引进程启动错误，首次请求收到实际错误，接下来两个并发请求共用一次成功的原生扫描。未通知的新增在 5.15 秒后出现，发布 file.edited 后另一项立即出现。
- file-search-order、server/file-read-identity 共 19 项 180 断言，原固定 30 秒的嵌套搜索本次耗时 5.72 秒，保留的冷态路由用例 10.96 秒，时间仅描述本次运行。第十二轮缓存与实际工作事件流两项 14 断言通过。类型、文档、架构、控制租约与数据库迁移检查通过。生产净减 37 行。首次查询承担本轮原生扫描成本，标准有效期内未上报的外部变更仍按既有到期策略刷新。未运行界面或外部模型。

## 第一百四十二轮 Recall 与计划：模型文件工具保护同项目已发布原件

- 继续用户持续挖掘与根因修复目标，3abb1910e 已核实上游。未委托。重读 02-data 的原件发布与修复、04-extensions 的附件另存与换版、07-panel 的只读文本和副本约定、上一轮保存锁记录及 3843450a1。全仓核查 nameFromAbsolutePath、readVerifiedReference、File.writeText、FileTime.withLock/withLocks、writeScope、checkWrite、executionFiles、读写编辑和补丁、Task 文件能力、沙箱路径策略、文件路由、检查点与回退、工作树集成及聚焦测试。八个目标路径初始无差异。
- 隔离真实项目、会话与持久附件，先用 read 读取再用 write 文本、edit、apply_patch、write 原件换版和目录别名写入。默认 workspace-write 的五种操作先由工作区保护返回 SandboxWriteDeniedError。配置该隔离项目为 full-access 后五次全都成功，磁盘内容改变，原地址的正式读取全部报附件与回执不一致。换版尤其会把旧原件本身当作可替换的普通目标，完成后其历史来源也损坏。路径权限、已读版本和字节相同都不能证明目标是普通文件。既有 File.writeText 已在锁前识别同项目当前数据库的物理原件，但模型工具直接走各自的执行文件能力。
- 针对结构化的文件内容修改，复用 File.writeText 的同一只读身份和 FileInvalidPathError。在已有授权、执行边界和文件锁内确认物理目标，补丁在首次落盘前覆盖所有源和移动目标。HTTP（Hypertext Transfer Protocol，超文本传输协议）文本保存继续在拿锁前使用已解析的路径，避免二次申请存储锁。识别器先按既有规范名筛选，普通路径免查项目数据库，最终归属仍由真实存储目录确认。保留普通同名副本、元数据旁文件、源附件另存、正常换版与原策略的拒绝合同。沿用执行适配器读写，不增加新权限、重复策略或工具选择流程。
- 文件锁也用于检查点、撤回和子代理工作树，通用同步层不承载编辑策略。写入只读判断与任务、使命、会话的执行轮次无关。明确的用户文件管理操作、原件发布及修复、任意外部进程与用户自有 shell 的文件系统能力没有因此变更。此检查只约束结构化工具的实际路径，不能构成对任意宿主进程、硬链接或外部并发换链的隔离。验证常规会话和原生 Task、别名、补丁更新与删除、成组提交、换版、普通文件和原件重新读取，复跑原沙箱、文件与工具检查和发布前仓库检查。
- 新增会话与原生 Task 用例在修前均以覆盖成功复现，修后返回 FileInvalidPathError。全权限项目重跑直接写入、编辑、补丁更新、原件换版和目录别名，五项均返回只读路径错误，磁盘和原地址正式读取与写入前一致。默认工作区策略五项均保持 SandboxWriteDeniedError。多文件补丁以普通文件更新和通过目录别名删除原件为同一组，整个请求保留原副本字节，随后合法换版得到指定新版本。读后修订、同名普通副本、文件保存与检查点行为通过。
- 真实 SessionPrompt 绑定本地受控流式模型，让 write 使用旧原件地址、新原件地址、旧原件物理目标尝试换版。两次请求均为 session-prompt-owner-model、流式、21 个工具，write 在持久消息中为 error，第二次请求携带只读错误，最终 stop，读取原件仍为发布的正文。四个读取与保存文件 67 项 526 断言，普通文件编辑、批量补丁、回滚、会话分叉和检查点相关 5 项 48 断言通过。后端类型、文档、架构、控制租约和迁移通过。未使用外部提供方、实际容器执行器或界面。

## 第一百四十三轮 Recall 与计划：按分叉消息范围继承真实文件观察，统一两层容量

- 按用户持续要求继续挖掘。上一轮 89cc397d6 已提交。未委托。读 03-control、04-extensions、0365e6f50、6d419ffec、3d541a9ac、原第九轮与分叉决策、第 142 轮实际写入合同。查遍 FileTime、copySession、observedKeys、构造工具上下文与消息标识、Session.fork 入口、selectSettledHistory、重映射、LruCache、清理、撤回与检查点、Task 代码库读取、提交作业与现有测试。目标路径初检无差异。
- 真实项目和数据库中，用户消息登记一次真实 read，在该消息前分叉。子会话读回 0 条消息却拥有父级文件版本，write 可以覆盖未读取的原文。另将同实例观察表用真实父级和 255 个隔离键填满，对最早的父级完成 12 次真实 Session.fork，数据库可查 13 个分叉，表从 256 涨至 268，再普通读取仍是 268。只有用于填满容量的会话键是测试数据。
- 原实现只在复制消息并提交之后按目录复制整个最新 Map，既不掌握观察所属的消息，也会混入分叉期间后来发生的读取。同目录子代理、排他或含末消息分叉、回退再分叉、旁聊及只取已完成轮次均经过同一路径。独立工作树本就不共享。Task 绑定执行身份不可普通分叉，允许的旁聊仍按已结算历史选取。没有可核对消息标识的代码库、检查点、回退和工作树同步版本只属于当前实例的完整历史。缓存不持久化，重启沿用现有重新读取或按上下文编辑的契约，数据库事务失败不能产生子级缓存。锁与执行唤醒不需要改动。
- 两层手写淘汰只在最早条目不是父级时才为新分叉腾位置，断言读又没有提升最近使用顺序。计划用现有 LruCache（Least Recently Used，最近最少使用缓存）统一 256 个会话和各 2048 个文件的容量。删除全仓无调用的 observedKeys 与虚假的工作树重录说明。记录携带实际工具或本地上下文所属的消息标识，分叉在消息快照同一同步边界截取版本，事务成功后才登记。完整同目录副本保留已有完整观察，截断、仅已结算和旁聊只继承消息映射覆盖的版本，连续分叉重映射所有者。缓存只保留每个文件的最新实际观察，旧版已被后续观察取代时不推算旧事实，全文覆盖须重新读取。验证原探针、正反边界对应的成功与具体错误、连续分叉、不同项目、侧聊和原有完整分叉、超额淘汰、文件冲突与清理。无新持久格式或前端改动。
- 复核补充：FileTime.read 在生成版本和写入缓存时重复规范化路径。单读和批读也在构造流式版本与结果登记之间分别解析同一路径，Windows 上两次真实路径解析可能给出不同的键。全仓 recordRevision 只有上述三处调用。计划让版本计算和登记直接共享同一个规范键，并验证文件层淘汰、读取后冲突与并发分叉。
- 修前容量、校验提升和分叉范围三项回归均失败。修后重跑空历史探针得到先读错误。填满观察表、再真实分叉 12 次和增加普通观察后始终 256，活跃父级和最新子级版本均正确。每会话 2048 个文件的检查验证上下文校验会提升活跃文件。通过延后配置读取让父级在消息快照后更新实际文件并登记新内容，子级仍持有旧版，写入新版收到 FileWriteConflictError。在另一项目复用子会话标识得到先读错误，原项目记录保持。
- 真实本地流式 SessionPrompt 读文件产生用户、工具调用和最终回复三条消息，模型 session-prompt-owner-model 两次流式请求均为 21 个工具。读取之前截断仅一条消息，必须先读。包含读取时两条消息的分叉、再次分叉、同目录子代理、旁聊、只含已完成轮次和完整分叉均命中各自应有的版本。聚焦容量、边界与完整分叉 5 项 28 断言，读取、写入、文件原件、分叉资源和读取错误 42 项 209 断言，公共缓存、补丁及检查点 6 项 49 断言均通过。类型、文档、架构索引、控制租约和迁移通过，生产净减 31 行。使用隔离磁盘和数据库，未调用外部提供方或产品界面。

## 第一百四十四轮 Recall 与计划：文件撤回的锁序和写后版本

- 继续用户持续挖掘和减法要求。上轮提交均在远端，本轮从 dd6b5689a 开始，未委托。复查 03-control、04-extensions、12 月第 6、10、32 轮检查点与撤回记录、15fdbe62d、9a1bef557、77ce62120，及项目检查配置。全仓检索 FileCheckpoints、SessionRewind、FileTime 文件锁、withSessionWriteLock、Lock.write、工具写入与补丁、子代理工作树、会话删除、命令行、服务路由、filesReverted、skippedFiles、Snapshot.revert 及相关验收。六处目标无原有差异，保留其他工作。
- 在隔离项目创建真实会话、两条消息及已落盘 v0→v1 记录。持文件锁落盘 v2，在确认旧计划的撤回已排队后发起 v1→v2 的正式记录。持锁时 1.5 秒仍在等，实验主动释放文件锁才让两项结束。清单已有两条，磁盘却被旧计划还原成 v0。外部重写后再调 rewindAndFork，同样返回 filesReverted 真、直接覆盖为 v0。原本为防止写入顺序倒挂，编辑、全文写、补丁和子代理落地都在文件锁内登记检查点，撤回却在会话锁内等待文件锁。撤回只读最早的 beforeHash，记录过的 afterHash 仅供清理保留，故解除互等仍会覆盖更新。
- 横向审计涵盖模型进入会话、任务和使命的同一结构化文件工具，以及子代理工作树提交。它们均按文件再会话顺序，检查点清理只占会话锁。命令行和服务撤回共用 rewindAndFork，Git 快照和未覆盖检查点分开处理，独立无实例调用仅有会话互斥。会话锁按实际目录隔离，实例文件锁按项目隔离，历史版本依靠磁盘清单和原件，既有 100 条、10 MiB 上限保持。无新的执行轮次或调度持久状态。重启、重试只信落盘版本，跨进程外部写入不能由进程内锁排除。
- 计划改成撤回先取得有序文件锁，再取得规范检查点目录的写锁，复用现有互斥组件删除私有队列。每目标按首个原态和最后的写后版本核对，间隔外部改写、超限无法核对、终端链接或后续已变化均走 skippedFiles，保留当前内容、已读版本与原有撤回范围。重复撤回已还原目标按实际状态结算。校验原件与写后版本使用已发布内容身份，无持久格式改动。全部跳过时保持 filesReverted 为假，命令行区分预览与实际应用并列出跳过项。通过真文件和会话复现互等、过期计划、独立调用、跨项目、创建与删除、重复撤回及混合 Git 覆盖。另行检查 Git 文件身份和损坏的检查点原件，不能把检查点路径验收外推到整个 Git 恢复。
- 新增外部改写回归先在旧代码上失败，真实的 edited、created、deleted 三种替换和中途断开的版本均被旧计划覆盖。修复后原锁序探针在写入持锁时成功登记，旧计划跳过目标、磁盘保持 v2，全量计划恢复 v0。并行两个隔离项目实际运行 ReadTool 和 WriteTool，在每个项目已持写锁时申请旧计划，均得到 2 条记录，分别保留 a2 和 b2，全量撤回恢复 a0 和 b0。原件内容按其存储地址核验后再恢复。
- 隔离 Server.App 的会话撤回请求实际返回 200，依次验证预览保持 new、应用变为 red、重复应用保持 red 且无新恢复、外部改为 own 后保留原文并返回一个跳过项。命令行实际解析 session rewind --apply，输出 NO FILES REVERTED 并对原路径标出 skipped，磁盘仍为 own。新增及相关检查点 3 项 17 断言，另 8 个文件中撤回、分叉、事务补丁、并发保存、清单和 Git 覆盖 10 项 77 断言通过。类型、文档、架构、租约与迁移通过。未调用外部模型或界面。

## 第一百四十五轮 Recall 与计划：Git 快照在记录与撤回时保留实际路径

- 接续持续目标及 c08822d68，未委托。读 03-control、04-extensions、12 月按需快照和第 32 轮路径决策、6309f07f5、c777d8ce0、snapshot/index 与 types、git-source-stage、git-source-paths、util/git、SessionProcessor、SessionSummary、SessionRewind、调试命令、既有真实 Git 测试。全仓检索 Snapshot.patch、restore、revert、diffFull、patchEvidenceSummary、normalizePatchEvidence、toWorktreeRelative、snapshotPaths、checkoutSnapshotPaths、Git 名称和零字节分隔处理。四处目标起始无差异。
- 真实隔离仓库里 `  draft.txt` 修改后输出 `draft.txt`，撤回时无前导空格的后来新文件消失，原文件仍是修改内容。old-name.txt 改名后只产生 new-name.txt，撤回后两者都消失。项目内 ..legal.txt 又被报成越过工作树。方括号样本本机正确，但查树已按字面量，检出仍允许 Git 路径模式。根因为 patch 按行切割、两次 trim 和默认重命名检测，校验混淆父级与双点开头的普通名称，去重在转成同一根路径之前。普通及错误完成的会话步骤、调试命令、分叉前的文件撤回和快照恢复共用这些路径。
- 计划与已保存比较相同，让 Git 提供以零字节分隔、显式关闭改名折叠的路径，保留文件名空格、换行、大小写和改名两端。统一以工作树为基准，区分真实父路径段，只转换当前平台路径分隔符。先归一再按首条快照去重，检出沿用字面路径。检查工作树外拒绝、原始路径与相邻文件、会话引用、重命名、比较和现有混合撤回。无持久格式或前端改动，已由旧代码截断的名称不能仅凭残缺路径推断原名，不尝试猜测。
- 两项新增回归均先失败。修后最初探针读回含空格名称、方括号名称和改名两端的精确清单，原文件和改名前内容恢复，独立命名文件保留，..legal.txt 成功。用真实 Git、会话消息、patch 分片和数据库持久化后释放并重建实例，读回上述四条路径及 子目录/..report.md。会话撤回服务响应 200，五条路径逐项一致，两个独立文件的外部内容完整保留。工作树外拒绝、相同文件绝对与相对路径的首次版本、混合检查点、会话分叉与保存比较等共 6 文件 9 项 43 断言通过。类型、文档、架构、租约、迁移通过。实测平台为 Windows，已加其他系统适用的换行、反斜线和尾空格用例，本机未运行这些分支。

## 第一百四十六轮 Recall 与计划：检查点数据完整性和批量恢复准备

- 继续持续挖掘，上一轮 90738c068 已提交。未委托。复查第 144 轮、02-data 与 04-extensions、历史检查点和第 10、32 轮记录、snapshot/checkpoint、session/rewind、util/filesystem 原子发布、FileTime 与当前服务错误边界。全仓核对 FileCheckpointRecord、beforeHash、afterHash、清单读取、采集、裁剪、恢复和删除的全部生产入口及直接测试。六处路径初检无差异。
- 真实隔离项目和检查点中，截断清单或写成对象仍读为 0 条，混入别的会话或无效内容地址读为 1 条。随后采集四次都成功覆盖了问题清单。第二份备份同长损坏，撤回抛错时第一份文件已先改成 a0，第二份仍为 b1，重发准确原件后磁盘备份仍为 xx。根因在于清单把语法错误与错误结构当成空历史，数组缺少归属和数据核对；原件独占创建直接信任同名旧文件。上一轮逐个验证与写入相邻，较后损坏仍可能留下部分恢复，且混合撤回会先修改 Git 覆盖的文件。
- 计划沿用现有格式，以唯一结构定义约束读取、写入和恢复。仅真实缺失的清单表示首次使用。无效记录或异主数据在发布前报明确错误并保留原现场，正常内容寻址数据用系统原子写入，重复发布已有原件先核对字节。正式撤回在同一组有序文件锁与会话锁内准备所有需恢复的备份，分文件核验并暂存，成功后才开始 Git 和文件更新，避免同时常驻所有原件。跳过与重复撤回语义、原始字节、文件已读版本及独立调用保留。临时文件在退出前清理。该准备过程防止损坏历史造成部分恢复，不能声明多文件重命名或外部进程写入具有文件系统事务语义。
- 锁序沿用上一轮，包含普通工具、Task、Mission、子代理工作树、命令行和服务。Git 路径按与检查点相同的工作树身份一次性裁定覆盖范围，重试和重启仍从同一会话的清单读取。无新持久字段、数据库迁移或界面改动。验证缺失、截断、结构与归属、同长损坏与再发布、混合撤回、并发、跨项目、容量、目录别名。现有提交成功后静默吞掉记录错误的工具调用另作运行实验证实。
- 三项复现回归先失败。修后截断、根类型错误、异主数据及错误内容地址在读取与写入均得到 FileCheckpointIntegrityError，清单原字节完整。损坏第二个原件时保留 a1、b1 和原已读版本，重新发布后修复为 b0、正常恢复到 a0 和 b0。混合路径验收实测损坏的忽略文件备份会让正常的 Git 目标也先保持当前内容，修复后再恢复两者。双项目真实写入与撤回重跑，两个项目都提交两条版本且独立撤回。两组共 15 项 116 断言通过，类型、文档、架构、租约与迁移检查通过。临时文件方案占用相应目标所在卷的可用空间，进程崩溃和实际提交中的系统错误不具有跨文件原子保证。

## 第一百四十七轮 Recall 与计划：写入回执分别说明已提交内容与可撤回性

- 继续用户持续目标，f0e45f0a8 已提交。独立执行。读 03-control、04-extensions、上一轮检查点和会话分叉记录。核对 FileCheckpoints.record 的全仓调用、write、edit 的新建与修改、apply_patch、子代理落地与 delegate_agent 消费、FileTime、截断和正式工具回执、格式化反馈、写入和工作树测试。write.ts 的附件定位与 04-extensions 的对应段落有已读且单独保存的并行差异，仅处理检查点段落。
- 隔离项目将会话清单截断为左花括号。三个真实工具均成功把文件依次改为 initial、second、third，回执只报告成功，检查点登记错误被四处 catch 丢弃。独立测试项目调用受管工作树落地，父目录中已经是 worker change，却抛 FileCheckpointIntegrityError，包含落地消息的分叉没有该版本。原因是所有调用都在文件提交后登记，但失败处理互相矛盾。子代理已有父消息标识却未随版本登记，还重复文件大小上限。
- 计划保持底层记录器的严格错误合同。已提交修改经同一入口构造撤回能力提示，正常回执不增加内容，失败或部分文件缺少可恢复版本时如实提醒，保留已提交的文件名、差异、版本、结果状态和已有清理选项。覆盖过大文件、未采集的链接和原件，复用同一大小上限与采集类型，不外发清单内容。工作树落地随版本绑定真实父消息。验证实际工具、对照正常写、流式模型回执、临时测试项目中的工作树落地及分叉，不对用户项目建立工作树，不改外部权限或持久结构。
- 补充回归。工作树落地和普通工具原探针都已修复，初次关联回归 12 项通过，1 项在写入工具说明长度失败。并行的 2e081a184 已提交历史附件位置能力，写入说明从既有预算内变成 816 字符。复核 write.txt、write.ts、历史位置合同、04-extensions、所有说明断言和附件写入测试，write.txt 当前无未提交差异。将合并重复的目标与原件措辞，保留两种来源、历史前后角色、原件与局部图、三种错误和增量修改指引，按已有 650 字符限制复跑。补测真实超出备份上限的附件保存。
- 原有普通写入及工作树探针均先失败。修复后 write、edit（含新建）和 apply_patch 保留真实已提交结果，同时说明历史校验失败。临时受管工作树在相同损坏下返回 applied 和 checkpoint_warning，父文件字节及包含父消息的分叉版本正确。超过单个备份上限 1 字节的附件按原样保存，明确提示检查点不完整。正常格式化、原件换版、补丁和历史定位继续可用。回归 16 项 113 断言及历史与附件 6 项 40 断言通过，类型、文档、架构、控制租约、迁移通过。
- 真实 SessionPrompt 在隔离项目中接入本地受控流式模型。初始化的 write 说明 608 字符，保留原 650 限制。两次模型请求均为流式、21 个工具和 session-prompt-owner-model。持久化的 write 为 completed，下一次模型请求中同时出现保存成功和检查点不可用，文件实际内容正确，损坏清单保留，最终 stop。未调用外部模型、真实容器或产品界面。并行的 2e081a184 已单独提交，复核本次 write.ts 与架构仅含本轮检查点段落。

## 第一百四十八轮 Recall 与计划：步骤补丁与会话比较使用同一对树

- 继续用户持续目标。4dfaa2b74 已提交。未委托。重读 03-control、04-extensions、12 月按需快照与会话摘要决策、本轮第 145 轮记录、snapshot/index、types、util/git-source-stage、SessionProcessor、SessionSummary、会话恢复和真实工具流测试。全仓核对 Snapshot.track、trackRequired、patch、restore、stepPreSnapshot、step-finish、snapshot_patch、patch 分片与调试命令。五处路径初始无差异。
- 隔离项目启用快照，经受控流式模型发出一次真实 write，生成 report.txt。在结束树已取到时另外创建 outside.txt。真实前后树比较只有 report.txt，保存的 patch.files 却包括 outside.txt，按实际会话撤回后独立文件消失。两次流请求均为 21 个工具。统计该运行中 Git 列举文件的命令 9 次。正常步骤先取变更前后两棵树，再用 Snapshot.patch(前树) 重建第三个临时索引与变化中的工作区比较，结果与摘要证据分裂。清理分支还重复实现补丁发布，摘要出错期间未清除已提交的基线可能导致二次观察。
- 正常、工具错误、取消和重试均由同一处理器负责。Task、Mission、普通会话、委托子代理沿用其各自处理器及项目实例，批内多次变更只应共享一次基线采集。纯文本和只读批次不需要树。恢复使用已有持久化证据，不能重建过去时间点的工作区。Snapshot.restore、调试和未完成步骤仍有明确的现场读取语义；它们不应改变已取得终点的正常批次。计划令同一入口可直接比较两棵树，正常流程从已完成步骤的起止树发布一次补丁，合并收尾路径，不将已完成观察再次改为工作区扫描。保留原错误与观察失败的区分、摘要触发和零字节字面路径规则。验证并发写入、晚到文件、流式持久化与实际撤回、只读和异常路径、原有现场比较，无新增持久字段或外部模型。
- 复现和实现。并行改动原生进程监督器后首次直接运行测试触发 Rust 工具链准备而超时，改用仓库 script/run-with-inactivity.ts 预备监督器后按原 90 秒超时复跑，新增回归明确多出 written-after-finish.txt。修复后每批仅一次 Snapshot.track 决定是否启用，已启用批次取一次 trackRequired 作为结束树。两棵树直接比较，清理和正常流程共用一次性补丁发布，删除重复索引、批内重复状态及发布实现。两处生产代码净减 22 行。单树调用按现场再取一棵树，显式整树恢复仍含晚到路径。
- 隔离数据库、真实 Git、SessionPrompt 和本地受控流式模型复核。在 step-finish 入库后创建 outside.txt，流式两次请求均使用 session-prompt-owner-model 和 21 项工具，结束为 stop。Git 列举由 9 次降至 6 次，保存的补丁与真实树比较均仅列 report.txt。SessionRewind 撤回保留 outside.txt 原文 independent。独立现场验证两树比较列 first.txt，单树比较列 first.txt 及 late.txt，Snapshot.restore 恢复 original 后现场差异为空。
- 故障注入初次命中输入阶段，随后限定结束记录已持久化。正常待机信号只适用于等待新输入，错误终态经 SessionPrompt.waitForFinish 核实已释放执行权。摘要报错时落库原错误及一份 report.txt 补丁。结束树捕获报错时落库实际错误，仅通过写入检查点撤回 report.txt。两者均保留独立文件。后者若未生成检查点，仍缺少本次变更的可靠结束证据。历史错误路径、批次期间的并发工作区变更、步骤已修改路径的后续同名改写不在这次修复范围。
- 验收使用 packages/opencorvus 下 bun run script/run-with-inactivity.ts --inactivity-ms 120000 -- bun test --timeout 90000，on-demand-snapshot 4 项 13 断言，round32-sandbox-rewind-hardening、harness-round2-capabilities、harness-round3-closure、sota-session-fork、saved-session-snapshot-comparison、harness-round9 中快照与撤回用例 9 项 46 断言通过。后端类型检查、文档检查、架构索引、控制租约和数据库迁移检查通过。无外部模型请求。

## 第一百四十九轮 Recall 与计划：保护会话 Git 补丁后的独立改写

- 继续用户要求的持续根因治理。上一轮已有远端 7513b9b3c 等五笔实质进展。重新核对 main、当前目标、03-control、04-extensions、12 月第 2、3、4、10、32 轮与按需快照记录及本记录 144 至 148 轮。全仓检索 SessionRewind、Snapshot.revert / patch / restore、treeObjects、Git 对象核验、file/time、FileCheckpoints.revert、affectedFiles、skippedFiles、SessionProcessor、MessageStore 分片排序、命令行、服务及分叉测试。初始拟改九处文件未见工作区差异，保留独立界面和媒体改动，未委托。
- 按原隔离真实流式写入重跑，步骤后外部改写 report.txt，撤回返回 applied=true、skippedFiles=[]，一个检查点和一个 Git 补丁，目标读回 ENOENT。预览还把同一路径分别计为绝对、相对两项。独立 Git 项目以真实保存的两步起止树、消息分片和数据库重建实例，服务两次均返回 200 和 filesReverted=true。10 个路径中外部修改、新增后改写、删除后重建、外部删除、方括号名改写及两步间插入写入六个路径都被回滚。Git 路径排除了同名检查点以防中间版本覆盖最早基线，但撤回只提取起始树和文件清单，丢掉了相邻步骤结束树，直接执行整树恢复的强制语义。以计划路径非空代替实际变动也导致重复报成功。
- 普通、Task、Mission 和子代理会话共用处理器。正常分片按同一消息的 step-finish 与随后 patch 配对，遇下一步重置，不能借用其他轮次、其他消息或摘要终点。不完整、取消、持久化失败等缺终点的 Git 路径缺少恢复依据，保留现场并报告 skippedFiles。生产入口命令行与服务共用 rewindAndFork，分叉、预览和执行分开。显式 Snapshot.restore 与底层精确恢复保持原语义。多项目以当前项目 Git 目录及工作树为准，沿用现有有序文件锁、会话检查点锁和 Git 覆盖检查点的优先级，串行、并行、重启与重试均从同一份持久记录核对。不会修改调度、队列或唤醒。
- 方案在会话撤回按路径读取起始及结束树的真实 Git 对象和模式，跨步骤验证衔接，持锁仅核对目标路径的当前物理内容，避免重扫整仓。已还原则保持原状，证据缺失、链接、不可核实的转换、内容不符或中间版本断开时跳过。先核对全部 Git 证据再写入，复用原检出和删除组件。只刷新实际恢复的已读版本，合并检查点与 Git 的真实执行结果。保留第 32 轮确立的路径表示和 Git 优先级，同时预览按实际文件去重，避免同一文件一行跳过另一行未标。旧测试仅手填起始树的完整成功流程补齐真实结束分片，另测缺终点。无持久格式、接口字段、配置、发布或界面改动。风险是旧历史若缺结束证据将跳过，操作系统外部并发写入与磁盘故障仍不具备跨文件事务。以正向回归、真实流式写入、重开实例服务、连续与断开历史、重复撤回、精确恢复、检查点混合、类型与仓库检查验收。
- 复核另三组显式成功用例和 fork 的持久化写入方式，四处均重复构造仅含起始树的片段。本轮增加一个后端测试辅助文件 test/fixture/snapshot-step.ts，统一取真实结束树并构造同一步的结束记录和补丁。拟改范围共十处。
- 补充同轮横向复核。两项新增测试已在旧代码上失败，初版 Git 核对后 14 项 65 断言及关联 10 项 93 断言通过。两个隔离项目内再把父目录替换为指向另一项目的目录链接。Git 针对 209 路径的实际执行保护了链接下文件，但只走检查点时，另一项目同名同字节文件被覆盖为 prior version，原项目保留 same contents。重新放回原目录后再次撤回才还原实际目标。原因是 smallRegularFile 仅核对终端，当前内容能证明字节相同，不能证明父目录身份。已审查四个检查点写入入口、util/filesystem、file-entry、git-source-paths、FileTime 与会话锁、独立无实例调用，既有 Git 源采集检查器使用抛错语义，目录替换需逐路径跳过。一并将父目录逐级检查抽至 snapshot/rewind-target.ts，由 Git 和检查点共享，检查点暂存前与提交前独立核对。父目录缺失允许恢复已删除目标，路径经过链接或非目录时跳过。计划新增文件原先不存在。补充真实跨项目目录替换、重新放回目录和混合撤回回归。
- 实施和复验。保留 Snapshot.revert 的原精确恢复，SessionRewind 选择核对模式，按同一消息内的顺序消费每个结束记录一次。核对只读目标对象，复用 Git 的 ls-tree 与分批检出，hash-object --no-filters 比较现场物理字节，不将独立改写写入对象库。检查点和 Git 共用 hasPlainParents。新增的链接回归在原检查点实现上确实把两个路径都报告为 restored，包含通过链接重新创建的已删文件。修复后隔离项目中的 SessionRewind 返回 filesReverted=false 和 note.txt 跳过，另一项目保持 same contents。恢复原目录后返回 true，仅原目录目标变为 prior version。
- 隔离本地受控模型两次请求均流式、每次 21 个工具。真实 write 执行完成后插入独立改写，持久化的一个检查点、一个 Git 补丁只展示一次 report.txt，撤回跳过并读回 afterwards by someone else。209 条 Git 记录跨两个批次，首次恢复 205 条，晚到变更、同长度二进制改写、只改换行、目录指向另一项目四条跳过，第二次恢复 0 条。两个项目内容正确。以实际对象为准，若 Git 清理过滤或换行规范化使现场和对象本就不同，也会保守跳过。只在 Windows 验证，目录链接用 junction。
- 实例销毁重建后以 Server.App 的会话撤回接口再次执行，两次响应均为 200，受保护的六条路径及内容相同，四条连续写入目标还原为原值，filesReverted 依次 true、false。按上轮测试运行器执行 round32-sandbox-rewind-hardening、harness-round2-capabilities、harness-round3-closure、sota-session-fork、saved-session-snapshot-comparison、harness-round9、on-demand-snapshot 的快照与撤回用例，15 项 69 断言通过。harness-round10、round6-disjoint、harness-round4、write-attachment、sota-harness-context-parallel-patch 的检查点和写入用例 10 项 93 断言通过。后端类型、文档、架构、控制租约及数据库迁移检查通过。

## 第一百五十轮 Recall 与计划：撤回统一会话归属和持久顺序

- 延续问题挖掘和减法。第 149 轮已提交 fbaf8670a，推送检查进行中。未委托。重读 02-data、03-control、04-extensions、12 月第 2、3、4、32 轮和上轮撤回范围。已检查 CLI（Command Line Interface，命令行界面）的 session rewind、fork、bootstrap，服务会话路由、active-project-session、Session.assertLineageInProject、Session.fork、Session.messages、MessageStore 的 stream 与 forkSnapshot、时间戳分配、压缩投影和相关测试。全仓检索 SessionRewind、planRewindFromMessages、assertActiveProjectSession、assertLineageInProject、/rewind、所有直接调用与公开文档。五处路径在开始时无未提交变化。
- 两个临时独立项目，用甲的会话、两条真实消息及检查点，在乙项目向同一会话请求撤回。服务拒绝并返回 404 NotFoundError，原文为 new，甲的预览为 200。实际命令解析 session rewind --apply 从乙却返回成功，将甲的绝对路径文件改为 red。在另一项目直接 preview 也可读到甲的消息范围。服务独自检查当前项目与祖先链，公共撤回入口按会话编号直接查询消息和清单，并允许缺少项目上下文时使用进程目录。带分叉的撤回先落盘再进入 Session.fork 的项目检查，事后拒绝无法撤销前面的写入。
- 顺序方面，普通实时输入会自动分配递增时间，首次探针未出现并列。复制或恢复的既有等时刻历史必须按持久排序处理。隔离数据库中将两条合法消息的行与消息时间置为相同，Session.messages 读回 msg_Test、msg_test，均在 100；预览最后一条得到后续 1 条，第一条反而 0，撤回第一条后文件仍是 last。MessageStore 流逆序读取后统一反转，与分叉的 time_created、id 升序相符；重新 localeCompare 排序引入本机语言规则，改变同一份历史的边界。
- 计划将服务既有的 Session.assertLineageInProject 移到预览读取之前，由两个生产入口和文件撤回共用。保留服务的未找到错误、父链、检查点、分叉及同项目界限。移除全仓无其他引用的外露 planRewindFromMessages 和额外排序，直接消费会话存储顺序，去除进程工作目录替代项。普通会话、任务和使命下子会话均沿真实祖先链，读取不依赖当前执行轮次。并发项目由实例上下文隔离，预览、应用、失败重试和分叉从相同入口进入，不改调度与持久结构。无界面或对外字段变化。验证错误归属、正确项目、并列时间、预览、应用、分叉、服务、真实命令及回归。
- 两个聚焦回归已在旧实现失败，乙项目的应用请求实际返回成功，并列时间的第一条记录之后计数为 0。进一步查明 FileCheckpoints.forMessages 在库内已有完整的会话归属、空范围和筛选实现，测试与文件写入均使用相同原语，本轮直接按目标之后的已验证消息集合取记录。这样无效目标先按消息范围报错，空范围无需解析无关历史，避免全读后再实现一次过滤。
- 已核对第 149 轮 fbaf8670a 推送成功。修复后仍以同一组独立项目实测，项目乙的服务请求为 404 NotFoundError，命令行同样返回 NotFoundError，项目甲文件为 new。甲的服务预览返回 200、false、new，执行返回 200、true、red；重新写成 new 后从甲调用真实 session rewind --apply 也恢复为 red。等时刻历史按存储读回的 msg_Test、msg_test 预览，依次有 1、0 条后续消息，第一条之后检查点计数 1，撤回读回 first。两个生产文件共减 17 行。
- 在 packages/opencorvus 运行 bun run script/run-with-inactivity.ts --inactivity-ms 120000 -- bun test --timeout 90000，按 SessionRewind、rewind reports external 和 a queued rewind 聚焦 round32、harness-round2、harness-round3、harness-round4、sota-session-fork 和 harness-round10 共 12 项 56 断言通过。后端类型检查、文档、架构索引、控制租约、数据库迁移与服务路由检查通过。

## 第一百五十一轮 Recall 与计划：分叉被拒时保留工作区

- 继续用户要求的多轮根因调查和减法。上轮 f50c759e7、fbaf8670a 已在远端。起点 f3145de92，独立处理。重读 02-data、03-control、04-extensions、project-memory 中分叉所有权约定以及 12 月第 3、10 轮、Session 分叉设计、144 至 150 轮记录。全仓核对 SessionRewind、Session.fork、throughMessageID、TaskBoundSessionForkError、MissionSessionAuthorityError、错误映射、FileTime.forkSnapshot / inherit、FileCheckpoints.revert、Snapshot.revert、hasPlainParents、任务祖先、消息复制、事务、命令行、会话与网关路由、面板和子代理入口、现有聚焦用例与公开文档。审查软件开发工具包（Software Development Kit，SDK）构建脚本、事务替换和文档生成。拟改源码、测试、架构、SDK 产物和公开参考文档起始无本地差异，保留其他任务所有改动。
- 两个真实生产入口复现。隔离项目和数据库保存目标、后续消息、old 到 new 的检查点。对未完成助手消息同时请求恢复与分叉，实际服务返回 500 UnknownError；对使命会话返回 409 MissionSessionAuthorityError，真实 session rewind --apply --fork 命令返回相同错误。三次均在请求失败后读到 old。正常会话返回 200 且分叉、还原均完成。当前 rewindAndFork 先 applyRewindPlan，再执行 Session.fork。前轮归属判定只能确认当前项目，不代表用户请求的复制条件已满足。把两次调用直接互换又会令损坏的检查点产生无用分叉。未完成目标当前抛通用错误，服务会丢失根因；撤回目标缺失同样抛通用错误。服务的撤回接口还遗漏既有复制冲突的声明。
- 保留 Session.fork 为唯一复制与授权入口，包含事务内对 Task 根会话和工作者的祖先关系、Mission 权限与删除收敛的重检。普通会话、独立侧会话、子代理和已有只分叉入口沿用自己的契约。文件单独恢复无需会话复制。计划先解析 Git 树并验证、暂存检查点原件，在现有有序文件锁内进入真实分叉事务，成功后才按写后版本复核并修改目标。检查点暂存选最近已有普通父目录，恢复缺失目录推迟到真实应用。目录链接、不同项目、重复执行、已有错误和中断历史沿用前轮规则。不跨异步文件操作持有数据库事务，不合成副本或回退既有审计记录。若数据库复制已提交而文件应用随后失败，必须携带真实新会话编号和部分应用风险，不能宣称跨存储事务原子性。
- 未完成的包含式分叉统一返回带会话、消息身份的 409 冲突。目标不存在用现有 NotFoundError。会话、撤回及网关共用同一分叉冲突响应声明。用现有构建器重建 OpenAPI、SDK 和中英文接口参考，只提交本轮实际差异。验证旧路径失败、真实服务和命令、任务与使命冲突、未完成消息、成功恢复、损坏备份、缺失目录与提交后故障，保留单独预览、分叉和仅文件恢复。无新持久字段、调度、执行轮次、外部模型或产品界面改动。
- 首轮回归中入口声明更新与旧测试加载交错，Task 文件出现模块导出不一致。单独重跑时权限错误正确但实际文件 prior，直接坐实误写。修后首组三项 13 断言通过。真实服务未完成边界和使命均为 409，命令行使命冲突保留 new，普通恢复返回 200、创建分叉且内容为 old。独立项目持有快照索引锁制造检出错误。服务缺失消息 404，检出时 500 SessionRewindApplyError 的源与已创建分叉编号和持久会话相符，仅文件重试后为 initial 且仍为一个分叉。
- 复核初版生成结果：namedErrorResponse 只投影错误名，数据变为任意键，无法从 SDK 直接取得类型明确的新会话编号。参照 SideChatSourceError 的真实结构，用各自 NamedError.Schema 生成分叉冲突与撤回失败。全仓查无 Session.TaskBoundSessionForkError 属性调用，只有会话内部抛出点。把三个错误声明集中到新叶文件 session/fork-errors.ts，避免通用服务错误模块加载整个会话实现和重复字段。文件原不存在。仅对本次生成的同组产物重建，保留其他差异。加入真实检出锁、重试及新会话身份回归。
- 最终实测：普通 session/fork、gateway/control/action 与组合 session/rewind 对未完成回复均返回 409 IncompleteSessionForkError，分叉和网关响应的 sessionID、messageID 与输入一致。使命返回 409 MissionSessionAuthorityError，命令行也拒绝，原文均为 new。正常合并请求返回 200、filesReverted=true 和真实新会话，文件为 old。公开 SDK 重建后分叉冲突与已提交副本标识均来自结构化类型，OpenAPI 与两种接口参考只改变相应三个操作。脚本为 packages/sdk/js 的 bun run build 和根目录 bun run docs:api。
- 验证在 Windows 通过仓库 run-with-inactivity.ts 运行。sota-session-fork、compaction-task-authority、mission-public-session-authority 共 12 项中的 11 项通过，round32、harness-round2/3/4/10、on-demand-snapshot 中的 20 项通过 17 项。首次联跑 4 项超时。现场 12 个逻辑处理器满载，测试运行器因 60 秒用例超时结束一个 Git 进程，内层监督器未能发布 settled.json。外层记录物理与输出结束，按真实运行终态确认后再测。保持原超时及断言，单组串行复测分叉边界、排队撤回、改名路径和恢复并分叉，依次 38.9、7.2、33.5、32.6 秒，4 项 23 断言通过，32 个目标用例均已通过。后端类型、架构、路由、文档、控制租约及数据库迁移检查通过。
- 边界：仅数据库分叉是独立事务。无效树引用与损坏的已用检查点原件在创建分叉前拒绝。实际检出失败、磁盘错误或后续外部改写可能使文件只部分恢复，返回的错误保留可查的新会话及原因，不自动复制第二次。未覆盖系统断电、进程强制退出与其他平台。
- 补充真实无效树验收。隔离快照仓库引用只在用户项目存在的提交时，服务返回 500 SnapshotIntegrityError，新会话数 0 且 report 原文 new 保留。现有快照错误类型已在其他接口生成，但撤回的 500 声明遗漏此类实际结果。复用 Snapshot.SnapshotIntegrityError.Schema 补入同一响应并重新生成，保持服务错误实现唯一。
- 再次生成后，用 @opencorvus-ai/sdk 的 createOpenCorvusClient 和仅绑定本机回环的实际 Server.App 服务走 session.rewind。缺失目标返回 404 NotFoundError 和 0 个分叉，持检出锁时返回 500 SessionRewindApplyError，源和分叉编号均与数据库一致，1 个分叉且文件仍为 new。释放锁仅请求文件恢复得到 200、filesReverted=true、内容 initial，保留同一个分叉。

## 第一百五十二轮 Recall 与计划：区分会话自身写入、继承历史和指定输入的变更

- 延续用户的持续问题挖掘、根因处理与减法。上轮 d31431e2e 已核对远端。起始 b8c67a217，未委托，保留并行任务改动。重读 02-data、03-control、04-extensions、07-panel、project-memory、12 月分叉与独立侧聊、按需快照、保存比较、压缩时间顺序、R13 摘要优化、144 至 151 轮记录。全仓查 Session.fork、MessageCopyEvidence、copySources、SessionRewind、SessionSummary、snapshotRangeForSession、computeDiff、Session.messages、MessageStore、acceptedInputMessageIDs、completedReplyPredicateSql、session.diff、公开接口客户端、相关测试及构建。初始检查涉及的 14 处路径无工作区差异。
- 在隔离真实数据库、Git 和受控流式模型中，源会话通过 write 生成 report.txt，模型两次均流式、21 个工具。源有一个补丁和一个检查点。普通分叉、侧聊和子代理三类副本的消息都带 copySources，补丁被当作本会话操作，检查点计数为 0。尚未执行任何本地写入，三者的摘要均列出 report.txt，三次执行文件撤回都返回 true 且文件为 ENOENT。历史记录保持原样。另起项目跨两代分叉，助手仅有快照分片时 copySources 是空数组。第一代在 same.txt 上写入自己的检查点，并用 Git 写入 own.txt。重开实例后预览误取两个 Git 补丁，已匹配的一个本地检查点被继承补丁排除。撤回后 same.txt 仍为 child，应为 source。第二代全是继承记录，仍取到两个补丁和完整起止树。
- 分叉在事务内以新消息和分片身份复制历史，保留原始诊断及来源。历史证据不能授予副本撤销来源会话写入的能力。原实现仅以新的 sessionID 查询，未区分复制消息和本地消息。计划保留副本全部可见消息及边界位置，只有未标记 copySources 的本地消息能提供撤回依据和新的会话比较。检查点沿用会话原有归属，不去读祖先目录。摘要两端都按同一条件筛选，包含空来源数组。历史版本 2 比较文件保留，按既有下一次会话摘要发布时机刷新，不以新查询覆盖原记录。
- 横向检索还证实 session.diff 接收 messageID 却直接返回整份已保存比较。真实回环服务和 SDK（Software Development Kit，软件开发工具包）查询第一条、第二条、补充输入、只读空输入、其他会话编号和整会话，6 次都返回 200 及相同两个文件。指定消息改从持久化快照分片选出实际相关的步骤，用户消息按助手接收关系，助手消息限定自身。复用 completed-reply 的接受输入查询条件，保留终态及控制回执规则，普通、任务、使命、子代理、恢复与排队共用同一接受关系。无相关证据返回空数组，跨会话或未知编号返回既有 NotFoundError。同一连续区间比较首尾，分离的写入各保留自己的端点，避免把穿插的独立改动计入。无编号仍读原历史文件。只读持久证据，不按现场字节推断，查询不写整会话比较。
- 全仓无 SessionSummary.computeDiff 调用者，R13 已用数据库查询替换。删除未使用的全消息扫描及内部 summarize 的闲置 messageID 参数，保留会话汇总的索引查询与消息级筛选。通过现有 SDK 构建和文档生成器更新公开声明。验证源与副本、同路径覆盖、空来源、多代重启、真实模型流、输入批次、交错步骤、未知编号、服务和聚焦回归。无新持久字段、数据库迁移、用户界面或外部模型依赖。旧的无来源标记记录缺少辨别依据，不猜测归属。
- 补充范围与根因。首次探针及复测分别返回整份、单条正确的记录，但临时 Bun 监听器默认 10 秒空闲时限引发一次额外读取。按生产 Server.listen 的回环随机端口重测，6 次调用、6 次实际请求并全部结束，期间故意改变现场字节，结果仍来自保存树。初次 SQL 查询计划确认使用消息会话及分片消息索引。既有完成回复 SQL（Structured Query Language，结构化查询语言）拆出接受关系后保持终态条件不变。全会话取端点和指定消息取归属与分片均置于各自一个读事务。首次用例父消息不是最后接收的输入，改为真实尾输入后保留交错断言，两项 14 断言通过。最终整合复跑中另有外层静默时限结束用例。确认保留的运行目录、进程退出和物理收敛后继续。检查监督器和周期数据库日志，PASSIVE 检查没有 busy，现场处理器满载。
- 每条消息查询会按实际独立区间调用 Snapshot.diffFull。独立 Git 项目四个路径、两棵已保存树，记录进程监督器真实调用为 status、diff、diff、ls-tree、ls-tree、cat-file 共 6 次，当前负载下 13996 毫秒；同一棵树仍为 status 和两次 diff。按消息查询会放大已有比较的重复开销。已查 snapshot/index 与 errors、util/git、project/vcs、build/agent、git-source-stage 和 saved-session-snapshot-comparison、round32、harness-round9 的全部相关调用。构建只取大小，工作树比较读动态现场，均不提供保存树到保存树的完整零字节协议。本轮另两处拟改路径起始无差异。实测 Git 原生 --raw --numstat -z --no-abbrev --no-renames 一次给出完整对象标识、模式、状态及行数。改用该协议，保留路径原字节边界、独立的二进制证据与现有受限批量读取。读取保存历史不需要初始化仓库或查询用户工作区状态。记录不一致按快照完整性错误处理，缺失树不能伪造空记录。比较原始输出、相同树、异常路径、空文件、空内容、重复对象和二进制，保持原测试时限。
- 第 152 轮实测。受控本地模型两次请求均为流式，均暴露 21 个工具，真实写 report.txt。普通分叉、侧聊、子代理均保留原始消息和分片，补丁、检查点、本会话比较均为空，执行文件撤回后仍为原文。源会话仍可撤回自己的新文件，独立文件和历史消息保持原值。跨代重开后第一代各取一个补丁和检查点，撤回后 same.txt 为 source，own.txt 为 draft，第二代两个计数均为 0。生产 Server.listen 接收正式 SDK 的 6 次请求且 6 次完成。首条仅 same.txt，后条和补充均仅 own.txt，空输入为 []，跨会话 404 NotFoundError，整会话仍有原两条。使用改写后的现场文件和重新打开的实例复核，查询只反映保存时的两侧内容。
- 对比 Git 进程记录，四文件输出逐字段一致，6 次进程降为 diff、cat-file 两次，单次观测 13996 到 6096 毫秒，同一树 3 次降为 1 次。Windows 本机负载起伏大，时间只作现场记录。验证同内容的二进制属性文件、文本文件、带签名字节的多字节文本、空文件、前导空格及方括号文件名，文本重复对象只读一次，二进制路径保留独立分类。后端快照与输入纠正、调度回执、会话比较重连等 10 项 65 断言通过，新增分叉及消息用例整合复跑 2 项 14 断言通过。首次整合快照用例中 3 项 32 断言通过，2 项遇到既有 60 秒时限，进程监督器确认收尾。只在独立命令中将同套 Git 2.45.1.windows.1 的原生 bin 目录置前，未修改用户环境。并行写入单测原时限复测 8 断言通过。保留的改名用例目录显示一次超时时还在首次捕获，4 次配置命令在初始化后耗时约 25 秒，系统 12 个逻辑处理器满载，采样处理器队列长 194。
- 独立真实仓库复测保留 2 个修改、添加和删除各 1 条，撤回后 5 个文件内容逐一正确，包含容易混淆的前导空格、方括号和同名近似文件。故意比较两个相同的缺失树，实际抛 SnapshotIntegrityError，操作为 snapshot comparison。原改名用例随后在原 60 秒时限内通过 9 断言。完整记录至 checkout 共 41 次真实进程，其中首次捕获从 status 到 write-tree 15 次，后续两次均 9 次，后续追查临时空索引和首次设置的重复开销，不能绕过用户排除规则和链接语义。当前只优化已保存对象间的比较。
- 包类型检查收窄问题已解决。明确声明比较行的类型，最终后端类型、文档 370 项、架构索引 20 篇、控制租约、数据库迁移及路由检查均通过。重新生成客户端类型和文档。涉及 7 个生产源码文件，新增 159 行、删除 207 行。安装产物、历史数据和别的工作区差异保持原样。未执行用户界面自动化、真实外部模型、跨系统实机测试或发布。

## 第一百五十三轮 Recall 与计划：源文件暂存和链接比较共用索引

- 延续用户的持续挖掘和等价减法目标。上轮 c7787e6ff 已提交，推送检查期间上游有并发前进，按规则重新同步核实。当前本地 afa4b61f9，未委托。开始核对本轮 6 个路径及 project/vcs.ts 均无差异，不触及并行工作。重读 git-source-entry-enumeration、04-extensions、12 月 VCS（Version Control System，版本控制系统）加载、工作区隔离记录及 e1a50336f、43b09cbc8。全仓查 gitSourceSnapshot、gitSourcePaths、gitSourceIndexEntries、stageGitSourceEntries、gitSourceLinkDiffs、gitSourceStatus、git-index-lock、工程状态、构建和引擎、归档、命令行、隔离工作树与聚焦测试。
- 上轮实际改名撤回跟踪显示，每次暂存都调用 3 次 ls-files。另建真实隔离仓库，已跟踪普通文件修改、未跟踪文件加入、未初始化的 160000 子模块保留原提交。通过公开 runner 采集并原样执行 hostGit，7 条暂存命令含 --stage、--others、--stage，暂存后读回内容和子模块身份正确。gitSourcePaths 先把 gitSourceSnapshot 的 indexed 投影丢弃，暂存随后对同一准备索引请求第二次 --stage。旧优化只让版本控制状态使用已查投影。所有链接比较调用也已传入 source，仍有自己重新查一遍来源和索引的闲置实现。
- 在一次来源枚举中复用已计算的 gitlinks 和已跟踪集合，保留暂存返回值 tracked、untracked、paths 及其排序。不改变通用路径调用者输出、原生忽略规则、链接字节、命令环境、私有准备索引或前态锁。链接比较要求调用者传入已取得的 source，索引使用其记录，具名版本仍读独立的树。删除重复读取及多余导出。验证真实暂存的索引和新文件投影、未初始化子模块、已删除链接的实际内容、状态与并发索引事务。无新缓存、配置、迁移、界面、调度及公共服务接口变化。
- 复测同一真实暂存，命令由 7 降至 6，ls-files 只取 --stage 与 --others，读取索引里新文件、修改文件的字节和 160000 条目均正确，路径投影前后一致。以已跟踪的子仓库和未初始化子模块复现，改前明确多一次 --stage，改后 11 断言通过。将空链接结果用例换成索引原有 120000、现场已删除的真实条目，取完投影后从真实索引移走，仍可按原投影给出删除和一行删除统计，9 断言通过。
- 再建独立仓库，使同一链接在提交、索引和工作区分别为 name-a、name-b、已删除。状态为 MD pointer，读取投影后再移除索引条目，按 index 和 HEAD 分别返回删除 name-b 和 name-a 的补丁。隔离工作树、并发观察、并发写入冲突、保存快照比较 4 项 16 断言通过。包类型、文档、架构索引、控制租约、数据库迁移及路由检查通过。3 个生产文件新增 16 行、删除 29 行。未改变用户目录、Git 配置或发布流程。上轮推送检查均通过，因并发远端更新首次写入被拒，重新拉取合并无冲突并核对授权与验证，已从远端 main 核实 c7787e6ff。

## 第一百五十四轮 Recall 与计划：捕获和恢复使用同一份物理文件证据

- 原始要求继续挖掘与根治、等价减法、按轮验证提交。第 152、153 轮 c7787e6ff 与 9daa4875d 已核实在上游。开始时 e9a68e828 与远端一致。保留其余 186 项工作区变更，未委托。本次预计 6 个路径均已查阅且无差异。重读 02-data、04-extensions、git-source-entry-enumeration、12 月保存比较、按需快照、工作树和撤回记录，以及 65d0bfc98、c777d8ce0、7513b9b3c、fbaf8670a 相关演进。全仓查 Snapshot.track、trackRequired、diff、patch、restore、prepareRevert、revert、snapshotCacheRoot、ensureGitDir、isUsableGitDir、core.autocrlf、core.symlinks、OPENCORVUS_SNAPSHOT_CORE_*、stageGitSourceEntries、gitSourceSnapshot、gitSourceEntryArgs、Filesystem.writeAtomic、info/exclude、文件检查点与相关测试、环境示例和说明。核对 [Git 文件属性](https://git-scm.com/docs/gitattributes)及 [Git 单次命令配置](https://git-scm.com/docs/git)。
- 原生 Git 及隔离项目复现。Windows 默认把回车换行（Carriage Return and Line Feed，CRLF）保存成换行（Line Feed，LF），撤回 hash-object --no-filters 按原字节识别现场。仅写入后立即撤回，普通 note.txt 为 skippedFiles，声明 -text 的 verbatim.txt 正确恢复。另一个项目人为预置既有私有仓库和 core.autocrlf=true，工程分别声明 text eol=lf ident、嵌套目录 UTF-16LE（Unicode Transformation Format 16-bit Little Endian，16 位小端编码）和 binary。前两类原件被换行、标识展开或重编码覆盖，只恢复了第三类。只在隔离私有仓库 info/attributes 实验禁用三种转换，3 个文件均恢复原有物理内容。项目自己的暂存对象前后均为 before 加换行及折叠的 $Id$。
- 单次初始和后续捕获分别启动 14 和 8 个进程，回退再取 status。真实默认索引损坏但捕获写入独立索引时，仍额外 init、config 四次，共 13 个进程。status 误将一个无关索引的状态当成仓库身份，配置首次逐项写入且后续若干命令又分别覆盖。另一隔离项目在两次捕获间保留私有 exclude 文件但改掉其内容，用户明确排除的 local-only.txt 与 source.txt 一起进入树。lastWrittenExcludes 命中后只检查存在性，未验证生效内容。
- 按专用快照仓库的用途统一捕获和检出。私有属性取消自动换行、ident、工作树编码转换，保留 diff、显式 clean/smudge 内容过滤器及链接策略。真实用户仓库和普通提交、构建、引擎各自索引及 Git 配置不变。若显式过滤器确实改变了字节，仍按现场比对保守跳过。自动换行开关在此语义下无效，删除其唯一实现和 .env.example 示例。已有树保持原样，历史转换丢失的字节无法推断。本轮不改存储格式、流式调用、调度、项目授权、界面、发布或数据库。
- 只在创建私有仓库时初始化，使用 Git 元数据判断是否需要 init，真实读写命令校验可用性。删除默认索引状态探测和逐项持久配置，保留进程内初始化合并与每次捕获独立索引。复用命令参数和原子写入，直接核对私有属性、基线及用户排除内容，移除陈旧内容缓存。验证同一实例、既有和新仓库、重新打开、两个项目、并发捕获、原字节撤回和后来改动、保留真实暂存语义、已存比较及流式写入。保留现有时限，不依赖外部模型或用户工程修改。
- 新增真实仓库正向用例改前得到 later、local-only、plain、wide 四个文件，丢失只改变换行的 lines.txt，错误引入项目排除的 local-only.txt。改后得到 later、lines、plain、wide，三个按原字节恢复，后来仅换行变动的 later.txt 保留为 skippedFiles，9 断言通过。旧缓存预设 core.autocrlf=true 和嵌套属性重测，带 $Id$ 的文件原文和 UTF-16LE 字节恢复，binary 仍归类为二进制，项目真实索引读回的普通文件仍按项目属性转换为 LF 和折叠标识。原已转换历史的缺失字节没有重建。
- 相同输入前后监控真实进程，首次捕获 14 到 9 次（15528 到 16672 毫秒），再次 8 到 7 次（8330 到 3061 毫秒），按现场保护恢复 5 到 4 次，默认私有索引故意损坏后的独立捕获 13 到 7 次。后者正常写入 third，真实捕获未使用损坏的默认索引，原地检出仍遵守 Git 索引锁。时间仅为 Windows 单次运行记录，首次捕获本次稍慢，不作耗时承诺。生产文件新增 90 行、删除 236 行。
- 两个真实项目各并行首次捕获两次，逐树读文件字节。释放所有实例后修改用户排除的文件和私有属性，重新打开，现场比较与再次捕获并行，两个项目均只列出自己的 file.txt，完整恢复原文和换行、移除额外文件并保留各自用户排除内容。受控本地模型真实流式服务两次请求均为 21 个工具，工程属性要求 LF，write 实际写 report.txt 两行 CRLF，持久化的变更步骤有一个补丁和一个文件检查点，读回比较与实际文件字节一致。分叉保留来源，源会话撤回只移除本次写入，之后独立写入的文件仍在。
- 首组保存比较、原子排除、字节上限、改名与并行写入共 6 项 41 断言通过。追加 4 项联跑首轮普通项目原生属性通过，两项超时，一项清理栈为 SuppressedError。留存日志有 message.part.updated 发布时 protocol_publication 已关闭。同一进程的 memoryProject 清理会关闭协议发布并释放所有实例，生产入口在服务停机时才执行该收尾。此日志不能证明具体清理的触发源，未将它归为生产调度结论。运行器确认物理退出后按原时限分别重跑三项通过，原 4 项组合再跑 123.16 秒 18 断言通过。后端类型、文档 370 项、架构索引 20 篇、控制租约、数据库迁移、路由检查通过。本轮未用外部模型、用户工作目录验收或界面自动化。

## 第一百五十五轮 Recall 与计划：大文件保留变更事实并让 Git 子进程完整收尾

- 继续原持续目标的复现、根治、等价减法和交付。上轮 7ea9d7dc4 已在远端。开始于 61d091dee，保留并行任务改动，未委托。重读 04-extensions、07-panel 对保存比较、构建证据和不完整比较的约定，以及 git-source-entry-enumeration、12 月 7 日 live-snapshot-comparisons、14 日第九轮边界治理和第 152 至 154 轮。核查 0365e6f50、389d674d4、9685becc5、c7787e6ff 相关演进。全仓查 Snapshot.diffFull、catFileBatch、gitObjectSizes、collectExecutionDiffs、collectBuildContributionDiffs、SavedSnapshotFileDiff、BuildFileObservation、SessionSummary、session.diff、comparisonKind、Git 超时及批处理、进程运行器、输出上限、onStdout、任务原件与引擎对象校验、相关测试和文档。预计 7 个路径初始无差异，新增共享工具模块路径空闲。参考 [Git 2.36 的批命令](https://git-scm.com/docs/git-cat-file/2.36.0)，当前引擎下限 2.36，本机 2.45.1.windows.1。
- 在隔离 Git 和数据库创建真实会话，第一次发布仅含 draft 的 report.txt。下一步加入超过 64 MiB（Mebibyte，二进制兆字节）2048 字节的 a-large.txt、other.txt，修改 report.txt。真实补丁 3 条，日志为 snapshot cat-file exceeded 67108864 byte limit。摘要却仍为 1 个文件，保存比较及重新打开都只见旧 draft。返回时跟踪的实际子进程退出、输出及监督器收尾均未完成，稍后输出和收尾均为 Error。旧逻辑先给所有候选发送正文请求，超限直接离开整个比较，finally 只撤除定时器。完整性错误按既有规则保护上一次结果，正常的体积上限不应被当作损坏。普通 2048 文件上轮已逐项读回。
- 共性检查覆盖 Session 普通、分叉、子代理、任务和使命消息、单条与整会话、重开与连接快照、Build 成功及异常交付、引擎检查点与任务原件。Build 的相同 Git 对象查询也先写后读并单独管理退出，同时以两次按文本分隔的差异查询合并状态和行数。真实创建、删除、修改、二进制和带前导空格名称的 4 文件观测启动 diff、diff、cat-file，原结果和长度已记录。构建只需对象身份与大小。引擎导入、Task 原件、范围读取有独立的任务身份、校验和取消契约，保持不变。此次只改读取和收尾，不改会话调度、数据格式、权限或用户界面。
- 已用真实监督器交互验证单一 cat-file --batch-command --buffer 可先获取大小，按需请求正文。复用现有进程运行器的 onStdout、输入背压、总输出限制、期限与完整收尾，消除两套手动管道与计时。两处复用 Git 零字节分隔的原始记录和行数查询，保留工作目录、环境和调用方错误语义，构建仅读对象元数据。会话只选择能完整保留两端的文件，按总字节较小优先，同等时保留 Git 顺序，行结果仍按 Git 原序。相同对象仅读一次，但按实际路径展开后的两端字节计量。超限项保留路径、物理状态及 Git 行数，使用原有 unknown 表达正文证据不完整，避免半份正文。二进制标记保持独立。缺失对象或错误协议必须明确失败。沿用 64 MiB 读取限额及 90 秒执行期限，不增加常规会话比较的 Git 进程数。
- 验证大文件和小文件并存、同一对象多路径、空内容、二进制、聚焦会话重开、异常和正常收尾、并行隔离、构建入口及原有受控流式写入。只使用受管本地临时根与真实 Git。
- 初次修复实测超限用例已在同一会话写入并重开 3 条记录，正常、缺失对象、强制输出限额三种返回均核实退出、输出、监督器收尾。继续按用户消息检查时发现，SessionSummary.messageDiff 对不相接的区间分别调用 diffFull，再把结果无限追加。隔离项目中先后记录 3 个步骤，首末属于同一用户输入，另一个输入在中间。两份 33 MiB 文件内容相同，选择首条输入返回 69206024 字节并读两次同一对象。已复核全仓调用、现有交错输入测试和新增范围 session/summary.ts 的起始空差异。计划让一份请求的各独立区间只分别查端点，按原次序合并行后统一挑选和读取正文。单一区间与多个区间共用这一实现，保留中间改动的独立归属。
- 实施后同一隔离大文件流程，摘要为 3 个文件 3 行新增。a-large.txt 为 unknown，另两项分别保留 small 和 updated 的完整文本。实例释放后重新打开仍为 3 个文件和当前正文。跟踪真实监督器的 exited、outputSettled、settled，在返回前已全部完成。故意请求缺失对象、强制 8 字节上限和正常读取，分别返回对象错误、上限错误和完整内容，三次都已确认物理退出、输出与清理。两阶段复用同一个受管进程，现有硬期限和空文件语义保留。上限针对一次比较的对象读取与展开正文，未将其宣称为序列化后传输大小或整个进程的内存上限。
- 单条输入跨区间复测保留 first.txt、last.txt 与 report.txt 的状态、顺序及同一输入归属，正文 69206024 降到 34603016 字节。相同内容的第二项标为 unknown，小报告仍完整，两个批量读取进程减为一个。另测 2048 个独立文件，1 个批量读取进程，逐项名称和正文正确。Build 观测在 4 个文件上逐项保留旧状态、字节数及二进制标记，进程由两次差异查询和一次大小查询降至各一次。
- 33 MiB 两端替换的原代码测试以清理异常结束，未把该异常单独当成超限原因。改后整组保存比较 4 项 25 断言通过，包含真实写入、读回及重复路径计量。联跑另外两个用例曾在 150 秒超时，原生进程均确认收尾。按同一时限单独跑，构建内容冷读取与项目隔离 115.22 秒 11 断言通过，交错输入两次完成 7 断言时遇到总时限，最终 114.00 秒 7 断言和完整清理通过。现场 12 个逻辑处理器满载，采样队列长度 183。未修改原时限或用户进程。
- 首次临时流式验证仍使用并行变更前的单工具参数，仅返回文字。核实 2caaa4479 的 promptToolCalls 并更新隔离脚本后，真实本地服务两次流式请求均提供 21 个工具，write 创建 report.txt，文件、直接比较和持久比较均为同样的两行回车换行，保留 1 个补丁和 1 个检查点。分叉保留原件，源会话可撤回。后端类型、文档、架构索引、控制租约、数据库迁移和路由均通过。5 个生产文件含新共享模块，新增 237 行、删除 301 行。本轮没有运行用户界面、外部模型、跨系统实机或发布验收。

## 第一百五十六轮 Recall 与计划：整会话变更只归属于已记录的本地执行

- 延续用户发现和修复问题、等价减法及持续交付的原目标。上一轮 793a3eed0 已核实在上游。开始于 fcf6eb12a，保留 192 项无关改动，未委托。复读 04-extensions、07-panel、git-source-entry-enumeration、12 月 7 日会话实时比较、11 日按需快照、14 日第十三轮和第 152 至 155 轮记录。查阅 8185012b9、b068fd9af、d0063751c5、c7787e6ff 和 793a3eed0 相关代码。全仓检索 snapshotRangeForSession、SessionSummary 的读取、汇总、存储与发布、Session.setSummary、Session.Event.Diff、会话流重连、SessionRewind、step-start、step-finish、patch、复制消息来源及接受输入查询、SessionHarnessDriver 和相关测试。预定七个文件起始均无差异。无外部模型、用户界面、权限、数据库结构和版本发布变更。
- 隔离 Git 及持久消息中，助手两次变更共 4 个独立路径。首末快照之间另写 external.txt、修改 one.txt 及 shared.txt。撤回预览为 4 个路径，按消息查询可读原先写入的 one 和两次不同的 shared 端点，整会话却有 5 个路径，混入 external.txt 和后来改写的 one，shared 丢掉第一次输出与第二次实际输入。第三次独立写入 later.txt 后一个未变更的步骤仅有结束快照，重算变为 6 个路径，重开后仍然一致地错误。两个 LIMIT 1 查询避开了工具输出水合，但始末树不能证明中间全部写入归属，单条查询已有按步骤配对的独立实现。
- 真实受控流式服务四轮输入，6 次模型请求均为流式，每次 21 个工具。先问答、再 write、再问答、再 write。首轮已创建空比较文件和空事件，第一次写入额外重发空比较。第二次问答实际调用 diff 和 cat-file，改写文件时间并重复发事件。末轮先重发旧结果，再将外部文件和用户后改的草稿当成本会话结果，数据库实际只有 report.txt、second.txt 各一个补丁。原因是主循环在第一步接纳时无条件汇总。按需治理只覆盖了处理器，已有处理器测试没有经过完整接纳流程。
- 另外用临时项目保留原有比较，在下一次写入位置创建同名目录以复现存储失败。失败后数据库文件数已由 1 变为 2，恢复原文件可读到的仍只有 one.txt，重试才恢复一致。元数据在比较保存之前写入。现有 writeDiff 通过共享锁和原子替换落盘，读取缺失时返回空数组。保存成功后再更新摘要字段并发送比较事件，保留错误时完成轮次的原结论。文件系统和数据库各自有持久边界，不声称跨介质原子提交。
- 方案为删除主循环首次接纳汇总，真实补丁持久化后的处理器是唯一自动触发点。首次问答保持可选摘要字段的原态。整会话和按消息查询复用按消息、分片时间及标识排序的窄列查询和成对快照。同一回复和步骤内配对，兼顾真实的结束分片在补丁之前、已保存的开始快照、补丁先出现的记录，排除复制来源和孤立端点。树相接时合并连续步骤，独立区间按执行次序分别保留，同一文件可有多条记录。摘要文件数按原路径去重，原数值行数统计各已证明区间的 Git 行数。界面仍按自己的公开约定对重叠区间显示汇总行数不可用。删除旧的最早最晚查询与测试预期。无编号读取仍以已保存版本 2 文件为准，历史文件保持原样，下一次真实变更后刷新。正常、失败、重开、用户纠正、分叉及任务、使命共用该处理器，结束记录缺失的失败步骤不向后借用别的快照。不改调度、重试或终态控制。
- 验收核对断开的同路径区间、插入的独立编辑、未配对分片、连续步骤、初次空问答和保留已有比较、跨会话与复制消息、真实存储失败与重试、受控流式请求、事件和重开、数据库查询计划及聚焦检查。保留单次比较总额度及构建独立观测。
- 两项新用例原版实际得到 outside.txt 和跨过用户修改的首尾内容，另一项把已发布的 review.txt 清成空数组。改后同一文件分两条记录分别保留 initial → first 与 user revision → second，文件数为 1。首轮纯问答保持已有比较及元数据。两项 6 断言通过。独立临时项目 4 路径重开验收，两个区间共 6 条记录，保存前后与撤回预览均为 4 个独立文件。孤立结束标记无法把 later.txt 归入本次会话。按输入查询仍分别返回 3 条、3 条和空结果。数据库真实查询计划按会话和分片的 message_session_time_idx、part_message_idx 取数，仅对接受列表用 json_each。改为按顺序读取快照投影，代价是发生变更时需检查所有已记录的步骤边界。
- 重跑完整流式入口第一次遇到并行任务连续目标模块正在修改的导出，进程已退出且确认导出后重跑。四轮共 6 次流式请求均通过。首次问答保留尚未创建比较的状态。首次写入仅发一次比较事件，随后问答比较文件修改时间相同、比较命令和事件均为 0。最终仅保留助手实际写的 report.txt 和 second.txt，前者为原两行回车换行。四轮比较事件从 6 降为 2，监测 diff 和 cat-file 命令合计从 10 降为 7。故障注入得到实际 EACCES 后原文件数和原比较均为 1，重试成功同步至 2。
- 有序边界、原子保存与重试、连接快照和缓冲回放 4 项 27 断言通过。复制历史、交错输入、超限比较和并行写入 4 项 26 断言通过。共 10 项 59 断言。后端类型、文档 370 项、架构索引 20 篇、控制租约、数据库迁移和路由检查通过。生产代码新增 49 行、删除 80 行。仅 Windows 和本地流式服务验收。已保存的历史比较不会批量回写，文件保存后若数据库自身故障仍按原约定记录摘要更新错误。

## 第一百五十七轮 Recall 与计划：超出备份上限的写入保留终点身份

- 持续按用户要求挖掘、复现、根治并减少重复。12 月 16 日复核 9920f7f02 已在上游。开始于 9d3d962ca，保留并行任务的 196 项改动，未委托。重读 02-data、04-extensions、12 月 11 日 round32、14 日 round10、本文 144 至 156 轮，及 bede5a75d、9a1bef557、15fdbe62d、c08822d68、f0e45f0a8、4dfaa2b74、fbaf8670a、d31431e2e。全仓查 FileCheckpoints、FileCheckpointChange、afterHash、beforeHash、storeBlob、MAX_SINGLE_FILE_BYTES、SessionRewind、Snapshot.prepareRevert、applyRevert、Git 实物核对、工作树落地、三个文件工具、消息与检查点顺序、原件保留及裁剪、接口和相关测试。预计五个路径初始无差异，之后 04-extensions 在第 112 行附近出现并行指令规则改动，已单独审阅，将与本轮撤回部分隔离。
- 同一轮先复现两类错误。隔离会话共 10 个文件，跨先检查点、Git 步骤、再检查点三个消息重开。3 条检查点都被一个 Git 补丁排除。prior 退到中间文本 cp1，added 和 recreated 未恢复原始存在性，later、both 和 removed 跳过，prior-gap 回到了中间的用户写入，overlap 的同一操作双证据按 Git 正确撤回。此问题要以实际版本衔接为依据，下一批独立处理。先解决会影响所有衔接判断的终点歧义。
- 临时探针首次缺少助手消息变量，修正后真实数据库记录四个文件，分别超限覆盖、显式删除、写空、普通写入。用实际写入后字节记录检查点，再手动移除超限和空文件。超限文件大小为上限加 1，和真实删除一样缺少 afterHash。重开后真实撤回只跳过空文件，错误重建用户已删掉的 over.bin。storeBlob 将超限和未写入视为相同，撤回又以缺少 afterHash 判断写后缺失。子工作树遇超限直接丢弃整个文件条目，也会漏掉这次版本变更。
- 保留 10 MiB（Mebibyte，二进制兆字节）备份和现场读取边界，有限字节仍保留两侧原件。大文件按实际提交的字节计算 SHA-256（Secure Hash Algorithm 256-bit，256 位安全散列算法）作为写后身份，仍向调用方报告备份不完整。批量工作树落地立即把超限实际写入转换成摘要，不长时间保留大数组或改采工作树早期观测。沿用已有 afterHash，精确核对现场，只有明确删除留空。历史缺失字段不能反推已丢失的内容或来源，不猜测旧文件身份，不引入备用记录、格式迁移、用户界面或调度改动。验证同路径删除保护、确实删除和空文件、上限、真实写入工具和重开、工作树入口与旧有检查点条件。
- 写入工具回归先在旧实现上失败，删除后把 large.bin 列入 revertedFiles。改后 3 项 15 断言及 5 项 36 断言分组通过（harness-round10，含实际附件覆盖、工作树回执、排队、外部替换和损坏原件）。重开隔离项目运行 SessionRewind.rewindAndFork，手动删除的 over.bin 与 empty.txt 均返回 skippedFiles 和 ENOENT，工具删除与普通覆盖两项恢复原内容。另以实际子代理工作树创建 0、10485760、10485761 字节文件并应用到父会话，三项均保存写后身份，有备份不完整提示，前两项撤回，最后一项跳过并保持 10485761 字节。未使用外部模型或现有用户工作树。后端类型检查通过。首次 docs:check 在并行任务移除 shouldEnterStandby 导出、调用还未同步时导入失败，复核导出与调用均已由其移除后重跑。
- 重跑 docs:check（370 项）、架构索引（20 文档）、控制权归属、数据库迁移和路由契约均通过。现有扩展文档第 112 行的并行修改已由对应任务提交，本轮文档仅改撤回契约与本记录。

## 第一百五十八轮 Recall 与计划：同一文件跨步骤撤回

- 继续用户原始目标，按优先级挖掘、复现、修复并精简。在 ad3e2a1ae 已提交、推送检查进行中时复核 191 项无关改动，目标七路径无差异，未委托。沿用上轮资料和十路径冷启动证据，另重读 processor 的捕获与中断发布、message-store、timeline/order、snapshot/rewind-target、util/git-tree、round32 及相关历史契约。全仓复核 SessionRewind、Snapshot.prepareRevert、FileCheckpoints.revert、inspectGitBlobs、步骤与消息时间、调用者和测试。命令行和服务均进入 rewindAndFork，直接快照原样恢复另有调用。仅调整文件证据选择与执行，不改变任务、任务组或会话调度、数据库、协议、用户界面、分叉归属或其他项目。无凭据或发布需求。
- 隔离数据库重开，前条消息仅有检查点、中条含 Git 补丁与同一步检查点、后条仅有检查点。全局 covered 按路径先把三条检查点全滤掉，预览仍显示三条。两次实际执行中 prior、added 停在 cp1，recreated 丢失，prior-gap 被改写成 outside-1，later、removed、both 跳过。根因是整段统计去重混同同一步证据与不同步骤的连续写入。逐批先后执行两个撤回器会产生中间落盘，并可能覆盖用户修改。
- 计划按持久消息顺序和同消息步骤边界只消掉同次写入的重叠，保留原始计数和文件展示身份。混合路径将真实 Git 原件与检查点投影为可核对的物理字节版本，共用已有连续性、锁、暂存、分叉前验证、落地前复查、文件修订与清理。按文件限额读取，避免把原件全留在内存或另建备份。缺失终点、版本断开、类型或模式不安全、过大与现场漂移都保留现场并报告。纯 Git 和独立检查点沿用现有执行器。验证正反顺序、双侧夹写、创建/删除/重建、同一步重叠、步骤间用户插写、用户终点修改、重复执行、重开以及原有损坏与分叉契约。
- 复审细化。新增同消息分步测试在旧逻辑真实返回 both、drift、later、removed，漏掉 gap。初版每条混合路径分别读取两侧 Git 对象。为减少进程开销，复用 inspectGitBlobs 与现有 64 MiB 读取边界批量核对，按每个文件两侧均可达上限计算批量。共享大小和字节身份提取到已有 snapshot/rewind-target.ts（第八条路径，事前无差异）。混合路径遇到执行位或链接时保留现场。
- 验证。原失败用例改后独立通过。改为批量读取后重跑三消息十路径冷启动，仍保留原始 1 补丁与 3 检查点计数，实际按两个独立检查点批次和中间一个 Git 步骤执行。prior、later、both、recreated、removed、overlap 均恢复 original，added 恢复缺失，prior-gap、later-gap、drift 分别保留 git、cp3、independent。再次执行 filesReverted 为 false，跳过项相同。按实际工作树绝对路径匹配不同写法，规范化别名只用于同一步去重。round32-sandbox-rewind-hardening 聚焦 7 项 38 断言通过。最终重跑混合步骤和直接快照恢复，加上 sota-session-fork 的副本隔离与分叉失败，4 项 20 断言通过。两组共 10 项不同用例。未更改限时。
- 后端类型、docs:check（370 项）、架构索引（20 篇）、控制权、迁移和路由检查两次通过。限制为跨源历史按现有毫秒时间和持久分片顺序归步，旧记录没有独立工具调用标识。未扩展历史格式或推断已丢失的终点。

## 第一百五十九轮 Recall 与计划：同项目不同工作树的会话撤回归属

- 延续用户持续挖掘、修复与精简目标，以上轮 ad3e2a1ae、3e37a38d7 已在上游为进展证据。12 月 16 日开始时 main 为 d8c8eec11，保留 190 项无关改动。四个预期路径经状态与差异复核均无并行修改。未委托。重读 03-control、04-extensions、git-source-entry-enumeration、本文第 143 至 158 轮相关记录及 round32、sota-session-fork、compaction-task-authority。核对 90738c068、fbaf8670a、7513b9b3c、d31431e2e、7ea9d7dc4、3e37a38d7。全仓查 SessionRewind、session.rewind、assertLineageInProject、会话归属、分叉及委派工作树生命周期、Project.samePath、实例创建、快照和检查点、命令行、服务、文档、测试及公开错误。
- 首次探测在不含 .git 的子目录创建了另一个项目，必需快照如实报 SnapshotIntegrityError。Project.discoverGitDirectory 只认所选目录的 Git 身份，不扩大它的发现范围。改用临时真实仓库与 createSubagentWorktree，实测两个实例有同一项目编号、两个不同目录。子目录会话写入 shared.txt 的步骤补丁和 local.txt 的文件检查点，释放实例再从父目录撤回。父目录同名字节恰为 matching，结果 filesReverted=true，父目录 shared.txt 被改成 source-original，子目录 shared.txt 仍为 matching，子目录 local.txt 却被改为 source-before。回到子目录再次执行才改变子目录的 shared.txt。
- 上轮先验只校验项目和祖先链。项目编号来自共同 Git 目录，工作树、文件锁及版本观察来自当前实例。Git 相对路径会在调用目录解析，检查点绝对路径仍指向原目录，单靠字节相同证明不了工作树归属。命令行 session rewind、服务、直接撤回和组合分叉共用 preview。源会话创建持久化的 directory 与实例 directory 同源。父子会话允许合法跨工作树，核对当前会话目录，不要求全部祖先同目录。
- 计划复用已加载的会话和 Project.samePath，以已有 NotFoundError 在读取撤回证据之前拒绝错误目录。统一预览、直接执行及带分叉执行，不重定向到调用方未选择的工作树，不放宽外部文件授权，不改通用会话查询、任务/使命/普通会话权限、消息及数据格式、调度、用户界面或公开字段。不改其他独立项目或真实用户工作树。聚焦真实隔离工作树的相同字节、双来源、冷启动、跨目录明确错误、正确目录还原、重复执行及既有异项目、分叉与终态保护，验证服务和命令行。
- 新增真实父子会话测试，修复前首条带分叉请求意外成功，未拿到 NotFoundError。复用 Session.assertLineageInProject 返回值与 Project.samePath 后，round32 的工作树归属、异项目、跨步骤、链接和消息顺序 5 项 23 断言通过。sota-session-fork、compaction-task-authority、harness-round2 聚焦普通、任务约束与复制历史 4 项 20 断言通过。隔离数据库重开后，通过实际 session rewind --apply --to 命令解析和 Server.App 核实父目录错误，命令行返回 NotFoundError，父目录服务预览及带分叉执行均为 404。命令行进入子目录仅还原子目录两文件。第一次合跑的部分响应被输出上限截去，单独重跑服务，子目录预览、执行与再次执行依次为 200，filesReverted 为 false、true、false，父目录始终为 matching 与 parent-untouched，子目录恢复 source-original 与 source-before。
- 后端类型、文档检查 370 项、架构索引 20 篇、控制权归属、数据库迁移和路由契约通过。另实测普通分叉在源目录、父目录各调用一次均成功，落地目录相同，但父目录发起的副本访问同一份已读字节要求重新读取，将独立追查实例状态归属。

## 第一百六十轮 Recall 与计划：普通分叉使用源会话的文件观察

- 持续目标不变，按用户要求从真实使用核查根因并精简。上轮 48a9d6eb2 已提交，推送检查中。开始基线 a5c16dd81，七个预期路径无并行差异，未委托。重读第 143、159 轮、04-extensions 的分叉容量和版本合同、03-control、7be254c1b、2619be693、ab6ddfbce，检索全部 FileTime.forkSnapshot、inherit、Session.fork、HarnessPort、服务和命令行分叉、侧聊、面板、委派、分叉副本、State.Accessor、inspectAll、createInstanceState、状态销毁、缓存及测试。无用户界面、外部凭据或持久化结构改动。
- 上一轮调查期间在临时 Git 工作树中保持源实例，写入真实用户消息，读取文件实际字节并登记。通过 Server.App 的公开分叉分别从工作树本身和同项目父目录提交，两次响应均为 200，新会话落在同一个源工作树。源和第一份副本均能通过 FileTime.assert，跨目录发起的副本反而提示 You must read file。分叉是复制会话记录，不执行撤回或切换原件。允许项目内通过父目录发起，目标会话仍保持持久化的真实目录。
- 文件观察由 createInstanceState 按目录隔离。原实现抓取和提交后继承都调用环境 state()，错把当前调用目录当成了源目录。两处独立解析还可能跨过实例回收，在新的实例写入过期授权。FileTime 仅有一处成对调用。现有 inspectAll 会建立所有目录的快照，且包含正在释放的状态。计划在现有实例存储上按键查活跃条目，不初始化目录或扫描无关项目。把抓取与继承收束为一次准备操作，保持消息事务切点及提交后的投影，仅向同一个仍活跃的源实例发布。维持原有最近使用淘汰、跨目录目标隔离、分叉前后消息映射、侧聊及任务约束。重开或已关闭时仍要求重读，既有状态释放、重置与异常收尾语义不变。用实际工具验证父目录发起、同目录复制及写入冲突，覆盖状态释放和再次初始化、消息边界、容量与公开服务。
- 新用例先在原实现在真实 ReadTool 后用 WriteTool 覆盖首份副本，报 You must read file。修复后有边界的副本写入 updated，完整副本再写明确收到 FileWriteConflictError。与消息边界、最老会话容量用例合计 3 项 18 断言通过。project-state-disposal 的按目录读取、再次打开、相互释放与失败回滚 4 项 11 断言通过。重跑 Server.App 两次分叉都返回 200，源、同目录请求及父目录请求创建的会话均通过真实已读检查并得到同一版本。另用实际 FileTime.state.reset 在准备与提交之间释放原实例，重建后登记新文件内容再触发迟到继承，仍仅有新会话的新版本，验证读取 new 成功。
- 与真实工具改写、同项目跨工作树撤回、历史副本归属整合复测 3 项 17 断言通过。第 160 轮三个组合共 10 项 46 断言。后端类型、文档 370 项、架构索引 20 篇、控制权、迁移和路由检查通过。生产移除独立 FileTime.inherit 和原来依赖环境的抓取，利用项目状态现有按键索引完成定点查询。
