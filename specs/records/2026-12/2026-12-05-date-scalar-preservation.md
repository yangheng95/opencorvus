# 日期列中的数字占位

## Recall

用户要求本人持续分批迭代直到明确停止，不用子agent、委托、额外分支/工作树。现有凭据和完整模型目录成对授权，精确openai/gpt-6.1-sol全部流式且请求不限。先调查根因/影响/spec，再有真实证据修复、聚焦正向非UI（User Interface，用户界面）检查、本人Windows原生交互与截图复核，范围提交、新fetch普通merge上游/完整待推集合审查/正常push原exec实际退出/独立远端和用户改动核对，继续下一批。禁止UI源码文案/DOM（Document Object Model，文档对象模型）/组件/快照/像素/浏览器fixture自动化、负向核心测试、伪消息、双源/fallback、可变源码摘要门槛。沿用已读computer-use与benchmark-debug-template，不接管并发发布。

起点main/origin/main/实际远端abf8a540c96ed04a72b18dff5ab6b653ffd08a66。前批修地图第一个空字符串遮住后续站名：唯一原属性顺序首个非空白字符串，原值不改。六纯几何测试十五断言/类型/Node构建/国际化/公开面/文档/架构通过；两全新真实任务16精确Sol流200 EOF（End Of File，流正常结束）/12逻辑done、22本人原生图、四完整GeoJSON（Geographic JavaScript Object Notation，地理JSON）下载、真实canonical/持久化/导出全文一致。旧352加新16=368完整消息和全部原源92表/文件目录/Git/trace只读保护通过。八文件82新增1删除e8a3ec提交abf8，b9c5f3 fresh普通合并only own，原push19328→44284e实际0且完整hooks通过，466657独立三端一致0/0/index空、155已提交ZIP（压缩归档）成员全文回读4299022B。原171删除与五索引保持；4e672b显示其它发布任务另增一个release-0.1.61规格修改，未混入本批，当前179状态，所有自有服务/页退役。

本批scratch C:/Users/hengu/AppData/Local/Temp/opencorvus-iteration-20261205-date-scalar-preservation；d88329在任何产品修改前备份179状态、五脏索引、拟触及service/test/架构三完整源与空diff。复制真正Node构建原90984→8aa67d已退出0的446资源32253349B。新普通输入模拟日期交接.json1248B十行，四数字占位0/7/12/-1、false/null/待核对及三个明确日期字符串，未复制旧数据库/消息。恢复先读Recall和末尾实测，勿重开旧冻结运行器。

## 修改前根因、影响与旧决策审查

已读artifact-table唯一私有artifactTableDate、完整纯数据测试、唯一TableArtifact数据/列/受控排序/搜索/分页/下载/状态接线、artifact-export完整CSV（Comma-Separated Values，逗号分隔值）序列化、table@1公开schema（数据结构）和07-panel合同；读11-27精度、11-28日期排序与12-02字符串排序记录。全仓查compareArtifactTableDates/createArtifactTablePresentation仅该生产组件与纯数据测试，原CSV/TSV（Tab-Separated Values，制表符分隔值）资源显式compareCells优先并声明string。SourceParts的来源发布日期保留作者日历日，语义不同，已读但不触及。现artifact-table.test只有标量/数组/格式/查询正向输出，无UI自动化，不运行无关测试或全量bun test。

当前schema允许任何JSON标量/缺失出现在声明date列，不强制它们为日期。私有parser只排除null/undefined，再String(value)喂给Date；显示和比较正确共用此函数，所以数值被解释为非标准日期后，两个路径同时失真。11-28旧方案明确保留这个String(value)语义来限缩当时带时区排序修复，不能说是当时遗漏接线；它只验日期字符串/空值/不可解析文字及布尔，未验能被Date字符串启发式接受的数字占位。当前number/boolean列已严格保留其它源标量，本批在有真实页面证据后应修订date对非字符串的展示/排序契约，同时删除旧强转，不保两种解释。

d88329真实当前纯service探针：数字0显示2000年1月1日、7显示2001年7月1日、12显示2001年12月1日、-1显示2001年1月1日；英文同样变成日历日。十行日期升序为R02/R08/R04/R06/R03/R01/R10/R05/R07/R09，四占位插入真实日期前；不是仅视觉格式。正式作者声明这些数字无时间单位，不应自行猜秒/毫秒或日期。此仅生产纯函数证据，Chrome页面与真实模型数据仍未知，不能先改产品或声称UI复现。

权威依据：[ECMAScript Date.parse](https://tc39.es/ecma262/multipage/numbers-and-dates.html#sec-date.parse)规定日期时间字符串格式及非标准字符串的实现相关解释；项目把数值先强转成字符串后，实际走的是该字符串语义而非原数值身份。浏览资料仅用于解释 primitive（基础组件）合同，不代替Chrome实测。保留当前已有字符串Date解析/本地化中等日期及带时区真实瞬间，不在本批扩大到日期文本语法/严格日历校验或日期显示时间精度。

影响所有真正table@1及共享预览入口的date列显示、日期排序和基于显示的同一行搜索；数值占位应保留文字形式、在当前稳定未解析组内，布尔原文/null破折号继续原合同，真实字符串日期仍按瞬间排序。显式原件比较器继续优先；不改源accessor/行序/所有原始值和类型/完整及当前结果CSV/受控状态/模型提示工具/schema/API（Application Programming Interface，应用程序接口）/数据库/依赖/配置/版本，无迁移。没有调度/队列/唤醒/恢复/并发/终态异常证据，若真实发现立即横审共享机制，不能先归单场景。未发现需扩大清理的无关死代码。

## 实施前方案与验收标准

先隔离开发恢复服务/ui，成对授权分别预检credential usable、完整catalog projected与实际请求exactSol streaming；446正式资源HTTP（Hypertext Transfer Protocol，超文本传输协议）200逐全文一致。本人自有Chrome打开项目p并一次Send，真实Sol只读1248B原件、实际发布table@1全部columns/十rows，原字段/顺序/JSON标量类型和值保留并给原件链接，不运行程序/命令/联网/改文件/Git/创建Task或agent。先用真实Read资源、完整生产输入/自然消息/实际持久payload排除模型转成字符串或null，再原生展开/日期升降序/截图确认四数字占位确实变日历日及错误组序；正式源JSON与完整CSV点击原生下载并核对。

只有页面确认后补充定案再实施：唯一artifactTableDate只接受真正string调用现Date(value)，非string返回现未解析结果。formatCell、compareArtifactTableDates和matchesRow自然共用；不做数值单位猜测、字段白名单、兼容/备用parser或新状态，不改变字符串既有语法。聚焦正向数据测试应给出中英混合标量完整显示数组、有效字符串与数值/布尔/空/文字的升降稳定行序，以及明确行搜索输出；保留当前带时区等瞬间、日期字符串、其它列/源比较器测试。原生TanStack纯行模型可作接线辅助，不能当UI验收。07-panel同步当前非字符串保真合同。

Node构建、类型/国际化/公开面/文档/架构必要检查后，新普通输入/新真实Sol候选任务重复生产checker，真实中英文展开/日期升降排序/带时区顺序/筛选数字占位/清除/重置及下载。候选日期升序应R03/R01/R10后保留原未解析组R02/R04/R05/R06/R07/R08/R09；降序组在前保持内部原序，再R10/R01/R03。原生下载完整原序CSV/当前排序结果CSV与原JSON，独立检查全部十行/类型/值/顺序，截图本人逐张复核。只验桌面，不扩移动端或全读屏器；本文未承诺任意数字字符串语法正确。

无活动180秒超时而非总时长。正常关闭自有页→observer原实际join/health200→runtime正常stop原实际join、所有精确流/逻辑终态结清/配对副本退役后一次全消息/92全表/全部文件目录/Git/trace冻结；旧368消息递归只读保护。三共享索引只stage HEAD加本批行，原179状态/无关发布改动保持。证据白名单/凭据扫描/全成员回读后九文件预计范围（service/test/架构/三索引/spec/artifact README/ZIP）提交，fresh普通上游合并/pending归属/正常push原实际退出与独立远端核对后下一批，不只写验收记录。

## 实施前真实定案

基线原runtime5730，P40176/56116/root4x9hLx/runner-40176-ErveVW；preflight ses_h6VACMU3s2xnknJBmtd7三项分别usable/projected/exactSol streaming，fb2a6c446正式资源逐全文HTTP200。自有Chrome241808837打开项目p一次Send，真实Work ses_ho9wEUTQxUyGSPmvIcLa/prj_hfgdyMTH31pIMNpLs7gl；用户msg_4d68b97d-0829-4a0c-b021-6d50c39ce0ec，27秒自然stop msg_g0VcwNYM200D68pDV9r2/1796483001895，真实producer prt_g0VcwNWgo00NPKE3wmN2/art_g0VcwNYKD00Lr7WRUY0x。

本人五原生截图：派发；展开十行原序中四数字占位变2000/2001日期；日期升序R02/R08/R04/R06/R03/R01/R10/R05/R07/R09；降序R05/R07/R09/R10/R01/R03/R06/R04/R08/R02；实际源阅读器显示声明date和第一个日期原文（后续数字行在折叠外，不称此图看全数字）。动作后先native AX（Accessibility，辅助功能树）再独立截图确认，未以DOM断言或模型文字宣称复现。三原生下载：完整原序CSV453B、当前真实错误升序CSV453B、原JSON1248B。

2e46bf真实checker0核对正式Read资源全文HTTP200、全部十行/所有字段顺序与严格JSON类型和值、单次自然输入/stop与producer所属关系一致，四数字原样且非字符串、false/null保持；两CSV全行/列/值及各明确行序、JSON原全文正确。454840原聚焦纯数据测试通过，证明旧覆盖未验可解析数字强转。由此根因确定为唯一parser的String(value)，旧明确限缩决策遇到正常混合数据后应修订为保留非字符串标量，无模型/schema/源数据变更，不猜原作者没有声明的时间单位。按既定方案只替换这个parser的类型准入，原日期字符串解析/同一排序owner不变。自有页关闭，fresh inventory仅原Gmail；等待原观察器与服务实际正常退出后冻结。

## 实施和候选启动检查点

先补三项正向纯数据合同，850818原实现18pass/2fail/45断言：明确显示数组中四数字变日历日、明确十行升序四占位混入有效组；原行搜索合同通过。失败原日志保留，不把外层读取日志导致shell末命令0当该测试通过，独立结果exitCode=1。随后仅同一私有parser改为typeof string准入/Date(value)，删除String强转；架构加三行当前非字符串合同，无新状态/配置/包。10d2e7新20项47断言全部通过，包括中英数字/布尔/空/缺失、混合组升降稳定顺序与真实行搜索，以及现等瞬间/带时区和其它类型全部合同。类型原38413→59c828实际0、Node Vite原13135→e0c317实际0，cd4b43国际化/290756公开面/25bc52架构与diff均0。236100完整diff只有service两替换、test27新增、架构3新增。

基线observer原53549→be414b实际0/562events9状态，d8a9e1健康200与七精确Sol200 EOF后正常stop，runtime原5730→b017c4实际0且配对副本退休；b2539c七条完整消息冻结，8f856992全表/81文件267779B/两Git/四trace冻结。5e26af实际生产MessageStore全消息、canonical输入/findInteractiveArtifact全文、十完整行/列/严格标量/字段顺序及当前artifactExports与原生原序CSV453B、artifactTableCSV与实际旧错误升序CSV453B全文一致。不修改旧源或其证据。

e7d52b复制完成的446资源32253352B，原Node实际join13135/e0c3170写copy-join后启动候选原9590/P15208/58566/rootPxkkwt/runner-15208-6ZQF4Q。preflight ses_hUmMolSSnq5enPbArrzD分别usable/projected/exactSol streaming，1b44bc所有正式资源全文HTTP200。新普通项目/相同原JSON，没有旧数据库或消息；自有Chrome241808843从打开项目p一次Send。候选实际运行/视觉结果后续据实补充，当前不称端到端通过。

## 候选真实功能与人工复核

8067b6捕获候选Work ses_hTz814nIX2AlOD7Tz0Vp/prj_hFSkLu6dyhDlO83E5tPV；用户msg_b120948e-caa3-4ba4-9bdf-750dabc38e7c，32秒自然stop msg_g0VcwPifS00nmcYZUZlm/1796483523021，真实producer prt_g0VcwPgtk00qVHkcnXtg/art_g0VcwPie500B3cX9yKrZ。b5c39b实际checker0：正式Read1248B全文HTTP200、全部十行/全部原字段顺序与严格JSON标量类型和值、真实单次用户输入/stop和producer所属关系一致，非模型把数字换成string/null得到表面通过。

本人十一候选截图逐张复核：中文展开原序四数字正确为0/7/12/-1，false、破折号与待核对文字保持，三个实际日期本地化；升序R03/R01/R10后稳定未解析组，降序组在前仍保持内部原序。R02 0查询只一行且显示0；在该筛选状态下载原序完整CSV。关闭展开→英文→重新展开，查询与降序意图保留，1 of 10与真实零显示；Clear恢复10条且降序仍正确，三个真实日期为Dec4/5/6。Reset view回原序且按钮禁用，下一次正确日期按钮升序亦符合独立期望。一处旧索引点到表头而未排序，未宣称通过，重新读取实际button129再操作并截图确认。恢复简体中文/System，inline同一升序/全部原数字与产品标签正确。原生滚动只读JSON阅读器，实际可见12/-1/null和原始时间字符串，另点真实原件下载。

原生下载三候选完整原件：“模拟收件复核｜日期与原始占位 - 当前结果 (1).csv”453B正确升序十行、“模拟收件复核｜日期与原始占位 (1).csv”453B原序十行（下载时界面仅R02）和“模拟日期交接 (1).json”1248B原全文。b5c39b逐列/行/值/明确行序验证，JSON保留标量类型。d6b580真实生产checker0：MessageStore所有完整自然消息等冻结原件，canonical转换与findInteractiveArtifact完整payload一致、十原行/列/标量类型/顺序正确；当前artifactExports和两份实际原生CSV全文分别一致，未用UI断言、mock（模拟）或fixture（夹具）冒充。

候选自有241808843关闭，新inventory仅原Gmail241803907；observer原49935→789725实际0/765events9状态，a57c21健康200且七精确Sol200 EOF后正常stop，runtime原9590→62d284实际0/配对副本退休，36e71a记录原join，cee8fc七条完整消息冻结，ffd3b292全表/81文件267777B/两Git/四trace冻结。合计两新真实任务/14精确Sol流/10逻辑done、16本人原生截图、六完整原生下载，全部窗口和来源保持。原生桌面验收通过；只此十行合成输入，无大型/移动端/全读屏器/全时区视觉验收。字符串日期语法及显示时间精度沿现合同，未声称修正所有非标准日期文字。最终产品完整diff仅三文件32新增2删除，无其它产品能力或版本变更。

## 交付收敛

e4e47f本人再次审查完整三文件diff和全部业务/视觉证据，当前文档检查0。只读来源保护原3980→48f5cc实际0，e9a2ca确认旧368加本批14，共382条完整生产自然消息逐对象复核、所有旧源及新源92全表、文件/目录、Git/trace和原生下载字节保持。当前无活跃自有服务或页，配对副本已退休，无未解释运行异常。

预计九文件范围：service、三项纯数据正向测试、当前架构、三仅本批追加索引、spec和artifact README/证据ZIP。白名单归档凭据扫描/完整成员回读后提交；原五脏索引、171删除、两无关未跟踪目录及并发发布规格修改保持。不创建版本/tag/Release/PR。fresh远端普通合并、完整待推集合归属/验证、正常push原实际退出及独立三端/index/用户改动和已提交ZIP原字节核对后继续；具体提交/推送事实由实际receipt和下一批Recall承接，不预写成功。
