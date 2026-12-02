# 真实入库单校验与终端日志复核

## Recall

- 用户要求本人持续分批迭代直到明确停止；不使用子agent/新聊天/额外分支或工作树。先根因与影响分析落盘，再有证据修改、聚焦正向非UI测试、真实开发页面交互及截图人工复核、清晰提交、fresh fetch/普通merge上游/正常push并独立核对后继续。现有配对凭据和完整模型目录、精确openai/gpt-6.1-sol全部流式使用已授权，请求不限。禁止凭据进入prompt/日志/spec/提交。
- 上批地图详情af9b0744f92136ea17173896d606ee20b0d58694：14文件、正常push原40534→a5e525/0，独立原60296→495e86/0；HEAD/upstream/实际远端一致0/0，暂存空，原179项状态保留并观测1项外部source-admission修改。当前安全链入口为仓外map-point-inspection/verify-originals.py；旧业务原件禁止重开追加任务。并行发布修改继续保留且不混入本站点/终端提交。
- 已读TerminalArtifact唯一xterm渲染、原生SearchAddon/FitAddon、SearchField公开onSubmit/onKeyDown、schema的terminal@1不可变output与rows/columns/exitCode、终端专有meta/CSS、07-panel以及2026-11-27-terminal-review和2026-11-08-terminal-plain-text。全仓查findPrevious/onDidChangeResults/terminal路径；当前终端输入增量findNext、Enter/下一按钮向前，无上一控件或原生成果反馈。SearchField已有局部onKeyDown合同，不预先扩展共享组件。
- 旧终端修复覆盖Enter推进、长命令布局、空值清除选择与复制，不代表双向复核或匹配数量体验已满足。当前没有本批页面证据，不先宣称缺陷；不为凑变更修改。终端只读产物不会执行页面中显示的命令。没有新调度/队列/执行轮次异常；如发现按全生产入口/Task/Mission/Session、正常终态/重试重启/串并行多项目共享机制横审。
- 沿用computer-use与benchmark-debug-template技能。禁止新增/修改/运行UI自动化测试（DOM/组件/文案/快照/Playwright/像素断言）。native AX仅定位交互，截图必须人工查看；源码、类型和构建不作视觉通过证据。

## 本批调查方案和成功标准

1. 新隔离项目提供120行合成入库CSV：字段receipt_id、sku、quantity、location。原19行quantity=0、72行location空、91行重复40行receipt_id，独立预期正好3条校验问题，其余117行通过；不包含个人/真实业务数据。用户任务要求模型本人读取，编写Python标准库校验器并实际运行，每行输出PASS/FAIL和明确行号，ANSI颜色可保留；发现输入问题返回实际退出码2，不篡改源CSV或伪造日志。
2. 原样发布实际完整标准输出为terminal@1，保留真实command/workingDirectory/exitCode，并简述3问题和边界。执行与产物通过正式API/生产schema核对，不靠模型自述。真实Provider预检分别验证凭据可用、目标模型已投影和实际请求精确Sol且stream=true。仅复制配对凭据/完整目录到自有runtime，结束原句柄join后清理副本、逐字节核对原件；不记录内容。
3. 原生开发服务/ui实际查看日志首尾/三个分散FAIL，搜索下一个、尝试返回前一个、清除、正常/展开、主题/语言、选择复制与原生完整TXT下载；保存每项真实目标截图，人工核对。若存在可复现缺口，再先补直接触发、控制数据根因、旧路径遗漏、所有调用/公共合同/数据/测试/文档/交付风险与方案，然后才改产品。
4. 如果实施搜索改进，优先既有成熟SearchAddon的原生方向/结果事件；禁止另一套关键词扫描/隐藏消息/双源搜索。组件局部快捷键必须复用公开SearchField钩子，不改其他调用的Enter合同。源output、copy/export、schema/持久数据/调度不因UI搜索而改变。具体实施与覆盖按后续证据决定；未覆盖长日志上限等范围如实标未知。
5. 新候选bundle/独立无凭据历史服务复测同一正式产物，原业务停止后冻结全库表行、完整MessageStore消息、文件、Git与trace。原生下载/复制全文与真实运行checker比较，旧安全链全部重跑。完成所有自有进程原句柄join0、范围提交、最新上游合并、全部待推集合审查、正常push/join0和独立远端/原件核对后下一批。没有产品缺陷时不虚构修复或以无关改动交差。

## 真实业务与原生复现

- 正常coding/work/session创建201、稳定requestID重读同一会话ses_h7JfJ18samFOOOD7heSd/prj_h9F33TQvYhdDlZWEO5MI；本人在Chrome241807390真实输入完整任务并点击发送一次。早先直用底层session接口的仓外调用分别因尾斜杠404、client种类conversation不属于Session枚举400失败；canonical创建已成功但首次检查器误预期200而非201，复用同一requestID取得既有会话，未重复创建或发送。这是验收调用错误，非产品故障。
- 模型本人read/read/read/bash/apply_patch/bash/read/publish，真实outputs/check_receipts.py1727B，实际执行退出2、stdout14034B含ANSI、stderr0B。本人再以Python -B/-X utf8运行同一CLI，完整stdout/stderr逐字节一致；按120条CSV独立检查逐条序号/ID/SKU、117 PASS/3 FAIL及行19/72/91，结果b4abb5/0及eea0a9/0，不靠模型自述。
- 实际terminal@1 art_g0Vcg7ahc00cJU2Fiyul，producer prt_g0Vcg77zb00p5rgayhlC；正式API HTTP200/InteractiveArtifactRecord解析、canonical producer与持久payload逐值相等，e274db/0。完整输出/command/workingDirectory/exitCode均等于真实执行，现完整去ANSI导出12954B，原生下载“合成入库单｜逐行校验记录.txt”同字节。
- 真实baseline展开后输入FAIL，高亮原19行；Enter到72行，baseline-forward人工复核。Shift+Enter后baseline-shift-enter首帧尚在72，保留该图；再取settled截图明确高亮91行，实际是继续向前而非返回19。只有“下一个匹配项”按钮，没有方向/当前位置反馈。搜索REJECTED后高亮清除，但界面保持原页面与可点击下一按钮，没有可见或无障碍零匹配结果，baseline-zero-match本人复核。AX仅定位，没有自动化UI断言。
- 原12次精确gpt-6.1-sol流式全部HTTP200/settled/EOF，10逻辑活动done/0重试。观察器原94135→daa774/0时健康HTTP200且服务ready，随后原82309→4ad30e/0，配对副本退役、用户auth/models原字节相等。23f1f3/0一次冻结92表/36文件229160B/2会话12完整消息及4份trace，原业务库不再打开追加；基线自有页已关闭。退出码2是输入校验明确结果，非调度/收敛异常。

## 实施前根因、影响与唯一方案

- 直接触发为终端搜索框Shift+Enter。SearchField的公开handleKeyDown先调用组件onKeyDown，若defaultPrevented则停止；其通用Enter提交未排除Shift，Terminal只传onSubmit=findNext且没有局部onKeyDown，所以Shift也调用同一个原生findNext。原生SearchAddon已有findPrevious；缺口在组件接线，不是原生引擎或数据错误。旧Nov27只验证Enter前进和清空后的复制，未覆盖反向复核。
- 零结果及当前位置没有反馈来自Terminal从未订阅onDidChangeResults，只调用findNext。当前安装0.16.0实际SearchResultTracker报告高亮结果数组长度和当前高亮索引；默认高亮上限1000，计数并不保证是所有源匹配总数。不得自己扫描字符串形成第二搜索源，也不能把截断数组数说成全文总数。
- 全仓唯一TerminalArtifact入口为InteractiveArtifactPart，适用于全部Work/Task/Mission保存终端产物；行内/展开共享同实例。审查SearchField既有onKeyDown/onSubmit、原生findNext/findPrevious及结果Tracker、theme调用clearDecorations/findNext和cleanup、stripAnsi复制/导出、所有终端toolbar/CSS/中英键；没有其他终端搜索实现。共享SearchField无需修改。schema/发布接口/持久output/数据迁移/工具声明/调度和原执行器均不改，风险集中于本地选择/焦点、主题尺寸更新、空值清除复制、结果提示布局和键盘组合。
- 唯一方案：Terminal局部添加“上一个匹配项”按钮调用同一SearchAddon.findPrevious；SearchField局部onKeyDown只接管非组合输入、无Alt/Ctrl/Meta的Shift+Enter，preventDefault后向后，其余原Enter/按钮保持原公开路径。声明输入快捷键及按钮title，不拦截外层所有按键或新增路由。
- 订阅同一Addon的onDidChangeResults，仅投影原生resultIndex/resultCount到可见role=status；0显示本地化“没有匹配项”，有效索引显示“第N处 · M处高亮”，无法代表当前索引时只显示高亮数量。文案明确是已高亮集合，不伪称全文总数，也不硬编码另一上限或提高native高亮预算。日期/数字按当前locale Intl.NumberFormat；无query时不显示搜索状态。onCleanup先dispose订阅再dispose终端；清空仍走既有原生findNext空值清除选择/装饰，主题继续原生重查，不制造第二相机/选择/搜索状态。
- 仅终端toolbar允许flex-wrap，状态文字沿现caption/text-soft及tabular数字；不改共享各产物toolbar。中英新增上一按钮、零结果、当前位置/高亮量文案。纯UI实现，不增加/修改/运行UI测试；类型/i18n/CSS/build作补充，正式候选对原3条FAIL前进/后退/首尾循环、零结果、清空复制、选择复制、全文下载、中英主题和行内/展开重新真实验收。
- 风险/未知：原生高亮上限外的导航、超过现20000行scrollback、复杂ANSI控制与大输出性能未在120行样本覆盖；本批不借机修改这些未证实问题或宣称通过。新异步resize/主题事件结果可能更新，必须看真实候选；原源码及首次过渡帧保留。

权威资料：[xterm插件生命周期](https://xtermjs.org/docs/api/terminal/interfaces/iterminaladdon/)及[官方SearchAddon类型与方向/结果合同](https://raw.githubusercontent.com/xtermjs/xterm.js/master/addons/addon-search/typings/addon-search.d.ts)。当前master有额外事件，实施仅依赖本地0.16.0已声明的findPrevious/onDidChangeResults，不据在线新增接口猜测可用性。

## 候选实测、原文交接与未结项

- 类型原58189→dc927f/0；Node构建原51590→93bf05/0并冻结candidate-ui；i18n/CSS/renderer 9f901a/0，两语言3535键、9566 token引用。只作补充检查，未新增或运行UI测试。旧全链及本业务原件保护原67494→cc75f6/0。
- 独立无凭据候选原99449/PID39276、59154/ui，Chrome241807394，正式原产物。本人从稳定第1处实按Enter至第2处，截图显示原72行/空location和“第2处 · 3处高亮”；Shift+Enter返回第1处，截图显示原19行/quantity0。点击“上一个”从第1循环到第3，截图显示91行/重复RCV-0040；下一按钮回第1。REJECTED显示“没有匹配项”，没有改源输出或自己扫描关键词。
- 实际收起、深色、中英切换，英文Previous match/Next match及No matches正确，原中文日志和命令身份保留。英文行内重新FAIL→Enter→Enter，最终settled截图明确91行高亮及3 of 3 highlighted；首个行内截图原样保留，不将尚未显示91行的首帧冒认为目标视觉通过。恢复中文/跟随系统，清空后两按钮禁用、正文保留。所有接受截图均本人查看。
- 首次“输入→复制→立即读”仓外461db5/1拿到0B，保留candidate-selected-copy.txt；重开自有页241807398确认复制完成提示后取得完整12954B（当时无可见原生选区），不把查询非空等同选区存在。随后显式Enter定位19行并截图确认真实高亮，点击复制且观察“已复制”，实际剪贴板为4B FAIL；清除再复制为12954B/121行。中英此前清空后复制也各12954B。39e184/0正式数据检查核对三份全文及明确导航选择，首0B不算通过，也没有足够证据将它归因于产品或工具时序。
- 两份原生下载原名及(1).txt均12954B，完整等于生产stripAnsi导出；候选实际API HTTP200，完整payload及artifactID等于原producer。两自有页均关闭，候选原99449→181eb9/0、0模型。未复制用户凭据/目录到候选；公开models.json由正常bootstrap生成。
- 未结现象：候选初次输入FAIL后，原生异步结果事件可从第1变第3，而可见日志仍在首段、复制得到全文；显式导航后选择/位置正确。原生resize/写入与选择重算的具体因果还未知，不能把事件反馈当作当前视口已定位。当前提交只交付已实证的显式双向导航/原生反馈，未宣称初次增量查找或主题/尺寸切换保留同一匹配和可见位置；下一批继续调查此现象，不能以当前方向用例通过认定根治。此前20000行scrollback及高亮预算外能力也未覆盖。

## 交付核对

- 最终原件保护原12953→7d38f6/0，完整保存候选及原业务/所有旧证据。归档69项5546401B、ZIP3584918B及单独前后截图；[证据目录](../../artifacts/2026-12-03-receipt-terminal-search/README.md)。Node实际构建1分8秒；文档569265/0（354操作/26组）、架构79350e/0（20当前架构文档）。
- 并行发布证据2cbdb10b887d234145dc9726aa325c895035b458已独立提交29文件，251932核实本批提交前HEAD/upstream/实际远端相同。它已收纳原先两项release/source-admission用户状态，本批没有修改或暂存那些文件，保留其余原178状态及五个共享索引用户字节。当前范围提交、fresh fetch/普通merge和正常push仍须按原始退出及独立核对完成；未结增量查找现象作为下一批具体任务保留。
