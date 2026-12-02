# JSON 交付快照的错误隔离与阅读恢复调查

## Recall

- 用户要求本人持续迭代到明确停止，不使用Codex子agent/委派/新聊天/分支/工作树；已授权精确openai/gpt-6.1-sol全流式和成对现有凭据/完整目录，不限请求。产品内正式Task是本批真实验收对象，不委派任何本仓调查或实现；全部代码调查/修复/复核仍由本人。先根因影响spec，真实页面截图人工审，聚焦正向非UI测试，提交/fresh fetch普通merge/正常push原0/独立核对后继续。
- 上批f5fb709bc7ebad9928a187a357ff50eedbd41ed2原push88808→c1ac94/0，独立047c06/0，本地/upstream/实际远端0/0、index空、原178状态和五索引保持。本人已修复c51ade820树属性样式误拆共享CSS组，四类真实页面/七服务0模型退出0/4payload生产校验/原保护链通过。现安全入口artifact-toolbar-layout/verify-originals.py。禁止重开/追加已冻结任务或改其DB/消息/文件/trace。
- 已读TreeArtifact/json-artifact/纯数据测试、ConversationArtifactInspector完整资源加载/ArtifactContentView/SnapshotArtifactView/ErrorBoundary、ResourceTextPreview/FilePreviewArtifact、conversation-artifact真实分块reader、taskScopedPath、ProjectDeliveries和ConversationTurnArtifactSummary调用、正式Task creator/当前task-control-plane及2026-12-02-task-business-artifact-handoff Recall。普通附件是原文CodeEditor，正式Task资源JSON用现唯一jsonArtifactTree；不能把前者通过冒充后者。
- jsonArtifactTree直接JSON.parse，外层ConversationArtifactInspector ErrorBoundary提供本地化渲染错误和原诊断。SnapshotArtifactView在同一实例选资源，没有已见source-keyed错误边界；只是潜在错误后恢复线索，尚无实页缺陷，不先改代码。loadConversationArtifactContent完整真实范围/ETag/不可变资源身份检查保留，不用可变源码摘要作验收。
- 检索先多次猜测路径失败，均已用实际rg --files路径恢复；这些不是产品缺陷。沿用computer-use/benchmark-debug-template，不新增/运行UI自动化、DOM/源码文案/组件/截图断言。只动自有隔离服务/Chrome，普通产品任务单独隔离，不碰用户正在使用的进程。

## 实施前任务、影响与证据方案

1. 新隔离项目配对auth和models，分别实证可用凭据、目标投影和精确Sol流式请求；使用最新正式Node构建在开发/ui运行。本人发起一个有实际文件/正式交付快照的产品Task，输入一份有效嵌套JSON与一份明确故意格式错误的诊断JSON；Task真实标准库解析/输出脚本/验证报告，复制原件不修坏样本，声明有效JSON/原坏样本/报告三资源。不得合成tool/result或改持久记录伪造快照。请求与Task原创建参数/actor/profile/Squad、自然执行实际目录归属留证，不靠标题/模型自述称完成。
2. 先观察Task正常完成/occurrence/真实Provider终态与完整可读资源，核对有效原数据和真实JSONDecodeError行列及输出原件。若出现任何调度/队列/唤醒/恢复/并发/终态异常，立即按共享机制横审全部Task/Mission/Session生产入口/轮次/重启重试/串并行及多项目隔离；不能归因模型或单场景偶发。
3. 本人正常入口打开完成Task资源/源快照，读取有效JSON树，选择真实坏JSON看局部错误原诊断，再选有效JSON及报告，观察是否恢复、资源列表是否可继续交互。截图绑定真实目标；若错误正确隔离并恢复，不捏造bug或改实现。原件下载经真实artifact-read及原字节比较，不改输入。
4. 若证实坏JSON错误影响同快照其他资源，修改前补齐现象/触发点/数据控制流/旧边界未根治原因，搜索全定义/调用/同义/历史/公共契约，明确数据/测试/文档/交付风险后再定唯一实现。预计只收窄已存在原生错误边界的实际资源所有权；不增加fallback原文/伪内容/第二读取器/host流程门，保留明确错误和原诊断。任何纯数据错误契约变更需正向聚焦测试，纯UI则只实页。
5. 正常停止observer原join0并health200再停原service/排空所有Provider原读者/Task自然终态后join0和配对副本退役；完整根文件/全部92表/生产MessageStore和项目Git冻结一次。候选复制完成DB、0模型/无凭据；若有canonical附件按真实Database.Path命名空间受控投影和精确校验退役，不重复DB-only404。不得覆盖原冻结事实。
6. 若有修复，以同真实源快照复验有效→坏→有效/报告、局部错误、键盘鼠标、语言及正常下载，逐图本人审。类型/正式Node/CSS/renderer仅补充，不冒充UI。spec及三索引/docs检查、范围提交/fresh fetch普通merge/待推全审/正常push实际原0/独立远端与用户bytes核对后继续。不发Release/tag/PR，无未验完整产品或移动端声明。

- 当前实际消费Solid1.9.14（45e5e9/0解析overlay真实包路径；此前按root catalog1.9.13推断已更正）本地实现及官方ErrorBoundary文档https://docs.solidjs.com/reference/components/error-boundary 已读：边界捕获子树render/reactive错误，reset清除当前错误并重渲染。官方新2.0 Errored文档属于另一API，不据其推断本项目恢复行为；只使用当前实际1.9.14契约。先以真实快照确认，不先修改。

- 原14616/PID23616、50771/ui三预检均成功，Work ses_hWUzo4OWB6CkQCHYnZGw本人原生482发送一次；模型自然read/能力查询/inspect后panel_create_task成功，Task tsk_g00VcgpPnf008Qzn31yt，code/dynamic且实际caller请求已有expectedPackageDigest和checks（真实python outputs/verify_json.py、strict artifact≥3文件）。无Codex子agent。15物理请求时Task仍active，只是进行中，不推断调度异常或任务完成。当前Python实际标准库诊断JSONDecodeError是line3/column13/pos39，保留其真实版本输出，不强套旧运行时位置。

- 私有预期eca2ec用read_text触发Python换行归一化，其pos39只对应LF解析字符串；现保持该首次结果为expected-normalized-private，改用原read_bytes().decode UTF-8后实际47B/CRLF的错误仍line3/column13、pos41。只修检查器，不改样本或产品；正式报告需按实际读取方法解释原位置。41a13e显示Task唯一dynamic-builder且use_worktree=false/不再委派，属于被验收Task内部执行，不创建任何Codex子agent。

## 已复现根因、横向影响与实施前定稿

- Task tsk_g00VcgpPnf008Qzn31yt已completed，正式资源快照cdd071a0-88dc-5e60-a734-0abc2d65fcbb（三资源47/284/3921B），实际project prj_h2ZBlIOeE4Fn6uZjwBit；工具artifact_publish原producer、正式snapshot manifest和三artifact-read原200字节都已保留/与工作区及两原输入直接相等。创建checks.test最初猜将来脚本路径不一致，父Work自然panel_update_checks替换为实际verify_inputs.py及真实两snapshot参数，strict artifact≥3保持；真实CLI复跑0。两次read outputs文件未找到、一次误列不存在MEMORY的snapshot错误均原样保留，后来用真实文件清单成功；无调度/队列/恢复/终态异常证据，不把这些工具错误升级为此类根因。
- 本人Chrome482进入真实完成Task，打开valid.json为14节点/原28.25/类型原文，文件信息→浏览来源快照，原三资源列表可读；快照内valid能正常展开。点击malformed后，原SyntaxError（JS实际pos44/line4/col1）由外层ErrorBoundary捕获，整个资源列表和搜索都被替换为“无法显示此交付内容”，不能再选valid或verification。Task主页面和外部valid仍完好，不宣称整个应用崩溃。baseline-snapshot-valid/invalid/details及完整native树本人已读；JS与Python原始诊断位置不同属于各实际parser事实，不人为改值对齐。
- 直接触发是合法快照内一个文件有JSON语法错误，数据与传输/manifest/资源身份全正确。jsonArtifactTree的JSON.parse在ArtifactContentView初始化createMemo中抛出；当前唯一ErrorBoundary在导出的ConversationArtifactInspector外面，跨越SnapshotArtifactView的列表/选择与所选内容，所以文件级格式失败退休了快照浏览器的全部子树。旧边界只保证主页面存活，没有以实际资源为错误归属单位；复用同组件与其它资源成功不等于恢复通过。
- 已全仓查两ArtifactContentView生产调用（直接资源ready keyed、快照readyResource keyed）、导出Inspector的两生产调用者ConversationTurnArtifactSummary/ProjectDeliveries和递归来源快照；通用ResourceTextPreview是另一原文入口，本批不改。两个现有keyed ready owner本来就随确认的新资源更换对象，足以建立新局部边界，禁止另加identity cache/reset watcher/影子选中值。外层仍负责快照清单/结构本身失败，不能移掉后让manifest异常漏出。
- 唯一实现：将现ArtifactContentView内容体命名为ArtifactContentRenderer，原函数名作为直接包裹它的ErrorBoundary。必须在Renderer组件初始化之前建立边界，不能只包函数return JSX漏掉JSON memo初始异常。原props只定义一次；现本地化Feedback+完整error details抽为同一小组件，局部与既有外层复用。两调用及已存在keyed/资源读取/选择状态不改。文件格式失败仅显示当前内容的显式失败，资源列表/过滤/选择继续有效；换资源自然新边界，不提供原文fallback或隐藏错误，不合成数据/消息。
- 影响所有正式资源renderer初始化/渲染错误，含JSON、分隔文件等，单个文件与快照内共享同一当前实现；成功布局/作者原文/原件下载/Task完成/所有权/API/schema/DB/迁移/Provider/模型工具/两locale正文保持。只改UI组件和07契约，无非UI公开契约变化、不新增任何UI自动化或源码断言。实际JSON parser错误不是后端读失败，不改传输或输入。
- 新bundle本人同一真实快照有效→坏→有效→报告→坏，坏时原错误/仍三资源可选、键盘切换、关闭/重开后已选坏也可恢复、英文/深色与中文恢复、三原生完整下载逐字比较；原快照/Task/文件保持。实际bounds和数据checker/类型Node/CSS/renderer仅补充。先原observer join0/health200、原service流排空join0再冻结一次所有session完整消息及92表/全根文件，候选无凭据只读完成DB，不追加原Task。

- 首私有独立checker3a5b03/1在CLI实际执行后，后续路径拼接把Path与字符串相加导致TypeError，schema脚本也因尚未生成未运行。已修检查器括号与先准备/分步成功检查，保留首stdout及失败事实；不把本地checker错误当产品故障或原数据变化。需重跑实际CLI并捕获确认退出，再执行生产schema核对。

## 实施、真实验收与保护结果

- 只修改ConversationArtifactInspector：局部ArtifactContentView先建立原生边界再初始化ArtifactContentRenderer；ArtifactRenderFailure复用两处同一Feedback。两生产调用、既有keyed资源owner、唯一reader、输入/公共schema/状态和语言字典均保持。07-panel补充文件级错误归属契约。纯UI改动，不新增/运行任何UI自动化；没有非UI契约变化，无对应非UI实现测试。
- 独立实际CLI c60da7/0按正式Task checks原命令，在单独工作副本使用真实verify_inputs.py、原输入和两份初始快照复跑0；结果business-independent-data-result验证精确值/类型和Python原47B CRLF错误3/13/41，报告仍3921B逐字相同。生产TaskArtifactSnapshotManifestSchema/TaskArtifactRefSchema 40e5f6/0验证3资源；db6bdd/0三真实artifact-read HTTP200并等于原输入/工作区。候选90d154/0三200原字节和完整Task JSON与原件一致。均为真实数据/生产checker，不冒充视觉测试。
- 本人Chrome488通过候选63974/ui正常Task入口：坏JSON原SyntaxError44/4/1只占当前文件内容，三资源列表/搜索仍保留；按Return选valid恢复14节点，搜索28.25为2节点/原字符串，点击verification显示实际报告，重新选择坏文件仍局部报错。关闭/重开同一来源快照保持所选坏文件，仍能按Return切有效文件。中文系统与英文深色两种实页均本人截图查看；恢复中文/跟随系统/100%。未扩大为全部格式/移动端/所有主题验收。
- candidate-snapshot-recovered.jpg为输入中间帧“28”，不用作完整28.25通过；settled.jpg才对应28.25。candidate-reopen-intermediate.jpg为重开前的父页面，不作快照已打开证据。语言切换后的旧索引曾点到原文件信息文本/帮助菜单，随新原生AX重新定位，未当作交互通过；无DOM/自动UI断言。
- 三次真正原生下载保存valid.json284B、malformed-diagnostic.json47B、verification.md3921B，全部直接字节等于正式快照/工作区；坏JSON仍原样，不修样本掩盖错误。下载结果和副本入证据，未把预览/复制文本当作下载。
- 原observer96365→d021c2/0且health200后原业务14616→380c98/0，103精确Sol物理请求全部200/stream/reader EOF，101 logical activities全部done，无transport失败/逻辑retry。配对auth/models副本退役，源两原件bytes保持。一次冻结959c92/0：92表/74根文件892931B，5 session/95完整消息。Task已自然completed；候选无凭据/目录、0新模型，3720→38d9bd/0，已关闭本人临时tab。没有重开/追加原任务或覆盖原冻结事实。
- 本批完整保护313e09的原exec18215→25366c/0：92表全行Counter、74文件全bytes、完整生产MessageStore5/95、trace、项目Git、三下载及所有先前源证据链均通过。首次7ea7aa/1是旧私有地图checker未指定UTF-8、在此shell cp1252下读中文失败；用PYTHONUTF8=1重跑原checker通过，未改原件/旧归档/产品。明确保留首失败，不把shell编码问题当数据损坏。
- 类型6884→069d48/0，正式Node构建93416→99d6a0/0，CSS/renderer f57005/0（9577引用）仅补充；上述真实页面和截图才为UI验收依据。不声明发布/版本升级/Release；范围提交和上游同步另留实际原join/独立核对。
- docs:check40af07/0（354操作/26组），architecture-index c75b2e/0（20当前文档），diff-check59f550/0。证据ZIP47成员、解压1794358B/压缩1070354B；两个提升截图分别绑定局部错误与settled有效查询。三索引仅追加本批条目，保留开始时五份用户索引原bytes；提交只暂存HEAD索引加本批行，不混入171删除/两未跟踪目录/原五索引差异。
- 本地stage helper35b543/1已正确暂存10个本批文件后，在保存review patch时传入了带前导空格的Git排除pathspec，Git明确128；改为已知本批文本文件的精确列表后重新审查，不绕过hook或修改用户文件。
