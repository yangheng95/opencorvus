# 原件表格操作栏整合

## Recall

用户要求本人持续迭代到明确停止，不用子agent/委托/新聊天/分支/工作树。现有成对凭据与完整模型目录、准确openai/gpt-6.1-sol流式调用不限请求已授权。先相关代码/当前架构/历史/根因影响与最终方案落盘，再真实修复；UI禁止任何源码/DOM（Document Object Model，文档对象模型）/组件/快照/Playwright自动化测试、截图基线及像素断言，只能本人实际桌面交互和逐张截图复核。非UI契约有聚焦正向测试。清晰scope commit、新fetch/普通upstream merge/全pending审查/正常hooks push原exec实际0/独立remote0/0/index空/user原bytes/Git ZIP原成员验证，然后下一批，无版本/Release/tag/PR。

前批ca46e06c6cb3c9fbba54537bf81f95239ac32e0b已交付规范附件声明字符集Read：现util唯一textEncoding策略BOM→charset→UTF8，Read文本页传original.mime，原byte准入/UTF16 padding与错误offset/全尾验证和mutationUTF8保持。产品4/正向测试3/架构2/spec1/indices3/artifact5=18文件；122positive688断言（依赖20dae84后原72778/899232整体0，util a089e8 0），三types/独占Node15784/4fb30b 51.17秒实际0、docs/架构354ops26groups20docs、最终实际served完整index6assets2catalog逐bytes通过。真实419基线普通Read UTF8错误、420最终14自然消息/12工具全completed，5行6字段原字符串10/5695精确，7合格最终/3基线图逐张看，原310B与Copy319B/7CRLF区分。

419原14040/36a243、420原55697/677e70实际0，共29准确Sol流200/EOF/settled/drain/pairedcredentialcleanup。本人页714/718均关、两inventory无，无open CUA activity/takeover。Chrome3绑定charsetBrowser/charsetFs有效但charsetFinalTab718已退役；新页需先nameSession。下一run421只source已退出420，保留原exec直至正常退役join；传前批独占final-ui，不另起Vite/不碰用户服务。

正常push原51813/0e4423实际0、secret0，Everything up-to-date，因为并发授权peer已经把本批和其fbcd4cc42十文件发布证据commit推到remote。新fetch/普通merge64e2e8实际0，完整pending[]；曾逐文件审fbcd10文档，GitHub实际API f2ba6c确认新46741824793成功source20dae、旧46738487493失败source257213；不接管发布。独立原96737/287081实际0：remote/upstream/HEADca46、0/0/index空、67原ZIP成员7587348B/ZIP3119694B和两JPG Git全bytes、65完整生产MessageStore快照+原空会话/132记忆/106下载/143canonical/10本批公共文件及两Git保持。旧任务不追加/重freeze。

用户状态本批开始178，前批180→178两行由并发授权发布commit收敛；另外pre-stage临时.module-topology-u7R0mx由并发正常hook自己的mkdtemp/finally清理，精确例外有代码ed8270/原差异517a4e，不扩成任意路径忽略。三个indices仅HEAD+自身link入index，用户live原bytes和OctNov保持；本批已保存初始HEAD/status/index空和五完整原索引。版本0.1.58/schema15/Bun1.4.3/Node25.7/OfficeCLI1.0.158。并发发布进程/窗口/dirty文件一律保留。

恢复后先读Recall，CUA恢复cua.rewriteDocumentation；截图后fullAX再索引动作，等待实际稳定帧，不把transition算合格。Clipboard marker→动作→观察完成→读完整payload，首次动作不等于成功；native Download一次后核对实际新文件/mtime/原bytes。原exec/push句柄必须join实际0，依赖动作前检查actual exit，不以最后一命令0掩盖中间失败。输出有界，先rg --files返回真实路径再读，勿重复猜路径/输出整份长历史或private payload。

## 排除的线索与已读资料

420桌面Markdown新增后再修订显示行数未知。已读07-panel File comparison evidence与specs/records/2026-11/2026-11-30-created-file-review.md，生产reducer明确unsupported_lifecycle且该说明此前已补；原两ApplyPatch完整端点和43行新增、最终1/1原修订均真实存在。这是有意保留原比较的当前合同，不相加计数，不为未知造bug，也不修改它。

表格长编号精度线索已核对07-panel4237附近及services/delimited-text-table.ts：D3保留字符串，decimal.js精确compare，非decimal用当前locale Collator。没有把编号转成Number的证据，不修已有正确实现；最终人工仍复核升降序与原下载。

已读TableArtifact完整表头/row model/搜索/排序/分页、FilePreviewArtifact、ResourceTextPreview实际reader和所有四生产调用（AttachmentPreview/FilePart/ZipPreview/FilePreviewArtifact）、ConversationArtifactInspector和InteractiveArtifactPart直接Table调用、ArtifactFrame完整actions/workspace/body，artifact-export规范file source分支与当前07-panel共享reader/CSV/TSV合同，11月27日CSV阅读/精度记录的现设计。检索组件路径没有发现UI自动化测试，不新增/运行。旧月份记录只读，不修改。

## 现象、根因与影响（实施前）

前批本人实际run420-table-filter-multiline-zh.jpg显示：外层“文件/声明字符集CSV原件阅读卡”标题和Copy/Download/Expand，切Table后再次出现“表格/同标题”及另一套Copy/Download/Expand，再是搜索/六列/分页。是真实页面的嵌套卡，不能只按源码判视觉。现需421再在同一真实产物只读确认当前目标截图后实施；不追加已冻结420消息。

直接控制流：FilePreviewArtifact始终由ArtifactFrame拥有真实file-preview源/原CopyDownload/展开；内部ResourceTextPreview切表格时调用始终带ArtifactFrame的TableArtifact，导致两个独立frame/action/workspace owner。旧路径复用Table的成熟分页排序，但同时复用其独立卡外壳，没有表达宿主已经拥有操作栏。Table数据、首发mime、rawbytes、OriginalHref、canonical authority、stateKey和分页事实没有错误；只需要在已有外层卡场景提供同一表格正文。

全生产影响：TableArtifact直接table@1产物和ConversationArtifactInspector仍需完整frame；ResourceTextPreview用于附件弹窗/FilePart预览/ZIP成员的宿主没有同一外层ArtifactFrame，保留它们现有table frame/actions。只有FilePreviewArtifact明确使用嵌入表格正文，外层现有Copy/Download/Expand继续原canonical source。ResourceTextPreview其余Source/Find/Go/错误/重试/focus/默认Source不变。搜索/sort/过滤/页/状态key/locale/导出原件合同由同一原TanStack owner负责，不复制表格、不隐藏必要操作，不全局改ArtifactFrame。

公共接口影响仅内部组件可选embedded呈现模式，不是产品配置/API/持久格式；原调用默认完整frame。无工具/模型流程、Provider/schema15/数据迁移/版本/依赖/共享调度变动，终态/队列审计条件目前无异常证据。风险是嵌入后失去copy/download/展开，或改变body布局/状态/懒加载；以实际外层动作、Table/Source往返和独立table@1卡复验。附件弹窗等默认调用也要真实抽查。当前不宣称最终结果。

## 最终实施方案（先落盘，真实基线确认后才修改产品）

1. 本人421绑定前批独占UI、真实51852原会话只读/改成421当前服务URL，通过实际Table/Source和外层展开/两套controls截图确认。记录完整natural source/数据、保护65快照132memory106downloads143canonical，不复制/重freeze旧任务。
2. 在TableArtifact文件把现TanStack+toolbar+table+pagination正文保留为一个内部组件，外层TableArtifact按可选embedded选择原ArtifactFrame或正文；所有表格逻辑仅此一份。ResourceTextPreview透传可选embeddedTable，FilePreviewArtifact明确开启；其余调用默认完整frame。无新全局CSS/locale/导出机制或额外state。实施前保存精确三文件差异；如实际结构适合更简洁等价写法，先在本方案明确后再改，不能无分析扩范围。
3. 同步07-panel明确原件卡Table共用外层唯一操作栏，独立表格/非frame宿主仍有原controls。纯UI改动不新建/运行自动化测试；overlay类型、现renderer checker、Node完整独占outDir构建/实际served bytes、docs/architecture为辅助。没有新非UI行为合同。
4. 421正常stop/join0/准确流audit/paired cleanup后启动422绑定新独占UI。新自然Sol真实合成CSV任务从同310B声明编码原件交付完整业务核对、真实file-preview卡与独立table@1卡；不在prompt强制工具路由/私自补模型消息。本人实际Table完整五条/长编号升降序/多词多行筛选/清除/Source往返、唯一外层copy319B/download原310B/展开还原，独立table卡自身操作保留，附件弹窗抽查，英语并恢复中文。每图本人看、排除过渡帧；输出字段/原bytes/真实publisher持久payload和完整历史保护独立验证。新任务一次冻结，私有凭据/完整消息/DB等不入Git。
5. 安全artifact明确allowlist、原成员Git全bytes/合格两图，三索引仅自身line部分暂存、范围清晰commit、新fetch/普通merge/全pending审查/正常push原句柄实际0/独立远端0/0/index与原userbytes复核；本批任何文件修改都不得未提交结束。完成后继续下一批，不把验收记录当产品修复。

421原exec31205/pid19052，49361/ui，source已退出420，d71d79分别凭据usable/catalog projected/准确Solstreaming预检通过2流。本人新页241806722只读420原已冻结任务，行内和外层展开两张实际截图逐张查看，重复File/Table标题与两套Copy/Download/Expand均可见。实际五记录六字段正确，未归因数据错误。两图及baseline-desktop已落盘，页722已关闭并两inventory无。当前无CUA activity/takeover。此真实基线满足方案先验条件，以下才实施产品。具体实现为内部TableBody保留原TanStack正文/状态，TableArtifact用现Solid Show按可选embedded选正文或原Frame；ResourceTextPreview只透传embeddedTable，FilePreviewArtifact传true，其他三个预览宿主不传且直接独立Table默认Frame。无新CSS或状态。

当前实施3组件26insert/5delete及07-panel4行，只有TableBody/embedded呈现分支与唯一File宿主透传。原60279/f04d52 types与安全renderer公共全局合同实际0；该checker为公开全局赋值安全边界，不是UI行为/组件测试。docs/架构da59b8实际0。Node原68359/e11e31实际0，built in1m，独占final-ui446文件32151319B。421只读基线原31205/28d660退出0、2准确流audit700a45全200EOFsettled/drain/pairedcleanup；实际GET完整旧独占index6assets2catalog cead0e0，2图本人查看；页722已关两inventory无。

422原exec4107/pid39376正在服务，52585/ui，source实际退出421；f56524先分别credentials/catalog/准确Solstreaming预检，再完整GET新index11931B、main-DR-WjHhE.js2701678B/其它5资源/两catalog与独占Node产物全bytes相同，然后创建prj_hFA7hfnkqK6ThaWx0MdM/Gitdaa89453e339e64c23a70895c1671cadafe92953真实同310B声明编码上传及README2381B，无项目外答案。本人页241806726从真实项目按钮进入（最初仅directory参数URL违反现深链协议，页面正确提示不能打开；已按sidebar实际入口纠正，不把工具导航错误当产品bug），发送自然双卡业务请求，ses_hyJKzi5YOg2iL4YeCk6O实际已读README，页面明确openai/gpt-6.1-sol。仍在任务中，未截图最终结果/冻结/退役/提交。原4107必须保留至最后正常stop/join0。

当前无CUA activity/takeover；页726仍本人打开供后续验收，embeddedBrowser/embeddedFs/embeddedScratch/embeddedPrior/embeddedFinalTab/embeddedFinalProject和embeddedAx绑定有效，kernelreset先getBrowser3单调用，再nameSession/getTab726；压缩后先cua.rewriteDocumentation。不重复create项目/setup/check-final-served（one-shot目录已存在）；既有任务只读不再发prompt。后续尚需模型自然终态/完整字段和两真实publisher持久事实、原件卡唯一外层controls/源表往返/排序筛选copy/download/展开还原/独立表格卡/附件弹窗/英语恢复中文实际截图本人复核，必要发现问题先补根因spec再修。当前还未提交任何本批文件，最后必须13左右清晰scope commit/push/原join/独立全保护后才下一批。


## 最终真实验收与交付收敛

422自然任务14消息/1用户/12工具全部completed（Read7/publish2/Bash2/ApplyPatch1）、两Bash0，最后自然stop。普通Read原件七行、首发完整MIME/source/name/310B/asAttachment保持；两个实际message-owned card持久GET与各自发布payload相同。原件file-preview直接规范source，独立table五记录六原字符串、六列string与独立预期全相同。JSON752B、报告4032B，五条30字段/Decimal逐行/数量10/5695分、报告note按JSON语义完整解码均精确；README/fixtureGit未变，只新增两个指定公共输出。8922ec实际0一次冻结。首次f4a587本地复用checker漏改旧percent-encoded输出文件名，在冻结写入前失败；实际报告已正确链接本次“表格”文件。按真实本批名字修checker后重跑原checker，未改模型输出/重启任务/重freeze。独立a825b8实际0再验证实际业务/两卡/copy/raw/安全CSV合同。

本人2真实基线与8最终截图逐张看，无图自动断言。行内和外层展开均只留原File标题与一套Copy/Download/Expand；五记录六列与字段内换行可读。原件表格长编号升降序精确；多词Ångström résumé筛选1/5后外层Copy仍完整319B/7CRLF。Source返回七行正确，Table返回保持原排序，外层展开/还原实际可用。独立table@1卡自身完整actions/展开/精确长编号升降序/Copy保留；附件弹窗默认宿主仍有原完整Table frame/actions，五行可读。英语唯一外层控件/筛选/范围/分页正确，Copy同完整319B，数据/作者名/模型中文保真；最后恢复zh-CN，本人页726关且两inventory无。

真实native外层Download产生交接 #28 [原件]+%20 (2).CSV，mtime晚于422开始，完整310B精确等于Win1252原件。独立table导出/Copy为385B CSV，两者全bytes相同、原发布行序、30字段保留现既有字符串安全规则：退款unit_price/line_total两值各前置单引号。已读artifactCSV唯一实现并独立按明确两值合同核对，不能把该派生CSV声称为原件字节副本；原件310B完全保持。累计下载108。外层菜单下载后实际页面回到行内，未凭此推断产品bug；一次Source动作没生效，按当前AX重新执行并观察原文成功，不把尝试当结果。

原421 exec31205/28d660实际0/2流，原422 exec4107/450d4a实际0/16流；共18准确Solstreaming均200/EOF/readers settled/owned drain/pairedcredentials cleanup，700a45/953496独立audit0。最终原25841/733e75实际0：66完整生产MessageStore快照+原空会话/134记忆/108下载/147canonical/本批5公共文件与fixtureGit完整保持。旧任务未追加/重freeze。私有消息/记忆/DB/canonical/auth/models留scratch。

本批纯UI呈现结构，未新增/修改/运行任何UI自动化测试；types/Node/docs/安全renderer检查只是辅助，真实视觉以上述10张本人查看截图为准。当前只五行，未声称本批跨页/ZIP成员/安装版跨平台视觉；共享表格状态/库/数据/导出没有改。范围预计13文件：UI3/架构1/spec1/索引3/artifact5。提交前最终docs/架构、精确scope审查和部分索引仅自有link；之后仍必须fresh fetch/普通merge/完整pending审查/正常hooks push原join实际0/独立remote0/0/index用户bytes与Git ZIP全原成员核对，不能把此计划当已交付。版本0.1.58/schema15不变，无Release/tag/PR。

最终docs/architecture baadb0实际0；完整产品差异d55c2f已复核，3组件只改同一TableBody及嵌入外壳，当前架构同步。59安全原成员7213346B/ZIP2743355B为加入最终检查回执前数值，实际归档与manifest将重新完整逐成员核对；不以旧可变包长门槛冒充新产物身份。准备13文件范围stage，原178用户状态/五索引原bytes保持。
