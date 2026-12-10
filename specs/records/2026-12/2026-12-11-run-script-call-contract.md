# run_script 调用返回结构与实际预算的声明一致性

> 本记录保留一次偏离目标的调查及真实实验；本轮未提交的产品、测试和架构改动已精确撤回，不是已交付功能。用户要求的DeepSeek Harness历史工具结果压缩机制见[官方调查与纠正](2026-12-10-tool-result-trimming.md)及[既有实现](2026-12-10-context-tool-result-compression.md)。下文计划与阶段状态按发生顺序保留，最终状态以文末为准。

## Recall

用户持续目标：本人按批次调查当前OpenCorvus的界面、功能和缺陷，先完成根因/影响分析并落规格，再实施有证据的改进，保持可见GUI（Graphical User Interface，图形用户界面）进行真实网页交互与本人截图复核，聚焦正向测试、准确openai/gpt-6.1-sol流式真实验收，范围提交、fresh fetch/普通上游merge及正常push后进入下一批，直到明确停止。不使用Codex子agent、额外聊天、分支或工作树；只用应用内Browser Use，不操作桌面/用户进程或文件选择器。现有auth.json与完整models.json成对使用、准确Sol、全流式、请求不限已获授权；凭据不进入prompt、日志、规格或提交。

用户纠正的DeepSeek Harness工具历史压缩已在f065f4877交付，不能再用执行出口限长替代。上一批7123519c7781b2f7879d6afb18160a53d67a5f51修复run_script提前破坏原件、真实退出误报和TypeScript loader，29项正向合同、19次准确Sol物理流式/14个逻辑活动完成。首推22166实际1/1cf025为GitHub内部错误，正常钩子及secret scan均通过；fresh fetch/普通merge后正常重推48430实际0/fe9725，独立远端核对36502实际0/3f798d证明远端92e204aa5包含本批，待推为空。重试时共享主分支新增的已授权19文件重构92e204aa5已审查其Recall、验证记录、范围和保留的Sandbox命名空间合同；不算成本人的改动。

上一批候选已正常停止、原句柄join、成对副本退役、一次冻结。原17条消息、93表、159文件、560份trace及更早2612条保护链全部保留，共2629条规范消息，永久只读；本批不得重开、克隆、覆盖或重冻旧源。旧起点实际上含172个删除：既有171个用户文件加并行删除的check/policy.ts。前轮结束checker误把起点总数硬写171而失败，改为核对既有精确集合及新增删除后通过；没有恢复这些文件。当前新起点92e204aa5，实际状态保存于私有opencorvus-iteration-20261211-ptc-contracts/start-status.txt/start-head.txt；用户界面样式、核心重构、发布记录及共享索引仍有其它修改，不得混入本批。

禁止新增、修改或运行UI（User Interface，用户界面）自动化，包括DOM（Document Object Model，文档对象模型）、组件、源码文案、快照、浏览器fixture、截图基线与像素断言。非UI合同用真实子进程/现有执行组件做聚焦正向检查；明确错误类型和响应可作为正向合同。真实业务必须新空隔离源、可见GUI后成对预检、真实网页Send，不能注入工具结果或用局部测试冒充端到端。沿用benchmark-debug-template的Recall、输入输出、无活动超时、实际checker及本人复核要求。

## 已读资料与全仓搜索

已重读上一批Recall/最终实际回执，当前04-extensions的单一工具出口、worker及返回合同；完整run-script.ts、Read的实现/描述/参数、text-file分页器、ReadToolResultFacts、工具基类、全局注册、routine-tools提示、prepareProviderTool及注册工具投影、权限分类/执行实现、现有真实PTC合同和text-file-page正向合同。搜索所有生产run_script、MAX_RPC_CALLS、Programmatic Tool Calling、工具返回结构、ReadToolResultFacts、start/endColumn及nextOffset/nextColumn的定义和消费者，覆盖宿主、传输、SDK（Software Development Kit，软件开发工具包）生成类型与界面显示；没有运行UI自动化。

当前run_script只有一个factory/global-tools注册，Chat/Work/Task/Mission使用现有工具池；routine提示只给用途摘要并指向正式定义，prepareProviderTool保留该description。不存在另一个当前PTC实现或可供模型读取的100次预算配置。参数中的30秒默认/120秒最大超时已公开；100次RPC（Remote Procedure Call，远程过程调用）上限只在私有常量及实际超限错误中出现。

查阅[OpenAI官方函数调用指南](https://developers.openai.com/api/docs/guides/function-calling)：定义应准确描述参数及返回内容，调用结果格式由应用拥有。采用当前仓库的本地PTC worker与工具定义合同，不引入Provider专属的新执行协议、输出schema或工具路由。

## 根因与实际证据

### 返回对象契约缺口

invokeBridgedTool始终返回`{title, output, metadata}`，其五个方法共用这一实现；output是工具渲染文本，metadata包含各工具的实际事实。正式description及code参数说明只列方法和JSON可返回值，未描述方法Promise的返回对象。普通模型工具调用直接接收渲染正文，与脚本内返回对象不同，模型缺少可见的接口信息。

上一批真实Part prt_g0VdPh9vF00mSCtKyMSg将整个对象JSON.stringify后匹配换行，报No numbered lines at offset1；失败原文完整显示title/output/metadata，下一次调用改用metadata.totalLines后连续22次读取并保存完整原件。因而缺口由当前定义、真实脚本输入、真实返回及纠正后的行为共同支持，不用模型自述或错误标题单独归因。既有快乐路径测试预先知道content.output，未检查实际模型声明是否传达该契约；原件/退出修复也不改变这个信息缺口。

### 100次触顶不能直接归因于循环错误

已只读检查前批保存的实际聚合文件：1064913字节、488073个UTF-16代码单元、358个物理行。生产Read每个长行窗口最多2000代码单元，列续读只返回该物理行；只算长行就至少需要252次窗口，已经大于单次脚本100次内部调用预算，尚未计短行。计算依据和逐行长度保存在actual-read-cost.json，输入为该规范Part的真实outputPath，不是重建夹具或源码摘要。

前批prt_g0VdPhhUZ0078I2mmvEq从嵌套原响应中误匹配继续提示，实际读到越界offset701；该输入和错误有直接证据。下一脚本prt_g0VdPhstu00WW4A5AvKP触发100次上限，但旧源没有保存逐次Read游标：权限分类为非permission-bearing时直接执行，只读RPC不会生成permission ledger结果，查询为空与该代码一致。因此具体游标序列未知，不能说它一定死循环；即使完全正确续读，该原件也无法在一次100调用的脚本内恢复完毕。最终模型用现有只读Node命令解析完整原件并完成业务，三个错误均保留原样。

这是模型可见声明遗漏实际返回及预算约束的问题，未观察到调度、队列、唤醒、重启或终态收敛异常。100次边界按既有错误合同正常收敛，不改调度机制或借此新增重试/恢复状态。本批不增加新的文件读取器、游标协议、预算配置或“更大上限”来隐藏不完整声明。

## 完整影响面与实施方案

仅修改RunScriptTool当前description：明确五个方法Promise返回对象、output与metadata的含义，引用现有Read分页/列窗口合同，明确每次续读计入同一脚本预算，并用当前MAX_RPC_CALLS插值公开真实上限。将“必须返回compact summary”的用途文字校准为实际支持的JSON可序列化返回值或日志；由真实任务决定返回内容，不限制用户要求的完整对象。code参数、实际执行、权限、函数注册、工具集合、结果保存、历史压缩与超时路径保持原合同；不复制预算常量。

description经现有注册和prepareProviderTool进入全部角色的实际请求；定义身份digest按既有规则随定义变化，历史精确授权仍按当前公开的定义身份合同判断，不加兼容映射。Tool参数、规范消息、数据库结构和持久格式不变，无需迁移。Read的物理页、UTF-16列、返回metadata、传输与SDK接口均不改；其既有显示和本地化合同不受影响。没有发现需要扩大范围删除的死代码；不清理并行工作。

实现文件、聚焦合同、当前架构对应短段、本记录、最终证据产物及精确索引链接属于本批范围。旧原件不补写，旧错误不改判；Task/Mission只有代码投影覆盖，真实模型验收主角色限定Work，不扩大为未执行角色的端到端声明。

## 输入输出、验证链与接受标准

1. 修改前保存当前真实Tool factory的description和参数说明，作为定义缺口基线；原真实失败与完整原件只读复核，不重跑旧源。本批不是要求局部执行合同先失败：行为已存在，缺口在模型可见定义。
2. 聚焦正向真实子进程合同验证：Read返回对象正文/metadata、Unicode长行明确列边界的连续读取、100次内部调用完成，以及101次映射到既有明确超限错误。不得新增以不调用/不存在为核心的断言；不靠静态文案断言替代运行合同。
3. 正式Node.js构建当前界面，开发服务提供/ui；保持可见应用内浏览器后再运行聚焦检查与真实任务。新空源成对复制完整授权/目录，分别证明凭据usable、准确模型projected及实际gpt-6.1-sol/stream=true。真实网页Send完成两个任务：公开合成输入的程序化汇总、依照工具已声明上限完成恰好100次短文件读取。输入、预期记录与金额、读入值/范围提前保存在新源的种子文件，业务消息不经API注入。
4. 扩展已验证的私有wire取证，仅保存准确model/stream、run_script正式定义及真实工具结果，排除headers/授权材料。实际请求的description应与当前唯一factory逐字相等，参数与基线相等；每个业务返回值与真实文件、规范Part和后续Provider请求相符。第一业务核对全部选定原始字段与金额；第二业务核对真实rpcCalls=100及首末原文。记录真实错误和实际模型选择，不以零错误或少量随机试验宣称普遍可靠性提升。
5. 本人查看最终业务、工具输入/输出及空闲重载的真实截图；不写或运行UI自动化。无活动超时使用既有180秒Provider reader状态，观察超时只继续原句柄，不重新启动源。正常停止、实际join、成对副本退役并验证原授权文件相等，然后一次冻结新事实及复核旧2629条保护链。
6. 运行与实际变更相关的类型/文档检查；范围提交后每次push前fresh fetch、普通merge、检查完整待推集合及必要验证，保留正常hooks。共享索引仅暂存HEAD加本批精确链接。首次或重试失败如实保留，不发布版本、tag、Release或PR（Pull Request，拉取请求）。

当前状态：调查与方案已落盘，尚未修改产品、尚未启动新模型业务。本批目标是声明和实际调用契约一致，不能把提示词改善说成已实现新的历史压缩、突破预算或完整安装包验收。

执行细化：先用独立新baseline源在可见GUI后完成准确Sol预检，捕获修改前真正发给Provider的run_script定义及参数，不向它注入业务任务；正常停止/join/一次冻结。随后只改正式description，并用另一个新candidate源完成上述两个网页业务；实际Provider参数对象应与基线相同、description应与候选唯一factory相同。这样直接验证模型实际接收的契约，而非仅检查源码文案。两源都沿相同正式Node界面构建，当前界面无本批源码修改；聚焦测试开始前候选GUI须可见。

## 实施进度与真实基线

正式Node界面构建49263实际0/46a8a9，构建耗时2分23秒；初次文档检查89ad9a实际0。本人查看新baseline的可见页面及准确模型，随后才创建GUI就绪标记并执行预检。baseline实际2次准确Sol流式，实际请求2中的run_script正式定义与修改前factory完全一致，证明返回对象和100次上限确实没有传达给模型。源47502正常停止并实际join为0/80477d，未执行新的业务任务或重开旧源。

定义checker首轮73ac8c实际1，是把可选timeout_ms的description误当作转换后字段顶层；实际Provider schema用anyOf的integer分支及null分支表达可选值，说明位于integer分支内。按这一确切生产格式修复checker后，原验收cbc2eb实际0，不修改产品参数或放宽未知格式。此后仅修改正式description与对应架构说明，参数schema和实际执行路径尚无改动；新的4项真实子进程合同已添加，等待候选GUI可见后运行。

候选GUI可见后14项真实子进程合同全部通过，原句柄77112实际0/dad507，131.18秒，28次断言。根目录类型检查26613实际0/d6f831（8项缓存命中）及文档91b275实际0。真实网页汇总任务完成：两次run_script各2次真实Read，第一轮返回原响应供观察，第二轮以整数分计算，规范结果4条、17.97、4个id/amount原始字符串和两个1—2行范围均正确；实际请求5/6及6逐字重放对应规范Tool输出。0ffbbf与1f517c实际0，未把正常的先观察后计算解释成失败。本人原始截图中完整明细及范围表可见；视口和浅色界面为当时用户可见状态，没有自动化调色或视口改写。

最终文字复核发现一个本批措辞需要收紧：ReadToolResultFacts的binary分支只有readType/lines/totalLines，offset与列窗口属于文本读取的范围合同，不能把“tools.read包含offset”写成泛化承诺。实施前明确改成“For text reads, metadata includes...”，执行/参数/范围事实本身不变。当前候选源及其已捕获定义保持原样，正常停止/join并冻结；随后另用新空final源验收最终声明的两项任务，不热改已缓存的运行源，也不将先前定义冒称为最终实际请求。

## Read 封装说明的增量根因分析（实施前）

新的final源汇总中，真实错误Part prt_g0VdQ29js00tEhFLsFGI输入对result.output直接运行`/^(\\d+): (.*)$/gm`。实际Read正文完整且metadata.lines=2，但首行紧贴`<content>`，所以该表达式只匹配第二行，自检返回“读取行数与内容不一致”。后续真实脚本正确处理内容边界，返回4条、17.97及两个完整范围。直接失败来自生成脚本的解析逻辑，不能将它归为Read丢数据或调度异常；也不能证明所有模型错误都由声明遗漏造成。

当前Read.txt只说明行号前缀，没有描述实际已有的path/type/content封装、首行邻接关系及content内部的继续/结束注记。与早前同类真实解析错误结合，这构成独立可核对的输出契约说明缺口。按官方“描述输出代表什么”的指导补齐事实，有助于避免模型猜格式，但不承诺零错误或普遍可靠性提升。

在改Read.txt前明确范围：只补充文本文件现有的封装说明，具有数据行时首个行号紧贴content起始标签，分页/结束注记在行数据后的空行内。Read实现、参数、渲染器、metadata、二进制分支、权限、保存与模型投影均不改；Skill等复用text-file但使用自己外层封装的调用不套用Read专属说明。此前全仓ReadToolResultFacts/renderTextFilePage消费者审计仍有效。将现有真实Read封装正向合同收紧为完整明确输出，再聚焦复测；没有UI测试或新读取协议。新增修改文件仅Read.txt，交付范围由8项增为9项。

保留当前final源与错误并正常结束、join、一次冻结。另建新空review源只复用公开种子和已验证运行器代码，不复制旧runtime/project/database/授权副本。在其实际Provider请求同时记录read与run_script定义，核对当前factory、参数及实际输出；两项网页业务重新验收最终声明。新源默认保持全部通用工具可用，模型自行决定解析和调用；不新增host gate、关键字路由、重试或流程状态机。

## 最终状态：撤回偏离目标的未提交实现

用户要求调查的是DeepSeek Harness的历史工具结果压缩，继续扩展Read说明与run_script预算不直接满足这一要求。重新读取官方源码并核对已有f065历史压缩后，停止本记录的后续实现计划。先将本人三个文件的完整差异保存为私有withdrawn-call-contract.patch并人工审查，反向patch检查通过后仅撤回run-script.ts、run-script-result-integrity.test.ts、04-extensions.md中本人新增内容；三个文件均恢复到当前HEAD的事实。未实施Read.txt修改，未创建review业务源，不回退既有历史压缩或其他并行更改。本提交仅交付调查、纠正与索引。

final源的真实汇总结果为4条、17.97、全部原始id/amount及两个实际范围。首次检查脚本将合法Stdout加Result误当单个JSON而失败；修复checker只选择真实Result结构并继续核对全部规范Tool输出重放后，79677f实际0。保留真实模型脚本的首行解析错误及后续自行纠正，不将它称为Read丢数据。当前factory说明/参数与实际Provider请求核对通过，定义checker没有证明任何新的历史压缩能力。

本人查看final完整JSON原始截图后关闭自己的验收tab。final源59140正常停止并原句柄join为0/5d0bbd，7个准确Sol物理流均完成、5个logical done，成对授权副本退役、原auth/models全字节相等。final-freeze实际0/5c57ea，一次冻结93表、166文件、615 trace和7条规范消息。baseline为2物理流/2消息，candidate为6流/6消息，final为7流/7消息，合计15次准确Sol流及15条规范消息；2637条既有保护链加final7条为2644条。所有旧源仍永久只读。

本轮14项真实子进程正向检查、直接核心类型、根目录类型、Node正式UI构建和阶段文档检查曾通过，均属已撤回方案的实验记录。未通过网页执行100次读取业务，Read说明补充和新review验收未执行；不能把局部100/101次边界测试或两次实际汇总冒充这项端到端验收完成。没有新增UI自动化或发布版本。最终文档检查、原始事实复核及Git交付以各自实际回执为准。

最终原始事实复核85235实际0/d2b04f，final的全部schema、表行、文件、目录、Git与trace逐项相等；更早11个源已由76686实际0/a9781e复核。docs-research-final实际0/da1d2b，356个操作/26组；精确撤回后的三个文件无本批差异。最终提交只包含两份调查记录与根/月两个索引的本批精确链接，不包括其他聊天的未提交改动或用户删除文件；推送保留正常hooks和普通合并。
