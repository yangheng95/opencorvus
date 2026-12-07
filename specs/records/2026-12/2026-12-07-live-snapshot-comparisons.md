# 历史比较实时更新与重连读取

## Recall

用户要求持续按批迭代直到明确停止；本人独立，不用子agent、线程、branch或worktree。每批先根因与影响落盘，再有证据修复、真实开发/ui桌面交互与本人原图、聚焦正向测试、精确GPT-6.1 Sol流式任务、范围提交/fresh fetch普通merge/完整pending审查/正常push。用户最新「不限制模型请求」替代32次上限；现有auth.json与完整models.json成对使用获授权，内容不进prompt/log/spec/提交。保留171原删除、五原脏索引和三未跟踪目录；前批用户release spec现clean，不重新制造改动。无UI自动化/源码文案/DOM/组件/快照/像素/几何断言，不以构建代视觉。恢复先读本Recall，绝不重开/初始化/重冻旧来源。

前批a71389e38d57175096eb094b12851cdde1b57fe5已正常推送，0/0且实际ls-remote一致。真实任务命令生成三个CSV，而摘要一条工具编辑是调查线索，不先判为丢记录。只读检查确认原step-start/finish没有snapshot；config默认关闭，属于既定配置，不是凭据或生成故障。旧1319完整消息/所有原表行、文件、Git、trace只读保护，不能重跑旧真实任务或重新冻结。

已读：当前07-panel的File comparison evidence（独立Tool/保存Session/Build来源、record计数及不可由当前磁盘伪造历史）、05-config单一配置面、02-data持久数据；11-25-saved-session-review-proves-snapshot-comparisons（真实Git分类/版本2自动迁移与旧unknown合同）；snapshot/index.ts track/trackRequired/patch/restore/revert，session/processor prepareStep/start-step/finish-step和SessionSummary全部当前读写/computeDiff，正式session.diff路由与CLI debug snapshot，overlay diff.ts。全仓查Snapshot.restore/revert、/undo、unrevert、调用/配置和当前架构；生产公开路由没有undo入口，只有config说明仍提/undo，restore/revert当前只有内部定义。无依据新建撤销功能或清除底层primitive；本批只核实现有比较。已读benchmark-debug-template和computer-use技能；沿原skill流程但用户禁止子agent优先。

## 起始观察、根因与影响

1. 已证实的说明缺陷：config snapshot描述承诺/undo，但全生产定义/调用及正式路由搜索仅命中此描述；当前能力是默认关闭的step前后树与patch证据、SessionSummary历史比较。旧说明沿历史术语保留，未跟随入口演进。范围是schema对配置使用者的说明；需在本批后续实际比较核定后更正为当前精确能力，不更改默认值、权限或添加新入口。不扩大为删除尚未调查完的底层restore/revert。
2. 未证实的运行缺陷：上一批命令产物未出现在独立工具编辑记录，因snapshot默认false不能判断摘要漏掉本应保存的Session比较。现唯一流：prepareStep Snapshot.track→step-start；finish-step同一prepared snapshot产patch及新step-finish；SessionSummary从最早start到最新finish调用Snapshot.diffFull→版本2保存→现正式conversation/diff→原savedSessionChangeGroups→Review。当前文件与原Tool比较保持各自身份，不将重叠行数相加。需要新正常source启用原配置并真实运行后观察，禁止提前改此流。
3. 公共契约/数据：现snapshot配置为既有单一Config.get boolean；本批通过自有OPENCORVUS_CONFIG_CONTENT设置true，仍正常recovered server与/ui，不起独立Vite。无schema/迁移/SDK/API/模型工具/权限/版本变更预设；如果真实证据需要变更先补完整方案与全部调用/数据/测试/文档/交付/风险。不做模型行为host gate或并行事实源。
4. 测试及风险：当前所读路径没有找到UI自动化文件，本批不新增或运行。纯配置说明只需正式文档生成/检查；若有非UI逻辑修复则必须聚焦正向真实生产checker。未知为多工具步骤结束后的比较范围、历史只读预览与当前文件的分离、可视摘要记录来源；本人真实页面逐项检查。屏幕阅读器语音、移动端、所有并发不在桌面本批验收范围。没有调度/队列/恢复/终态异常证据；若发现立即按共享机制横审全部入口/Task-Mission-Session occurrence/正常终态/重试重启/串并行/多项目。

## 实施前验收定义

新隔离项目输入opening.csv三库存（10、20、-5）和movements.csv九条交错移动，含0、负数、中文、café Straße、逗号/嵌入换行/emoji；初始out/余额.csv为旧余额、out/结账说明.md为旧说明。通过真实composer Send要求模型实现并执行reconcile_stock.py，保持输入、生成规范CSV与Markdown，返回自然事实和实际Table/Code。期望每项movement为1、-4、1，closing为11、16、-4，总计23；全部九记录/三库存参与，CLI退出0、stdout JSON、真实文件完整回读。新增程序和两个更新文件的真实树比较均可由原始端点验证。

只通过API创建空Work，任务必须CUA原生Send。成对复制已有auth+完整catalog到新自有home；启动前分别确认凭据可用、模型投影、实际gpt-6.1-sol流式。默认180秒无活动超时，从真实最新读活动计；不设总请求上限，不从进程启动计时。复用前批已交付a713前端正式Node产物，但绝不重开前批后端/消息。新runtime/observer保留原句柄、正常结束和join0；原有十页不动，仅新hidden IAB。

本人实页检查：任务自然结束后全部修改记录/来源/确切比较；程序Tool与Session重复路径分别可辨，命令改写的两个out文件应按实际savedSession证据呈现；选择余额CSV与说明完整before/after、当前文件入口；Find/version reader与返回；通过真实编辑器对新自有out/结账说明.md追加明显当前磁盘标记并保存，再回历史比较应仍保持原任务结尾不可变端点。该有意文件编辑仅发生在本批新自有项目并预先记录范围，不能伪造历史记录。中英切换/桌面截图本人看原图；必要的导出比完整bytes。若现功能全部满足，不为制造改动改数据流；说明缺陷可独立更正，继续下一批真实问题。

起始产品未修改。后续必须记录实际失败/原图/精确RCA后才实施运行逻辑。结束前一次冻结新完整消息/全表/文件/Git/trace，旧1319只读保护；更新三个spec索引本任务一行，docs:check。范围提交/fresh upstream普通merge/完整pending审查/正常push/实际远端后继续。

## 配置说明定案（修改前）

48c193/0全仓精确字符串搜索确认只有三个当前来源/生成投影：config.ts:1515、packages/sdk/openapi.json:2656、packages/sdk/js/src/gen/types.gen.ts:849。config.ts为唯一编写来源，后两者必须通过当前SDK正式build生成，禁止手工双写。SessionSummary公开读取为同会话历史区间，工具与已保存会话比较各自保留事实身份；当前不依据可选messageID参数扩展新行为。新的说明采用“Capture file snapshots for saved session comparisons and patch evidence. Disabled unless set to true.”，准确描述track()的显式true条件、现两个实际消费者与默认状态。布尔schema、所有调用/数据/事件/SDK类型形状/权限/存量数据均保持，只有正式生成注释/描述投影更新；无版本或迁移。既有restore/revert未充分审计且非本批删除范围，保留并明确不承诺UI撤销。新源原15365/P26652/54825已ready，原85298/P42372事件观察200；前端来自前批正式Node1448/eb6680，5012fd/0所有HTTP资源全bytes一致，d1fc7b/0仅创建空Work；本人tab128原生Send一次，01/02/03原PNG均已查看。新业务仍执行，不把预检或静态核对称端到端通过。

## 真实失败、边界更正与实施前完整根因

原任务自然结束：18条本轮消息，程序108行，实际命令退出0；所有九移动/三期初/两零移动/C3负余额/合计23由真实命令与独立CLI回读核对。最初checker把out两个产物也列为快照必有路径，93864a内实际checker退出1；尾随PowerShell只读命令的退出0不能覆盖该失败。d66c8e精读Snapshot.BASELINE_EXCLUDE确认out/是既定排除，syncExclude按baseline→用户规则组合；初始项目tracked并不等于新隔离快照索引已有该条目。故原验收对out比较的假设无效，必须显式删除并保留实际文件/CLI行为验收，不修改排除规则去迎合这个假设。不判定为运行数据丢失，不改变快照范围政策。候选使用正常可纳入的「交付 核对」目录重新实际生成，不能补写原历史树或重冻旧源。

真实UI缺陷另有完整独立证据：本人128原生Send→自然Idle，05截图仍仅两条（Tool edits、Affected paths）；e526c5确认公开conversation board.kind=session、status=idle，正式diff有程序完整text比较，事件观察已收到18个原session.diff。本人另开129同一URL正常读取，06截图在相同原任务显示三条，第三条为Saved comparison及同一sessionID。两个页面没有发第二任务。后端已保存比较而已打开页未更新，不能归因模型行为或文件生成。当前原始SSE/公开响应/05、06原PNG均保留；标题只是线索，不作根因。

定义/调用与旧路径未根治原因：events.ts routeSSEEvent处理消息及session.updated后，session.diff仅在event-policy.TREE_WRITER_NOOP_TYPES和ROUTER_CONSUMED_NOOP_TYPES，消息writer正确不合成卡片，但router也直接消费，board.changes仍为初次hydrate数组。currentChangeGroups唯读board.changes→savedSessionChangeGroups，Review及对话摘要共同过期；重新hydrate正常取得SessionSummary.diff，所以前述11-25真实保存/旧新分类修复只验收重新读取，未连接live控制流。7b845a git blame证明该router条目来自当前Git历史基线65d0bfc98，不臆造未保留的更早事故。

横向审计：全部生产入口只有selected SSE的sse.ts→routeSSEEvent；源kind task/session均用captureApiAuthority、streamGeneration及handle/owns守卫，切项目/连接/选择退休旧回调。Session source包括Chat/Work/Mission，session stream服务器以projectID和sessionTreeIDs限制整树；root board只展示自己的保存比较，child事件不能改root；Task仍使用Build/Tool事实而非伪造session board。公开hydrate的session board始终读同一SessionSummary；失败/中止后的已完成比较也通过同一真实发布事件，不能仅等Idle或猜完成触发。重连审计发现session.connected只补transcript/interactions，reconnectEvents原来只补execution/error，漏掉已持久session.diff，所以单修live仍漏断线期更新。这是共享会话比较投影的两个遗漏，不是Engine调度/队列/唤醒/发生轮次执行故障；Task/Mission/Session正常/终态、串并行、多项目与恢复的投影所有者已核定，不更改调度器或生命周期。session.diff已在SessionProtocolEventType和session-mirror、conversation transport project合同，ProtocolStore.latestSessionEvent按sessionID/type给原事件；不新增协议。

唯一方案：前端从现event.properties或event.payload取得同一公开diff完整值，要求真实sessionID/string与diff/array完整，然后仅在当前selectedSource.kind=session且id、board.kind=session和board.sessionID都等于事件root时设置既有board.changes。同步无异步新队列/缓存/计时器/请求，不重载会话、不清消息、不合成消息。该事件从router-noop名单删除，消息writer-noop仍有用途并保留；按现事件处理advance/mark消费游标。后端在同一session SSE现reconnectEvents中加入selected root的原latest session.diff，与已有execution/error一起通过原receiveProtocolEvent、seen ID和订阅缓冲发送；不生成新事件/虚构payload，不补child保存比较到root。订阅先于latest读取，buffer已有同ID则原路径去重，事件原ID/时间/正文保留。无SDK形状/数据库/迁移/模型工具/提示词/权限/版本变化。接口说明生成三差异已由原8426→671c8f/0核定；2个真实Git/迁移正向测试7expect已通过原87871→794344/0，不代视觉。

实施/验收范围：产品events.ts、event-policy.ts、session route及07-panel，原配置三生成说明。新增一个非UI服务器正向checker测试现真实HTTP SSE：原最新diff连接补回、订阅缓冲中新diff身份、root所属与原完整端点；不运行或新增UI自动化。已读overlay event-policy.test仅是纯事件归属值，无DOM/组件/源码文案/截图，不作为视觉资格也不为本批添加镜像断言。候选正式Node/typecheck/文档辅助；新自有正常runtime加载改后后端和候选前端，成对凭据预检后仅空Work、本人实际Send第二个真实任务，用首轮实际完整程序/原输入按新目录运行并验证（只复用文件，绝不复制消息/DB）。初次页面直到自然结束不重载不重选，Saved comparison应随原事件出现；后续原生读取/Find/当前文件手动追加明确标记并Save后，历史端点仍等于原任务结束时全文。中文/英文/原下载本人原图。原首轮源先正常退役一次冻结，候选另一次；全部旧1319只读保护。遇新异常先补RCA，不能把候选已通过写成既成事实。

## 重连方案纠正（再次实施前）

88cab4/1为原服务器正向checker缺重连diff；第一次候选原78616→fe20a0/1仍失败。519af0继续精读session-mirror:448，确认非Task session.diff通过dispatchEphemeral发送，真实持久权威是SessionSummary文件；此前仅凭latestSessionEvent API及session.diff类型存在就推断它持久化是错误的，现明确撤回。不能为绕过失败把非Task事件新增第二持久源；删除刚加入且无作用的latestSessionEvent读取。新测试hook回调运行在streamGlobalSSE的脱离Instance上下文，首次候选buffered测试的publish返回明确stored:false/No context found for instance，这是checker上下文故障，应改用现Instance.provideProjectIdentity在原项目身份内发布并重跑原验收，不修改生产上下文绕行。

最终唯一重连方案改为扩充已有SessionConversationConnectionSnapshot.required changes，直接由同一SessionSummary.diff读原完整数组。读取放在现afterConversationSnapshotRead hook之前，已先订阅后读，原buffer承接之后真实session.diff；不新建事件或兼容缺字段。engine/model schema、正式SDK/OpenAPI、已有纯传输数据夹具同步当前必需字段；前端mergeSessionConnectionSnapshot在原批处理准备阶段requireArray验证，再只对当前同root session board设置changes，正文/交互继续既有完整快照。live handler仍用真实事件直接替换同一board.changes，所有源入口共享，不触及Task Build权威。只改当前快照契约，无持久格式/迁移；旧进程不是第二支持协议，发布整包同版。SideChat只读自己的现快照传输，原root身份与目录/authority拥有者不变。非UI checker改为验证connected快照实际保存比较、buffered新值原事件身份（为真实临时ID，不查不存在的durable event）、随后live完整值；两个原失败如实保留。必须完成全调用/夹具搜索、正式生成与聚焦正向检查后再候选真实页面；当前没有声称修复通过。

07e0e9原11259候选检查再暴露生产读取同样位于streamGlobalSSE的无Instance作用域，48fb27真实stack为SessionSummary.diffPath→Instance.directory。Server原sessionConversationTailProjection自身使用显式session/project事实，可在此全局scope读取；SessionSummary需要目录身份，不能照抄调用位置。继续沿已捕获请求directory，用现Instance.provideProjectIdentity仅包裹这次同项目比较读取，不把整个长连接置入执行Instance、不增加旁路读者/全局作用域/第二持久源。测试hook已显式同项目身份。该修正为必要的当前数据流所有权，不是凭据/模型故障；此前失败全部保留，修后原checker必须重跑。

## 当前正式检查、基线退役与候选启动

修后原81016→98dc2c/0：真实服务器连接已有比较、连接读取后订阅缓冲新增比较及随后live更新两case/16expect。原75820→703dc7/0：当前connection schema分类/明确错误契约/两项目各自child消息原HTTP流三case/3expect通过；无UI测试。engine/model用纯snapshot/types.FileDiff作为required changes唯一公开定义，server在已捕获请求directory的ProjectIdentity内读原SessionSummary，frontend merge要求真实changes数组并和live handler同步只改同root board.changes；旧无作用latest事件读取已删。现共享stream持有的authority/generation/handle与本地root匹配同时约束多项目与选择边界，没有新兼容路径或异步队列。

官方SDK原10358→3780cf/0；scope仅当前OpenAPI/types所需必需字段与配置说明。候选archive基于a713，只复制当前三个UI源（events、event-policy、conversation），官方SDK dist进入archive；原22173→9e97bc/0准备、Node原30092→356858/0、types原63339→4b9b32/0。current-api-documents-result.json确认正式文档生成退出0，没有额外web差异。后续docs:check仍须在最终spec后再跑。

03f578/0修正out排除假设后的全部原输入/三输出/独立CLI/实际saved程序比较通过。最初publication helper读取了任务执行中的15消息旧快照而没有两发布，5ae69e/1；9d5888刷新真实18消息后3db616/0生产canonicalizer、两原Tool输入/Part所属/完整GET一致。native helper把code@1.source误写为code字段，c400d0/1；实际公开payload键核对后，14a61a/0改用source，完整4026B=实际程序=用户Downloads原生下载=capture。只修临时checker，没有改发布物或任务消息。07只是offscreen heading点击后未滚到表格，08只有表格标题；09才完整三行/三余额/UTF8名称，10原生源码工具栏。01–10十原PNG本人均查看，05/06为核心实时2条/重开3条对照。仅自有128/129关闭，原十页未动。

基线observer原85298→04488b/0，28ebec健康200后source原15365→1591fd/0。20精确Sol200EOF、18逻辑done，成对副本退休且原auth/models完整bytes保持。d09ac3/0只冻一次生产pre2+main18=20完整消息，8e6a44/0只冻一次92表/146文件32647623B/2Git/4trace；绝不重开基线。旧1319保护待本批两源结束后完整只读验证。

候选是全新source原52312/P21532/51048，自有home/proj，paired preflight分别可用/完整投影/实际gpt-6.1-sol流式；811906/0全HTTP资源等正式Node产物、284f40/0仅空Work。新seed复用原完整程序、原两输入和原两交付文件，不复制任何DB/消息；本人tab130原生Send一次，请实际命令生成「交付 核对」两新文件，不改程序/原输入/out、无新脚本/发布卡。01准备、02真实Send、03原Review空状态本人看原图；此后直到自然任务结束不刷新/重选/重开，以证明live数据链路。当前候选业务仍运行，不能提前称视觉修复通过；待原文件checker/Find与current Save分离/中英/原下载、退休与全保护、范围提交推送。

## 候选真实结果、当前文件分离与最终检查

同一tab130未刷新/重选/重开，04仍Running时原Review从空状态自然出现四条（两个Affected paths与两个Saved comparison），05本人选真实新增CSV比较，完整四行/3个余额11、16、-4及4/0行数正确；06原Find in version text真实查询café Straße并高亮原内容。07自然Idle后选原Markdown保存比较，返回Find操作的焦点正确。1886b9/0全部原seed五文件完整bytes、三余额/九记录/两零移动/23、独立CLI0、两个真实保存text新增比较完整端点通过；653230正式API/当前board/11个原diff事件一致，11条本轮自然消息完成，无合成消息或新Tool文件。

08仅为当前文件加载中，不充当稳定阅读证据；09当前Source clean看见完整15行报告。10通过实际键盘在「交付 核对/结账说明.md」末尾新增CURRENT_DISK_ONLY_20261207，仅当前新项目自有文件，原Save真实提交，11稳定clean/原生Download后当前806B。12历史完整版本reader只见上半部，不称整份正文；13真实Find到“全部余额合计”并Enter，显示原末尾4–15行含三余额与23，与12合起来本人读全原15行776B。14中文全界面、两个来源、四记录/两个新增/两个类型未定、原文文件名/会话身份和日期数字正确；最后中文/跟随系统/标准100%，只关闭自有130，不操作原十页。共基线10张/候选14张原PNG本人看过，未新增或运行UI自动化。

15b169/1最初手工追加checker错用LF；53b678读完整原始文件证明原776B有15个CRLF且完整前缀保留，新增仅两个CRLF与24字符标记。当前07-panel已有明确“新边界使用原文件首个分隔符”契约，改checker为唯一精确CRLF期望，没有接受多种结果或重算摘要门槛。b70fcc/0重跑：当前806B=原776B+精确CRLF追加=本机原生下载/capture；保存的两原端点完整相等，真实当前服务器新HTTP SSE的required changes也等同原完整比较，原输入/程序/旧out五文件全部保持。无文件编辑器或换行逻辑改动，未假报新缺陷。

候选observer原57637→c6fb2c/0，9e2703健康200后source原52312→d6a77b/0。13精确Sol200EOF、11逻辑done，无失败/中止/重试；成对副本退休，源auth/models原bytes保持。86421e只冻一次pre2+main11=13完整消息，3b1b21只冻一次92表/142文件333588B/2Git4trace；两源合计33精确Sol流、29逻辑done、33完整消息。未重新打开任何已冻源。

完整现服务器connection文件原51374→bce5f2/0通过13case/47expect，覆盖不可用模型冷读、两轮输入、长期断连、cutover、更新缓冲及两项目child隔离；新增2case16expect、保存Git/迁移2case7expect此前均已通过。不是全仓bun test；旧fixture改动仅补当前required字段，SideChat纯传输fixture无DOM/组件/浏览器，不作为视觉资格。SDK/Node/types/正式文档检查均仅辅助。

8268bf发现工作区另有四份样式并行修改（conversation、mission-board、settings、workspace），本批从未编辑它们。已另保存其完整raw工作副本/diff用于交付保护，明确排除本次提交；原171删除/五脏索引/三个未跟踪目录仍保留。候选前端来自已声明a713+本批三UI源，不能把该并行CSS变化冒充本批已经验收或授权的代码。完整旧1319+本批33原件保护原99809仍在只读执行，待真实join后写结果；范围提交、fresh upstream merge/全待推审查/正常push仍未完成。

## 封存与交付范围

完整只读保护原99809→b69d44/0：旧1319+本批33=1352完整生产消息、所有原表行/文件完整bytes/目录/Git/trace及两原生下载保持；33实际精确Sol HTTP200EOF，29逻辑done。无旧源重开/初始化/重复冻结。当前真实任务与范围验收已完成，保留屏幕阅读器语音、移动端、真实Mission/Task模型任务及任意断网时序未额外验证的边界；实际shared root/项目隔离及断连边界由当前17个服务器/Git正向case和本人Work实页覆盖，不扩大声称所有用例通过。

产品范围为当前配置说明与正式生成、连接快照required changes、同项目读取和同root UI投影、必需字段的现纯传输fixture及新增服务器正向checker；当前07-panel同步。无数据库/持久格式/版本变化，无Release/tag/PR。暂存只含本记录、证据包、以上当前实现及三个索引单链接；原171删除/五脏索引/四新增并行CSS/三未跟踪目录保持。原最终docs/architecture检查、18文件范围commit、fresh fetch普通merge/全pending审查/正常push及独立实际远端核对由后续工具回执确认；不能仅凭本规格标题或自述宣称push完成。

最终docs:check 5e22a5/0、check:architecture-index 6c5b94/0通过。交付配置明确18文件，其中12个当前实现/纯传输fixture/契约/架构文件，另外本记录、证据README/ZIP和三个索引单链接；没有并行CSS改动。正常提交与上游同步/推送以实际Git原句柄与远端核对为准，证据包不包含秘密数据或私有原始DB/消息/事件流/全模型目录。
