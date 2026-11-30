# 补丁移动目标完整性调查

## Recall

- 用户要求本人持续按批迭代、真实任务验收、发现问题就修复验证提交推送后下一批；不用子agent、额外聊天、分支或工作树。现有配对凭据及完整模型目录、准确openai/gpt-6.1-sol不限流式请求已授权。不运行或新增UI自动化测试。上一批06592e7d90d5c8550cec92aa05ccc9f2332a3d8d已正常推送并独立远端/0比0/原push0验证，完整版本比较搜索已交付，不重做。
- 开始保全177历史状态，三个脏索引原字节，仅暂存HEAD加本批链接；不改用户删除/十月索引。继续保护原23文件/7601行/103作品、Task23行与59字节CSV、19完整历史会话快照（旧18加Code15消息）、旧36与Code2记忆行、72规范资源、46原下载、三个参考PDF、上批Code七文件及原Git。仅新增独立重命名QA项目。
- 已读AGENTS、benchmark-debug-template与computer-use及指引、上一批Recall、现02数据/04扩展文件权属格式化/07文件移动和真实比较契约，ApplyPatchTool/Tool.define/executionFiles/plugin-tool-files-host/ToolFiles/Capsule文件worker、Patch全模块、File.move与Filesystem原生rename-no-replace、observed-file-revision和apply-patch-delete-counts非UI测试、正常隔离runner及原桌面启动器。
- 全仓搜索证明生产apply_patch唯一入口是ApplyPatchTool；Tool.define只做schema/附件/截断，不含目标保护；Patch.parsePatch只解析。旧Patch.applyHunksToFiles/applyPatch及maybeParseApplyPatchVerified全仓TS无外部调用，但保留同语义公开助手，必须同步目标合同，不另造旧路径。GUI File.move是独立已有原生不替换入口并具备文件条目身份检查，不能冒称本补丁继承其大小写重命名能力。现Task文件权属通过executionFiles至原生或Capsule，禁止绕到host。

## 实施前证据、根因及影响

真实隔离runner执行生产ApplyPatchTool，765c6a实际退出0（记录器成功不代表产品正确），三组各自全新真实Windows文件：README.md含三行中文原文；独立occupied.md含不同两行正文。README.md→Readme.md并修改一行导致目标写入后rm源别名，两个读路径均ENOENT，目录只剩occupied.md；工具随后格式化读回ENOENT。README.md→occupied.md返回Success并覆写独立目标，原内容被替换；正常→renamed.md成功且正文准确。原输入输出存私有baseline-native-outcomes.json，稍后归档脱敏事实。

直接触发是Update节的Move to解析到同一文件别名或已有条目。数据流根因：只有Add预检lstat且wx创建；Move只校验路径权限，再普通writeFile目标并rm源；原封装、格式化、事件层均不能恢复已删除/覆盖字节。旧Add完整性修复遗漏共享“创建新目标”语义，Patch旧助手亦有相同缺口；本轮现象不是调度/恢复/并发终态异常。真实本地文件已证明，不能用模型自述或UI标题当根因。

影响覆盖conversation和Task原生/Capsule路径、Move元数据before/after与事件、已有目标（常规文件/目录/链接/同文件别名/硬链接）、同patch多节预检和写时竞态。持久数据库/schema、调度/occurrence、Provider、工具参数形状及UI实现无需改变，排除本轮范围。保留原patch非事务多文件语义；不宣称并发文件系统原子批事务、外部进程源文件锁或跨卷inode保留。专用GUI原生rename的能力不变；本工具Move to明确创建新目标，已有任何条目返回明确冲突，大小写别名也安全拒绝，需使用已有原生重命名工具完成该类名称变更，不做copy/unlink fallback或隐式目标替换。

## 单一修复计划与验收

1. 复用Patch的现Add目标预检，推广为一个共享新目标完整性函数：接收执行域的lstat能力与Add/Move操作标签，明确EEXIST冲突。ApplyPatchTool在任何写入之前用同一函数预检Add和Move。旧Patch公开执行/预检助手同步调用，保留真实权限/路径/当前内容推导。
2. Move创建目标与Add一样使用utf8+wx，目标成功创建后才rm源。预检负责所有已存在条目的提前诊断，wx负责晚到目标竞争；保持既有formatter同执行域、readback after、原始source/target metadata及事件。Windows case-only/exact same/hardlink返回冲突且两个真实正文保留；不增加API/库/配置/状态或host旁路。
3. 聚焦正向非UI测试进入真实ApplyPatchTool/真实文件，覆盖普通及中文空格子目录移动的准确内容/原始目标metadata/编辑事件，独立目标/大小写别名/同名/目录/硬链接/符号链接冲突的明确EEXIST与真实正文保留；前置正常更新加后置冲突验证预检覆盖整个原patch；Task native同合同。写时竞争以现真实工具执行/事件可控外部创建触发，断言明确错误及竞争者正文/源正文。旧公开助手也跑同语义真实checker，不运行UI测试。
4. 真实开发/ui页面与准确Sol流，新隔离项目正常Code任务完成中文文件移动加标记更新、读回和命令验证；本人打开真实工具/Review/旧新版本路径与内容、当前文件工作台并截图人工看。用单独安全冲突任务核对模型真实收到明确错误、原两文保持及合理后续行为，不宿主强迫工具或伪造消息。
5. 聚焦测试、相关类型/正常构建（UI无改时复用当前已验证产物，不制造构建更改）、当前docs检查。所有旧数据和新任务原始消息/文件冻结，流200/EOF、原服务正常0及自有页退役后，范围提交→最新上游普通merge→完整待推检查→正常hooks push原进程0→独立远端/0比0/暂存空/用户字节/原证据核对，然后下一批。未做真实大小写成功重命名不作此声称。

## 真实Sol基线补证

run332原启动98929/pid31352，59484/ui，准确Sol预检2条；本人正常创建隔离项目prj_h0YwHGMyZnbsgxSl8enO，在Code会话ses_hLtNkFW5zhywp3n9RWoh提出真实大小写重命名任务。模型自然调用apply_patch Move to并收到ENOENT；随后真实read目录已无原和目标文件，实际工具输出与本人截图相符。模型再Add File从先前读取的正文恢复Readme.md，不能冒称工具正确。最终13完整消息已私有冻结，occupied和交接说明保持原字节、Git原提交不变；恢复README正文只有状态变更，原CRLF由当前格式化变LF已明确记录，独立checker最初字节比较失败据此修正为正文与单独行尾事实，而非改写期望掩盖丢失。初次脚本print中文cp1252失败发生在夹具完成后，未重复创建/覆盖；修正PYTHONUTF8。保护检查补齐所需run332参数后775faa全部通过；原18快照/121消息/72资源/45旧下载及36记忆、上批Code15/七文件/两记忆精确。46下载将在本批最终直接复核。所有基线实际文件与失败证据已冻存后正常请求服务退休。

依据Node官方文件系统标志合同https://nodejs.org/api/fs.html#file-system-flags：wx映射独占创建，在Windows采用CREATE_NEW；已有条目返回错误，网络文件系统不承诺同等独占语义，本批只验收本地真实NTFS。源码Add已有该成熟primitive，Capsule锚定writeFlags也支持wx，因而不扩展ToolFiles或引入host重命名旁路。

## 实施与实际验收

唯一共享Patch新目标预检接受当前执行域lstat，Add与Move均提前返回明确EEXIST；生产Move和旧公开助手目标实际writeFile统一wx，再删除源。不新增ToolFiles/参数/API、原生库、状态、宿主旁路或UI实现。原已存在Add函数被这一实现替换，全部调用同步，旧符号全仓无剩余。多文件并发目标晚到用原事件观察者真实创建：前节既已提交仍保留，后节wx返回真实EEXIST，源和竞争者正文精确，明确不是多文件事务。GUI原生大小写rename能力保持原合同，补丁大小写别名明确安全拒绝。

44843/9e80f2原runner实际0：move11正向用例44断言，delete/update5用例11断言，真实配置formatter7用例14断言，共23/69；覆盖conversation与Task native、Unicode空格子目录和metadata/authority事件，已存在文件/目录/硬链接/悬空符号链接/同名/Windowscasealias、整份预检、写时真实竞争、Patch旧公开执行与验证助手。测试没有UI、mock或核心负向断言。80625/12e9c1核心tsc实际0。正常docs f2c30e通过354操作/26组；原前端源码没有修改，真实服务沿用上批已正常Node Vite构建/公开面验证的产物，不把静态检查冒充桌面。34154/3df742的Linux Capsule worker两用例因当前Windows既有WSL运行条件（指定/usr/local/bin/node不可用）明确skip，0pass/2skip/0fail；这不是Capsule端到端通过，本轮没有改worker生产实现，不扩大安装系统运行时范围。原worker源码支持锚定wx/O_EXCL已审计。

修复候选run333原1526/pid32332、56280/ui，预检准确Sol2条。本人原会话跟进正常整理任务：模型自然使用apply_patch将交接说明.md移动到文档/南仓 交接.md，只改状态。真实prt_g0VcRA0yO00aayWWxa10有source/target、before123字节精确等于原输入、after122字节精确等于实际读回（现格式化CRLF→LF）、+1/-1；负责人李青和两项待办正文准确。实际目录/读回与Git差异核实；fixture Git原提交不变，没有暂存/模型提交。本人在真实行内Tool比较打开当前目标、完整版本Reader的修改后新路径及原始旧路径/待校验，截图人工确认，补足上批未做的真实rename身份验收。

再经正常输入框提交明确隔离冲突checker任务，请模型分别实测目标occupied.md与大小写别名README.md；没有改变宿主工具集合或路由。真实prt_g0VcRAX6X00B3dg8KorV、prt_g0VcRAYJf00QmlZ8HuFm均返回Move to target already exists，两项各一次。模型后续真实读取原两文件/目录/已完成交接文档，不另改写或恢复。最终36完整消息（含原13逐项不变）及五真实文件冻结；独立检查确认源Readme110字节、独立目标80字节精确保留，交接结果122字节和实际metadata.after一致。自然新增记忆1file/1chunk另行私有冻结，不把模型自述当内容或安全证据。

本人共看7张桌面截图，精选5张覆盖真实基线失败/目录、成功Move和当前文件、真实旧新完整版本身份、两项明确冲突完整诊断；另两张过渡图未用于最终结论。即时修改后截图早于查找框文字稳定，只证明正文和新路径，不假称查找结果。无UI源码变更或UI自动化；本轮未做英文、移动端、原生安装包、Linux Capsule实跑或case-only补丁成功重命名。

99c36c/c3a030再次保护原23文件/7601行/103作品、Task23行59字节CSV、18旧业务快照/南仓121消息、72资源、上批Code15完整消息/七文件/两记忆、原36记忆，北仓126版两待处理/丢弃0均精确。新check-batch同时独立覆盖全部46下载、三个参考PDF和原文件身份、原38与新2记忆、当前36原消息及五文件/Git。两专用页305/315正常关闭并第二次列举确认；原98929/e89e30、1526/94a4c4实际0。615b0b审计40准确Sol请求全部streaming/200/EOF，原端口59484/56280退出、成对auth/models副本均清理。没有调度、队列、恢复或终态异常，也未手工写记忆/消息。

后续只作精确证据归档、当前文档/索引与完整差异复核、范围提交、最新上游普通合并、完整待推审查及正常push原句柄0/独立远端核对。新批将继续调查其他真实体验，不把本轮安全拒绝误称原生大小写重命名功能。
