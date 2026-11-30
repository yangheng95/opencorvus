# Windows Shell 程序参数原文传输

## Recall

用户要求本人分批持续迭代直到明确停止；不使用子agent、额外聊天、分支或工作树。当前准确openai/gpt-6.1-sol、现有配对凭据和完整模型目录、不限流式请求已授权。调查根因/影响和spec先于实现，聚焦正向非UI测试、真实开发/ui任务及本人桌面交互截图、范围提交、新fetch普通merge、完整待推集合审查、正常hook/push原句柄实际0和独立远端/保护对象核对后继续。禁止UI自动化、绕过真实checker、宿主教模型改选工具/流程、凭据进入输入/日志/spec。

上批3363f38412ad5210d9c771dd0c5555027811af35已完整交付冲突草稿副本。原push1279/cd30b0实际0；独立498d5e确认remote/upstream/HEAD相同、0比0、空暂存、177原状态/三用户脏索引/十月字节保持，116成员3232024原字节ZIP精确。12本人桌面截图，4真实CLI unittest及默认/北仓/南仓实际输出通过，前端typecheck/Node Vite63秒/3480键/文档354操作26组/20架构索引通过。服务336原29397/32924a和337原11090/249f2f实际0、20+11准确Sol流200/EOF、配对临时auth/models/56567和57429端口及自有tab327/331已退休。下一服务须run338继承已退出337。

保护原23文件7601行103作品、Task23行59字节CSV、26完整MessageStore快照、46旧记忆行（此前44+草稿项目2）、Code7/rename5/source6/partial6/draft10与各原Git、72资源/48下载/三参考PDF。草稿prj_hdrYj6WxpmKNlYJ2kATZ/ses_hEvuLCZnPGyMHdpfCWqw最终27消息、原6/18前缀，Git9b3db4c0bb4338879ebe9baf846138d432056544；不得继续在该冻结会话发消息或改文件。上一批完整私有消息/记忆/数据库不提交。

已读process-supervisor.ts的全部四种Shell入口、默认Unix/Windows启动、gatedRuntimeShellCommand与开始确认、Windows request/ready/owner/settled路径，native main.rs的Request/quote_arg/shell_args/launch_request/CreateProcessW和原生测试，Shell.acceptable/run/launch、Bash Tool及LocalEnvironment、SessionShell执行和持久轮次、Task native/Capsule binding、05-config命令环境、04-extensions物理进程所有权、server-runtime-readiness收敛合同、2026-11-23-session-shell-preserve-command-source。全仓四种Shell入口和原始command/args定义调用已落scratch shell-production-callers；相关非UI测试结构已读，未运行全量/界面自动化。benchmark-debug-template与computer-use原有流程继续使用。

## 可观察证据、根因与深度

上批真实Sol Tool prt_g0VcRYzHe00f5BZeDgWt提交嵌套Python exec，实际exit1/SyntaxError第8行。后次chr(10)版本exit0；21 completed Tool并不代表每条命令0。独立shlex/ast确认两份原始外/内程序都合法，不能归因为模型语法。准确从原命令取同一1704字符Python参数，以只捕获参数的独立Python程序代替执行内容：Windows直接启动Git Bash -c后捕获1703字符，少一个反斜杠；stdin脚本得到1704逐字符一致，排除Python语法和Bash正文逻辑本身。MSYS2_ARG_CONV_EXCL=*仍复现。

本人新隔离实际ProcessSupervisor探针确认普通host和gated host都如此，二者真实退出/物理settled为0；gated admit自然执行一次，实际shell均C:/Program Files/Git/bin/bash.exe。根因位于Windows命令行至MSYS运行时参数解析的编码边界，早于命令业务逻辑；旧11月23修复取消SessionShell额外JSON/eval后正确恢复换行，未覆盖此更底层反斜杠解析。现Rust quote_arg按Microsoft C Runtime（微软C运行库）算法处理，只有紧邻双引号的反斜杠加倍；MSYS quoted/globify会进一步解释其它反斜杠。gated host/Task还经现JavaScript运行时wrapper的spawn(command,{shell})，因此只改普通native Shell不会根治会话入口。

上游权威源码已核对：[MSYS quoted/globify](https://github.com/git-for-windows/msys2-runtime/blob/main/winsup/cygwin/dcrt0.cc)保留并再次解释引号内转义；[Git for Windows独立参数编码](https://github.com/git-for-windows/git/blob/main/compat/mingw.c)在MSYS shell与微软运行库间选择不同编码，MSYS编码对反斜杠及双引号作字面保护。公开issue6517仅作同类线索，以本机原输入/捕获字节和实际生产路径为结论证据。原始上游源码仅保留scratch供调查，spec链接而不复制大段源码。

第一次下一批探针的捕获程序仍指向上一批scratch，导致一份原临时捕获文件被覆写；上一批独立ZIP对比实际捕获该问题。覆写结果另存本批scratch，从此前独立冻结stdin捕获原件恢复，且与未改动的已提交ZIP成员逐字节一致；新探针已改成本批自有捕获程序/文件。原归档、历史消息、产品和业务数据没有改变。不可把新实测覆盖旧证据。

## 影响面与横向调查

共享正常入口为Bash Tool、Shell.run/runTask及launch/launchTask；显式SessionShell通过host/task gated入口。Mission/专家团由现Task执行权威归属落到相同Task路径，不应局部修改某模型/用例。Windows native Task与host共享同一native encoder，gated native Task与host共享同一wrapper，四种都须真实复验；其Task租约/注册、occurrence（执行轮次）/原输入、进程所有权及启动前admit合同保留。

Linux Execution Capsule（执行胶囊）通过独立Unix argv及现/bin/sh read/exec gate；Unix原生通过操作系统argv，不经过MSYS解析，代码路径已区分，不宣称本机完成Linux/Capsule运行。Windows cmd/PowerShell及非MSYS executable仍须按自身微软参数协议，禁止全局把所有反斜杠翻倍；WSL系统wrapper不能因同名bash误分类。Git/bin/bash是原生转发入口，真实MSYS DLL位于相邻../usr/bin；usr/bin/bash与sh也须覆盖。分发识别、空参数/引号/空格/Unicode/结尾反斜杠、glob字符/实际shell展开、大程序、原stdin及退出/取消/物理收敛都是风险，实施前补足实验和具体规则。

未发现调度、队列、唤醒、重启恢复或终态不收敛现象，当前两受控探针的原输出/进程都已settled0；不能据此跳过共享Shell路径横向验收。新修复不得更改调度状态机/Task绑定/模型工具声明、伪造消息或让host改写模型命令。若后续出现物理收敛或恢复异常，立即扩展为全入口正常/终态、重试重启、串并行与多项目隔离审计，不降级为偶发。

## 实施方案与验收边界（产品修改前）

在唯一native参数边界按实际目标运行时编码，保留原始command事实。优先复用成熟MSYS/Microsoft编码规则，不用base64/eval/环境影子字段/临时脚本绕行，不更改模型生成内容。普通Shell及明确MSYS shell command argv使用同一native编码实现；真实分发识别和WSL排除需先验证再定规则。

gated路径也必须消费同一native编码。当前计划让Windows现Shell请求明确携带已有gate运行时描述；native从同一shell_args和encoder构造准确子进程argv，再包装进原wrapper所需计划。原wrapper只等待原start确认并按明确executable/argv启动，不再用spawn(command,{shell})二次生成Windows命令行。继续使用现JavaScript运行时wrapper保持已持久化PID/物理Job结构、原admit/租约/输出/取消/ready/settled协议；Unix正常argv计划独立保留，Windows旧生成路径同步删除，不形成fallback或两套编码。该gate是既有物理身份admission，不是新LLM工具/流程门。

先用受控真实生产checker补齐四种host/Task/gated组合的基线与参数、微软shell/原生命令对照，再固化具体方案后实施。新增聚焦正向非UI检查须验证准确输出/实际argv/完整字节、原退出码/错误和物理settled、原gate只执行一次、并行两个项目/Task租约归属、原stdin及既有Shell生命周期/重放合同。原生构建与真实解释器生产检查皆需通过，不增加镜像encoder实现的静态字符串单元检查；不以纯字符串或mock冒充真实Shell。已检索的相关文件非UI；禁止新增/运行UI自动化。

用新独立项目、准确Sol真实任务复验原受影响的嵌套Python/反斜杠、正向CSV任务及新文件真实输出，保持冻结旧会话和项目。开发/ui真实桌面展示原始命令及准确回执，中文/英文和本人截图检查；不新增产品UI文案则沿现语言合同。凭据/完整目录按原成对预检，所有流式。最终运行器原句柄0/流EOF/临时凭据和自有页端口退休，全部保护对象及消息精确；相关类型/文档/原生构建、范围提交/新fetch普通merge/完整待推集合/正常push和独立回读后下一批。无版本/schema/迁移/tag/Release/发布要求。

当前尚未修改产品；真实Task路径基线、分类规则和具体native/gated实现细节仍待完成，不把本调查当已修复。

## 编码实验及具体决定（产品实施前）

codec-probe真实实验覆盖Git/bin转发入口及usr/bin/bash各六组。默认MSYS glob配套编码能保留1704字符原输入和41字符混合引号/Unicode/换行/末尾反斜杠，但12026字符参数被截断并以unexpected EOF退出2。仅增加反斜杠转义并不足以交付。上游quoted在noglob时去除匹配定界引号而保留其中其它原字符；实际配对MSYS=noglob与字面分段引号，两入口的原输入、混合字面及12026字符都逐字符准确且真实0。此模式仅关闭MSYS在读取Windows命令行时的预展开，Bash对原程序的变量/通配符展开仍须正向验证。

具体实现采用唯一native MSYS字面argv codec，配对继承环境中的MSYS最后一项noglob；保留其它原MSYS设置，限定本请求拥有的helper/目标子树，不改host环境或配置。参数以匹配单引号保护，内含单引号通过相邻双引号字面段表示，不向Bash增加eval/解码阶段，不使用stdin承载程序。argv0保留现微软规则，因为MSYS第一个参数不走同样预展开；原始command不变。Windows自身32767字符启动上限继续返回原明确CreateProcess错误，不能静默裁剪或切换后备通道。

分发识别先限制实际POSIX shell名称及其真实MSYS DLL：同目录msys-2.0.dll，或Git/bin转发器相邻../usr/bin/msys-2.0.dll。不只凭bash名改变协议；微软shell/WSL系统wrapper/其它原生executable沿微软规则。无本机Cygwin运行时，不宣称Cygwin实测。普通Shell和显式以相同MSYS shell启动的command argv复用同一codec及配对环境。

Windows物理启动确认采用明确gated_shell请求及必需start_gate_runtime描述，普通shell请求保持其原合同。native对原shell/command生成同一准确argv后，构造原运行时wrapper的明确计划（executable、编码后args、argv0、windowsVerbatimArguments）。wrapper等待原start一次，然后spawn显式executable/argv；只有native持有Windows编码规则，wrapper不再以shell:true解释原command。Unix使用同一wrapper消费普通Unix argv计划；Windows同步删除旧runtime直接构造shell命令行路径。真实target仍是原运行时wrapper，原PID/ready/Job/租约/取消/settled/持久恢复身份不改。新增字段不触及数据库或外部API。

新增windows-shell-source聚焦正向检查先跑基线，再实施后重跑：四种host/native Task及正常/gated路径对准确小/大Unicode原argv输出；gate真实admit先落其文件、程序再读到该事实；真实Shell通配符/项目变量、原生stdin、微软cmd/PowerShell、原生运行时command对照；实际并行两个项目/Task输出与各自归属及物理settled。保留最初失败checker日志，不通过修改期望值适配损坏。新Task只在独立临时测试数据库按现Task binding合同建立，不写冻结业务库。

聚焦基线原exec16527/2f8925实际1，15项中准确8项失败/7项通过：四种host/native Task、direct/gated对小/大原argv全部失败；真实变量/glob、独立stdin、cmd/PowerShell两种启动和原生command对照均通过。30秒，所有测试原生物理/输出settlement确认true，失败隔离运行时保留，没有把测试器失败当作产品修复。已具备全部共享Windows入口证据。

Windows Shell目标先复用现resolveWindowsCommandExecutable按其真实env/PATH解析（普通command已有此primitive），使裸bash与绝对路径进入同一分发身份判定。所有调用仍提交原command，API/配置无新选项。此补充已核对四种生产入口；实施自此开始。

首轮候选15/15、27断言通过，原98366/2bf14a实际0，native新源码真实编译12秒。追加native command/并行Task后17/18通过，三个真实SessionShell生命周期（非零/成功串行、操作停止、并行项目）3/3、25断言通过；新并行两个Task的项目/任务身份及真实输出准确。唯一失败的裸bash补测沿机器原PATH命中Windows/System32/bash.exe，实际WSL打印本机代理提示并改变命令引用，未命中MSYS；没有把WSL分类成MSYS。这是另一启动协议差异，尚未查明，保留原日志留待后续独立调查，不宣称本批修复WSL。该测试的目标为PATH选取MSYS，现以正式sanitizeShellEnvironment把已核对的Git目录放在本测试子进程PATH首位，期望输出不变，重跑该原验收；没有改机器PATH、WSL设置或用户进程。核心typecheck原56010/26aef8实际0。

[Node显式argv与windowsVerbatimArguments合同](https://nodejs.org/api/child_process.html#child_processspawncommand-args-options)说明Windows逐字传递时不再由运行时引用；本批wrapper只承接native已编码计划，普通Unix仍为原argv，编码无第二实现。

## 真实任务、视觉及独立复验

run338/54562先完成成对凭据/完整目录及准确Sol流预检。初始验收辅助脚本误用基础POST /session创建通用基础会话，却把它当coding/chat领域会话深链，正式领域读取明确404；这不是产品链接故障。本人从真实项目入口选择编程并发送完整任务，由正常composer自然创建prj_hCTXLZ8jai5GQ6nibhGE/ses_hfCHWFkx0BUj5btsEiRA。脚本已改用正式POST coding/chat/session并增加已存在页面保护，正式领域GET和原消息路径均验证；原空基础会话保留为审计事实，没有重复发送模型消息或删除历史。

该新隔离Git项目复制此前冻结的九份输入，原Git c5556d70f55d5c669f100e82a43ebeba6b031e3b。实际Sol新增可选--summary-json、Windows/相对路径四种组合的正向CLI测试及README用法。最终16完整消息、13 completed Tool及1次具名补丁输入上下文重试；全部Bash实际0。失败prt_g0VcRmaTw009QsowqyLl的预期行多一个空格，现输入/原测试源码和verification错误吻合，后续更正成功；不是共享Shell/调度异常，原失败保留。

原1670字符受影响嵌套Python命令实际作为单次普通Bash输入逐字符相等，prt_g0VcRn2NN00N45VG0fJU真实exit0，原换行字面量保留，不改chr(10)/不经文件或stdin绕行。此命令仅删去此前冗余的临时目录不存在断言；CSV/BOM/三范围完整stdout和保护文件字节仍为实际正向检查。原输入南仓3/17.00、北仓1/5.00、默认4/22.00准确。

模型产生的九文件状态单独冻结。复核QA测试发现一条额外JSON无BOM负向前缀断言，已有UTF-8 decode及完整JSON对象正向比较覆盖该契约，本人删除该冗余行，保留其原模型版本和完整自然消息。独立再次运行5个真实正向unittest，以及相对/真实Windows绝对路径×默认/南仓四种CLI，实际完整JSON/CSV/BOM/stdout/stderr均准确；没有以摘要代替实际行为和字节。另生成真实reports/复核汇总.csv/json，通过资源管理器正常打开，两个原Windows路径、北仓/南仓及总数4/22.00准确。原六份对照输入/报告/配置及Git/空暂存均保持。

本人六张原生桌面截图复核命令及退出0、三范围stdout、展开的原始JSON输入、实际项目JSON文件、中英文控件与状态、重载后的原会话结果。用户/模型中文及文件路径保留真实内容。恢复简体中文，自有tab343关闭并二次确认；未改产品UI或运行UI自动化，沿用上批已交付的同一main-BGIpMHev.js正常开发/ui前端。MessageStore真实读取27完整快照，包括旧26及新16，完全相等。

最终18项源参数正向检查32断言通过，另三项SessionShell真实串行非零/正常、操作停止、并行项目生命周期25断言通过；新增显式MSYS command空参数/空格/引号/末尾反斜杠正向检查也通过。第一次过滤参数误写成分开的--test-name-pattern与值，运行器按其明确的=语法将其视为文件名，虽然19个真实检查全部通过但整个调用仍实际1，不能记为通过；按已读run-tests.ts正确--test-name-pattern=<pattern>重跑目标并以原句柄0为准，原失败日志保留。未新增负向或UI测试。

自有服务原81686/f840e2实际0，18准确gpt-6.1-sol流全部200/EOF、drain完成，54562及配对临时auth/models退休。原23文件/7601行/103作品、Task23行59字节CSV、46旧记忆、五个旧任务项目原字节/Git、72资源/48下载/三PDF保持；新项目11文件、两自然记忆冻存。无版本/schema/发布变化。本批仍待原始归档/文档终检/范围提交/新fetch普通merge/完整待推集合/正常push原句柄0及独立回读；具体交付结果记scratch并由下一批Recall引用。WSL启动协议差异须下一批独立调查，不宣称本批已解决或已完成Cygwin/Linux/Capsule验收。

最终差异复核调整：Unix原gated wrapper入参本来是原shell、command两个argv。无需让Unix也经过新JSON封装（它会无需求放大引号/反斜杠参数），因此恢复其原始argv载体，仅在同一wrapper内按明确平台构造Unix普通计划；Windows仍只消费native已编码JSON计划。不存在重试/fallback或第二MSYS encoder，Windows计划和实际执行分支不变。此修改后完整重跑19项参数检查和3项生命周期及类型检查，以最终原句柄实际0为准，不用早期通过代替最终检查。

最终协议深度补充：resolveWindowsHelperUnbound允许外部配置现有helper路径，因而不能假定所有调用都使用刚编译的配对helper。旧Serde Shell会忽略未知可选字段，若复用shell加新gate字段，可能在admit之前启动真实Shell；这违反原物理启动确认合同。现在采用明确gated_shell kind及必需运行时描述，旧解码器会拒绝不认识的variant；普通shell保留现字段。ShellRequest公共字段与launch_shell_request共用唯一实现，普通/gated只表达实际不同启动方式，不保留可忽略的旧gate协议或fallback。改后重新构建并完整重跑真实host/Task、admit、取消/终态、多项目及类型检查。

全仓横查新增kind后，发现同一process-supervisor的DurableWindowsRequest与parseDurableWindowsRequest还限定shell/command字段；若不一并演进，当前/新运行时扫描会把实际新请求隔离。实施前方案补齐：该唯一持久请求读取器增加gated_shell及必需runtime两个具名字符串的精确结构校验，继续复用原occurrence/helper/ready/settled与非detached Job恢复分支，不另建状态或重试通道。新操作有明确kind，现shell和普通command记录字段不变、旧活动记录仍按自身当前操作语义读取，不要求用户清数据。增加真实活跃gated Shell由当前运行时扫描保留、以及独立新进程扫描保留原活owner的正向验收；原命令在扫描后实际完成，复核原进程输出和物理收敛。四种正常/终态、Task与Mission共享调用、串并行及多项目边界已在上述生产代码/22项运行检查覆盖，恢复追加检查必须通过后才能交付。

最终实现验收：原67124/d19433实际0，20项参数/共享入口/实际当前与新进程恢复检查38断言，以及3项生命周期25断言全部通过，合计23项63断言。新进程实际PID与原supervisor Handle匹配，观察两份活owner保留；原受控Shell在扫描后输出准确原文并正常收敛。类型原99037/dcc3ff实际0。普通请求、gated请求、当前读取/新进程读取、原命令完成都进入真实Windows native checker，没有用模型总结或静态decoder文本作为验收。
