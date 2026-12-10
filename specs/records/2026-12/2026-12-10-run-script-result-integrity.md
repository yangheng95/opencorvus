# run_script 原始结果保留与真实子进程终态

## Recall

用户要求持续本人迭代 OpenCorvus，先调查根因和影响并落 spec，再修复、可见 GUI（Graphical User Interface，图形用户界面）真实网页交互和本人截图复核、聚焦正向检查、准确 openai/gpt-6.1-sol 全流式真实验收，范围提交、fresh fetch/普通上游合并与正常 push，再进入下一批，直到明确停止。用户特别纠正要调查 DeepSeek Harness 的工具历史压缩，不能把出口限长当作该能力。该上下文能力已在 f065f4877 落地，官方固定源码为 da0d9842537f4ce472691d53ad9467eaa5a0b0a8；本批是其原件完整性前提的调查，不重新宣称出口裁剪就是历史压缩。

不使用 Codex 子 agent、额外聊天、分支或工作树；只用可见应用内 Browser Use，不操作桌面、用户窗口或文件选择器。禁止新增/运行 UI（User Interface，用户界面）自动化，包括源码文案、DOM（Document Object Model，文档对象模型）、组件、快照和像素断言。已有 auth.json 与完整 models.json 成对使用、准确 Sol 流式请求不限已获授权；凭据内容不进入 prompt、日志、spec 或提交。后续真实模型业务必须使用新空隔离源，先可见 GUI，再分别完成凭据、模型投影和实际请求型号预检。

前批 c26ae92f9e48ed12cb0d378226b350b74e1f19de 已在真实远端；首推钩子全部通过后被并发引用锁拒绝，因为另一授权推送已送达同一提交，随后 fresh fetch/普通 merge 确认待推为空，正常重试26226实际0/e7c874，独立远端核对实际0/51ae4f。92项正向后端检查、英中/重载/原件视觉复核和22次准确Sol物理流式通过。所有旧源永久退役/一次冻结，2612条规范消息保护链保留，绝不重开、克隆或覆盖旧数据库。前批自己的实现无未提交修改；结束时又出现其它已授权构建提交0ed21bb7c，不把它冒充本批推送。

本批调查起点 HEAD 为0ed21bb7c，原171用户删除仍全部缺席，五共享索引、发布记录、未跟踪目录和并行核心改动继续保留。开始状态保存在私有 scratch 的 start-status.txt；不得把其它人的修改混入本批。私有调查目录为 opencorvus-iteration-20261210-run-script-integrity，当前只有真实子进程探针及只读旧事实调查，尚未修改产品实现。

## 已读资料、全仓搜索与证据

已重读两前批 Recall、当前02-data/04-extensions/06-provider 的工具结果、原件、模型投影与预算合同，RunScriptTool完整实现、Tool.define、Truncate.output、ToolContextPruning/持久receipt、Message.toModelProjection、ContextBudget、ShellOutputAccumulator、Bash的输出与退出处理、global-tools、agent tool pools、permission invocation/policy映射以及既有harness-round4的实际子进程用例。MAX_OUTPUT_CHARS仅在run-script内部定义并用于日志、stderr及最终拼装输出，当前没有外部配置或其它消费者。RunScriptTool由global-tools加载，Chat/Work/Task/Mission沿现有工具池和SessionLoop消费同一factory，不能为单一角色另修一套。

一次只读路径猜测llm/context-budget与harness-runtime失败，已定位真实session/context-budget及当前架构；不存在的packages/opencorvus/builtin也已纠正为生产global-tools/agent工具池，不把检索失败当产品缺陷。范围没有检索到需要运行的UI自动化；后续只跑真实后端合同和人工网页操作。

### 已证实的原件丢失

前批baseline规范Part prt_g0VdPDXmk00wK01eHmTa是一次真实Sol调用的run_script，实际22次只读RPC（Remote Procedure Call，远程过程调用）返回完整分页响应。工具completed、hasResult=true，统一Truncate生成了outputPath；但只读检查保存原件恰好48000个UTF-16代码单元、105272个UTF-8字节，末尾断在第212条记录的字符串中间。原输入实际返回22页，最后应覆盖2105条。旧文件和原Part保留原样，不回算或补写成所谓恢复成功。

直接触发为sections.join后.slice(0,48000)；数据流根因是在Tool.define的统一完整原件保存之前，producer先破坏结果。因此外层虽然按真实已接收字符串保存，并附“full output”恢复路径，它保存的已是不可逆前缀，无法根治上游丢失。console日志与stderr还有独立48k截断，同样没有完整原件事实。文本附件、上下文剪枝和Provider计量发生在此后，无法恢复被producer删除的内容。

上一批没有历史剪枝事件不是本缺陷证据：该源使用threshold=0.9；f065压力验收明确使用0.26，不能把旧66560阈值套到新源69k估算。本批后续若验证剪枝，启动新源时使用现有单一compaction配置0.26并记录实际limit；不在业务中偷偷切换策略。

### 已证实的终态错报，横向审计中

私有probe-terminal.ts通过真实RunScriptTool和实际子进程分别执行stderr标记后process.exit(0)、process.exit(9)，均返回普通Tool结果，hasResult=false、output为对应Stderr。原命令2a2014实际0，terminal-baseline.json保留两次真实观测，没有Provider请求或模拟进程。调用方await child.exited.catch(()=>1)却丢弃退出结果；没有最终协议帧时仍组装成功返回，是直接触发与局部控制流候选根因。

按全局要求立即把它作为共享终态机制审计，尚不判定局部，也不在审计完成前修改产品。必须覆盖全部生产Process入口和上层Task/Mission/Session执行轮次、正常/失败/取消/超时、重试/重启、串并行、多项目与原结果恢复。已有真实candidate规范Part prt_g0VdPGBf900jYhcVCvZM在脚本抛错且带失败协议帧时，正确持久化为tool-execution/Noncontiguous record 2，说明至少该真实调用的上层能保留Tool错误；该事实不能代替其它入口审计。还须用共享Process实际退出码、现有持久事实和代码排除共享根因后，才可收敛到run_script。

## 待定方案与完整影响面

原件方向拟删除producer自身的三处48k截断，沿用Tool.define→Truncate.output这一当前唯一出口原件/预览owner，再由现有历史receipt控制模型投影；不另建配置、文件协议、缓存、读回器或影子结果。现有实现已经在解析完整结果帧时缓冲整个JSON；事后slice不能当作可靠的进程内存边界。日志变大时的资源影响仍需实测，不无证据地添加另一套截断或泛化流式文件层。

终态方案须在横审完成后定稿：真实退出状态、读取完成和最终协议结果共同决定明确成功或明确错误；原失败、取消与超时语义继续由当前Tool/Prompt owner处理。不增加模型路由、重试状态机或伪消息。初步需要聚焦验证正常结果、明确退出码错误、合法空结果、取消/超时以及完整日志/结构化结果恢复。协议帧、流读取异常与发布二进制的子进程执行方式尚有未验证边界，必须区分已证实缺陷与未知风险，不凭名称推断。

当前拟触及run-script内部输出/终态、真实子进程正向合同、对应架构说明和本记录。Tool参数、注册、调用身份、权限、调度队列、数据库schema及持久格式拟不变；若横审或实现触及这些边界，先补全分析及必要迁移。历史已经丢失的结果不可恢复，不改旧Part/原件，也不伪造成功恢复记录。生产注册、权限、模型格式化、完整请求预算、摘要器、传输、UI和保留清理必须继续核对。

## 验收与交付计划

1. 先完成上述共享终态横审并落证据，明确根因和最终范围；原始旧源全只读。
2. 新增聚焦正向后端合同，使用真实子进程和现有隔离项目/Session基础组件：大结构化结果、长stdout/stderr及Unicode，合法空结果、明确worker退出映射和按实际影响需要的生命周期合同。先取得当前失败，再实施；不写以“不调用/不存在”为核心的断言。
3. 候选用新开发服务/ui及当前正式Node界面，可见GUI后准确Sol成对预检。本人原生Send触发大run_script结果及后续真实原件读取，核对末尾记录、完整可解析对象、保存原件和下游真实wire；在现有压力配置下验证持久剪枝、预算下降及必要摘要。不注入Tool结果，不把探针或夹具当端到端。
4. 若终态修复成立，通过真实网页提交明确退出码自检，核对规范Tool错误、实际Provider后续消息及界面真实失败披露；不委派Codex或产品子agent。相关截图本人查看，记录工具环境限制，不以lint/typecheck替代视觉证据。
5. 聚焦检查、类型及文档等必要验证通过后，正常退役/实际join原句柄、成对授权副本清理、一次冻结新事实，并复核既有2612消息链。更新根/月/artifact索引及docs:check，范围提交、fresh fetch/普通merge、审查完整待推集合、正常hooks/push和独立远端核对，再进入下一批。不发布版本。

## 共享机制横向审计结论与最终范围

已清点全部17个Process.spawnHost/runHost/runTask生产消费者，并核对其公共facade和Bash/Shell/后台进程上层：直接spawn的snapshot、Build/Git对象读取、Bun包信息/执行器明确检查退出码；Hooks保留退出码和超时事实，LSP在exit中关闭请求；CLI pager仅展示历史，不生产模型Tool成功。其它runHost/runTask消费者使用默认非零抛错，或在nothrow下将真实code交回Git、搜索、格式化及Artifact合同。Bash/Shell保留exitCode并join outputSettled；BackgroundProcessRegistry的exited状态同时保留真实exitCode，不等同业务成功。

真实共享Process探针3be2a2实际0：两个并行独立工作目录分别保留退出9/stdout scope-0/stderr exit-9和退出0/scope-1/exit-0，occurrence ID和PID各自独立；runHost在退出9时抛ProcessRunFailedError，code=9且stderr完整。结合前述真实持久化run_script失败Part及当前processor的tool-error→精确Part锁→error/outbox合同，排除本次退出9错报来自共享Process或上层统一成功映射。问题收敛到run_script调用方丢弃物理退出状态及缺少结果帧验证。

Chat/Work、Task根/worker、Mission参与者均由global-tools/现有工具池加载同一RunScriptTool，SessionLoop不另写此工具的终态；每次execute的RPC、日志、最终结果和abort listener为调用局部变量。Task/Session/Project身份原样进入现有Truncate owner，不新增跨项目状态。正常和失败由processor同一Tool锁收敛；取消/超时先终止并join真实child，随后走既有Prompt取消或Tool错误路径；父进程死亡时terminalizeRecoveredIncompleteAssistant按精确owner occurrence把未完成Tool关闭为ProcessExecutionInterruptedError，不自动重放脚本。已结束原Part不会被本修复重判。重试是模型在真实错误后的新调用，旧错误继续可见。故不改调度、唤醒、队列、重启或数据库机制；这些入口的真实模型覆盖范围仍须区分，不能把代码横审说成Task/Mission的真实Sol验收。

另外，当前宿主process.execPath在编译版是应用自身。编译探针a05c9e实际0：相同自包含exe加worker.cjs参数但无BUN_BE_BUN时运行嵌入入口，开启该标志后实际执行CJS并返回value=37。生产build.ts使用完整Bun compile、没有trim，现有BunExecutable约定和[官方自包含程序文档](https://bun.sh/docs/compiler/executables#act-as-the-bun-cli)一致。run_script的干净环境遗漏此标志，编译版可能进入应用入口并因原终态漏洞被误当空成功。本批一并修正同一worker启动计划：Bun宿主使用其明确解释器标志和已验证CLI的no-env-file，Node宿主保持CJS启动；sandbox包装复用这一个argv，不新增后备可执行文件或用户配置。

最终实现范围为单一run_script factory：移除producer三处48k截断，让Tool.define负责当前唯一完整原件/预览；join真实进程和两个输出流后，验证实际退出及严格的私有成功/失败结果帧，合法空结果仍成功，未返回JSON值或非零未成帧退出映射为带exitCode/reason的明确NamedError。真实脚本失败、取消及超时保持原合同；流读取失败明确报告，不能组装部分成功。命名错误经现有ToolFailureCause保存name和canonical_error_metadata，不新增SDK路由/schema或持久格式。旧损坏原件无法恢复，必须继续保留历史事实。

接下来先新增并运行聚焦真实子进程正向合同取得baseline失败，再改产品；候选真实GUI/Sol原件恢复、压力剪枝和明确退出码错误验收尚未开始。编译探针只证明解释器原语，不冒充完整安装包端到端或发布验收。

首轮9项真实子进程合同baseline原句柄57452实际1/64a426，4通过/5失败，失败分别是完整JSON、完整stdout/result/stderr，以及退出0/9和函数值的明确错误合同；不是运行器超时。日志最初由已验证通用helper写入前批scratch顶层，结束后原样复制到本批，未触碰任一冻结源。实施后同9项全部通过，相关原件保留/重开/清理合同一并通过，原句柄45375实际0/2c6377；还没有新Provider业务验收。

复核已声明语言时，又用真实Bun CLI确认`.cjs`对`const value: number = 37`报语法错误，说明工具声明的TypeScript正文并未经过正确loader。已在改该启动文件前新增明确输出37的正向合同，先验证当前失败，再用CommonJS TypeScript模块`.cts`保持原require协议并接入现有解释器；同时用实际Bun/Node执行验证，不引入第二套协议或转换器。该发现属于同一个worker启动计划的功能完整性问题，后续候选需实际提交带类型的代码。

## 实施后聚焦验证

TypeScript正向合同先以原句柄78124实际1/9e3a19失败，真实错误为`.cjs`语法解析。改为`.cts`后，最终10项工具合同及13项既有历史压缩合同全部通过，原句柄52443实际0/0e2040；前轮5项原件保留、重开及清理合同也通过。真实旧PTC（Programmatic Tool Calling，程序化工具调用）只读RPC及权限拒绝合同另行聚焦验证，未运行其余混合用例或UI自动化。

核心包类型检查原句柄12131实际0/85ae23通过。首次根目录类型检查22730实际1/af8120，只报告并行界面遥测文件的4项unknown字段问题，本批没有改该文件；并行修复进入工作区后，原命令重跑96890实际0/ed06d1通过。正式Node.js界面构建47157实际0/d64333，初次文档检查86363实际0/239353通过。界面构建使用当前真实前端，不启动独立Vite服务。

编译解释器复核保留在`compiled-fixed.json`，实际进程退出0：原自包含探针在`BUN_BE_BUN=1`及`--no-env-file`下执行`.cts`，返回`typedWorker=37`；实际Bun与Node直接执行同一`.cts`也返回37。此处仅证明解释器原语，不宣称完整编译应用、安装包、跨操作系统sandbox或发布验收已完成。

候选新开发服务已在可见应用内浏览器打开，人工查看启动、项目选择及准确模型截图；通过真实设置把公开合成ledger连接绑定到隔离p项目。成对凭据/完整目录及实际流式预检通过后，创建空Work，并从真实网页输入、点击Send提交完整分页/原件复核任务。源使用现有threshold=0.26；当前尚在运行，不能提前宣称大原件、压力或终态端到端通过。没有API注入业务消息或工具结果。

候选已产生真实22次RPC的带类型脚本成功Part `prt_g0VdPhNCh00pY8cKxMEW`。保存原件1064913字节、485543个Unicode代码点，可完整解析为22页、totalLines=2105；直接检查每页原始response正文的行号连续性和全部JSON记录，与真实ledger导出2105条逐条完全相等，最后一页2101起共5条。第7/2050/2105条金额字符串分别9.59/2808.50/2883.85。此证据检查的是该次run_script聚合原件，不能用更早MCP导出原件替代；旧48000前缀事实保持不变。私有checker最初误用Python正则group0而报错，修正checker后原验收1cbbca实际0，不把该工具链错误当作产品缺陷。

真实预算事件已记录76,073→57,286，limit=66,560，持久化剪枝针对MCP大结果与首个真实脚本错误。后者是模型把response对象序列化为JSON后错误匹配换行，未读取response.output；模型随后依据原响应元数据自行修正，成功保存上述完整对象。后续读回又因在嵌套原响应中误匹配分页提示，实际请求offset701超过聚合文件358行而报错，规范错误继续保留；正在等待模型用真实数据完成恢复，不能把全部Tool调用宣称为成功。

业务随后完成：67,124仍高于66,560时触发必要流式摘要，下一主循环估算53,137并继续。两个ReadCompactionEvidence真实读取保留在规范对话，摘要同样可见。模型再用只读Node命令解析该次聚合原件，实际退出0，结构化结果为22页/2105条/2105唯一id/continuous=true，逐页真实覆盖区间及三条指定金额正确；最终中文答复与结构化工具结果一致。真实主角色为Work，未执行产品Task/Mission代理或任何Codex子agent；不能将横审代码覆盖说成这些角色的真实模型覆盖。

业务取证原句柄5d487e实际0，12条规范消息；私有checker解析真实Bash stdout对象后db3ab1实际0。本人查看最终中文表格、金额字符串、完整保存路径，以及摘要后继续执行的原始截图。真实源继续在线，仅等待第二轮退出码自检结束，再停止、join和一次冻结；尚未推送本批。

## 最终真实验收、保留与交付边界

第二轮从真实网页Send执行指定退出码自检，规范新增恰好一次run_script，Part `prt_g0VdPjRb900mTBXyV9B1`，错误为tool-execution/RunScriptWorkerError，canonical_error_metadata准确为`{reason:"worker_exit",exitCode:9}`，stderr保留“退出码自检”。最终主角色报告实际失败和退出9，未替换成功示例；d94779实际0验证上述事实。工具失败与Provider活动正常完成是不同事实，不能把14个模型活动完成误写成所有工具成功。

实际19份wire逐一核对准确型号和stream=true：MCP原预览21969代码点在请求7完整重放，持久receipt后请求8—11按当前唯一策略变为5159代码点；首个脚本错误22759代码点同样以5159进入请求8—11。完整聚合原件的规范Part状态、输入、预览及metadata与首次取证逐字段相等，6779代码点预览在请求9—11原样重放，完整1064913字节文件保持可解析。退出9错误314代码点在实际请求19完整传给模型。

wire检查首轮ca6f18实际1是检查器直接比较error-text与Provider字符串的假设错误。已读当前安装AI SDK（Artificial Intelligence Software Development Kit，人工智能软件开发工具包）OpenAI Responses converter：错误通过JSON.stringify({error: output.value})编码。按该确切生产合同修正检查器后，原验收重跑5ead1b实际0；没有因此修改产品、删减断言或容忍未知格式。

本人人工查看最终金额表、退出码错误红色披露、展开Details的完整RunScriptWorkerError/worker_exit/exitCode9/stderr，以及空闲重载后的同一终态。重新展开历史组，实际截图可见“This result was shortened in the model's historical context. The original tool result is shown here.”及原始大结果预览和完整文件位置；界面语言为英文，用户与模型中文原文保留。没有源码文案、DOM、组件、截图基线或像素自动化。

候选原句柄15809正常停止并实际join为0/1d8667，19次物理流式全部完成、14个逻辑活动均done、没有重试或传输失败；成对授权副本已退役，源auth/models字节均相等。一次冻结93表、159文件、560份trace和17条规范消息。旧8源逐表/逐行、文件、目录、Git和trace复核通过，原句柄31485实际0/823387，旧2612条规范消息保持原样；加本批17条共2629条保护链。此保留检查比较实际对象身份和内容，不使用可变源码摘要或自行重算校验和代替功能正确性。

本批29项聚焦正向合同为10项新工具合同、13项既有历史压缩合同、5项原件生命周期合同和1项既有真实RPC/权限合同（61440实际0/744851）。完整应用安装包、Linux/macOS sandbox、Task/Mission真实模型角色覆盖仍未达成，不以编译原语、代码横审或Windows Work验收替代；这些不属于本批发布交付。本批不增加版本或执行Release。

可复核产物为[完整原件、历史压缩与真实退出码验收](../../artifacts/2026-12-10-run-script-integrity-review.zip)，包含7张本人已查看的原始截图、公开合成原件及聚合取证，不含凭据、模型目录、数据库或私有请求trace。候选冻结后再次逐对象复核原句柄88774实际0/276adb通过。接下来只提交本批工具实现、正向合同、对应架构/记录/产物及精确索引链接；其它并行核心、界面、发布改动和原171删除保持原样。
