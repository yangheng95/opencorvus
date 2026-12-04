# 仪表盘极小数值的显示精度

## Recall

用户要求本人持续批次迭代至明确停止，不用子agent。现有配对凭据/完整模型目录和精确openai/gpt-6.1-sol全部流式请求不限；先调查根因及影响、落盘spec再修改，真实桌面交互/截图本人复核、聚焦正向非UI检查、范围提交、fresh fetch普通upstream merge/完整pending审查/正常hook push原实际0及独立实际远端后继续。禁止UI自动化、额外branch/worktree、秘密进入prompt日志提交和Release。

上一批4e82a2008ebef619d09c38322d1995c344ca1f8b增加原生关系详情/选中反馈，实际原ID/端点/分数权重、多关系/同ID混合选择、query与键盘清除/焦点、中英文/普通与展开页面、两份完整原JSON通过；英文语法首次人工发现后修正并重新真实复核。10文件53证据成员、原1472192B/ZIP942420B。原push10086→8bdbcc实际0，独立84d4c7确认HEAD/upstream/实际远端一致0/0、index空、171用户删除/五索引原bytes保持178状态。完整原件入口network-edge-inspection/verify-originals.py，既有所有原source不可重开/重冻。

已读DashboardArtifact/其唯一filter和View实现、SelectControl、生产DashboardMetric/Filter/View/data schema、当前07-panel相应合同、12月2日dashboard-empty-category旧分析与三次前序筛选/reading-state决策。全仓搜索唯一metric读取/formatter和同语义：Dashboard有限数值不限小数位，当前numbers使用maximumFractionDigits20；Table与Candlestick纯展示已有maximumSignificantDigits21，刚交付Network weight亦用现成Intl有效位。当前架构声明已发布metric literal保持原事实、按locale显示，筛选不重算全量metric。现CSS metric overflow hidden，无长数值换行定义。未发现当前检索路径中的UI自动化，不运行/新增；schema/纯表格数据测试不等于UI测试。

原生Node格式化诊断7aaa7d显示数值2.5e-24与2e-24经当前同选项变0、-5e-25变-0；有效位21的Intl输出保留各非零十进制数值。这是局部数值算法线索，还不是实际Dashboard视觉复现。官方ECMA-402 SetNumberFormatDigitOptions：https://tc39.es/ecma402/#sec-setnumberformatdigitoptions 区分fractionDigits与significantDigits的舍入策略；现成Intl是成熟原语，暂不引入自写数值协议/另一个formatter库或全局配置面。

## 新真实任务及调查计划（产品修改前）

独立四行合成CSV：北区row-1 amount原字符串0.000000000000000000000001，南区row-2 0.000000000000000000000002，北区row-3 -0.0000000000000000000000005，南区row-4 0。独立Decimal80位预计算row_count4、total0.0000000000000000000000025、minimum-0.0000000000000000000000005、maximum0.000000000000000000000002、zero_count1。全部是演示数据，不涉及真实账户或医学/财务结论。

自然新Sol Work自行实现Python标准库summarize_amounts.py INPUT_CSV、两项明确完整输出正向CLI测试，实际运行/保存/回读五字段stdout。再自然发布dashboard@1：六个全量literal指标依次row_count、数值total/minimum/maximum、zero_count与原字符串batch0007；原四行id/region/amount字符串保持，另有quantity数值/is_zero布尔真实派生；两个筛选器region和is_zero，full同源quantity条形图与原amount tooltip，轴用作者声明科学计数格式。code@1发布真实五字段汇总JSON，不用模型自述替代程序结果、不代写artifact、不让模型把微小数改成字符串/乘倍率或零以绕过当前产品。

完整auth/models成对绑定，分别验证Provider可用、目标模型投影及实际精确流式；180秒无活动边界，无固定请求预算或总时长。本人通过独立开发/ui自然Send一次；observer观察真实tool/终态。模型不创建Task/Mission/成员/专家团/子代理、不委派、不操作Git/其它项目/联网/UI或产品代码。原CLI独立执行原输入/另一有效输入并比较完整结果、检查测试源码/复跑正向测试，生产checker完整MessageStore/自然工具关联/schema/canonical/find/API payload/全部metric和行/原生下载核对。

先实际看完整图、全量指标是否错误为0/-0，以及条形图/真实JSON非零值对照；再完成直接触发、数据/控制流根因、旧路径未覆盖、全定义调用/公共契约/数据/测试/文档/交付/风险分析后定案。若修复，保持已发布metric数值和字符串身份/筛选/图表/导出，不凭标题或模型说法认定根因。准确数值可能变长，必须实际截图看是否截断，再依据同一数值展示合同修正布局；不能仅修format而把尾数藏在overflow里。比例delta有独立percent展示合同，本次没有它的真实缺陷证据，不预设扩大范围。

如有调度/队列/唤醒/恢复/终态异常立即横审所有生产入口/轮次/终态/重试重启/串并行/多项目；当前只有formatter线索。原完成后observer stop/join0/health200，再原服务正常stop/drain/join0、成对副本退休/source bytes保持；全DB全表、root文件/目录、完整消息/Git/四trace一次冻结。后续0auth0request完整只读副本、真实中英/筛选/清除/普通与展开/完整下载、聚焦正向数据检查/类型/Nodebuild/renderer/i18n/docs补充，完整旧源链验证/白名单归档/范围提交和正常推送。本次不预设schema/DB/迁移/依赖/版本或发布变更；最大规模/其它平台/屏幕阅读器未验收。当前产品未改。

## 修改前完整根因与影响定案

新真实Work ses_hCbzFFalNJVZ27teQIn2、prj_hRZwrI6w4ZqJgpEMCHks，自行实现summarize_amounts.py及test_summarize_amounts.py（36/59行），两项正向测试确实运行并覆盖原输入及大数抵消后微小余量。本人读取全部程序/测试源码，没有UI自动化或负向核心断言，并再次实际运行两项通过（04d1dc）；独立CLI eea74b实际原输入与另一三行12.50/-3.25/0的小输入，全部五字段分别符合真实Decimal计算，输入154B保持，实际保存五字段summary一致。首个私有源码读取忘显式UTF-8导致本地decode错误，修正-X utf8后原源码读取成功；不作为产品故障或隐藏首次失败。

本人真实53017开发/ui、独立页241808302仅自然Send一次，最终空闲且两份artifact自然发布：dashboard art_g0Vcphdmu00RKSR10887与code art_g0VcphfUI007DNpaDt44。实际business-dashboard-position-settled及business-dashboard-zeros-expanded显示total0/minimum-0/maximum0；同页原生图正负三柱清楚非零，code实际显示原非零十进制汇总。下载原dashboard2472B和code158B，经生产checker 5d831e实际0，完整自然tool input/schema canonical/find、JSON持久化、自然toolPart/message关联、两session18完整MessageStore消息、全部六metric值及标量类型、四完整原行/派生量、两个原类型filter和真实Vega字段/轴/tooltip/实际CLI一致。原三metric分别数值2.5e-24、-5e-25、2e-24，后端及作者数据并未改为零，不能用模型自述代替此证据。

直接触发是有限合法数值的有效数字位于第20位小数之后。唯一DashboardArtifact.numbers以maximumFractionDigits20约束小数位置，而不是有效数字；Intl依该策略先舍入再产生locale字符串，所以极小非零量变0或-0，其他需要超过20位小数表达的有限数也会丢尾数。该formatter同时给metric numeric value和有界行数状态使用，后者整数不会因此改变。git blame/show确认d0b13e3401在既有图交互/全屏本地化改动中加入这一小数上限，后续34d765e70只修原图无障碍标题、35564c292命名空filter、c764b63b13保留阅读筛选、75289f05f修容器测量，均不处理metric有效数字；11月27销售与12月2空队列验收只覆盖普通金额或整数，未检出此量级边界。不能以旧场景通过排除此共同formatter问题。

全仓确认唯一Dashboard reader来自InteractiveArtifactPart，正文/交付预览使用同实现；生产schema只要求metric value字符串或有限number，没有20位小数业务约束，公开架构要求locale与原metric literal身份。Table/Candlestick及刚交付Network的数值展示已采用现成Intl maximumSignificantDigits21。原DB/文件/API/prompt/tool/数据/导出/Views与typed filters都正确；不改这些边界，不让模型把number改string或另乘数量级补UI，不新增fallback/双状态或全局数值策略。percent delta仍是独立既有比例精度，本次来源没有delta，不扩展为它的修复。

定案：同一现numbers改用Intl有效位21，覆盖全部数值大小/符号而非对tiny个案设关键词/阈值分支，locale分组和计数保留，metric字符串0007原样。此为用户界面数值展示选项更正，没有新非UI接口或算法。数值完整文本可能变长，已读CSS metric overflow hidden和单列内部grid；只修format会使真实尾数存在但被截断，违背可读原事实。因此同步对该strong设min-width0及overflow-wrap:anywhere，使同一原数值在现卡片内自然换行，不减字号、不省略数字、不造另一个显示值。现网格/卡片/顺序/密度/原图保持；候选本人实际看27字符与负号/尾5/25的完整呈现，若仍截断按同合同修正再截图。

影响所有Dashboard numeric metric和它的locale行数格式，字符串/单位/原指标全量口径/typed filter/empty反馈/共享原生Vega owner/导出均不变。无schema/数据库/迁移/路由/权限/配置/依赖/版本或发布变更；没有新LLM host流程或消息。主要风险是长小数换行的布局、误把0007解析数、计数/筛选返回回归、源导出混入显示文本。真实同源候选必须中英、普通/展开、全量值完整、北区+false两原行/南区+true一零行/北区+true空交集/清除4行、静态指标不随filter变化及完整原JSON；不将既有数字测试或build当视觉，不新增UI自动化。原业务两项正向CLI测试与独立两个输入、生产全部数据checker是聚焦功能证据；纯UI改动另跑类型/Node构建/renderer/i18n/docs辅助。

observer3651→103f44实际0/原health200（5620d7），随后原67504→2bec2f实际0，18精确Sol全流式200/EOF、16逻辑done、0失败/终止/重试；配对副本退休且原auth/models bytes均保持。一次冻结50f64c/5d831e：92表、96文件32588961B、2Git、4trace、两session18完整消息，不能恢复原source或重冻。自有tab关闭、原五窗口/Gmail保持。初次目录-only构造链接缺少session显示明确错误，改从实有p侧边栏进入，之后只Send一次，未反复猜URL或重启原服务。完整分析及影响已齐备，之后才改产品。

## 实施和真实候选验收

产品仅同一numbers选项maximumSignificantDigits21及现metric strong两行自然换行样式，当前架构同步原数值精度与完整可读合同。没有新增测试用例或UI自动化。原真实业务正向测试及独立两CLI输入均通过；类型原92681→43d665实际0、Node原70743→a313e7实际0，renderer/i18n 8d745c实际0。这些检查不代替本人视觉。私有交付准备单行shell转义首次SyntaxError、整个脚本未执行，改成实际文件后32c081成功；不重开source或改产品掩盖该工具问题。

候选原59802/P35004/58299，从同一次完整冻结DB/root独立投影，0auth0model requests。本人临时页241808306的candidate-inline-complete-digits与candidate-expanded-complete-digits实际看到三个非零值自然两行、全部尾25/5/2和负号完整可见；4/1计数及原字符串0007保持。原图仍是原作者科学计数轴及三正负柱，未用新数据或重发表修显示。实际选择北区+is_zero false为2/4，原row1/row3正负柱及全量六指标保持；北区+true为0/4，产品空状态与清除控件和完整指标仍可见；南区+true为row4一条真实零值1/4，与原非零指标清楚区分。不是把全量指标假称筛选重算。

在1/4筛选时真实下载完整仪表盘JSON，再从boolean选择器原生Tab到Clear/Return，4/4和All恢复，焦点仍同一Clear按钮。Escape回普通阅读，Appearance英语返回原reader，产品All/Showing/Clear与全文界面随locale，作者中文label/原数据/图轴/技术ID保持；英文普通/展开截图本人实际看完整非零值、0007和原图。真实code卡完整五字段源汇总保持并原生下载。若干初始capture仍为先前帧，均保留并在稳定截图后才认定视觉，不能仅靠AX文本。

实际候选下载合成微量核对仪表盘 (1).json2472B和micro-summary (1).json158B，90b35d实际0：分别逐字节等于原canonical全部下载，全部六metric类型和值、四原行/派生字段、filters/views和真实五字段CLI一致；内部formatter、CSS和筛选意图未写入导出。候选原59802→85dfa5实际0，公有catalog生产资格5ebd9f为88providers/2004073B/0auth0requests，自有tab关闭、原五窗口/Gmail保持。其它系统/屏幕阅读器、50000行/24metrics规模、percent delta和所有IEEE754数值边界未做实际页面验收；本次不引入任意精度数值模型或更改原类型。

## 交付收敛

delivery-docs 260fee实际0，Node实际1分12秒。完整原件保护原90702→d65c07实际0：当前92表全部行、96文件32588961B全部字节/目录、两session18完整消息、18精确Sol流和16逻辑完成、2Git/4trace及原生下载保持，并递归最近关系详情与全部旧完整来源。白名单52成员、原1047215B/ZIP707585B（f36298），逐成员真实字节及ZIP CRC通过、实际授权凭据扫描0命中；不归档秘密/catalog/DB/私有消息。只提交本批9文件与三索引本批一行，五用户索引原bytes/171用户删除保持；fresh fetch普通upstream merge/完整pending审查/正常hook push原实际0及独立实际远端核对后继续，不执行版本发布。
