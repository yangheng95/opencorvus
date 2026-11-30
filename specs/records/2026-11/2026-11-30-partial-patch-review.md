# 失败补丁已完成更改的审阅调查

## Recall

- 用户要求本人持续真实迭代直到明确停止，不使用子agent、额外聊天、分支或工作树。现配对凭据、完整模型目录及准确openai/gpt-6.1-sol不限流式请求已授权。先完整根因/影响落盘再实现，非UI正向测试、真实开发/ui交互及本人截图，范围提交/新fetch普通merge/完整待推审查/正常push原句柄0/独立远端回读后下一批。禁止UI自动化/假消息/宿主流程gate。
- 刚交付e7c591c368012562ea036a852789685e60260840：源Buffer重验、FileTime有序原锁、成功字节登记、每节锁外真实事件；50正向/180断言、4实页图、真实独立Node协作者62→105字节引发FileWriteConflictError后Sol重读并修订保留新正文。原79778/48bfb4服务与28057/161427协作者实际0、19准确Sol流全部200/EOF。32516/404eb3正常push实际0，3a483c独立核对远端/上游/HEAD同提交、0比0、空暂存、用户177状态/索引原字节、45原归档750897字节精确。本轮不得改写其已冻结历史。
- 保护原23文件/7601行/103作品、Task23行59字节CSV、22完整消息快照（含Code15、rename13/36、source17）、Code七/rename五/source六文件及各原Git，72资源/46下载/三参考PDF、旧42保护记忆行（36+Code2+rename2+source2）。初始HEAD/status和相关干净源文件及三脏索引/十月原字节已保存。
- 已读现02数据/04扩展/07比较身份合同、上批Recall和真实run334四截图/完整Tool持久状态、ApplyPatchTool/Tool.define/SessionLoop.metadataSink/ToolLiveMetadataSink、Session.appendToolProgress及tool-part-facts合并、Processor正常tool-error/失败收敛与completed结果恢复、Message.ToolStateError schema、conversation transport、transport-protocol原deferred与filechanges摘要、tool-file-changes/file-change-summary、InlineToolPart、services/tool-part和diff原始比较读取。所查overlay测试为纯数据/传输服务，尚未运行；修改前须复核其断言及测试性质，禁止执行UI自动化。

## 已确认真实现象与根因

run334真实会话ses_h0vGkfs9Tx0eK34c834H的首多文件prt_g0VcRH5WQ00lLxnF5BPp确实先把阶段.txt写成阶段：完成，再在交接.txt源重验时返回FileWriteConflictError。独立formatter/协作者收据、模型真实read以及磁盘均证明首节完成；后续prt_g0VcRH9gM00XRzEZ5sJ2只修订交接状态。本人实际Review只有交接.txt一条+1/-1；失败Part的metadata仅有真实provider openai.itemId，没有files/原始比较。四截图及17完整消息在上批私有冻结，不据当前磁盘反填历史。

直接缺口一：ApplyPatchTool只在所有节成功后计算/返回files及totalDiff，没有使用已存在ctx.metadata发布已完成前缀。失败时已有实际提交没有留下Tool比较事实。直接缺口二：overlay toolFileChangesFromState及InlineToolPart.toolDiffs只接收completed；services/tool-part读取原始Part也强制completed。即使将来有真实error.metadata.files，这些消费者仍会拒绝。

重要排除：tool-part-facts.projectToolPartInTransaction已在error终态合并最新持久ToolPartProgress.metadata和outcome.metadata；SessionLoop在execute成功或失败时关闭/flush现sink。Processor表面未复制metadata不等于持久事实丢失。禁止为本批修改正确的终态存储、schema或另建错误事实来源。普通Session/Task/Mission共用Registry ApplyPatch入口；AI SDK专用adapter目前实际调用仅research webpage、visual browser evidence和integrity preview，须继续确认preview工具集不含apply_patch；不能根据metadata no-op片段推断普通Tool路径有第二缺口。

## 拟定边界与尚待完成的影响调查

- 只记录由当前Tool真正完成写入、格式化及实际after读回的各节比较，调用既有ctx.metadata和原ToolPartProgress自然发布，不制造消息或把错误Part改成成功。所有成功及错误结果消费同一已完成比较集合；不把预检中的计划或未执行节写入files。当前节中途I/O失败而尚无实际after的副作用仍可能未知，保留真实错误及现场提醒，不伪造完整写入清单。
- 新任务失败前的已完成前缀应在error终态成为正常可审阅的原Tool比较，保留原错误摘要及诊断，并以中英文清楚标注“工具失败前已完成的更改”。正常成功UI及原收据身份不变；旧无记录历史保持无记录。原文件当前状态仍通过原工作台读取，不能拿当前文件补造before/after。
- 现conversation transport只给completed大状态做有界deferred摘要；将error比较接入时必须同时调查大files/error状态边界、原stateSha256/bytes真实不可变状态完整性和失败原文读取。不能把大型error完整正文全部塞进会话首屏，也不能掐掉真实primary failure或另加第二套deferred协议。services/tool-part现校验completed/outputBytes，需按已声明终态扩展且保留原规范Part身份与完整性检查。
- 影响所有工具历史展示消费者、会话审阅、行内Tool、逐次原始比较、FileEditor变更观察及Full/bounded投影、消息事件/重连/终态。数据schema/模型参数/工具授权和执行路由无需改变。新增/改动i18n覆盖全部正文/可访问名；复用当前视觉primitive和代码路径，不另建文件比较器或平行变更事实。
- 下一步先补齐bounded error/原Part fetch/全部调用与纯测试契约，落盘具体实施计划后才改产品。聚焦正向checker须经过真实ApplyPatchTool→ctx.metadata→原进度事实→failed outcome→MessageStore/真实API/full/bounded投影，证明仅已完成节有准确端点，错误终态与取消/恢复仍正确，正常成功契约保持；纯数据检查不能冒充UI验收。涉及终态异常若发现立即全入口横审，当前已证错误收敛本身正确，不扩大改调度。
- 用全新隔离协作项目和现真实Node格式化器/独立协作者重做Sol任务，验证错误卡及Review都显示首节真实前后，后续成功修订两文件仍各有准确原比较，可打开当前文件/原版本；本人查看中英文桌面截图。UI源码改动须正常Node Vite构建新产物，无UI自动化或独立Vite。旧22消息/42记忆及其他保护对象保持，原服务0/流EOF/自有页退休后范围提交同步推送并继续。

本批目前只有调查/spec和证据索引新增；产品尚未改、尚未启动新Provider任务。剩余未知明确保留，不能提前宣称已修复。

## 调查完成后的实施方案（产品修改前）

已复核唯一生产入口与现有schema：integrity preview只返回BrowserPreviewTool，research/visual专用adapter不暴露apply_patch。失败进度的写入、关闭flush、error outcome及重开投影已有正确实现，调度/occurrence无新增缺陷证据，本批不改其逻辑。ToolFailureCause仅redact内联payload而不限制任意文字/data长度；因此不能假设失败摘要天然小于4KiB。

1. ApplyPatchTool把现有比较构造移动到每节成功读回之后，维护唯一累计已完成files/diff；释放原文件锁后、发布该节真实编辑事件之前，用既有ctx.metadata发布不可变累计快照。最终成功返回同一快照，不遍历尚未执行的计划生成事实。中途格式化或读回异常尚未形成完整端点则仍诚实保留未知。
2. conversation transport将既有deferred投影扩展到completed/error两个不可变终态；error使用outputBytes=0，保留真实failure的classification及有界kind/name/originSite/message，原完整data/全文仍在唯一canonical Part按原stateBytes/stateSha256校验读取。将原256字节title裁剪函数参数化复用，不改变协议/schema。原4KiB总预算优先已观察文件身份、counts，input与普通metadata仍用剩余预算。非终态保持原路径。
3. shared工具比较解析、原Part reader及InlineToolPart仅扩展到真实error.metadata.files/原deferred观察；reader缓存语义称terminal并校验error outputBytes0。行内复用ToolDiffList，error增加本地化“工具失败前已完成的更改”标签，真实错误Feedback同时保留。Review原收据/文件索引和完整端点读取不改，也不读当前磁盘反填历史。
4. 新聚焦正向非UIchecker使用真实ApplyPatchTool、真实FS/事件和原ToolLiveMetadataSink→Session.appendToolProgress→failed outcome→数据库/MessageStore重开及transport，覆盖add/update/move/delete前缀、后节冲突及取消、成功累计快照；另验证大型error state的4KiB投影、规范Part完整性及逐次比较身份。所触纯数据服务测试只作局部合同证据，保留当前输入映射错误的正向断言；无DOM/渲染/快照/浏览器fixture/源码文案测试。
5. 正常Node Vite产物+项目开发/ui；新隔离真实项目/新会话，由原Node格式化器及独立协作者在首节后改变第二源，准确Sol流式实做。验收首节error比较、后续read/retry保留协作者、会话Review两文件与原比较、当前文件和中英视觉；请求采用既有配对auth/models预检。无活动超时沿原runner，检查采取定时唤醒，不持续tail。
6. 冻结新真实输入/任务/Tool/文件与截图；复核旧22消息快照/42记忆等保护对象。关闭自有tab、正常停自有服务并join原句柄0、核对所有模型请求准确Sol/stream/200/EOF和凭据清理。归档真实有限证据，不提交私有数据库/完整会话/记忆/凭据。文档索引+docscheck、范围stage与独立审查、commit、新fetch/merge、完整pending集合、正常push原句柄0、独立远端/上游/HEAD0比0/空暂存/用户字节/原ZIP核对后继续下一批。

验收未知保留：Windows本地原开发路径；不扩大为Capsule/Linux、网络文件系统、跨进程原子CAS、多文件事务或历史记录修复。没有相关死代码/旧协议删除需求。版本不提升、不触发布。

## 实施与真实验收结果

- 产品完成：ApplyPatchTool复用原比较计算，每节实际完成后在原锁外、真实编辑事件前通过ctx.metadata发布不可变累计快照；最终成功返回同一集合。原进度/错误事实和恢复代码、schema与工具授权/模型请求参数未改。
- 失败大状态与完成态共用唯一deferred协议、4KiB预算和原规范Part完整性；error outputBytes0，保留错误classification与有界真实字段，完整diagnostic/data和端点按原身份获取。共享比较解析、行内Tool及规范reader接受有真实metadata的error终态，原错误反馈继续显示；两语言新增“工具失败前已完成的更改”。FileEditor观察、Review分组与原比较读取自然共用唯一收据，没有第二比较源。
- 正向非UI：85项591断言（core68/554、overlay纯服务数据17/37）。新增17项180断言经过真实ApplyPatchTool/FS/原事件/ToolLiveMetadataSink/Session进度持久化/错误outcome/SQLite/MessageStore重开，四种已完成节、会话及Task native执行域、冲突/取消及成功累计快照；原源版本14/65、失败进度2/10、传输35/299均通过。最初新用例把undefined当持久JSON字段、deferred示例太小，按真实合同修正，受影响项重跑0；原失败日志留ZIP，未改正确存储来迎合夹具。历史保护checker首个PowerShell未设置Python UTF-8，修正进程环境后重跑原检查通过，未用工具故障代替验收。
- 核心75090/dc5189和overlay10140/a061a9类型实际0；i18n两语言3480键；Node Vite17737/75dd2a实际0，75秒，renderer public1/1。当前docs354操作26组、20架构索引通过。未新增或运行UI自动化测试。
- 全新run335：项目prj_hnU8j7ne756hBgQ4dRI7、会话ses_hfx3wpyPtX2IzzooyTXx，17条完整消息、14成功Tool及1预期真实FileWriteConflictError。首补丁prt_g0VcRPrZ800UL1ttf5WM在真实formatter进程18888等待时，独立Node33852将交接62→105字节，stage首节已完成；现该error确实保留阶段9456→9456字节+1/-1比较和唯一真实progress/failed outcome。重读后prt_g0VcRPwHp00UVNrz4O4W只修交接状态，105→105字节+1/-1，协作者补充逐字节保持。完整error状态22195字节，经真实conversation API投影1396字节，原Part按原stateBytes/stateSha256校验精确读取；这是真实不可变协议完整性检查，不是可变源码摘要门槛。
- 新项目六文件冻结；其余README/config/gitattributes/gitignore四文件原始字节精确、原Git6ef769ac9674dadf46eaad36d8a9b07d3a319fa0及空暂存区保持，终端profiles在任务前已进入初始提交。模型不提交Git。新自然记忆1file/1chunk独立私有冻存。
- 本人实际查看7张桌面截图：中文失败前缀及原冲突同屏、Review两文件+2/-2、完整原版本跳到161行、成功比较保留协作正文、当前磁盘交接、英文partial/error和重载后持久比较。两语言产品内容/控件/可访问名称自然切换，文件与模型原文保持真实内容。恢复中文后只关闭自有tab241806323并二次列表确认消失。
- 服务原exec3462经3df678实际0；协作者56137经1d9a1e实际0；19条准确openai/gpt-6.1-sol全streaming/200/EOF，credential可用/catalog投影/实际model一致的预检已完成，临时配对auth/models清理，50977端口关闭。正常drain完成，不终止用户进程。
- 实际生产MessageStore.byIDs精确复核23完整快照（旧22+新17消息）；原23文件7601行/103作品、Task23行59字节CSV、42旧记忆、Code7/rename5/source6及原Git、72规范资源/46原下载/三参考PDF全部保持。此前run334无首节比较的错误历史仍完全相同，没有因本批能力补造历史。
- 归档62个原始成员1576689字节，逐成员对照scratch原件；7截图全部绑定本批真实区域。原输入/项目文件/错误原端点及最初失败checker仅ZIP保留，完整私有消息/hydrate、记忆正文、数据库、凭据/模型目录不入仓。其余可读副本统一行尾。

## 交付与持续迭代边界

当前产品/证据已完成，依第六节将范围stage：三脏索引只纳HEAD加本批链接、保留用户live字节及177历史状态；正常commit后新fetch/普通merge，审查完整upstream..HEAD和必要验证，正常hook/push原句柄0后再独立核对远端/上游/HEAD0比0、空暂存、用户字节和原ZIP，随后本人进入下一批。Git实际交付收据保留scratch，不能把本段待执行合同冒称已推送。

限制明确：只验Windows本地真实开发/ui与原生执行域；没有Capsule/Linux、移动端、跨进程原子CAS、多文件事务、未完成当前节全部副作用或发布验收声明。本次没有版本提升、Release/tag/PR、分支/工作树/子agent，无相关死代码清理扩张。
