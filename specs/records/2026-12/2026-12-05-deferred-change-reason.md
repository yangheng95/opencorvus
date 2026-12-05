# 按需读取前的修改原因误判

## Recall

用户要求本人持续分批迭代到明确停止：先完成根因/影响并落spec（规格），实施有证据的修复，聚焦正向契约检查、真实桌面交互截图本人复核和授权精确openai/gpt-6.1-sol流式真实任务，范围提交、fresh上游普通merge（合并）/正常push（推送），然后下一批。明确不用子agent，不新增branch（分支）或worktree（工作树）；已有凭据与完整模型目录配对使用已授权，最新不限请求。禁止UI（User Interface，用户界面）自动化/DOM（Document Object Model，文档对象模型）/组件/文案断言、负向核心测试、伪消息、host（宿主）流程旁路和无效源码摘要门槛，不发布版本。

上一批526eb030506637240159aac3a64c04e5cb9af0c3正常push92749→0ce29b实际0，9619f3独立本地/upstream/真实remote一致0/0/index空，原178状态/171删除/五脏索引保持。八文件76新增，139成员ZIP3783462B零凭据；本人两真实对话共四输入/四自然stop、54精确Sol流全200 EOF（End Of File，读取终止）/48逻辑done、八原件下载全bytes正确，中英文三完整文件名及Return/Space/click正确比较。234完整生产消息及对应92全表/全文件/目录/各2Git4trace与全部旧原件只读保护通过；两服务/自有页正常退役，不重开或重冻。

本批scratch：C:/Users/hengu/AppData/Local/Temp/opencorvus-iteration-20261205-deferred-change-reason。145810保存原178状态、五共享索引全文、拟触及file-change-summary/tool-update-composition/07-panel原全文及差异，尚未修改产品或启动服务；仅复制普通12条输入/两原始业务需求及现有检查器。恢复先重读Recall和末尾结果。computer-use及benchmark-debug-template已读，按用户要求单人原生桌面视觉，无子agent。

## 已验证现象与触发点

前批真实baseline ses_hzIOHWsMaKNiEONCuTDm及candidate ses_hur6slTZ8q6Qjfgr7MAo均先用Apply Patch创建三CSV（Comma-Separated Values，逗号分隔值），第二真实请求用Patch或Edit更新原三文件。初入idle摘要显示unsupported_lifecycle的“这些新增、删除、移动或类型未确认的操作无法形成连续的创建或更新对比”；打开Review（审阅）读取原Tool Part（工具消息部件）后，同三记录变成changed_input_batch的“这些编辑属于不同请求”。前批早期中文实图、两份完整原Tool态及两个不同acceptedInputMessageIDs（真实已接受输入身份）、准确连续端点均已封存，来源保护234条完整消息通过。本批仅复用这份原始失败证据，不重启旧服务或注入旧消息/数据库；候选使用新的普通输入独立执行。

六个实际比较和三文件数据均正确，未知总行数符合跨请求因果合同；问题是尚待读取的部分数据被解释成生命周期不支持。不能把它归因模型行为、最终Unknown物理状态或调度异常，也不能取消跨请求规则来算总数。

## 定义、调用与数据流根因

全生产搜索conversationToolFileChanges：唯一声明与parser（解析器）在transport-protocol/src/index.ts766–825，唯一producer（生成端）在opencorvus/src/conversation/transport.ts72–147。4KiB终态state投影在188–243，以真实序列化状态长度判定，保留原身份、精确fileIndex/path/movePath、原可选status及单次行数，省略完整before/after和metadata.files[].type；完整原态通过同一immutable（不可变）Tool reader按需读取并校验身份/协议完整性。这个合法、不可变资源校验不同于被禁止的可变源码摘要验收，不修改它。

overlay/utils/tool-file-changes89–98将可信单次观察投影为complete证据，因此单次文件计数可直接显示，无需发起读取。file-change-summary207–213沿这条路径加入原归并bucket（分组）。多次归并296–327先调用isFileCreation94–101（要求before为空和原files[].type=add）、isFileUpdate85–92（要求原files[].type=update），在精简观察缺少这些字段时，于生命周期条件或missing_endpoints处终止，错误地用“不支持/缺端点”描述“原件尚未按需读取”。旧正常路径对完整Tool态判断正确，但没有先区分原结果仍deferred（待按需读取）的可用性，保留了这个缺口。

currentConversationAgentChangeGroups465–472只观察原authority/directory/receipt对应retainedToolPart缓存；ChangesPanel使用resolveConversationFileChangeSource506–517调用同一readToolPart，cache版本驱动摘要重算，因此补齐后原因正确。ConversationArtifactSummary是唯一摘要消费者；FileEditorPane/InlineToolPart及services/diff也使用单次toolFileChangesFromState，不能把所有精简观察全改incomplete而破坏单次已知计数/原件读取合同。全仓生产搜索与已读07-panel1411–1433、1530–1555确认同一事实源、4KiB/1KiB/2KiB预算、懒读取与summary cache订阅合同。

本批不触及调度/队列/唤醒/恢复/并发终态：没有相关异常证据，生产终态与完整消息正确。无新API（Application Programming Interface，应用程序接口）/schema（持久结构）/持久数据/Provider（模型服务）/配置/工具声明/prompt（提示词）/语言字典/版本或发布，不需要迁移。没有需扩大清理的死代码；不检索无关UI测试。已完整读取tool-update-composition纯数据归并/真实reader接口单元文件，均为明确输出、原始身份、计数或错误reason契约，无DOM/render/截图/文案或负向核心断言；可聚焦执行，不能冒充真实端到端。

## 实施前唯一方案

仅在现有多次同文件归并循环中，在保留明确incomplete/conflict证据的优先级后、读取生命周期/端点前，检查相邻原Part现有conversationDeferredToolState；若仍deferred，使用现有reason=deferred和原receipts返回不可归并的明确可用性结果。之后再执行现有isFileCreation及完整因果/端点逻辑。没有新状态、缓存、请求、后台读取、fallback（后备实现）或平行协议。单次已知观察保持complete和原行数，原status/path/move及各原件仍保留；读取后完整同批正常区间照旧正确归并，跨请求/已证实异常照旧返回各自明确原因。deferred指当前原件未读取，不承诺读取后一定可归并；完整Tool事实不受此分支影响。

在现有纯数据tool-update-composition中把过期“精简已知观察→missing_endpoints”期望修为明确deferred，并扩展实际创建/更新、相同/不同accepted-input batch（真实请求批次）组合。正向验证单次原始行数/complete、精简多次明确deferred与所有原receipts、通过原reader读完整后正确净计数/added或changed_input_batch。复用同一现有fixture（测试数据）循环，不写UI投影/文案/DOM测试，不为兼容过期错误保留旧分支。先在未改产品上运行新的正确数据契约，记录实际失败，再修实现重跑同一检查；fixture/mock仅作局部契约。

07-panel同步精简多次比较的可用性原因。预计utility、纯数据测试、07-panel、本spec、三个索引、证据README/ZIP共九文件。类型/Node构建、i18n（internationalization，国际化）/renderer边界、docs与架构按相关检查执行，不全量bun test、不运行UI自动化。根bunfig加载test-preload.ts，沿现setupTestRuntime隔离与正常cleanup，不能猜package内preload路径。

## 实际验收与保护

新的隔离生产dev/ui候选使用完整当前Node静态UI，复制实际join并逐资源HTTP（Hypertext Transfer Protocol，超文本传输协议）200/完整bytes；成对复制auth/models且分别验证凭据usable、精确Sol目录投影/实际请求模型/全部流式，次数不限。仅普通原JSON（JavaScript Object Notation，JavaScript对象表示法）12条三站点输入；本人第一Send创建三站点CSV，独立保存和核对后第二真实Send原三份全部更新已核对。不创建/运行程序、Bash、联网、Task/Mission或独立agent。原成熟业务checker逐条核对身份/站点/分文件原顺序/三字段/准确状态、两自然stop、六实际修改及四正式/本人下载原件全bytes。

UI只能真实原生交互/截图本人查看。首轮单次真实计数正常；第二自然完成后在尚未打开原Tool时本人捕获具体deferred原因，不能先点Review把失败状态掩盖。随后实际键盘/鼠标打开原件，各三文件加载为原跨请求原因及各两比较/+4/-4，中英文说明/完整文件名/日期数字跟随语言，恢复中文。记录真实操作及截图，不用DOM、文本断言、typecheck或模型自述代替视觉。若某模型输出未达到精简阈值，须依据真实规范投影确认，并继续真实任务形成目标链，不合成Part或降低投影预算来造通过。

所有交互后observer原exec join0→health200→正常stop→原runtime join0→配对副本退役→唯一完整消息/92全表/全文件目录/2Git4trace冻结。新只读保护链验证前批234完整消息及本批来源、全部原件，不重开/改写/重冻旧源。公开证据仅白名单并扫实际凭据零命中；五共享索引只stage HEAD加本批追加，保留原178状态。fresh fetch/merge、完整待推集合审阅、正常hook推送及独立三端一致0/0后继续。当前未知为正确契约基线失败数量、具体候选工具/精简阈值与读取前后实图，待实测记录。

## 实施与聚焦检查

正确契约先于产品修改运行：5941d2实际1，22通过/4失败/55断言，四失败恰为创建/更新×同批/跨批的deferred期望，实际分别unsupported_lifecycle或missing_endpoints。原失败全文保留。随后仅在原多次归并循环增加现有deferred原态检查（九行差异），07-panel八行同步；没有改变单次计数或原完整因果判断。c5107d实际0，26通过/73断言。Node Prettier仅整理本次最后参数化测试区间后，07588e实际0，两纯数据文件合计39通过/103断言。类型42037→4d0606、Node构建13101→b1d6df、i18n14c574、renderer aa3a77、docs44a541、architecture578450均实际0。

41d217完整446文件/32242197B复制先完成，再启动唯一候选runtime原exec85110/P39668，独立根qiiVHx/runner-39668-iSpZfb，正式63809/ui。精确Sol配对预检ses_hm7djpKJExOz1VCONXG2：凭据usable、目标目录projected、实际gpt-6.1-sol流式。3ae3e4逐446资源正式HTTP200及全bytes一致。observer原exec97315/P25476/0e4787持续记录正式global/event HTTP200；上下文输出压缩后从本chat原始工具返回只读恢复该exec身份，没有重启或伪造join。原生独立页241808777第一Send已受理为真实Work ses_hkQMc00Ldta07rwU3wgn/prj_hnGeQ1U2aN6NyDV53JwY，4e37fe正式读取确认，尚在执行。

首组实际完成两轮，首轮1分20秒、第二轮1分26秒。de40cf先独立保存三份初始文件，所有12条ID/站点/顺序/初始状态正确；e27396实际0，最终三份及六原修改端点、两不同真实输入、两自然stop、四正式原件与四本人下载全bytes正确。本人九张原生截图看到+15/-0单次计数，以及未打开Review之前正确changed_input_batch；Return打开北门仓正确两次比较，最后+4/-4。全部结果为逐文件Write（1822/1870/1860B）和Edit，未达到4096B精简阈值，因此仅算完整小结果回归，不冒充deferred目标通过。30精确Sol流全200 EOF，observer97315→55bf62实际0/3002事件72状态，932af0 health200后正常stop，runtime85110→2de927实际0；配对副本退役/原auth和models全bytes保持。7ee408记录实际join，54fa4b唯一冻结28+2完整生产消息。仅关闭自有页241808777，Gmail原页保持。

补充方案在启动前明确：继续相同当前代码、相同446资源，以新的隔离服务和普通12条原输入重做两轮；第一真实需求明确使用一次现有apply_patch创建三个CSV，第二真实需求照旧定点更新。目的是实际覆盖多文件原件精简阈值，不注入或构造Tool态、不改预算或产品流程、不复制旧CSV/消息/数据库。46d96a已完成supplement静态UI完整复制，尚未启动；归档/只读来源保护扩展为小结果与补充两组，同一九文件提交。

## 补充真实路径结果

runtime原exec6455/P36284，独立根5lorwo/runner-36284-JYSWPN，63275/ui，配对预检ses_hICYtjEDWtcyvqKdzJVy精确Sol流式凭据/目录分别通过；639e5d逐446正式资源200/完整32242197B。observer原13720/P38148/85738a HTTP200，自有页241808785；4b0458正式读取Work ses_hjZ2jUuQibmufmWBHi4y/prj_hV0I5dPhWSDpGjWd9g8h。第一次自然1分7秒，2fd97d先保存原三份全部12条准确，真实输入msg_191027bf-3964-48e5-9517-6a032326f16b，stop msg_g0VcvYo4Y00mJBOSoOCt/1796470921245。实际一次apply_patch prt_g0VcvYeZH00OYcCQSv2M状态7000B；5afd34从真实session conversation hydrate（会话补水）接口读取精简标记和三个原fileIndex/path/行数观察，再走正式单Part reader验证完整不可变state/output长度及协议完整性均正确。未对可变源码进行摘要验收。

第二次真实Send在初始数据检查后，1分22秒自然stop msg_g0VcvZLls00yjqDsCpLH/1796471051308。尚未打开任何原Tool或Review时，本人中文实图三行准确显示“展开原始工具结果以加载已记录的修改”；通过真实Settings切英文后仍为对应deferred原因。英文单行详情沿用现有省略规则，完整无障碍标签可读；没有宣称整段英文视觉全文展示。Return打开北门仓后原reader补齐，同一摘要三文件全部转为changed_input_batch、Review准确显示两个比较及最近+4/-4；Space打开南门仓、click打开CAFÉ-Ω，各原四ID与状态差异正确。用户/模型原文及真实文件身份保持，产品控件/原因/时间数字随语言；四英文只读原件查看下载，恢复中文/跟随系统主题，滚动到底部实图确认三个完整摘要文件名与中文跨请求原因。共13张目标截图本人逐张查看；南门仓/CAFÉ选中截图证明右侧比较，最终底部对齐截图证明三个摘要身份，不以被底部遮盖的中间图冒充完整摘要。

e35d21实际0：两真实用户输入/两自然stop、首尾三份各4条、原JSON1857B、六真实文件修改及连续端点、不同accepted-input身份、四正式原件/四原生下载全bytes正确；最终CSV170/178/178B。原生下载JSON实际“装箱原始记录 (7).json”，三CSV各(3)后缀，内容保持；小结果组同样四份准确。两组无Bash/Task/Mission/agent委派或Tool错误，58次精确Sol物理流均200 EOF，52逻辑done/零重试。

observer13720→75b689实际0/2858事件66状态，72f53c health200后正常stop，runtime6455→e3a023实际0，681fc5记录原join；配对副本退役/原auth及models全bytes保持。5fee4a唯一冻结26+2完整生产消息，9295da唯一92全表/96文件272195B/两Git四trace冻结。首组2be533同92表96文件272155B/两Git四trace/30完整消息。两自有页关闭后仅原Gmail页保留，未操作用户其他应用。待全来源只读保护、最终文档、公开归档凭据扫描与九文件提交推送收敛。

来源保护原exec75726→3daf6c实际0：前234+本30+28共292条完整生产消息逐条一致；每源全92表所有行、完整文件bytes与目录、各两Git四trace、所有此前/本次原生下载全保持，只读链实际通过。没有重开旧服务或重冻旧来源。39d353确认五共享索引原始用户全文bytes及本批单项追加完全一致；原171删除保持。

最终文档7e73cd实际0；880c93公开归档149成员/4363863原bytes/3299605 ZIP bytes，逐成员原件一致、实际凭据扫描零命中。781731仅九文件暂存：原utility九行差异、纯数据参数化测试、07-panel、三索引仅HEAD加本批两行、本spec、证据README及ZIP；原用户共享索引全文保持。范围203新增/81删除，测试旧22项保持，仅原末尾案例扩展，未新增UI自动化。将按已授权当前分支fresh上游merge、完整待推集合审阅及正常hook推送，具体真实远端结果在下一批Recall记录，不预先宣称已推送。
