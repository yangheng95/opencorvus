# 排班容量计算任务的真实交付

## Recall

用户要求持续独立批次调查/修复/真实桌面截图验收、聚焦正向功能检查、范围提交、fresh fetch普通merge及正常push后继续。最新已授权现有凭据与完整模型目录成对使用、精确openai/gpt-6.1-sol全部流式且不限次数；禁止Codex子agent/委派、额外源仓分支/工作树、UI（User Interface，用户界面）自动化和发布。产品内部Task的调度和执行是被测功能，调查、操作、复核与产品修复仍全部由本人完成，不调用Codex协作或线程委托工具。

起点dd8d8885bd18de77a38b6e98590c4cf75fbede92，账单完整对话ZIP（压缩归档）本批前已验并正常push：59113→738578 actual0，dc329c确认三端相同/0/0/index空/原178状态、171删除、五脏索引保持。九成员/六原附件/22完整消息及解包真实CLI（Command Line Interface，命令行程序）通过，未发现产品问题。继续使用computer-use与benchmark-debug-template，旧原件不得重启或重冻。最新完整保护为invoice-conversation-bundle/full-source-protection（原70522→df039c actual0），其实际原保护入口仍attachment-invoice-handoff/verify-originals.py；本批还需保持新账单对话ZIP原bytes及历史副本正常退休事实。

已读task-control-plane的immutable ingress/occurrence/lease/完成证据合同、task-runtime-directory单一ProjectRuntimePaths及所属目录、17-code-work平台通用工具直接投影、07-panel Task真实参与者叙述与交付物清单。已读CreateTaskInput和POST /task当前202契约、原task-control-check正式创建/事件/board路径、task服务输入与Chat/Task选择、workspace-location（Task URL只允许taskID）、当前dynamic完整manifest/orchestrator/method/selector与明确builtin/dynamic身份。全仓定位Task创建/配置/展示与独立源协议，没有修改这些公共约束。已读12-02真实代码任务和Task业务交付Recall/已知根因，避免重复修旧stderr或文本charset问题。已读已验business-runtime/RealProviderAudit/preflight/正常drain、observer和一次封存实现；公开checker原生模式同样使用RealProviderAudit。当前没有本批产品故障证据。

## 固定业务与独立预期（运行前）

新隔离Git项目仅预置shifts.json、windows.json与业务README；这是明确任务输入，不冒充附件上传。每个员工有原始staff_id、name和shift数组；两个窗口各一小时，使用带明确时区偏移的ISO（International Organization for Standardization，国际标准化组织日期格式）时间。模型自己实现Python标准库capacity_report.py SHIFTS_JSON WINDOWS_JSON --output OUTPUT_DIR，合并同一员工重叠/相接区间，再独立裁切每窗口，以半开[start,end)处理边界，按不同staff_id计算并发，不按同名合并或把重叠重复计数。合法输入时间精确到整秒，输出秒数为整数。

本样本窗口W-09=2026-12-06 09:00–10:00+08:00，W-10=10:00–11:00+08:00。0007“同名排班”有09:00–10:15与09:30–10:30两段重叠；0012同名有01:45–02:15Z；0099“夜班, \"丙\"”有10:30–11:00+08；0000“窗口外”有11:00–11:30。保持员工原输入顺序及ID字符串；每窗口staff_ids字典序。两个窗口staff_seconds均4500，staff_count分别2/3，peak_staff均2；按窗口累加各员工available_seconds为5400/1800/1800/0。summary={windows:2,staff:4,contributing_staff:3,window_seconds:7200,staff_seconds:9000,peak_staff:2}，total peak为所有窗口各peak的最大值。

capacity.json顶层windows/staff/summary，窗口记录保留window_id/start/end原字符串并增加staff_ids、staff_count、staff_seconds、peak_staff；员工记录staff_id/name/available_seconds。windows.csv明确window_id,start,end,staff_ids,staff_count,staff_seconds,peak_staff，staff_ids列是JSON数组文本。README.zh-CN.md说明算法、实际指标和CLI；capacity-handoff.zip根成员为程序、capacity.json、windows.csv、README.zh-CN.md。模型自己写并真正执行至少四不同正向CLI样本，覆盖重叠去重、半开交接、混合时区等价、同名不同ID、空窗口和原字段/0值。本人独立用随包程序处理另一个新ID样本和原输入、完整回读JSON/CSV/stdout/ZIP，不看模型自述判成功。

独立expected只存在本人scratch，不复制到模型项目。实际启动前核对business-request，将早期准备模板误带入的逐项预计算结果删掉，只给算法与字段定义；模型只看到原始两JSON输入和正式任务要求，必须自己计算。准备阶段尚未启动服务或请求模型，不将未发送草稿称为真实输入。

## 影响分析与执行方案

当前可观察故障、直接触发、根因及旧路径遗漏均未知，不预设补丁。覆盖真实公开Task创建→immutable input/root/执行轮次→实际Provider流与工具→正式交付资源/完成决策→Windows页面交互/原生下载。手动明确选择已读builtin/dynamic，按当前POST /task契约提交真实业务，并保留完整输入/202原回执；不让自然语言Host猜profile、不隐藏通用工具、不注入假消息或预写程序。只请求一个有界实现职责，产品按既有Task机制调度；不创建Mission或额外Task。原生页面打开实际receipt taskID，其任务/真实参与者/工具/交付物由当前正式投影呈现。Task内部受管执行目录/Git由产品原机制负责，不在源仓规避脏工作区或hooks。

先保存原178状态/五脏索引，冻结当前已验446完整Node.js UI文件，用正式开发服务/ui，不单启Vite。复制配对auth/models到本人runtime，分别验证凭据可用、精确模型投影、实际请求model/stream；禁止日志/规格/prompt/提交泄露。RealProviderAudit预算null，180秒无有意义活动才检查超时，读取事件/持久事实并定时唤醒，不持续盯日志。旧原源只读、不重启或重冻。

本人真实Chrome查看Task活动/输入、制作会话和实际Table（窗口标量六列，staff_ids完整保留JSON/CSV）、正式文件卡/ZIP及原始JSON，做搜索/清空、原生下载及人工截图；仅验桌面。若发现调度/队列/唤醒/恢复/并发/终态异常，立即横审全部生产入口、Task/Mission/Session执行轮次、正常终态、重试重启、串并行/多项目，不能单例降级。任何产品改动前补全触发/控制数据根因、旧路径、定义调用/同义/公共合同、数据/测试/文档/交付风险；本地checker坏先修后重跑原验收。所有非UI产品改动需聚焦正向真实checker，UI只原生交互/截图。

完成后observer正常退休原exec join，服务health仍200，再服务正常stop/drain原join与配对副本退役/原权威bytes保持；所有实际Session全消息/92表或实际表数/全部文件目录/Git/trace一次封存后只读保护。明确保留未知或未达要求，不为过检查隐藏真实错误。白名单证据、三索引和当前docs:check、范围提交/普通merge待推审查/正常push原actual0/独立三端0/0及原用户bytes后下一批。当前仅规格和准备，没有实际新Task或产品修改。

## 启动与精确公共身份核对

原37523/P36488/58554服务ready，预检两精确Sol流、凭据usable、完整catalog目标投影和实际model/stream均通过。原observer40924/P11232监听真实global/event HTTP200。第一次私有创建器904343在inspect阶段404：把包物理namespace/id“builtin/dynamic”当成公共profile id，尚未POST Task、没有业务模型请求。已读取ExpertSquadIDSchema/PromptProfileIDSchema及实际catalog唯一返回dynamic/built_in，确认公共id只为dynamic，namespace是独立字段；只修检查器输入后重新执行原正式创建，不为错误输入添加产品兼容。前文builtin/dynamic指物理包身份；实际POST promptProfile必须dynamic。原失败log保留，不能当成产品Task创建失败。

## 实际任务与本人独立检查

705723 actual0/202接受唯一tsk_g00VcsAtI500nIN0xnNK、prj_hPTG1tM8qBTHR0Nzdc5T，原始Task要求只含算法/字段与两原输入，没有预计算答案。本人Chrome3/241808514实际打开Task、工具组、制作会话，放宽右Dock阅读；真实dispatch只创建一个dynamic-builder执行Session，非Codex调查委派。实际MessageStore共四Session/38消息（含两预检消息），完整Task公开transcript为36消息。

本人完整阅读140行程序与373行正向测试、3056B中文说明。模型自己实现整秒时区转换、每员工区间合并/窗口裁切、同一瞬间先聚合事件的半开峰值，生成四ZIP根成员；真实Bash执行7正向CLI样本、原输入和从ZIP解包程序重跑。没有UI测试或负向核心样本。程序CLI仅输出capacity.json/windows.csv，stdout为空，这是实际接口，不能临时发明stdout JSON要求。

f99b3d独立checker actual0：复制原程序/7正向CLI测试到新私有目录真正重跑；原输入完整JSON/CSV/字段类型/零值/顺序与事前预期一致，ZIP四成员逐bytes保持。仅执行原ZIP解出的程序，额外新ID整秒/重叠窗口样本staff_seconds=165，半开交接样本peak_staff=1，完整JSON/CSV均相等。两源输入全bytes保持，模型项目不被本人重跑改写。1b2e70/eb614d：Task同epoch1已completed，有精确terminalEvent，52精确Sol物理流全部settled、50逻辑outcomes均done/attempt1；未出现调度异常。

本人截图已看：六列Table两窗口原时间字符串和2/3员工、4500秒/峰2正确；atomic paste W-10筛为1/2，清空恢复2/2。Task完成及八项交付清单可见，原生下载ZIP/完整JSON/程序/CSV/中文说明；ZIP实际四成员合9052B，嵌套capacity.json原编辑器Ctrl+End显示0000/0、员工身份及六完整汇总。只关自有241808514，稳定清单只原Gmail，五原用户窗口保持。原生全bytes与正式当前生产原件还须后续checker，不仅看文件存在。

## 修改前根因、影响与定稿：先解析 Markdown 再界定摘要

可观察缺陷已在baseline-progress-link-fragment.png本人真实确认：已完成dynamic-builder卡片把第二个交付链接显示为“[程序 capacity_report.py](/attachment/…”，资源地址占满摘要；完整成员消息中五个原下载链接均正确。原公开消息及文件完整，非模型实际生成半截链接、下载失败或Task未完成。直接触发为完整有效Markdown在第二个长destination内被360字符传输预算截断，随后前端解析器已无法识别被截断的语法，180字符阅读预算继续保留其原始字符。

数据流已全仓核对：transport-protocol唯一projectConversationAgentActivityPart先截原text；MessageStore正式有界原Part读取及conversation/view完整历史均调用它，SQL没有提前substr文本。前端conversation-agents的实时完整Part及增量flush也调用同一投影。subagent-presentation随后调用唯一markdownPreviewText（Marked Lexer完整token树）再压180；SubagentProgressGrid使用原span/CSS。11-06-member-activity-reading已明确未解决“截断处不完整语法”，11-28-search-preview-usability要求继续复用同一Markdown解析器；只修前端正则无法还原已丢的destination，扩大字符上限也不能根治。

实时delta已读至真实nextPart：properties.value是完整当前text，种子Part只供原身份校验，随后text被完整value替换；因此紧凑历史文本改为可读值不会被拼接成原Markdown或失去后续字节。各历史/view/live调用均从原Part重新投影，已投影activity直接合并而不重复解析。没有共享调度/队列/唤醒/终态异常；这里只审计全部共享文本投影入口，生命周期横审无触发。

方案为把当前唯一markdown-preview.ts（两个导出、原Marked算法）从overlay移至现有util包，transport已有util依赖，新增与overlay相同^17.0.1声明并沿用已锁Marked17.0.6，不升级解析器。原三个消费者搜索/更新日志/成员活动同步更新；移除旧文件而不保留re-export兼容。唯一活动text分支在完整原Part上先经该成熟语义投影，再复用360字符紧凑预算；前端活动只应用原180预算，不二次解析已变为纯文本的代码符号。搜索的linkDestinations选项、更新日志列表提取和原代码字面内容继续同一实现。已查官方词法流水线说明[Marked Lexer](https://marked.js.org/using_pro#lexer)，没有另写Markdown解析或补造未完成的流式语法。

影响全部Task/Mission/Session的compact活动读取与当前实时入口，24项/身份/顺序/360及180数量预算保持，公共活动text语义明确为可读摘要。原Message/Part/工具输入输出/JSON或Markdown导出、文件与完成决策保持；没有持久数据格式、schema/迁移、API形状、权限、prompt、工具投影、流程门、宿主旁路或版本发布改动。原HTML/代码与真正仍在书写的未完整Markdown继续按真实原内容解释，不做关键词清洗。完整词法解析增加同步CPU工作，当前真实任务及阅读页面需实际检查；超大病理Markdown性能尚未验证，不伪称全量性能通过。

已检索contract.test.ts：两个专门断言成员摘要Markdown文案/缩进的用例属于本次触及UI投影自动化，删除其文本断言，工具数据/身份/预算正向合同独立保留；不运行或改写成新的摘要文案测试。MessageStore occurrence/原始输入与工具事实测试为持久数据所有权检查，聚焦执行，不能冒充视觉验收。实际相同封存Task的候选需新Node构建/正式/ui、无凭据历史副本、真实卡片及完整成员消息/原件截图，中英和搜索/更新日志原共同消费者人工抽查；原52模型流任务只读保持，不为确定UI复现重造消息。完成所有必要正式数据与保护再范围提交推送。

## 原业务封存、工具修正与候选真实运行方案调整

01d2ba原生五文件完整bytes全等实际源及唯一保存副本：ZIP4311B/程序4600B/JSON1138B/CSV258B/说明3056B，ZIP内四成员再次全bytes核对。公开checker前三次失败分别为把Windows草稿文件CRLF当实际Python提交LF、擅自trim实际原请求末尾LF，以及把当前dispatch settlement的typed terminal_success对象误当字符串completed。042edd实际核实1492字符原请求与提交对象逐字完全相同；仅修私有checker契约，不改产品或请求。前三空输出目录/log保留。c07675 actual0：36完整公开Task消息/唯一真实user原输入、同epoch1终态/完成决策/真实orchestrator Tool身份、唯一builder真实terminal_success原final、自然Table原Tool输入=正式persist payload、七资源canonical及named HTTP全bytes与实际源一致。此为真实checker错误修复，不将失败包装成产品缺陷。

原observer40924→1c19b2 actual0（4020事件/144工具状态观察），088331确认源服务health200后正常stop；原source37523→4f5c4e actual0，52精确Sol流200EOF、50逻辑done/attempt1，配对副本退役且原权威bytes保持。6a9167只封存一次四Session38完整MessageStore消息；08054a只封存一次92表/169文件33287841B、全部目录/两Git/四trace。原业务以后只读，不再重启或重冻。

实施已按定稿移动唯一Marked工具、更新全部消费者和公共text边界，删除两处旧摘要文案断言；旧overlay模块已删除。lock仅新增util的同范围marked声明，解析版本没有变化。首个工具测试/utility build因只更新lock未创建新依赖链接而失败（770c35/125920），先执行正常frozen install bbe418 actual0及husky，再原检查新log重跑：400342工具纯数据1测试3断言、bcb749 utility build、4a9c99 MessageStore持久所有权3测试26断言、1c4072 overlay types、9a6078 transport types全部actual0；无UI自动化。其余backend types/Node候选build尚在原exec中，未提前称通过。

候选方案在任何历史副本启动前调整：Task的真实task_execution_capsule_binding/task-native-process-binding-v2将Task/Project、logical_workspace_root/workspace_root及初始Git树绑定为不可变权威，不能直接套Chat历史helper只改project/session目录后冒充同一完整Task，也不能改签绑定或重启封存源。已读task-process-binding-contract及Task目录合同；尚未启动这种副本。因此用新的独立配对权限runtime和当前Node候选UI，通过同一正式POST /task、精确dynamic/profile和相同原输入/要求再运行一个真实Sol Task，亲自查看修后进展卡和完整消息。两个运行分别有独立源/原exec/一次封存，原52流证据不被覆盖。模型不限次授权覆盖该正常候选端到端验收；不向模型提供原答案或原程序。该方案同时实际覆盖修后实时Part/完整value增量与历史重载；若自然输出不触发长链接，仍不得伪造消息，需按实际结果报告范围。

## 候选结果与真实双链接补充验收（运行前）

候选正式任务tsk_g00VcsIz4d00rdDUPant已同epoch1正常完成8分1秒，未出现生命周期异常。候选012152原checker真正重跑模型六正向CLI样本及ZIP解包原输入/两独立样本，e02560核对42完整公开Task消息、原始用户输入、唯一builder/typed终态、完成决策、六列Table原Tool输入=正式payload及七文件canonical/named全bytes，均actual0。候选测试与实际执行记录自然位于交接 结果/test_capacity_report.py和execution-log.json，先读实际原文件及工具元数据后更新私有检查器相应路径和六样本计数，没有发明verification.json或根测试路径等额外交付要求。

本人已见候选完成卡摘要，但其最终消息先陈述算法和完整表格，长链接自然位于360预算以后；不能把这个自然结果冒充“两个长链接先出现”的直接修复证明。补充在同一候选隔离项目通过正式POST /task创建一个只读交付复核Task：仅读取前任务原ZIP/程序/两输入，在系统临时目录解压并实际执行随包程序，与现有JSON/CSV全bytes比较，取得两个真实附件，要求实现者自己的最终交接以这两个Markdown下载链接开头。不得修改原交付或本项目文件、创建额外Task/Mission或伪造消息/原件；由真实模型和工具自然产生结果，本人再实际查看其成员进度和完整消息、原生打开两链接，并重载检查历史读取。该附加任务的所有真实Session/Provider流同候选一次封存保护，原业务Task及旧源保持，候选公开业务checker仍只检其自己的正式业务Task。不改代码/提示词/宿主路由来强迫模型工具调用，仅给真实复核任务的交接格式要求。

## 候选真实 UI 结果与后续缺陷线索

91468f正式接受只读核验tsk_g00VcsLc2I00A2ySu5SO，3分58秒同epoch1正常完成；a2aa83真实checker actual0核对27完整公开消息、唯一builder/typed terminal_success、完成Tool身份、实际ZIP解包subprocess命令退出0、两个原canonical/named资源全bytes及前业务七原交付全部保持。本人看到两个真实Markdown下载链接开头的成员完整交接，实时进度及真实页面reload后历史摘要均显示“完整交付 ZIP 程序 capacity_report.py”及后续说明，第二地址未占满摘要；本人分别点击原程序/ZIP链接并看实际代码与四成员目录。没有自动化文案或图像断言。候选五原生下载4667/4618/1197/258/3795B与源及ZIP四内成员全bytes一致（3b7e89 actual0），Table 2/2→atomic W-10 1/2→清空2/2、原ZIP JSON末尾0000/0与六完整汇总、更新日志中英排版均真实截图复核。首个英语截图截到切换前General帧、首个JSON末尾图仍顶部，均保留，并重新查看稳定正确目标截图，不能以AX文本代视觉。已恢复中文，只关自有241808518，原Gmail及五用户窗口保持。

共同搜索解析消费者的六个真实命中标签/目的地址符合当前linkDestinations:true语义，搜索结果人工可读。然而点击dynamic-builder最终消息后“正在定位原消息…”超过60秒仍未收敛，Escape可关闭；未把该定位记为通过，也未推定与Marked移动有关。已立即横查共享conversation-scroll全生产调用：ConversationSearchDialog、ConversationAgentRail、Conversation阅读恢复及主Conversation→subagent转发，涵盖Chat/Task/Mission共享surface与切换owner。当前证据是Task及Provider均正常终态、UI请求Promise没有结算，属于阅读导航而非Task运行队列异常；原因仍未知，下一独立批优先继续完整数据/控制流审计、正终态/重试切换/并行阅读和项目隔离，不以完成业务排除共享UI根因。此处不扩成未分析补丁。

候选observer56552→302eda actual0（7107事件/264工具观察），7b8124仍health200后正常stop；服务40237→f36007 actual0，94精确Sol物理流全部200EOF，91逻辑done/attempt1、配对副本退役且原auth/models全bytes保持。12ab8d一次封存七Session，1ad051一次封存全部原表/文件/目录/Git/trace；原件只读。首个完整保护47ec6d失败是私有run-check.py把检查输出的native-data-result.json覆盖为同名进程退出receipt，致保护器读不到nativeFiles；两次实际下载checker原stdout日志完整且exit0。仅从各原native-data.log完整JSON另存qualified-native-data.json并让保护器读该原回执，不重跑/改写原下载，不改产品；保留失败目录，随后新独占目录重跑完整保护。

## 交付前完整保护与验证

95431→467bb3 actual0：新独占完整保护通过，baseline92表/169文件33287841B/四Session38消息、candidate92表/198文件33916424B/七Session71消息，以及全部目录/各两Git/各四trace、所有原生下载、前账单449996B对话包和完整旧源链全保持。没有重启/重冻旧源；失败保护目录如实保留。候选双链接实际原消息第一行305字符，原版真正断链原消息则有46字引言、标题及列表导致360落于第二地址；两者均为真实自然消息，不能将候选格式称为与原字符串逐字相同的回放。完整原Part先词法解析再界定预算由全部已审生产入口共享；当前实时/重载视觉覆盖有效长链接原件与可读摘要，未运行文字/图像自动化。

实际检查均0：工具身份/预算1测试3断言、MessageStore原始消息所有权3测试26断言、utility build、overlay/transport/backend types、Node.js完整446文件构建、renderer surface、i18n、package topology、当前docs:check；初次依赖链接失败已正常frozen install后原检查重跑，未绕hook。20eb8f本次新文档最终检查actual0。6a68b5白名单证据归档157成员、4362805原bytes、3306109压缩bytes，真实当前凭据值扫描（递归内ZIP）0命中；不含原DB、auth/models和Provider流。未验证病理超长Markdown性能、其它平台、UI搜索定位收敛或版本发布。接下来仅范围提交、fresh fetch/普通merge、完整待推集合审查、必要验证及正常push原join，再独立三端/0/0/index空/用户178状态与五索引全bytes核验；不提前称已推送。

范围暂存c15c4d发现私有交付器把Git rename自动展示的新路径清单误按删除+新增两物理路径比较；实际暂存仅本批预期文件、没有无关改动。修正范围读取使用--no-renames显式完整物理路径，保留原暂存并重新审查，不回退、不绕hook或放宽范围。
