# 上传工作簿后的日期与数据保真调查

## Recall

用户要求本人持续分批体验和调查 UI（User Interface，用户界面）、功能与缺陷，先分析根因/影响并落盘，再修复、真实桌面交互及截图本人复核、聚焦正向非界面测试、范围提交、上游普通合并及正常推送，随后继续。禁止子 agent（独立代理）；现有 Provider（模型提供方）凭据与完整模型目录已授权，不限精确 `openai/gpt-6.1-sol` 流式请求。不开新分支/工作树，不发布，不操作用户现用窗口，不做界面自动化测试，不合成或隐藏消息。

上批地图修复 `5f39dc81c710e36ec7fd2974631cda744f4603a6` 已正常推送：原92365→fb2aa9 actual0，独立6407ca确认远端/上游/本地一致、0/0、13文件及73归档成员、171原删除/5索引保持。推送后原5036→d5a68e actual0核对原92表/102文件296950B/7完整消息/7精确Sol流、两个零请求历史候选及完整旧批原件链。已冻结原件不重启、不重封存。

已读当前 AGENTS、04-extensions Office（办公文档）读取/作者/原生检查合同、office-document.ts、read.ts及read-office-source正向合同、work-artifacts的office-spreadsheet profile（能力类型），以及11-28嵌套Office输入、11-29 XML文本、12-03表格编辑交接 Recall。全仓检索1904/date1904/1462/date system，当前生产实现没有对应投影；这只是调查线索，不是已证实缺陷。Office inspect沿规范附件、包安全和唯一原生工作区读取每表cells/charts。该profile创建新的可编辑XLSX（Excel工作簿），不支持原地编辑现有工作簿；本批请求是根据已有数据创建新交接报表。

## 调查方案与当前未知

使用独立隔离开发服务 `/ui/` 和真实桌面文件选择器上传一个合成演示工作簿，包含实际日期单元格、1904日期系统、前导零和看似公式的文字编号、数量、负数/零/真正空白金额及原币种。内部输入用成熟OpenXML库生成并独立读回，不能把自制输入当产品输出。要求新文件完整明细及按仓库记录数/有金额记录数/数量/金额汇总，不修改输入，不做汇率或缺失值推断。自然用户要求不提供正确汇总答案、工具顺序或修复口令。模型必须自行读取、检查并交付原生工作簿及预览。

先验证凭据可用、完整模型目录投影和实际精确流式请求；沿已验证的短runtimeRoot/h运行器和统一原生Office运行时。超时依据实际最后活动，不按总墙钟时间截断；无活动180秒才调查。物理Provider reader（响应读取器）与持久逻辑终态分别结算，正常排空、observer退出/health/source退出，核对实际原句柄及成对副本退役。发现调度/恢复/并发/终态异常立即横向审计全部入口、执行轮次、重试/重启及项目隔离。

先通过真实生产 inspect 与实际任务观察日期/标识/金额的事实，并独立解析原始输入和实际下载文件。日期系统采用[微软Excel日期系统合同](https://support.microsoft.com/en-us/excel/date-systems-in-excel)：1900与1904日期系统对应同一天的序列值相差1462天；不能把裸序列值自行当公历日期，也不能先认定原生运行时丢失日期。原始值、显示格式、日期系统是否可见及真实输出行为均待核对。

若发现问题，产品修改前补齐现象、触发、数据/控制流根因、历史路径不足、全部定义/调用/公共合同、数据/测试/文档/风险和实施方案；未知明确保留。不用关键词补丁、host（宿主）旁路、后备读取或第二事实源。没有证据就不修改产品。非界面修复补聚焦正向真实值/错误合同测试；当前触及的界面自动化不得运行，按仓库规则删除。没有数据格式演进证据，不先改schema（持久结构）、版本、配置或迁移。

真实页面验收使用本人原生点击/键盘、实际截图并人工查看预览全页、表格密度/遮挡、语言、下载动作；类型/构建/文件存在/模型自述不能替代。原件字节和全部旧链用只读入口输出到本批新目录保护；归档不含凭据、模型目录、数据库或私有完整消息。结束前同步spec索引/文档检查，范围提交，最新上游普通合并、完整待推集合审查、正常hook（钩子）推送实际退出及独立远端核对。当前产品尚未修改、真实验收尚未执行。


## 真实复现、根因与影响（产品修改前）

内部输入经openpyxl 3.1.5实际生成/读回：6717B、两sheet（工作表）、workbookPr.date1904=1，B2/B3/B4/B5/B6/B7原序列44895/44896/44896/44897/44897/44898，对应2026-12-01/02/02/03/03/04；六条编号和金额有明确独立期望。Node新baseline构建原11779→cf37fb actual0；docs22ecc5 actual0（354操作/26组）。原始保护第一次误把--help当成位置输出参数，62760→c305b4/1在相对嵌套回执路径失败；只生成的自有目录已核实绝对边界后移动到私人scratch，未改旧原件，改用绝对新输出目录重跑32798→308a6a actual0，全旧链保持。首次消息API limit=10000返回400，实际公开上限200；移除错误参数后读取真实14可见消息，不修改产品以适配验收脚本。

本人应用内浏览器2/tab4实际上传并发送自然要求；原21709/P33904/59144精确Sol预检可用/投影/流式通过。Work ses_hVPmBcoBJjsxB44nKpsI，Project prj_hFYYzU2gQHPzPDw1NOPf，独立目录bf6fffda-f0f8-4c71-bdf3-cb412a11afae。专用桌面Chrome241808054完成真实运行与交付。生产inspect只返回原数值和numberFormat，content.data只有sheets，没有日期系统。实际validate原件生成的PNG/PDF把日期显示成2022-11-30至2022-12-03；本人打开原生PNG241808057亲眼复核，已关闭。模型按这一错误预览制作报表，不是仅凭模型自述认定缺陷。

真实交付art_g0VcmroHa00UmDhbyITk。原生下载“演示仓库交接报表.xlsx”7216B全bytes等于规范最终source，openpyxl独立读回确认所有六日期均错误；编号含000123/000007/=A1+1/'REF-05及负数/零/null金额保持，汇总北仓9/120、南仓8/96、6记录/5有金额正确。实际文件卡普通预览第一页汇总、第二页明细及日期说明截图本人查看；不能把非日期字段正确降级为通过。

模型自然4分34秒完成，原读/inspect/validate/author/inspect/validate/read/deliver均完成；不是队列或终态故障。自有桌面/IAB页均关闭，59144两浏览器残留0。observer75333→b10a82 actual0后真实health200，再原21709→2c59f3 actual0。16精确Sol物理流全部settled/200/EOF，14持久逻辑done、0失败/中断/重试，成对副本退役、原凭据及目录全bytes保持。55b654 actual0生产MessageStore一次封存2会话16完整消息；1fda01 actual0一次封存92表/481文件9756386B/3Git及全目录/4trace，原源从此不再启动或重封存。

直接数据流根因分两层：唯一inspectOfficeArtifact只取view text及每表get，丢弃原生workbook根format.workbook.date1904；相同44895在两个日期系统表示不同日期，单元格原数值/格式不足以解释日历日。原1.0.158原生get根实际返回workbook.date1904=true（b33c5a/0实跑），是已有真实能力未投影，不需要自制ZIP解析或另一配置。

第二层是已固定OfficeCLI 1.0.158的HTML渲染：ExcelHandler.HtmlPreview.GetFormattedCellValue将serial传ApplyNumberFormat，没有传当前工作簿的1904基准；Helpers.Cell虽支持1904，但只对DataType=null格式化，常见显式Number单元格仍落入有缺陷HTML路径。原真实PNG的1462天偏移与源码吻合。已检查官方最新v1.0.163同一处仍未接入1904，不能凭升级名义宣称根治或盲换固定运行时。参考固定提交2900a4a的HtmlPreview.cs、Helpers.Cell.cs、Set.Workbook.cs及官方最新版同文件；API限流403后使用官方源码归档只读调查，未执行下载源码或外部写入。

影响所有Office表格来源入口及Work/Task/Mission共享inspect/validate/deliver与包验收；作者创建的新工作簿使用1900，不需改变其数值/公式写入。DOCX/PPTX不涉及日期系统，schema15、原持久数据、原件/模型请求配置、原生运行时版本/包签名均不变，不做迁移或发布。先前跨表/公式/原文保真和表格编辑修复不含工作簿根属性和1904原生渲染资格，不能根治此链。

## 实施方案与明确边界（产品修改前）

在唯一Office adapter（适配器）增加受现累计输出/剩余预算/取消信号约束的原生get根读取；严格校验根为workbook、路径/且唯一，日期标志为boolean（布尔值），原生省略时按Excel默认1900。inspect content.data显式增加dateSystem:1900或1904字符串，保留原sheets/每格value/type/numberFormat逐值不变。工具描述、单一profile参考、组合工具声明修订和其现生成事实、04-extensions同步这一公共输出含义。LLM（大语言模型）基于真实上下文解释日期，不在宿主写另一套日历转换/格式化器，不修改原始序列或猜日期字段。

当前已发布的原生渲染器无法可靠生成1904日期预览，本批不声称修好了它。validate在同一原生根事实读取后对1904返回WorkArtifactRuntimeError，evidence.code=unsupported_preview_date_system、dateSystem=1904、supportedDateSystem=1900，保留精确原件可读取而不给错误PNG/PDF颁发校验/交付回执；deliver沿唯一validate合同同样适用。该检查属于数据正确性/资格边界，不根据提示词路由工具，不添加备用渲染/修改工作副本日期/第二事实源。1904原件预览是明确未支持项；从实际inspect数据创建新的1900可编辑报表仍须成功，并通过原生预览、下载及独立日期检查。未来只有替换为有真实证据正确的唯一原生实现才能移除此限制，不能把模型复述或错误图片当资格。

新增聚焦非界面原生测试，用本批真实合成XLSX作为输入夹具进入规范AttachmentStore、实际inspect与实际validate，验证1904根/原序列/编号/空白及明确错误对象，原bytes保持；同一生产作者生成新1900工作簿，实际inspect/validate验证明确1900及完整原生预览输出。运行相关原有数据/Office plan正向检查、类型/生成事实/文档检查；不新增/运行UI/DOM/组件/源码文案测试。候选重新独立服务、同一6717B原件和逐字同一自然请求、真实GPT-6.1 Sol本人端到端，核对正确2026日期、明细与汇总、编号与空白、新报表全部实际预览及原生下载。当前尚未修改产品。


## 实施与聚焦原生检查

唯一adapter已按上方案读取原生workbook根，inspect新增dateSystem、validate对1904返回明确资格错误，未改原生运行时、文件数据或宿主日期转换。工具描述/单一profile参考及生成builtin-payload、组合声明@21与现qualification matrix同步；04-extensions同步。新增原生输入夹具为同一6717B原件，不是UI/DOM/组件测试。

第一次原生检查42429→de3b1c/1：1904真实inspect/明确错误通过；新1900测试调用方误用内部作者返回source（真实合同为reference），按实际定义修正，同时按真实作者String类型断言，而非要求外部openpyxl的InlineString。产品没有为错误测试增加兼容。原7053→f51dbc actual0，3文件131案例185断言，包括真实原生2案例12断言、当前表格计划127案例141断言与原件读取2案例32断言；1904原始空白行、序列与字面编号正确，1900原生完整页图/PDF成功。后端类型原78945→4a34fb actual0，d445e9 docs354/26及架构20通过，5dcde8生成事实通过。当前尚未完成候选真实任务，不宣称端到端或新日期通过。


## 候选真实任务、下载与人工复核

原62988/P34376/52943在全新短h隔离目录重新成对使用授权凭据/完整目录，f40bdf精确Sol预检通过。本人应用内浏览器2/tab5实际上传逐字同一6717B原件并发送逐字同一自然请求；新Work ses_hsQ313R782OGDJ1EIPEG、Project身份以规范上传引用为准、独立目录0ac81e16-4f43-4e78-8709-9fe0343d7598。fab2b5实查当前profile通过实际Skill工具加载，生产inspect source.size=6717且dateSystem=1904；模型自行解释为2026-12-01至12-04，没有额外纠正消息或提供正确答案。新源8242B再次inspect显式1900，正常validate/read/deliver；没有调用原件1904预览，不冒称这条不支持路径已在该模型任务成功。

新交付art_g0VcmwrSY00h0gsbIU3B，自然3分46秒完成。本人专用Chrome241808062实际展开、逐页查看全部4页：仓库汇总3/3/9/120与3/2/8/96；完整明细六日期全正确，九列完整保留编号/日期/数量/金额/币种/备注及追加原日期序号/1904系统；原币种核对6记录/5有金额/17数量/216金额/1零记录；交接说明完整解释空白、日期公历文本、原生公式与范围。candidate-page-1至4截图本人逐一复核；普通卡片切回第二页candidate-normal-details也完整。长说明有原生自动换行，未裁切，未宣称Microsoft Excel像素对齐或新表日期是原生日期格。

本人从实际菜单下载“演示仓库交接报表 (1).xlsx”8242B及“演示仓库交接报表-preview.pdf”577752B；913189 actual0实际规范GET逐bytes相等，上传6717B同原件，旧无后缀7216B失败样本保持。独立openpyxl读实际文件、按源日期格还原公历与逐字段比较；36af9e actual0进一步从实际源文件以Decimal独立分仓/币种计算，六条全部值及标识类型、零/null、原序列/系统保持，8原生汇总公式格、全部缓存结果正确。日期在新表明确保存为YYYY-MM-DD文本，原生日期格作者能力未新增。

自有Chrome与IAB页均关闭，两inventory52943残留0，未操作用户56130工作或Gmail。observer53448→651339 actual0、69ea27实际health200，再原62988→cb3998 actual0。16精确Sol流全200/settled/EOF，14持久逻辑done、0失败/中断/重试；成对副本退役、原授权源bytes相等。e8ed06 actual0生产MessageStore一次封存2会话16消息；38dde6 actual0一次封存92表/475文件9595828B/3Git及全部目录/4trace。两原源均已冻结，后续只用只读保护入口向新的绝对输出目录写回执。

首次最终保护4ca127/1因私人baseline work回执仍叫actual-work.json、统一检查器期待business-actual-work.json而中止；已核对其真实sessionID后单文件改名统一唯一事实，未增加fallback或修改产品/旧原件，原失败保留，原82770→da2ef2 actual0重跑完整链通过：两源全部92表/481与475文件/各16完整生产消息/各16精确Sol流和完整此前原件链保持。真实生产AttachmentStore重新验证同一上传、真实最终producer、全部最终原生资源及实际下载逐bytes相同，两个自然请求逐字一致。


## 本批验收结论与交付范围

本批已证实并修复“缺少工作簿日期系统导致有效日期被错读后写入新交接报表”的共享数据合同；同原件/同请求的真实候选最终六日期全部正确，数值/原始标识/空白及8个原生公式保持，全部4页本人桌面复核及实际两文件下载通过。没有界面源码改动或UI自动化测试。已知限制明确保留：固定原生渲染器的1904原件预览不能可靠使用，当前validate/deliver对此返回精确资格错误；新报表日期为公历文本，原生日期格作者能力没有新增。不能把此结论写成“原生1904预览已修好”。

源码依据：[固定HtmlPreview实现](https://github.com/iOfficeAI/OfficeCLI/blob/2900a4a20f49d6a94384d6ea7fb8cc0120999825/src/officecli/Handlers/Excel/ExcelHandler.HtmlPreview.cs)、[固定单元格读取](https://github.com/iOfficeAI/OfficeCLI/blob/2900a4a20f49d6a94384d6ea7fb8cc0120999825/src/officecli/Handlers/Excel/ExcelHandler.Helpers.Cell.cs)、[原生工作簿属性](https://github.com/iOfficeAI/OfficeCLI/blob/2900a4a20f49d6a94384d6ea7fb8cc0120999825/src/officecli/Handlers/Excel/ExcelHandler.Set.Workbook.cs)、[v1.0.163渲染实现](https://github.com/iOfficeAI/OfficeCLI/blob/v1.0.163/src/officecli/Handlers/Excel/ExcelHandler.HtmlPreview.cs)。

安全证据归档仅包含合成输入/实际原生输出、原生检查/模型流的安全摘要、执行与聚焦检查回执、本人截图、实际实现及审计脚本，不含凭据/模型目录/数据库/私有完整会话。两失败运行与本地检查器路径错误均保留真实原因，不作为产品通过。所有已冻结源不再启动/封存。未覆盖大型/隐藏/合并日期格、原生日期作者、全部Excel格式和其他系统，不宣称全面Excel兼容。本批不改数据库/版本、不执行发布；用户现有171删除、5索引及另一路Release调查两文件保留，精确提交与正常推送结果需用实际进程退出及远端事实另行核对。


800fe0 actual0生成[本批安全证据](../../artifacts/2026-12-04-workbook-source-dates/README.md)：73原字节成员4108787B、ZIP2686217B，已知凭据扫描0命中；17个提交范围文件包含唯一实现/当前文档/2原生正向案例及真实输入夹具/3个索引自己的链接/本批规格与证据。源保护、候选真实日期和全部原生资源身份已经通过；提交/推送不预写结果。
