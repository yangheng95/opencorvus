# WSL 系统 Bash 的原始程序传输

## Recall

用户要求本人持续分批实际迭代直到明确停止，不使用子agent/额外聊天/分支/工作树。准确openai/gpt-6.1-sol、现有成对凭据/完整模型目录和不限流式请求已授权。先完成根因/影响并落spec，再有证据实现、聚焦正向非UI检查、真实开发/ui桌面互动与本人截图、范围提交/新fetch普通merge/完整待推集合/正常hook和push原句柄0、独立远端/原始ZIP及保护对象核对，然后下一批。不运行UI自动化，不隐藏真实模型/工具消息，不用host流程规则或修改模型命令掩盖数据问题。

上批7ee1c3d917484f5fcce5f0483a3391d292f75a55完整交付MSYS程序参数：native唯一字面argv编码、MSYS启动noglob、普通/显式Shell command/gated一致；明确gated_shell操作和必需runtime防止旧helper静默忽略，唯一持久读取器同步支持，当前和独立新进程真实扫描保留活owner。23项真实检查63断言，原67124/d19433实际0；类型99037/dcc3ff实际0，文档354操作26组及20架构索引通过。真实Sol16完整消息、13完成Tool/1预期补丁输入重试、全部Bash0，1670字符原命令精确实际0；独立5个CLI unittest及4个JSON路径/筛选组合、6本人中英桌面截图。模型/用户原文及自然消息保留，没有UI自动化。

上批push原34300/e3a2a3实际0，独立95147/b6fc4c确认remote/upstream/HEAD同7ee、0比0、空暂存、177历史状态/三用户脏索引/十月原字节保持，120成员1802645原字节ZIP精确。服务338原81686/f840e2实际0，18准确模型流200/EOF、配对临时auth/models/54562及自有tab343退休并复查，恢复中文。下一服务须339继承已退出338。

保护原23文件7601行103作品、Task23行59字节CSV、27完整MessageStore快照、48旧自然记忆行（46+Shell项目2）、Code7/rename5/source6/partial6/draft10/shell11和全部原Git、72资源/48下载/三PDF。Shell项目prj_hCTXLZ8jai5GQ6nibhGE/ses_hfCHWFkx0BUj5btsEiRA最终16消息，Gitc5556d70f55d5c669f100e82a43ebeba6b031e3b；所有已冻结旧会话/项目不可继续写。完整私有消息、记忆正文、数据库、凭据不提交。本批初始HEAD/status及触及源文件/架构、三脏索引/十月原字节另存scratch。

已读上批完整Recall/调查与当前04-extensions/05-config、Shell选择及fromEnv、共享环境merge、native quote与shell_args/launch_shell_request、四种host/Task/gated入口、持久请求解析/恢复和03-control/Task native部署边界相关搜索。上批裸bash补测实际命中System32/bash.exe，退出0却丢反斜杠、展开原美元符号；不能把它视为已通过的MSYS验证。普通默认Git候选有排除系统Bash的逻辑，但显式SHELL及直接进程入口仍能选它，问题属于被实际选择的运行时参数协议。

## 当前现象、直接触发与根因

Windows Subsystem for Linux（适用于 Linux 的 Windows 子系统，WSL）的本机System32/bash.exe版本为Microsoft10.0.26100.9278，邻接真实wsl.exe/wslapi.dll。原调用按微软C运行库规则编码后，合成字面86字节只输出59字节，12086字节只输出12059，全部真实exit0。引号/反斜杠/美元字面被改变；退出码本身不能证明内容正确。原始stdout/stderr及三个编码实验已存scratch，未操作发行版配置或用户进程。

[微软WslClient的BashMain与ParseLegacyArguments](https://github.com/microsoft/WSL/blob/master/src/windows/common/WslClient.cpp)说明：它只消费Windows可执行文件名及可选发行版/家目录参数，然后把剩余原文接到/bin/bash，再经一层真实/bin/bash -c解释。微软运行库引号并不是这一层Linux Shell的字面argv规则，导致原程序在外层提前展开。上批MSYS修复只对确有MSYS分发的目标选择其编码，保持此未知系统目标的原微软路径，因此没有覆盖该不同协议；不得扩大MSYS分类把它混入MSYS或仅把反斜杠翻倍。

第一组实验中不引用整个剩余命令时，最后printf碰巧与字面期望一致。进一步使用实际Bash的BASH_EXECUTION_STRING核对完整程序及同一作用域后，证明它执行了不同的范围；这不是可接受修复。实际复验：原程序观察+字面共270字节，微软路径输出1496字节，直接拼接输出283字节；长程序期望24270，分别49496和24283。Portable Operating System Interface（可移植操作系统接口，POSIX）字面argv编码则在两种长度下准确输出270/24270，实际exit0；空程序也准确exit0，而直接拼接空程序实际exit2。不得用输出巧合、文件重编码或模型改写绕行。

## 影响、边界与未决项

同一native目标编码被普通Shell、显式shell executable command及gated已编码计划消费。Bash Tool、Shell.run/launch、显式SessionShell、native Task及Mission的Task权威均经这些公共入口；两者的通用控制/lease/occurrence/ready/settled/持久恢复不能形成不同codec。现有MSYS、微软cmd/PowerShell及普通native executable应保持已验证合同。Unix/Capsule已有真实argv不经过该Windows入口，不能借此宣称已验Linux/Capsule。

stderr另有实际260字节UTF-16本机WSL代理诊断。[同一微软Main](https://github.com/microsoft/WSL/blob/master/src/windows/common/WslClient.cpp)明确WSL_UTF8=1选择UTF-8 CRT输出，其它值为UTF-16。该诊断是原真实内容，不能删除或用输出关键字猜编码；是否在现共享Shell文本默认中加入标准UTF-8选择，须先以真实两种字节和调用点核对。通用Process字节合同不能被隐式重编码。

当前仅测了真实短/长/空源程序及字面输出，未完成普通/Task/gated的生产checker或完整生命周期。Windows Job与WSL Linux子进程的物理退出/取消关系仍未知，必须使用本批唯一标记的自有子进程验证原foreground/停止/收敛，任何精确清理仅针对已核对PID/出生或标记身份的本批子进程；不得停止发行版或用户已有进程。出现收敛/恢复异常即扩展全部生产入口、Task/Mission/Session轮次、重试重启、串并行和多项目横查，不归因为偶发或单模型。无证据前不宣称跨内核进程树已被Windows观察证明。

## 调查与实施前方案

先补真实运行时身份、完整源程序/空参数、stdout/stderr原字节、共享生产入口及物理生命周期证据，再决定具体实现。候选方向是复用唯一现POSIX字面参数编码，按真实系统Bash分发身份选择它；MSYS的noglob只归实际MSYS，WSL不能借用该环境模式。识别必须基于实际目标/系统分发事实，不按程序正文关键字分类，不换工具/换解释器，不新增fallback/旧协议兼容层或平行配置。完整程序只经历目标实际协议必需的解析，真实原输入仍自然完整可见。

如果生命周期证据支持当前边界，新增聚焦正向非UI测试，覆盖host/native Task、direct/gated、完整BASH_EXECUTION_STRING及字面值、长/空程序、明确退出、当前/新进程读取及多项目，复用已交付所有权与原gated_shell协议。必要的文本编码默认只进入现sanitizeShellEnvironment的唯一默认面，保留调用者显式值，不影响字节API或丢弃原诊断。任何未满足的控制边界先分析并明确处理，不能只修最后输出。

真实Sol验收采用新隔离项目、成对凭据/完整目录、准确流式模型预检和实际任务；如需WSL Shell，限定新自有运行器的SHELL，不改机器/用户配置，不安装无关WSL依赖。真实桌面/ui查看原输入、输出及实际文件，截图本人复核当前语言；不增加UI自动化。全部聚焦检查、相关类型/原生构建/文档、旧保护字节/消息、运行器原句柄0/流EOF/临时凭据及自有页端口退休后，范围提交/新fetch普通merge/完整待推集合/正常push和独立回读。无版本、schema、发布或新权限面。

当前尚未修改产品，具体分发识别、文本默认及物理生命周期仍待证据和追加实施规格。

## 补充实测与具体实施决定（产品修改前）

始终引用每个argv的现有POSIX字面规则也已直接验证：短/长完整源程序观察与字面分别270/24270字节精确，空程序精确0，均真实exit0；无需新增编码算法。源码ParseLegacyArguments并不消费-c，而是让外层Bash解析全部剩余argv，因此必须保护该argv边界，不能直接拼接原文。

真实ProcessSupervisor生命周期探针只启动本批唯一UUID标记的Linux Python子进程，记录其/proc出生值/argv，在原Windows前台根exit7后观察Linux子已退出，Windows原exit7/settled均保留。取消探针先确认同一标记/出生的Linux子仍活跃，当前Windows根仍pending；仅调用原Windows dispose后，Linux子实际退出、Windows退出1且settled，精确清理分支均为already-exited，没有额外向Linux进程发信号，更没有终止发行版或用户进程。普通退出和取消当前边界可用，继续在真实生产四种入口与轮次测试中复验，不推断所有自定义跨核后台服务都受同一证明覆盖。

编码对照确认：原Windows wrapper诊断260字节UTF-16LE，与明确WSL_UTF8=1时130字节UTF-8解码为完全相同的原文。全仓搜索未有WSL_UTF8生产默认；sanitizeShellEnvironment是Bash Tool/SessionShell唯一文本环境入口，既有四项测试全为正向对象/优先级契约。通用Process字节调用不经过该默认，继续保留原字节。

具体改动集中两个当前事实源：native在已解析实际目标中识别标准System32/bash.exe及邻接真实wsl.exe/wslapi.dll的系统分发，复用现POSIX字面argv编码；仅MSYS分发保留其noglob配对，普通微软程序不变。共享shell/command和gated计划只消费同一选择，不更换可执行文件、不改SHELL默认或命令正文、不新增协议/状态。标准分发名称与实际文件事实用于已验证运行时协议判定，不使用输出/程序关键字分类；未验自定义重命名wrapper/其它安装位置不擅自识别为WSL。

共享Shell文本环境在现标准流默认面同时提供PYTHONIOENCODING=utf-8及WSL_UTF8=1，并保留宿主/插件/项目/guard的显式值和Windows名称身份。既有默认/优先级正向测试按当前完整对象更新；不添加猜码/过滤诊断/后备解码。04-extensions与05-config更新对应唯一合同，schema/持久格式/gated_shell及其恢复字段均不变。

新增windows-wsl-shell-source正向生产检查，先记录基线再实施：host/native Task及direct/gated的短/长/空程序共12组，观察真实BASH_EXECUTION_STRING、同一作用域与原字面输出；使用现engine-git checkpoint Task fixture的真实native binding，只验共享进程能力，不冒充Task创建端到端。再检查显式command、独立stdin、明确非零/正常退出、诊断两种显式编码与文本默认/覆盖，保持上批MSYS/微软/当前与新进程恢复、原SessionShell轮次。物理取消/退出已实测，相关正向检查继续覆盖。所有程序是实际解释器/原native监管路径，不用静态字符串替代行为。

真实Sol阶段将为新自有运行器设置真实系统Bash的SHELL，仅该进程生效，实际工具请求目标另行记录；完整auth/models/准确模型/stream预检、真实任务/实页和保护对象按Recall执行。当前可用WSL Python3标准库足够，不为本批安装WSL Node或改网络/发行版设置。

## 实施及聚焦生产检查

native唯一目标准备函数现在区分真实MSYS与标准系统WSL Bash；后者使用SystemRoot/System32的实际canonical目录及相邻wsl.exe/wslapi.dll，复用同一个POSIX字面argv codec，MSYS的noglob保持只归MSYS。普通shell、显式command及gated计划共享该选择，未改命令、解释器、协议、持久字段或任何调度机制。共享文本环境默认WSL_UTF8=1，同时保留显式宿主/项目/guard值及原Windows名称身份；通用字节入口仍给原始bytes。

基线原28025/c38db8实际1：12组中4个空程序通过、8个短/长源程序失败，22断言。候选四文件原46989/2b842d实际0：46项114断言。追加WSL双项目并行后，原88685/5fc492实际0：WSL完整19项47断言；其它原MSYS20/38、环境5/9、Session轮次3/25仍以同轮已通过结果为准，当前唯一47项119断言。实际默认编码还以不传WSL_UTF8值的原生产路径单独复验3cd3c2实际0，1项3断言，确认与显式UTF-16诊断是同一原文。全部正向非UI检查，包含原程序作用域、短/长/空、准入、显式argv空值/引号、独立stdin、退出7及两流、现/新物理运行器恢复、两项目隔离。

原34583/2bcdb5核心类型实际0；文档e2995c实际0，354操作/26组、20架构文档。上批UI构建未改，使用真实开发服务/ui，不单起Vite。无UI自动化。

新隔离run339继承已退出338，成对auth/models与准确Sol流式预检通过；仅本进程SHELL设为系统WSL Bash。请求观察器实际看到该绝对路径，未修改目标或程序。新项目prj_hWhYJG9slJFRrm65RdnS/ses_hqLsEPe6BTCyBCniXUss、Git d066093e3b0d408933864ebde52437f8ad2de23c，九个既有输入独立复制；要求实际增加Markdown报告并运行原样312字符源程序。真实任务、完整消息、输出文件、本人视觉及后续交付仍待完成。

## 真实任务与跨平台验收追加分析（夹具修正前）

Sol真实任务已完成20条完整自然消息、18个完成Tool，五个Bash调用均为真实系统WSL Bash且全部0，无失败Tool。312字符独立原样命令prt_g0VcS4fIk00LdNnSxNLg实际0；独立读取Tool输出，stdout严格等于完整原BASH_EXECUTION_STRING加原字面变量及CSV统计，未改写、文件化或重编码程序。WSL内实际6个Python unittest通过，原诊断仍完整UTF-8可读；12个实际文件、原Git、六个保护输入及四个自然记忆行已保存。本人桌面查看原输入、作用域回显、两流与真实Markdown文件，不以模型自述代替输出。

补充Task/gated物理探针最初遗漏自有Git夹具，其次遗漏当前显式native部署声明，两次均在启动被观察子进程前由真实合同拒绝；分别保留f0b2eb/97f8df实际1记录。复用当前declareNativeTaskProcessDeployment并建立真实自有Git输入后，83faca退出探针、ad0016取消探针实际0：admission各1、exit7保留；取消前唯一UUID/出生值Linux子确实活着，原Windows dispose后实际退出且Windows1/settled，精确Linux清理分支均already-exited。未发现共享调度/终态异常，不增加绕行清理或改变生命周期合同。

独立Windows Python交叉复验a4eb68观察6项测试中4个Markdown子情况失败。根因是模型新增的验收断言用read_bytes硬要求LF，而CLI的Path.write_text在Windows按原平台输出CRLF；报告UTF-8正文、CSV/JSON、统计和路径正确，现任务并无指定Markdown换行字节格式。不能将无效的换行差异包装为功能缺陷或修改产品输出。影响只在这个新隔离项目的测试夹具，不涉及opencorvus产品代码/公共接口/持久数据/用户文档，也不是WSL参数问题。原模型12文件先另存model-project-after，保留完整原证据；然后只将该正向断言改为read_text(encoding=utf-8)比较完整正文，仍核对真实UTF-8解码、路径、表格和总计，不改变期望正文或生产CLI。随后重跑Windows6项、WSL真实路径及独立CLI组合，再冻最终文件。此为验收工具自身修正，不宣称模型原交付已跨平台通过。

## 独立复核、视觉与运行器收敛

夹具只修一条完整Markdown正文正向断言后，dd819e Windows6项实际0及四组相对/绝对路径×全部/南仓CLI实际0，完整JSON、CSV BOM/CRLF、终端stdout/stderr和Markdown正文/路径/表格/总计精确；8a6d57经当前真实ProcessSupervisor/system Bash的WSL6项实际0且物理settled。生产CLI保持模型原字节；原模型12文件独立保留，最终12文件中仅test_reconcile的一条断言不同。四自然记忆行是实际memory_file/memory_chunk，保留原文和数据库事实；一次只读表名误猜被SQL拒绝后按既有快照的真实表名复核，未写记忆或队列。

七张本人查看的原生Chrome截图：真实运行进度、完成命令回执、展开的完整程序/原字面stdout、独立stderr和六项测试、实际Markdown中文预览、英文控件和原文件内容、恢复中文。前一回执截图是展开前的过渡帧，如实归为完成摘要；下一单独截图才作为完整展开源程序与两流证据，不把AX文本替代图像。未改UI或运行任何UI自动化。自有tab241806347关闭后第二次列表确认已退，未动其它用户页。

原run339进程30998/90a638已JOIN实际0，22次准确Sol流式请求全部200/EOF，Provider读者排空、临时auth/models成对清理、61463端口退休；无模型请求数量限制。范围内原23文件/7601行/103公共作品、Task23行/59字节CSV、72资源/48下载/三PDF及全部原Git均再次精确。52自然记忆行（旧48+新4）及新WSL12文件通过原29280/4d37fc实际0；28份完整真实MessageStore投影692cde实际0（旧27+本批20消息），没有篡改或合成历史消息。只读SQL/原始对象与生产MessageStore均通过。文档、范围暂存、提交/新fetch普通merge/待推全集/正常push原句柄0及独立远端/ZIP/用户字节核对仍待完成。

本批适用范围是实际标准系统WSL Bash、Windows桌面前台及已检查共享host/native Task路径。没有更改Shell默认、系统/发行版/用户设置，没有安装WSL依赖；不声称未知重命名wrapper、自定义发行位置、Capsule或任意跨内核detached服务已经验收。schema15/版本0.1.57不变，无Release/tag/PR。
